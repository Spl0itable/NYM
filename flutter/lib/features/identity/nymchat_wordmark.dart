import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/material.dart';

import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_theme.dart' show kMonoFont;

const String nymchatWordmark = r'''                                            ##\                  ##\
                                            ## |                 ## |
#######\  ##\   ##\ ######\####\   #######\ #######\   ######\ ######\
##  __##\ ## |  ## |##  _##  _##\ ##  _____|##  __##\  \____##\\_##  _|
## |  ## |## |  ## |## / ## / ## |## /      ## |  ## | ####### | ## |
## |  ## |## |  ## |## | ## | ## |## |      ## |  ## |##  __## | ## |##\
## |  ## |\####### |## | ## | ## |\#######\ ## |  ## |\####### | \####  |
\__|  \__| \____## |\__| \__| \__| \_______|\__|  \__| \_______|  \____/
          ##\   ## |
          \######  |
           \______/''';

class NymchatWordmark extends StatelessWidget {
  const NymchatWordmark({super.key});

  @override
  Widget build(BuildContext context) {
    final c = context.nym.gate;
    return Center(
      child: Semantics(
        label: 'Nymchat',
        excludeSemantics: true,
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxWidth: math.min(352, MediaQuery.sizeOf(context).width * 0.76),
          ),
          child: FittedBox(
            fit: BoxFit.scaleDown,
            child: ShaderMask(
              blendMode: BlendMode.srcIn,
              shaderCallback: (rect) {
                final reach = (rect.width + rect.height) / 4;
                return ui.Gradient.linear(
                  rect.center.translate(-reach, -reach),
                  rect.center.translate(reach, reach),
                  [c.primary, c.secondary],
                );
              },
              child: Text(
                nymchatWordmark,
                textDirection: TextDirection.ltr,
                textAlign: TextAlign.left,
                textScaler: TextScaler.noScaling,
                style: TextStyle(
                  fontFamily: kMonoFont,
                  fontFamilyFallback: const [
                    'Menlo',
                    'SF Mono',
                    'Roboto Mono',
                    'Droid Sans Mono',
                    'DejaVu Sans Mono',
                    'Liberation Mono',
                    'Courier New',
                  ],
                  fontSize: 10,
                  fontWeight: FontWeight.w700,
                  height: 1.08,
                  letterSpacing: 0,
                  color: c.primary,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
