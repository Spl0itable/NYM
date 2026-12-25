import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';

import '../../core/theme/nym_a11y.dart';
import '../../core/utils/nym_utils.dart';
import '../../features/layout/layout_model.dart' show mentionSuffixRanges;

TextStyle nymSuffixStyle(TextStyle base,
    {bool contrast = false, bool genesis = false}) {
  final color = base.color ?? const Color(0xFFFFFFFF);
  return base.copyWith(
    color: color.withValues(alpha: color.a * (contrast ? 1 : 0.7)),
    fontSize: (base.fontSize ?? 14) * 0.9,
    fontWeight: contrast ? FontWeight.w400 : FontWeight.w300,
  );
}

TextStyle resolvedNymStyle(BuildContext context, TextStyle? style) =>
    DefaultTextStyle.of(context).style.merge(style);

TextStyle nymSuffixStyleOf(BuildContext context, TextStyle? base,
        {bool genesis = false}) =>
    nymSuffixStyle(resolvedNymStyle(context, base),
        contrast: context.highContrast, genesis: genesis);

final RegExp _labelRe = RegExp(r'^([\s\S]*[^\s#])(#(?:[0-9a-f]{4}|\?{4}))$',
    caseSensitive: false);

final RegExp nymSuffixPattern = RegExp(
    r'''(?<=[^\s#@(\[{/\\"'`<>=?&:;,.!])#([0-9a-f]{4}|\?{4})(?![0-9a-z_])''',
    caseSensitive: false);

final RegExp _tailRe = RegExp(
    r'^(?:[\s\S]*#([0-9a-f]{4})|([0-9a-f]{4})|[0-9a-f]{60}([0-9a-f]{4}))$',
    caseSensitive: false);

String nymTail(String value) {
  final m = _tailRe.firstMatch(value);
  if (m == null) return '';
  return (m.group(1) ?? m.group(2) ?? m.group(3)!).toLowerCase();
}

bool Function(String hex) knownNymSuffix(
    {String sender = '', Iterable<String> also = const []}) {
  final own = {nymTail(sender), for (final v in also) nymTail(v)}..remove('');
  return (hex) => own.contains(hex) || isSeenNymSuffix(hex);
}

({String base, String suffix}) splitNymLabel(String label) {
  final m = _labelRe.firstMatch(label);
  if (m == null) return (base: label, suffix: '');
  return (base: m.group(1)!, suffix: m.group(2)!);
}

final RegExp _nymBidiControls =
    RegExp('[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]');

final RegExp _nymLineBreaks = RegExp('[\t\n\v\f\r\u0085\u2028\u2029]');

String shownNymBase(String base) => base
    .replaceAll(_nymBidiControls, '')
    .replaceAll(_nymLineBreaks, ' ');

String isolateNym(String base) => '\u2068${shownNymBase(base)}\u2069';

String isolateNymSuffix(String suffix) =>
    suffix.isEmpty ? '' : '\u2066$suffix\u2069';

String isolateNymParts(String base, String suffix) =>
    '${isolateNym(base)}${isolateNymSuffix(_hashed(suffix))}';

String isolateNymLabel(String label) {
  final p = splitNymLabel(label);
  return isolateNymParts(p.base, p.suffix);
}

String balancedNymIsolates(String text) {
  final out = StringBuffer();
  var open = 0;
  for (final c in text.codeUnits) {
    if (c >= 0x2066 && c <= 0x2068) {
      open++;
    } else if (c == 0x2069) {
      if (open == 0) continue;
      open--;
    }
    out.writeCharCode(c);
  }
  for (var i = 0; i < open; i++) {
    out.writeCharCode(0x2069);
  }
  return out.toString();
}

List<InlineSpan> nymSentenceSpans(
    String text, List<List<int>> ranges, TextStyle dim) {
  final n = text.length;
  final dimAt = List<bool>.filled(n, false);
  for (final r in ranges) {
    if (r[0] < 0 || r[1] > n) continue;
    for (var i = r[0]; i < r[1]; i++) {
      dimAt[i] = true;
    }
  }
  final pairEnd = <int, int>{};
  final open = <int>[];
  for (var i = 0; i < n; i++) {
    final c = text.codeUnitAt(i);
    if (c >= 0x2066 && c <= 0x2068) {
      open.add(i);
    } else if (c == 0x2069 && open.isNotEmpty) {
      final a = open.removeLast();
      if (open.isEmpty) pairEnd[a] = i + 1;
    }
  }
  final parts = <InlineSpan>[];
  void styled(int a, int b) {
    var at = a;
    while (at < b) {
      var e = at + 1;
      while (e < b && dimAt[e] == dimAt[at]) {
        e++;
      }
      parts.add(TextSpan(
          text: text.substring(at, e), style: dimAt[at] ? dim : null));
      at = e;
    }
  }

  var i = 0;
  while (i < n) {
    final end = pairEnd[i];
    if (end != null) {
      styled(i, end);
      i = end;
      continue;
    }
    var e = i + 1;
    while (e < n && !pairEnd.containsKey(e) && dimAt[e] == dimAt[i]) {
      e++;
    }
    final run = text.substring(i, e);
    if (!dimAt[i] && _nymBidiControls.hasMatch(run)) {
      parts.add(TextSpan(text: '\u2068${balancedNymIsolates(run)}\u2069'));
    } else {
      parts.add(TextSpan(text: run, style: dimAt[i] ? dim : null));
    }
    i = e;
  }
  return parts;
}

bool hasNymBidiControl(String text) => _nymBidiControls.hasMatch(text);

List<InlineSpan> isolatedNymSpans(String base, String suffix,
        {TextStyle? style, TextStyle? dim}) =>
    [
      TextSpan(
          text: suffix.isEmpty ? isolateNym(base) : '${isolateNym(base)}\u2066',
          style: style),
      if (suffix.isNotEmpty) ...[
        TextSpan(text: suffix, style: dim),
        TextSpan(text: '\u2069', style: style),
      ],
    ];

String _hashed(String suffix) =>
    suffix.isEmpty || suffix.startsWith('#') ? suffix : '#$suffix';

List<List<int>> nymSuffixRanges(String text,
    {bool Function(String hex)? known}) {
  final out = <List<int>>[];
  for (final m in nymSuffixPattern.allMatches(text)) {
    if (known != null && !known(m.group(1)!.toLowerCase())) continue;
    var s = m.start;
    while (s > 0 && text[s - 1].trim().isNotEmpty) {
      s--;
    }
    if (text.substring(s, m.start).contains('/')) continue;
    out.add([m.start, m.end]);
  }
  return out;
}

List<List<int>> composedNymRanges(String text,
        {bool Function(String hex)? known}) =>
    mergeNymRanges(mentionSuffixRanges(text),
        nymSuffixRanges(text, known: known ?? knownNymSuffix()));

List<List<int>> mergeNymRanges(List<List<int>> a, List<List<int>> b) {
  final all = [...a, ...b]..sort((x, y) => x[0].compareTo(y[0]));
  final out = <List<int>>[];
  for (final r in all) {
    if (out.isNotEmpty && r[0] < out.last[1]) {
      if (r[1] > out.last[1]) out.last[1] = r[1];
      continue;
    }
    out.add([r[0], r[1]]);
  }
  return out;
}

List<InlineSpan> nymRangeSpans(
    String text, List<List<int>> ranges, TextStyle dim) {
  final parts = <InlineSpan>[];
  var at = 0;
  for (final r in ranges) {
    if (r[0] < at || r[1] > text.length) continue;
    if (r[0] > at) parts.add(TextSpan(text: text.substring(at, r[0])));
    parts.add(TextSpan(text: text.substring(r[0], r[1]), style: dim));
    at = r[1];
  }
  if (at < text.length) parts.add(TextSpan(text: text.substring(at)));
  return parts;
}

TextSpan nymTextSpan(BuildContext context, String text,
    {TextStyle? style,
    List<List<int>> extra = const [],
    bool bare = true,
    Iterable<String> known = const []}) {
  final ranges = mergeNymRanges(
      bare
          ? composedNymRanges(text, known: knownNymSuffix(also: known))
          : const [],
      extra);
  if (ranges.isEmpty && !hasNymBidiControl(text)) {
    return TextSpan(text: text, style: style);
  }
  return TextSpan(
      style: style,
      children:
          nymSentenceSpans(text, ranges, nymSuffixStyleOf(context, style)));
}

List<InlineSpan> nymLabelSpans(
    BuildContext context, String base, String suffix, TextStyle style,
    {bool genesis = false}) {
  return isolatedNymSpans(base, _hashed(suffix),
      style: style, dim: nymSuffixStyleOf(context, style, genesis: genesis));
}

String keepNymBase(String base, int? keep) {
  if (keep == null) return base;
  final g = base.characters;
  if (g.length <= keep) return base;
  return '${g.take(keep)}\u2026';
}

String nymLeadOf(String base) {
  final g = base.characters;
  return g.take(base.startsWith('@') && g.length > 1 ? 2 : 1).toString();
}

int? fitNymKeep(String base, double maxWidth, double Function(int? keep) widthOf) {
  if (!maxWidth.isFinite) return null;
  final whole = widthOf(null);
  if (whole <= maxWidth + 0.01) return null;
  var lo = 1;
  var hi = base.characters.length - 1;
  if (hi < 1) return null;
  while (lo < hi) {
    final mid = (lo + hi + 1) ~/ 2;
    if (widthOf(mid) <= maxWidth + 0.01) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return widthOf(lo) < whole ? lo : null;
}

double nymSpanWidth(BuildContext context, InlineSpan span,
    [List<PlaceholderDimensions> placeholders = const []]) {
  final tp = TextPainter(
    text: span,
    textDirection: Directionality.of(context),
    textScaler: MediaQuery.textScalerOf(context),
    maxLines: 1,
  );
  if (placeholders.isNotEmpty) tp.setPlaceholderDimensions(placeholders);
  tp.layout();
  final w = tp.width;
  tp.dispose();
  return w;
}

typedef NymLineMeasure = ({
  InlineSpan span,
  List<PlaceholderDimensions> placeholders
});

class NymFitLine extends StatelessWidget {
  const NymFitLine({
    super.key,
    required this.base,
    required this.span,
    this.measure,
    this.style,
    this.textKey,
  });

  final String base;
  final InlineSpan Function(int? keep) span;
  final NymLineMeasure Function(int? keep)? measure;
  final TextStyle? style;
  final Key? textKey;

  @override
  Widget build(BuildContext context) {
    final root = resolvedNymStyle(context, style);
    NymLineMeasure measured(int? keep) =>
        measure?.call(keep) ??
        (span: span(keep), placeholders: const <PlaceholderDimensions>[]);
    TextSpan rooted(NymLineMeasure m) =>
        TextSpan(style: root, children: [m.span]);
    final whole = measured(null);
    return _NymLineIntrinsics(
      line: rooted(whole),
      placeholders: whole.placeholders,
      textDirection: Directionality.of(context),
      textScaler: MediaQuery.textScalerOf(context),
      child: LayoutBuilder(builder: (context, box) {
        final keep = fitNymKeep(base, box.maxWidth, (k) {
          final m = measured(k);
          return nymSpanWidth(context, rooted(m), m.placeholders);
        });
        return Text.rich(span(keep),
            key: textKey,
            style: style,
            maxLines: 1,
            overflow: TextOverflow.ellipsis);
      }),
    );
  }
}

class _NymLineIntrinsics extends SingleChildRenderObjectWidget {
  const _NymLineIntrinsics({
    required this.line,
    required this.placeholders,
    required this.textDirection,
    required this.textScaler,
    required super.child,
  });

  final InlineSpan line;
  final List<PlaceholderDimensions> placeholders;
  final TextDirection textDirection;
  final TextScaler textScaler;

  @override
  RenderObject createRenderObject(BuildContext context) =>
      _RenderNymLineIntrinsics(line, placeholders, textDirection, textScaler);

  @override
  void updateRenderObject(
          BuildContext context, _RenderNymLineIntrinsics renderObject) =>
      renderObject.update(line, placeholders, textDirection, textScaler);
}

class _RenderNymLineIntrinsics extends RenderProxyBox {
  _RenderNymLineIntrinsics(
      this._line, this._placeholders, this._dir, this._scaler);

  InlineSpan _line;
  List<PlaceholderDimensions> _placeholders;
  TextDirection _dir;
  TextScaler _scaler;
  Size? _measured;

  void update(InlineSpan line, List<PlaceholderDimensions> placeholders,
      TextDirection dir, TextScaler scaler) {
    _line = line;
    _placeholders = placeholders;
    _dir = dir;
    _scaler = scaler;
    _measured = null;
    markNeedsLayout();
  }

  Size get _size {
    final hit = _measured;
    if (hit != null) return hit;
    final tp = TextPainter(
        text: _line, textDirection: _dir, textScaler: _scaler, maxLines: 1);
    if (_placeholders.isNotEmpty) tp.setPlaceholderDimensions(_placeholders);
    tp.layout();
    final out = Size(tp.width, tp.height);
    tp.dispose();
    return _measured = out;
  }

  @override
  double computeMinIntrinsicWidth(double height) => 0;

  @override
  double computeMaxIntrinsicWidth(double height) => _size.width;

  @override
  double computeMinIntrinsicHeight(double width) => _size.height;

  @override
  double computeMaxIntrinsicHeight(double width) => _size.height;

  @override
  Size computeDryLayout(BoxConstraints constraints) =>
      constraints.constrain(_size);
}

class NymFitText extends StatelessWidget {
  const NymFitText(this.label, {super.key, this.style, this.span});

  final String label;
  final TextStyle? style;
  final InlineSpan Function(String label)? span;

  @override
  Widget build(BuildContext context) {
    final p = splitNymLabel(label);
    if (p.suffix.isEmpty) {
      return Text.rich(span?.call(label) ?? TextSpan(text: label),
          style: style, maxLines: 1, overflow: TextOverflow.ellipsis);
    }
    final base = capMentionBase(p.base);
    return NymFitLine(
      base: base,
      style: style,
      span: (keep) {
        final b = keepNymBase(base, keep);
        return span?.call('$b${p.suffix}') ??
            TextSpan(
                children: nymLabelSpans(
                    context, b, p.suffix, resolvedNymStyle(context, style)));
      },
    );
  }
}

class NymText extends StatelessWidget {
  const NymText(
    this.text, {
    super.key,
    this.style,
    this.maxLines,
    this.overflow,
    this.textAlign,
    this.softWrap,
    this.known = const [],
  });

  final String text;
  final TextStyle? style;
  final int? maxLines;
  final TextOverflow? overflow;
  final TextAlign? textAlign;
  final bool? softWrap;
  final List<String> known;

  @override
  Widget build(BuildContext context) => Text.rich(
        nymTextSpan(context, text, style: style, known: known),
        maxLines: maxLines,
        overflow: overflow,
        textAlign: textAlign,
        softWrap: softWrap,
      );
}

class NymLabel extends StatelessWidget {
  const NymLabel(
    this.nym, {
    super.key,
    this.pubkey,
    this.suffix,
    this.style,
    this.genesis = false,
    this.maxLines = 1,
    this.textAlign,
  });

  final String nym;
  final String? pubkey;
  final String? suffix;
  final TextStyle? style;
  final bool genesis;
  final int? maxLines;
  final TextAlign? textAlign;

  ({String base, String suffix}) get parts {
    final p = _parts;
    if (p.suffix.isEmpty) return (base: shownNymBase(p.base), suffix: '');
    return (base: shownNymBase(capMentionBase(p.base)), suffix: p.suffix);
  }

  ({String base, String suffix}) get _parts {
    if (suffix != null) return (base: nym, suffix: _hashed(suffix!));
    if (pubkey != null) {
      final base = stripPubkeySuffix(nym);
      return (
        base: shownNymBase(base).trim().isEmpty && shownNymBase(nym).trim().isNotEmpty
            ? capNymBase(nym)
            : base,
        suffix: '#${getPubkeySuffix(pubkey!)}'
      );
    }
    return splitNymLabel(nym);
  }

  @override
  Widget build(BuildContext context) {
    final p = parts;
    if (p.suffix.isEmpty) {
      return Text(p.base,
          style: style,
          maxLines: maxLines,
          overflow: maxLines == null ? null : TextOverflow.ellipsis,
          textAlign: textAlign);
    }
    final dim = nymSuffixStyleOf(context, style, genesis: genesis);
    if (maxLines != 1) {
      return Text.rich(
        TextSpan(
            style: style, children: isolatedNymSpans(p.base, p.suffix, dim: dim)),
        maxLines: maxLines,
        overflow: maxLines == null ? null : TextOverflow.ellipsis,
        textAlign: textAlign,
      );
    }
    return _NymLabelRow(
      label: '${p.base}${p.suffix}',
      full: Text.rich(
        TextSpan(
            style: style, children: isolatedNymSpans(p.base, p.suffix, dim: dim)),
        maxLines: 1,
        softWrap: false,
        overflow: TextOverflow.ellipsis,
      ),
      base: Text(p.base,
          style: style,
          maxLines: 1,
          softWrap: false,
          overflow: TextOverflow.ellipsis),
      lead: Text('${nymLeadOf(p.base)}\u2026',
          style: style,
          maxLines: 1,
          softWrap: false,
          overflow: TextOverflow.clip),
      suffix: Text(p.suffix,
          style: dim,
          maxLines: 1,
          softWrap: false,
          textDirection: TextDirection.ltr),
    );
  }
}

class _NymLabelRow extends MultiChildRenderObjectWidget {
  _NymLabelRow(
      {required this.label,
      required Widget full,
      required Widget base,
      required Widget lead,
      required Widget suffix})
      : super(children: <Widget>[full, base, lead, suffix]);

  final String label;

  @override
  RenderObject createRenderObject(BuildContext context) =>
      _RenderNymLabelRow(Directionality.of(context), label);

  @override
  void updateRenderObject(
      BuildContext context, _RenderNymLabelRow renderObject) {
    renderObject
      ..textDirection = Directionality.of(context)
      ..label = label;
  }
}

class _NymLabelParentData extends ContainerBoxParentData<RenderBox> {}

typedef _Placement = ({
  bool whole,
  bool cut,
  Size size,
  Offset base,
  Offset suffix,
  double baseline,
});

class _RenderNymLabelRow extends RenderBox
    with
        ContainerRenderObjectMixin<RenderBox, _NymLabelParentData>,
        RenderBoxContainerDefaultsMixin<RenderBox, _NymLabelParentData> {
  _RenderNymLabelRow(this._textDirection, this._label);

  TextDirection _textDirection;
  set textDirection(TextDirection value) {
    if (value == _textDirection) return;
    _textDirection = value;
    markNeedsLayout();
    markNeedsSemanticsUpdate();
  }

  String _label;
  set label(String value) {
    if (value == _label) return;
    _label = value;
    markNeedsSemanticsUpdate();
  }

  bool _whole = true;
  bool _cut = false;

  @override
  void setupParentData(RenderBox child) {
    if (child.parentData is! _NymLabelParentData) {
      child.parentData = _NymLabelParentData();
    }
  }

  RenderBox get _full => firstChild!;
  RenderBox get _base => childAfter(firstChild!)!;
  RenderBox get _lead => childAfter(_base)!;
  RenderBox get _suffix => lastChild!;

  _NymLabelParentData _pd(RenderBox child) =>
      child.parentData! as _NymLabelParentData;

  @override
  double computeMinIntrinsicWidth(double height) => math.min(
      _full.getMaxIntrinsicWidth(height),
      _lead.getMaxIntrinsicWidth(height) +
          _suffix.getMaxIntrinsicWidth(height));

  @override
  double computeMaxIntrinsicWidth(double height) =>
      _full.getMaxIntrinsicWidth(height);

  @override
  double computeMinIntrinsicHeight(double width) =>
      getDryLayout(BoxConstraints(maxWidth: width)).height;

  @override
  double computeMaxIntrinsicHeight(double width) =>
      getDryLayout(BoxConstraints(maxWidth: width)).height;

  _Placement _place(
    BoxConstraints c,
    Size Function(RenderBox child, BoxConstraints c) sizeOf,
    double? Function(RenderBox child, BoxConstraints c) baselineOf,
  ) {
    final fc = BoxConstraints(maxWidth: c.maxWidth, maxHeight: c.maxHeight);
    final f = sizeOf(_full, fc);
    final sc = BoxConstraints(maxWidth: c.maxWidth, maxHeight: c.maxHeight);
    final s = sizeOf(_suffix, sc);
    final bc = BoxConstraints(
        maxWidth: c.maxWidth.isFinite
            ? math.max(0.0, c.maxWidth - s.width)
            : double.infinity,
        maxHeight: c.maxHeight);
    final b0 = sizeOf(_base, bc);
    final l = sizeOf(_lead, bc);
    final cut = bc.maxWidth.isFinite &&
        bc.maxWidth + 0.01 <
            math.min(_base.getMaxIntrinsicWidth(double.infinity),
                _lead.getMaxIntrinsicWidth(double.infinity));
    final b = cut ? l : b0;
    final whole = !c.maxWidth.isFinite ||
        _full.getMaxIntrinsicWidth(double.infinity) <= c.maxWidth + 0.01;
    final rtl = _textDirection == TextDirection.rtl;
    if (whole) {
      final size = c.constrain(f);
      return (
        whole: true,
        cut: false,
        size: size,
        base: Offset(rtl ? math.max(0.0, size.width - f.width) : 0, 0),
        suffix: Offset.zero,
        baseline: baselineOf(_full, fc) ?? f.height,
      );
    }
    final ba = baselineOf(cut ? _lead : _base, bc) ?? b.height;
    final sa = baselineOf(_suffix, sc) ?? s.height;
    final top = math.max(ba, sa);
    final bTop = top - ba;
    final sTop = top - sa;
    final w = b.width + s.width;
    final size =
        c.constrain(Size(w, math.max(bTop + b.height, sTop + s.height)));
    final shift = rtl ? math.max(0.0, size.width - w) : 0.0;
    return (
      whole: false,
      cut: cut,
      size: size,
      base: Offset(rtl ? shift + s.width : 0, bTop),
      suffix: Offset(rtl ? shift : b.width, sTop),
      baseline: top,
    );
  }

  @override
  Size computeDryLayout(BoxConstraints constraints) => _place(
        constraints,
        (child, c) => child.getDryLayout(c),
        (child, c) => child.getDryBaseline(c, TextBaseline.alphabetic),
      ).size;

  @override
  double? computeDryBaseline(
          BoxConstraints constraints, TextBaseline baseline) =>
      _place(
        constraints,
        (child, c) => child.getDryLayout(c),
        (child, c) => child.getDryBaseline(c, baseline),
      ).baseline;

  @override
  void performLayout() {
    final p = _place(
      constraints,
      (child, c) {
        child.layout(c, parentUsesSize: true);
        return child.size;
      },
      (child, c) => child.getDistanceToBaseline(TextBaseline.alphabetic),
    );
    _whole = p.whole;
    _cut = p.cut;
    _pd(_full).offset = p.whole ? p.base : Offset.zero;
    _pd(_base).offset = p.whole ? Offset.zero : p.base;
    _pd(_lead).offset = p.whole ? Offset.zero : p.base;
    _pd(_suffix).offset = p.whole ? Offset.zero : p.suffix;
    size = p.size;
  }

  RenderBox get _name => _cut ? _lead : _base;

  List<RenderBox> get _shown => _whole ? [_full] : [_name, _suffix];

  @override
  bool paintsChild(RenderBox child) => _shown.contains(child);

  @override
  double? computeDistanceToActualBaseline(TextBaseline baseline) {
    final child = _whole ? _full : _name;
    final d = child.getDistanceToActualBaseline(baseline);
    if (d == null) return null;
    return d + _pd(child).offset.dy;
  }

  @override
  void paint(PaintingContext context, Offset offset) {
    for (final child in _shown) {
      context.paintChild(child, offset + _pd(child).offset);
    }
  }

  @override
  bool hitTestChildren(BoxHitTestResult result, {required Offset position}) {
    for (final child in _shown.reversed) {
      final hit = result.addWithPaintOffset(
        offset: _pd(child).offset,
        position: position,
        hitTest: (result, transformed) =>
            child.hitTest(result, position: transformed),
      );
      if (hit) return true;
    }
    return false;
  }

  @override
  void describeSemanticsConfiguration(SemanticsConfiguration config) {
    super.describeSemanticsConfiguration(config);
    config
      ..label = _label
      ..textDirection = _textDirection;
  }

  @override
  void visitChildrenForSemantics(RenderObjectVisitor visitor) {}
}

class NymBareSuffixScope extends InheritedWidget {
  const NymBareSuffixScope(
      {super.key, required super.child, this.enabled = true});

  final bool enabled;

  static bool of(BuildContext context) =>
      context
          .dependOnInheritedWidgetOfExactType<NymBareSuffixScope>()
          ?.enabled ??
      false;

  @override
  bool updateShouldNotify(NymBareSuffixScope oldWidget) =>
      oldWidget.enabled != enabled;
}
