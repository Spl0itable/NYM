import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/constants/app_distribution.dart';
import '../../services/storage/secure_store.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../i18n/i18n.dart';
import '../mesh/mesh_bridge.dart';
import '../mesh/mesh_controller.dart';
import '../messages/format/discord_timestamp.dart';
import '../toasts/toast_center.dart';
import '../toasts/toast_model.dart';
import '../zaps/lnurl.dart';
import 'cashu_token.dart';
import 'ecash_pocket.dart';

const Map<String, String> kEcashErrors = {
  'net': "Couldn't reach the mint. Check your connection and try again.",
  'mint': 'The mint refused: {reason}',
  'setup': 'Pick a mint first.',
  'address': "That isn't a mint address. It starts with https://",
  'amount': 'Enter an amount in sats.',
  'full': 'The pocket holds at most {cap} sats. Cash some out first.',
  'short': 'Not enough in the pocket.',
  'shortNeed': 'Not enough in the pocket. This needs {need} sats with the fee.',
  'have': 'This ecash is already in your pocket.',
  'spent': 'Someone already claimed this ecash.',
  'pending': "The mint hasn't confirmed yet. The money is safe, and Nymchat checks again by itself.",
  'retry': "That didn't go through. Try again.",
  'recount': 'Some of this money was already spent from another copy of the pocket. The balance is right again now.',
  'forged': "This ecash is fake: the mint didn't sign it.",
  'locked-token':
      'This ecash is locked to one key. Open it in the wallet it was made for.',
  'unit': "This ecash isn't in sats, so the pocket can't hold it. Open it in another wallet.",
  'newer': "This mint uses a newer kind of ecash that Nymchat can't read yet.",
  'nosats': "This mint doesn't handle sats.",
  'token': "This isn't valid ecash.",
  'badmint': 'The mint sent a wrong answer. Pick another mint.',
  'small': 'This amount is smaller than the fee.',
  'inuse': 'This mint still holds money or has something in progress.',
  'words': "These 12 words aren't right. Check the spelling and the order.",
  'notempty': 'Empty the pocket first. Restoring replaces it.',
  'storage':
      "This device couldn't save the pocket. Free some space and try again.",
  'locked':
      'The pocket can\'t be opened right now. Reopen Nymchat and try again.',
  'address2': 'Enter a Lightning invoice or an address like name@example.com.',
  'invoice': 'This invoice has expired or has no amount.',
  'exact': "You're offline and don't hold the right coins for that. You can send {n} sats now.",
};

const Map<String, String> kEcashStates = {
  'sent': 'Not claimed yet',
  'claimed': 'Claimed',
  'back': 'You took it back',
  'added': 'In your pocket',
  'spent': 'Already claimed',
  'waiting': 'Waiting for internet',
};

String ecashNumber(int n) =>
    NumberFormat.decimalPattern(resolveTimestampLocale(null)).format(n);

String ecashSats(int n) =>
    n == 1 ? tr('1 sat') : tr('{n} sats', {'n': ecashNumber(n)});

String ecashAmountLabel(CashuToken t) => t.unit == 'sat'
    ? ecashSats(t.amount)
    : '${ecashNumber(t.amount)} ${t.unit}';

String labelEcash(String text) => replaceCashuTokens(
  text,
  (t, _) => '${tr('Ecash')} · ${ecashAmountLabel(t)}',
);

String ecashErrorText(Object e) {
  if (e is LnurlException) return e.message;
  if (e is! EcashError) return tr(kEcashErrors['retry']!);
  switch (e.code) {
    case 'mint':
      return e.reason.isEmpty
          ? tr(kEcashErrors['retry']!)
          : tr(kEcashErrors['mint']!, {'reason': e.reason});
    case 'full':
      return tr(kEcashErrors['full']!, {'cap': ecashNumber(kEcashCap)});
    case 'short' when e.need > 0:
      return tr(kEcashErrors['shortNeed']!, {'need': ecashNumber(e.need)});
    case 'exact':
      return tr(kEcashErrors['exact']!, {'n': ecashNumber(e.n)});
  }
  return tr(kEcashErrors[e.code] ?? kEcashErrors['retry']!);
}

class EcashTarget {
  const EcashTarget(this.view, this.name);
  final ChatView view;
  final String name;
  bool get group => view.kind == ViewKind.group;
}

class EcashService extends ChangeNotifier {
  EcashService({
    required this.pubkey,
    Future<String?> Function(String key)? read,
    Future<void> Function(String key, String? value)? write,
    this.fetch = ecashHttp,
    this.invoiceFor = _plainInvoice,
    this.visible = _alwaysVisible,
    this.now,
  }) : _read = read ?? SecureStore().get,
       _write = write ?? _secureWrite;

  static Future<void> _secureWrite(String key, String? value) =>
      value == null ? SecureStore().remove(key) : SecureStore().set(key, value);

  static bool _alwaysVisible() => true;

  static Future<String> _plainInvoice(String address, int sats) async {
    final params = await Lnurl.fetchPayParams(address);
    return (await Lnurl.fetchInvoice(params: params, amountSats: sats)).pr;
  }

  static const Duration _tick = Duration(seconds: 20);
  static const int _claimsMs = 5 * 60 * 1000;

  final String Function() pubkey;
  final Future<String?> Function(String key) _read;
  final Future<void> Function(String key, String? value) _write;
  final EcashFetch fetch;
  final Future<String> Function(String address, int sats) invoiceFor;
  final bool Function() visible;
  final int Function()? now;

  EcashPocket? _pocket;
  String _owner = '';
  Timer? _timer;
  bool _closed = false;
  bool _syncing = false;
  int _lastClaims = 0;
  Future<void> _writing = Future.value();

  static String keyOf(String pubkey) => 'nym_ecash_$pubkey';

  EcashPocket? get pocket {
    final pk = pubkey();
    if (_closed || !RegExp(r'^[0-9a-f]{64}$').hasMatch(pk)) return null;
    if (_pocket != null && _owner == pk) return _pocket;
    _owner = pk;
    final key = keyOf(pk);
    final p = EcashPocket(
      load: () => _read(key),
      save: (json) {
        if (_closed) return Future.error(StateError('closed'));
        final next = _writing.then((_) => _write(key, json));
        _writing = next.then((_) {}, onError: (_) {});
        return next;
      },
      fetch: fetch,
      now: now,
      changed: () {
        if (!_closed) notifyListeners();
      },
    );
    _pocket = p;
    unawaited(p.open());
    return p;
  }

  bool get ready => kEcashOn && (pocket?.ready ?? false);

  int get worth => _pocket != null && _owner == pubkey() ? _pocket!.worth : 0;

  void start() {
    if (!kEcashOn || _closed || _timer != null) return;
    _timer = Timer.periodic(_tick, (_) => turn());
    turn();
  }

  Future<void> turn() async {
    final p = pocket;
    if (p == null || !visible()) return;
    await p.open();
    final t = DateTime.now().millisecondsSinceEpoch;
    if (!p.busy && !(p.openSent.isNotEmpty && t - _lastClaims > _claimsMs)) {
      return;
    }
    _lastClaims = t;
    await sync();
  }

  Future<void> sync() async {
    final p = pocket;
    if (p == null || _syncing) return;
    _syncing = true;
    try {
      final got = await p.sync();
      if (got > 0 && !_closed) {
        showToast(
          tr('{sats} arrived in your ecash pocket.', {'sats': ecashSats(got)}),
          kind: ToastKind.success,
        );
      }
    } catch (_) {
    } finally {
      _syncing = false;
    }
  }

  Future<String> leaveLine() async {
    if (!kEcashOn) return '';
    final p = pocket;
    if (p == null) return '';
    try {
      await p.open().timeout(const Duration(seconds: 4));
    } catch (_) {}
    return p.worth == 0
        ? ''
        : tr(
            'Your ecash pocket holds {sats}. It is deleted too. Without its 12 words that money is lost.',
            {'sats': ecashSats(p.worth)},
          );
  }

  Future<({bool ok, String code, String text})> claim(
    CashuToken t,
    bool trust,
  ) async {
    final p = pocket;
    if (p == null) {
      return (ok: false, code: 'locked', text: tr(kEcashErrors['locked']!));
    }
    try {
      final r = await p.receive(t, trust: trust);
      final sats = ecashSats(r.amount);
      if (r.waiting) {
        showToast(
          r.checked
              ? tr(
                  "{sats} kept for when you're online. The mint's signature is real, but until the mint confirms it, the sender could still spend it first.",
                  {'sats': sats},
                )
              : tr(
                  "{sats} kept for when you're online. It isn't yours until the mint confirms it.",
                  {'sats': sats},
                ),
        );
      } else {
        showToast(
          tr('{sats} added to your ecash pocket.', {'sats': sats}),
          kind: ToastKind.success,
        );
      }
      return (ok: true, code: '', text: '');
    } catch (e) {
      final text = ecashErrorText(e);
      final code = e is EcashError ? e.code : '';
      if (code != 'unknown') showToast(text);
      return (ok: false, code: code, text: text);
    }
  }

  Future<void> close() async {
    _timer?.cancel();
    _timer = null;
    _closed = true;
    await _writing;
  }

  static Future<void> forget(String pubkey) async {
    try {
      await SecureStore().remove(keyOf(pubkey));
    } catch (_) {}
  }

  @override
  void dispose() {
    _timer?.cancel();
    _closed = true;
    super.dispose();
  }
}

final ecashProvider = Provider<EcashService>((ref) {
  final s = EcashService(
    pubkey: () => ref.read(nostrControllerProvider).identity?.pubkey ?? '',
    visible: () {
      final s = WidgetsBinding.instance.lifecycleState;
      return s == null || s == AppLifecycleState.resumed;
    },
  );
  ref.onDispose(s.dispose);
  return s;
});

EcashTarget? ecashTargetOf(WidgetRef ref) {
  final app = ref.read(appStateProvider);
  final ctl = ref.read(nostrControllerProvider);
  final view = app.view;
  if (view.kind == ViewKind.group) {
    final g = ref.read(appStateProvider.notifier).groupById(view.id);
    return g == null ? null : EcashTarget(view, app.groupLabel(g));
  }
  if (view.kind != ViewKind.pm || ctl.isVerifiedBot(view.id)) return null;
  return EcashTarget(view, ctl.ecashNym(view.id));
}

bool ecashBlockedIn(
  T Function<T>(ProviderListenable<T> provider) read,
  ChatView view,
) {
  if (view.kind != ViewKind.pm) return false;
  final bridge = read(meshControllerProvider.notifier).bridge;
  if (bridge == null || bridge.routeFor(view) != MeshRoute.meshOnly) {
    return false;
  }
  final peer = bridge.peerIdForPubkey(view.id);
  return peer != null && !bridge.takesLongText(peer);
}
