import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../core/utils/nym_utils.dart';
import '../../models/channel.dart';
import '../../models/group.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../../state/settings_provider.dart';
import '../../widgets/common/nym_avatar.dart';
import '../../widgets/common/nym_label.dart';
import '../../widgets/common/nym_sheet.dart';
import '../../widgets/nym_icons.dart';
import '../../widgets/sidebar/conversation_avatar.dart';
import '../autocomplete/autocomplete_queries.dart' show geohashLocationLabel;
import '../channels/geohash_place_cache.dart' show geohashPlaceCacheProvider;
import '../chat_lock/chat_lock_providers.dart';
import '../duo/duo_rail.dart';
import '../i18n/i18n.dart';
import '../layout/layout_model.dart' show relativeTime;
import '../layout/slide_out_list.dart' show showChatRequestProvider;
import '../mesh/mesh_channel.dart' show channelHashLabel;
import 'viewed_chats.dart';
import 'viewed_chats_provider.dart';

String _v(String key, [Map<String, String>? args]) =>
    tr(kViewedChatsStrings[key]!, args);

String _nymOf(AppState app, String pk) {
  String? saved;
  for (final p in app.pmConversations) {
    if (p.pubkey == pk) saved = p.nym;
  }
  return pickDisplayNym(app.users[pk]?.nym, saved ?? '');
}

Group? _groupOf(AppState app, String id) {
  for (final g in app.groups) {
    if (g.id == id) return g;
  }
  return null;
}

typedef _Info = ({
  String label,
  String sub,
  Widget icon,
  Widget Function(TextStyle style) title,
  bool channel,
});

class ViewedChatsSheet extends ConsumerStatefulWidget {
  const ViewedChatsSheet({super.key});

  static Future<void> open(BuildContext context,
      {VoidCallback? onPicked}) async {
    final c = ProviderScope.containerOf(context, listen: false);
    final key = await showNymSheet<String>(
        context, (_) => const ViewedChatsSheet());
    if (key == null) return;
    c.read(showChatRequestProvider.notifier).state++;
    final app = c.read(appStateProvider);
    if (key.startsWith('pm-')) {
      final pk = key.substring(3);
      c.read(nostrControllerProvider).startPM(pk, nym: _nymOf(app, pk));
    } else if (key.startsWith('group-')) {
      c
          .read(appStateProvider.notifier)
          .switchView(ChatView.group(key.substring(6)));
    } else {
      final name = key.substring(1);
      if (app.channels.any((ch) => ch.key == name)) {
        c.read(appStateProvider.notifier).switchView(ChatView.channel(name));
      } else {
        c
            .read(nostrControllerProvider)
            .switchChannel(name, geohash: isValidGeohash(name) ? name : '');
      }
    }
    onPicked?.call();
  }

  @override
  ConsumerState<ViewedChatsSheet> createState() =>
      _ViewedChatsSheetState();
}

class _ViewedChatsSheetState extends ConsumerState<ViewedChatsSheet> {
  List<ViewedChat>? _items;
  late final ValueNotifier<int> _places;

  @override
  void initState() {
    super.initState();
    _places = ref.read(geohashPlaceCacheProvider).changes
      ..addListener(_repaint);
    unawaited(_load());
  }

  @override
  void dispose() {
    _places.removeListener(_repaint);
    super.dispose();
  }

  void _repaint() {
    if (mounted) setState(() {});
  }

  Future<void> _load() async {
    final items = await ref.read(viewedChatsProvider).load();
    if (mounted) setState(() => _items = items);
  }

  Future<void> _change(Future<void> Function() run, String said) async {
    await run();
    await _load();
    if (!mounted) return;
    final view = View.maybeOf(context);
    if (view == null) return;
    SemanticsService.sendAnnouncement(
      view,
      said,
      Directionality.maybeOf(context) ?? TextDirection.ltr,
      assertiveness: Assertiveness.polite,
    );
  }

  bool _visible(AppState app, String key) {
    if (key.startsWith('pm-')) {
      final pk = key.substring(3);
      final open = app.pmConversations.any((p) => p.pubkey == pk);
      if (!open &&
          ref.read(appStateProvider.notifier).closedPMs.contains(pk)) {
        return false;
      }
      return !app.isPersonHidden(pk, _nymOf(app, pk));
    }
    if (key.startsWith('group-')) {
      return _groupOf(app, key.substring(6)) != null;
    }
    return !ref.read(settingsProvider).groupChatPMOnlyMode;
  }

  List<ViewedChat> _shown(List<ViewedChat> items) {
    final app = ref.watch(appStateProvider);
    ref.watch(chatLockRevisionProvider);
    final lock = ref.read(chatLockProvider);
    final columns = ref.read(settingsProvider).useColumns;
    return [
      for (final e in pickViewedChats(items, columns ? '' : app.view.storageKey, [
        for (final k in [...app.blockedChannels, ...app.hiddenChannels])
          k.startsWith('#') ? k : '#$k',
      ]))
        if (!lock.isConversationLocked(e.k) && _visible(app, e.k)) e,
    ];
  }

  _Info _info(BuildContext context, String key) {
    final c = context.nym;
    final app = ref.read(appStateProvider);
    if (key.startsWith('pm-')) {
      final pk = key.substring(3);
      final base = _nymOf(app, pk);
      final suffix = getPubkeySuffix(pk);
      return (
        label: '$base#$suffix',
        sub: _v('dm'),
        icon: NymAvatar(
            seed: pk,
            size: 26,
            imageUrl: app.users[pk]?.profile?.picture,
            ring: c.avatarRing),
        title: (style) => NymLabel(base, suffix: suffix, style: style),
        channel: false,
      );
    }
    Widget text(String t, TextStyle style) =>
        Text(t, maxLines: 1, overflow: TextOverflow.ellipsis, style: style);
    if (key.startsWith('group-')) {
      final g = _groupOf(app, key.substring(6))!;
      final label = app.groupLabel(g);
      return (
        label: label,
        sub: _v('group'),
        icon: GroupSidebarAvatar(
            group: g, selfPubkey: app.selfPubkey, users: app.users),
        title: (style) => text(label, style),
        channel: false,
      );
    }
    final name = key.substring(1);
    final geo = isValidGeohash(name);
    final label = channelHashLabel(name);
    return (
      label: label,
      sub: geo
          ? ref.read(geohashPlaceCacheProvider).nameFor(name) ??
              geohashLocationLabel(name)
          : _v('channel'),
      icon: NymSvgIcon(channelGlyphSvg(geohash: geo), size: 18, color: c.primary),
      title: (style) => text(label, style),
      channel: true,
    );
  }

  Widget _row(BuildContext context, ViewedChat e, int now, double size) {
    final c = context.nym;
    final it = _info(context, e.k);
    final when = relativeTime(now, e.at, (s, [args]) => tr(s, args));
    return Row(
      key: ValueKey('viewed-${e.k}'),
      children: [
        Expanded(
          child: Semantics(
            button: true,
            label: [it.label, if (it.sub.isNotEmpty) it.sub, when].join(', '),
            excludeSemantics: true,
            child: InkWell(
              borderRadius: NymRadius.rxs,
              onTap: () => Navigator.of(context).pop(e.k),
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: 48),
                child: Padding(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                  child: Row(children: [
                    SizedBox(
                      width: 36,
                      child: Center(child: it.icon),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          it.title(TextStyle(
                              color: it.channel ? c.primary : c.text,
                              fontSize: size)),
                          if (it.sub.isNotEmpty)
                            Padding(
                              padding: const EdgeInsets.only(top: 2),
                              child: Text(it.sub,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(
                                      color: c.textDim, fontSize: 11)),
                            ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 8),
                    Text(when,
                        style: TextStyle(color: c.textDim, fontSize: 11)),
                  ]),
                ),
              ),
            ),
          ),
        ),
        IconButton(
          key: ValueKey('viewed-remove-${e.k}'),
          tooltip: _v('remove', {'chat': it.label}),
          constraints: const BoxConstraints(minWidth: 44, minHeight: 44),
          padding: EdgeInsets.zero,
          style: const ButtonStyle(
              tapTargetSize: MaterialTapTargetSize.shrinkWrap),
          onPressed: () => unawaited(_change(
              () => ref.read(viewedChatsProvider).remove(e.k),
              _v('removed'))),
          icon: Icon(Icons.close, size: 16, color: c.textDim),
        ),
      ],
    );
  }

  Widget _empty(BuildContext context) {
    final c = context.nym;
    final on = ref.read(viewedChatsProvider).remember;
    return Padding(
      key: const ValueKey('viewed-empty'),
      padding: const EdgeInsets.symmetric(vertical: 36, horizontal: 16),
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        NymSvgIcon(NymIcons.clock, size: 36, color: c.textDim),
        const SizedBox(height: 12),
        Text(_v(on ? 'empty' : 'off'),
            textAlign: TextAlign.center,
            style: TextStyle(color: c.text, fontSize: 15)),
        const SizedBox(height: 6),
        Text(_v(on ? 'emptyHint' : 'offHint'),
            textAlign: TextAlign.center,
            style: TextStyle(color: c.textDim, fontSize: 12)),
      ]),
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    ref.watch(i18nVersionProvider);
    final size = ref.watch(settingsProvider.select((s) => s.textSize)) - 1.0;
    final items = _items;
    final shown = _shown(items ?? const []);
    final now = DateTime.now().millisecondsSinceEpoch;
    final screen = MediaQuery.of(context).size;
    final body = Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(children: [
          Expanded(
            child: Semantics(
              header: true,
              child: Text(
                _v('title').toUpperCase(),
                style: TextStyle(
                  color: c.primary,
                  fontSize: 18,
                  fontWeight: FontWeight.w700,
                  letterSpacing: 1.2,
                ),
              ),
            ),
          ),
          DuoRailSwap.close(
            onTap: () => Navigator.of(context).maybePop(),
            child: IconButton(
              tooltip: _v('close'),
              onPressed: () => Navigator.of(context).maybePop(),
              icon: Icon(Icons.close, size: 18, color: c.textDim),
            ),
          ),
        ]),
        Divider(color: c.glassBorder, height: 16),
        Flexible(
          child: items == null
              ? const SizedBox(height: 120)
              : shown.isEmpty
                  ? SingleChildScrollView(child: _empty(context))
                  : ListView(
                      key: const ValueKey('viewed-list'),
                      shrinkWrap: true,
                      children: [
                        for (final e in shown) _row(context, e, now, size),
                        TextButton(
                          key: const ValueKey('viewed-clear'),
                          style: TextButton.styleFrom(
                              minimumSize: const Size.fromHeight(44)),
                          onPressed: () => unawaited(_change(
                              ref.read(viewedChatsProvider).clear,
                              _v('cleared'))),
                          child: Text(_v('clear'),
                              style:
                                  TextStyle(color: c.primary, fontSize: 14)),
                        ),
                        Padding(
                          padding: const EdgeInsets.fromLTRB(8, 8, 8, 4),
                          child: Text(_v('foot'),
                              textAlign: TextAlign.center,
                              style:
                                  TextStyle(color: c.textDim, fontSize: 12)),
                        ),
                      ],
                    ),
        ),
      ],
    );
    return nymSheetOr(
      context,
      Padding(padding: const EdgeInsets.fromLTRB(20, 0, 20, 16), child: body),
      (body) => Center(
        child: Material(
          color: Colors.transparent,
          child: Container(
            width: screen.width * 0.92,
            constraints: BoxConstraints(
                maxWidth: 520, maxHeight: math.min(screen.height * 0.8, 760)),
            decoration: BoxDecoration(
              color: c.bgSecondary,
              borderRadius: NymRadius.rxl,
              border: Border.all(color: c.glassBorder),
            ),
            padding: const EdgeInsets.fromLTRB(20, 18, 20, 20),
            child: body,
          ),
        ),
      ),
    );
  }
}
