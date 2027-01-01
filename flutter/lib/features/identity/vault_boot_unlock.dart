import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../services/storage/at_rest_wipe.dart';
import '../../state/settings_provider.dart';
import '../../widgets/common/app_dialog.dart';
import '../../widgets/common/panic_hold_detector.dart';
import '../accounts/account_host.dart';
import '../accounts/account_logic.dart';
import '../accounts/account_switcher.dart' show accountDisplayName;
import '../i18n/i18n.dart';
import 'biometric_secret_store.dart';
import 'identity_vault.dart' show IdentityVault, SecureStoreLike;
import 'gate_buttons.dart';
import 'modal_chrome.dart';
import 'nymchat_wordmark.dart';
import 'panic_overlay.dart';
import 'setup_backdrop.dart';
import 'unlock_guard.dart';
import 'vault_settings_modal.dart' show identityVaultProvider;
import '../../widgets/common/nym_label.dart' show isolateNymLabel;

/// Blocks launch until the identity vault unlocks, so secrets are decrypted before identity restore reads them.
class VaultBootUnlock extends ConsumerStatefulWidget {
  const VaultBootUnlock({
    super.key,
    required this.onUnlocked,
    required this.onForget,
    this.secureStore,
  });

  /// Called with the decrypted secrets, which the caller keeps in memory.
  final void Function(Map<String, String> secrets) onUnlocked;

  /// Called on vault reset; the caller drops login pointers and proceeds to a clean first run.
  final VoidCallback onForget;

  /// Defaults to the platform keystore; tests inject an in-memory fake.
  final SecureStoreLike? secureStore;

  @override
  ConsumerState<VaultBootUnlock> createState() => _VaultBootUnlockState();
}

class VaultCover extends StatefulWidget {
  const VaultCover({super.key, required this.theme, required this.pin});

  final ThemeData theme;
  final String pin;

  @override
  State<VaultCover> createState() => _VaultCoverState();
}

class _VaultCoverState extends State<VaultCover> {
  late final _pw = TextEditingController(text: '0' * widget.pin.length);

  @override
  void dispose() {
    _pw.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'Nymchat',
        debugShowCheckedModeBanner: false,
        theme: widget.theme,
        themeAnimationStyle: AnimationStyle.noAnimation,
        home: VaultGateView(controller: _pw, busy: true, autofocus: false),
      );
}

class VaultLockedApp extends StatelessWidget {
  const VaultLockedApp({super.key, required this.app, required this.lock});

  final Widget app;
  final Widget lock;

  @override
  Widget build(BuildContext context) => Stack(
        textDirection: TextDirection.ltr,
        children: [
          Offstage(child: TickerMode(enabled: false, child: app)),
          lock,
        ],
      );
}

class _VaultBootUnlockState extends ConsumerState<VaultBootUnlock>
    with WidgetsBindingObserver {
  final _pw = TextEditingController();

  String? _error;
  bool _busy = false;
  bool _passed = false;
  bool _known = false;
  bool _invalidated = false;
  BiometricKind? _kind;
  Timer? _waitTick;
  int _wait = 0;

  bool get _isBiometric =>
      ref.read(identityVaultProvider).method == 'biometric';

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _readKind();
    _usePassedPin();
    if (!_passed) _wait = _readWait();
    if (_wait > 0) _startWaitTick();
  }

  int _readWait() =>
      _isBiometric ? 0 : ref.read(identityVaultProvider).guard.waitSeconds;

  void _startWaitTick() {
    _waitTick ??= Timer.periodic(const Duration(seconds: 1), (_) {
      final left = _readWait();
      if (left == _wait) return;
      setState(() => _wait = left);
      if (left > 0) return;
      _waitTick?.cancel();
      _waitTick = null;
    });
  }

  void _usePassedPin() {
    if (_isBiometric) return;
    final pin = ref.read(duressProvider)?.takeDuressPin();
    if (pin == null) return;
    _pw.text = pin;
    _passed = _known = _busy = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _busy = false;
      if (mounted) _unlock();
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _readKind();
  }

  Future<void> _readKind() async {
    if (!_isBiometric) return;
    final kind = await ref.read(identityVaultProvider).biometricKind();
    if (mounted && kind != _kind) setState(() => _kind = kind);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _waitTick?.cancel();
    _pw.dispose();
    super.dispose();
  }

  Future<void> _unlock() async {
    if (_busy || _wait > 0) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    final vault = ref.read(identityVaultProvider);
    final known = _known;
    _known = false;
    final cover = known ? ref.read(duressProvider) : null;
    try {
      final Map<String, String> secrets;
      if (_isBiometric) {
        secrets = await vault.unlockBiometric();
      } else {
        final password = _pw.text;
        if (password.isEmpty) {
          throw StateError(tr('Enter your password or PIN.'));
        }
        secrets = await vault.unlock(password, known: known);
      }
      if (mounted) widget.onUnlocked(secrets);
      _uncover(cover);
    } catch (e) {
      _uncover(cover);
      if (!mounted) return;
      if (!_isBiometric && _pw.text.isNotEmpty && e is! UnlockWaitException) {
        final duress = ref.read(duressProvider);
        if (duress != null && await duress.duressTry(_pw.text)) return;
        if (!mounted) return;
      }
      final invalidated = e is BiometricVaultException &&
          e.failure == BiometricVaultFailure.invalidated;
      _pw.clear();
      final wait = _readWait();
      if (wait > 0) _startWaitTick();
      setState(() {
        _busy = false;
        _wait = wait;
        if (invalidated) _invalidated = true;
        _error = wait > 0
            ? null
            : invalidated
            ? tr('The fingerprints or face data on this device changed, so '
                "its biometric key no longer opens Nymchat. Use Can't unlock? "
                'to start over, then sign back in with your saved nsec and '
                'recovery code.')
            : _messageOf(e);
      });
      if (invalidated) await _forget();
    }
  }

  void _uncover(DuressHost? host) {
    if (host == null) return;
    WidgetsBinding.instance.addPostFrameCallback((_) => host.duressSettled());
  }

  static String _messageOf(Object e) {
    final m = e is BiometricVaultException
        ? e.message
        : e is StateError
            ? e.message
            : e is FormatException
                ? e.message
                : e is ArgumentError
                    ? e.message?.toString()
                    : null;
    if (m == null || m.isEmpty) return tr('Unlock failed.');
    if (m == IdentityVault.wrongPasswordOrPin) {
      return tr('Wrong password or PIN. Try again.');
    }
    return m;
  }

  Future<void> _forgetIdentity() async {
    final accounts = ref.read(accountsProvider);
    if (accounts != null &&
        accounts.changes.value.activeAccount != null &&
        await accounts.logout()) {
      return;
    }
    if (!mounted) return;
    await _resetIdentity();
    if (mounted) widget.onForget();
  }

  Future<void> _resetIdentity() async {
    final kv = ref.read(keyValueStoreProvider);
    await ref.read(identityVaultProvider).reset();
    unawaited(forgetAtRestData(kv));
  }

  /// Confirms, then resets the vault and hands control back for a clean first run.
  Future<void> _forget() async {
    final confirmed = await _confirmForget();
    if (!confirmed) return;
    await _forgetIdentity();
  }

  String? _nextAccountName() {
    final accounts = ref.read(accountsProvider);
    if (accounts == null) return null;
    final plan = AccountLogic.plan(accounts.changes.value, const LogoutOp());
    final next = plan.ok ? plan.index.activeAccount : null;
    return next == null || (next.isDecoy && next.isPlaceholder) ? null : accountDisplayName(next);
  }

  Future<bool> _confirmForget() {
    final next = _nextAccountName();
    final current = ref.read(accountsProvider)?.changes.value.activeAccount;
    final switching = next != null && current != null;
    final name = current == null
        ? tr('this identity')
        : isolateNymLabel(accountDisplayName(current));
    return showAppConfirm(
      context,
      switching
          ? tr('This permanently deletes {nym} and its data on this device, '
              'and you will switch to {next}. Continue?',
              {'nym': name, 'next': isolateNymLabel(next)})
          : _isBiometric
              ? tr('Without your biometrics, {nym} cannot be recovered. '
                  'Starting over permanently deletes it and its data on this '
                  'device, and you will return to the welcome screen. If you '
                  'saved your nsec somewhere else, you can sign back in with '
                  'it there.', {'nym': name})
              : tr('Without the password or PIN, {nym} cannot be recovered. '
                  'Starting over permanently deletes it and its data on this '
                  'device, and you will return to the welcome screen. If you '
                  'saved your nsec somewhere else, you can sign back in with '
                  'it there.', {'nym': name}),
      title: tr('Forget this identity?'),
      okLabel: switching ? tr('Forget') : tr('Delete and start over'),
      danger: true,
    );
  }

  bool _panicking = false;

  void _panic() {
    if (_panicking) return;
    _panicking = true;
    FocusManager.instance.primaryFocus?.unfocus();
    startLockScreenPanic(context, ref, onComplete: widget.onForget);
  }

  @override
  Widget build(BuildContext context) => VaultGateView(
        controller: _pw,
        biometric: _isBiometric,
        kind: _kind,
        invalidated: _invalidated,
        busy: _busy,
        error: _wait > 0 ? unlockWaitText(_wait) : _error,
        waiting: _wait > 0,
        autofocus: !_passed,
        onUnlock: _unlock,
        onForget: _forget,
        onPanic: _panic,
      );
}

class VaultGateView extends StatelessWidget {
  const VaultGateView({
    super.key,
    required this.controller,
    this.biometric = false,
    this.kind,
    this.invalidated = false,
    this.busy = false,
    this.waiting = false,
    this.error,
    this.autofocus = true,
    this.onUnlock,
    this.onForget,
    this.onPanic,
  });

  final TextEditingController controller;
  final bool biometric;
  final BiometricKind? kind;
  final bool invalidated;
  final bool busy;
  final bool waiting;
  final String? error;
  final bool autofocus;
  final VoidCallback? onUnlock;
  final VoidCallback? onForget;
  final VoidCallback? onPanic;

  @override
  Widget build(BuildContext context) =>
      GateTheme(child: _gateBody(context.nym.gate, biometric));

  Widget _gateBody(NymColors c, bool isBio) {
    return Material(
      color: c.bg,
      child: SetupBackdrop(
        child: SafeArea(
          child: Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(24),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 500),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: _promptChildren(c, isBio),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _wordmark() {
    return PanicHoldDetector(
      key: const Key('vaultWordmarkPanic'),
      onHold: () => onPanic?.call(),
      child: const Padding(
        padding: EdgeInsets.only(bottom: NymSpace.s6),
        child: NymchatWordmark(),
      ),
    );
  }

  Widget _title(NymColors c, String text) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Text(
        text,
        textAlign: TextAlign.center,
        style: TextStyle(
          color: c.textDim,
          fontSize: NymType.xl,
          fontWeight: FontWeight.w600,
          height: 1.3,
        ),
      ),
    );
  }

  Widget _lede(NymColors c, String text, {bool error = false}) {
    return Text(
      text,
      textAlign: TextAlign.center,
      style: TextStyle(
        color: error ? c.danger : c.textDim,
        fontSize: 14,
        height: 1.5,
      ),
    );
  }

  static String _bioLede(BiometricKind kind) => switch (kind) {
        BiometricKind.faceId => tr('Your Nymchat identity is encrypted on this '
            'device. Use Face ID to unlock it.'),
        BiometricKind.touchId => tr('Your Nymchat identity is encrypted on '
            'this device. Use Touch ID to unlock it.'),
        BiometricKind.opticId => tr('Your Nymchat identity is encrypted on '
            'this device. Use Optic ID to unlock it.'),
        BiometricKind.face => tr('Your Nymchat identity is encrypted on this '
            'device. Use your face to unlock it.'),
        BiometricKind.fingerprint => tr('Your Nymchat identity is encrypted '
            'on this device. Use your fingerprint to unlock it.'),
        BiometricKind.iris => tr('Your Nymchat identity is encrypted on this '
            'device. Use your iris to unlock it.'),
        BiometricKind.generic => tr('Your Nymchat identity is encrypted on '
            'this device. Use your biometrics to unlock it.'),
      };

  static String _bioButton(BiometricKind kind) => switch (kind) {
        BiometricKind.faceId => tr('Unlock with Face ID'),
        BiometricKind.touchId => tr('Unlock with Touch ID'),
        BiometricKind.opticId => tr('Unlock with Optic ID'),
        BiometricKind.face => tr('Unlock with face'),
        BiometricKind.fingerprint => tr('Unlock with fingerprint'),
        BiometricKind.iris => tr('Unlock with iris'),
        BiometricKind.generic => tr('Unlock with biometrics'),
      };

  static IconData _bioIcon(BiometricKind kind) => switch (kind) {
        BiometricKind.faceId || BiometricKind.face => Icons.face,
        BiometricKind.opticId || BiometricKind.iris => Icons.remove_red_eye,
        _ => Icons.fingerprint,
      };

  Widget _primary(bool isBio) {
    final shown = kind ?? BiometricKind.generic;
    final bio = isBio && !invalidated;
    return GateButton.primary(
      label: invalidated
          ? tr("Can't unlock?")
          : isBio
              ? _bioButton(shown)
              : tr('Unlock'),
      icon: bio ? _bioIcon(shown) : null,
      labelOpacity: bio && kind == null ? 0 : 1,
      busy: busy,
      onTap: busy || waiting
          ? null
          : invalidated
              ? onForget
              : onUnlock,
    );
  }

  List<Widget> _promptChildren(NymColors c, bool isBio) {
    return [
      _wordmark(),
      _title(c, tr('Unlock your identity')),
      if (isBio)
        Opacity(
          opacity: kind == null ? 0 : 1,
          child: _lede(c, _bioLede(kind ?? BiometricKind.generic)),
        )
      else
        _lede(
            c,
            tr('Your Nymchat identity is encrypted on this device. '
                'Enter your password or PIN to unlock it.')),
      const SizedBox(height: 16),
      if (!isBio)
        ModalChrome.focusRing(
          c,
          child: TextField(
            controller: controller,
            autofocus: autofocus,
            obscureText: true,
            enabled: !busy && !waiting,
            keyboardType: TextInputType.visiblePassword,
            onSubmitted: (_) => onUnlock?.call(),
            decoration: ModalChrome.inputDecoration(c, tr('Password or PIN')),
            style: TextStyle(color: c.inputText, fontSize: 15),
          ),
        ),
      if (error != null)
        Padding(
          padding: const EdgeInsets.only(top: 10),
          child: Text(
            error!,
            textAlign: TextAlign.center,
            style: TextStyle(color: c.danger, fontSize: NymType.md, height: 1.4),
          ),
        ),
      const SizedBox(height: 16),
      _primary(isBio),
      if (!invalidated) ...[
        const SizedBox(height: 8),
        GateButton(
          label:
              isBio ? tr("Can't unlock?") : tr('Forgot your password or PIN?'),
          onTap: busy ? null : onForget,
        ),
      ],
      if (busy)
        Padding(
          padding: const EdgeInsets.only(top: 12),
          child: Text(
            tr('Unlocking…'),
            textAlign: TextAlign.center,
            style: TextStyle(color: c.textDim, fontSize: NymType.md),
          ),
        ),
    ];
  }
}
