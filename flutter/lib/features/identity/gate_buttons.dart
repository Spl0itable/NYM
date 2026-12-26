import 'package:flutter/material.dart';

import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';

enum GateButtonKind { primary, secondary, ghost }

class GateButton extends StatelessWidget {
  const GateButton({
    super.key,
    required this.label,
    required this.onTap,
    this.kind = GateButtonKind.secondary,
    this.icon,
    this.busy = false,
    this.labelOpacity = 1,
  });

  const GateButton.primary({
    super.key,
    required this.label,
    required this.onTap,
    this.icon,
    this.busy = false,
    this.labelOpacity = 1,
  }) : kind = GateButtonKind.primary;

  const GateButton.ghost({
    super.key,
    required this.label,
    required this.onTap,
  })  : kind = GateButtonKind.ghost,
        icon = null,
        busy = false,
        labelOpacity = 1;

  final String label;
  final VoidCallback? onTap;
  final GateButtonKind kind;
  final IconData? icon;
  final bool busy;
  final double labelOpacity;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final enabled = onTap != null;
    final primary = kind == GateButtonKind.primary;
    final ink = primary
        ? (c.isLight ? Colors.white : const Color(0xFF021A0E))
        : c.text;
    final body = InkWell(
      onTap: onTap,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 48),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
          child: Center(
            widthFactor: 1,
            heightFactor: 1,
            child: busy
                ? SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2, color: ink),
                  )
                : Opacity(opacity: labelOpacity, child: _label(ink)),
          ),
        ),
      ),
    );
    return Semantics(
      button: true,
      enabled: enabled,
      child: Opacity(
        opacity: enabled || busy ? 1 : 0.6,
        child: primary ? _primary(c, body, enabled) : _plain(c, body),
      ),
    );
  }

  Widget _label(Color ink) {
    final text = Text(
      label,
      textAlign: TextAlign.center,
      style: TextStyle(
        color: ink,
        fontSize: NymType.lg,
        fontWeight: FontWeight.w600,
        height: 1.2,
      ),
    );
    if (icon == null) return text;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(icon, size: 18, color: ink),
        const SizedBox(width: 8),
        Flexible(child: text),
      ],
    );
  }

  Widget _primary(NymColors c, Widget body, bool enabled) => DecoratedBox(
        decoration: BoxDecoration(
          borderRadius: NymRadius.rsm,
          boxShadow: enabled
              ? [
                  BoxShadow(
                    color: c.primary,
                    blurRadius: 32,
                    spreadRadius: -14,
                    offset: const Offset(0, 12),
                  ),
                ]
              : null,
        ),
        child: Material(
          type: MaterialType.transparency,
          borderRadius: NymRadius.rsm,
          clipBehavior: Clip.antiAlias,
          child: Ink(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: const Alignment(-1, -0.6),
                end: const Alignment(1, 0.6),
                colors: [c.primary, c.secondary],
              ),
            ),
            child: body,
          ),
        ),
      );

  Widget _plain(NymColors c, Widget body) {
    final ghost = kind == GateButtonKind.ghost;
    return Material(
      color: ghost
          ? Colors.transparent
          : Colors.white.withValues(alpha: c.isLight ? 0.7 : 0.04),
      shape: RoundedRectangleBorder(
        borderRadius: NymRadius.rsm,
        side: ghost
            ? BorderSide.none
            : BorderSide(
                color:
                    c.isLight ? const Color(0x290F172A) : const Color(0x24FFFFFF),
              ),
      ),
      clipBehavior: Clip.antiAlias,
      child: body,
    );
  }
}

class GateButtonPair extends StatelessWidget {
  const GateButtonPair({
    super.key,
    required this.first,
    required this.second,
    this.minWidth = 280,
  });

  final Widget first;
  final Widget second;
  final double minWidth;

  @override
  Widget build(BuildContext context) {
    final scale = MediaQuery.textScalerOf(context).scale(NymType.lg) / NymType.lg;
    return LayoutBuilder(
      builder: (context, box) {
        if (box.maxWidth < minWidth * scale) {
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            mainAxisSize: MainAxisSize.min,
            children: [first, const SizedBox(height: 8), second],
          );
        }
        return IntrinsicHeight(
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Expanded(flex: 4, child: first),
              const SizedBox(width: 8),
              Expanded(flex: 6, child: second),
            ],
          ),
        );
      },
    );
  }
}

class GateFold extends StatefulWidget {
  const GateFold({super.key, required this.label, required this.children});

  final String label;
  final List<Widget> children;

  @override
  State<GateFold> createState() => _GateFoldState();
}

class _GateFoldState extends State<GateFold> {
  bool _open = false;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: [
        Align(
          alignment: AlignmentDirectional.centerStart,
          child: Semantics(
            button: true,
            expanded: _open,
            child: InkWell(
              borderRadius: NymRadius.rxs,
              onTap: () => setState(() => _open = !_open),
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: 44),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Transform.translate(
                      offset: const Offset(-6, 0),
                      child: Icon(
                        _open ? Icons.arrow_drop_down : Icons.arrow_right,
                        size: 22,
                        color: c.secondary,
                      ),
                    ),
                    Flexible(
                      child: Text(
                        widget.label,
                        style:
                            TextStyle(color: c.secondary, fontSize: NymType.md),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
        if (_open) ...widget.children,
      ],
    );
  }
}

class GateTheme extends StatelessWidget {
  const GateTheme({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Theme(
      data: theme.copyWith(extensions: [
        ...theme.extensions.values.where((e) => e is! NymColors),
        context.nym.gate,
      ]),
      child: child,
    );
  }
}
