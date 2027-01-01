import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:file_selector/file_selector.dart' show getSaveLocation;
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../core/utils/nym_utils.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../../widgets/common/dialog_button.dart';
import '../../widgets/common/keyboard_inset_dialog.dart';
import '../../widgets/common/nym_label.dart';
import '../../widgets/common/nym_sheet.dart';
import '../i18n/i18n.dart';
import '../identity/modal_chrome.dart';
import '../settings/settings_widgets.dart';
import '../toasts/toast_center.dart';
import '../toasts/toast_model.dart';
import 'backup_file.dart';

@visibleForTesting
Future<bool> Function(String name, Uint8List bytes)? backupSaver;

@visibleForTesting
Future<Uint8List?> Function()? backupReader;

String backupHint() =>
    tr('One password-protected file with your profile, friends, settings, '
        'channels, folders and saved messages. Import it under any key, in a '
        'browser or in the app. Your private key and your messages are not in '
        'it.');

String backupProblemText(Object e) => switch (e) {
      BackupException(problem: BackupProblem.notABackup) =>
        tr('This is not a Nymchat backup file.'),
      BackupException(problem: BackupProblem.tooLarge) =>
        tr('This file is too large to be a Nymchat backup.'),
      BackupException(problem: BackupProblem.newer) =>
        tr('This backup was made with a newer version of Nymchat. Update the '
            'app and try again.'),
      BackupException(problem: BackupProblem.damaged) =>
        tr('This backup file is damaged.'),
      BackupException(problem: BackupProblem.wrongPassword) =>
        tr('Wrong password, or the file is damaged.'),
      BackupException(problem: BackupProblem.shortPassword) =>
        tr('Use at least 12 characters.'),
      _ => tr('Something went wrong. Please try again.'),
    };

Future<bool> _save(String name, Uint8List bytes) async {
  final test = backupSaver;
  if (test != null) return test(name, bytes);
  if (!kIsWeb && (Platform.isLinux || Platform.isWindows)) {
    final loc = await getSaveLocation(suggestedName: name);
    if (loc == null) return false;
    await File(loc.path).writeAsBytes(bytes, flush: true);
    return true;
  }
  return await FilePicker.saveFile(fileName: name, bytes: bytes) != null;
}

Future<Uint8List?> _read() async {
  final test = backupReader;
  if (test != null) return test();
  final r = await FilePicker.pickFiles(withData: true);
  if (r == null || r.files.isEmpty) return null;
  final f = r.files.first;
  if (f.size > kBackupMaxFile) {
    throw const BackupException(BackupProblem.tooLarge);
  }
  return f.bytes ?? Uint8List(0);
}

typedef PickedBackup = ({String? file, String? problem});

Future<PickedBackup?> pickBackup() async {
  try {
    final bytes = await _read();
    if (bytes == null) return null;
    if (bytes.length > kBackupMaxFile) {
      throw const BackupException(BackupProblem.tooLarge);
    }
    final text = utf8.decode(bytes, allowMalformed: true);
    readBackupFile(text);
    return (file: text, problem: null);
  } catch (e) {
    return (file: null, problem: backupProblemText(e));
  }
}

class BackupFileActions extends StatelessWidget {
  const BackupFileActions({super.key});

  Future<void> _run(BuildContext context, {required bool import}) async {
    final host = Navigator.of(context);
    final route = ModalRoute.of(context);
    final picked = import ? await pickBackup() : null;
    if (!context.mounted || (import && picked == null)) return;
    final done = await showNymSheet<bool>(
      context,
      (_) => BackupFileModal(picked: picked),
      barrierColor: Colors.black.withValues(alpha: 0.7),
    );
    if (done == true && import && route != null && route.isActive) {
      if (route.isCurrent && !route.isFirst) host.pop();
    }
  }

  @override
  Widget build(BuildContext context) => Wrap(
        spacing: 8,
        runSpacing: 8,
        children: [
          NymOutlineButton(
            key: const ValueKey('backupExport'),
            label: tr('Export backup'),
            onPressed: () => unawaited(_run(context, import: false)),
          ),
          NymOutlineButton(
            key: const ValueKey('backupImport'),
            label: tr('Import backup'),
            onPressed: () => unawaited(_run(context, import: true)),
          ),
        ],
      );
}

class BackupFileModal extends ConsumerStatefulWidget {
  const BackupFileModal({super.key, this.picked});

  final PickedBackup? picked;

  @override
  ConsumerState<BackupFileModal> createState() => _BackupFileModalState();
}

class _BackupFileModalState extends ConsumerState<BackupFileModal> {
  final _pw = TextEditingController();
  final _pw2 = TextEditingController();
  String? _file;
  Map<String, dynamic>? _payload;
  Set<String> _parts = {};
  String? _status;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _file = widget.picked?.file;
    _status = widget.picked?.problem;
  }

  @override
  void dispose() {
    _pw.dispose();
    _pw2.dispose();
    super.dispose();
  }

  Future<void> _choose() async {
    if (_busy) return;
    _busy = true;
    final picked = await pickBackup();
    if (!mounted) return;
    setState(() {
      _busy = false;
      if (picked == null) return;
      _file = picked.file;
      _status = picked.problem;
    });
  }

  Future<void> _export() async {
    if (_busy) return;
    if (!backupPasswordOk(_pw.text)) {
      setState(() => _status = tr('Use at least 12 characters.'));
      return;
    }
    if (_pw.text != _pw2.text) {
      setState(() => _status = tr('The two entries do not match.'));
      return;
    }
    setState(() {
      _busy = true;
      _status = tr('Encrypting...');
    });
    var saved = false;
    String? problem;
    try {
      final text =
          await ref.read(nostrControllerProvider).exportBackup(_pw.text);
      if (!mounted) return;
      saved = await _save(
          backupFileName(DateTime.now()), Uint8List.fromList(utf8.encode(text)));
    } catch (e) {
      problem = backupProblemText(e);
    }
    if (!mounted) return;
    if (saved) {
      Navigator.of(context).pop(true);
      showToast(tr('Backup saved.'), kind: ToastKind.success);
      return;
    }
    setState(() {
      _busy = false;
      _status = problem;
    });
  }

  Future<void> _open() async {
    final file = _file;
    if (_busy || file == null || _pw.text.isEmpty) return;
    setState(() {
      _busy = true;
      _status = tr('Opening...');
    });
    Map<String, dynamic>? payload;
    String? problem;
    try {
      payload = await openBackup(file, _pw.text);
    } catch (e) {
      problem = backupProblemText(e);
    }
    if (!mounted) return;
    setState(() {
      _busy = false;
      _payload = payload;
      _parts = {if (payload != null) ...backupPartsIn(payload)};
      _status = payload != null && _parts.isEmpty
          ? tr('This backup is empty.')
          : problem;
      if (payload != null) _pw.clear();
    });
  }

  Future<void> _import() async {
    final payload = _payload;
    if (_busy || payload == null || _parts.isEmpty) return;
    setState(() {
      _busy = true;
      _status = tr('Importing...');
    });
    try {
      await ref.read(nostrControllerProvider).importBackup(payload, _parts);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _status = backupProblemText(e);
      });
      return;
    }
    if (mounted) Navigator.of(context).pop(true);
    showToast(tr('Backup imported.'), kind: ToastKind.success);
  }

  Widget _note(NymColors c, String text) => Padding(
        padding: const EdgeInsets.only(bottom: 10),
        child: Text(text,
            style: TextStyle(color: c.textDim, fontSize: 13, height: 1.5)),
      );

  Widget _field(NymColors c, TextEditingController t, String label, String key,
          {VoidCallback? onDone}) =>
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
                key: ValueKey(key),
                controller: t,
                obscureText: true,
                enabled: !_busy,
                keyboardType: TextInputType.visiblePassword,
                textInputAction:
                    onDone == null ? TextInputAction.next : TextInputAction.done,
                onSubmitted: onDone == null ? null : (_) => onDone(),
                style: TextStyle(color: c.inputText, fontSize: 15),
                decoration: ModalChrome.inputDecoration(c, ''),
              ),
            ),
          ],
        ),
      );

  Widget _foot(NymColors c, String label, VoidCallback? onTap) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Semantics(
            liveRegion: true,
            child: _status == null
                ? const SizedBox(height: 4)
                : Text(_status!,
                    key: const ValueKey('backupStatus'),
                    style:
                        TextStyle(color: c.textDim, fontSize: 13, height: 1.5)),
          ),
          const SizedBox(height: 14),
          DialogActions(children: [
            ModalChrome.sendButton(c, label, _busy ? null : onTap),
          ]),
        ],
      );

  List<Widget> _exportView(NymColors c) => [
        _note(
            c,
            tr('In the file: your profile, friends, blocked people and words, '
                'settings, channels, columns, folders, pinned chats and saved '
                'messages.')),
        _note(
            c,
            tr('Not in the file: your private key, your messages, your groups, '
                'your ecash and linked wallet, PINs, Nymbot credits and shop '
                'items.')),
        const SizedBox(height: 4),
        _field(c, _pw, tr('Choose a password'), 'backupPw'),
        _field(c, _pw2, tr('Confirm password'), 'backupPw2',
            onDone: () => unawaited(_export())),
        _note(
            c,
            tr('You need this password to open the file. Nobody can recover it '
                'for you.')),
        _foot(c, tr('Save file'), () => unawaited(_export())),
      ];

  List<Widget> _openView(NymColors c) => [
        _field(c, _pw, tr('Backup password'), 'backupPw',
            onDone: () => unawaited(_open())),
        _foot(c, tr('Open'), () => unawaited(_open())),
      ];

  ({String title, String text}) _part(String k, BackupSummary s) {
    String n(int count, String one, String many) => count == 1 ? one : many;
    Map<String, Object?> v(int count) => {'count': count};
    return switch (k) {
      'profile' => (
          title: tr('Profile'),
          text: tr('Nickname, bio, pictures and Lightning address. Replaces '
              'the ones you have now.')
        ),
      'people' => (
          title: tr('Friends and blocks'),
          text: [
            n(s.friends, tr('{count} friend', v(s.friends)),
                tr('{count} friends', v(s.friends))),
            n(s.blocked, tr('{count} blocked person', v(s.blocked)),
                tr('{count} blocked people', v(s.blocked))),
            n(s.keywords, tr('{count} blocked word', v(s.keywords)),
                tr('{count} blocked words', v(s.keywords))),
          ].join(' · ')
        ),
      'settings' => (
          title: tr('Settings'),
          text: tr('Theme, privacy, notifications, emoji and relays. Replaces '
              'the ones you have now.')
        ),
      'channels' => (
          title: tr('Channels and columns'),
          text: n(s.channels, tr('{count} channel', v(s.channels)),
                tr('{count} channels', v(s.channels)))
        ),
      _ => (
          title: tr('Folders, pins and saved messages'),
          text: [
            n(s.folders, tr('{count} folder', v(s.folders)),
                tr('{count} folders', v(s.folders))),
            n(s.pins, tr('{count} pinned chat', v(s.pins)),
                tr('{count} pinned chats', v(s.pins))),
            n(s.saved, tr('{count} saved message', v(s.saved)),
                tr('{count} saved messages', v(s.saved))),
          ].join(' · ')
        ),
    };
  }

  List<Widget> _reviewView(NymColors c, Map<String, dynamic> payload) {
    final s = backupSummary(payload);
    final me = ref.read(appStateProvider);
    final when = s.at > 0
        ? MaterialLocalizations.of(context)
            .formatCompactDate(DateTime.fromMillisecondsSinceEpoch(s.at))
        : '';
    final style = TextStyle(color: c.textDim, fontSize: 13, height: 1.5);
    final nym = splitNymSuffix(getNymFromPubkey(me.selfNym, me.selfPubkey));
    return [
      Text.rich(TextSpan(style: style, children: [
        TextSpan(
            text: [
          if (when.isNotEmpty) tr('Made on {date}.', {'date': when}),
          tr('Choose what to bring into the identity you use now:'),
          '',
        ].join(' ')),
        ...isolatedNymSpans(nym.base, nym.suffix,
            dim: nymSuffixStyleOf(context, style)),
      ])),
      const SizedBox(height: 10),
      for (final k in backupPartsIn(payload))
        _partRow(c, k, _part(k, s)),
      const SizedBox(height: 6),
      _note(
          c,
          tr('Friends, blocks, channels and saved messages are added to the '
              'ones you have. To get back into your groups, ask someone in '
              'them to add you.')),
      _foot(c, tr('Import'),
          _parts.isEmpty ? null : () => unawaited(_import())),
    ];
  }

  Widget _partRow(NymColors c, String k, ({String title, String text}) p) {
    final on = _parts.contains(k);
    void flip() {
      if (_busy) return;
      setState(() => _parts = on ? ({..._parts}..remove(k)) : {..._parts, k});
    }

    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: MergeSemantics(
        child: InkWell(
          key: ValueKey('backupPart-$k'),
          borderRadius: NymRadius.rsm,
          onTap: flip,
          child: Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              borderRadius: NymRadius.rsm,
              border: Border.all(color: c.glassBorder),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SizedBox(
                  width: 22,
                  height: 22,
                  child: Checkbox(
                    value: on,
                    onChanged: _busy ? null : (_) => flip(),
                    activeColor: c.primary,
                    materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                    visualDensity: VisualDensity.compact,
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(p.title,
                          style: TextStyle(color: c.textBright, fontSize: 14)),
                      const SizedBox(height: 2),
                      Text(p.text,
                          style: TextStyle(
                              color: c.textDim, fontSize: 12, height: 1.4)),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final payload = _payload;
    final body = Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ModalChrome.header(
            c, widget.picked != null ? tr('Import backup') : tr('Export backup')),
        Padding(
          padding: const EdgeInsets.fromLTRB(24, 0, 24, 24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: widget.picked == null
                ? _exportView(c)
                : payload != null
                    ? _reviewView(c, payload)
                    : _file != null
                        ? _openView(c)
                        : [
                            _foot(c, tr('Choose another file'),
                                () => unawaited(_choose())),
                          ],
          ),
        ),
      ],
    );
    final view = Stack(children: [
      SingleChildScrollView(child: body),
      ModalChrome.closeChip(c, () => Navigator.of(context).pop(false)),
    ]);
    return NymDiscardGuard(
      isDirty: () => _busy || _pw.text.isNotEmpty || _pw2.text.isNotEmpty,
      child: nymSheetOr(
        context,
        view,
        (_) => KeyboardInsetDialog(
          child: Padding(
            padding: const EdgeInsets.all(20),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 480),
              child: Material(
                color: Colors.transparent,
                child: ModalChrome.box(c, child: view),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
