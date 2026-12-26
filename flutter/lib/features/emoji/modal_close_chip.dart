import 'package:flutter/material.dart';

import 'picker_sheet.dart';
import '../../core/theme/nym_colors.dart';
import '../../widgets/common/hit_slop.dart';
import '../../widgets/common/nym_sheet.dart';
import '../../widgets/common/nym_focusable.dart';
import '../duo/duo_rail.dart';
import '../i18n/i18n.dart';

/// Header close chip shared by the emoji and GIF pickers: 28x28 circle that turns danger-red on hover.
class ModalCloseChip extends StatefulWidget {
  const ModalCloseChip({super.key, required this.onTap});
  final VoidCallback onTap;

  @override
  State<ModalCloseChip> createState() => _ModalCloseChipState();
}

class _ModalCloseChipState extends State<ModalCloseChip> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    if (!NymSheetScope.of(context)) return _chip(context);
    return DuoRailSwap.close(onTap: widget.onTap, child: _chip(context));
  }

  Widget _chip(BuildContext context) {
    final c = context.nym;
    return HitSlop(
      child: NymFocusable(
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
              width: PickerSheetScope.of(context) ? 40 : 28,
              height: PickerSheetScope.of(context) ? 40 : 28,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: _hover
                    ? const Color(0x1FFF4444)
                    : Colors.white.withValues(alpha: 0.05),
                border: Border.all(
                  color: _hover
                      ? const Color(0x4DFF4444)
                      : c.glassBorder,
                ),
              ),
              child: Icon(
                Icons.close,
                size: PickerSheetScope.of(context) ? 18 : 14,
                color: _hover ? c.danger : c.textDim,
              ),
            ),
          ),
        ),
      ),
    );
  }
}
