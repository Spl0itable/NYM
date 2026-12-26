import 'dart:async';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_svg/flutter_svg.dart';

import '../../core/theme/nym_colors.dart';
import '../../widgets/nym_svg_bytes.dart';

/// Soft glows in the theme's own colors under a faint field of # marks.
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
                    CustomPaint(painter: _GlowPainter(c)),
                    _pattern(c),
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

  Widget _pattern(NymColors c) {
    final Widget marks = Opacity(
      opacity: c.isLight ? 0.06 : 0.18,
      child: const _Hashes(key: Key('setupHashes')),
    );
    final grey = HSVColor.fromColor(c.primary).saturation == 0;
    return ShaderMask(
      blendMode: BlendMode.dstIn,
      shaderCallback: (rect) => ui.Gradient.radial(
        Offset.zero,
        1,
        const [Color(0xFF000000), Color(0xFF000000), Color(0x00000000)],
        const [0, 0.15, 0.78],
        TileMode.clamp,
        (Matrix4.identity()
              ..translateByDouble(rect.width / 2, rect.height * 0.4, 0, 1)
              ..scaleByDouble(rect.width * 0.85, rect.height * 0.7, 1, 1))
            .storage,
      ),
      child: grey
          ? ColorFiltered(
              colorFilter: const ColorFilter.matrix([
                0.2126, 0.7152, 0.0722, 0, 0,
                0.2126, 0.7152, 0.0722, 0, 0,
                0.2126, 0.7152, 0.0722, 0, 0,
                0, 0, 0, 1, 0,
              ]),
              child: marks,
            )
          : marks,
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
  const _GlowPainter(this.theme);

  final NymColors theme;

  @override
  void paint(Canvas canvas, Size size) {
    _spot(canvas, size, 0.08, -0.06, 960, 608, theme.primaryA(0.17));
    _spot(canvas, size, 1, 0.12, 896, 640, theme.secondaryA(0.17));
    _spot(canvas, size, 0.5, 1.12, 800, 416, theme.secondaryA(0.09));
  }

  void _spot(Canvas canvas, Size size, double x, double y, double w,
      double ry, Color color) {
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
  bool shouldRepaint(_GlowPainter old) =>
      old.theme.primary != theme.primary ||
      old.theme.secondary != theme.secondary;
}
