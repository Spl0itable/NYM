import 'package:flutter/material.dart';
import '../common/keyboard_inset_dialog.dart';

import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../features/i18n/i18n.dart';
import '../common/nym_sheet.dart';
import '../common/nym_label.dart';
import '../common/nym_field.dart';
import '../common/dialog_button.dart';
import '../../features/duo/duo_rail.dart';

/// Report modal; [onSubmit] is wired to the NIP-56 kind-1984 report publish.
class ReportModal extends StatefulWidget {
  const ReportModal({
    super.key,
    required this.targetNym,
    this.hasMessage = false,
    this.onSubmit,
    this.pack,
    this.alreadyReported,
    this.reportedChanges,
    this.messageNote,
  });

  final String targetNym;

  final String? Function(bool reportMessage)? alreadyReported;

  final Listenable? reportedChanges;

  final String? messageNote;

  final ({String name, String author})? pack;

  final bool hasMessage;

  final void Function(String type, String details, bool reportMessage)?
      onSubmit;

  static const types = <(String, String)>[
    ('nudity', 'Nudity - depictions of nudity, porn, etc.'),
    ('malware', 'Malware - virus, trojan, spyware, etc.'),
    ('profanity', 'Profanity - hateful speech, etc.'),
    ('illegal', 'Illegal - content that may be illegal'),
    ('spam', 'Spam'),
    ('impersonation', 'Impersonation - pretending to be someone else'),
    ('other', 'Other'),
  ];

  static Future<bool?> show(
    BuildContext context, {
    required String targetNym,
    bool hasMessage = false,
    void Function(String type, String details, bool reportMessage)? onSubmit,
    ({String name, String author})? pack,
    String? Function(bool reportMessage)? alreadyReported,
    Listenable? reportedChanges,
    String? messageNote,
  }) {
    return showNymSheet<bool>(
      context,
      (_) => ReportModal(
        targetNym: targetNym,
        hasMessage: hasMessage,
        onSubmit: onSubmit,
        pack: pack,
        alreadyReported: alreadyReported,
        reportedChanges: reportedChanges,
        messageNote: messageNote,
      ),
      barrierColor: const Color(0xB3000000),
    );
  }

  @override
  State<ReportModal> createState() => _ReportModalState();
}

class _ReportModalState extends State<ReportModal> {
  String _type = ReportModal.types.first.$1;
  final _details = TextEditingController();
  late bool _reportMessage = widget.pack == null && _boxOn;

  bool get _boxOn => widget.hasMessage && widget.messageNote == null;

  @override
  void dispose() {
    _details.dispose();
    super.dispose();
  }

  String? get _already => widget.alreadyReported?.call(_reportMessage);

  @override
  Widget build(BuildContext context) {
    final changes = widget.reportedChanges;
    if (changes == null) return _build(context);
    return ListenableBuilder(
        listenable: changes, builder: (context, _) => _build(context));
  }

  Widget _build(BuildContext context) {
    final c = context.nym;
    final already = _already;
    final body = Material(
      type: MaterialType.transparency,
      child: Stack(
        children: [
          SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  margin: const EdgeInsets.only(bottom: 24),
                  padding: const EdgeInsets.only(bottom: 14),
                  decoration: BoxDecoration(
                    border:
                        Border(bottom: BorderSide(color: c.glassBorder)),
                  ),
                  child: Text(tr('REPORT USER/CONTENT'),
                      style: TextStyle(
                          color: c.primary,
                          fontSize: 20,
                          fontWeight: FontWeight.w700,
                          letterSpacing: 1.5)),
                ),
                Text.rich(TextSpan(children: [
                  TextSpan(
                      text: tr('Reporting: '),
                      style: TextStyle(color: c.textDim, fontSize: 15)),
                  if (widget.pack case final pack?)
                    TextSpan(
                        text: '${tr('Emoji pack')}: ${pack.name} · ${pack.author}',
                        style: TextStyle(color: c.primary, fontSize: 15))
                  else
                    TextSpan(
                        children: nymLabelSpans(
                            context,
                            splitNymLabel(widget.targetNym).base,
                            splitNymLabel(widget.targetNym).suffix,
                            TextStyle(color: c.primary, fontSize: 15))),
                ])),
                const SizedBox(height: 15),
                Text(tr('Report Type:'),
                    style: TextStyle(color: c.textDim, fontSize: 15)),
                const SizedBox(height: 10),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10),
                  decoration: BoxDecoration(
                    color: c.insetFill,
                    border: Border.all(color: c.insetBorder),
                    borderRadius: NymRadius.rsm,
                  ),
                  child: DropdownButton<String>(
                    value: _type,
                    isExpanded: true,
                    underline: const SizedBox.shrink(),
                    dropdownColor: c.bgSecondary,
                    style: TextStyle(color: c.text, fontSize: 15),
                    items: [
                      for (final t in ReportModal.types)
                        DropdownMenuItem(
                            value: t.$1, child: Text(tr(t.$2))),
                    ],
                    onChanged: (v) => setState(() => _type = v ?? _type),
                  ),
                ),
                const SizedBox(height: 20),
                Text.rich(TextSpan(
                  text: tr('Additional Details'),
                  style: TextStyle(color: c.textDim, fontSize: 15),
                  children: [
                    TextSpan(
                      text: tr(' (optional)'),
                      style: const TextStyle(
                          fontWeight: FontWeight.w400, letterSpacing: 0),
                    ),
                    const TextSpan(text: ':'),
                  ],
                )),
                const SizedBox(height: 10),
                TextField(
                  controller: _details,
                  textCapitalization: TextCapitalization.sentences,
                  maxLines: 4,
                  style: TextStyle(color: c.inputText, fontSize: 15),
                  decoration: NymField.decoration(c,
                        hint: tr(
                            'Provide any additional context for this report...'),
                        contentPadding: const EdgeInsets.all(10)),
                ),
                const SizedBox(
                    height: 15),
                if (widget.pack == null)
                InkWell(
                  onTap: _boxOn
                      ? () =>
                          setState(() => _reportMessage = !_reportMessage)
                      : null,
                  child: Row(
                    children: [
                      SizedBox(
                        width: 22,
                        height: 22,
                        child: Checkbox(
                          value: _reportMessage,
                          onChanged: _boxOn
                              ? (v) => setState(
                                  () => _reportMessage = v ?? false)
                              : null,
                          activeColor: c.primary,
                          materialTapTargetSize:
                              MaterialTapTargetSize.shrinkWrap,
                          visualDensity: VisualDensity.compact,
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          tr('Report specific message (if unchecked, reports the user profile)'),
                          style: TextStyle(color: c.textDim, fontSize: 15),
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 15),
                if (already != null) ...[
                  Text(
                    already,
                    key: const ValueKey('report-already'),
                    style: TextStyle(color: c.warning, fontSize: 15),
                  ),
                  const SizedBox(height: 15),
                ] else if (widget.messageNote case final note?) ...[
                  Text(
                    note,
                    key: const ValueKey('report-message-already'),
                    style: TextStyle(color: c.textDim, fontSize: 15),
                  ),
                  const SizedBox(height: 15),
                ],
                DialogActions(
                  children: [
                    _cancelBtn(c),
                    _submitBtn(c, already == null),
                  ],
                ),
              ],
            ),
          ),
          Positioned(
            top: -18,
            right: -18,
            child: _closeButton(c),
          ),
        ],
      ),
    );
    return NymDiscardGuard(
      isDirty: () => _details.text.trim().isNotEmpty,
      child: nymSheetOr(
        context,
        Padding(padding: const EdgeInsets.fromLTRB(24, 0, 24, 20), child: body),
        (body) => KeyboardInsetDialog(
          child: Container(
            constraints: BoxConstraints(
              maxWidth: 500,
              maxHeight: MediaQuery.of(context).size.height * 0.9,
            ),
            width: MediaQuery.of(context).size.width * 0.9,
            margin: const EdgeInsets.all(16),
            padding: const EdgeInsets.all(32),
            decoration: BoxDecoration(
              color: c.bgSecondary,
              border: Border.all(color: c.glassBorder),
              borderRadius: NymRadius.rxl,
              boxShadow: c.isLight
                  ? const [
                      BoxShadow(
                        color: Color(0x1F000000),
                        blurRadius: 40,
                        offset: Offset(0, 8),
                      ),
                    ]
                  : [
                      BoxShadow(
                        color: Colors.black.withValues(alpha: 0.5),
                        blurRadius: 32,
                        offset: const Offset(0, 8),
                      ),
                      BoxShadow(color: c.primaryA(0.1), blurRadius: 20),
                      BoxShadow(
                          color: Colors.white.withValues(alpha: 0.05),
                          spreadRadius: 1),
                    ],
            ),
            child: body,
          ),
        ),
      ),
    );
  }

  void _submit() {
    if (_already != null) return;
    widget.onSubmit?.call(_type, _details.text, _reportMessage);
    Navigator.of(context).pop(true);
  }

  Widget _closeButton(NymColors c) {
    return DuoRailSwap.close(
      onTap: () => Navigator.of(context).pop(),
      child: InkWell(
      onTap: () => Navigator.of(context).pop(),
      borderRadius: const BorderRadius.all(Radius.circular(16)),
      child: Container(
        width: 32,
        height: 32,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          shape: BoxShape.circle,
          color: c.subtleFill,
          border: Border.all(color: c.glassBorder),
        ),
        child: Icon(Icons.close, size: 16, color: c.textDim),
      ),
    ),
    );
  }

  Widget _cancelBtn(NymColors c) {
    return DialogButton.secondary(
        label: tr('CANCEL'), onTap: () => Navigator.of(context).pop());
  }

  Widget _submitBtn(NymColors c, bool enabled) {
    return DialogButton(
        label: tr('SUBMIT REPORT'), onTap: enabled ? _submit : null);
  }
}
