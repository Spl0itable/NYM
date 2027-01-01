import 'dart:math' as math;

import 'package:flutter/widgets.dart';

const double kLeftEdgeSwipeZone = 50;
const double kRightEdgeSwipeZone = 20;

double rightEdgeSwipeZone(BuildContext context) {
  final system = MediaQuery.maybeSystemGestureInsetsOf(context)?.right ?? 0;
  if (system <= 0) return kRightEdgeSwipeZone;
  return math.min(kLeftEdgeSwipeZone, system + 16);
}
