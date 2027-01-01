import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/crypto/keys.dart';
import '../../../core/theme/nym_colors.dart';
import '../../../core/theme/nym_metrics.dart';
import '../../../state/settings_provider.dart';
import '../../../widgets/common/app_dialog.dart';
import '../../../widgets/common/dialog_button.dart';
import '../../../widgets/common/brand_buttons.dart';
import '../../../widgets/common/keyboard_inset_dialog.dart';
import '../../i18n/i18n.dart';
import '../gate_buttons.dart';
import '../modal_chrome.dart';
import 'cloudkit_backup_store.dart';
import 'key_backup_config.dart';
import 'key_backup_crypto.dart';
import 'key_backup_reminder.dart';
import 'key_backup_service.dart';
import 'key_backup_store.dart';
import 'passkey_backup_service.dart';

typedef SecretSubmit = Future<String?> Function(String secret);

enum BackupPrompt { pin, password, either, create }

typedef BackupSignIn = Future<void> Function(BackupSecret restored);

Future<void> _completeSignIn(
  BuildContext context,
  BackupSecret restored,
  BackupSignIn signIn,
) async {
  if (restored.pqIgnored && context.mounted) {
    await showAppAlert(
      context,
      tr("The post-quantum recovery code in this backup couldn't be read, so "
          "it was skipped. You'll be signed in with your key. If you have "
          'your nympq1… code, paste it in View or Edit Nym\u2019s Details.'),
      title: tr('Recovery code skipped'),
    );
  }
  await signIn(restored);
}

String keyBackupRemoveLabel(BackupCloud cloud) => switch (cloud) {
      BackupCloud.google => tr('Remove Google backups'),
      BackupCloud.apple => tr('Remove Apple backups'),
    };

String _passwordWarning(BackupCloud cloud) => tr(
    'Your key stays yours. {provider} only stores an encrypted copy that it '
    "can't read without this password. The password can't be recovered: if "
    'you forget it, the backup is lost. Anyone who has both your {provider} '
    'account and this password can get your key.',
    {'provider': cloud.label});

String backupPasswordProblemText(BackupPasswordProblem problem) =>
    switch (problem) {
      BackupPasswordProblem.length => tr(
          'Use 12 to 128 characters. A few unrelated words work well.'),
      BackupPasswordProblem.digits =>
        tr('Use letters or words too, not only digits.'),
      BackupPasswordProblem.same =>
        tr('Use more than a few different characters.'),
    };

String? _promptProblem(BackupPrompt prompt, String typed) {
  switch (prompt) {
    case BackupPrompt.create:
      final problem = backupPasswordProblem(typed);
      return problem == null ? null : backupPasswordProblemText(problem);
    case BackupPrompt.pin:
      return isValidBackupPin(typed)
          ? null
          : tr('The PIN must be 4 to 8 digits.');
    case BackupPrompt.password:
      return isBackupPasswordLength(typed)
          ? null
          : backupPasswordProblemText(BackupPasswordProblem.length);
    case BackupPrompt.either:
      return isValidBackupPin(typed) || isBackupPasswordLength(typed)
          ? null
          : tr('Enter the whole password, or the 4 to 8 digits of the old '
              'PIN.');
  }
}

class KeyBackupSecretDialog extends StatefulWidget {
  const KeyBackupSecretDialog({
    super.key,
    required this.title,
    required this.message,
    required this.submitLabel,
    required this.busyLabel,
    required this.onSubmit,
    required this.prompt,
    this.warning,
    this.throttle,
    this.cancelLabel,
  });

  final String title;
  final String message;
  final String submitLabel;
  final String busyLabel;
  final SecretSubmit onSubmit;
  final BackupPrompt prompt;
  final String? warning;
  final PinThrottle? throttle;
  final String? cancelLabel;

  bool get create => prompt == BackupPrompt.create;

  static Future<bool> show(BuildContext context, KeyBackupSecretDialog dialog) async {
    final res = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      barrierColor: Colors.black.withValues(alpha: 0.7),
      builder: (_) => dialog,
    );
    return res ?? false;
  }

  @override
  State<KeyBackupSecretDialog> createState() => _KeyBackupSecretDialogState();
}

class _KeyBackupSecretDialogState extends State<KeyBackupSecretDialog> {
  final _pin = TextEditingController();
  final _pin2 = TextEditingController();
  String? _error;
  bool _busy = false;
  Timer? _ticker;

  @override
  void initState() {
    super.initState();
    _startTickerIfThrottled();
  }

  @override
  void dispose() {
    _ticker?.cancel();
    _pin.clear();
    _pin2.clear();
    _pin.dispose();
    _pin2.dispose();
    super.dispose();
  }

  Duration get _wait => widget.throttle?.remaining ?? Duration.zero;

  void _startTickerIfThrottled() {
    _ticker?.cancel();
    if (_wait == Duration.zero) return;
    _ticker = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted) return;
      if (_wait == Duration.zero) t.cancel();
      setState(() {});
    });
  }

  Future<void> _submit() async {
    if (_busy || _wait > Duration.zero) return;
    final pin = _pin.text;
    final problem = _promptProblem(widget.prompt, pin);
    if (problem != null) {
      setState(() => _error = problem);
      return;
    }
    if (widget.create && pin != _pin2.text) {
      setState(() => _error = tr('The two passwords do not match.'));
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    String? error;
    try {
      error = await widget.onSubmit(pin);
    } catch (_) {
      error = tr('Something went wrong. Please try again.');
    }
    if (!mounted) return;
    if (error == null) {
      _pin.clear();
      _pin2.clear();
      Navigator.of(context).pop(true);
      return;
    }
    _pin.clear();
    _pin2.clear();
    setState(() {
      _busy = false;
      _error = error;
    });
    _startTickerIfThrottled();
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final wait = _wait;
    final waitSeconds = (wait.inMilliseconds / 1000).ceil();
    return KeyboardInsetDialog(
      child: Padding(
        padding: const EdgeInsets.all(20),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 420),
          child: Material(
            color: Colors.transparent,
            child: ModalChrome.box(
              c,
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(32),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _header(c, widget.title),
                    Text(
                      widget.message,
                      style: TextStyle(
                          color: c.textDim, fontSize: 13, height: 1.5),
                    ),
                    if (widget.warning != null) ...[
                      const SizedBox(height: 12),
                      Text(
                        widget.warning!,
                        key: const Key('keyBackupPinWarning'),
                        style: TextStyle(
                            color: c.warning, fontSize: 12, height: 1.45),
                      ),
                    ],
                    const SizedBox(height: 16),
                    _field(c, _pin, const Key('keyBackupPin'),
                        switch (widget.prompt) {
                          BackupPrompt.create =>
                            tr('Password (at least 12 characters)'),
                          BackupPrompt.password => tr('Password'),
                          BackupPrompt.either => tr('Password or old PIN'),
                          BackupPrompt.pin => tr('PIN'),
                        }),
                    if (widget.create) ...[
                      const SizedBox(height: 10),
                      _field(c, _pin2, const Key('keyBackupPinConfirm'),
                          tr('Enter the password again')),
                    ],
                    if (_error != null) ...[
                      const SizedBox(height: 8),
                      Text(_error!,
                          key: const Key('keyBackupPinError'),
                          style: TextStyle(color: c.danger, fontSize: 12)),
                    ],
                    if (wait > Duration.zero) ...[
                      const SizedBox(height: 8),
                      Text(
                        tr('Too many wrong tries. Try again in {seconds} s.',
                            {'seconds': waitSeconds}),
                        key: const Key('keyBackupPinWait'),
                        style: TextStyle(color: c.textDim, fontSize: 12),
                      ),
                    ],
                    if (_busy) ...[
                      const SizedBox(height: 12),
                      Row(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          SizedBox(
                            width: 16,
                            height: 16,
                            child: CircularProgressIndicator(
                                strokeWidth: 2, color: c.primary),
                          ),
                          const SizedBox(width: 10),
                          Text(widget.busyLabel,
                              style: TextStyle(color: c.textDim, fontSize: 13)),
                        ],
                      ),
                    ],
                    const SizedBox(height: 24),
                    DialogActions(
                      children: [
                        ModalChrome.iconButton(
                          c,
                          widget.cancelLabel ?? tr('Cancel'),
                          _busy ? null : () => Navigator.of(context).pop(false),
                        ),
                        ModalChrome.sendButton(
                          c,
                          widget.submitLabel,
                          _busy || wait > Duration.zero ? null : _submit,
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _header(NymColors c, String title) => Container(
        padding: const EdgeInsets.only(bottom: 14),
        margin: const EdgeInsets.only(bottom: 20),
        decoration: BoxDecoration(
          border: Border(bottom: BorderSide(color: c.glassBorder)),
        ),
        child: Text(
          title.toUpperCase(),
          style: TextStyle(
            color: c.primary,
            fontSize: 20,
            fontWeight: FontWeight.w700,
            letterSpacing: 1.5,
          ),
        ),
      );

  Widget _field(
      NymColors c, TextEditingController ctl, Key key, String hint) {
    return ModalChrome.focusRing(
      c,
      child: TextField(
        key: key,
        controller: ctl,
        enabled: !_busy,
        obscureText: true,
        autocorrect: false,
        enableSuggestions: false,
        keyboardType: widget.prompt == BackupPrompt.pin
            ? TextInputType.number
            : TextInputType.text,
        maxLength:
            widget.prompt == BackupPrompt.pin ? 8 : kBackupPasswordMax,
        inputFormatters: [
          if (widget.prompt == BackupPrompt.pin)
            FilteringTextInputFormatter.digitsOnly,
        ],
        onSubmitted: (_) => _submit(),
        style: TextStyle(color: c.inputText, fontSize: 15),
        decoration:
            ModalChrome.inputDecoration(c, hint).copyWith(counterText: ''),
      ),
    );
  }
}

Future<BackupCandidate?> showBackupCandidatePicker(
    BuildContext context, List<BackupCandidate> candidates) {
  return showDialog<BackupCandidate>(
    context: context,
    barrierColor: Colors.black.withValues(alpha: 0.7),
    builder: (ctx) {
      final c = ctx.nym;
      return KeyboardInsetDialog(
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: Material(
              color: Colors.transparent,
              child: ModalChrome.box(
                c,
                child: SingleChildScrollView(
                  padding: const EdgeInsets.all(32),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Text(
                        tr('Choose an account').toUpperCase(),
                        style: TextStyle(
                          color: c.primary,
                          fontSize: 20,
                          fontWeight: FontWeight.w700,
                          letterSpacing: 1.5,
                        ),
                      ),
                      const SizedBox(height: 12),
                      Text(
                        tr('More than one backed-up key opened. Pick the one to '
                            'sign in with.'),
                        style: TextStyle(
                            color: c.textDim, fontSize: 13, height: 1.5),
                      ),
                      const SizedBox(height: 16),
                      for (var i = 0; i < candidates.length; i++) ...[
                        if (i > 0) const SizedBox(height: 8),
                        InkWell(
                          key: Key('keyBackupCandidate$i'),
                          borderRadius: NymRadius.rsm,
                          onTap: () => Navigator.of(ctx).pop(candidates[i]),
                          child: Container(
                            padding: const EdgeInsets.symmetric(
                                horizontal: 14, vertical: 12),
                            decoration: BoxDecoration(
                              color: Colors.white.withValues(alpha: 0.05),
                              borderRadius: NymRadius.rsm,
                              border: Border.all(color: c.glassBorder),
                            ),
                            child: Text(
                              shortNpub(candidates[i].npub),
                              style: TextStyle(
                                color: c.textBright,
                                fontSize: 14,
                                fontFamily: 'monospace',
                              ),
                            ),
                          ),
                        ),
                      ],
                      const SizedBox(height: 24),
                      Center(
                        child: ModalChrome.iconButton(
                            c, tr('Cancel'), () => Navigator.of(ctx).pop()),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    },
  );
}

const String kICloudSignInMessage =
    'Sign in to iCloud in the Settings app to use your Apple backup, then '
    'try again.';

const String kICloudFullMessage =
    'Your iCloud storage is full. Free up space and try again.';

String _errorMessage(Object e, BackupCloud cloud) {
  if (e is KeyBackupICloudUnavailable) return tr(kICloudSignInMessage);
  if (e is KeyBackupICloudFull) return tr(kICloudFullMessage);
  if (e is KeyBackupAuthExpired) {
    return tr('{provider} did not grant access. Please sign in again.',
        {'provider': cloud.label});
  }
  return tr("Couldn't reach {provider}. Check your connection and try again.",
      {'provider': cloud.label});
}

Future<(KeyBackupSession, List<BackupEntry>)?> _openSession(
    BuildContext context, WidgetRef ref, KeyBackupStore store) async {
  final deriver = ref.read(keyBackupDeriverProvider);
  try {
    final session = await KeyBackupSession.open(store, deriver: deriver);
    final entries = await session.load();
    return (session, entries);
  } on KeyBackupCanceled {
    return null;
  } catch (e) {
    if (context.mounted) {
      await showAppAlert(
        context,
        e is KeyBackupAuthExpired ||
                e is KeyBackupICloudUnavailable ||
                e is KeyBackupICloudFull
            ? _errorMessage(e, store.cloud)
            : tr("Couldn't sign in with {provider}. Please try again.",
                {'provider': store.cloud.label}),
      );
    }
    return null;
  }
}

Future<bool> runKeyBackupSignIn(
  BuildContext context,
  WidgetRef ref,
  KeyBackupStore store,
  BackupSignIn signIn,
) async {
  final cloud = store.cloud;
  final opened = await _openSession(context, ref, store);
  if (opened == null || !context.mounted) return false;
  final (session, entries) = opened;
  final legacy = _LegacyBackups(ref, store);
  final legacyEntries = await legacy.entries();
  if (!context.mounted) return false;

  if (entries.isNotEmpty || legacyEntries.isNotEmpty) {
    final throttle = PinThrottle.forCloud(cloud);
    final prompt = _promptFor(entries, legacyEntries);
    var found = const <BackupCandidate>[];
    var fromLegacy = false;
    var byPin = false;
    var pin = '';
    final ok = await KeyBackupSecretDialog.show(
      context,
      KeyBackupSecretDialog(
        title: tr('Open your backup'),
        message: _unlockMessage(prompt, cloud),
        prompt: prompt,
        submitLabel: tr('Unlock'),
        busyLabel: tr('Unlocking…'),
        throttle: throttle,
        onSubmit: (typed) async {
          byPin = isValidBackupPin(typed);
          pin = byPin ? typed : '';
          try {
            found = await session.openWith(typed, entries);
            fromLegacy = false;
            if (found.isEmpty && byPin && legacyEntries.isNotEmpty) {
              found = await legacy.open(typed, legacyEntries);
              fromLegacy = true;
            }
          } on KeyBackupCanceled {
            return tr("Couldn't sign in with {provider}. Please try again.",
                {'provider': cloud.label});
          } catch (e) {
            return _errorMessage(e, cloud);
          }
          if (found.isEmpty) {
            throttle.fail();
            return byPin ? tr('Wrong PIN') : tr('Wrong password');
          }
          throttle.reset();
          return null;
        },
      ),
    );
    if (!ok || found.isEmpty || !context.mounted) return false;
    var strong = true;
    if (byPin) {
      final relocked = await _relockBackups(context, session, found,
          removeOld: fromLegacy ? legacy.delete : session.deleteEntries,
          afterwards: fromLegacy || legacyEntries.isEmpty
              ? null
              : () => legacy.deleteOpened(
                  pin, legacyEntries, {for (final c in found) c.pubkeyHex}));
      if (relocked == null || !context.mounted) return false;
      strong = relocked;
    }
    var chosen = found.first;
    if (found.length > 1) {
      final picked = await showBackupCandidatePicker(context, found);
      if (picked == null) return false;
      chosen = picked;
    }
    found = const [];
    if (!context.mounted) return false;
    await _completeSignIn(
        context,
        BackupSecret(
            secretHex: chosen.secretHex,
            pqCode: chosen.pqCode,
            pqIgnored: chosen.pqIgnored,
            strong: strong),
        signIn);
    return true;
  }

  BackupSecret? created;
  final ok = await KeyBackupSecretDialog.show(
    context,
    KeyBackupSecretDialog(
      title: tr('Choose a backup password'),
      message: tr(
          'No Nymchat key is backed up in this {provider} account yet. '
          'Nymchat will create a new key on this device and back it up '
          'encrypted with a password you choose.',
          {'provider': cloud.label}),
      warning: _passwordWarning(cloud),
      submitLabel: tr('Create and back up'),
      busyLabel: tr('Encrypting…'),
      prompt: BackupPrompt.create,
      onSubmit: (password) async {
        final sk = generatePrivateKey();
        final secretHex = bytesToHex(sk);
        wipeBytes(sk);
        final pqCode = newBackupPqCode();
        try {
          await session.upload(password, secretHex, pqCode: pqCode);
        } catch (e) {
          return _errorMessage(e, cloud);
        }
        created = BackupSecret(
            secretHex: secretHex, pqCode: pqCode, created: true, strong: true);
        return null;
      },
    ),
  );
  final secret = created;
  if (!ok || secret == null || !context.mounted) return false;
  await signIn(secret);
  return true;
}

BackupPrompt _promptFor(
    List<BackupEntry> entries, List<BackupEntry> legacyEntries) {
  final old = entries.where((e) => isOldBackup(e.payload ?? '')).length;
  if (old == 0 && legacyEntries.isEmpty) return BackupPrompt.password;
  return old == entries.length ? BackupPrompt.pin : BackupPrompt.either;
}

String _unlockMessage(BackupPrompt prompt, BackupCloud cloud) =>
    switch (prompt) {
      BackupPrompt.pin => tr(
          'Enter the PIN you chose when you backed up your key to {provider}.',
          {'provider': cloud.label}),
      BackupPrompt.either => tr(
          'Enter the password you chose when you backed up your key to '
          '{provider}, or the PIN of an older backup.',
          {'provider': cloud.label}),
      _ => tr(
          'Enter the password you chose when you backed up your key to '
          '{provider}.',
          {'provider': cloud.label}),
    };

Future<bool?> _relockBackups(
  BuildContext context,
  KeyBackupSession session,
  List<BackupCandidate> found, {
  required Future<void> Function(List<BackupEntry>) removeOld,
  Future<void> Function()? afterwards,
}) async {
  final cloud = session.store.cloud;
  var failed = false;
  final ok = await KeyBackupSecretDialog.show(
    context,
    KeyBackupSecretDialog(
      title: tr('Choose a longer password'),
      message: tr(
          'This backup is locked with a short PIN, which someone who gets into '
          'your {provider} account could guess. Choose a password to lock it '
          'again. The old copy is then deleted.',
          {'provider': cloud.label}),
      warning: _passwordWarning(cloud),
      submitLabel: tr('Re-encrypt'),
      busyLabel: tr('Encrypting…'),
      prompt: BackupPrompt.create,
      onSubmit: (password) async {
        try {
          for (final c in found) {
            await session.upload(password, c.secretHex, pqCode: c.pqCode);
            await removeOld(c.entries);
          }
        } catch (_) {
          failed = true;
        }
        if (!failed && afterwards != null) {
          try {
            await afterwards();
          } catch (_) {}
        }
        return null;
      },
    ),
  );
  if (!ok) return null;
  if (failed && context.mounted) {
    await showAppAlert(
      context,
      tr("Your key opened, but the backup couldn't be locked again with the "
          "new password. You'll be signed in now. Back up again from View or "
          "Edit Nym\u2019s Details, or your old PIN stays the only lock on it."),
      title: tr('Backup not updated yet'),
    );
  }
  return !failed;
}

Future<bool> _clearOldBackups(
  BuildContext context,
  KeyBackupSession session,
  List<BackupEntry> old,
  String pubkeyHex,
) async {
  final cloud = session.store.cloud;
  final throttle = PinThrottle.forCloud(cloud);
  var mine = const <BackupEntry>[];
  final ok = await KeyBackupSecretDialog.show(
    context,
    KeyBackupSecretDialog(
      title: tr('Delete the old backup'),
      message: tr(
          'Your {provider} account still holds a backup locked with a short '
          'PIN. Enter that PIN to delete the old copies of this key.',
          {'provider': cloud.label}),
      submitLabel: tr('Delete'),
      cancelLabel: tr('Skip'),
      busyLabel: tr('Unlocking…'),
      prompt: BackupPrompt.pin,
      throttle: throttle,
      onSubmit: (pin) async {
        try {
          mine = await session.entriesFor(pin, old, pubkeyHex);
        } catch (e) {
          return _errorMessage(e, cloud);
        }
        if (mine.isEmpty) {
          throttle.fail();
          return tr('Wrong PIN, or no backup of this key uses it.');
        }
        throttle.reset();
        return null;
      },
    ),
  );
  if (!ok) {
    if (!context.mounted) return false;
    final sure = await showAppConfirm(
      context,
      old.length == 1
          ? tr("Nymchat can't tell which key the old backup holds without its "
              "PIN. Delete it only if you don't need it: if it holds another "
              'key, that copy is gone for good.')
          : tr("Nymchat can't tell which keys the {count} old backups hold "
              "without their PIN. Delete them only if you don't need them: if "
              'they hold another key, those copies are gone for good.',
              {'count': old.length}),
      title: tr('Delete without the PIN?'),
      okLabel: tr('Delete'),
      cancelLabel: tr('Keep'),
      danger: true,
    );
    if (!sure) return false;
    mine = old;
  }
  try {
    await session.deleteEntries(mine);
    return true;
  } catch (e) {
    if (context.mounted) await showAppAlert(context, _errorMessage(e, cloud));
    return false;
  }
}

Future<bool> runKeyBackupCreate(
  BuildContext context,
  WidgetRef ref,
  KeyBackupStore store, {
  required String secretHex,
  required String pubkeyHex,
  String? pqCode,
}) async {
  final cloud = store.cloud;
  final opened = await _openSession(context, ref, store);
  if (opened == null || !context.mounted) return false;
  final (session, entries) = opened;
  var canceled = false;
  final ok = await KeyBackupSecretDialog.show(
    context,
    KeyBackupSecretDialog(
      title: tr('Choose a backup password'),
      message: tr(
          'Choose a password to encrypt your key before it is stored in your '
          '{provider} account.',
          {'provider': cloud.label}),
      warning: _passwordWarning(cloud),
      submitLabel: tr('Back up'),
      busyLabel: tr('Encrypting…'),
      prompt: BackupPrompt.create,
      onSubmit: (password) async {
        try {
          final existing =
              await session.entriesFor(password, entries, pubkeyHex);
          if (existing.isNotEmpty) {
            if (!context.mounted) return null;
            final replace = await showAppConfirm(
              context,
              tr('This key is already backed up to {provider} with this '
                  'password. Replace the existing backup?',
                  {'provider': cloud.label}),
              title: tr('Replace backup?'),
              okLabel: tr('Replace'),
            );
            if (!replace) {
              canceled = true;
              return null;
            }
          }
          await session.upload(password, secretHex, pqCode: pqCode);
          await session.deleteEntries(existing);
        } catch (e) {
          return _errorMessage(e, cloud);
        }
        return null;
      },
    ),
  );
  if (!ok || canceled || !context.mounted) return false;
  final old = [
    for (final e in entries)
      if (isOldBackup(e.payload ?? '')) e,
  ];
  final clean = old.isEmpty ||
      await _clearOldBackups(context, session, old, pubkeyHex);
  if (!context.mounted) return true;
  if (clean) KeyBackupReminder(ref.read(keyValueStoreProvider)).done(pubkeyHex);
  await showAppAlert(
    context,
    tr('Your key is backed up to {provider}. Use "Continue with {provider}" '
        'and your password to sign in on another device.',
        {'provider': cloud.label}),
    title: tr('Backup complete'),
  );
  return true;
}

Future<bool> runKeyBackupRemove(
  BuildContext context,
  WidgetRef ref,
  KeyBackupStore store, {
  required String pubkeyHex,
}) async {
  final cloud = store.cloud;
  final opened = await _openSession(context, ref, store);
  if (opened == null || !context.mounted) return false;
  final (session, entries) = opened;
  final legacy = _LegacyBackups(ref, store);
  final legacyEntries = await legacy.entries();
  if (!context.mounted) return false;
  if (entries.isEmpty && legacyEntries.isEmpty) {
    await showAppAlert(
      context,
      tr('There are no Nymchat backups in this {provider} account.',
          {'provider': cloud.label}),
    );
    return false;
  }
  final throttle = PinThrottle.forCloud(cloud);
  final prompt = _promptFor(entries, legacyEntries);
  var matches = const <BackupEntry>[];
  var legacyMatches = const <BackupEntry>[];
  final ok = await KeyBackupSecretDialog.show(
    context,
    KeyBackupSecretDialog(
      title: tr('Remove backups'),
      message: switch (prompt) {
        BackupPrompt.pin => tr(
            'Enter the backup PIN. Every backup of this key in your {provider} '
            'account that opens with it will be deleted.',
            {'provider': cloud.label}),
        BackupPrompt.either => tr(
            'Enter the backup password, or the PIN of an older backup. Every '
            'backup of this key in your {provider} account that opens with it '
            'will be deleted.',
            {'provider': cloud.label}),
        _ => tr(
            'Enter the backup password. Every backup of this key in your '
            '{provider} account that opens with it will be deleted.',
            {'provider': cloud.label}),
      },
      submitLabel: tr('Continue'),
      busyLabel: tr('Unlocking…'),
      prompt: prompt,
      throttle: throttle,
      onSubmit: (typed) async {
        final pin = isValidBackupPin(typed);
        try {
          matches = await session.entriesFor(typed, entries, pubkeyHex);
          legacyMatches = legacyEntries.isEmpty || !pin
              ? const <BackupEntry>[]
              : await legacy.entriesFor(typed, legacyEntries, pubkeyHex);
        } on KeyBackupCanceled {
          return tr("Couldn't sign in with {provider}. Please try again.",
              {'provider': cloud.label});
        } catch (e) {
          return _errorMessage(e, cloud);
        }
        if (matches.isEmpty && legacyMatches.isEmpty) {
          throttle.fail();
          return pin
              ? tr('Wrong PIN, or no backup of this key uses it.')
              : tr('Wrong password, or no backup of this key uses it.');
        }
        throttle.reset();
        return null;
      },
    ),
  );
  if (!ok || (matches.isEmpty && legacyMatches.isEmpty) || !context.mounted) {
    return false;
  }
  final confirmed = await showAppConfirm(
    context,
    tr('Delete {count} backup(s) of this key from {provider}? This device '
        'keeps working, but you will not be able to restore from them.',
        {'count': matches.length + legacyMatches.length, 'provider': cloud.label}),
    title: tr('Remove backups'),
    okLabel: tr('Delete'),
    danger: true,
  );
  if (!confirmed || !context.mounted) return false;
  try {
    await session.deleteEntries(matches);
    await legacy.delete(legacyMatches);
  } catch (e) {
    if (context.mounted) await showAppAlert(context, _errorMessage(e, cloud));
    return false;
  }
  if (!context.mounted) return true;
  await showAppAlert(
    context,
    tr('Backups removed from {provider}.', {'provider': cloud.label}),
  );
  return true;
}

class _LegacyBackups {
  _LegacyBackups(this._ref, KeyBackupStore store)
      : _store =
            store is LegacyBackupSource ? (store as LegacyBackupSource).legacy : null;

  final WidgetRef _ref;
  final KeyBackupStore? _store;
  KeyBackupSession? _session;

  Future<List<BackupEntry>> entries() async {
    final store = _store;
    if (store == null) return const <BackupEntry>[];
    try {
      return await store.list();
    } catch (_) {
      return const <BackupEntry>[];
    }
  }

  Future<KeyBackupSession> _open() async => _session ??= await KeyBackupSession
      .open(_store!, deriver: _ref.read(keyBackupDeriverProvider));

  Future<List<BackupCandidate>> open(
          String pin, List<BackupEntry> entries) async =>
      (await _open()).openWith(pin, entries);

  Future<List<BackupEntry>> entriesFor(
          String pin, List<BackupEntry> entries, String pubkeyHex) async =>
      (await _open()).entriesFor(pin, entries, pubkeyHex);

  Future<void> deleteOpened(
      String pin, List<BackupEntry> entries, Set<String> pubkeys) async {
    for (final c in await open(pin, entries)) {
      if (pubkeys.contains(c.pubkeyHex)) await delete(c.entries);
    }
  }

  Future<void> delete(List<BackupEntry> entries) async {
    if (entries.isEmpty) return;
    await (await _open()).deleteEntries(entries);
  }
}

String passkeyErrorMessage(PasskeyBackupError error, {bool? googleSignIn}) =>
    switch (error) {
      PasskeyBackupError.notFound ||
      PasskeyBackupError.noCredential =>
        tr('No key backup is linked to this passkey.'),
      PasskeyBackupError.unsupported =>
        (googleSignIn ?? KeyBackupConfig.environment.googleSignIn)
            ? tr("This passkey provider can't hold a key backup. Try a "
                'different passkey provider, or use Continue with Google.')
            : tr("This passkey provider can't hold a key backup. Try a "
                'different passkey provider.'),
      PasskeyBackupError.blobFailed => tr(
          "The passkey didn't save the backup. Try again, or use a different "
          'passkey provider.'),
      PasskeyBackupError.publishFailed => tr(
          "Couldn't reach any relay to save the backup. Check your connection "
          'and try again.'),
      PasskeyBackupError.rp =>
        tr("Passkeys aren't set up for this app yet."),
      PasskeyBackupError.exists =>
        tr('This passkey is already registered here. Choose another one.'),
      PasskeyBackupError.canceled ||
      PasskeyBackupError.other =>
        tr('Something went wrong with the passkey backup. Please try again.'),
    };

PasskeyBackupError _passkeyError(Object e) =>
    e is PasskeyBackupException ? e.error : PasskeyBackupError.other;

Future<bool> runPasskeySignIn(
  BuildContext context,
  PasskeyBackupService service,
  BackupSignIn signIn,
) async {
  BackupSecret secret;
  try {
    secret = await service.restore();
  } catch (e) {
    final error = _passkeyError(e);
    if (!context.mounted) return false;
    if (error == PasskeyBackupError.canceled ||
        error == PasskeyBackupError.noCredential ||
        error == PasskeyBackupError.notFound) {
      final create = await showAppConfirm(
        context,
        error == PasskeyBackupError.canceled
            ? tr('No passkey was chosen. Create a new key and back it up with '
                'a passkey?')
            : tr('No key backup is linked to this passkey. Create a new key '
                'and back it up with a passkey?'),
        title: tr('Passkey backup'),
        okLabel: tr('Create new key'),
      );
      if (!create || !context.mounted) return false;
      return runPasskeyCreateNewKey(context, service, signIn);
    }
    await showAppAlert(context, passkeyErrorMessage(error),
        title: tr('Passkey backup'));
    return false;
  }
  if (!context.mounted) return false;
  await _completeSignIn(context, secret, signIn);
  return true;
}

Future<bool> runPasskeyCreateNewKey(
  BuildContext context,
  PasskeyBackupService service,
  BackupSignIn signIn,
) async {
  final sk = generatePrivateKey();
  final secretHex = bytesToHex(sk);
  final pubkeyHex = getPublicKeyHex(sk);
  wipeBytes(sk);
  final pqCode = newBackupPqCode();
  try {
    await service.backUp(
        secretHex: secretHex, pubkeyHex: pubkeyHex, pqCode: pqCode);
  } catch (e) {
    if (_passkeyError(e) == PasskeyBackupError.canceled) return false;
    if (!context.mounted) return false;
    await showAppAlert(
      context,
      tr("Your new key was created, but its passkey backup didn't complete. "
          "You'll be signed in now. To try again, open View or Edit Nym\u2019s "
          'Details and choose Back up with a passkey.'),
      title: tr('Passkey backup'),
    );
  }
  await signIn(
      BackupSecret(secretHex: secretHex, pqCode: pqCode, created: true));
  return true;
}

Future<bool> runPasskeyBackup(
  BuildContext context,
  PasskeyBackupService service, {
  required String secretHex,
  required String pubkeyHex,
  String? pqCode,
}) async {
  try {
    await service.backUp(
        secretHex: secretHex, pubkeyHex: pubkeyHex, pqCode: pqCode);
  } catch (e) {
    final error = _passkeyError(e);
    if (error == PasskeyBackupError.canceled || !context.mounted) return false;
    await showAppAlert(context, passkeyErrorMessage(error),
        title: tr('Passkey backup'));
    return false;
  }
  if (!context.mounted) return true;
  await showAppAlert(
    context,
    tr('Your key is backed up with this passkey. Your key stays yours: the '
        'backup is encrypted, and only this passkey can unlock it. To restore '
        'it on another device where the passkey is available, choose Continue '
        'with a passkey.'),
    title: tr('Backed up'),
  );
  return true;
}

class KeyBackupSignInButtons extends ConsumerStatefulWidget {
  const KeyBackupSignInButtons({
    super.key,
    required this.onSecret,
  });

  final BackupSignIn onSecret;

  @override
  ConsumerState<KeyBackupSignInButtons> createState() =>
      _KeyBackupSignInButtonsState();
}

class _KeyBackupSignInButtonsState
    extends ConsumerState<KeyBackupSignInButtons> {
  String? _busy;

  Future<void> _run(String id, Future<void> Function() flow) async {
    if (_busy != null) return;
    setState(() => _busy = id);
    try {
      await flow();
    } catch (_) {
      if (mounted) {
        await showAppAlert(
            context, tr('Something went wrong. Please try again.'));
      }
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  VoidCallback? _tap(String id, Future<void> Function() flow) =>
      _busy == null ? () => _run(id, flow) : null;

  Widget _cloudButton(KeyBackupStore store) {
    final id = store.cloud.name;
    final onPressed = _tap(
        id, () => runKeyBackupSignIn(context, ref, store, widget.onSecret));
    return KeyedSubtree(
      key: Key('keyBackupContinue_$id'),
      child: switch (store.cloud) {
        BackupCloud.apple =>
          AppleButton(onPressed: onPressed, busy: _busy == id),
        BackupCloud.google =>
          GoogleButton(onPressed: onPressed, busy: _busy == id),
      },
    );
  }

  Widget _passkeyButton(PasskeyBackupService passkey) => KeyedSubtree(
        key: const Key('keyBackupContinue_passkey'),
        child: PasskeyButton(
          label: tr('Continue with a passkey'),
          busy: _busy == 'passkey',
          onPressed: _tap('passkey',
              () => runPasskeySignIn(context, passkey, widget.onSecret)),
        ),
      );

  @override
  Widget build(BuildContext context) {
    final stores = ref.watch(keyBackupStoresProvider);
    final passkeyReady =
        ref.watch(passkeyBackupAvailableProvider).valueOrNull == true;
    final passkey = passkeyReady ? ref.watch(passkeyBackupServiceProvider) : null;
    if (stores.isEmpty && passkey == null) return const SizedBox.shrink();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: [
        for (final store in stores) ...[
          if (store != stores.first) const SizedBox(height: brandButtonGap),
          _cloudButton(store),
        ],
        if (passkey != null) ...[
          if (stores.isNotEmpty) const SizedBox(height: brandButtonGap),
          _passkeyButton(passkey),
        ],
        const SizedBox(height: 8),
        KeyBackupHint(
          stores.isEmpty
              ? tr('A passkey can hold an encrypted copy of your key, with no '
                  'password. It syncs through your passkey provider.')
              : tr('Your key stays yours. Google or Apple only keeps an '
                  'encrypted copy, locked with a password they never see, so '
                  'you can sign in again on another device.'),
        ),
        GateFold(
          label: tr('Learn more'),
          children: [
            for (final store in stores)
              KeyBackupHint(switch (store.cloud) {
                BackupCloud.google =>
                  tr('Your key is still made on this device and stays yours. '
                      'Google only keeps a copy of it, encrypted with a '
                      'password you choose, and cannot read it without that '
                      'password. It sits in a hidden app folder of your Google Drive that '
                      'only Nymbot and Nymchat can see, and never reaches our '
                      'servers.'),
                BackupCloud.apple =>
                  tr('Your key is still made on this device and stays yours. '
                      'Apple only keeps a copy of it in your iCloud, encrypted '
                      'with a password you choose, and cannot read it without '
                      'that password. The same backup opens in the Nymchat iPhone app '
                      'and in any browser, and never reaches our servers.'),
              }),
            if (passkey != null)
              KeyBackupHint(
                  tr('No password to remember: your passkey protects your key. An '
                      'encrypted copy is kept on Nostr relays under a separate '
                      'key that is not linked to your account, and only your '
                      'passkey can find and open it.')),
          ],
        ),
      ],
    );
  }
}

class KeyBackupHint extends StatelessWidget {
  const KeyBackupHint(this.text, {super.key});

  final String text;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(top: 6),
        child: Text(text,
            style: TextStyle(
                color: context.nym.textDim,
                fontSize: NymType.md,
                height: 1.5)),
      );
}
