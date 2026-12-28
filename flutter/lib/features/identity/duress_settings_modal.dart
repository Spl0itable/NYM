import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/nym_colors.dart';
import '../../services/nostr/nym_generator.dart';
import '../../widgets/common/app_dialog.dart';
import '../../widgets/common/dialog_button.dart';
import '../../widgets/common/keyboard_inset_dialog.dart';
import '../../widgets/common/nym_label.dart' show isolateNymLabel;
import '../../widgets/common/nym_sheet.dart';
import '../accounts/account_host.dart';
import '../accounts/account_switcher.dart' show accountDisplayName;
import '../i18n/i18n.dart';
import 'duress.dart';
import 'modal_chrome.dart';
import 'vault_settings_modal.dart';

const String duressHint =
    'A second PIN that opens a decoy identity instead of yours, in case '
    'someone makes you unlock Nymchat. It can also erase your real identities '
    'from this device.';

class DuressSettingsModal extends ConsumerStatefulWidget {
  const DuressSettingsModal({super.key, this.step2 = false});

  final bool step2;

  static Future<void> open(BuildContext context, {bool step2 = false}) =>
      showNymSheet<void>(
        context,
        (_) => DuressSettingsModal(step2: step2),
        barrierColor: Colors.black.withValues(alpha: 0.7),
      );

  @override
  ConsumerState<DuressSettingsModal> createState() =>
      _DuressSettingsModalState();
}

class _DuressSettingsModalState extends ConsumerState<DuressSettingsModal> {
  final _nym = TextEditingController();
  final _pin = TextEditingController();
  final _pin2 = TextEditingController();
  bool _erase = false;
  bool _busy = false;
  bool _fresh = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _nym.text = NymGenerator().generate('0' * 64).split('#').first;
    _erase = ref.read(duressProvider)?.duress.state.erase ?? false;
  }

  @override
  void dispose() {
    _nym.dispose();
    _pin.dispose();
    _pin2.dispose();
    super.dispose();
  }

  void _close() => Navigator.of(context).pop();

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final host = ref.watch(duressProvider);
    if (host == null) return const SizedBox.shrink();
    final store = host.duress;
    final state = store.state;
    final view = state.on
        ? _onView(c, store, state)
        : store.ready
            ? _setupView(c, store)
            : _needView(c, store);
    return nymSheetOr(
      context,
      SingleChildScrollView(padding: ModalChrome.sheetPadding, child: view),
      (_) => KeyboardInsetDialog(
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
                  child: view,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _column(NymColors c, List<Widget> children, List<Widget> actions) =>
      Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            padding: const EdgeInsets.only(bottom: 14),
            margin: const EdgeInsets.only(bottom: 20),
            decoration: BoxDecoration(
              border: Border(bottom: BorderSide(color: c.glassBorder)),
            ),
            child: Text(
              tr('Duress PIN').toUpperCase(),
              style: TextStyle(
                color: c.primary,
                fontSize: 22,
                fontWeight: FontWeight.w700,
                letterSpacing: 1.5,
              ),
            ),
          ),
          ...children,
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(_error!,
                  style: TextStyle(color: c.danger, fontSize: 12)),
            ),
          const SizedBox(height: 24),
          DialogActions(children: actions),
        ],
      );

  Widget _text(NymColors c, String text) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Text(text,
            style: TextStyle(color: c.textDim, fontSize: 13, height: 1.5)),
      );

  Widget _field(NymColors c, String label, TextEditingController t,
          {bool secret = true, Key? key, VoidCallback? onDone}) =>
      Padding(
        padding: const EdgeInsets.only(bottom: 14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            ModalChrome.formLabel(c, label),
            const SizedBox(height: 6),
            ModalChrome.focusRing(
              c,
              child: TextField(
                key: key,
                controller: t,
                obscureText: secret,
                enabled: !_busy,
                maxLength: secret ? null : 20,
                keyboardType: secret ? TextInputType.visiblePassword : null,
                onSubmitted: onDone == null ? null : (_) => onDone(),
                style: TextStyle(color: c.inputText, fontSize: 15),
                decoration: ModalChrome.inputDecoration(c, '')
                    .copyWith(counterText: ''),
              ),
            ),
          ],
        ),
      );

  Widget _mode(NymColors c, ValueChanged<bool> onChanged) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          ModalChrome.formLabel(c, tr('When the duress PIN is used')),
          const SizedBox(height: 6),
          ModalChrome.focusRing(
            c,
            child: DropdownButtonFormField<bool>(
              key: const ValueKey('duressMode'),
              initialValue: _erase,
              isExpanded: true,
              dropdownColor: c.bgTertiary,
              style: TextStyle(color: c.text, fontSize: 14),
              decoration: ModalChrome.inputDecoration(c, ''),
              items: [
                DropdownMenuItem(
                    value: false, child: Text(tr('Hide my real identities'))),
                DropdownMenuItem(
                    value: true, child: Text(tr('Erase my real identities'))),
              ],
              onChanged: _busy
                  ? null
                  : (v) {
                      setState(() => _erase = v ?? false);
                      onChanged(_erase);
                    },
            ),
          ),
          const SizedBox(height: 6),
          Text(
            _erase
                ? tr('Their keys, messages and settings are deleted from this '
                    'device right away. Back up your nsec first, or you lose '
                    'them for good.')
                : tr('They stay encrypted on this device, out of sight. Enter '
                    'your real PIN on the unlock screen to get back.'),
            style: TextStyle(color: c.textDim, fontSize: 11, height: 1.4),
          ),
          const SizedBox(height: 12),
        ],
      );

  Widget _needView(NymColors c, DuressStore store) => _column(c, [
        _text(
            c,
            tr('A duress PIN opens a decoy identity instead of yours. Use it '
                'when someone makes you unlock Nymchat.')),
        _text(
            c,
            tr('It takes two steps. First you turn on identity encryption with '
                'a PIN or password, so there is an unlock screen. Then you '
                'choose the duress PIN.')),
        if (ref.read(identityVaultProvider).isEnabled)
          _text(
              c,
              tr('You unlock with a passkey or biometrics now. A duress PIN '
                  'needs something to type, so you turn that off first and '
                  'then choose a PIN or password.')),
      ], [
        ModalChrome.iconButton(c, tr('Cancel'), _close),
        ModalChrome.sendButton(c, tr('Next'), () async {
          final nav = Navigator.of(context);
          nav.pop();
          final under = nav.context;
          final done = await VaultSettingsModal.openForDuress(under);
          if (done && under.mounted) {
            await DuressSettingsModal.open(under, step2: true);
          }
        }),
      ]);

  Widget _setupView(NymColors c, DuressStore store) {
    final open = store.unprotected;
    return _column(c, [
      _text(
          c,
          widget.step2
              ? tr('Step 2 of 2: choose the duress PIN. It opens a decoy '
                  'identity instead of yours. Use it when someone makes you '
                  'unlock Nymchat.')
              : tr('A second PIN that opens a decoy identity instead of yours. '
                  'Use it when someone makes you unlock Nymchat.')),
      _field(c, tr('Decoy nym'), _nym,
          secret: false, key: const ValueKey('duressNym')),
      _field(c, tr('Duress PIN'), _pin, key: const ValueKey('duressPin')),
      _field(c, tr('Confirm'), _pin2,
          key: const ValueKey('duressPin2'), onDone: () => _save(store)),
      _mode(c, (_) {}),
      if (!store.state.covered)
        _text(
            c,
            tr('The decoy opens with a few made-up private chats and groups, '
                'so it does not look empty.')),
      if (open.isNotEmpty)
        _text(
            c,
            tr("These identities open without a PIN, so the duress PIN can't "
                'protect them while they are active: {names}', {
              'names': [
                for (final a in open) isolateNymLabel(accountDisplayName(a)),
              ].join(', '),
            })),
      _text(
          c,
          tr('This fools someone looking through your phone. It does not fool '
              'a forensic lab.')),
    ], [
      ModalChrome.iconButton(c, tr('Cancel'), _close),
      ModalChrome.sendButton(
        c,
        tr('Turn on'),
        _busy ? null : () => _save(store),
        child: _busy
            ? SizedBox(
                width: 16,
                height: 16,
                child:
                    CircularProgressIndicator(strokeWidth: 2, color: c.primary),
              )
            : null,
      ),
    ]);
  }

  Widget _onView(NymColors c, DuressStore store, DuressState state) {
    final account = state.account;
    final name =
        account == null ? '' : isolateNymLabel(accountDisplayName(account));
    return _column(c, [
      if (_fresh) _text(c, tr('The duress PIN is on.')),
      if (account == null)
        _text(
            c,
            tr('A second PIN that opens a decoy identity instead of yours. Use '
                'it when someone makes you unlock Nymchat.'))
      else ...[
        _text(
            c,
            tr("Your duress PIN opens {nym}. Your real identities don't show "
                'anywhere while it is open.', {'nym': name})),
        _text(
            c,
            tr('The chats in it are made up, and anyone who knows Nymchat well '
                'could recognise them. Open the decoy now and then and chat as '
                'it, so it looks lived in. To change its PIN, open it and use Identity Encryption. '
                'To get back, enter your real PIN on the unlock screen, or in '
                'the key field if the decoy is signed out.')),
      ],
      _mode(c, store.setErase),
    ], [
      ModalChrome.iconButton(c, tr('Close'), _close),
      ModalChrome.iconButton(c, tr('Turn off'), () async {
        if (account != null &&
            !await showAppConfirm(
              context,
              tr('This deletes {nym} and its messages from this device.',
                  {'nym': name}),
              title: tr('Turn off the duress PIN?'),
              okLabel: tr('Turn off'),
              danger: true,
            )) {
          return;
        }
        await store.turnOff();
        if (mounted) _close();
      }),
      if (account != null)
        ModalChrome.sendButton(c, tr('Open decoy'), () {
          _close();
          ref.read(accountsProvider)?.switchTo(account.id);
        }),
    ]);
  }

  Future<void> _save(DuressStore store) async {
    if (_busy) return;
    if (_pin.text.length < DuressStore.pinMin) {
      setState(() => _error = tr('Use at least 4 characters.'));
      return;
    }
    if (_pin.text != _pin2.text) {
      setState(() => _error = tr('The two entries do not match.'));
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await store.setUp(nym: _nym.text, pin: _pin.text, erase: _erase);
      if (!mounted) return;
      setState(() {
        _busy = false;
        _fresh = true;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = e is DuressException
            ? e.message
            : tr('The duress PIN could not be saved. Try again.');
      });
    }
  }
}
