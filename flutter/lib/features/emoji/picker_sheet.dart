import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../widgets/common/nym_sheet.dart';

const double kPickerSheetCell = 50;

class PickerSheetScope extends InheritedWidget {
  const PickerSheetScope({super.key, required super.child});

  static bool of(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<PickerSheetScope>() != null;

  @override
  bool updateShouldNotify(PickerSheetScope oldWidget) => false;
}

double pickerSheetHeight(double screenHeight) =>
    math.max(screenHeight * 0.7, 440);

Future<void> showPickerSheet(
  BuildContext context,
  WidgetBuilder builder, {
  bool useRootNavigator = false,
}) =>
    showNymBottomSheet<void>(
      context,
      (ctx) => PickerSheetScope(
        child: SizedBox(
          key: const ValueKey('pickerSheet'),
          height: pickerSheetHeight(MediaQuery.sizeOf(ctx).height),
          child: Center(
            heightFactor: 1,
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 640),
              child: Builder(builder: builder),
            ),
          ),
        ),
      ),
      useRootNavigator: useRootNavigator,
      dragAnywhere: false,
    );

Future<void> showPickerSheetOrCard(BuildContext context, WidgetBuilder builder) {
  if (useNymSheet(context)) return showPickerSheet(context, builder);
  final c = context.nym;
  return showDialog<void>(
    context: context,
    barrierColor: const Color(0x66000000),
    builder: (_) => Center(
      child: Container(
        constraints: const BoxConstraints(maxWidth: 360, maxHeight: 420),
        width: 360,
        margin: const EdgeInsets.all(16),
        decoration: BoxDecoration(
          color: c.bgSecondary,
          border: Border.all(color: c.glassBorder),
          borderRadius: NymRadius.rmd,
        ),
        clipBehavior: Clip.antiAlias,
        child: Builder(builder: builder),
      ),
    ),
  );
}
