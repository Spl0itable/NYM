import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_theme_swap.dart';
import '../../core/utils/nym_utils.dart';
import '../../features/i18n/i18n.dart';
import '../../features/pms/upload_activity.dart';
import '../../features/shop/cosmetics.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../common/nym_avatar.dart';
import '../common/nym_label.dart';
import '../context_menu/profile_badges.dart';

/// Typing-indicator row for a conversation; reads `AppState.typing` against a live clock so it self-expires.
class TypingIndicatorRow extends ConsumerStatefulWidget {
  const TypingIndicatorRow({super.key, this.storageKey, this.threadRoot});

  static const double avatarSize = 18;
  static const double flairSize = avatarSize;
  static const double _flairGap = 5;

  /// Conversation to watch; null uses the active view's key.
  final String? storageKey;

  final String? threadRoot;

  @override
  ConsumerState<TypingIndicatorRow> createState() => _TypingIndicatorRowState();
}

class _TypingIndicatorRowState extends ConsumerState<TypingIndicatorRow> {
  Timer? _ticker;

  @override
  void dispose() {
    _ticker?.cancel();
    super.dispose();
  }

  String _shown = '';

  String _typingSig(AppState s) {
    final prefix = '${widget.storageKey ?? s.view.storageKey}|';
    final b = StringBuffer(prefix);
    for (final pk in _activeTypers(s)) {
      b
        ..write(pk)
        ..write('\u0000')
        ..write(s.users[pk]?.nym ?? '')
        ..write('\u0000')
        ..write(s.typingActivity['$prefix$pk'] ?? '')
        ..write('\u0001');
    }
    return b.toString();
  }

  List<String> _activeTypers(AppState app) {
    final storageKey = widget.storageKey ?? app.view.storageKey;
    final prefix = '$storageKey|';
    final now = DateTime.now().millisecondsSinceEpoch;
    final out = <String>[];
    app.typing.forEach((k, expiry) {
      if (k.startsWith(prefix) &&
          expiry > now &&
          typingShownIn(app, k, storageKey, widget.threadRoot)) {
        final pk = k.substring(prefix.length);
        if (!app.isPersonHidden(pk)) out.add(pk);
      }
    });
    return out;
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    ref.watch(appStateProvider.select(_typingSig));
    final app = ref.read(appStateProvider);
    final pubkeys = _activeTypers(app);
    final active = pubkeys.isNotEmpty;
    _shown = pubkeys.join(',');

    // Tick every second while anyone types so the row hides when the last indicator expires.
    if (active) {
      _ticker ??= Timer.periodic(const Duration(seconds: 1), (_) {
        if (!mounted) return;
        final now = _activeTypers(ref.read(appStateProvider)).join(',');
        if (now != _shown) setState(() {});
      });
    } else {
      _ticker?.cancel();
      _ticker = null;
    }

    String nymOf(String pk) {
      final nym = app.users[pk]?.nym;
      return (nym != null && nym.isNotEmpty) ? nym : 'Someone';
    }

    final controller = ref.read(nostrControllerProvider);

    final lineStyle = TextStyle(color: c.textDim, fontSize: 12, height: 1);

    final cosmetics = {
      for (final pk in pubkeys.take(2)) pk: ref.watch(userCosmeticsProvider(pk)),
    };
    UserCosmetics cosmeticsOf(String pk) =>
        cosmetics[pk] ?? ref.read(userCosmeticsProvider(pk));

    List<InlineSpan> typerSpans(String pk,
        {int? keep, List<PlaceholderDimensions>? dims}) {
      final split = splitNymSuffix(nymOf(pk));
      final base = keepNymBase(capNymBase(split.base), keep);
      final isVerified =
          controller.isVerifiedDeveloper(pk) || controller.isVerifiedBot(pk);
      if (dims != null) {
        final cosmetics = cosmeticsOf(pk);
        final flairs = cosmetics.flairIds.where((id) => id.isNotEmpty).length;
        dims.add(PlaceholderDimensions(
            size: Size(
                flairs *
                        (TypingIndicatorRow.flairSize +
                            TypingIndicatorRow._flairGap) +
                    (cosmetics.supporter ? 42 : 0),
                TypingIndicatorRow.avatarSize),
            alignment: PlaceholderAlignment.middle));
        if (isVerified) {
          dims.add(const PlaceholderDimensions(
              size: Size(18, 14), alignment: PlaceholderAlignment.middle));
        }
        return [
          TextSpan(text: isolateNym(base), style: lineStyle),
          if (split.suffix.isNotEmpty)
            TextSpan(
                text: split.suffix,
                style: nymSuffixStyleOf(context, lineStyle)),
          const WidgetSpan(
              alignment: PlaceholderAlignment.middle, child: SizedBox()),
          if (isVerified)
            const WidgetSpan(
                alignment: PlaceholderAlignment.middle, child: SizedBox()),
        ];
      }
      return [
        TextSpan(text: isolateNym(base), style: lineStyle),
        if (split.suffix.isNotEmpty)
          WidgetSpan(
            alignment: PlaceholderAlignment.baseline,
            baseline: TextBaseline.alphabetic,
            child: Text(split.suffix,
                style: nymSuffixStyleOf(context, lineStyle),
                maxLines: 1,
                softWrap: false,
                textDirection: TextDirection.ltr),
          ),
        WidgetSpan(
          alignment: PlaceholderAlignment.middle,
          child: CosmeticNymBadges(
            cosmetics: cosmeticsOf(pk),
            flairSize: TypingIndicatorRow.flairSize,
            supporterHeight: 14,
          ),
        ),
        if (isVerified)
          const WidgetSpan(
            alignment: PlaceholderAlignment.middle,
            child: Padding(
              padding: EdgeInsets.only(left: 4),
              child: VerifiedBadge(size: 14),
            ),
          ),
      ];
    }

    Widget content = const SizedBox.shrink();
    if (active) {
      final visible = pubkeys.take(3).toList();
      final prefix = '${widget.storageKey ?? app.view.storageKey}|';
      final tpl = UploadActivity.label([
        for (final pk in pubkeys)
          (
            activity: app.typingActivity['$prefix$pk'],
            bot: pubkeys.length == 1 && controller.isVerifiedBot(pk),
          ),
      ]);
      final parts = _splitTemplate(tr(tpl));
      List<InlineSpan> spansFor(int? keep,
              [List<PlaceholderDimensions>? dims]) =>
          <InlineSpan>[
            for (final part in parts)
              if (part == '{nym}')
                ...typerSpans(pubkeys[0], keep: keep, dims: dims)
              else if (part == '{other}')
                ...(pubkeys.length > 1
                    ? typerSpans(pubkeys[1], keep: keep, dims: dims)
                    : const <InlineSpan>[])
              else if (part == '{n}')
                TextSpan(text: '${pubkeys.length}')
              else if (part.isNotEmpty)
                TextSpan(text: part),
          ];
      final longest = [
        for (final part in parts)
          if (part == '{nym}')
            capNymBase(splitNymSuffix(nymOf(pubkeys[0])).base)
          else if (part == '{other}' && pubkeys.length > 1)
            capNymBase(splitNymSuffix(nymOf(pubkeys[1])).base),
      ].fold('', (a, b) => b.characters.length > a.characters.length ? b : a);
      content = Padding(
        padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 3),
        child: Row(
          children: [
            // Fixed-width Stack so overlapping avatars collapse like the CSS negative margin; a Row would reserve full widths.
            if (visible.isNotEmpty) ...[
              SizedBox(
                width: TypingIndicatorRow.avatarSize +
                    (visible.length - 1) * 12.0,
                height: TypingIndicatorRow.avatarSize,
                child: Stack(
                  children: [
                    for (var i = 0; i < visible.length; i++)
                      Positioned(
                        left: i * 12.0,
                        child: SizedBox(
                          width: TypingIndicatorRow.avatarSize,
                          height: TypingIndicatorRow.avatarSize,
                          child: NymAvatar(
                            seed: visible[i],
                            size: TypingIndicatorRow.avatarSize,
                            imageUrl: app.users[visible[i]]?.profile?.picture,
                            ring: c.avatarRing,
                            ringId: cosmeticsOf(visible[i]).ringId,
                          ),
                        ),
                      ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
            ],
            _TypingDots(color: c.textDim),
            const SizedBox(width: 8),
            Expanded(
              child: NymFitLine(
                base: longest,
                style: lineStyle,
                span: (keep) => TextSpan(children: spansFor(keep)),
                measure: (keep) {
                  final dims = <PlaceholderDimensions>[];
                  final span = TextSpan(children: spansFor(keep, dims));
                  return (span: span, placeholders: dims);
                },
              ),
            ),
          ],
        ),
      );
    }

    final bg = c.isLight
        ? const Color(0x0A000000)
        : const Color(0x26000000);
    return ClipRect(
      child: AnimatedContainer(
        duration: NymThemeSwap.motion(context, const Duration(milliseconds: 200)),
        curve: Curves.ease,
        height: active ? 24 : 0,
        width: double.infinity,
        color: bg,
        child: AnimatedOpacity(
          duration: const Duration(milliseconds: 200),
          opacity: active ? 1 : 0,
          child: content,
        ),
      ),
    );
  }
}

List<String> _splitTemplate(String tpl) {
  final out = <String>[];
  var last = 0;
  for (final m in RegExp(r'\{nym\}|\{other\}|\{n\}').allMatches(tpl)) {
    out.add(tpl.substring(last, m.start));
    out.add(m.group(0)!);
    last = m.end;
  }
  out.add(tpl.substring(last));
  return out;
}

class TypingDots extends StatelessWidget {
  const TypingDots({super.key, required this.color});
  final Color color;

  @override
  Widget build(BuildContext context) => _TypingDots(color: color);
}

class _TypingDots extends StatefulWidget {
  const _TypingDots({required this.color});
  final Color color;

  @override
  State<_TypingDots> createState() => _TypingDotsState();
}

class _TypingDotsState extends State<_TypingDots>
    with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1200),
  )..repeat();

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  /// Bounce factor per phase [t]: peak at 30%, rest from 60%, with ease-in-out inside each keyframe segment.
  double _bounce(double t) {
    if (t < 0.3) return Curves.easeInOut.transform(t / 0.3);
    if (t < 0.6) return 1 - Curves.easeInOut.transform((t - 0.3) / 0.3);
    return 0;
  }

  @override
  Widget build(BuildContext context) {
    final still = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    if (still) {
      if (_ctrl.isAnimating) _ctrl.stop();
      return Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          for (var i = 0; i < 3; i++) ...[
            if (i > 0) const SizedBox(width: 3),
            Opacity(
              opacity: 0.6,
              child: Container(
                width: 5,
                height: 5,
                decoration: BoxDecoration(
                  color: widget.color,
                  shape: BoxShape.circle,
                ),
              ),
            ),
          ],
        ],
      );
    }
    if (!_ctrl.isAnimating) _ctrl.repeat();
    return RepaintBoundary(
      child: CustomPaint(
        size: const Size(21, 5),
        painter: _TypingDotsPainter(_ctrl, widget.color, _bounce),
      ),
    );
  }
}

class _TypingDotsPainter extends CustomPainter {
  _TypingDotsPainter(this.clock, this.color, this.bounce)
      : super(repaint: clock);

  final Animation<double> clock;
  final Color color;
  final double Function(double t) bounce;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint();
    for (var i = 0; i < 3; i++) {
      final phase = (clock.value - i * 0.125) % 1.0;
      final b = bounce(phase < 0 ? phase + 1 : phase);
      final alpha = Color.getAlphaFromOpacity(0.3 + 0.7 * b);
      paint.color = color.withValues(alpha: color.a * alpha / 255);
      canvas.drawCircle(Offset(i * 8 + 2.5, 2.5 - 3 * b), 2.5, paint);
    }
  }

  @override
  bool shouldRepaint(_TypingDotsPainter old) =>
      old.clock != clock || old.color != color;
}
