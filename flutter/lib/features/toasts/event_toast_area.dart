import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';

final ValueNotifier<Rect?> eventToastRegion = ValueNotifier<Rect?>(null);
final ValueNotifier<Rect?> eventToastComposer = ValueNotifier<Rect?>(null);

class EventToastAreaReporter extends StatefulWidget {
  const EventToastAreaReporter(
      {super.key, required this.target, this.end = 0, required this.child});

  final ValueNotifier<Rect?> target;
  final double end;
  final Widget child;

  @override
  State<EventToastAreaReporter> createState() => _EventToastAreaReporterState();
}

class _EventToastAreaReporterState extends State<EventToastAreaReporter> {
  Rect? _last;
  bool _scheduled = false;

  void _schedule() {
    if (_scheduled) return;
    _scheduled = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _scheduled = false;
      if (!mounted) return;
      final box = context.findRenderObject();
      if (box is! RenderBox || !box.attached || !box.hasSize) return;
      final full = box.localToGlobal(Offset.zero) & box.size;
      final cut = widget.end.clamp(0.0, full.width);
      final rect = context.getInheritedWidgetOfExactType<Directionality>()
                  ?.textDirection ==
              TextDirection.rtl
          ? Rect.fromLTRB(full.left + cut, full.top, full.right, full.bottom)
          : Rect.fromLTRB(full.left, full.top, full.right - cut, full.bottom);
      _last = rect;
      if (widget.target.value != rect) widget.target.value = rect;
    });
  }

  @override
  void didUpdateWidget(EventToastAreaReporter oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.end != widget.end) _schedule();
  }

  @override
  void dispose() {
    final target = widget.target;
    final mine = _last;
    if (mine != null && target.value == mine) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (target.value == mine) target.value = null;
      });
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) =>
      _AreaProbe(onPlaced: _schedule, child: widget.child);
}

class _AreaProbe extends SingleChildRenderObjectWidget {
  const _AreaProbe({required this.onPlaced, super.child});

  final VoidCallback onPlaced;

  @override
  RenderObject createRenderObject(BuildContext context) =>
      _RenderAreaProbe(onPlaced);

  @override
  void updateRenderObject(BuildContext context, _RenderAreaProbe renderObject) {
    renderObject.onPlaced = onPlaced;
  }
}

class _RenderAreaProbe extends RenderProxyBox {
  _RenderAreaProbe(this.onPlaced);

  VoidCallback onPlaced;

  @override
  void performLayout() {
    super.performLayout();
    onPlaced();
  }

  @override
  void paint(PaintingContext context, Offset offset) {
    super.paint(context, offset);
    onPlaced();
  }
}
