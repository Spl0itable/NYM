import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/constants/storage_keys.dart';
import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_theme.dart';
import '../../core/utils/nym_utils.dart';
import '../../services/nostr/nostr_service.dart';
import '../../services/notification_service.dart';
import '../../services/relay/relay_connection.dart' show WebSocketChannelFactory;
import '../../services/storage/key_value_store.dart';
import '../../services/storage/revocable_prefs.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../../state/settings_provider.dart';
import '../i18n/i18n.dart';
import '../identity/duress.dart';
import '../identity/vault_boot_unlock.dart' show VaultCover;
import '../toasts/toast_center.dart';
import 'account_logic.dart';
import 'account_runtime.dart';
import 'inactive_probe.dart';
import 'inactive_watch.dart';
import '../../widgets/common/nym_label.dart' show isolateNymLabel;

abstract class AccountsController {
  ValueListenable<AccountIndex> get changes;
  bool get busy;
  Future<bool> switchTo(String id);
  Future<String?> add();
  Future<bool> cancelAdd();
  Future<bool> remove(String id);
  Future<bool> logout();
  Future<bool> logoutAll();
  Future<String?> setNotify(String id, bool on);
  Future<void> register({
    required String pubkey,
    required String method,
    required String nym,
    String? avatar,
  });
  bool biometricHeldByOther();
  Future<String?> storedNsec(String id);
  Future<String?> storedSecret(String id, String key);
  Future<void> runInactiveProbes();
  void forgetAll();
  String? savedElsewhere(String pubkey);
}

abstract class DuressHost {
  DuressStore get duress;
  Future<bool> duressTry(String pin);
  String? takeDuressPin();
  void duressSettled();
}

final duressProvider = Provider<DuressHost?>((ref) {
  final api = ref.watch(accountsProvider);
  return api is DuressHost ? api as DuressHost : null;
});

final accountsProvider = Provider<AccountsController?>((ref) => null);

class AccountAlreadySaved implements Exception {
  const AccountAlreadySaved(this.nym);

  final String nym;
}

const String kAccountPayloadPrefix = 'nymchat-account:';

typedef InactiveNotifier = Future<void> Function({
  required String title,
  required String body,
  String? payload,
  String? conversationKey,
});

class AccountSession extends ChangeNotifier
    implements AccountsController, DuressHost {
  AccountSession({
    required this.runtime,
    this.overrides,
    this.probe,
    this._detach,
    InactiveNotifier? notify,
    WebSocketChannelFactory? watchChannel,
    Duration Function(bool first)? watchDelay,
  }) : _notify = notify ?? NotificationService().showNotification {
    _container = _build();
    final p = probe;
    if (p != null) {
      p.muted = _autoMuted;
      p.onLocked = _bump;
      _watch = InactiveWatch(
        probe: p,
        onFresh: _noticeFor,
        channel: watchChannel,
        delay: watchDelay,
      );
      runtime.changes.addListener(_onIndexChanged);
    }
  }

  InactiveWatch? _watch;
  bool _watchOn = false;

  bool _autoMuted(String pubkey) {
    final c = _container;
    if (c == null) return false;
    try {
      final s = c.read(appStateProvider);
      return s.clientGatesActive && s.isAutoMuted(pubkey);
    } catch (_) {
      return false;
    }
  }

  Set<String> get watching => _watch?.watching ?? const {};

  void setWatchForeground(bool on) {
    _watchOn = on;
    _syncWatch();
  }

  void _onIndexChanged() => _syncWatch();

  void _syncWatch() {
    final w = _watch;
    if (w == null) return;
    if (!_watchOn || _disposed) {
      w.stopAll();
      return;
    }
    final active = runtime.index.active;
    w.sync([
      for (final a in runtime.index.visible)
        if (a.id != active && a.notifyInactive) a,
    ]);
  }

  @override
  late final DuressStore duress = DuressStore(runtime);

  String? _duressPin;

  @override
  String? takeDuressPin() {
    final pin = _duressPin;
    _duressPin = null;
    return pin;
  }

  @override
  Future<bool> duressTry(String pin) async {
    if (_busy) return false;
    final hit = await duress.find(pin);
    if (hit == null || _busy) return false;
    _duressPin = pin;
    _look = _readLook();
    _coverPin = pin;
    var ok = false;
    try {
      ok = await _execute(duress.planFor(hit));
    } finally {
      if (!ok) {
        _duressPin = null;
        duressSettled();
      }
    }
    _coverTimer?.cancel();
    if (_coverPin != null && !_disposed) {
      _coverTimer = Timer(const Duration(seconds: 20), duressSettled);
    }
    return ok;
  }

  ThemeData? _look;
  String? _coverPin;
  Timer? _coverTimer;

  ThemeData? get look => _look;

  String? get coverPin => _coverPin;

  ThemeData? _readLook() {
    try {
      final c = _container;
      return c == null
          ? _look
          : buildNymThemeData(c.read(nymColorsProvider),
              a11y: c.read(nymA11yProvider));
    } catch (_) {
      return _look;
    }
  }

  @override
  void duressSettled() {
    _coverTimer?.cancel();
    _coverTimer = null;
    if (_coverPin == null) return;
    _coverPin = null;
    if (!_disposed) notifyListeners();
  }

  final AccountRuntime runtime;
  final List<Override> Function()? overrides;
  final InactiveProbe? probe;
  final InactiveNotifier _notify;
  Future<void> Function()? _detach;
  ProviderContainer? _container;
  int _generation = 0;
  bool _busy = false;
  bool _probing = false;
  bool _disposed = false;

  ProviderContainer? get container => _container;

  int get generation => _generation;

  set detach(Future<void> Function()? fn) => _detach = fn;

  @override
  ValueListenable<AccountIndex> get changes => runtime.changes;

  @override
  bool get busy => _busy;

  @override
  void dispose() {
    _disposed = true;
    _coverTimer?.cancel();
    if (_watch != null) runtime.changes.removeListener(_onIndexChanged);
    _watch?.stopAll();
    _container?.dispose();
    _container = null;
    super.dispose();
  }

  RevocablePrefs? _prefs;

  ProviderContainer _build() {
    final prefs = RevocablePrefs(runtime.prefs);
    _prefs = prefs;
    return ProviderContainer(
      overrides: [
        keyValueStoreProvider.overrideWithValue(KeyValueStore(prefs)),
        sharedPrefsProvider.overrideWith((ref) async => prefs),
        accountsProvider.overrideWithValue(this),
        ...?overrides?.call(),
      ],
    );
  }

  int _unreadOf(ProviderContainer c) {
    try {
      if (!c.exists(nostrControllerProvider)) return 0;
      return c.read(nostrControllerProvider).unreadTotal();
    } catch (_) {
      return 0;
    }
  }

  Future<bool> _execute(AccountPlan plan) async {
    if (!plan.ok) return false;
    if (!plan.needsBoot) {
      await runtime.commit(plan);
      return true;
    }
    _busy = true;
    try {
      final old = _container;
      final leaving = runtime.active;
      final keep = !plan.effects.contains('clear');
      var seen = const <String>[];
      if (old != null) {
        if (old.exists(nostrControllerProvider)) {
          try {
            await old
                .read(nostrControllerProvider)
                .suspendForAccountSwitch(
                    persist: keep, targetId: plan.index.active)
                .timeout(const Duration(seconds: 15));
          } catch (_) {}
        }
        seen = NostrService.recentProcessedWraps(InactiveProbe.seenCap);
        _look = _readLook();
        _prefs?.revoke();
        _container = null;
        if (!_disposed) notifyListeners();
        final detach = _detach;
        if (detach != null) await detach();
        try {
          old.dispose();
        } catch (_) {}
      }
      NostrService.forgetProcessedWraps();
      await NotificationService.cancelEverything();
      await runtime.commit(plan);
      final p = probe;
      if (keep &&
          leaving != null &&
          p != null &&
          runtime.index.byId(leaving.id) != null) {
        try {
          await p.baseline(leaving.id, seen);
        } catch (_) {}
      }
      if (_disposed) return true;
      _container = _build();
      _generation++;
      notifyListeners();
    } finally {
      _busy = false;
    }
    return true;
  }

  @override
  Future<bool> switchTo(String id) async {
    if (_busy) return false;
    final c = _container;
    final plan = runtime.plan(
        SwitchAccountOp(id, unread: c == null ? 0 : _unreadOf(c)));
    return _execute(plan);
  }

  @override
  Future<String?> add() async {
    if (_busy) return 'busy';
    final plan = runtime.plan(AddAccountOp(runtime.newId(), runtime.now()));
    if (!plan.ok) return plan.error;
    await _execute(plan);
    return null;
  }

  @override
  Future<bool> cancelAdd() async {
    if (_busy) return false;
    return _execute(runtime.plan(const CancelAddOp()));
  }

  @override
  Future<bool> remove(String id) async {
    if (_busy) return false;
    return _execute(runtime.plan(RemoveAccountOp(id)));
  }

  @override
  Future<bool> logout() async {
    if (_busy) return false;
    return _execute(runtime.plan(const LogoutOp()));
  }

  @override
  Future<bool> logoutAll() async {
    if (_busy) return false;
    return _execute(runtime.plan(const LogoutAllOp()));
  }

  @override
  Future<String?> setNotify(String id, bool on) async {
    if (_busy) return 'busy';
    final plan = runtime.plan(NotifyOp(id, on: on));
    if (!plan.ok) return plan.error;
    await runtime.commit(plan);
    return null;
  }

  @override
  Future<void> register({
    required String pubkey,
    required String method,
    required String nym,
    String? avatar,
  }) async {
    if (_busy || method.isEmpty) return;
    if (pubkey.isEmpty && method != 'ephemeral') return;
    final cur = runtime.active;
    if (cur == null ||
        cur.pubkey != pubkey ||
        cur.method != method ||
        cur.nym != nym) {
      final plan = runtime.plan(RegisterAccountOp(
        pubkey: pubkey,
        method: method,
        nym: nym,
        id: runtime.newId(),
        now: runtime.now(),
      ));
      final existing = runtime.index.byId(plan.existing);
      if (plan.result == 'duplicate' && existing != null) {
        final name = getNymFromPubkey(
            existing.nym.isEmpty ? 'nym' : existing.nym, existing.pubkey);
        showToast(plan.ok
            ? tr('{nym} is already saved on this device, so the app switches '
                'to it.', {'nym': isolateNymLabel(name)})
            : tr('This key is also saved as {nym}. Switch to it from '
                'Manage Identities.', {'nym': isolateNymLabel(name)}));
      }
      await _execute(plan);
    }
    if (avatar != null && !_busy && runtime.active?.pubkey == pubkey) {
      await runtime.touchActive(avatar: avatar);
    }
  }

  @override
  bool biometricHeldByOther() => runtime.biometricHeldByOther();

  @override
  Future<String?> storedNsec(String id) => runtime.storedNsec(id);

  @override
  Future<String?> storedSecret(String id, String key) =>
      runtime.storedSecret(id, key);

  @override
  void forgetAll() => runtime.forget();

  @override
  String? savedElsewhere(String pubkey) {
    final cur = runtime.active;
    if (cur == null || cur.isPlaceholder) return null;
    for (final a in runtime.index.visible) {
      if (a.id != cur.id && a.pubkey == pubkey) {
        return getNymFromPubkey(a.nym.isEmpty ? 'nym' : a.nym, a.pubkey);
      }
    }
    return null;
  }

  @override
  Future<void> runInactiveProbes() async {
    final p = probe;
    if (p == null || _probing || _busy) return;
    _probing = true;
    try {
      for (final a in runtime.index.visible) {
        if (a.id == runtime.index.active || !a.notifyInactive) continue;
        final fresh = await p.probe(a);
        if (fresh <= 0) continue;
        await _noticeFor(a, fresh);
      }
    } finally {
      _probing = false;
    }
  }

  Future<void> _bump(AccountEntry a, int n) async {
    final idx = runtime.index;
    if (_disposed || _busy || n <= 0 || a.id == idx.active) return;
    final cur = idx.byId(a.id);
    if (cur == null || !cur.notifyInactive) return;
    await runtime.commit(AccountPlan(
      ok: true,
      effects: const [],
      index: AccountIndex(active: idx.active, accounts: [
        for (final x in idx.accounts)
          x.id == a.id ? x.copyWith(unread: x.unread + n) : x,
      ]),
    ));
  }

  Future<void> _noticeFor(AccountEntry a, [int n = 1]) async {
    if (_disposed || a.id == runtime.index.active) return;
    await _bump(a, n);
    if (_disposed) return;
    final notice = AccountLogic.inactiveNotice(
      a.id,
      getNymFromPubkey(a.nym.isEmpty ? 'nym' : a.nym, a.pubkey),
      runtime.storedPref(runtime.index.active, StorageKeys.hidePreviews),
      runtime.storedPref(a.id, StorageKeys.hidePreviews),
    );
    final nym = notice.nym;
    try {
      await _notify(
        title: 'Nymchat',
        body: nym == null
            ? tr('New message on another identity')
            : tr('New message for {nym}', {'nym': nym}),
        payload: '$kAccountPayloadPrefix${a.id}',
        conversationKey: 'account-${notice.group}',
      );
    } catch (_) {}
  }
}

class AccountHost extends StatefulWidget {
  const AccountHost({
    super.key,
    required this.session,
    required this.builder,
    this.probeEvery = const Duration(minutes: 10),
  });

  final AccountSession session;
  final Widget Function() builder;
  final Duration probeEvery;

  @override
  State<AccountHost> createState() => _AccountHostState();
}

class _AccountHostState extends State<AccountHost>
    with WidgetsBindingObserver {
  Timer? _probeTimer;

  @override
  void initState() {
    super.initState();
    widget.session.detach = () => WidgetsBinding.instance.endOfFrame;
    if (widget.session.probe != null) {
      _probeTimer = Timer.periodic(widget.probeEvery, (_) {
        unawaited(widget.session.runInactiveProbes());
      });
      WidgetsBinding.instance.addObserver(this);
      final state = WidgetsBinding.instance.lifecycleState;
      widget.session.setWatchForeground(
          state == null || state == AppLifecycleState.resumed);
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      widget.session.setWatchForeground(true);
    } else if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.hidden ||
        state == AppLifecycleState.detached) {
      widget.session.setWatchForeground(false);
    }
  }

  @override
  void dispose() {
    _probeTimer?.cancel();
    if (widget.session.probe != null) {
      WidgetsBinding.instance.removeObserver(this);
      widget.session.setWatchForeground(false);
    }
    widget.session.detach = null;
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.session,
      builder: (context, _) {
        final c = widget.session.container;
        final look = widget.session.look;
        final pin = widget.session.coverPin;
        return Stack(
          textDirection: TextDirection.ltr,
          fit: StackFit.expand,
          children: [
            if (c != null)
              UncontrolledProviderScope(
                key: ValueKey(widget.session.generation),
                container: c,
                child: _AccountReporter(child: widget.builder()),
              )
            else if (pin == null || look == null)
              _SwitchingScreen(look: look),
            if (pin != null && look != null)
              VaultCover(
                key: const ValueKey('vaultCover'),
                theme: look,
                pin: pin,
              ),
          ],
        );
      },
    );
  }
}

class _SwitchingScreen extends StatelessWidget {
  const _SwitchingScreen({this.look});

  final ThemeData? look;

  @override
  Widget build(BuildContext context) {
    final c = look?.extension<NymColors>();
    return Directionality(
      textDirection: TextDirection.ltr,
      child: ColoredBox(
        color: c?.bg ?? const Color(0xFF000000),
        child: Center(
          child: SizedBox(
            width: 28,
            height: 28,
            child: CircularProgressIndicator(
              strokeWidth: 2,
              color: c?.primary ?? const Color(0xFFFFFFFF),
            ),
          ),
        ),
      ),
    );
  }
}

class _AccountReporter extends ConsumerStatefulWidget {
  const _AccountReporter({required this.child});

  final Widget child;

  @override
  ConsumerState<_AccountReporter> createState() => _AccountReporterState();
}

class _AccountReporterState extends ConsumerState<_AccountReporter> {
  Timer? _tick;

  @override
  void initState() {
    super.initState();
    _tick = Timer.periodic(const Duration(seconds: 2), (_) => _report());
    final duress = ref.read(duressProvider)?.duress;
    if (duress != null) unawaited(duress.tidy());
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  void _report() {
    if (!mounted) return;
    reportActiveAccount(ref.read);
  }

  @override
  Widget build(BuildContext context) => widget.child;
}

void reportActiveAccount(T Function<T>(ProviderListenable<T> provider) read) {
  final api = read(accountsProvider);
  if (api == null || api.busy) return;
  try {
    final kv = read(keyValueStoreProvider);
    final method = AccountLogic.methodFromStorage(kv.getString);
    if (method.isEmpty) return;
    final st = read(appStateProvider);
    final login = kv.getString('nym_nostr_login_pubkey') ?? '';
    final durable = method == 'nsec' || method == 'extension' || method == 'nip46';
    final pubkey = durable && login.length == 64 ? login : st.selfPubkey;
    if (pubkey.length != 64) return;
    final stored = AccountLogic.nymFromStorage(kv.getString, method);
    final nym = stored.isNotEmpty ? stored : splitNymSuffix(st.selfNym).base;
    final avatar = st.users[pubkey]?.profile?.picture;
    unawaited(api.register(
      pubkey: pubkey,
      method: method,
      nym: withOwnNymSuffix(nym, pubkey),
      avatar: avatar,
    ));
  } catch (_) {}
}
