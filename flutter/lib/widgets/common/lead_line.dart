import 'dart:math' as math;

import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';

class LeadLine extends MultiChildRenderObjectWidget {
  LeadLine({super.key, required Widget lead, required Widget tail})
      : super(children: <Widget>[lead, tail]);

  @override
  RenderObject createRenderObject(BuildContext context) =>
      RenderLeadLine(Directionality.of(context));

  @override
  void updateRenderObject(BuildContext context, RenderLeadLine renderObject) {
    renderObject.textDirection = Directionality.of(context);
  }
}

class _LeadLineParentData extends ContainerBoxParentData<RenderBox> {}

class RenderLeadLine extends RenderBox
    with
        ContainerRenderObjectMixin<RenderBox, _LeadLineParentData>,
        RenderBoxContainerDefaultsMixin<RenderBox, _LeadLineParentData> {
  RenderLeadLine(this._textDirection);

  TextDirection _textDirection;
  set textDirection(TextDirection value) {
    if (value == _textDirection) return;
    _textDirection = value;
    markNeedsLayout();
  }

  RenderBox get _lead => firstChild!;
  RenderBox get _tail => lastChild!;

  @override
  void setupParentData(RenderBox child) {
    if (child.parentData is! _LeadLineParentData) {
      child.parentData = _LeadLineParentData();
    }
  }

  Size _measure(
    BoxConstraints c,
    Size Function(RenderBox child, BoxConstraints c) sizeOf, [
    void Function(Size lead, Size tail, Size all)? place,
  ]) {
    final lead =
        sizeOf(_lead, BoxConstraints(maxWidth: c.maxWidth, maxHeight: c.maxHeight));
    final rest = c.maxWidth.isFinite
        ? math.max(0.0, c.maxWidth - lead.width)
        : double.infinity;
    final tail =
        sizeOf(_tail, BoxConstraints(maxWidth: rest, maxHeight: c.maxHeight));
    final all = c.constrain(
        Size(lead.width + tail.width, math.max(lead.height, tail.height)));
    place?.call(lead, tail, all);
    return all;
  }

  @override
  Size computeDryLayout(BoxConstraints constraints) =>
      _measure(constraints, (child, c) => child.getDryLayout(c));

  @override
  void performLayout() {
    size = _measure(constraints, (child, c) {
      child.layout(c, parentUsesSize: true);
      return child.size;
    }, (lead, tail, all) {
      final rtl = _textDirection == TextDirection.rtl;
      final leadX = rtl ? all.width - lead.width : 0.0;
      final tailX = rtl ? leadX - tail.width : lead.width;
      (_lead.parentData! as _LeadLineParentData).offset =
          Offset(leadX, (all.height - lead.height) / 2);
      (_tail.parentData! as _LeadLineParentData).offset =
          Offset(tailX, (all.height - tail.height) / 2);
    });
  }

  @override
  double computeMinIntrinsicWidth(double height) =>
      _lead.getMinIntrinsicWidth(height);

  @override
  double computeMaxIntrinsicWidth(double height) =>
      _lead.getMaxIntrinsicWidth(height) + _tail.getMaxIntrinsicWidth(height);

  @override
  double computeMinIntrinsicHeight(double width) => math.max(
      _lead.getMinIntrinsicHeight(width), _tail.getMinIntrinsicHeight(width));

  @override
  double computeMaxIntrinsicHeight(double width) => math.max(
      _lead.getMaxIntrinsicHeight(width), _tail.getMaxIntrinsicHeight(width));

  @override
  double? computeDistanceToActualBaseline(TextBaseline baseline) {
    final d = _lead.getDistanceToActualBaseline(baseline);
    if (d == null) return null;
    return d + (_lead.parentData! as _LeadLineParentData).offset.dy;
  }

  @override
  void paint(PaintingContext context, Offset offset) =>
      defaultPaint(context, offset);

  @override
  bool hitTestChildren(BoxHitTestResult result, {required Offset position}) =>
      defaultHitTestChildren(result, position: position);
}
