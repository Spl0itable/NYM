import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../core/utils/nym_utils.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../../widgets/common/app_dialog.dart';
import '../../widgets/common/dialog_button.dart';
import '../../widgets/common/keyboard_inset_dialog.dart';
import '../../widgets/common/nym_label.dart';
import '../../widgets/common/nym_sheet.dart';
import '../chat_nav/chat_nav.dart';
import '../chat_nav/chat_nav_service.dart' show ScheduleApiError;
import '../i18n/i18n.dart';
import '../settings/settings_widgets.dart';
import 'dead_switch.dart';
import 'modal_chrome.dart';

const String deadSwitchHint =
    "If you don't open Nymchat for a time you choose, it can send messages you "
    'wrote in advance, delete your data from our server, or erase this '
    'identity from your devices.';

class DeadSwitchModal extends ConsumerStatefulWidget {
  const DeadSwitchModal({super.key});

  static Future<void> open(BuildContext context) => showNymSheet<void>(
        context,
        (_) => const DeadSwitchModal(),
        barrierColor: Colors.black.withValues(alpha: 0.7),
      );

  @override
  ConsumerState<DeadSwitchModal> createState() => _DeadSwitchModalState();
}

class _DeadSwitchModalState extends ConsumerState<DeadSwitchModal> {
  final _text = TextEditingController();
  SwitchState? _sw;
  SwitchNote? _note;
  bool _loading = true;
  bool _failed = false;
  bool _editing = false;
  bool _busy = false;
  String? _error;
  String _query = '';

  int _period = DeadSwitch.defaultPeriod;
  bool _message = false;
  bool _data = false;
  bool _devices = false;
  final List<SwitchChat> _picked = [];

  DeadSwitchService get _service => ref.read(deadSwitchProvider);

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  void _close() => Navigator.of(context).pop();

  Future<void> _load([String? error]) async {
    SwitchState? sw;
    SwitchNote? note;
    var failed = false;
    try {
      sw = await _service.load();
      if (sw != null && sw.armed) note = await _service.openNote(sw);
    } catch (_) {
      failed = true;
    }
    if (!mounted) return;
    setState(() {
      _loading = false;
      _failed = failed;
      _busy = false;
      _error = error;
      _show(sw, note);
    });
  }

  void _show(SwitchState? sw, SwitchNote? note) {
    _sw = sw;
    _note = note;
    _editing = false;
    final armed = sw != null && sw.armed;
    _period = armed ? sw.period : DeadSwitch.defaultPeriod;
    _data = armed && sw.data;
    _devices = armed && sw.devices;
    _message = note != null && note.chats.isNotEmpty;
    _text.text = note?.text ?? '';
    _picked
      ..clear()
      ..addAll(note?.chats ?? const []);
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final sw = _sw;
    final view = _loading
        ? _column(c, [_para(c, tr('Loading…'))],
            [ModalChrome.iconButton(c, tr('Close'), _close)])
        : _failed
            ? _column(c, [
                _para(
                    c,
                    tr("The dead man's switch isn't available right now. Try again later."))
              ], [
                ModalChrome.iconButton(c, tr('Close'), _close)
              ])
            : sw != null && sw.armed && !_editing
                ? _onView(c, sw)
                : _form(c, sw);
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
              tr("Dead man's switch").toUpperCase(),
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

  Widget _para(NymColors c, String text) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Text(text,
            style: TextStyle(color: c.textDim, fontSize: 13, height: 1.5)),
      );

  Widget _hint(NymColors c, String text) => Padding(
        padding: const EdgeInsets.only(top: 6),
        child: Text(text,
            style: TextStyle(color: c.textDim, fontSize: 11, height: 1.4)),
      );

  Widget _onView(NymColors c, SwitchState sw) {
    final n = _note?.chats.length ?? 0;
    return _column(c, [
      _para(
          c,
          tr('The switch is on. It goes off on {date} unless you open Nymchat with this identity before then.',
              {'date': DeadSwitch.date(sw.due)})),
      if (sw.count > 0)
        _para(
            c,
            '• ${n == 0 ? tr('Sends your message') : n == 1 ? tr('Sends your message to 1 chat') : tr('Sends your message to {n} chats', {
                    'n': '$n'
                  })}'),
      if (sw.data)
        _para(c, "• ${tr("Deletes your data from Nymchat's server")}"),
      if (sw.devices)
        _para(c, '• ${tr('Erases this identity from your devices')}'),
    ], [
      ModalChrome.iconButton(c, tr('Close'), _busy ? null : _close),
      ModalChrome.iconButton(c, tr('Turn off'), _busy ? null : _turnOff),
      ModalChrome.sendButton(
          c,
          tr('Change'),
          _busy
              ? null
              : () => setState(() {
                    _error = null;
                    _editing = true;
                  })),
    ]);
  }

  List<({SwitchChat chat, String label, Widget icon})> _targets(NymColors c) {
    final app = ref.read(appStateProvider);
    final ctl = ref.read(nostrControllerProvider);
    bool open(SwitchChat chat) => !ctl
        .scheduleBlockContext(scheduleChatKey({'t': chat.t, 'k': chat.k}))
        .meshOnly;
    return [
      for (final pm in ref.read(pmListProvider))
        if (!app.isPersonHidden(pm.pubkey, pm.nym) &&
            pm.pubkey != app.selfPubkey &&
            !ctl.isVerifiedBot(pm.pubkey) &&
            open((t: 'dm', k: pm.pubkey.toLowerCase())))
          (
            chat: (t: 'dm', k: pm.pubkey.toLowerCase()),
            label: getNymFromPubkey(pm.nym, pm.pubkey),
            icon: Icon(Icons.person, size: 18, color: c.primary),
          ),
      for (final g in ref.read(groupsProvider))
        if (open((t: 'group', k: g.id)))
          (
            chat: (t: 'group', k: g.id),
            label: app.groupLabel(g),
            icon: Icon(Icons.group, size: 18, color: c.primary),
          ),
    ];
  }

  Widget _chatList(NymColors c) {
    final q = _query.trim().toLowerCase();
    final rows = [
      for (final t in _targets(c))
        if (q.isEmpty || t.label.toLowerCase().contains(q)) t,
    ];
    return Container(
      constraints: const BoxConstraints(maxHeight: 220),
      margin: const EdgeInsets.only(top: 8),
      decoration: BoxDecoration(
        border: Border.all(color: c.glassBorder),
        borderRadius: NymRadius.rsm,
      ),
      child: rows.isEmpty
          ? Padding(
              padding: const EdgeInsets.all(20),
              child: Text(tr('No conversations'),
                  textAlign: TextAlign.center,
                  style: TextStyle(color: c.textDim, fontSize: 13)),
            )
          : ListView(
              shrinkWrap: true,
              padding: EdgeInsets.zero,
              children: [
                for (final r in rows)
                  Material(
                    type: MaterialType.transparency,
                    child: CheckboxListTile(
                      dense: true,
                      visualDensity: VisualDensity.compact,
                      controlAffinity: ListTileControlAffinity.leading,
                      activeColor: c.primary,
                      value: _picked.contains(r.chat),
                      onChanged: _busy ||
                              (!_picked.contains(r.chat) &&
                                  _picked.length >= DeadSwitch.maxChats)
                          ? null
                          : (v) => setState(() => v ?? false
                              ? _picked.add(r.chat)
                              : _picked.remove(r.chat)),
                      title: Row(children: [
                        r.icon,
                        const SizedBox(width: 8),
                        Expanded(
                          child: NymText(r.label,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(color: c.text, fontSize: 13)),
                        ),
                      ]),
                    ),
                  ),
              ],
            ),
    );
  }

  Widget _toggle(String key, String label, String hint, bool value,
          ValueChanged<bool>? onChanged) =>
      SettingsToggleRow(
        key: ValueKey(key),
        label: label,
        hint: hint,
        value: value,
        onChanged: onChanged,
      );

  Widget _form(NymColors c, SwitchState? sw) {
    final local = _service.localKey;
    final armed = sw != null && sw.armed;
    return _column(c, [
      if (sw != null && sw.fired)
        _para(
            c,
            tr("Your dead man's switch went off on {date}. It is off now.",
                {'date': DeadSwitch.date(sw.firedAt)})),
      _para(
          c,
          tr('If you stop opening Nymchat, our server does what you choose here. Nymbot sends you two reminders first.')),
      ModalChrome.formLabel(c, tr('Goes off after')),
      const SizedBox(height: 6),
      ModalChrome.focusRing(
        c,
        child: DropdownButtonFormField<int>(
          key: const ValueKey('deadSwitchPeriod'),
          initialValue: _period,
          isExpanded: true,
          dropdownColor: c.bgTertiary,
          style: TextStyle(color: c.text, fontSize: 14),
          decoration: ModalChrome.inputDecoration(c, ''),
          items: [
            for (final n in DeadSwitch.periods)
              DropdownMenuItem(value: n, child: Text(DeadSwitch.periodLabel(n))),
          ],
          onChanged: _busy ? null : (v) => setState(() => _period = v ?? _period),
        ),
      ),
      _hint(
          c,
          tr('Every time you open Nymchat with this identity and an internet connection, the countdown starts again.')),
      const SizedBox(height: 16),
      _toggle(
          'deadSwitchMessage',
          tr('Send a message'),
          tr("Goes to the chats you pick. We can't read it, but our server has to know who it is for."),
          local && _message,
          _busy || !local ? null : (v) => setState(() => _message = v)),
      if (!local)
        _hint(
            c,
            tr('Messages need your key on this device, so they are not available with a remote signer or browser extension.')),
      if (local && _message) ...[
        const SizedBox(height: 10),
        ModalChrome.focusRing(
          c,
          child: TextField(
            key: const ValueKey('deadSwitchText'),
            controller: _text,
            textCapitalization: TextCapitalization.sentences,
            enabled: !_busy,
            minLines: 3,
            maxLines: 8,
            maxLength: DeadSwitch.maxText,
            style: TextStyle(color: c.inputText, fontSize: 15),
            decoration: ModalChrome.inputDecoration(c, tr('Message'))
                .copyWith(counterText: ''),
          ),
        ),
        const SizedBox(height: 8),
        ModalChrome.focusRing(
          c,
          child: TextField(
            enabled: !_busy,
            onChanged: (v) => setState(() => _query = v),
            style: TextStyle(color: c.inputText, fontSize: 15),
            decoration:
                ModalChrome.inputDecoration(c, tr('Search conversations…')),
          ),
        ),
        _chatList(c),
        _hint(
            c,
            tr('{n} of {max} chats picked',
                {'n': '${_picked.length}', 'max': '${DeadSwitch.maxChats}'})),
      ],
      const SizedBox(height: 16),
      _toggle(
          'deadSwitchData',
          tr("Delete my data from Nymchat's server"),
          tr('Synced settings, your profile and the message backup. Nymbot credits and shop items stay.'),
          _data,
          _busy ? null : (v) => setState(() => _data = v)),
      const SizedBox(height: 16),
      _toggle(
          'deadSwitchDevices',
          tr('Erase this identity from my devices'),
          tr('Each device erases it the next time it connects. Save your nsec and recovery code first, or you lose the identity for good.'),
          _devices,
          _busy ? null : (v) => setState(() => _devices = v)),
      const SizedBox(height: 16),
      _para(
          c,
          tr('Using only the mesh without internet does not restart the countdown, and neither does using another identity.')),
    ], [
      ModalChrome.iconButton(
          c,
          tr('Cancel'),
          _busy
              ? null
              : armed
                  ? () => setState(() {
                        _error = null;
                        _show(sw, _note);
                      })
                  : _close),
      ModalChrome.sendButton(
        c,
        armed ? tr('Save') : tr('Turn on'),
        _busy ? null : _save,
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

  Future<void> _turnOff() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await _service.turnOff();
      if (!mounted) return;
      setState(() {
        _busy = false;
        _show(null, null);
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = DeadSwitch.errorText(e);
      });
    }
  }

  Future<void> _save() async {
    if (_busy) return;
    final f = SwitchForm(
      period: _period,
      message: _service.localKey && _message,
      text: _text.text,
      chats: List.of(_picked),
      data: _data,
      devices: _devices,
    );
    final bad = DeadSwitch.formError(f);
    if (bad.isNotEmpty) {
      setState(() => _error = tr(bad));
      return;
    }
    setState(() => _error = null);
    if ((f.data || f.devices) &&
        !await showAppConfirm(
          context,
          tr("If you don't open Nymchat for {time}, this happens without asking you again and can't be undone.",
              {'time': DeadSwitch.periodLabel(f.period)}),
          title: tr("Turn on the dead man's switch?"),
          okLabel: tr('Turn on'),
          danger: true,
        )) {
      return;
    }
    if (!mounted) return;
    setState(() => _busy = true);
    final sw = _sw;
    try {
      final next =
          await _service.save(f, rev: sw != null && sw.armed ? sw.rev : 0);
      if (!mounted) return;
      setState(() {
        _busy = false;
        _show(
            next, f.message ? SwitchNote(f.text.trim(), f.chats) : null);
      });
    } catch (e) {
      if (!mounted) return;
      if (e is ScheduleApiError && e.code == 'rev') {
        await _load(DeadSwitch.errorText(e));
        return;
      }
      setState(() {
        _busy = false;
        _error = DeadSwitch.errorText(e);
      });
    }
  }
}
