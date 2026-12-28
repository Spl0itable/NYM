import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/nym_a11y.dart';
import '../../core/theme/nym_colors.dart';
import '../../state/app_state.dart';
import '../../state/settings_provider.dart';
import 'bitchat_user_color.dart';

Color? nickTint(BuildContext context, WidgetRef ref, String pubkey) {
  final own = ref.watch(settingsProvider.select((s) => s.theme)) ==
      NymThemeKey.bitchat;
  final (self, masked) = ref.watch(appStateProvider.select((s) => (
        pubkey == s.selfPubkey,
        s.personMaskLabel(pubkey).isNotEmpty,
      )));
  if (!own || pubkey.isEmpty) return null;
  if (self) return context.nym.secondary;
  if (masked) return null;
  return bitchatUserColor(pubkey,
      isLight: context.nym.isLight, contrast: context.highContrast);
}
