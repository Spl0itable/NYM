import 'package:flutter/widgets.dart';

import '../../widgets/nym_icons.dart';
import 'scruple_token.dart';

class ScrupleIcon extends StatelessWidget {
  const ScrupleIcon({super.key, required this.size, required this.color});

  final double size;
  final Color color;

  @override
  Widget build(BuildContext context) =>
      NymSvgIcon(kScrupleSvg, size: size, color: color);
}
