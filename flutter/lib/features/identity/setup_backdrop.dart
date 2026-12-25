import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_svg/flutter_svg.dart';

import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../widgets/nym_svg_bytes.dart';

/// The homepage backdrop: soft green and cyan glows under a faint field of # marks.
class SetupBackdrop extends StatelessWidget {
  const SetupBackdrop({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return Stack(
      children: [
        Positioned.fill(
          child: ExcludeSemantics(
            child: IgnorePointer(
              child: RepaintBoundary(
                child: Stack(
                  fit: StackFit.expand,
                  children: [
                    ColoredBox(color: c.bg),
                    CustomPaint(painter: _GlowPainter(light: c.isLight)),
                    LayoutBuilder(
                      builder: (context, box) =>
                          _pattern(box.maxWidth, c.isLight),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
        Positioned.fill(child: child),
      ],
    );
  }

  Widget _pattern(double width, bool light) {
    final phone = width <= NymDimens.mobileBreakpoint;
    final marks = Opacity(
      opacity: phone ? (light ? 0.035 : 0.06) : (light ? 0.07 : 0.17),
      child: const _Hashes(key: Key('setupHashes')),
    );
    if (phone) return marks;
    double at(double px) => ((width / 2 + px) / width).clamp(0.0, 1.0);
    const quiet = Color(0x1F000000);
    const full = Color(0xFF000000);
    return ShaderMask(
      blendMode: BlendMode.dstIn,
      shaderCallback: (rect) => LinearGradient(
        colors: const [full, quiet, quiet, full],
        stops: [at(-512), at(-272), at(272), at(512)],
      ).createShader(rect),
      child: marks,
    );
  }
}

class _Hashes extends StatefulWidget {
  const _Hashes({super.key});

  @override
  State<_Hashes> createState() => _HashesState();
}

class _HashesState extends State<_Hashes> {
  static String? _source;

  @override
  void initState() {
    super.initState();
    if (_source == null) unawaited(_load());
  }

  Future<void> _load() async {
    try {
      _source = await rootBundle.loadString('assets/images/setup-hashes.svg');
    } catch (_) {
      return;
    }
    if (mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    final source = _source;
    return SizedBox.expand(
      child: source == null
          ? null
          : SvgPicture(NymSvgLoader(source), fit: BoxFit.cover),
    );
  }
}

class _GlowPainter extends CustomPainter {
  const _GlowPainter({required this.light});

  final bool light;

  @override
  void paint(Canvas canvas, Size size) {
    final green = light ? const Color(0xFF00C864) : const Color(0xFF00FF78);
    final cyan = light ? const Color(0xFF0096DC) : const Color(0xFF00D4FF);
    _glow(canvas, size, 0.78, 0.36, 640, 448,
        green.withValues(alpha: light ? 0.12 : 0.13));
    _glow(canvas, size, 0.95, 0.90, 544, 416, cyan.withValues(alpha: 0.10));
    _glow(canvas, size, 0.06, 0.14, 576, 480, cyan.withValues(alpha: 0.08));
  }

  void _glow(Canvas canvas, Size size, double x, double y, double rx,
      double ry, Color color) {
    final w = math.min(rx, size.width * 0.9);
    if (w <= 0) return;
    canvas.save();
    canvas.clipRect(Offset.zero & size);
    canvas.translate(size.width * x, size.height * y);
    canvas.scale(1, ry / w);
    canvas.drawCircle(
      Offset.zero,
      w,
      Paint()
        ..shader = RadialGradient(
          colors: [color, color.withValues(alpha: 0)],
          stops: const [0, 0.7],
        ).createShader(Rect.fromCircle(center: Offset.zero, radius: w)),
    );
    canvas.restore();
  }

  @override
  bool shouldRepaint(_GlowPainter old) => old.light != light;
}
