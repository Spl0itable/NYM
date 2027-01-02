import 'dart:async';
import '../../features/ecash/ecash_sheet.dart';
import '../../services/mesh/mesh_avatar_registry.dart';
import '../../features/layout/info_dock.dart';
import '../../features/layout/layout_model.dart';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../state/settings_provider.dart';

import '../../core/crypto/key_format.dart';
import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../core/utils/nick_parse.dart' show nickMentionText;
import '../../core/utils/nym_utils.dart';
import '../../features/autocomplete/pending_edit.dart';
import '../../features/chat_tools/chat_tools_providers.dart';
import '../../features/chat_tools/chat_tools_ui.dart';
import '../../features/duo/duo_rail.dart';
import '../../features/i18n/i18n.dart';
import '../../features/reports/report_record.dart';
import '../../features/mesh/mesh_controller.dart';
import '../../features/messages/inline_network_image.dart';
import '../../features/identity/nick_edit_modal.dart';
import '../../features/shop/cosmetics.dart';
import '../../features/shop/ring_ticker_gate.dart';
import '../../features/toasts/toast_center.dart';
import '../../features/zaps/zap_modal.dart';
import '../../models/group.dart';
import '../../models/message.dart';
import '../../models/user.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../common/app_dialog.dart';
import '../common/nym_label.dart';
import '../common/nym_sheet.dart';
import '../common/nym_avatar.dart';
import '../nym_icons.dart';
import 'context_menu_actions.dart';
import 'channel_people_panel.dart';
import 'group_context_menu_panel.dart';
import 'interaction_hooks.dart';
import 'menu_layer.dart';
import 'profile_badges.dart';
import 'report_modal.dart';
import '../common/hit_slop.dart';
import '../../core/theme/nym_a11y.dart';
import '../../features/share/share_sheet.dart';
import '../../features/shortcuts/escape_layers.dart';

CtxTarget enrichCtxTarget(AppState s, CtxTarget target, {bool? reportable}) {
  final self = s.selfPubkey;
  final inGroup = s.view.kind == ViewKind.group;
  Group? group;
  if (inGroup) {
    for (final g in s.groups) {
      if (g.id == s.view.id) group = g;
    }
  }
  final mask = target.isSelf ? '' : s.personMaskLabel(target.pubkey);
  return CtxTarget(
    pubkey: target.pubkey,
    nym: mask.isNotEmpty
        ? mask
        : pickDisplayNym(s.users[target.pubkey]?.nym, target.nym),
    isSelf: target.isSelf,
    content: target.content,
    messageId: target.messageId,
    profileOnly: target.profileOnly,
    isFriend: s.isFriend(target.pubkey),
    isBlocked: s.isUserBlocked(target.pubkey),
    isBot: target.isBot,
    inGroup: inGroup,
    iAmOwner: group != null && group.createdBy == self,
    iAmAdmin: group != null && group.admins.contains(self),
    iAmMod: group != null && group.mods.contains(self),
    targetIsMember: group != null && group.members.contains(target.pubkey),
    targetIsOwner: group != null && group.createdBy == target.pubkey,
    targetIsAdmin: group != null && group.admins.contains(target.pubkey),
    targetIsMod: group != null && group.mods.contains(target.pubkey),
    backToGroupId: target.backToGroupId,
    translatable: target.translatable,
    anonLane: target.anonLane,
    reportable: reportable ?? target.reportable,
    bluetooth: target.bluetooth,
    poll: target.poll,
  );
}

/// Right-side profile context-menu panel: avatar header then the actions from [buildContextMenuActions].
class ContextMenuPanel extends ConsumerWidget {
  const ContextMenuPanel({
    super.key,
    required this.target,
    required this.animation,
    required this.onClose,
    this.message,
    this.onReact,
    this.onTranslateInline,
    this.backToGroupId,
    this.onDismiss,
    this.docked = false,
    this.sheet = false,
  });

  final bool sheet;

  final CtxTarget target;
  final Animation<double> animation;
  final VoidCallback onClose;
  final VoidCallback? onDismiss;
  final bool docked;

  /// When set (or on [target]), a back chevron returns to that group's context menu.
  final String? backToGroupId;

  /// Used to infer the kind for reactions and zaps.
  final Message? message;

  final VoidCallback? onReact;

  /// Receives the chosen target language code, or null for the default.
  final ValueChanged<String?>? onTranslateInline;

  static Future<void> show(
    BuildContext context, {
    required CtxTarget target,
    Message? message,
    VoidCallback? onReact,
    ValueChanged<String?>? onTranslateInline,
    String? backToGroupId,
  }) {
    final backGroup = backToGroupId ?? target.backToGroupId;
    if (InfoDock.tryDock(
        context,
        DockedInfo.user(target,
            message: message,
            backToGroupId: backGroup,
            onReact: onReact,
            onTranslateInline: onTranslateInline))) {
      return Future<void>.value();
    }
    if (useNymSheet(context)) {
      return showNymBottomSheet<void>(
        context,
        expandable: true,
        (ctx) => ContextMenuPanel(
          target: target,
          message: message,
          animation: kAlwaysCompleteAnimation,
          onReact: onReact,
          onTranslateInline: onTranslateInline,
          backToGroupId: backGroup,
          sheet: true,
          onClose: () => closeMenuRoute(ctx),
        ),
      );
    }
    return showGeneralDialog<void>(
      context: context,
      barrierDismissible: true,
      barrierLabel: tr('context menu'),
      barrierColor: const Color(0x99000000),
      transitionDuration: const Duration(milliseconds: 150),
      pageBuilder: (ctx, anim, _) => const SizedBox.shrink(),
      transitionBuilder: (ctx, anim, _, _) {
        return Consumer(
          builder: (ctx, ref, _) => Align(
            alignment: Alignment.centerRight,
            child: ContextMenuPanel(
              target: target,
              message: message,
              animation: anim,
              onReact: onReact,
              onTranslateInline: onTranslateInline,
              backToGroupId: backGroup,
              onClose: () => closeMenuRoute(ctx),
            ),
          ),
        );
      },
    );
  }

  CtxTarget _enrichTarget(WidgetRef ref) => enrichCtxTarget(
      ref.read(appStateProvider), target,
      reportable: ref
          .read(nostrControllerProvider)
          .reportTargetAllowed(target.pubkey, message: message));

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = context.nym;
    final controller = ref.read(nostrControllerProvider);
    final target = _enrichTarget(ref);
    final actions = sheet
        ? buildUserSheetActions(target)
        : buildContextMenuActions(target);
    final allTools = _chatTools(ref, target);
    final tools = sheet
        ? (
            actions: [
              for (final a in allTools.actions)
                if (a == ChatToolAction.media || a == ChatToolAction.export) a,
            ],
            msg: allTools.msg,
            key: allTools.key,
          )
        : allTools;
    var toolsAt = actions.length;
    for (var i = 0; i < actions.length; i++) {
      if (actions[i].index > CtxAction.copyMessage.index) {
        toolsAt = i;
        break;
      }
    }
    final fullNym = '${target.nym}#${getPubkeySuffix(target.pubkey)}';
    final masked = !target.isSelf &&
        ref.watch(appStateProvider).personMaskLabel(target.pubkey).isNotEmpty;
    final cosmetics = masked
        ? const UserCosmetics()
        : ref.watch(userCosmeticsProvider(target.pubkey));
    if (!masked) ref.watch(profileShopRefreshProvider(target.pubkey));
    final user = masked ? null : ref.watch(usersProvider)[target.pubkey];
    final about = user?.profile?.about ?? '';
    // A mesh peer's presence is "Mesh" (Bluetooth), not a Nostr status.
    final isMeshPeer = ref.watch(meshControllerProvider
        .select((s) => s.meshPmPubkeys.contains(target.pubkey)));
    final sharePubkey = shareProfilePubkey(target,
        activePubkey: ref.watch(appStateProvider.select((s) => s.selfPubkey)),
        isMeshPeer: isMeshPeer,
        isOwnOtherKey: controller.isOwnShareExcludedKey);

    final panel = Material(
      // The opaque bg is painted on the full-height Container below; this Material only provides ink.
      type: MaterialType.transparency,
      child: SafeArea(
        child: SingleChildScrollView(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              _ProfileBanner(
                url: proxiedAvatarUrl(user?.profile?.banner),
                pubkey: target.pubkey,
                onOpen: () => ref
                    .read(meshControllerProvider.notifier)
                    .profileOpened(target.pubkey),
                builder: (context, banner) => _header(
                  context,
                  c,
                  target,
                  fullNym,
                  cosmetics,
                  user,
                  controller,
                  () => showToast(tr('Copied pubkey to clipboard')),
                  isMeshPeer,
                  banner,
                ),
              ),
              if (about.isNotEmpty)
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
                  decoration: BoxDecoration(
                    border: Border(
                      bottom: BorderSide(color: c.hairline),
                    ),
                  ),
                  child: Text(
                    about,
                    style: TextStyle(
                      color: c.textDim,
                      fontSize: 13,
                      height: 1.5,
                    ),
                  ),
                ),
              Container(
                padding: const EdgeInsets.all(6),
                decoration: BoxDecoration(
                  border: Border(
                    top: BorderSide(color: c.hairline),
                  ),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    for (var i = 0; i <= actions.length; i++) ...[
                      if (i == toolsAt)
                        for (final t in tools.actions)
                          _ActionItem(
                            key: ValueKey('chat-tool-${t.name}'),
                            svg: chatToolSvg(t),
                            label: chatToolLabel(t),
                            color: c.text,
                            onTap: () => _invokeTool(context, ref, t, tools),
                          ),
                      if (i < actions.length)
                        if (actions[i] == CtxAction.report &&
                            controller
                                .reportEntryBlocked(target.pubkey, target.messageId)
                                .isNotEmpty)
                          _ActionItem(
                            key: const ValueKey('ctx-reported'),
                            svg: ctxActionSvg(actions[i], target),
                            label: tr('Reported'),
                            color: c.textDim,
                            disabled: true,
                            onTap: () {},
                          )
                        else
                          _ActionItem(
                            svg: ctxActionSvg(actions[i], target),
                            label: ctxActionLabel(actions[i], target),
                            color: _colorFor(actions[i], c),
                            onTap: () => _invoke(
                                context, ref, actions[i], target, fullNym),
                          ),
                    ],
                    if (sharePubkey != null)
                      _ActionItem(
                        key: const ValueKey('ctx-share-profile'),
                        svg: NymIcons.shareNodes,
                        label: tr('Share profile'),
                        color: c.text,
                        onTap: () => _shareProfile(context, target, sharePubkey, fullNym),
                      ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );

    if (sheet) {
      return Semantics(
        container: true,
        label: tr('User actions'),
        child: Stack(
          key: const ValueKey('userSheet'),
          children: [
            panel,
            if (backToGroupId != null)
              Positioned(
                top: 6,
                left: 10,
                child: DuoRailSwap(
                  items: [
                    duoBackItem(() => _onBack(context, backToGroupId!)),
                    duoCloseItem(onDismiss ?? onClose),
                  ],
                  child: _BackButton(
                    onTap: () => _onBack(context, backToGroupId!),
                  ),
                ),
              ),
          ],
        ),
      );
    }

    // Width 320, clamped to 85% of narrow screens.
    final screenW = MediaQuery.of(context).size.width;
    final panelW =
        docked ? kDockWidth.toDouble() : math.min(320.0, screenW * 0.85);

    return SlideTransition(
      position: Tween<Offset>(
        begin: const Offset(1, 0),
        end: Offset.zero,
      ).animate(CurvedAnimation(parent: animation, curve: Curves.linear)),
      child: SizedBox(
        width: panelW,
        height: double.infinity,
        child: Container(
          decoration: BoxDecoration(
            color: c.glassBg,
            border: Border(left: BorderSide(color: c.glassBorder)),
          ),
          child: Stack(
            children: [
              panel,
              // Floating buttons are offset by the status-bar inset, since this Stack spans the full screen.
              if (backToGroupId != null)
                Positioned(
                  top: MediaQuery.of(context).padding.top + 10,
                  left: 10,
                  child: DuoRailSwap(
                    order: -1,
                    items: [duoBackItem(() => _onBack(context, backToGroupId!))],
                    child: _BackButton(
                      onTap: () => _onBack(context, backToGroupId!),
                    ),
                  ),
                ),
              Positioned(
                top: MediaQuery.of(context).padding.top + 14,
                right: 14,
                child: CtxCloseButton(onTap: onDismiss ?? onClose),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _header(
    BuildContext context,
    NymColors c,
    CtxTarget target,
    String fullNym,
    UserCosmetics cosmetics,
    User? user,
    NostrController controller,
    VoidCallback onCopied,
    bool isMeshPeer,
    Widget? banner,
  ) {
    final bannerUrl = proxiedAvatarUrl(user?.profile?.banner);
    final hasBanner = banner != null;
    final avatarUrl = user?.profile?.picture;
    final status = user?.effectiveStatus() ?? UserStatus.offline;
    final isDeveloper = controller.isVerifiedDeveloper(target.pubkey);
    final isBot = controller.isVerifiedBot(target.pubkey);
    final showFriendBadge = target.isFriend && !target.isSelf;
    // Owner/Mod label only when viewing the target's group.
    final String? ownerModLabel = target.inGroup
        ? (target.targetIsOwner
            ? tr('Group Owner')
            : (target.targetIsMod ? tr('Moderator') : null))
        : null;

    final bannerRing = c.isLight
        ? const Color(0xF2FFFFFF)
        : const Color(0xF2141423);
    final ringId = isBot ? null : cosmetics.ringId;
    final avatar = Container(
      margin: ringId != null && hasBanner ? const EdgeInsets.all(1) : null,
      padding: ringId == null || hasBanner ? null : const EdgeInsets.all(2),
      decoration: ringId != null
          ? (hasBanner
              ? BoxDecoration(
                  shape: BoxShape.circle,
                  border: Border.fromBorderSide(
                    BorderSide(color: bannerRing, width: 2),
                  ),
                )
              : null)
          : hasBanner
          ? BoxDecoration(
              shape: BoxShape.circle,
              border: Border.fromBorderSide(
                BorderSide(color: bannerRing, width: 3),
              ),
            )
          : BoxDecoration(
              shape: BoxShape.circle,
              border: Border.all(color: c.glassBorder, width: 2),
              boxShadow: const [
                BoxShadow(
                  color: Color(0x2600FFFF),
                  blurRadius: 15,
                ),
              ],
            ),
      // Only a real remote picture expands; the identicon fallback stays inert.
      child: _ExpandableProfileImage(
        imageUrl: proxiedAvatarUrl(avatarUrl),
        onClose: onClose,
        child: RingTickerGate(
          underCallLayer: docked,
          child: NymAvatar(
            seed: target.pubkey,
            size: 64,
            imageUrl: avatarUrl,
            ringId: ringId,
            ringFeatured: true,
            ringFill: flattenOver(c.glassBg, c.bg),
          ),
        ),
      ),
    );

    final header = Container(
      padding: const EdgeInsets.fromLTRB(14, 16, 14, 14),
      decoration: BoxDecoration(
        border: Border(
          bottom: BorderSide(color: c.hairline),
        ),
      ),
      child: Column(
        children: [
          if (!hasBanner) ...[
            avatar,
            const SizedBox(height: 6),
          ],
          Row(
            mainAxisSize: MainAxisSize.min,
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Flexible(
                child: NymLabel(
                  target.nym,
                  pubkey: target.pubkey,
                  style: TextStyle(
                    color: c.secondary,
                    fontSize: 13,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
              CosmeticNymBadges(
                cosmetics: cosmetics,
                flairSize: 15,
                supporterHeight: 15,
              ),
              if (isDeveloper || isBot) ...[
                const SizedBox(width: 4),
                const VerifiedBadge(size: 20),
              ],
              if (showFriendBadge) ...[
                const SizedBox(width: 3),
                const Opacity(opacity: 0.7, child: FriendBadge(size: 12)),
              ],
            ],
          ),
          if (isDeveloper || isBot)
            Padding(
              padding: const EdgeInsets.only(top: 2),
              child: Text(
                isDeveloper ? tr('Nymchat Developer') : tr('Nymchat Bot'),
                style: TextStyle(
                  color: c.textDim,
                  fontSize: 10,
                  fontWeight: FontWeight.w500,
                  letterSpacing: 0.5,
                ),
              ),
            ),
          if (ownerModLabel != null)
            Padding(
              padding: const EdgeInsets.only(top: 2),
              child: Text(
                ownerModLabel,
                style: TextStyle(
                  color: c.secondary.withValues(alpha: 0.8),
                  fontSize: 10,
                  fontWeight: FontWeight.w500,
                  letterSpacing: 0.5,
                ),
              ),
            ),
          if (isMeshPeer) ...[
            const SizedBox(height: 6),
            Row(
              mainAxisSize: MainAxisSize.min,
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                StatusDot(status: UserStatus.online, size: 8),
                const SizedBox(width: 6),
                Text(
                  tr('Mesh'),
                  style: TextStyle(color: c.textDim, fontSize: 12),
                ),
              ],
            ),
          ] else if (status != UserStatus.hidden) ...[
            const SizedBox(height: 6),
            Row(
              mainAxisSize: MainAxisSize.min,
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                StatusDot(status: status, size: 8),
                const SizedBox(width: 6),
                Text(
                  _statusLabel(status),
                  style: TextStyle(color: c.textDim, fontSize: 12),
                ),
              ],
            ),
          ],
          const SizedBox(height: 6),
          // npub by default with a switch to hex, since bitchat speaks hex only over the mesh.
          _PubkeyBlock(
            pubkey: target.pubkey,
            onCopied: onCopied,
            onClose: onClose,
          ),
        ],
      ),
    );

    if (!hasBanner) return header;

    // Banner with the avatar straddling its bottom edge, hoisted into a Stack so no gap opens below.
    const avatarBox = 70.0; // 64 + 3px ring on each side.
    final bannerHeader = Padding(
      padding: EdgeInsets.only(top: avatarBox - 36),
      child: header,
    );
    return Stack(
      clipBehavior: Clip.none,
      children: [
        Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SizedBox(
              height: 140,
              width: double.infinity,
              child: _ExpandableProfileImage(
                imageUrl: bannerUrl,
                onClose: onClose,
                child: banner,
              ),
            ),
            bannerHeader,
          ],
        ),
        Positioned(
          top: 140 - 36,
          left: 0,
          right: 0,
          child: Center(child: avatar),
        ),
      ],
    );
  }

  String _statusLabel(UserStatus status) {
    switch (status) {
      case UserStatus.online:
        return tr('Online');
      case UserStatus.away:
        return tr('Away');
      case UserStatus.offline:
      case UserStatus.hidden:
        return tr('Offline');
    }
  }

  void _onBack(BuildContext context, String groupId) {
    // Capture the root navigator's context before popping; this panel's context is defunct after onClose().
    final rootContext = Navigator.of(context, rootNavigator: true).context;
    onClose();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!rootContext.mounted) return;
      final channel = ChannelPeoplePanel.keyFromBackTarget(groupId);
      if (channel != null) {
        ChannelPeoplePanel.show(rootContext, channel);
      } else {
        GroupContextMenuPanel.show(rootContext, groupId);
      }
    });
  }

  Color _colorFor(CtxAction a, NymColors c) =>
      menuToneColor(ctxActionTone(a), c);


  void _shareProfile(
      BuildContext context, CtxTarget target, String pubkey, String fullNym) {
    final nav = Navigator.of(context, rootNavigator: true);
    onClose();
    if (target.isSelf) {
      unawaited(ShareSheet.openOwnProfile(nav.context));
    } else {
      unawaited(ShareSheet.openProfile(nav.context,
          pubkey: pubkey, displayName: fullNym));
    }
  }
  Future<void> _invoke(
    BuildContext context,
    WidgetRef ref,
    CtxAction a,
    CtxTarget t,
    String fullNym,
  ) async {
    final controller = ref.read(nostrControllerProvider);
    final hooks = ref.read(pendingComposerActionProvider.notifier);
    // Actions needing the context after an await close the panel themselves; the rest close immediately.
    switch (a) {
      case CtxAction.mention:
        onClose();
        hooks.requestMention(nickMentionText(t.nym, t.pubkey).substring(1));
        break;
      case CtxAction.quote:
        onClose();
        if (t.content != null) {
          hooks.requestQuote(
              fullNym: fullNym,
              content: t.content!,
              messageId: t.messageId ?? '',
              pubkey: t.pubkey);
        }
        break;
      case CtxAction.privateMessage:
        onClose();
        controller.startPM(t.pubkey, nym: t.nym);
        break;
      case CtxAction.react:
        onClose();
        onReact?.call();
        break;
      case CtxAction.copyMessage:
        onClose();
        if (t.content != null) {
          await Clipboard.setData(ClipboardData(
              text: ref
                  .read(appStateProvider.notifier)
                  .shownTextFor(t.content!, t.messageId ?? '')));
        }
        break;
      case CtxAction.translate:
        onClose();
        await _translate(context, ref);
        break;
      case CtxAction.zap:
        onClose();
        await _zap(context, ref);
        break;
      case CtxAction.report:
        if (!controller.reportTargetAllowed(t.pubkey, message: message)) break;
        final entry = controller.reportEntryBlocked(t.pubkey, t.messageId);
        if (entry.isNotEmpty) {
          controller.showReportRefusal(entry);
          break;
        }
        final reportId = controller.reportMessageId(t.messageId);
        await openOverMenu(
          onClose,
          () => ReportModal.show(
            context,
            targetNym: fullNym,
            hasMessage: reportId != null,
            reportedChanges: controller.reportedRevision,
            messageNote: controller.reportMessageLockedNote(t.pubkey, t.messageId),
            alreadyReported: (reportMessage) {
              final k = ReportRecord.keyFor(
                  pubkey: t.pubkey,
                  messageId: reportId,
                  includeMessage: reportMessage);
              return controller.isTargetReported(k)
                  ? controller.reportRefusal(k)
                  : null;
            },
            // Publishes the NIP-56 kind-1984 report, with an `e` tag when a specific message is reported.
            onSubmit: (type, details, reportMessage) {
              controller.submitReport(
                pubkey: t.pubkey,
                messageId: reportMessage ? reportId : null,
                type: type,
                details: details,
              );
            },
          ),
        );
        break;
      case CtxAction.friend:
        onClose();
        controller.toggleFriend(t.pubkey);
        break;
      case CtxAction.block:
        onClose();
        controller.toggleBlockUser(t.pubkey);
        break;
      case CtxAction.slap:
        onClose();
        unawaited(controller.sendCurrent('/slap @$fullNym'));
        break;
      case CtxAction.hug:
        onClose();
        unawaited(controller.sendCurrent('/hug @$fullNym'));
        break;
      case CtxAction.addToGroup:
        // An empty name lets the groups slice fall back to its default naming.
        onClose();
        unawaited(controller.createGroup('', [t.pubkey]));
        break;
      case CtxAction.giftCredits:
        onClose();
        ref
            .read(giftCreditsRequestProvider.notifier)
            .request(pubkey: t.pubkey, nym: t.nym);
        break;
      case CtxAction.editProfile:
        onClose();
        if (context.mounted) await NickEditModal.open(context);
        break;
      case CtxAction.edit:
        await _edit(context, ref, t);
        break;
      case CtxAction.delete:
        // Own message sends a deletion request; mod/owner uses group mod-delete. Both confirm.
        await _delete(context, ref, t);
        break;
      case CtxAction.makeMod:
        onClose();
        await controller.promoteModerator(_groupId(ref), t.pubkey);
        break;
      case CtxAction.revokeMod:
        onClose();
        await controller.revokeModerator(_groupId(ref), t.pubkey);
        break;
      case CtxAction.makeAdmin:
        onClose();
        await controller.promoteAdmin(_groupId(ref), t.pubkey);
        break;
      case CtxAction.revokeAdmin:
        onClose();
        await controller.revokeAdmin(_groupId(ref), t.pubkey);
        break;
      case CtxAction.transferOwner:
        await _confirmThen(
          context,
          tr('Transfer group ownership to this user? You will lose owner privileges.'),
          okLabel: tr('Transfer'),
          danger: true,
          action: () => controller.transferOwner(_groupId(ref), t.pubkey),
        );
        break;
      case CtxAction.kick:
        onClose();
        await controller.kickFromGroup(_groupId(ref), t.pubkey);
        break;
      case CtxAction.ban:
        await _confirmThen(
          context,
          tr('Ban this user from the group? They cannot be re-invited unless an owner or moderator unbans them.'),
          okLabel: tr('Ban'),
          danger: true,
          action: () => controller.banFromGroup(_groupId(ref), t.pubkey),
        );
        break;
    }
  }

  ({List<ChatToolAction> actions, Message? msg, String? key}) _chatTools(
      WidgetRef ref, CtxTarget target) {
    final s = ref.read(appStateProvider);
    ref.watch(chatToolsRevisionProvider);
    final tools = ref.read(chatToolsProvider);
    final m = message;
    ({Message msg, String key})? found;
    if (m != null && !target.profileOnly) {
      found = findMessageAnywhere(s, m.nymMessageId ?? m.id) ??
          findMessageAnywhere(s, m.id);
    } else if (!target.profileOnly && target.messageId != null) {
      found = findMessageAnywhere(s, target.messageId!);
    }
    final view = s.view;
    final dmHeader = target.profileOnly &&
        m == null &&
        view.kind == ViewKind.pm &&
        view.id == target.pubkey;
    final msg = found?.msg;
    final actions = chatToolActionsFor(
      message: msg,
      storageKey: found?.key,
      self: s.selfPubkey,
      saved: msg != null && tools.isMessageSaved(msg),
      kept: msg != null && tools.isMessageKept(msg),
      keepOffered: msg != null && tools.keepAvailableFor(msg, found!.key),
      dmHeader: dmHeader,
    );
    return (
      actions: actions,
      msg: msg,
      key: dmHeader ? view.storageKey : found?.key,
    );
  }

  Future<void> _invokeTool(BuildContext context, WidgetRef ref,
      ChatToolAction a,
      ({List<ChatToolAction> actions, Message? msg, String? key}) t) async {
    final rootContext = Navigator.of(context, rootNavigator: true).context;
    final read = ProviderScope.containerOf(context).read;
    final msg = t.msg;
    final key = t.key;
    if (a == ChatToolAction.media || a == ChatToolAction.export) {
      if (key == null || !rootContext.mounted) return;
      await openOverMenu(
        onClose,
        () => a == ChatToolAction.media
            ? ChatMediaPanel.open(rootContext, key)
            : ExportChatPanel.open(rootContext, key),
      );
      return;
    }
    onClose();
    switch (a) {
      case ChatToolAction.save:
      case ChatToolAction.unsave:
        if (msg != null) ChatToolsActions.toggleSave(read, msg);
      case ChatToolAction.replyPrivately:
        if (msg != null) ChatToolsActions.replyPrivately(read, msg);
      case ChatToolAction.keep:
      case ChatToolAction.unkeep:
        if (msg != null) await ChatToolsActions.toggleKeep(read, msg);
      case ChatToolAction.media:
      case ChatToolAction.export:
        break;
    }
  }

  String _groupId(WidgetRef ref) {
    final view = ref.read(currentViewProvider);
    return view.kind == ViewKind.group ? view.id : '';
  }

  /// Seeds the composer with the original content and enters pending-edit mode, so the next send publishes the edit.
  Future<void> _edit(BuildContext context, WidgetRef ref, CtxTarget t) async {
    final messageId = t.messageId;
    final content = t.content ?? '';
    if (messageId != null && content.isNotEmpty && t.isSelf) {
      ref.read(pendingEditProvider.notifier).request(
            messageId: messageId,
            content: content,
          );
    }
    onClose();
  }

  Future<void> _delete(BuildContext context, WidgetRef ref, CtxTarget t) async {
    final messageId = t.messageId;
    if (messageId == null) {
      onClose();
      return;
    }
    final controller = ref.read(nostrControllerProvider);
    if (t.isSelf) {
      await _confirmThen(
        context,
        tr('Are you sure you want to delete this message? This will send a deletion request to relays.'),
        okLabel: tr('Delete'),
        danger: true,
        action: () => controller.deleteMessage(messageId),
      );
    } else {
      await _confirmThen(
        context,
        tr("Delete this member's message for everyone in the group?"),
        okLabel: tr('Delete'),
        danger: true,
        action: () => controller.modDeleteGroupMessage(
            _groupId(ref), messageId, t.pubkey),
      );
    }
  }

  /// Confirms via `.app-dialog`, then closes the panel and runs [action].
  Future<void> _confirmThen(
    BuildContext context,
    String message, {
    required String okLabel,
    required bool danger,
    required FutureOr<void> Function() action,
  }) async {
    final ok = await showAppConfirm(
      context,
      message,
      okLabel: okLabel,
      danger: danger,
    );
    if (!ok) return;
    onClose();
    await action();
  }

  Future<void> _translate(BuildContext context, WidgetRef ref) async {
    final content = target.content;
    if (content == null) return;
    // No language prompt; null lets the inline render resolve the target language chosen at first run.
    onTranslateInline?.call(null);
  }

  Future<void> _zap(BuildContext context, WidgetRef ref) async {
    if (ref.read(nostrControllerProvider).anonLaneZapRefused(target.messageId)) {
      return;
    }
    // Fresh LN-address resolve so a target whose profile isn't ingested yet can still be zapped.
    final lnAddr =
        await ref.read(nostrControllerProvider).resolveLightningAddressForZap(
              target.pubkey,
            );
    if (lnAddr == null || lnAddr.isEmpty) {
      if (context.mounted &&
          EcashSheet.openZap(
            context,
            target.pubkey,
            messageId: target.messageId,
          )) {
        return;
      }
      // Tell the user the target cannot receive zaps rather than failing silently.
      showToast(tr('@{nym} cannot receive zaps (no lightning address set)',
          {'nym': isolateNym(stripPubkeySuffix(target.nym))}));
      return;
    }
    if (!context.mounted) return;
    final kind = message != null
        ? inferOriginalKind(message!, view: ref.read(currentViewProvider))
        : null;
    await ZapModal.show(
      context,
      recipientPubkey: target.pubkey,
      recipientNym: target.nym,
      lightningAddress: lnAddr,
      messageId: target.messageId,
      originalKind: kind,
    );
  }
}

/// Full public key with Copy and an npub/hex switch; the format is an app-wide preference shared with the PWA.
class _PubkeyBlock extends StatefulWidget {
  const _PubkeyBlock({
    required this.pubkey,
    required this.onCopied,
    required this.onClose,
  });

  final String pubkey;
  final VoidCallback onCopied;
  final VoidCallback onClose;

  @override
  State<_PubkeyBlock> createState() => _PubkeyBlockState();
}

class _PubkeyBlockState extends State<_PubkeyBlock> {
  PubkeyFormat _format = PubkeyFormat.npub;

  @override
  void initState() {
    super.initState();
    SharedPreferences.getInstance().then((prefs) {
      if (!mounted) return;
      final stored = readPubkeyFormat(prefs);
      if (stored != _format) setState(() => _format = stored);
    });
  }

  Future<void> _toggle() async {
    final next =
        _format == PubkeyFormat.npub ? PubkeyFormat.hex : PubkeyFormat.npub;
    setState(() => _format = next);
    final prefs = await SharedPreferences.getInstance();
    await writePubkeyFormat(prefs, next);
    if (!mounted) return;
    try {
      ProviderScope.containerOf(context, listen: false)
          .read(settingsProvider.notifier)
          .notePrefChanged('pubkeyFormat');
    } catch (_) {}
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final isNpub = _format == PubkeyFormat.npub;
    final shown = formatPubkeyForDisplay(widget.pubkey, _format);
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        GestureDetector(
          onTap: _toggle,
          child: Container(
            margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
            decoration: BoxDecoration(
              color: c.insetFill,
              border: Border.all(color: c.insetBorder),
              borderRadius: const BorderRadius.all(Radius.circular(6)),
            ),
            child: SelectableText(
              shown,
              textAlign: TextAlign.center,
              style: TextStyle(
                color: c.textDim,
                fontSize: 11,
                fontFamily: 'monospace',
                height: 1.35,
              ),
            ),
          ),
        ),
        Wrap(
          alignment: WrapAlignment.center,
          spacing: 4,
          children: [
            _CopyPubkeyRow(
              svg: NymIcons.ctxCopy,
              label: isNpub ? tr('Copy npub') : tr('Copy hex pubkey'),
              onTap: () async {
                await Clipboard.setData(ClipboardData(text: shown));
                widget.onCopied();
                widget.onClose();
              },
            ),
            _CopyPubkeyRow(
              svg: NymIcons.ctxSwapFormat,
              label: isNpub ? tr('Show hex') : tr('Show npub'),
              onTap: _toggle,
            ),
          ],
        ),
      ],
    );
  }
}

class _CopyPubkeyRow extends StatefulWidget {
  const _CopyPubkeyRow({
    required this.onTap,
    required this.svg,
    required this.label,
  });
  final Future<void> Function() onTap;
  final String svg;
  final String label;

  @override
  State<_CopyPubkeyRow> createState() => _CopyPubkeyRowState();
}

class _CopyPubkeyRowState extends State<_CopyPubkeyRow> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final color = _hover ? c.primary : c.textDim;
    return HitSlop(child: MouseRegion(
      onEnter: (_) => setState(() => _hover = true),
      onExit: (_) => setState(() => _hover = false),
      cursor: SystemMouseCursors.click,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: () => widget.onTap(),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
          decoration: BoxDecoration(
            color: _hover ? c.hoverOverlay : null,
            borderRadius: const BorderRadius.all(Radius.circular(6)),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              NymSvgIcon(widget.svg, size: 12, color: color),
              const SizedBox(width: 4),
              Text(widget.label,
                  style: TextStyle(color: color, fontSize: 11)),
            ],
          ),
        ),
      ),
    ));
  }
}

class CtxSheetActionRow extends StatelessWidget {
  const CtxSheetActionRow({
    super.key,
    required this.svg,
    required this.label,
    required this.color,
    required this.onTap,
  });
  final String svg;
  final String label;
  final Color color;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) =>
      _ActionItem(svg: svg, label: label, color: color, onTap: onTap);
}

class _ActionItem extends StatefulWidget {
  const _ActionItem({
    super.key,
    required this.svg,
    required this.label,
    required this.color,
    required this.onTap,
    this.disabled = false,
  });
  final String svg;
  final String label;
  final Color color;
  final VoidCallback onTap;
  final bool disabled;

  @override
  State<_ActionItem> createState() => _ActionItemState();
}

class _ActionItemState extends State<_ActionItem> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final isNeutral = widget.color == c.text;
    // Neutral rows dim the icon and hover to primary; colored rows keep their tint.
    final Color labelColor = isNeutral && _hover ? c.primary : widget.color;
    final Color iconColor =
        isNeutral ? (_hover ? c.primary : c.textDim) : widget.color;
    if (widget.disabled) {
      return Semantics(
        enabled: false,
        button: true,
        child: Opacity(
          opacity: 0.55,
          child: Container(
            constraints: context.largeTouchTargets
                ? const BoxConstraints(minHeight: kMinTouchTarget)
                : null,
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            child: Row(
              children: [
                NymSvgIcon(widget.svg, size: 16, color: widget.color),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    widget.label,
                    style: TextStyle(
                      color: widget.color,
                      fontSize: 13,
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      );
    }
    return MouseRegion(
      onEnter: (_) => setState(() => _hover = true),
      onExit: (_) => setState(() => _hover = false),
      child: GestureDetector(
        onTap: widget.onTap,
        behavior: HitTestBehavior.opaque,
        child: Container(
          constraints: context.largeTouchTargets
              ? const BoxConstraints(minHeight: kMinTouchTarget)
              : null,
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          decoration: BoxDecoration(
            color: _hover
                ? (widget.color == c.danger
                    ? c.dangerHoverOverlay
                    : c.hoverOverlay)
                : null,
            borderRadius: NymRadius.rxs,
          ),
          child: Row(
            children: [
              NymSvgIcon(widget.svg, size: 16, color: iconColor),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  widget.label,
                  style: TextStyle(
                    color: labelColor,
                    fontSize: 13,
                    fontWeight: FontWeight.w500,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// The ✕ close button shared by the user and group context panels; turns danger-red on hover.
class CtxCloseButton extends StatefulWidget {
  const CtxCloseButton({super.key, required this.onTap});
  final VoidCallback onTap;

  @override
  State<CtxCloseButton> createState() => _CtxCloseButtonState();
}

class _CtxCloseButtonState extends State<CtxCloseButton> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) =>
      DuoRailSwap.close(onTap: widget.onTap, child: _button(context));

  Widget _button(BuildContext context) {
    final c = context.nym;
    return HitSlop(child: Semantics(button: true, label: tr('Close'), onTap: widget.onTap, excludeSemantics: true, child: MouseRegion(
      onEnter: (_) => setState(() => _hover = true),
      onExit: (_) => setState(() => _hover = false),
      cursor: SystemMouseCursors.click,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: widget.onTap,
        child: Container(
          width: 32,
          height: 32,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            shape: BoxShape.circle,
            color: _hover
                ? const Color(0x1FFF4444)
                : (c.isLight
                    ? const Color(0x0D000000)
                    : Colors.white.withValues(alpha: 0.05)),
            border: Border.all(
              color: _hover
                  ? const Color(0x4DFF4444)
                  : (c.isLight ? const Color(0x14000000) : c.glassBorder),
            ),
          ),
          child: Icon(Icons.close,
              size: 16,
              color: _hover
                  ? c.danger
                  : (c.isLight ? const Color(0x80000000) : c.textDim)),
        ),
      ),
    )));
  }
}

class _BackButton extends StatefulWidget {
  const _BackButton({required this.onTap});
  final VoidCallback onTap;

  @override
  State<_BackButton> createState() => _BackButtonState();
}

class _BackButtonState extends State<_BackButton> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    return HitSlop(child: Semantics(button: true, label: tr('Back'), onTap: widget.onTap, excludeSemantics: true, child: MouseRegion(
      onEnter: (_) => setState(() => _hover = true),
      onExit: (_) => setState(() => _hover = false),
      cursor: SystemMouseCursors.click,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: widget.onTap,
        child: Container(
          width: 28,
          height: 28,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            shape: BoxShape.circle,
            color: _hover
                ? const Color(0x99000000)
                : const Color(0x66000000),
          ),
          child: const NymSvgIcon(NymIcons.chevronLeft,
              size: 18, color: Colors.white),
        ),
      ),
    )));
  }
}

class _ProfileBanner extends StatefulWidget {
  const _ProfileBanner({
    required this.url,
    required this.pubkey,
    required this.onOpen,
    required this.builder,
  });

  final String? url;
  final String pubkey;
  final VoidCallback onOpen;
  final Widget Function(BuildContext context, Widget? banner) builder;

  @override
  State<_ProfileBanner> createState() => _ProfileBannerState();
}

class _ProfileBannerState extends State<_ProfileBanner> {
  String? _failed;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) widget.onOpen();
    });
  }

  Widget _mesh() => ValueListenableBuilder<int>(
        valueListenable: MeshAvatarRegistry.banners.revision,
        builder: (context, _, _) {
          final bytes = MeshAvatarRegistry.banners.bytesFor(widget.pubkey);
          return widget.builder(
            context,
            bytes == null
                ? null
                : Image.memory(bytes,
                    fit: BoxFit.cover,
                    gaplessPlayback: true,
                    errorBuilder: (_, _, _) => const SizedBox.shrink()),
          );
        },
      );

  void _fail(String url) {
    if (_failed == url) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && widget.url == url) setState(() => _failed = url);
    });
  }

  @override
  Widget build(BuildContext context) {
    final url = widget.url;
    if (url == null || url.isEmpty || url == _failed) return _mesh();
    return widget.builder(
      context,
      ClipRect(
        child: InlineNetworkImage(
          url: url,
          width: 480,
          fit: BoxFit.cover,
          profileImage: true,
          errorChild: Builder(builder: (_) {
            _fail(url);
            return const SizedBox.shrink();
          }),
        ),
      ),
    );
  }
}

/// Tap opens the image fullscreen and closes the menu; inert when [imageUrl] is empty.
class _ExpandableProfileImage extends StatelessWidget {
  const _ExpandableProfileImage({
    required this.imageUrl,
    required this.onClose,
    required this.child,
  });

  final String? imageUrl;
  final VoidCallback onClose;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final url = imageUrl;
    if (url == null || url.isEmpty) return child;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: () {
        // Capture the root navigator before closing; this panel's context is defunct after onClose().
        final rootContext = Navigator.of(context, rootNavigator: true).context;
        onClose();
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (rootContext.mounted) ProfileImageViewer.open(rootContext, url);
        });
      },
      child: MouseRegion(cursor: SystemMouseCursors.click, child: child),
    );
  }
}

/// Fullscreen viewer for the profile avatar/banner, since the message viewer is private to its file.
class ProfileImageViewer extends StatelessWidget {
  const ProfileImageViewer({super.key, required this.url});
  final String url;

  static Future<void> open(BuildContext context, String url) {
    return Navigator.of(context, rootNavigator: true).push(
      PageRouteBuilder<void>(
        opaque: false,
        barrierColor: Colors.black.withValues(alpha: 0.92),
        pageBuilder: (_, _, _) => ProfileImageViewer(url: url),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return EscapeToClose(
      onEscape: () => Navigator.of(context).maybePop(),
      child: Scaffold(
      backgroundColor: Colors.transparent,
      body: Stack(
        children: [
          Positioned.fill(
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () => Navigator.of(context).maybePop(),
            ),
          ),
          Center(
            child: InteractiveViewer(
              minScale: 1,
              maxScale: 4,
              child: InlineNetworkImage(
                url: url,
                fit: BoxFit.contain,
                profileImage: true,
                errorChild: const SizedBox.shrink(),
              ),
            ),
          ),
          Positioned(
            top: 14,
            right: 14,
            child: SafeArea(
                child: CtxCloseButton(
                    onTap: () => Navigator.of(context).maybePop())),
          ),
        ],
      ),
    ));
  }
}
