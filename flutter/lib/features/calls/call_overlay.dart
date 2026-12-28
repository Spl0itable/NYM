// Full-screen active-call UI: title, video grid, chat, reactions, presenter menu and controls; nothing when idle.

import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';

import '../../widgets/chat/nick_tint.dart';
import '../../core/theme/nym_colors.dart';
import '../../core/utils/haptics.dart';
import '../../core/theme/nym_metrics.dart';
import '../layout/layout_model.dart';
import '../../core/utils/nick_parse.dart';
import '../../core/utils/nym_utils.dart';
import '../../widgets/common/nym_label.dart' show NymLabel;
import '../../state/app_state.dart';
import '../../widgets/chat/message_row.dart' show abbreviateNumber;
import '../../widgets/common/nym_avatar.dart';
import '../../widgets/context_menu/context_menu_actions.dart';
import '../../widgets/context_menu/context_menu_panel.dart';
import '../../widgets/nym_icons.dart';
import '../emoji/emoji_block.dart';
import '../emoji/emoji_picker.dart';
import '../duo/duo_rail.dart';
import '../i18n/i18n.dart';
import '../messages/format/message_content.dart';
import '../../core/theme/nym_a11y.dart';
import '../shop/cosmetics.dart';
import '../reactions/quick_react_popup.dart';
import '../reactions/reactors_modal.dart';
import 'call_nym.dart';
import 'call_providers.dart';
import 'call_service.dart';
import 'call_signaling.dart';
import 'call_state.dart';
import '../chat_lock/chat_lock_providers.dart';
import '../emoji/picker_sheet.dart';
import '../../widgets/common/nym_field.dart';
import '../../widgets/common/nym_tooltip.dart';
import '../settings/settings_widgets.dart' show SettingsToggleRow;
import '../../models/user.dart';

void showCallEmojiPicker(
  BuildContext context, {
  required List<String> recents,
  required ValueChanged<String> onPick,
}) {
  unawaited(showPickerSheetOrCard(
    context,
    (sheetCtx) => EmojiPicker(
      recents: recents,
      onSelect: (emoji) {
        Navigator.of(sheetCtx).maybePop();
        onPick(emoji);
      },
    ),
  ));
}

/// Opens the profile-only user context menu for a nick tapped in the call UI; no-op for self or empty pubkey.
void showCallUserMenu(BuildContext context, String pubkey, {String? nym}) {
  if (pubkey.isEmpty) return;
  // Prefer the supplied nym, else the live users entry, else the pubkey.
  final container = ProviderScope.containerOf(context);
  final live = container.read(usersProvider)[pubkey]?.nym;
  final resolved = !isPlaceholderNym(live)
      ? live!
      : ((nym != null && nym.isNotEmpty) ? nym : (live ?? pubkey));
  ContextMenuPanel.show(
    context,
    target: CtxTarget(
      pubkey: pubkey,
      nym: stripPubkeySuffix(resolved),
      isSelf: false,
      profileOnly: true,
    ),
  );
}

String callPersonLabel(AppState app, Map<String, User> users, String pubkey) {
  final mask = pubkey == app.selfPubkey ? '' : app.personMaskLabel(pubkey);
  if (mask.isNotEmpty) return mask;
  return stripPubkeySuffix(users[pubkey]?.nym ?? pubkey);
}

String? callPersonPicture(
        AppState app, Map<String, User> users, String pubkey) =>
    pubkey != app.selfPubkey && app.isPersonHidden(pubkey)
        ? null
        : users[pubkey]?.profile?.picture;

List<String> callMentionCandidates(AppState app, Iterable<String> pubkeys) => [
      for (final pk in pubkeys)
        if (pk != app.selfPubkey && !app.isPersonHidden(pk)) pk,
    ];

class CallOverlay extends ConsumerStatefulWidget {
  const CallOverlay({super.key});

  @override
  ConsumerState<CallOverlay> createState() => _CallOverlayState();
}

class _CallOverlayState extends ConsumerState<CallOverlay> {
  bool _chatOpen = false;
  bool _reactionsOpen = false;
  bool _presenterOpen = false;
  final _chatController = TextEditingController();

  @override
  void dispose() {
    _chatController.dispose();
    super.dispose();
  }

  /// Full emoji picker as a bottom sheet over the call; [onPick] gets the emoji.
  void _openEmojiPicker(ValueChanged<String> onPick) {
    showCallEmojiPicker(context,
        recents: ref.read(visibleRecentEmojisProvider), onPick: onPick);
  }

  /// Chat panel: a fixed 320px sibling of the grid on wide layouts, full-body on narrow ones.
  Widget _buildChatPanel(CallService service) {
    final call = ref.watch(currentCallStateProvider);
    return _ChatPanel(
      call: call,
      controller: _chatController,
      onClose: () => setState(() => _chatOpen = false),
      onSend: (t) {
        service.sendChat(t);
        _chatController.clear();
      },
      onTyping: service.sendTyping,
      onReact: service.toggleChatReaction,
      onMorePicker: (mid) =>
          _openEmojiPicker((e) => service.toggleChatReaction(mid, e)),
    );
  }

  @override
  Widget build(BuildContext context) {
    final call = ref.watch(currentCallStateProvider);
    if (!call.isActiveCall) return const SizedBox.shrink();

    final service = ref.read(callServiceProvider);
    if (ref.watch(callMinimizedProvider)) {
      return Align(
        alignment: Alignment.topCenter,
        child: SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 74, 12, 0),
            child: _MiniBar(
              call: call,
              onOpen: () =>
                  ref.read(minimizedCallProvider.notifier).state = null,
              onMute: service.toggleMute,
              onEnd: service.end,
            ),
          ),
        ),
      );
    }
    final rail = DuoScope.railOf(context);
    final switchCam = call.kind == CallKind.video &&
        !call.sharing &&
        !_chatOpen &&
        call.videoInputCount > 1;
    void toggleChat() {
      setState(() => _chatOpen = !_chatOpen);
      if (_chatOpen) service.markChatRead();
    }

    return DuoRailItems(
      active: rail,
      priority: kDuoSheetPriority,
      items: [
        DuoRailItem(
          id: 'call-chat',
          label: _chatOpen ? tr('Close chat') : tr('Chat'),
          svg: NymIcons.callChat,
          toggled: _chatOpen,
          badge: _chatOpen ? 0 : call.chatUnread,
          onTap: toggleChat,
        ),
        if (switchCam)
          DuoRailItem(
            id: 'call-switch-camera',
            label: call.facingMode == 'environment'
                ? tr('Switch to front camera')
                : tr('Switch to rear camera'),
            svg: NymIcons.callSwitchCam,
            onTap: call.switchingCamera ? null : service.switchCamera,
          ),
      ],
      child: Material(
      // The Material sits above SafeArea so the fill reaches under the notch.
      color: context.nym.isLight
          ? const Color(0xF2F5F5F2)
          : const Color(0xF505050A),
      child: SafeArea(
        child: Column(
          children: [
            _Top(
              call: call,
              onMinimize: () {
                setState(() {
                  _chatOpen = false;
                  _reactionsOpen = false;
                  _presenterOpen = false;
                });
                ref.read(minimizedCallProvider.notifier).state = call.callId;
              },
            ),
            Expanded(
              child: Stack(
                children: [
                  // Above 640px chat is a sibling that shrinks the grid; narrower it covers the grid.
                  if (_chatOpen && MediaQuery.of(context).size.width > 640)
                    Row(
                      children: [
                        Expanded(child: _Grid(call: call, service: service)),
                        _buildChatPanel(service),
                      ],
                    )
                  else
                    _Grid(call: call, service: service),
                  Positioned.fill(
                    child: IgnorePointer(
                      child: _FlyLayer(reactions: call.flyReactions),
                    ),
                  ),
                  // Top-right, with more than one video input, hidden while chat is open or sharing.
                  if (switchCam && !rail)
                    Positioned(
                      top: 14,
                      right: 14,
                      child: _SwitchCamButton(
                        disabled: call.switchingCamera,
                        facingMode: call.facingMode,
                        onTap: service.switchCamera,
                      ),
                    ),
                  if (_presenterOpen && call.isMod)
                    Positioned(
                      // Clear of the controls row.
                      right: 16,
                      bottom: 92,
                      child: _PresenterMenu(
                        call: call,
                        selfPubkey: ref.read(appStateProvider).selfPubkey,
                        onToggleRestrict: () => service
                            .setScreenShareRestricted(!call.shareRestricted),
                        onAssign: service.assignPresenter,
                      ),
                    ),
                  if (_reactionsOpen)
                    Positioned(
                      // Floats above the controls.
                      left: 0,
                      right: 0,
                      bottom: 92,
                      child: _ReactionsBar(
                        recents: ref.watch(visibleRecentEmojisProvider),
                        onPick: (e) {
                          service.sendReaction(e);
                          setState(() => _reactionsOpen = false);
                        },
                        onMore: () {
                          setState(() => _reactionsOpen = false);
                          _openEmojiPicker(service.sendReaction);
                        },
                      ),
                    ),
                  // Narrow: the panel covers the grid.
                  if (_chatOpen && MediaQuery.of(context).size.width <= 640)
                    Positioned.fill(child: _buildChatPanel(service)),
                ],
              ),
            ),
            _Controls(
              call: call,
              chatOpen: _chatOpen,
              reactionsOpen: _reactionsOpen,
              presenterOpen: _presenterOpen,
              onMute: service.toggleMute,
              onCamera: service.toggleCamera,
              onSpeaker: service.toggleSpeaker,
              onShare: service.toggleScreenShare,
              onReact: () => setState(() {
                _reactionsOpen = !_reactionsOpen;
                _presenterOpen = false;
              }),
              onPresenter: () => setState(() {
                _presenterOpen = !_presenterOpen;
                _reactionsOpen = false;
              }),
              onChat: toggleChat,
              onEnd: service.end,
            ),
          ],
        ),
      ),
      ),
    );
  }
}

class _Top extends ConsumerWidget {
  const _Top({required this.call, required this.onMinimize});
  final CallState call;
  final VoidCallback onMinimize;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = context.nym;
    final kindLabel =
        call.kind == CallKind.video ? tr('Video call') : tr('Audio call');

    final id = _CallIdentity(call: call);

    return Stack(
      children: [
        Padding(
      padding: const EdgeInsets.fromLTRB(64, 18, 64, 6),
      child: SizedBox(
        width: double.infinity,
        child: Column(
        children: [
          Wrap(
            alignment: WrapAlignment.center,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              Text('$kindLabel · ',
                  style: TextStyle(
                      color: c.textDim,
                      fontSize: 16.8,
                      fontWeight: FontWeight.w500)),
              id,
            ],
          ),
          const SizedBox(height: 2),
          Text(call.statusText,
              style: TextStyle(color: c.textDim, fontSize: 13.6)),
        ],
      ),
      ),
    ),
        Positioned(
          left: 14,
          top: 12,
          child: _RoundBtn(
            key: const ValueKey('callMinimizeBtn'),
            svg: NymIcons.chevronDown,
            tooltip: tr('Minimize call'),
            size: 42,
            iconSize: 20,
            background: c.bgTertiary,
            foreground: c.textBright,
            onTap: onMinimize,
          ),
        ),
      ],
    );
  }
}

class _CallIdentity extends ConsumerWidget {
  const _CallIdentity({required this.call, this.fontSize = 16.8});
  final CallState call;
  final double fontSize;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = context.nym;
    if (call.isGroup) {
      // Group name (fallback "Group call") and roster.
      final app = ref.watch(appStateProvider);
      final selfPk = app.selfPubkey;
      String name = tr('Group call');
      List<String> others = const [];
      for (final g in app.groups) {
        if (g.id == call.groupId) {
          if (g.name.isNotEmpty) name = app.groupLabel(g);
          // The group's other members, not live participants, never self.
          others = [
            for (final pk in g.members)
              if (pk != selfPk) pk,
          ];
          break;
        }
      }
      // Up to 4 member avatars between the group icon and name.
      final users = ref.watch(usersProvider);
      final members = others.take(4).toList();
      return Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          NymSvgIcon(NymIcons.groupGlyph, size: 18, color: c.textBright),
          if (members.isNotEmpty) ...[
            const SizedBox(width: 6),
            for (final pk in members)
              Padding(
                padding: const EdgeInsets.only(left: 2),
                child: NymAvatar(
                  seed: pk,
                  size: 20,
                  imageUrl: callPersonPicture(app, users, pk),
                  ring: c.avatarRing,
                ),
              ),
          ],
          const SizedBox(width: 6),
          Flexible(
            child: Text(name,
                style: TextStyle(
                    color: c.textBright,
                    fontSize: fontSize,
                    fontWeight: FontWeight.w600),
                maxLines: 1,
                overflow: TextOverflow.ellipsis),
          ),
        ],
      );
    } else if (call.peerPubkey != null && call.peerPubkey!.isNotEmpty) {
      final users = ref.watch(usersProvider);
      return Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          NymAvatar(
            seed: call.peerPubkey!,
            size: 22,
            imageUrl: users[call.peerPubkey!]?.profile?.picture, // Rule 4
            ring: c.avatarRing,
            ringId: ref.watch(appStateProvider.select(
                    (s) => s.personMaskLabel(call.peerPubkey!).isNotEmpty))
                ? null
                : ref.watch(userCosmeticsProvider(call.peerPubkey!)
                    .select((x) => x.ringId)),
          ),
          const SizedBox(width: 6),
          Flexible(
            child: CallNym(
              pubkey: call.peerPubkey!,
              nym: call.peerNym,
              baseColor:
                  nickTint(context, ref, call.peerPubkey!) ?? c.textBright,
              baseStyle:
                  TextStyle(fontSize: fontSize, fontWeight: FontWeight.w600),
            ),
          ),
        ],
      );
    } else {
      return Text(call.peerNym ?? tr('Call'),
          style: TextStyle(
              color: c.textBright,
              fontSize: fontSize,
              fontWeight: FontWeight.w600));
    }
  }
}

class _RoundBtn extends StatelessWidget {
  const _RoundBtn({
    super.key,
    required this.svg,
    required this.tooltip,
    required this.background,
    required this.foreground,
    required this.onTap,
    this.size = 40,
    this.iconSize = 18,
    this.rotation = 0,
  });

  final String svg;
  final String tooltip;
  final Color background;
  final Color foreground;
  final VoidCallback onTap;
  final double size;
  final double iconSize;
  final double rotation;

  @override
  Widget build(BuildContext context) {
    return NymTooltip(
      message: tooltip,
      child: Material(
        color: background,
        shape: CircleBorder(side: BorderSide(color: context.nym.border)),
        child: InkWell(
          customBorder: const CircleBorder(),
          onTap: onTap,
          child: SizedBox(
            width: size,
            height: size,
            child: Center(
              child: Transform.rotate(
                angle: rotation * 2 * math.pi,
                child: NymSvgIcon(svg, color: foreground, size: iconSize),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _MiniBar extends StatelessWidget {
  const _MiniBar({
    required this.call,
    required this.onOpen,
    required this.onMute,
    required this.onEnd,
  });

  final CallState call;
  final VoidCallback onOpen;
  final VoidCallback onMute;
  final VoidCallback onEnd;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 420),
      child: Material(
        key: const ValueKey('callMiniBar'),
        color: c.bgTertiary,
        elevation: 8,
        shape: StadiumBorder(side: BorderSide(color: c.border)),
        clipBehavior: Clip.antiAlias,
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Flexible(
              child: Semantics(
                button: true,
                label: tr('Return to the call'),
                child: InkWell(
                  key: const ValueKey('callMiniOpen'),
                  onTap: onOpen,
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(16, 14, 8, 14),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Container(
                          width: 8,
                          height: 8,
                          decoration: BoxDecoration(
                              shape: BoxShape.circle, color: c.primary),
                        ),
                        const SizedBox(width: 8),
                        Flexible(
                            child: _CallIdentity(call: call, fontSize: 14)),
                        const SizedBox(width: 8),
                        ConstrainedBox(
                          constraints: const BoxConstraints(maxWidth: 130),
                          child: Text(
                            call.statusText,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                                color: c.textDim,
                                fontSize: 13,
                                fontFeatures: const [
                                  FontFeature.tabularFigures()
                                ]),
                          ),
                        ),
                        if (call.chatUnread > 0) ...[
                          const SizedBox(width: 8),
                          Container(
                            constraints: const BoxConstraints(minWidth: 18),
                            padding: const EdgeInsets.symmetric(
                                horizontal: 5, vertical: 2),
                            decoration: BoxDecoration(
                                color: c.danger,
                                borderRadius: BorderRadius.circular(9)),
                            child: Text(
                              call.chatUnread > 9 ? '9+' : '${call.chatUnread}',
                              textAlign: TextAlign.center,
                              style: const TextStyle(
                                  color: Colors.white, fontSize: 11),
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                ),
              ),
            ),
            _RoundBtn(
              key: const ValueKey('callMiniMute'),
              svg: NymIcons.callMic,
              tooltip:
                  call.muted ? tr('Unmute microphone') : tr('Mute microphone'),
              background: call.muted ? c.danger : c.bgSecondary,
              foreground: call.muted ? Colors.white : c.textBright,
              onTap: onMute,
            ),
            const SizedBox(width: 6),
            _RoundBtn(
              key: const ValueKey('callMiniEnd'),
              svg: NymIcons.phone,
              rotation: 0.375,
              tooltip: tr('End call'),
              background: c.danger,
              foreground: Colors.white,
              onTap: onEnd,
            ),
            const SizedBox(width: 5),
          ],
        ),
      ),
    );
  }
}

class _Grid extends StatelessWidget {
  const _Grid({required this.call, required this.service});
  final CallState call;
  final CallService service;

  @override
  Widget build(BuildContext context) {
    final tiles = <Widget>[
      _Tile(
        pubkey: '',
        label: 'You',
        renderer: service.localRenderer,
        hasVideo:
            (call.kind == CallKind.video && !call.cameraOff) || call.sharing,
        seed: 'You',
        self: true,
        muted: call.muted,
        mirror: !call.sharing && call.facingMode == 'user',
        sharing: call.sharing,
      ),
      for (final p in call.participants)
        _Tile(
          pubkey: p.pubkey,
          label: p.nym,
          renderer: service.rendererFor(p.pubkey),
          hasVideo: p.hasVideo,
          seed: p.pubkey,
          sharing: p.sharing,
          speaking: p.speaking,
          muted: p.muted,
          lost: p.lost,
        ),
      for (final pk in call.ringing)
        Opacity(
          key: ValueKey('callRinging-$pk'),
          opacity: 0.4,
          child: _Tile(
            pubkey: pk,
            label: pk == call.peerPubkey ? (call.peerNym ?? '') : '',
            renderer: null,
            hasVideo: false,
            seed: pk,
            ringing: true,
          ),
        ),
    ];

    final count = tiles.length;
    final size = MediaQuery.of(context).size;
    final wide = size.width >= 700;
    final showing = tiles
        .where((t) => t is _Tile && t.sharing && t.hasVideo)
        .firstOrNull;

    if (!call.isGroup &&
        call.kind == CallKind.video &&
        showing == null &&
        count == 2) {
      return Padding(
        padding: const EdgeInsets.all(14),
        child: LayoutBuilder(
          builder: (context, box) => Stack(
            children: [
              Positioned.fill(child: tiles[1]),
              Positioned(
                right: 12,
                bottom: 12,
                width: box.maxWidth > box.maxHeight ? 184 : 104,
                height: 138,
                child: tiles[0],
              ),
            ],
          ),
        ),
      );
    }

    final people = showing == null
        ? tiles
        : [
            for (final t in tiles)
              if (!identical(t, showing)) t
          ];
    final shown = people.length;

    final int columns;
    if (shown <= 2 && !wide && showing == null) {
      columns = 1;
    } else if (shown >= 5 && shown <= 9 && wide) {
      columns = 3;
    } else {
      columns = 2;
    }

    final grid = GridView.count(
      crossAxisCount: columns,
      mainAxisSpacing: 10,
      crossAxisSpacing: 10,
      childAspectRatio: 4 / 3,
      shrinkWrap: true,
      physics: const ClampingScrollPhysics(),
      children: people,
    );

    return Center(
      child: SingleChildScrollView(
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: ConstrainedBox(
            constraints: BoxConstraints(
              maxWidth: wide && count <= 2 ? 1100 : double.infinity,
            ),
            child: showing == null
                ? grid
                : Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      LayoutBuilder(
                        builder: (context, box) => SizedBox(
                          width: double.infinity,
                          height: math.min(
                              box.maxWidth * 9 / 16, size.height * 0.6),
                          child: showing,
                        ),
                      ),
                      const SizedBox(height: 10),
                      grid,
                    ],
                  ),
          ),
        ),
      ),
    );
  }
}

RTCVideoViewObjectFit callVideoFit(Size box, double aspect,
    {bool whole = false}) {
  final tall = box.height > box.width * 1.15;
  final crops = aspect > 0 &&
      ((tall && aspect > 1.15) || (box.width > box.height * 1.5 && aspect < 0.87));
  return whole || crops
      ? RTCVideoViewObjectFit.RTCVideoViewObjectFitContain
      : RTCVideoViewObjectFit.RTCVideoViewObjectFitCover;
}

class _Tile extends StatelessWidget {
  const _Tile({
    required this.pubkey,
    required this.label,
    required this.renderer,
    required this.hasVideo,
    required this.seed,
    this.self = false,
    this.mirror = false,
    this.sharing = false,
    this.ringing = false,
    this.speaking = false,
    this.muted = false,
    this.lost = false,
  });

  final String pubkey;
  final String label;
  final RTCVideoRenderer? renderer;
  final bool hasVideo;
  final String seed;
  final bool self;
  final bool mirror;
  final bool sharing;
  final bool ringing;
  final bool speaking;
  final bool muted;
  final bool lost;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return ConstrainedBox(
      constraints: const BoxConstraints(minHeight: 160),
      child: Container(
        clipBehavior: Clip.antiAlias,
        decoration: BoxDecoration(
          color: c.bgTertiary,
          border: Border.all(
              color: sharing || speaking ? c.primary : c.border, width: 1),
          borderRadius: BorderRadius.circular(14),
          boxShadow: c.isLight
              ? const [
                  BoxShadow(
                    color: Color(0x1F000000),
                    blurRadius: 12,
                    offset: Offset(0, 2),
                  ),
                ]
              : null,
        ),
        child: Stack(
          fit: StackFit.expand,
          children: [
            if (hasVideo && renderer != null)
              LayoutBuilder(
                builder: (context, box) => ValueListenableBuilder<RTCVideoValue>(
                  valueListenable: renderer!,
                  builder: (context, video, _) => ColoredBox(
                    color: Colors.black,
                    child: RTCVideoView(
                      renderer!,
                      mirror: mirror,
                      objectFit: callVideoFit(
                          box.biggest, video.aspectRatio,
                          whole: sharing),
                    ),
                  ),
                ),
              )
            else
              // 84px with a 2px ring, so the avatar is 80px.
              Center(
                child: Consumer(builder: (context, ref, _) {
                  final ringId = pubkey.isEmpty ||
                          ref.watch(appStateProvider.select(
                              (s) => s.personMaskLabel(pubkey).isNotEmpty))
                      ? null
                      : ref.watch(userCosmeticsProvider(pubkey)
                          .select((x) => x.ringId));
                  return Container(
                    decoration: ringId != null
                        ? null
                        : BoxDecoration(
                            shape: BoxShape.circle,
                            border: Border.all(color: c.border, width: 2),
                          ),
                    child: NymAvatar(
                      seed: seed,
                      size: ringId == null ? 80 : 84,
                      ringId: ringId,
                      ringFill: flattenOver(c.bgTertiary, c.bg),
                    ),
                  );
                }),
              ),
            if (sharing)
              Positioned(
                top: 8,
                right: 8,
                child:
                    _Badge(text: tr('Presenting'), color: c.primary, fg: c.bg),
              ),
            if (ringing)
              Positioned(
                top: 8,
                right: 8,
                child: _Badge(text: tr('Ringing…'), color: c.textDim, fg: c.bg),
              ),
            if (lost)
              Positioned(
                top: 8,
                left: 8,
                child: _Badge(
                    text: tr('Reconnecting…'),
                    color: Colors.black.withValues(alpha: 0.55)),
              ),
            if (muted)
              Positioned(
                right: 8,
                bottom: 8,
                child: Tooltip(
                  message: tr('Microphone off'),
                  child: Container(
                    padding: const EdgeInsets.all(4),
                    decoration: BoxDecoration(
                      color: Colors.black.withValues(alpha: 0.55),
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child:
                        const Icon(Icons.mic_off, size: 14, color: Colors.white),
                  ),
                ),
              ),
            // Pinned left and right to cap width; Align shrink-wraps the pill.
            Positioned(
              left: 8,
              right: muted ? 38 : 8,
              bottom: 8,
              child: Align(
                alignment: Alignment.centerLeft,
                heightFactor: 1,
                child: Container(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                  decoration: BoxDecoration(
                    color: Colors.black.withValues(alpha: 0.55),
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: self || pubkey.isEmpty
                      ? Text(tr('You'),
                          style: const TextStyle(
                              color: Colors.white, fontSize: 12))
                      // Tile name opens the user context menu.
                      : GestureDetector(
                          behavior: HitTestBehavior.opaque,
                          onTap: () =>
                              showCallUserMenu(context, pubkey, nym: label),
                          child: CallNym(
                            pubkey: pubkey,
                            nym: label,
                            baseColor: Colors.white,
                            baseStyle: const TextStyle(fontSize: 12),
                            badgeSize: 12,
                          ),
                        ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _Badge extends StatelessWidget {
  const _Badge({required this.text, required this.color, this.fg});
  final String text;
  final Color color;
  final Color? fg;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
      decoration: BoxDecoration(
        color: color,
        borderRadius: BorderRadius.circular(8),
      ),
      child: Text(text,
          style: TextStyle(
              color: fg ?? Colors.white,
              fontSize: 11,
              fontWeight: FontWeight.w600)),
    );
  }
}

class _FlyLayer extends StatelessWidget {
  const _FlyLayer({required this.reactions});
  final List<CallFlyReaction> reactions;

  @override
  Widget build(BuildContext context) {
    if (reactions.isEmpty) return const SizedBox.shrink();
    return LayoutBuilder(
      builder: (context, constraints) {
        return Stack(
          children: [
            for (final r in reactions)
              Positioned(
                left: (r.leftPercent / 100) * constraints.maxWidth,
                bottom: constraints.maxHeight * 0.04,
                child: _FlyItem(key: ValueKey(r.id), reaction: r),
              ),
          ],
        );
      },
    );
  }
}

/// Rises 0 to -260px, scales 0.6 to 1, fades in then out over 3.1s.
class _FlyItem extends StatefulWidget {
  const _FlyItem({super.key, required this.reaction});
  final CallFlyReaction reaction;

  @override
  State<_FlyItem> createState() => _FlyItemState();
}

class _FlyItemState extends State<_FlyItem>
    with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 3100),
  )..forward();

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: _ctrl,
      builder: (context, child) {
        final t = _ctrl.value;
        final still = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
        final double dy;
        final double scale;
        if (still) {
          dy = 0;
          scale = 1;
        } else if (t < 0.12) {
          final k = t / 0.12;
          dy = -26 * k;
          scale = 0.6 + 0.4 * k;
        } else {
          final k = (t - 0.12) / 0.88;
          dy = -26 - (260 - 26) * k;
          scale = 1;
        }
        final double opacity;
        if (t < 0.12) {
          opacity = t / 0.12;
        } else if (t < 0.80) {
          opacity = 1;
        } else {
          opacity = 1 - (t - 0.80) / 0.20;
        }
        return Opacity(
          opacity: opacity.clamp(0, 1),
          child: Transform.translate(
            offset: Offset(0, dy),
            child: Transform.scale(scale: scale, child: child),
          ),
        );
      },
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          // 40px; a whole-string custom `:shortcode:` renders as its image.
          InlineEmojiText(
              text: widget.reaction.emoji,
              style: const TextStyle(fontSize: 40),
              emojiSize: 40,
              wholeStringOnly: true,
              emojiMargin: EdgeInsets.zero,
              emojiAlignment: PlaceholderAlignment.middle),
          const SizedBox(height: 2),
          Container(
            constraints: const BoxConstraints(maxWidth: 160),
            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
            decoration: BoxDecoration(
              color: Colors.black.withValues(alpha: 0.5),
              borderRadius: BorderRadius.circular(8),
            ),
            child: widget.reaction.pubkey != null &&
                    widget.reaction.pubkey!.isNotEmpty
                ? CallNym(
                    pubkey: widget.reaction.pubkey!,
                    baseColor: Colors.white,
                    baseStyle: const TextStyle(fontSize: 11),
                    badgeSize: 11,
                  )
                : Text(widget.reaction.who ?? '',
                    style: const TextStyle(color: Colors.white, fontSize: 11),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis),
          ),
        ],
      ),
    );
  }
}

class _ReactionsBar extends StatelessWidget {
  const _ReactionsBar({
    required this.recents,
    required this.onPick,
    required this.onMore,
  });
  final List<String> recents;
  final ValueChanged<String> onPick;
  final VoidCallback onMore;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    // Recents padded with defaults; custom codes are kept only while their pack is known.
    final codeToUrl = ProviderScope.containerOf(context)
        .read(visibleCustomEmojiProvider)
        .codeToUrl;
    final emojis = callReactionBarEmojis(recents,
        isKnownCustom: (code) => codeToUrl.containsKey(code));
    return Center(
      child: Container(
        constraints: BoxConstraints(
          maxWidth: math.min(MediaQuery.of(context).size.width * 0.92, 420),
        ),
        padding: const EdgeInsets.symmetric(vertical: 8, horizontal: 10),
        decoration: BoxDecoration(
          color: c.bgTertiary,
          border: Border.all(color: c.border),
          borderRadius: BorderRadius.circular(22),
          boxShadow: const [
            BoxShadow(
                color: Color(0x66000000), blurRadius: 30, offset: Offset(0, 8)),
          ],
        ),
        child: Wrap(
          alignment: WrapAlignment.center,
          spacing: 6,
          runSpacing: 4,
          children: [
            for (final e in emojis)
              _ReactBarBtn(
                onTap: () => onPick(e),
                // Known custom recents render as 30.4px images; unicode stays 28px text.
                child: InlineEmojiText(
                    text: e,
                    style: const TextStyle(fontSize: 28),
                    emojiSize: 30.4,
                    wholeStringOnly: true,
                    emojiMargin: EdgeInsets.zero,
                    emojiAlignment: PlaceholderAlignment.middle),
              ),
            // Dim "+" opening the full picker.
            _ReactBarBtn(
              onTap: onMore,
              child:
                  Text('＋', style: TextStyle(fontSize: 24, color: c.textDim)),
            ),
          ],
        ),
      ),
    );
  }
}

/// Reaction button that scales to 1.25 on hover; `--bg-hover` is undefined, so white@0.08 applies in both themes.
class _ReactBarBtn extends StatefulWidget {
  const _ReactBarBtn({required this.onTap, required this.child});
  final VoidCallback onTap;
  final Widget child;

  @override
  State<_ReactBarBtn> createState() => _ReactBarBtnState();
}

class _ReactBarBtnState extends State<_ReactBarBtn> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    return MouseRegion(
      onEnter: (_) => setState(() => _hover = true),
      onExit: (_) => setState(() => _hover = false),
      child: AnimatedScale(
        scale: _hover ? 1.25 : 1,
        duration: const Duration(milliseconds: 120),
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 120),
          decoration: BoxDecoration(
            color: _hover ? const Color(0x14FFFFFF) : Colors.transparent,
            borderRadius: BorderRadius.circular(8),
          ),
          child: InkWell(
            onTap: widget.onTap,
            borderRadius: BorderRadius.circular(8),
            child: Padding(
              padding: const EdgeInsets.all(4),
              child: widget.child,
            ),
          ),
        ),
      ),
    );
  }
}

class _ChatPanel extends ConsumerWidget {
  const _ChatPanel({
    required this.call,
    required this.controller,
    required this.onClose,
    required this.onSend,
    required this.onTyping,
    required this.onReact,
    required this.onMorePicker,
  });

  final CallState call;
  final TextEditingController controller;
  final VoidCallback onClose;
  final ValueChanged<String> onSend;
  final VoidCallback onTyping;
  final void Function(String mid, String emoji) onReact;
  final ValueChanged<String> onMorePicker;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = context.nym;
    final width = MediaQuery.of(context).size.width;
    final fullscreen = width <= 640;
    return Container(
      key: const ValueKey('callChatPanel'),
      width: fullscreen ? width : 320,
      constraints: BoxConstraints(maxWidth: width * 0.84),
      decoration: BoxDecoration(
        color: c.bgSecondary,
        border: Border(left: BorderSide(color: c.glassBorder)),
      ),
      child: Column(
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
            decoration: BoxDecoration(
              border: Border(bottom: BorderSide(color: c.glassBorder)),
            ),
            child: Row(
              children: [
                Text(tr('Chat'),
                    style: TextStyle(
                        color: c.textBright, fontWeight: FontWeight.w600)),
                const Spacer(),
                if (!DuoScope.railOf(context))
                  IconButton(
                    icon: Icon(Icons.close, size: 20, color: c.textDim),
                    onPressed: onClose,
                  ),
              ],
            ),
          ),
          Expanded(
            child: ListView.separated(
              // The gutter lives on each row so gold rows can pull their left border into it.
              padding: const EdgeInsets.symmetric(vertical: 12),
              itemCount: call.chatLog.length,
              separatorBuilder: (_, _) => const SizedBox(height: 8),
              itemBuilder: (ctx, i) => _ChatRow(
                msg: call.chatLog[i],
                isGroup: call.isGroup,
                onReact: onReact,
                onMorePicker: onMorePicker,
              ),
            ),
          ),
          if (call.typingPubkeys.isNotEmpty)
            _TypingLine(pubkeys: call.typingPubkeys),
          _InputRow(
            call: call,
            controller: controller,
            onSend: onSend,
            onTyping: onTyping,
          ),
        ],
      ),
    );
  }
}

/// Chat row: from-line, highlighted text, reactions, long-press quick-react, and self read receipt.
class _ChatRow extends ConsumerWidget {
  const _ChatRow({
    required this.msg,
    required this.isGroup,
    required this.onReact,
    required this.onMorePicker,
  });

  final CallChatMessage msg;
  final bool isGroup;
  final void Function(String mid, String emoji) onReact;
  final ValueChanged<String> onMorePicker;

  void _openQuickReact(BuildContext context, Rect anchor) {
    final recents =
        ProviderScope.containerOf(context).read(visibleRecentEmojisProvider);
    final canMenu = !msg.isSelf && msg.pubkey.isNotEmpty;
    showQuickReactPopup(
      context,
      anchorRect: anchor,
      emojis: quickReactEmojis(recents),
      onReact: (e) => onReact(msg.mid, e),
      onMore: () => onMorePicker(msg.mid),
      onMenu: canMenu ? () => showCallUserMenu(context, msg.pubkey) : null,
      menuLabel: tr('User options'),
    );
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = context.nym;
    var base = TextStyle(color: c.textBright, fontSize: 13.6, height: 1.3);

    // Carry the sender's style, supporter or gold aura onto the row; supporter wins over a style.
    var supporter = false;
    var auraGold = false;
    if (msg.pubkey.isNotEmpty) {
      final cosmetics = ref.watch(userCosmeticsProvider(msg.pubkey));
      supporter = cosmetics.supporter;
      auraGold = cosmetics.cosmetics.contains('cosmetic-aura-gold');
      final deco = supporter
          ? supporterStyleDecoration
          : messageStyleDecoration(cosmetics.styleId);
      if (deco != null) {
        base = base.copyWith(
          color: deco.textColor,
          shadows: deco.textShadows,
        );
      }
    }

    Widget row = Stack(
      children: [
        _buildRow(context, ref, c, base),
        Positioned(
          top: 0,
          right: 0,
          child: _ChatReactBtn(
            onTap: () {
              final box = context.findRenderObject() as RenderBox?;
              if (box == null || !box.hasSize) return;
              final offset = box.localToGlobal(Offset.zero);
              _openQuickReact(context, offset & box.size);
            },
          ),
        ),
      ],
    );

    // Supporter/gold rows get a 2px gold left rule inside the gutter; gold adds an inset ring and glow.
    const gold = Color(0xFFFFD700);
    if (auraGold) {
      row = Container(
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(8),
          boxShadow: const [
            BoxShadow(color: Color(0x26FFD700), blurRadius: 14),
          ],
        ),
        // Inset gold ring painted over the content.
        foregroundDecoration: BoxDecoration(
          borderRadius: BorderRadius.circular(8),
          border: Border.all(color: const Color(0x4DFFD700)),
        ),
        clipBehavior: Clip.antiAlias,
        child: Stack(
          children: [
            Positioned(
              left: 0,
              top: 0,
              bottom: 0,
              child: Container(width: 2, color: gold),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(8, 4, 6, 4),
              child: row,
            ),
          ],
        ),
      );
    } else if (supporter) {
      row = Container(
        padding: const EdgeInsets.only(left: 6),
        decoration: const BoxDecoration(
          border: Border(left: BorderSide(color: gold, width: 2)),
        ),
        child: row,
      );
    }

    // 14px gutter; gold-edged rows start 8px earlier.
    return Padding(
      padding:
          EdgeInsets.only(left: (supporter || auraGold) ? 6 : 14, right: 14),
      child: row,
    );
  }

  Widget _buildRow(
      BuildContext context, WidgetRef ref, NymColors c, TextStyle base) {
    // 500ms hold (cancelled past 10px drift) buzzes and opens quick-react at the press point.
    return RawGestureDetector(
      gestures: <Type, GestureRecognizerFactory>{
        _CallChatLongPressRecognizer:
            GestureRecognizerFactoryWithHandlers<_CallChatLongPressRecognizer>(
          () => _CallChatLongPressRecognizer(debugOwner: this),
          (r) => r
            ..onLongPressStart = (d) {
              Haptics.selection();
              _openQuickReact(
                  context,
                  Rect.fromCenter(
                      center: d.globalPosition, width: 0, height: 0));
            },
        ),
      },
      // Left-aligned log row; only the receipt is right-aligned, and right padding clears the react button.
      child: Padding(
        padding: const EdgeInsets.only(right: 28),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (msg.isSelf)
              Text(tr('You'),
                  style: TextStyle(
                      color: c.textDim,
                      fontSize: 12,
                      fontWeight: FontWeight.w600))
            else
              // From-line nym opens the user context menu.
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: () => showCallUserMenu(context, msg.pubkey),
                child: CallNym(
                  pubkey: msg.pubkey,
                  baseColor:
                      nickTint(context, ref, msg.pubkey) ?? c.primary,
                  baseStyle: const TextStyle(
                      fontSize: 12, fontWeight: FontWeight.w600),
                  badgeSize: 11,
                ),
              ),
            const SizedBox(height: 2),
            Text.rich(
              callChatTextSpans(context, msg.text, base, c.primary),
              textAlign: TextAlign.left,
            ),
            if (msg.reactions.isNotEmpty) ...[
              const SizedBox(height: 3),
              _ReactionBadges(msg: msg, onReact: onReact),
            ],
            // Self only: ✓/✓✓ in 1:1, reader avatars in groups.
            if (msg.isSelf) _Receipt(msg: msg, isGroup: isGroup),
          ],
        ),
      ),
    );
  }
}

/// Long-press that cancels past 10px drift before the 500ms deadline, tighter than kTouchSlop.
class _CallChatLongPressRecognizer extends LongPressGestureRecognizer {
  _CallChatLongPressRecognizer({super.debugOwner});

  static const double _moveThreshold = 10;

  Offset _downPosition = Offset.zero;
  Duration _downTime = Duration.zero;

  @override
  void addAllowedPointer(PointerDownEvent event) {
    super.addAllowedPointer(event);
    if (event.pointer == primaryPointer) {
      _downPosition = event.position;
      _downTime = event.timeStamp;
    }
  }

  @override
  void handleEvent(PointerEvent event) {
    if (event is PointerMoveEvent &&
        event.pointer == primaryPointer &&
        state == GestureRecognizerState.possible &&
        event.timeStamp - _downTime < (deadline ?? kLongPressTimeout) &&
        ((event.position.dx - _downPosition.dx).abs() > _moveThreshold ||
            (event.position.dy - _downPosition.dy).abs() > _moveThreshold)) {
      // Same rejection path the built-in pre-accept slop check takes.
      resolve(GestureDisposition.rejected);
      stopTrackingPointer(event.pointer);
      return;
    }
    super.handleEvent(event);
  }
}

/// 24x24 react button on each row, opening the same quick-react popup.
class _ChatReactBtn extends StatefulWidget {
  const _ChatReactBtn({required this.onTap});
  final VoidCallback onTap;

  @override
  State<_ChatReactBtn> createState() => _ChatReactBtnState();
}

class _ChatReactBtnState extends State<_ChatReactBtn> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return MouseRegion(
      onEnter: (_) => setState(() => _hover = true),
      onExit: (_) => setState(() => _hover = false),
      cursor: SystemMouseCursors.click,
      child: Opacity(
        opacity: _hover ? 1 : 0.65,
        child: GestureDetector(
          onTap: widget.onTap,
          child: Container(
            width: 24,
            height: 24,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: c.bgTertiary,
              border: Border.all(color: c.border),
              borderRadius: NymRadius.rxs,
            ),
            child: Text(
              '＋',
              style: TextStyle(
                color: _hover ? c.primary : c.textDim,
                fontSize: 14,
                height: 1,
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _ReactionBadges extends StatelessWidget {
  const _ReactionBadges({required this.msg, required this.onReact});
  final CallChatMessage msg;
  final void Function(String mid, String emoji) onReact;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final selfPk =
        ProviderScope.containerOf(context).read(appStateProvider).selfPubkey;
    final hidden =
        ProviderScope.containerOf(context).read(hiddenEmojiProvider);
    return Wrap(
      spacing: 4,
      runSpacing: 4,
      children: [
        for (final entry in msg.reactions.entries)
          if (entry.value.isNotEmpty && !hidden.token(entry.key))
            GestureDetector(
              onTap: () => onReact(msg.mid, entry.key),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                decoration: BoxDecoration(
                  color: entry.value.contains(selfPk)
                      ? c.primary.withValues(alpha: 0.22)
                      : c.bgTertiary,
                  border: Border.all(
                      color:
                          entry.value.contains(selfPk) ? c.primary : c.border),
                  borderRadius: BorderRadius.circular(10),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    // A whole-string custom `:shortcode:` renders as a 17.5px image.
                    InlineEmojiText(
                        text: entry.key,
                        style: const TextStyle(fontSize: 12.5),
                        emojiSize: 17.5,
                        wholeStringOnly: true,
                        emojiMargin: EdgeInsets.zero,
                        emojiBaselineDropEm: 0.2),
                    const SizedBox(width: 3),
                    Text('${entry.value.length}',
                        style: TextStyle(color: c.textDim, fontSize: 11.5)),
                  ],
                ),
              ),
            ),
      ],
    );
  }
}

class _Receipt extends ConsumerWidget {
  const _Receipt({required this.msg, required this.isGroup});
  final CallChatMessage msg;
  final bool isGroup;

  /// 500ms hold on the reader strip buzzes and opens "Seen by" above the call overlay.
  void _showSeenBy(BuildContext context, WidgetRef ref) {
    if (msg.readers.isEmpty) return;
    final users = ref.read(usersProvider);
    final selfPk = ref.read(appStateProvider).selfPubkey;
    final box = context.findRenderObject() as RenderBox?;
    final anchor = (box != null && box.hasSize)
        ? box.localToGlobal(Offset.zero) & box.size
        : Rect.zero;
    showReactorsModal(
      context,
      anchorRect: anchor,
      emoji: '',
      title: tr(
          'Seen by {count}', {'count': abbreviateNumber(msg.readers.length)}),
      reactors: [
        for (final e in msg.readers.entries)
          ReactorEntry(
            pubkey: e.key,
            nym: pickDisplayNym(users[e.key]?.nym, e.value),
            suffix: getPubkeySuffix(e.key),
            isYou: e.key == selfPk,
            imageUrl: users[e.key]?.profile?.picture,
          ),
      ],
      // The modal closes, then opens the full (not profile-only) context menu.
      onTapReactor: (r) => ContextMenuPanel.show(
        context,
        target: CtxTarget(pubkey: r.pubkey, nym: r.nym, isSelf: r.isYou),
      ),
    );
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = context.nym;
    if (isGroup) {
      // Up to 3 overlapping reader avatars plus a `+N` badge; empty until read.
      if (msg.readers.isEmpty) return const SizedBox.shrink();
      const maxVisible = 3;
      final entries = msg.readers.entries.toList();
      final visible = entries.take(maxVisible).toList();
      final overflow = entries.length - visible.length;
      final users = ref.watch(usersProvider);
      return Align(
        alignment: Alignment.centerRight,
        child: GestureDetector(
          onLongPress: () {
            Haptics.selection();
            _showSeenBy(context, ref);
          },
          child: Padding(
            padding: const EdgeInsets.only(top: 3, right: 4),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                for (var i = 0; i < visible.length; i++)
                  Transform.translate(
                    offset: Offset(i == 0 ? 0 : -5.0 * i, 0),
                    child: Container(
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        border: Border.all(color: c.avatarRing, width: 1.5),
                      ),
                      child: Opacity(
                        opacity: 0.85,
                        child: NymAvatar(
                          seed: visible[i].key,
                          size: 14,
                          imageUrl: users[visible[i].key]?.profile?.picture,
                        ),
                      ),
                    ),
                  ),
                if (overflow > 0)
                  Padding(
                    padding: const EdgeInsets.only(left: 3),
                    child: Text(
                      '+${abbreviateNumber(overflow)}',
                      style: TextStyle(
                          color: c.textDim, fontSize: 9, height: 14 / 9),
                    ),
                  ),
              ],
            ),
          ),
        ),
      );
    }
    final read =
        msg.delivery == CallChatDelivery.read || msg.readers.isNotEmpty;
    return Align(
      alignment: Alignment.centerRight,
      child: Padding(
        padding: const EdgeInsets.only(top: 2),
        child: Icon(
          read ? Icons.done_all : Icons.done,
          size: 13,
          color: read ? c.primary : c.textDim,
        ),
      ),
    );
  }
}

class _TypingLine extends StatelessWidget {
  const _TypingLine({required this.pubkeys});
  final List<String> pubkeys;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final style = TextStyle(
        color: c.textDim, fontSize: 11.5, fontStyle: FontStyle.italic);
    // Bound each nym so its Flexible has finite width inside the Wrap.
    Widget nym(String pk) => ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 140),
          child: CallNym(
            pubkey: pk,
            baseColor: c.textDim,
            baseStyle: style,
            badgeSize: 11,
          ),
        );

    final List<Widget> parts;
    if (pubkeys.length == 1) {
      parts = [nym(pubkeys[0]), Text(tr(' is typing'), style: style)];
    } else if (pubkeys.length == 2) {
      parts = [
        nym(pubkeys[0]),
        Text(tr(' and '), style: style),
        nym(pubkeys[1]),
        Text(tr(' are typing'), style: style),
      ];
    } else {
      parts = [
        Text(tr('{n} people are typing', {'n': pubkeys.length}), style: style)
      ];
    }
    return Padding(
      padding: const EdgeInsets.fromLTRB(14, 2, 14, 4),
      child: Wrap(
        crossAxisAlignment: WrapCrossAlignment.center,
        spacing: 3,
        children: parts,
      ),
    );
  }
}

class _InputRow extends ConsumerStatefulWidget {
  const _InputRow({
    required this.call,
    required this.controller,
    required this.onSend,
    required this.onTyping,
  });
  final CallState call;
  final TextEditingController controller;
  final ValueChanged<String> onSend;
  final VoidCallback onTyping;

  @override
  ConsumerState<_InputRow> createState() => _InputRowState();
}

class _InputRowState extends ConsumerState<_InputRow> {
  /// Active mention matches (pubkeys).
  List<String> _mentionMatches = const [];

  /// Keyboard-selected match; first on open, arrows wrap.
  int _mentionIndex = 0;

  /// While open, arrows move the selection, Escape closes, Enter/Tab complete.
  KeyEventResult _onMentionKey(FocusNode node, KeyEvent event) {
    if (_mentionMatches.isEmpty || event is KeyUpEvent) {
      return KeyEventResult.ignored;
    }
    final key = event.logicalKey;
    if (key == LogicalKeyboardKey.arrowDown) {
      _navigateMention(1);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.arrowUp) {
      _navigateMention(-1);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.escape) {
      setState(() => _mentionMatches = const []);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.enter ||
        key == LogicalKeyboardKey.numpadEnter ||
        key == LogicalKeyboardKey.tab) {
      _insertMention(
          _mentionMatches[_mentionIndex.clamp(0, _mentionMatches.length - 1)]);
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  /// Step with wrap-around.
  void _navigateMention(int direction) {
    if (_mentionMatches.isEmpty) return;
    var idx = _mentionIndex + direction;
    if (idx < 0) idx = _mentionMatches.length - 1;
    if (idx >= _mentionMatches.length) idx = 0;
    setState(() => _mentionIndex = idx);
  }

  void _onChanged(String value) {
    final sel = widget.controller.selection.baseOffset;
    final cursor = sel < 0 ? value.length : sel;
    final before = value.substring(0, cursor.clamp(0, value.length));
    final m = RegExp(r'(?:^|\s)@([^\s@]*)$').firstMatch(before);
    if (m != null) {
      _updateMentions(m.group(1) ?? '');
    } else if (_mentionMatches.isNotEmpty) {
      setState(() => _mentionMatches = const []);
    }
    if (value.trim().isNotEmpty) widget.onTyping();
  }

  void _updateMentions(String search) {
    final s = search.toLowerCase();
    final app = ref.read(appStateProvider);
    final users = ref.read(usersProvider);
    final searchable = <String, String>{};
    final matches = callMentionCandidates(
            app, widget.call.participants.map((p) => p.pubkey))
        .where((pk) {
      final base = stripPubkeySuffix(users[pk]?.nym ?? pk);
      final sfx = getPubkeySuffix(pk);
      final key = '$base#$sfx'.toLowerCase();
      searchable[pk] = key;
      return key.contains(s);
    }).toList()
      ..sort((a, b) => searchable[a]!.compareTo(searchable[b]!));
    setState(() {
      _mentionMatches = matches.take(8).toList();
      // Re-select the first item on every refresh.
      _mentionIndex = 0;
    });
  }

  void _insertMention(String pubkey) {
    final users = ref.read(usersProvider);
    final base = stripPubkeySuffix(users[pubkey]?.nym ?? pubkey);
    final value = widget.controller.text;
    final sel = widget.controller.selection.baseOffset;
    final cursor = sel < 0 ? value.length : sel;
    final fit = insertNickMention(value, cursor, base, pubkey);
    if (fit == null) {
      setState(() => _mentionMatches = const []);
      return;
    }
    widget.controller.value = TextEditingValue(
      text: fit.value,
      selection: TextSelection.collapsed(offset: fit.caret),
    );
    setState(() => _mentionMatches = const []);
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final incog = ref.watch(incognitoFieldFlagsProvider);
    return Stack(
      clipBehavior: Clip.none,
      children: [
        Container(
          decoration: BoxDecoration(
            border: Border(top: BorderSide(color: c.border)),
          ),
          padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
          child: Row(
            children: [
              Expanded(
                child: Focus(
                  onKeyEvent: _onMentionKey,
                  child: TextField(
                    controller: widget.controller,
                    textCapitalization: TextCapitalization.sentences,
                    enableIMEPersonalizedLearning: incog.imeLearning,
                    autocorrect: incog.autocorrect,
                    enableSuggestions: incog.suggestions,
                    style: TextStyle(color: c.inputText, fontSize: 14),
                    minLines: 1,
                    maxLines: 4,
                    onChanged: _onChanged,
                    decoration: NymField.decoration(c,
                        hint: tr('Message'),
                        fontSize: 14,
                        radius: BorderRadius.circular(10),
                        contentPadding: const EdgeInsets.symmetric(
                            horizontal: 10, vertical: 8)),
                    onSubmitted: (t) {
                      // A mention pick completes the mention instead of sending.
                      if (_mentionMatches.isNotEmpty) {
                        _insertMention(_mentionMatches[_mentionIndex.clamp(
                            0, _mentionMatches.length - 1)]);
                        return;
                      }
                      if (t.trim().isNotEmpty) widget.onSend(t);
                    },
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Material(
                color: c.primary,
                borderRadius: BorderRadius.circular(10),
                child: InkWell(
                  borderRadius: BorderRadius.circular(10),
                  onTap: () {
                    final t = widget.controller.text;
                    if (t.trim().isNotEmpty) widget.onSend(t);
                  },
                  child: SizedBox(
                    width: 40,
                    height: 40,
                    child: Center(
                      child: NymSvgIcon(NymIcons.send, color: c.bg, size: 18),
                    ),
                  ),
                ),
              ),
            ],
          ),
        ),
        if (_mentionMatches.isNotEmpty)
          Positioned(
            left: 12,
            right: 12,
            bottom: 60,
            child: _MentionAutocomplete(
              pubkeys: _mentionMatches,
              selected: _mentionIndex,
              onPick: _insertMention,
            ),
          ),
      ],
    );
  }
}

class _MentionAutocomplete extends StatefulWidget {
  const _MentionAutocomplete({
    required this.pubkeys,
    required this.selected,
    required this.onPick,
  });
  final List<String> pubkeys;

  final int selected;
  final ValueChanged<String> onPick;

  @override
  State<_MentionAutocomplete> createState() => _MentionAutocompleteState();
}

class _MentionAutocompleteState extends State<_MentionAutocomplete> {
  /// Fixed row extent so keyboard selection scrolls into view with plain offset math.
  static const double _itemExtent = 36;

  final _scroll = ScrollController();

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  @override
  void didUpdateWidget(_MentionAutocomplete old) {
    super.didUpdateWidget(old);
    if (old.selected != widget.selected) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _ensureVisible());
    }
  }

  void _ensureVisible() {
    if (!mounted || !_scroll.hasClients) return;
    final top = widget.selected * _itemExtent;
    final bottom = top + _itemExtent - _scroll.position.viewportDimension;
    if (_scroll.offset > top) {
      _scroll.jumpTo(top);
    } else if (_scroll.offset < bottom) {
      _scroll.jumpTo(bottom);
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return Material(
      color: Colors.transparent,
      child: Container(
        constraints: const BoxConstraints(maxHeight: 200),
        decoration: BoxDecoration(
          color: c.bgSecondary,
          border: Border.all(color: c.border),
          borderRadius: BorderRadius.circular(10),
          boxShadow: const [
            BoxShadow(
                color: Color(0x59000000),
                blurRadius: 16,
                offset: Offset(0, -4)),
          ],
        ),
        clipBehavior: Clip.antiAlias,
        child: ListView(
          controller: _scroll,
          shrinkWrap: true,
          padding: EdgeInsets.zero,
          itemExtent: _itemExtent,
          children: [
            for (var i = 0; i < widget.pubkeys.length; i++)
              InkWell(
                onTap: () => widget.onPick(widget.pubkeys[i]),
                hoverColor: c.bgTertiary,
                child: Container(
                  color: i == widget.selected ? c.bgTertiary : null,
                  padding:
                      const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                  child: Row(
                    children: [
                      Consumer(
                        builder: (context, ref, _) => NymAvatar(
                          seed: widget.pubkeys[i],
                          size: 22,
                          ring: c.avatarRing,
                          ringId:
                              ref.watch(ringPeekProvider(widget.pubkeys[i])),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Flexible(
                        child: DefaultTextStyle(
                          style: TextStyle(
                              color: c.textBright,
                              fontSize: 14,
                              fontWeight: FontWeight.w600),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Text('@', style: TextStyle(color: c.textBright)),
                              Flexible(
                                child: CallNym(
                                  pubkey: widget.pubkeys[i],
                                  baseColor: c.textBright,
                                  baseStyle: const TextStyle(
                                      fontSize: 14,
                                      fontWeight: FontWeight.w600),
                                  badgeSize: 12,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _PresenterMenu extends ConsumerWidget {
  const _PresenterMenu({
    required this.call,
    required this.selfPubkey,
    required this.onToggleRestrict,
    required this.onAssign,
  });

  final CallState call;
  final String selfPubkey;
  final VoidCallback onToggleRestrict;

  /// Assign a presenter, or null to clear.
  final ValueChanged<String?> onAssign;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = context.nym;
    final users = ref.watch(usersProvider);
    final app = ref.watch(appStateProvider);
    final members = <String>[
      selfPubkey,
      ...call.participants.map((p) => p.pubkey),
    ];
    final requests = call.presentRequests.where(members.contains).toList();

    String nameOf(String pk) =>
        pk == selfPubkey ? tr('You') : callPersonLabel(app, users, pk);

    String? keyOf(String pk) => pk == selfPubkey ||
            app.personMaskLabel(pk).isNotEmpty ||
            users[pk] == null
        ? null
        : pk;

    return Material(
      color: Colors.transparent,
      child: Container(
        width: 280,
        constraints: BoxConstraints(
          maxWidth: MediaQuery.of(context).size.width - 32,
          maxHeight: MediaQuery.of(context).size.height * 0.5,
        ),
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: c.bgTertiary,
          border: Border.all(color: c.border),
          borderRadius: BorderRadius.circular(14),
          boxShadow: const [
            BoxShadow(
                color: Color(0x66000000), blurRadius: 30, offset: Offset(0, 8)),
          ],
        ),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              SettingsToggleRow(
                key: const ValueKey('panel-shareRestricted'),
                label: tr('Only the presenter can share'),
                value: call.shareRestricted,
                spacing: 8,
                onChanged: (_) => onToggleRestrict(),
              ),
              if (requests.isNotEmpty) ...[
                _Head(text: tr('Requests')),
                for (final pk in requests)
                  _PresenterRow(
                    name: nameOf(pk),
                    pubkey: keyOf(pk),
                    isPresenter: call.presenter == pk,
                    actionLabel: tr('Approve'),
                    onAction: () => onAssign(pk),
                    onClear: () => onAssign(null),
                  ),
              ],
              _Head(text: tr('Participants')),
              for (final pk in members)
                _PresenterRow(
                  name: nameOf(pk),
                  pubkey: keyOf(pk),
                  note: call.presenter == pk ? tr(' · presenter') : '',
                  isPresenter: call.presenter == pk,
                  actionLabel: tr('Make presenter'),
                  onAction: () => onAssign(pk),
                  onClear: () => onAssign(null),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class _Head extends StatelessWidget {
  const _Head({required this.text});
  final String text;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return Padding(
      padding: const EdgeInsets.only(top: 10, bottom: 4),
      child: Text(
        text.toUpperCase(),
        style: TextStyle(
          color: c.textDim,
          fontSize: 11,
          letterSpacing: 0.5,
          fontWeight: FontWeight.w600,
        ),
      ),
    );
  }
}

class _PresenterRow extends StatelessWidget {
  const _PresenterRow({
    required this.name,
    this.pubkey,
    this.note = '',
    required this.isPresenter,
    required this.actionLabel,
    required this.onAction,
    required this.onClear,
  });

  final String name;
  final String? pubkey;
  final String note;
  final bool isPresenter;
  final String actionLabel;
  final VoidCallback onAction;
  final VoidCallback onClear;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Row(
        children: [
          Expanded(
            child: Row(children: [
              Flexible(
                child: pubkey == null
                    ? Text(name,
                        style: TextStyle(color: c.textBright, fontSize: 14),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis)
                    : NymLabel(name,
                        pubkey: pubkey,
                        style: TextStyle(color: c.textBright, fontSize: 14)),
              ),
              if (note.isNotEmpty)
                Text(note,
                    style: TextStyle(color: c.textBright, fontSize: 14),
                    maxLines: 1),
            ]),
          ),
          const SizedBox(width: 8),
          if (isPresenter)
            _PresenterAction(
                label: tr('Clear'), color: c.danger, onTap: onClear)
          else
            _PresenterAction(
                label: actionLabel, color: c.primary, onTap: onAction),
        ],
      ),
    );
  }
}

class _PresenterAction extends StatelessWidget {
  const _PresenterAction(
      {required this.label, required this.color, required this.onTap});
  final String label;
  final Color color;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(8),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3),
        decoration: BoxDecoration(
          border: Border.all(color: color),
          borderRadius: BorderRadius.circular(8),
        ),
        child: Text(label, style: TextStyle(color: color, fontSize: 12)),
      ),
    );
  }
}

class _SwitchCamButton extends StatefulWidget {
  const _SwitchCamButton({
    required this.disabled,
    required this.facingMode,
    required this.onTap,
  });
  final bool disabled;
  final String facingMode;
  final VoidCallback onTap;

  @override
  State<_SwitchCamButton> createState() => _SwitchCamButtonState();
}

class _SwitchCamButtonState extends State<_SwitchCamButton> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return NymTooltip(
      message: widget.facingMode == 'environment'
          ? tr('Switch to front camera')
          : tr('Switch to rear camera'),
      // Hover scales to 1.08 unless disabled.
      child: MouseRegion(
        onEnter: (_) => setState(() => _hover = true),
        onExit: (_) => setState(() => _hover = false),
        child: AnimatedScale(
          scale: _hover && !widget.disabled ? 1.08 : 1,
          duration: const Duration(milliseconds: 150),
          child: Opacity(
            opacity: widget.disabled ? 0.5 : 1,
            child: Material(
              color: const Color(0x990F0F16),
              shape: CircleBorder(side: BorderSide(color: c.border)),
              child: InkWell(
                customBorder: const CircleBorder(),
                onTap: widget.disabled ? null : widget.onTap,
                child: SizedBox(
                  width: 42,
                  height: 42,
                  child: Center(
                    child: NymSvgIcon(NymIcons.callSwitchCam,
                        color: c.textBright, size: 20),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _Controls extends StatelessWidget {
  const _Controls({
    required this.call,
    required this.chatOpen,
    required this.reactionsOpen,
    required this.presenterOpen,
    required this.onMute,
    required this.onCamera,
    required this.onSpeaker,
    required this.onShare,
    required this.onReact,
    required this.onPresenter,
    required this.onChat,
    required this.onEnd,
  });

  final CallState call;
  final bool chatOpen;
  final bool reactionsOpen;
  final bool presenterOpen;
  final VoidCallback onMute;
  final VoidCallback onCamera;
  final VoidCallback onSpeaker;
  final VoidCallback onShare;
  final VoidCallback onReact;
  final VoidCallback onPresenter;
  final VoidCallback onChat;
  final VoidCallback onEnd;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    // Transparent; the overlay's SafeArea already consumes the bottom inset.
    return Container(
      padding: const EdgeInsets.all(16),
      child: Wrap(
        alignment: WrapAlignment.center,
        spacing: 20,
        runSpacing: 10,
        children: [
          _CtrlBtn(
            // Same glyph turns red when muted.
            svg: NymIcons.callMic,
            active: call.muted,
            tooltip:
                call.muted ? tr('Unmute microphone') : tr('Mute microphone'),
            label: tr('Mute'),
            onTap: onMute,
          ),
          if (call.isActiveCall)
            _CtrlBtn(
              key: const ValueKey('callCameraBtn'),
              svg: NymIcons.video,
              active: call.hasCamera && call.cameraOff,
              tooltip:
                  call.cameraOff ? tr('Turn on camera') : tr('Turn off camera'),
              label: tr('Camera'),
              onTap: onCamera,
            ),
          if (call.canRouteAudio)
            _CtrlBtn(
              key: const ValueKey('callSpeakerBtn'),
              svg: call.headset && !call.speakerOn
                  ? NymIcons.callHeadset
                  : NymIcons.callSpeaker,
              selected: call.speakerOn,
              tooltip: call.speakerOn
                  ? tr('Turn off speaker')
                  : tr('Turn on speaker'),
              label: tr('Speaker'),
              onTap: onSpeaker,
            ),
          _CtrlBtn(
            svg: NymIcons.callScreenShare,
            active: call.sharing,
            // Primary outline when we can't share.
            requestMode: !call.sharing && !call.canShareScreen,
            tooltip: call.sharing
                ? tr('Stop sharing screen')
                : (call.canShareScreen
                    ? tr('Share screen')
                    : tr('Request to present')),
            label: tr('Share'),
            onTap: onShare,
          ),
          // Mods only; badge shows pending requests.
          if (call.isMod)
            _CtrlBtn(
              svg: NymIcons.callPresenter,
              active: presenterOpen,
              tooltip: tr('Presenter controls'),
              label: tr('Presenter'),
              badge: call.presentRequests.length,
              onTap: onPresenter,
            ),
          _CtrlBtn(
            svg: NymIcons.callReact,
            active: reactionsOpen,
            tooltip: tr('React'),
            label: tr('React'),
            onTap: onReact,
          ),
          _CtrlBtn(
            svg: NymIcons.callChat,
            active: chatOpen,
            tooltip: tr('Chat'),
            label: tr('Chat'),
            badge: call.chatUnread,
            onTap: onChat,
          ),
          _CtrlBtn(
            // Phone glyph rotated 135° on a danger background.
            svg: NymIcons.phone,
            rotation: 0.375,
            tooltip: tr('End call'),
            label: tr('Leave'),
            background: c.danger,
            foreground: Colors.white,
            onTap: onEnd,
          ),
        ],
      ),
    );
  }
}

class _CtrlBtn extends StatefulWidget {
  const _CtrlBtn({
    super.key,
    required this.svg,
    required this.tooltip,
    required this.onTap,
    this.label = '',
    this.active = false,
    this.selected = false,
    this.requestMode = false,
    this.badge = 0,
    this.background,
    this.foreground,
    this.rotation = 0,
  });

  final String svg;
  final String tooltip;
  final String label;
  final VoidCallback onTap;
  final bool active;
  final bool selected;
  final bool requestMode;
  final int badge;
  final Color? background;
  final Color? foreground;

  /// Glyph rotation in turns (0.375 = 135°).
  final double rotation;

  @override
  State<_CtrlBtn> createState() => _CtrlBtnState();
}

class _CtrlBtnState extends State<_CtrlBtn> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final bg = widget.background ??
        (widget.active
            ? c.danger
            : (widget.selected ? c.textBright : c.bgTertiary));
    final fg = widget.foreground ??
        (widget.active
            ? Colors.white
            : (widget.selected ? c.bgTertiary : c.textBright));
    final borderColor = widget.requestMode ? c.primary : c.border;
    final iconColor = widget.requestMode ? c.primary : fg;
    final showLabel = widget.label.isNotEmpty &&
        MediaQuery.sizeOf(context).width >= kCallLabelMin;
    final button = _button(c, bg, borderColor, iconColor);
    return NymTooltip(
      message: widget.tooltip,
      child: showLabel
          ? Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                button,
                const SizedBox(height: NymSpace.s1),
                Text(
                  widget.label,
                  key: ValueKey('callLabel-${widget.label}'),
                  style: TextStyle(color: c.textBright, fontSize: NymType.xs),
                ),
              ],
            )
          : button,
    );
  }

  Widget _button(NymColors c, Color bg, Color borderColor, Color iconColor) {
    return MouseRegion(
        onEnter: (_) => setState(() => _hover = true),
        onExit: (_) => setState(() => _hover = false),
        child: AnimatedScale(
          scale: _hover ? 1.08 : 1,
          duration: const Duration(milliseconds: 150),
          child: Stack(
            clipBehavior: Clip.none,
            children: [
              Material(
                color: bg,
                shape: CircleBorder(side: BorderSide(color: borderColor)),
                child: InkWell(
                  customBorder: const CircleBorder(),
                  onTap: widget.onTap,
                  child: SizedBox(
                    width: 54,
                    height: 54,
                    child: Center(
                      child: widget.rotation == 0
                          ? NymSvgIcon(widget.svg, color: iconColor, size: 22)
                          : Transform.rotate(
                              angle: widget.rotation * 2 * math.pi,
                              child: NymSvgIcon(widget.svg,
                                  color: iconColor, size: 22),
                            ),
                    ),
                  ),
                ),
              ),
              if (widget.badge > 0)
                Positioned(
                  right: -2,
                  top: -2,
                  child: Container(
                    padding: const EdgeInsets.all(4),
                    decoration:
                        BoxDecoration(color: c.danger, shape: BoxShape.circle),
                    constraints:
                        const BoxConstraints(minWidth: 18, minHeight: 18),
                    child: Text(
                      widget.badge > 9 ? '9+' : '${widget.badge}',
                      textAlign: TextAlign.center,
                      style: const TextStyle(color: Colors.white, fontSize: 10),
                    ),
                  ),
                ),
            ],
          ),
        ),
    );
  }
}
