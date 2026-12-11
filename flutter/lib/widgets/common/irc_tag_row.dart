import 'dart:math' as math;

import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';

enum IrcTagFit { fixed, name, badges }

class IrcTagParentData extends ContainerBoxParentData<RenderBox> {
  IrcTagFit fit = IrcTagFit.fixed;
}

class IrcTagPart extends ParentDataWidget<IrcTagParentData> {
  const IrcTagPart({super.key, required this.fit, required super.child});

  final IrcTagFit fit;

  @override
  void applyParentData(RenderObject renderObject) {
    final data = renderObject.parentData! as IrcTagParentData;
    if (data.fit == fit) return;
    data.fit = fit;
    renderObject.parent?.markNeedsLayout();
  }

  @override
  Type get debugTypicalAncestorWidgetClass => IrcTagRow;
}

class IrcTagRow extends MultiChildRenderObjectWidget {
  const IrcTagRow({super.key, super.children});

  @override
  RenderIrcTagRow createRenderObject(BuildContext context) =>
      RenderIrcTagRow(Directionality.of(context));

  @override
  void updateRenderObject(BuildContext context, RenderIrcTagRow renderObject) {
    renderObject.textDirection = Directionality.of(context);
  }
}

typedef _IrcTagLayout = ({
  List<BoxConstraints> constraints,
  List<Size> sizes,
  Size size,
  double used,
});

class RenderIrcTagRow extends RenderBox
    with
        ContainerRenderObjectMixin<RenderBox, IrcTagParentData>,
        RenderBoxContainerDefaultsMixin<RenderBox, IrcTagParentData>,
        DebugOverflowIndicatorMixin {
  RenderIrcTagRow(this._textDirection);

  TextDirection _textDirection;
  TextDirection get textDirection => _textDirection;
  set textDirection(TextDirection value) {
    if (value == _textDirection) return;
    _textDirection = value;
    markNeedsLayout();
  }

  double _overflow = 0;

  final LayerHandle<ClipRectLayer> _clipLayer = LayerHandle<ClipRectLayer>();

  @override
  void setupParentData(RenderBox child) {
    if (child.parentData is! IrcTagParentData) {
      child.parentData = IrcTagParentData();
    }
  }

  List<RenderBox> get _kids {
    final out = <RenderBox>[];
    for (var c = firstChild; c != null; c = childAfter(c)) {
      out.add(c);
    }
    return out;
  }

  static IrcTagFit _fit(RenderBox child) =>
      (child.parentData! as IrcTagParentData).fit;

  _IrcTagLayout _lay(BoxConstraints c, ChildLayouter layout) {
    final kids = _kids;
    final loose = BoxConstraints(maxHeight: c.maxHeight);
    final cons = List<BoxConstraints>.filled(kids.length, loose);
    final sizes = List<Size>.filled(kids.length, Size.zero);
    final bounded = c.maxWidth.isFinite;
    final name =
        bounded ? kids.indexWhere((k) => _fit(k) == IrcTagFit.name) : -1;
    final badges = kids.indexWhere((k) => _fit(k) == IrcTagFit.badges);
    var used = 0.0;
    for (var i = 0; i < kids.length; i++) {
      if (i == name) continue;
      sizes[i] = layout(kids[i], loose);
      used += sizes[i].width;
    }
    if (name >= 0) {
      var room = math.max(0.0, c.maxWidth - used);
      if (badges >= 0) {
        final full = sizes[badges].width;
        final spare =
            full - kids[badges].getMinIntrinsicWidth(double.infinity);
        if (spare > 0.01) {
          final short =
              kids[name].getMinIntrinsicWidth(double.infinity) - room;
          if (short > 0.01) {
            cons[badges] = BoxConstraints(
                maxWidth: full - math.min(short + 0.5, spare),
                maxHeight: c.maxHeight);
            sizes[badges] = layout(kids[badges], cons[badges]);
            used += sizes[badges].width - full;
            room = math.max(0.0, c.maxWidth - used);
          }
        }
      }
      cons[name] = BoxConstraints(maxWidth: room, maxHeight: c.maxHeight);
      sizes[name] = layout(kids[name], cons[name]);
      used += sizes[name].width;
    }
    var height = 0.0;
    for (final s in sizes) {
      height = math.max(height, s.height);
    }
    return (
      constraints: cons,
      sizes: sizes,
      size: c.constrain(Size(used, height)),
      used: used,
    );
  }

  List<Offset> _offsets(_IrcTagLayout l) {
    final rtl = _textDirection == TextDirection.rtl;
    final n = l.sizes.length;
    final out = List<Offset>.filled(n, Offset.zero);
    var x = rtl ? math.max(0.0, l.size.width - l.used) : 0.0;
    for (var k = 0; k < n; k++) {
      final i = rtl ? n - 1 - k : k;
      final s = l.sizes[i];
      out[i] = Offset(x, (l.size.height - s.height) / 2);
      x += s.width;
    }
    return out;
  }

  @override
  double computeMinIntrinsicWidth(double height) {
    var w = 0.0;
    for (final k in _kids) {
      w += k.getMinIntrinsicWidth(height);
    }
    return w;
  }

  @override
  double computeMaxIntrinsicWidth(double height) {
    var w = 0.0;
    for (final k in _kids) {
      w += k.getMaxIntrinsicWidth(height);
    }
    return w;
  }

  @override
  double computeMinIntrinsicHeight(double width) {
    var h = 0.0;
    for (final k in _kids) {
      h = math.max(h, k.getMinIntrinsicHeight(double.infinity));
    }
    return h;
  }

  @override
  double computeMaxIntrinsicHeight(double width) {
    var h = 0.0;
    for (final k in _kids) {
      h = math.max(h, k.getMaxIntrinsicHeight(double.infinity));
    }
    return h;
  }

  @override
  Size computeDryLayout(BoxConstraints constraints) =>
      _lay(constraints, ChildLayoutHelper.dryLayoutChild).size;

  @override
  double? computeDryBaseline(
      BoxConstraints constraints, TextBaseline baseline) {
    final l = _lay(constraints, ChildLayoutHelper.dryLayoutChild);
    final at = _offsets(l);
    final kids = _kids;
    double? best;
    for (var i = 0; i < kids.length; i++) {
      final b = kids[i].getDryBaseline(l.constraints[i], baseline);
      if (b == null) continue;
      final y = b + at[i].dy;
      best = best == null ? y : math.min(best, y);
    }
    return best;
  }

  @override
  void performLayout() {
    final l = _lay(constraints, ChildLayoutHelper.layoutChild);
    size = l.size;
    _overflow = math.max(0.0, l.used - size.width);
    final at = _offsets(l);
    final kids = _kids;
    for (var i = 0; i < kids.length; i++) {
      (kids[i].parentData! as IrcTagParentData).offset = at[i];
    }
  }

  @override
  double? computeDistanceToActualBaseline(TextBaseline baseline) =>
      defaultComputeDistanceToHighestActualBaseline(baseline);

  @override
  bool hitTestChildren(BoxHitTestResult result, {required Offset position}) =>
      defaultHitTestChildren(result, position: position);

  @override
  void paint(PaintingContext context, Offset offset) {
    if (_overflow <= 0) {
      _clipLayer.layer = null;
      defaultPaint(context, offset);
      return;
    }
    if (size.isEmpty) return;
    _clipLayer.layer = context.pushClipRect(
      needsCompositing,
      offset,
      Offset.zero & size,
      defaultPaint,
      oldLayer: _clipLayer.layer,
    );
    assert(() {
      paintOverflowIndicator(context, offset, Offset.zero & size,
          Rect.fromLTWH(0, 0, size.width + _overflow, 0));
      return true;
    }());
  }

  @override
  void dispose() {
    _clipLayer.layer = null;
    super.dispose();
  }
}
