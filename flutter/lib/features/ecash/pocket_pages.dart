part of 'ecash_sheet.dart';

mixin _PocketPages<T extends ConsumerStatefulWidget> on ConsumerState<T> {
  bool _busy = false;
  String _status = '';
  String _copied = '';

  String _fault(Object e);

  void _home();

  void _close([bool done = false]) => Navigator.of(context).pop(done);

  Future<T?> _run<T>(Future<T> Function() fn, [String status = '']) async {
    if (_busy) return null;
    setState(() {
      _busy = true;
      _status = status;
    });
    try {
      return await fn();
    } catch (e) {
      final text = _fault(e);
      if (mounted) {
        setState(() {
          _busy = false;
          _status = text;
        });
      } else {
        showToast(text);
      }
      return null;
    }
  }

  Future<void> _copy(String value, String id) async {
    await Clipboard.setData(ClipboardData(text: value));
    if (mounted) setState(() => _copied = id);
  }

  Future<void> _wallet(String uri, String none) async {
    var ok = false;
    try {
      ok = await launchUrl(
        Uri.parse(uri),
        mode: LaunchMode.externalApplication,
      );
    } catch (_) {}
    if (!ok) showToast(tr(none));
  }

  Widget _frame(BuildContext context, NymColors c, Object id, Widget view) =>
      nymSheetOr(
        context,
        Material(
          type: MaterialType.transparency,
          child: SingleChildScrollView(
            key: ValueKey(id),
            padding: ModalChrome.sheetPadding,
            child: view,
          ),
        ),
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
                    key: ValueKey(id),
                    padding: const EdgeInsets.all(32),
                    child: view,
                  ),
                ),
              ),
            ),
          ),
        ),
      );

  Widget _page(
    NymColors c,
    String title,
    List<Widget?> children,
    List<Widget> actions,
  ) => Column(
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
          tr(title).toUpperCase(),
          style: TextStyle(
            color: c.primary,
            fontSize: 22,
            fontWeight: FontWeight.w700,
            letterSpacing: 1.5,
          ),
        ),
      ),
      ...children.nonNulls,
      if (_status.isNotEmpty)
        Semantics(
          liveRegion: true,
          child: Padding(
            padding: const EdgeInsets.only(top: 4),
            child: Text(
              _status,
              key: const ValueKey('ecashStatus'),
              style: TextStyle(
                color: _busy ? c.textDim : c.danger,
                fontSize: 13,
                height: 1.4,
              ),
            ),
          ),
        ),
      const SizedBox(height: 20),
      DialogActions(children: actions),
    ],
  );

  Widget _text(NymColors c, String text) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: Text(
      text,
      style: TextStyle(color: c.textDim, fontSize: 13, height: 1.5),
    ),
  );

  Widget _closeBtn(NymColors c, [String label = 'Close']) =>
      ModalChrome.iconButton(c, tr(label), _close);

  Widget _backBtn(NymColors c, [VoidCallback? run]) =>
      ModalChrome.iconButton(c, tr('Back'), _busy ? null : run ?? _home);

  Widget _goBtn(NymColors c, String key, String label, VoidCallback run) =>
      KeyedSubtree(
        key: ValueKey(key),
        child: ModalChrome.sendButton(
          c,
          tr(label),
          _busy ? null : run,
          child: _busy
              ? SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(
                    strokeWidth: 2,
                    color: c.primary,
                  ),
                )
              : null,
        ),
      );

  Widget _copyBtn(
    NymColors c,
    String value, {
    String label = 'Copy',
    bool main = false,
  }) => main
      ? DialogButton(
          label: _copied == value ? tr('Copied') : tr(label),
          onTap: () => _copy(value, value),
        )
      : ModalChrome.iconButton(
          c,
          _copied == value ? tr('Copied') : tr(label),
          () => _copy(value, value),
        );

  Widget _small(NymColors c, String label, VoidCallback? run, {String? key}) =>
      Opacity(
        opacity: run == null ? 0.4 : 1,
        child: OutlinedButton(
          key: key == null ? null : ValueKey(key),
          onPressed: run,
          style: OutlinedButton.styleFrom(
            foregroundColor: c.text,
            disabledForegroundColor: c.text,
            backgroundColor: c.subtleFill,
            side: BorderSide(color: c.glassBorder),
            minimumSize: const Size(0, 36),
            padding: const EdgeInsets.symmetric(horizontal: 12),
            tapTargetSize: MaterialTapTargetSize.padded,
            shape: const RoundedRectangleBorder(borderRadius: NymRadius.rsm),
          ),
          child: Text(
            label,
            style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
          ),
        ),
      );

  Widget _field(
    NymColors c,
    String key,
    String label,
    TextEditingController t, {
    VoidCallback? enter,
    bool number = false,
    bool decimal = false,
    bool url = false,
    int rows = 1,
    int? max,
    String hint = '',
    bool focus = false,
    ValueChanged<String>? changed,
  }) => Padding(
    padding: const EdgeInsets.only(bottom: 14),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        ModalChrome.formLabel(c, label),
        const SizedBox(height: 6),
        ModalChrome.focusRing(
          c,
          child: TextField(
            key: ValueKey(key),
            controller: t,
            enabled: !_busy,
            autofocus: focus,
            minLines: rows,
            maxLines: rows,
            maxLength: max,
            autocorrect: false,
            enableSuggestions: false,
            keyboardType: number
                ? TextInputType.number
                : decimal
                ? const TextInputType.numberWithOptions(decimal: true)
                : url
                ? TextInputType.url
                : rows > 1
                ? TextInputType.multiline
                : TextInputType.text,
            inputFormatters: [
              if (number) FilteringTextInputFormatter.digitsOnly,
            ],
            onChanged: changed,
            onSubmitted: enter == null ? null : (_) => enter(),
            style: TextStyle(color: c.inputText, fontSize: 15),
            decoration: ModalChrome.inputDecoration(
              c,
              hint,
            ).copyWith(counterText: ''),
          ),
        ),
      ],
    ),
  );

  Widget _big(NymColors c, String value, String sub) => Padding(
    padding: const EdgeInsets.only(top: 4, bottom: 16),
    child: Column(
      children: [
        Text(
          value,
          key: const ValueKey('ecashBig'),
          textAlign: TextAlign.center,
          style: TextStyle(
            color: c.text,
            fontSize: 30,
            height: 1.2,
            fontWeight: FontWeight.w700,
            fontFeatures: const [FontFeature.tabularFigures()],
          ),
        ),
        if (sub.isNotEmpty) ...[
          const SizedBox(height: 4),
          Text(
            sub,
            textAlign: TextAlign.center,
            style: TextStyle(color: c.textDim, fontSize: 14),
          ),
        ],
      ],
    ),
  );

  Widget _row(
    NymColors c,
    String main,
    String sub, {
    List<Widget> actions = const [],
    String end = '',
  }) => Container(
    padding: const EdgeInsets.symmetric(vertical: 8),
    decoration: BoxDecoration(
      border: Border(top: BorderSide(color: c.glassBorder)),
    ),
    child: Row(
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(main, style: TextStyle(color: c.text, fontSize: 14)),
              Text(
                sub,
                style: TextStyle(color: c.textDim, fontSize: 12, height: 1.4),
              ),
            ],
          ),
        ),
        for (final a in actions) ...[const SizedBox(width: 8), a],
        if (end.isNotEmpty) ...[
          const SizedBox(width: 10),
          Text(
            end,
            style: TextStyle(
              color: c.text,
              fontSize: 14,
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
          ),
        ],
      ],
    ),
  );

  Widget? _list(NymColors c, String title, List<Widget> rows) => rows.isEmpty
      ? null
      : Padding(
          padding: const EdgeInsets.only(bottom: 16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              ModalChrome.formLabel(c, tr(title)),
              const SizedBox(height: 6),
              ...rows,
            ],
          ),
        );

  Widget _nudge(NymColors c, String text, VoidCallback run) => Container(
    margin: const EdgeInsets.only(bottom: 16),
    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
    decoration: BoxDecoration(
      color: c.lightning.withValues(alpha: 0.08),
      border: Border.all(color: c.lightning.withValues(alpha: 0.4)),
      borderRadius: NymRadius.rsm,
    ),
    child: Row(
      children: [
        Expanded(
          child: Text(
            text,
            style: TextStyle(color: c.text, fontSize: 13, height: 1.4),
          ),
        ),
        const SizedBox(width: 12),
        _small(c, tr('Write them down'), run, key: 'ecashBackUp'),
      ],
    ),
  );

  Widget _option(
    NymColors c,
    String name,
    String sub, {
    required String key,
    required bool on,
    required VoidCallback run,
  }) => Padding(
    padding: const EdgeInsets.only(bottom: 8),
    child: Semantics(
      inMutuallyExclusiveGroup: true,
      checked: on,
      child: InkWell(
        key: ValueKey(key),
        borderRadius: NymRadius.rsm,
        onTap: _busy ? null : run,
        child: Container(
          constraints: const BoxConstraints(minHeight: 48),
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          decoration: BoxDecoration(
            border: Border.all(color: on ? c.primary : c.glassBorder),
            borderRadius: NymRadius.rsm,
          ),
          child: Row(
            children: [
              Icon(
                on ? Icons.radio_button_checked : Icons.radio_button_off,
                size: 20,
                color: on ? c.primary : c.textDim,
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(name, style: TextStyle(color: c.text, fontSize: 14)),
                    Text(
                      sub,
                      style: TextStyle(color: c.textDim, fontSize: 12),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    ),
  );

  List<Widget> _invoice(NymColors c, String text, {String? data, Color? tint}) =>
      [
        Center(
          child: Container(
            margin: const EdgeInsets.only(bottom: 12),
            padding: const EdgeInsets.all(12),
            decoration: const BoxDecoration(
              color: Colors.white,
              borderRadius: NymRadius.rsm,
            ),
            child: QrImageView(
              data: data ?? text,
              size: 200,
              padding: EdgeInsets.zero,
              backgroundColor: Colors.white,
            ),
          ),
        ),
        _code(c, text, tint: tint ?? c.lightning),
      ];

  Widget _code(NymColors c, String text, {Color? tint, int lines = 3}) =>
      Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: c.subtleFill,
          border: Border.all(
            color: tint?.withValues(alpha: 0.3) ?? c.glassBorder,
          ),
          borderRadius: NymRadius.rsm,
        ),
        child: Text(
          text,
          maxLines: lines,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(color: c.textDim, fontSize: 12),
        ),
      );

  Widget _wordGrid(NymColors c, List<String> list) => LayoutBuilder(
      builder: (context, box) {
        final cols = box.maxWidth > 380 ? 3 : 2;
        final width = (box.maxWidth - 8 * (cols - 1)) / cols;
        return Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (var i = 0; i < list.length; i++)
              Container(
                width: width,
                padding: const EdgeInsets.symmetric(
                  horizontal: 10,
                  vertical: 8,
                ),
                decoration: BoxDecoration(
                  border: Border.all(color: c.glassBorder),
                  borderRadius: NymRadius.rsm,
                ),
                child: Text.rich(
                  TextSpan(
                    children: [
                      TextSpan(
                        text: '${i + 1} ',
                        style: TextStyle(color: c.textDim),
                      ),
                      TextSpan(
                        text: list[i],
                        style: TextStyle(color: c.text),
                      ),
                    ],
                    style: const TextStyle(
                      fontFamily: 'monospace',
                      fontSize: 14,
                    ),
                  ),
                ),
              ),
          ],
        );
      },
  );

  Widget _textLink(NymColors c, String key, String label, VoidCallback run) =>
      Center(
        child: TextButton(
          key: ValueKey(key),
          onPressed: _busy ? null : run,
          style: TextButton.styleFrom(foregroundColor: c.primary),
          child: Text(label, textAlign: TextAlign.center),
        ),
      );

  Widget _card(
    NymColors c,
    String title,
    String sub, {
    String amount = '',
    List<Widget> actions = const [],
  }) => Container(
    margin: const EdgeInsets.only(bottom: 12),
    padding: const EdgeInsets.all(14),
    decoration: BoxDecoration(
      color: c.subtleFill,
      border: Border.all(color: c.glassBorder),
      borderRadius: NymRadius.rmd,
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    title,
                    style: TextStyle(
                      color: c.text,
                      fontSize: 15,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    sub,
                    style: TextStyle(
                      color: c.textDim,
                      fontSize: 13,
                      height: 1.4,
                    ),
                  ),
                ],
              ),
            ),
            if (amount.isNotEmpty) ...[
              const SizedBox(width: 12),
              Text(
                amount,
                style: TextStyle(
                  color: c.text,
                  fontSize: 17,
                  fontWeight: FontWeight.w700,
                  fontFeatures: const [FontFeature.tabularFigures()],
                ),
              ),
            ],
          ],
        ),
        if (actions.isNotEmpty) ...[
          const SizedBox(height: 12),
          Wrap(spacing: 8, runSpacing: 8, children: actions),
        ],
      ],
    ),
  );
}
