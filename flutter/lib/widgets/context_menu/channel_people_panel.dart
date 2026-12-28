import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../core/utils/nym_utils.dart';
import '../../features/autocomplete/autocomplete_queries.dart'
    show geohashLocationLabel;
import '../../features/channels/channel_share.dart';
import '../../features/channels/geohash_place_cache.dart';
import '../../features/globe/geohash_explorer.dart';
import '../../features/i18n/i18n.dart';
import '../../features/layout/info_dock.dart';
import '../../features/layout/layout_model.dart';
import '../../features/presence/nyms_online.dart';
import '../../models/channel.dart';
import '../../models/user.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../../state/settings_provider.dart';
import '../chat/message_row.dart' show abbreviateNumber;
import '../common/nym_sheet.dart';
import '../nym_icons.dart';
import '../sidebar/sidebar.dart' show SidebarViewMoreButton;
import '../sidebar/user_list_item.dart';
import 'context_menu_actions.dart';
import 'context_menu_panel.dart';
import 'group_context_menu_panel.dart' show CtxActionRow;
import 'menu_layer.dart';

class ChannelPeoplePanel extends ConsumerStatefulWidget {
  const ChannelPeoplePanel({
    super.key,
    required this.channelKey,
    required this.animation,
    required this.onClose,
    this.onDismiss,
    this.docked = false,
    this.sheet = false,
  });

  final String channelKey;
  final Animation<double> animation;
  final VoidCallback onClose;
  final VoidCallback? onDismiss;
  final bool docked;
  final bool sheet;

  static const String _back = 'channel:';
  static const int pageSize = 60;

  static String backTargetFor(String channelKey) => '$_back$channelKey';

  static String? keyFromBackTarget(String target) =>
      target.startsWith(_back) ? target.substring(_back.length) : null;

  static Future<void> show(BuildContext context, String channelKey) {
    if (InfoDock.tryDock(context, DockedInfo.channel(channelKey))) {
      return Future<void>.value();
    }
    if (useNymSheet(context)) {
      return showNymBottomSheet<void>(
        context,
        expandable: true,
        (ctx) => ChannelPeoplePanel(
          channelKey: channelKey,
          animation: kAlwaysCompleteAnimation,
          sheet: true,
          onClose: () => closeMenuRoute(ctx),
        ),
      );
    }
    return showGeneralDialog<void>(
      context: context,
      barrierDismissible: true,
      barrierLabel: tr('People in this channel'),
      barrierColor: const Color(0x99000000),
      transitionDuration: const Duration(milliseconds: 150),
      pageBuilder: (ctx, anim, _) => const SizedBox.shrink(),
      transitionBuilder: (ctx, anim, _, _) => Align(
        alignment: Alignment.centerRight,
        child: ChannelPeoplePanel(
          channelKey: channelKey,
          animation: anim,
          onClose: () => closeMenuRoute(ctx),
        ),
      ),
    );
  }

  @override
  ConsumerState<ChannelPeoplePanel> createState() => _ChannelPeoplePanelState();
}

class _ChannelPeoplePanelState extends ConsumerState<ChannelPeoplePanel> {
  final Map<String, int> _shown = {};

  int get _now => DateTime.now().millisecondsSinceEpoch;

  @override
  void initState() {
    super.initState();
    final gh = _geohash;
    if (gh.isEmpty) return;
    final cache = ref.read(geohashPlaceCacheProvider);
    if (cache.cached(gh) == null) {
      cache.resolve(gh).then((place) {
        if (mounted && place.isNotEmpty) setState(() {});
      });
    }
  }

  ChannelEntry get _entry => ref.read(appStateProvider).channels.firstWhere(
        (c) => c.key == widget.channelKey,
        orElse: () => ChannelEntry(channel: widget.channelKey),
      );

  String get _geohash => _entry.geohashKey.toLowerCase();

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final notifier = ref.read(appStateProvider.notifier);
    ref.watch(appStateProvider.select((s) {
      final now = _now;
      return Object.hashAll([
        s.pinnedChannels.contains(widget.channelKey),
        for (final u in notifier.channelOnlinePeople(widget.channelKey,
            nowMs: now, from: s))
          Object.hash(u.pubkey, u.nym, nymStatus(u, now), s.isFriend(u.pubkey),
              u.profile?.picture),
      ]);
    }));
    final textSize =
        ref.watch(settingsProvider.select((s) => s.textSize)).toDouble();
    final body = _content(c, ref.read(appStateProvider), textSize);

    if (widget.sheet) {
      return Semantics(
        container: true,
        label: tr('People in this channel'),
        child: Material(
          key: const ValueKey('channelPeopleSheet'),
          type: MaterialType.transparency,
          child: SafeArea(child: body),
        ),
      );
    }

    final screenW = MediaQuery.sizeOf(context).width;
    final panelW = widget.docked
        ? kDockWidth.toDouble()
        : (screenW * 0.85).clamp(0.0, 320.0);

    return SlideTransition(
      position: Tween<Offset>(begin: const Offset(1, 0), end: Offset.zero)
          .animate(
              CurvedAnimation(parent: widget.animation, curve: Curves.linear)),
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
              Material(
                type: MaterialType.transparency,
                child: SafeArea(child: body),
              ),
              Positioned(
                top: MediaQuery.of(context).padding.top + 14,
                right: 14,
                child:
                    CtxCloseButton(onTap: widget.onDismiss ?? widget.onClose),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _content(NymColors c, AppState s, double textSize) {
    final now = _now;
    final people = ref
        .read(appStateProvider.notifier)
        .channelOnlinePeople(widget.channelKey, nowMs: now, from: s)
        .toList()
      ..sort((a, b) => compareNymsListRows(a, b, now));
    final friends = <User>[];
    final online = <User>[];
    final away = <User>[];
    for (final u in people) {
      if (s.isFriend(u.pubkey)) {
        friends.add(u);
      } else if (nymStatus(u, now) == UserStatus.away) {
        away.add(u);
      } else {
        online.add(u);
      }
    }
    final sections = [
      ('friends', 'Friends', friends),
      ('online', 'Online', online),
      ('away', 'Away', away),
    ].where((x) => x.$3.isNotEmpty);

    return SingleChildScrollView(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _header(c, people.length),
          Container(
            padding: const EdgeInsets.all(6),
            decoration:
                BoxDecoration(border: Border(top: BorderSide(color: c.hairline))),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: _actions(c, s),
            ),
          ),
          if (people.every((u) => u.pubkey == s.selfPubkey))
            Container(
              key: const ValueKey('channelPeopleNone'),
              padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
              decoration: BoxDecoration(
                  border: Border(top: BorderSide(color: c.hairline))),
              child: Text(tr('No one else is here right now'),
                  style: TextStyle(color: c.textDim, fontSize: 13)),
            ),
          for (final (i, (key, title, list)) in sections.indexed)
            ..._section(c, key, title, list, textSize, first: i == 0),
          const SizedBox(height: 8),
        ],
      ),
    );
  }

  Widget _header(NymColors c, int total) {
    final geo = _geohash;
    final place = geo.isEmpty
        ? tr('Public channel')
        : (ref.read(geohashPlaceCacheProvider).cached(geo) ??
            geohashLocationLabel(geo));
    final count = abbreviateNumber(total);
    final dim = TextStyle(color: c.textDim, fontSize: 12);
    return Padding(
      padding: const EdgeInsets.fromLTRB(14, 16, 14, 14),
      child: Column(
        children: [
          Container(
            width: 64,
            height: 64,
            alignment: Alignment.center,
            decoration:
                BoxDecoration(shape: BoxShape.circle, color: c.primaryA(0.12)),
            child: NymSvgIcon(channelGlyphSvg(geohash: geo.isNotEmpty),
                size: 32, color: c.primary),
          ),
          const SizedBox(height: 10),
          Text(
            '#${geo.isNotEmpty ? _entry.geohashKey : _entry.channel}',
            key: const ValueKey('channelPeopleName'),
            textAlign: TextAlign.center,
            style: TextStyle(
              color: c.primary,
              fontSize: 15,
              fontWeight: FontWeight.w600,
            ),
          ),
          const SizedBox(height: 4),
          Text(place, textAlign: TextAlign.center, style: dim),
          const SizedBox(height: 4),
          Text(
            total == 1
                ? tr('{count} online nym', {'count': count})
                : tr('{count} online nyms', {'count': count}),
            key: const ValueKey('channelPeopleCount'),
            textAlign: TextAlign.center,
            style: dim,
          ),
        ],
      ),
    );
  }

  List<Widget> _actions(NymColors c, AppState s) {
    final geo = _geohash;
    final pinned = s.pinnedChannels.contains(widget.channelKey);
    return [
      if (widget.channelKey != kDefaultChannel)
        CtxActionRow(
          key: const ValueKey('channelPeopleFavorite'),
          svg: pinned ? NymIcons.starFilled : NymIcons.starOutline,
          label: pinned ? tr('Unfavorite channel') : tr('Favorite channel'),
          color: pinned ? c.primary : c.text,
          touchMin: true,
          onTap: () =>
              ref.read(nostrControllerProvider).togglePin(widget.channelKey),
        ),
      CtxActionRow(
        key: const ValueKey('channelPeopleShare'),
        svg: NymIcons.shareNodes,
        label: tr('Share channel'),
        color: c.text,
        touchMin: true,
        onTap: () => _afterClose(
            (root) => ShareChannelModal.open(root, widget.channelKey)),
      ),
      if (geo.isNotEmpty)
        CtxActionRow(
          key: const ValueKey('channelPeopleExplorer'),
          svg: NymIcons.globe,
          label: tr('Open in explorer'),
          color: c.text,
          touchMin: true,
          onTap: () {
            final controller = ref.read(nostrControllerProvider);
            _afterClose((root) async {
              final gh = await Navigator.of(root)
                  .push<String>(GeohashExplorer.route(focusGeohash: geo));
              if (gh == null || gh.isEmpty) return;
              controller.switchChannel(gh, geohash: gh);
            });
          },
        ),
    ];
  }

  List<Widget> _section(NymColors c, String key, String title, List<User> all,
      double textSize,
      {required bool first}) {
    final limit = _shown[key] ?? ChannelPeoplePanel.pageSize;
    return [
      Container(
        key: ValueKey('channelPeople-$key'),
        padding: const EdgeInsets.fromLTRB(
            NymSpace.s4, NymSpace.s3, NymSpace.s4, NymSpace.s1),
        decoration: first
            ? BoxDecoration(border: Border(top: BorderSide(color: c.hairline)))
            : null,
        child: Text(
          '${tr(title)} · ${all.length}'.toUpperCase(),
          style: TextStyle(
            color: c.textDim,
            fontSize: NymType.xs,
            fontWeight: FontWeight.w600,
            letterSpacing: 0.44,
          ),
        ),
      ),
      for (final u in all.take(limit))
        UserListItem(
          key: ValueKey('channelPerson-${u.pubkey}'),
          user: u,
          textSize: textSize,
          onTap: () => _openPerson(u),
          onMenu: () => _openPerson(u),
          showYou: true,
        ),
      if (all.length > limit)
        SidebarViewMoreButton(
          key: ValueKey('channelPeopleMore-$key'),
          more: all.length - limit,
          minHeight: 32,
          onTap: () => setState(
              () => _shown[key] = limit + ChannelPeoplePanel.pageSize),
        ),
    ];
  }

  void _afterClose(void Function(BuildContext root) then) {
    final root = Navigator.of(context, rootNavigator: true).context;
    widget.onClose();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (root.mounted) then(root);
    });
  }

  void _openPerson(User u) {
    final target = CtxTarget(
      pubkey: u.pubkey,
      nym: stripPubkeySuffix(u.nym),
      isSelf: false,
      isBot: ref.read(nostrControllerProvider).isVerifiedBot(u.pubkey),
      profileOnly: true,
      backToGroupId: ChannelPeoplePanel.backTargetFor(widget.channelKey),
    );
    _afterClose((root) => ContextMenuPanel.show(root, target: target));
  }
}
