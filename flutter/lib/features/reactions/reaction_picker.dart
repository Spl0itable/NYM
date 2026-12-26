import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/utils/haptics.dart';
import '../../models/message.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../../widgets/chat/list_anchor.dart';
import '../../widgets/context_menu/interaction_hooks.dart';
import '../emoji/emoji_block.dart';
import '../emoji/emoji_picker.dart';
import '../emoji/picker_sheet.dart';
import '../../widgets/common/nym_sheet.dart';
import 'enhanced_emoji_modal.dart';
import 'reaction_burst.dart';

/// Opens the emoji picker as a reaction picker, anchored to [anchorRect] on wide windows and in a bottom sheet otherwise.
void showReactionPicker(
  BuildContext context,
  WidgetRef ref,
  Message message, {
  Rect? anchorRect,
}) {
  final recents = ref.read(visibleRecentEmojisProvider);
  final screen = MediaQuery.of(context).size;

  Future<void> react(String emoji) async {
    final controller = ref.read(nostrControllerProvider);
    if (!controller.anonLaneRecentsQuiet(messageId: message.id)) {
      ref.read(recentEmojisProvider.notifier).record(emoji);
    }
    final view = ref.read(currentViewProvider);
    final already = (ref.read(reactionsProvider)[message.id] ??
            const <MessageReaction>[])
        .any((r) => r.emoji == emoji && r.userReacted);
    final ok = await controller.toggleReaction(
      message.id,
      emoji,
      target: reactionTargetFor(message),
      kind: inferOriginalKind(message, view: view),
    );
    if (ok && !already) {
      Haptics.light();
      if (context.mounted) {
        // Anchor at the message's reaction badge, which mounts this frame from the optimistic add.
        ReactionBurst.playAtBadge(context, message.id, emoji);
      }
    }
  }

  if (useNymSheet(context)) {
    unawaited(ListHold.instance.during(showPickerSheet(
      context,
      (sheetCtx) => EmojiPicker(
        recents: recents,
        onClose: () => Navigator.of(sheetCtx).maybePop(),
        onSelect: (emoji) {
          Navigator.of(sheetCtx).maybePop();
          unawaited(react(emoji));
        },
      ),
    )));
    return;
  }

  unawaited(ListHold.instance.during(showDialog<void>(
    context: context,
    // No backdrop; an outside tap closes it.
    barrierColor: Colors.transparent,
    builder: (dialogCtx) {
      final card = EnhancedEmojiModal(
        width: 350,
        height: anchorRect != null ? 400 : math.min(560, screen.height * 0.8),
        recents: recents,
        onClose: () => Navigator.of(dialogCtx).maybePop(),
        onSelect: (emoji) {
          Navigator.of(dialogCtx).maybePop();
          unawaited(react(emoji));
        },
      );

      if (anchorRect == null) {
        return Center(child: card);
      }
      return _AnchoredPicker(
          anchorRect: anchorRect, screen: screen, child: card);
    },
  )));
}

/// Below the trigger when there is room, else above; right-aligned past mid-screen.
class _AnchoredPicker extends StatelessWidget {
  const _AnchoredPicker({
    required this.anchorRect,
    required this.screen,
    required this.child,
  });

  final Rect anchorRect;
  final Size screen;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final spaceBelow = screen.height - anchorRect.bottom;
    final spaceAbove = anchorRect.top;
    final openBelow = spaceBelow > 450 || spaceBelow > spaceAbove;
    final rightAlign = anchorRect.left > screen.width * 0.5;

    final double? top = openBelow ? anchorRect.bottom + 10 : null;
    final double? bottom =
        openBelow ? null : (screen.height - anchorRect.top + 10);
    final double? left = rightAlign ? null : math.max(anchorRect.left, 10.0);
    final double? right =
        rightAlign ? math.min(screen.width - anchorRect.right, 10.0) : null;

    return Stack(
      children: [
        Positioned(
            top: top, bottom: bottom, left: left, right: right, child: child),
      ],
    );
  }
}
