import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../core/theme/nym_theme_swap.dart';
import '../../widgets/common/dialog_button.dart';
import '../../widgets/common/hit_slop.dart';
import '../../widgets/common/keyboard_inset_dialog.dart';
import '../../widgets/common/nym_sheet.dart';
import '../duo/duo_rail.dart';
import '../i18n/i18n.dart';
import '../../widgets/common/nym_focusable.dart';
import '../../widgets/common/nym_field.dart';

/// Shared modal chrome primitives matching the PWA's `.modal` CSS.
class ModalChrome {
  ModalChrome._();

  static const EdgeInsets sheetPadding = EdgeInsets.fromLTRB(24, 6, 24, 24);

  static Widget shell(
    BuildContext context, {
    required double maxWidth,
    double margin = 20,
    bool scroll = false,
    required Widget child,
  }) {
    if (NymSheetScope.of(context)) {
      return scroll ? SingleChildScrollView(child: child) : child;
    }
    return KeyboardInsetDialog(
      child: Padding(
        padding: EdgeInsets.all(margin),
        child: ConstrainedBox(
          constraints: BoxConstraints(maxWidth: maxWidth),
          child: Material(color: Colors.transparent, child: child),
        ),
      ),
    );
  }

  /// Outer modal card with no inner padding; [maxWidth] defaults to 500.
  static Widget box(NymColors c, {required Widget child}) {
    return Builder(
      builder: (context) =>
          NymSheetScope.of(context) ? child : _box(c, child),
    );
  }

  static Widget _box(NymColors c, Widget child) {
    return Container(
      decoration: BoxDecoration(
        color: c.bgSecondary,
        borderRadius: NymRadius.rxl,
        border: Border.all(color: c.glassBorder),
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
                BoxShadow(
                  color: c.primary.withValues(alpha: 0.1),
                  blurRadius: 20,
                ),
                BoxShadow(
                  color: Colors.white.withValues(alpha: 0.05),
                  spreadRadius: 1,
                ),
              ],
      ),
      clipBehavior: Clip.antiAlias,
      child: child,
    );
  }

  /// Modal header: 22px primary uppercase with a 1px glass bottom rule.
  static Widget header(NymColors c, String title) {
    return Builder(builder: (context) => _header(c, title, NymSheetScope.of(context)));
  }

  static Widget _header(NymColors c, String title, bool sheet) {
    return Container(
      // Full width and left-aligned, even inside a centering Column.
      width: double.infinity,
      padding: sheet
          ? const EdgeInsets.fromLTRB(32, 12, 56, 14)
          : const EdgeInsets.fromLTRB(32, 32, 32, 14),
      margin: EdgeInsets.only(bottom: sheet ? 20 : 24),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: c.glassBorder)),
      ),
      child: FitWordsText(
        title.toUpperCase(),
        style: TextStyle(
          color: c.primary,
          fontSize: 22,
          fontWeight: FontWeight.w700,
          letterSpacing: 1.5,
        ),
      ),
    );
  }

  /// 32x32 circular close chip at top-right with a danger hover.
  static Widget closeChip(NymColors c, VoidCallback onTap) {
    return Positioned(
      top: 14,
      right: 14,
      child: DuoRailSwap.close(
        onTap: onTap,
        child: HitSlop(child: _CloseChip(c: c, onTap: onTap)),
      ),
    );
  }

  /// Translucent primary pill; [danger] swaps palettes, disabled drops to 0.35 opacity.
  static Widget sendButton(
    NymColors c,
    String label,
    VoidCallback? onTap, {
    bool danger = false,
    bool fullWidth = false,
    Widget? child,
  }) {
    return DialogButton(
      label: label,
      onTap: onTap,
      role: danger ? DialogButtonRole.danger : DialogButtonRole.primary,
      fullWidth: fullWidth,
      child: child,
    );
  }

  /// The homepage's green-to-cyan launch pill, full width.
  static Widget launchButton(
    NymColors c,
    String label,
    VoidCallback? onTap, {
    bool busy = false,
  }) {
    return SizedBox(
      width: double.infinity,
      child: _LaunchButton(
          light: c.isLight, label: label, onTap: onTap, busy: busy),
    );
  }

  static Widget iconButton(NymColors c, String label, VoidCallback? onTap) {
    return DialogButton.secondary(label: label, onTap: onTap);
  }

  static Widget formLabel(NymColors c, String text) {
    return Text(
      text.toUpperCase(),
      style: TextStyle(
        color: c.textDim,
        fontSize: 11,
        fontWeight: FontWeight.w600,
        letterSpacing: 1.2,
      ),
    );
  }

  static InputDecoration inputDecoration(NymColors c, String hint) =>
      NymField.decoration(c, hint: hint);

  /// Hard-edged 3px focus glow ring toggled by descendant focus.
  static Widget focusRing(NymColors c, {required Widget child}) {
    return _FocusRing(c: c, child: child);
  }

  /// Centered "or" divider with no flanking rules.
  static Widget orDivider(NymColors c) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 16),
      child: Center(
        child: Text(tr('or'), style: TextStyle(color: c.textDim, fontSize: 12)),
      ),
    );
  }

  /// Opens [path], resolved against the live host, in the external browser.
  static TapGestureRecognizer linkTap(String path) {
    return TapGestureRecognizer()
      ..onTap = () {
        final uri = Uri.parse('https://web.nymchat.app/$path');
        launchUrl(uri, mode: LaunchMode.externalApplication);
      };
  }
}

/// Watches descendant focus and paints the 3px glow while focused.
class _FocusRing extends StatefulWidget {
  const _FocusRing({required this.c, required this.child});
  final NymColors c;
  final Widget child;

  @override
  State<_FocusRing> createState() => _FocusRingState();
}

class _FocusRingState extends State<_FocusRing> {
  bool _focused = false;

  @override
  Widget build(BuildContext context) {
    final c = widget.c;
    return Focus(
      skipTraversal: true,
      includeSemantics: false,
      onFocusChange: (f) => setState(() => _focused = f),
      child: DecoratedBox(
        decoration: BoxDecoration(
          borderRadius: NymRadius.rsm,
          boxShadow: _focused
              ? [
                  BoxShadow(
                    color: c.primaryA(c.isLight ? 0.1 : 0.06),
                    spreadRadius: 3,
                  ),
                ]
              : null,
        ),
        child: widget.child,
      ),
    );
  }
}

class _LaunchButton extends StatefulWidget {
  const _LaunchButton({
    required this.light,
    required this.label,
    required this.onTap,
    required this.busy,
  });

  final bool light;
  final String label;
  final VoidCallback? onTap;
  final bool busy;

  @override
  State<_LaunchButton> createState() => _LaunchButtonState();
}

class _LaunchButtonState extends State<_LaunchButton> {
  bool _hover = false;
  bool _pressed = false;

  @override
  Widget build(BuildContext context) {
    final light = widget.light;
    final enabled = widget.onTap != null;
    final hovered = _hover && enabled;
    final still = MediaQuery.of(context).disableAnimations;
    final lifted = hovered && !_pressed && !still;
    final duration = still ? Duration.zero : NymMotion.transition;
    final fg = light ? Colors.white : const Color(0xFF021A0E);
    final glow = light ? const Color(0x47008C46) : const Color(0x5900FF88);
    return Semantics(
      button: true,
      enabled: enabled,
      child: MouseRegion(
        cursor:
            enabled ? SystemMouseCursors.click : SystemMouseCursors.forbidden,
        onEnter: (_) => setState(() => _hover = true),
        onExit: (_) => setState(() => _hover = false),
        child: GestureDetector(
          onTap: widget.onTap,
          onTapDown: enabled ? (_) => setState(() => _pressed = true) : null,
          onTapUp: (_) => setState(() => _pressed = false),
          onTapCancel: () => setState(() => _pressed = false),
          child: Opacity(
            opacity: enabled ? 1 : 0.7,
            child: AnimatedContainer(
              duration: NymThemeSwap.motion(
                  context, still ? Duration.zero : NymMotion.transition),
              curve: NymMotion.curve,
              constraints: const BoxConstraints(minHeight: 52),
              padding: const EdgeInsets.symmetric(horizontal: 22, vertical: 8),
              transform: Matrix4.translationValues(0, lifted ? -2 : 0, 0),
              decoration: BoxDecoration(
                borderRadius: const BorderRadius.all(Radius.circular(999)),
                gradient: LinearGradient(
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                  stops: const [0, 0.55, 1],
                  colors: light
                      ? const [
                          Color(0xFF00A347),
                          Color(0xFF00916F),
                          Color(0xFF0077A8),
                        ]
                      : const [
                          Color(0xFF2BFF88),
                          Color(0xFF00F0B0),
                          Color(0xFF00D4FF),
                        ],
                ),
                boxShadow: [
                  BoxShadow(
                    color: glow,
                    blurRadius: hovered ? 40 : 30,
                    spreadRadius: -10,
                    offset: Offset(0, hovered ? 16 : 10),
                  ),
                  BoxShadow(
                    color: Color(hovered ? 0x6600FF8C : 0x4000FF8C),
                    spreadRadius: 1,
                  ),
                ],
              ),
              child: Center(
                widthFactor: 1,
                heightFactor: 1,
                child: widget.busy
                    ? SizedBox(
                        width: 18,
                        height: 18,
                        child:
                            CircularProgressIndicator(strokeWidth: 2, color: fg),
                      )
                    : Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Flexible(
                            child: Text(
                              widget.label,
                              textAlign: TextAlign.center,
                              style: TextStyle(
                                color: fg,
                                fontSize: 19,
                                fontWeight: FontWeight.w700,
                                height: 1.2,
                              ),
                            ),
                          ),
                          const SizedBox(width: 10),
                          AnimatedSlide(
                            duration: duration,
                            curve: NymMotion.curve,
                            offset: Offset(
                                lifted
                                    ? (Directionality.of(context) ==
                                            TextDirection.rtl
                                        ? -0.15
                                        : 0.15)
                                    : 0,
                                0),
                            child: Icon(Icons.arrow_forward_rounded,
                                size: 20, color: fg),
                          ),
                        ],
                      ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _CloseChip extends StatefulWidget {
  const _CloseChip({required this.c, required this.onTap});
  final NymColors c;
  final VoidCallback onTap;

  @override
  State<_CloseChip> createState() => _CloseChipState();
}

class _CloseChipState extends State<_CloseChip> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final c = widget.c;
    return NymFocusable(
      onActivate: widget.onTap,
      tooltip: tr('Close'),
      excludeChildSemantics: true,
      radius: const BorderRadius.all(Radius.circular(16)),
      child: MouseRegion(
        cursor: SystemMouseCursors.click,
        onEnter: (_) => setState(() => _hover = true),
        onExit: (_) => setState(() => _hover = false),
        child: GestureDetector(
          onTap: widget.onTap,
          child: Container(
            width: 32,
            height: 32,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: _hover
                  ? c.danger.withValues(alpha: 0.12)
                  : Colors.white.withValues(alpha: 0.05),
              border: Border.all(
                color: _hover ? c.danger.withValues(alpha: 0.3) : c.glassBorder,
              ),
            ),
            child: Icon(
              Icons.close,
              size: 16,
              color: _hover ? c.danger : c.textDim,
            ),
          ),
        ),
      ),
    );
  }
}

class FitWordsText extends StatelessWidget {
  const FitWordsText(this.text,
      {super.key, this.textKey, required this.style, this.textAlign});

  final String text;
  final Key? textKey;
  final TextAlign? textAlign;
  final TextStyle style;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(builder: (context, box) {
      final merged = DefaultTextStyle.of(context).style.merge(style);
      final dir = Directionality.of(context);
      final words = text.split(RegExp(r'\s+')).where((w) => w.isNotEmpty);
      double widest(TextScaler scaler) {
        var most = 0.0;
        for (final w in words) {
          final tp = TextPainter(
            text: TextSpan(text: w, style: merged),
            textDirection: dir,
            textScaler: scaler,
            maxLines: 1,
          )..layout();
          if (tp.width > most) most = tp.width;
          tp.dispose();
        }
        return most;
      }

      var fitted = MediaQuery.textScalerOf(context);
      if (box.maxWidth.isFinite) {
        final size = merged.fontSize ?? 14;
        for (var i = 0; i < 4; i++) {
          final w = widest(fitted);
          if (w <= box.maxWidth) break;
          fitted = TextScaler.linear(
              fitted.scale(size) / size * box.maxWidth / w * 0.98);
        }
      }
      return Text(text,
          key: textKey, style: style, textAlign: textAlign, textScaler: fitted);
    });
  }
}
