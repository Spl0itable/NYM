// Notification history modal: unread highlighting, "Mark all as read", and tap-to-open the source conversation.

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:permission_handler/permission_handler.dart' show openAppSettings;

import '../../core/constants/storage_keys.dart';
import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../core/utils/nym_utils.dart';
import '../../services/notification_service.dart';
import '../../services/platform/background_connectivity.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../../state/settings_provider.dart';
import '../../widgets/common/nym_avatar.dart';
import '../shop/avatar_ring.dart' show AvatarRingClass;
import '../../widgets/chat/message_row.dart'
    show formatFullTimestamp, formatRelativeTime;
import '../../widgets/chat/relative_time_ticker.dart';
import '../calls/call_nym.dart';
import '../duo/duo_rail.dart';
import '../i18n/i18n.dart';
import '../groups/group_invites.dart' show GroupInvites;
import '../shop/cosmetics.dart' show userCosmeticsProvider;
import 'notification_route_target.dart';
import 'notification_routing.dart';
import '../messages/format/message_content.dart';
import '../../widgets/common/nym_focusable.dart';
import '../messages/format/nym_format.dart' show NymFormat;
import '../chat_lock/chat_lock.dart' show ChatLockStrings;
import '../../widgets/common/nym_sheet.dart';
import '../../widgets/nym_icons.dart';
import '../chat_lock/chat_lock_providers.dart';
import '../layout/layout_model.dart';
import '../settings/settings_screen.dart' show notificationSoundOptions;
import '../settings/settings_widgets.dart' show FormSelect, SettingsToggleRow;
import 'notifications_service.dart' show notificationsServiceProvider;
import '../toasts/event_toast_prefs.dart';
import '../toasts/event_toasts.dart';
import '../../widgets/common/nym_tooltip.dart';
import '../../widgets/common/hit_slop.dart';
import '../identity/deleted_notice.dart' show dimNymLabel;
import '../search/unified_search_panel.dart' show nymSuffixStyle;
import '../../widgets/common/nym_label.dart'
    show NymFitText, knownNymSuffix, mergeNymRanges, nymSuffixRanges;
import '../../core/theme/nym_a11y.dart';

List<NotificationEntry> listedNotificationEntries(
    Set<String> blocked, List<NotificationEntry> all) {
  final cutoff24h = DateTime.now().millisecondsSinceEpoch - 24 * 60 * 60 * 1000;
  return [
    for (final e in all)
      if (e.ts > cutoff24h &&
          !blocked.contains(e.senderPubkey ?? '') &&
          NotificationHistoryNotifier.hiddenEntry?.call(e) != true)
        e,
  ]..sort((a, b) {
      final d = b.readTs.compareTo(a.readTs);
      return d != 0 ? d : b.ts.compareTo(a.ts);
    });
}

String _rowKey(NotificationEntry e) {
  final id = e.eventId ?? '';
  if (id.isNotEmpty) return 'e:$id';
  return 'f:${e.type}:${e.route ?? ''}:${e.senderPubkey ?? ''}:${e.ts}';
}

Future<void> showNotificationsPanel(BuildContext context) {
  final container = ProviderScope.containerOf(context);
  final entries = listedNotificationEntries(container.read(appStateProvider).blockedUsers,
      container.read(notificationHistoryProvider).entries);
  final viewedAtOpen = [for (final e in entries) e.viewed];
  container
      .read(notificationHistoryProvider.notifier)
      .markEntriesViewed([for (final e in entries) if (!e.viewed) e]);
  final isLight = context.nym.isLight;
  return showNymSheet<void>(
    context,
    (_) => NotificationsPanel(
      entries: entries,
      viewedAtOpen: viewedAtOpen,
    ),
    barrierColor: isLight
        ? const Color(0x73000000)
        : const Color(0xBF000000),
  );
}

class NotificationsPanel extends ConsumerStatefulWidget {
  const NotificationsPanel({
    super.key,
    required this.entries,
    required this.viewedAtOpen,
  });

  /// Entries snapshotted at open, newest first.
  final List<NotificationEntry> entries;

  final List<bool> viewedAtOpen;

  @override
  ConsumerState<NotificationsPanel> createState() => _NotificationsPanelState();
}

class _NotificationsPanelState extends ConsumerState<NotificationsPanel> {
  late final Set<String> _newKeys = {
    for (var i = 0; i < widget.entries.length; i++)
      if (!widget.viewedAtOpen[i]) _rowKey(widget.entries[i]),
  };

  late List<_NotifRow> _rows = [
    for (var i = 0; i < widget.entries.length; i++)
      _NotifRow(widget.entries[i], widget.viewedAtOpen[i]),
  ];

  bool _prefsOpen = false;

  bool get _hasUnread =>
      _rows.any((r) => !r.entry.viewed) || _chatsUnread;

  bool get _chatsUnread {
    ref.watch(unreadCountsProvider);
    ref.watch(chatLockRevisionProvider);
    final lock = ref.read(chatLockProvider);
    return ref
        .read(appStateProvider.notifier)
        .unreadStorageKeys(
            skip: (k) => !lock.unlocked && lock.isConversationLocked(k))
        .isNotEmpty;
  }

  @override
  void initState() {
    super.initState();
    final senders = <String>{
      for (final e in widget.entries)
        if ((e.senderPubkey ?? '').isNotEmpty) e.senderPubkey!,
    };
    if (senders.isNotEmpty) {
      ref.read(nostrControllerProvider).ensureProfiles(senders);
    }
    ref.listenManual<NotificationHistoryState>(
        notificationHistoryProvider, (_, next) => _sync(next.entries));
  }

  void _sync(List<NotificationEntry> all) {
    if (!mounted) return;
    final listed =
        listedNotificationEntries(ref.read(appStateProvider).blockedUsers, all);
    final arrived = [for (final e in listed) if (!e.viewed) e];
    for (final e in arrived) {
      _newKeys.add(_rowKey(e));
    }
    setState(() {
      _rows = [
        for (final e in listed) _NotifRow(e, !_newKeys.contains(_rowKey(e))),
      ];
    });
    if (arrived.isEmpty) return;
    scheduleMicrotask(() {
      if (!mounted) return;
      ref.read(notificationHistoryProvider.notifier).markEntriesViewed(arrived);
    });
  }

  void _markAllRead() {
    ref.read(notificationHistoryProvider.notifier).markAllViewed();
    ref.read(nostrControllerProvider).markAllChatsRead();
    setState(() {
      _newKeys.clear();
      for (final r in _rows) {
        r.viewed = true;
      }
    });
  }

  /// Opens the source conversation for [entry] and closes the modal.
  void _openEntry(NotificationEntry entry) {
    final route = notificationRouteOfEntry(entry);
    final container = ProviderScope.containerOf(context, listen: false);
    final wasOpen = notifiedThreadOpen(container, route.threadRoot);
    // Same routing as an OS notification tap.
    final opened = openNotificationRoute(
      route,
      AppNotificationRouteTarget(
        controller: ref.read(nostrControllerProvider),
        appState: ref.read(appStateProvider.notifier),
        container: container,
      ),
    );
    if (opened && wasOpen) {
      landNotifiedReply(container, route, entry.eventId ?? '');
    }
    Navigator.of(context).maybePop();
  }

  String _groupTitle(String key, NotificationEntry entry) {
    final lock = ref.read(chatLockProvider);
    if (lock.notificationIsLocked(
        entry.type, entry.route ?? '', entry.senderPubkey ?? '')) {
      return lock.redact('', '', true).title;
    }
    final i = key.indexOf(':');
    final kind = i > 0 ? key.substring(0, i) : key;
    final id = i > 0 ? key.substring(i + 1) : '';
    final app = ref.read(appStateProvider);
    switch (kind) {
      case 'channel':
        return '#$id';
      case 'group':
        for (final g in app.groups) {
          if (g.id == id) return app.groupLabel(g);
        }
        return tr('Group');
      case 'pm':
        final nym = stripPubkeySuffix(app.users[id]?.nym ?? 'nym');
        return '$nym#${getPubkeySuffix(id)}';
    }
    return tr('Other');
  }

  TextStyle _groupTitleStyle(NymColors c) => TextStyle(
        color: c.textDim,
        fontSize: NymType.sm,
        fontWeight: FontWeight.w600,
      );

  List<Widget> _groupedRows(NymColors c) {
    final keys = [
      for (final r in _rows)
        notifGroupKey(
            r.entry.type, r.entry.route ?? '', r.entry.senderPubkey ?? ''),
    ];
    final out = <Widget>[];
    final activity = [for (final r in _rows) r.entry.readTs];
    for (final g in groupNotifications(keys, activity)) {
      final unread = g.items.where((i) => !_rows[i].viewed).length;
      out.add(Padding(
        key: ValueKey('notifGroup-${g.key}'),
        padding: EdgeInsets.only(
            top: out.isEmpty ? 0 : NymSpace.s3, bottom: NymSpace.s1),
        child: Row(
          children: [
            Flexible(
              child: g.key.startsWith('pm:')
                  ? NymFitText(_groupTitle(g.key, _rows[g.items.first].entry),
                      style: _groupTitleStyle(c),
                      span: (l) => dimNymLabel(
                          l,
                          nymSuffixStyle(_groupTitleStyle(c),
                              contrast: context.highContrast)))
                  : Text.rich(
                      TextSpan(
                          text: _groupTitle(
                              g.key, _rows[g.items.first].entry)),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: _groupTitleStyle(c),
                    ),
            ),
            if (unread > 0) ...[
              const SizedBox(width: NymSpace.s2),
              Container(
                key: ValueKey('notifGroupUnread-${g.key}'),
                constraints: const BoxConstraints(minWidth: 18, minHeight: 18),
                padding: const EdgeInsets.symmetric(horizontal: 5),
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: c.primary,
                  borderRadius: BorderRadius.circular(9),
                ),
                child: Text('$unread',
                    style: TextStyle(color: c.bg, fontSize: NymType.xs)),
              ),
            ],
          ],
        ),
      ));
      for (final i in g.items) {
        out.add(_NotificationRow(
          key: ObjectKey(_rows[i].entry),
          entry: _rows[i].entry,
          viewed: _rows[i].viewed,
          isLast: i == g.items.last,
          onTap: () => _openEntry(_rows[i].entry),
        ));
      }
    }
    return out;
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final rail = DuoScope.railOf(context);

    final body = Stack(
      children: [
        Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: double.infinity,
              padding: EdgeInsets.fromLTRB(
                  MediaQuery.sizeOf(context).width <= 400 ? 20 : 32, 32, 96, 10),
              child: Text(
                tr('NOTIFICATIONS'),
                style: TextStyle(
                  color: c.primary,
                  fontSize: 22,
                  fontWeight: FontWeight.w700,
                  letterSpacing: 1.5,
                ),
              ),
            ),
            if (_hasUnread && !rail)
              Padding(
                padding: const EdgeInsets.fromLTRB(24, 0, 24, NymSpace.s2),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    Flexible(child: _MarkReadBtn(onTap: _markAllRead)),
                  ],
                ),
              ),
            Flexible(
              child: CustomScrollView(
                shrinkWrap: true,
                slivers: [
                  if (_prefsOpen)
                    const SliverToBoxAdapter(child: _NotifToggles()),
                  if (_rows.isEmpty)
                    SliverToBoxAdapter(
                      child: Padding(
                        padding: const EdgeInsets.fromLTRB(20, 40, 20, 40),
                        child: Text(
                          tr('No notifications in the last 24 hours'),
                          textAlign: TextAlign.center,
                          style: TextStyle(color: c.textDim, fontSize: 14),
                        ),
                      ),
                    )
                  else
                    SliverPadding(
                      padding: const EdgeInsets.fromLTRB(24, 12, 24, 24),
                      sliver: SliverList(
                        delegate: SliverChildListDelegate(_groupedRows(c)),
                      ),
                    ),
                ],
              ),
            ),
          ],
        ),
        if (rail)
          DuoRailItems(
            priority: kDuoSheetPriority,
            items: [
              duoCloseItem(() => Navigator.of(context).maybePop()),
              DuoRailItem(
                id: 'notif-settings',
                label: tr('Notification settings'),
                svg: NymIcons.settings,
                toggled: _prefsOpen,
                onTap: () => setState(() => _prefsOpen = !_prefsOpen),
              ),
              if (_hasUnread)
                DuoRailItem(
                  id: 'notif-mark-read',
                  label: tr('Mark all as read'),
                  icon: Icons.done_all,
                  onTap: _markAllRead,
                ),
            ],
            child: const SizedBox.shrink(),
          )
        else
        Positioned(
          top: 12,
          right: 14,
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              HitSlop(child: NymTooltip(
                message: tr('Notification settings'),
                child: Semantics(
                  button: true,
                  expanded: _prefsOpen,
                  label: tr('Notification settings'),
                  child: InkWell(
                    key: const ValueKey('notifPrefsBtn'),
                    borderRadius: NymRadius.rxs,
                    onTap: () => setState(() => _prefsOpen = !_prefsOpen),
                    child: Container(
                      width: 36,
                      height: 36,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        color: _prefsOpen
                            ? c.primaryA(0.1)
                            : Colors.transparent,
                        borderRadius: NymRadius.rxs,
                      ),
                      child: NymSvgIcon(NymIcons.settings,
                          size: 18,
                          color: _prefsOpen ? c.primary : c.textDim),
                    ),
                  ),
                ),
              )),
              SizedBox(width: context.largeTouchTargets ? 10 : 6),
              _CloseChip(
                key: const ValueKey('notifCloseChip'),
                onTap: () => Navigator.of(context).maybePop(),
              ),
            ],
          ),
        ),
      ],
    );
    return nymSheetOr(
      context,
      body,
      (body) => Center(
        child: Material(
          color: Colors.transparent,
          child: Container(
            width: MediaQuery.of(context).size.width * 0.9,
            constraints: const BoxConstraints(maxWidth: 500, maxHeight: 640),
            decoration: BoxDecoration(
              color: c.bgSecondary,
              borderRadius: NymRadius.rxl,
              border: Border.all(color: c.glassBorder),
              boxShadow: c.isLight
                  ? const [
                      BoxShadow(
                        color: Color(0x1F000000),
                        blurRadius: 40,
                        offset: Offset(0, 8),
                      ),
                    ]
                  : [
                      const BoxShadow(
                        color: Color(0x80000000),
                        blurRadius: 32,
                        offset: Offset(0, 8),
                      ),
                      BoxShadow(
                          color: c.primary.withValues(alpha: 0.1),
                          blurRadius: 20),
                      BoxShadow(
                          color: Colors.white.withValues(alpha: 0.05),
                          spreadRadius: 1),
                    ],
            ),
            child: body,
          ),
        ),
      ),
    );
  }
}

class _NotifToggles extends ConsumerStatefulWidget {
  const _NotifToggles();

  @override
  ConsumerState<_NotifToggles> createState() => _NotifTogglesState();
}

class _NotifTogglesState extends ConsumerState<_NotifToggles> {
  // Mirrored locally so the checkbox flips at once; 'true' means on, default off.
  late bool _mentionsOnly;
  late bool _friendsOnly;
  late bool _threadMentionsOnly;

  /// OS posting permission; Android 13+ and iOS drop everything without it. Null until checked.
  NotificationPermission? _osPermission;

  @override
  void initState() {
    super.initState();
    final kv = ref.read(keyValueStoreProvider);
    _mentionsOnly = kv.getString(StorageKeys.groupNotifyMentionsOnly) == 'true';
    _friendsOnly = kv.getString(StorageKeys.notifyFriendsOnly) == 'true';
    _threadMentionsOnly =
        kv.getString(StorageKeys.threadNotifyMentionsOnly) == 'true';
    _refreshOsPermission();
  }

  Future<void> _refreshOsPermission() async {
    final status = await NotificationService().permissionStatus();
    if (!mounted) return;
    setState(() => _osPermission = status);
  }

  /// Turning notifications on also asks the OS.
  Future<void> _requestOsPermission() async {
    final status = await NotificationService().ensurePermission();
    if (!mounted) return;
    setState(() => _osPermission = status);
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    // Watched so the box reflects it live.
    final enabled =
        ref.watch(settingsProvider.select((s) => s.notificationsEnabled));
    final narrow = MediaQuery.sizeOf(context).width <= 400;
    final soundLabel = Text(tr('Notification Sound').toUpperCase(),
        style: TextStyle(
          color: c.textDim,
          fontSize: 11,
          fontWeight: FontWeight.w600,
          letterSpacing: 1.2,
        ));
    final soundSelect = FormSelect<String>(
      key: const Key('notifSoundSelect'),
      value: ref.watch(settingsProvider.select((s) => s.sound)),
      items: notificationSoundOptions(),
      onChanged: (v) {
        ref.read(settingsProvider.notifier).setSound(v);
        final svc = ref.read(notificationsServiceProvider);
        svc.resetSoundDedupe();
        unawaited(svc.playSound(v).catchError((_) {}));
      },
    );

    return Container(
      padding: EdgeInsets.fromLTRB(narrow ? 20 : 32, 0, narrow ? 20 : 32, 16),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: c.glassBorder)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SettingsToggleRow(
            key: const ValueKey('panel-notificationsEnabled'),
            label: tr('Enable notifications'),
            value: enabled,
            spacing: 0,
            onChanged: (v) {
              ref.read(settingsProvider.notifier).setNotificationsEnabled(v);
              if (v) unawaited(_requestOsPermission());
            },
          ),
          SettingsToggleRow(
            key: const ValueKey('panel-groupNotifyMentionsOnly'),
            label: tr('Only notify for mentions in group chats'),
            value: _mentionsOnly,
            spacing: 0,
            onChanged: (v) {
              setState(() => _mentionsOnly = v);
              ref.read(settingsProvider.notifier).setGroupNotifyMentionsOnly(v);
            },
          ),
          // Thread-scoped twin of the group setting; off, replies in threads the user started also notify.
          SettingsToggleRow(
            key: const ValueKey('panel-threadNotifyMentionsOnly'),
            label: tr('Only notify for mentions in threads'),
            value: _threadMentionsOnly,
            spacing: 0,
            onChanged: (v) {
              setState(() => _threadMentionsOnly = v);
              ref
                  .read(settingsProvider.notifier)
                  .setThreadNotifyMentionsOnly(v);
            },
          ),
          // Notice when the OS refuses to post despite the in-app setting.
          if (enabled && _osPermission == NotificationPermission.denied)
            _NotifyNotice(
              text: tr('Your system settings are blocking Nymchat '
                  'notifications, so none will appear.'),
              actionLabel: tr('Open settings'),
              onAction: () async {
                await openAppSettings();
                // Re-read the grant on return from system settings so the notice clears.
                await _refreshOsPermission();
              },
            )
          else if (enabled &&
              !ref.watch(settingsProvider
                  .select((s) => s.backgroundConnectivity)) &&
              BackgroundConnectivityService.isSupported)
            _NotifyNotice(
              text: tr('Notifications only arrive while Nymchat is running. '
                  'Turn on "Stay Connected in Background" in Settings → Data '
                  '& Backup to get them when it is closed.'),
            ),
          SettingsToggleRow(
            key: const ValueKey('panel-notifyFriendsOnly'),
            label: tr('Only notify for messages from friends'),
            value: _friendsOnly,
            spacing: 0,
            onChanged: (v) {
              setState(() => _friendsOnly = v);
              ref.read(settingsProvider.notifier).setNotifyFriendsOnly(v);
            },
          ),
          Padding(
            padding: const EdgeInsets.only(top: 12),
            child: narrow
                ? Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      soundLabel,
                      const SizedBox(height: 6),
                      soundSelect,
                    ],
                  )
                : Row(
                    children: [
                      soundLabel,
                      const SizedBox(width: 12),
                      Flexible(
                        child: ConstrainedBox(
                          constraints: const BoxConstraints(maxWidth: 240),
                          child: soundSelect,
                        ),
                      ),
                    ],
                  ),
          ),
          const EventToastPrefsSection(),
        ],
      ),
    );
  }
}

class _NotifRow {
  _NotifRow(this.entry, this.viewed);
  final NotificationEntry entry;
  bool viewed;
}

/// True for a bare 64-hex pubkey.
bool _isPubkey(String s) => RegExp(r'^[0-9a-fA-F]{64}$').hasMatch(s);

class _MarkReadBtn extends StatefulWidget {
  const _MarkReadBtn({required this.onTap});
  final VoidCallback onTap;

  @override
  State<_MarkReadBtn> createState() => _MarkReadBtnState();
}

class _MarkReadBtnState extends State<_MarkReadBtn> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return MouseRegion(
      onEnter: (_) => setState(() => _hover = true),
      onExit: (_) => setState(() => _hover = false),
      cursor: SystemMouseCursors.click,
      child: HitSlop(
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: widget.onTap,
          child: ConstrainedBox(
            constraints: BoxConstraints(
                minHeight: context.largeTouchTargets ? kMinTouchTarget : 0),
            child: Align(
              alignment: AlignmentDirectional.centerEnd,
              widthFactor: 1,
              heightFactor: 1,
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
                child: Text(
                  tr('Mark all as read'),
                  textAlign: TextAlign.end,
                  style: TextStyle(
                    color: c.primary,
                    fontSize: 12,
                    decoration:
                        _hover ? TextDecoration.underline : TextDecoration.none,
                    decorationColor: c.primary,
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

class _NotificationRow extends ConsumerStatefulWidget {
  const _NotificationRow({
    super.key,
    required this.entry,
    required this.viewed,
    required this.isLast,
    required this.onTap,
  });
  final NotificationEntry entry;
  final bool viewed;
  final bool isLast;
  final VoidCallback onTap;

  String? _contextLabel({
    required String topic,
    required bool textHidden,
    required String Function(String id) groupName,
    required EventToastTr etr,
  }) {
    final carried = entry.contextLabel;
    if (carried == 'PM thread') return tr('Private message thread');
    if (carried == 'Zap') return tr('Zap');
    if (carried != null && carried.isNotEmpty) return carried;
    final route = entry.route ?? '';
    final inThread = (entry.threadRoot ?? '').isNotEmpty;
    String where(String name) => inThread
        ? tr('in a thread in {name}', {'name': name})
        : tr('in {name}', {'name': name});
    switch (entry.type) {
      case 'call':
        final groupCall = route.isNotEmpty && !_isPubkey(route);
        return EventToasts.callLabel(
          topic: topic,
          missed: (entry.eventId ?? '').startsWith('missed-call-'),
          video: EventToasts.callIsVideo(entry.body, etr),
          chat: textHidden && groupCall ? groupName(route) : '',
          tr: etr,
        );
      case 'pm':
        return tr(inThread ? 'Private message thread' : 'Private message');
      case 'reaction':
        return tr(entry.body.trim().startsWith('⚡') ? 'Zap' : 'Reaction');
      case 'mention':
        return route.isNotEmpty && !_isPubkey(route)
            ? where('#$route')
            : tr('Mention');
      case 'group':
        return where(groupName(route));
      default:
        return null;
    }
  }

  /// Strips quoted lines and collapses whitespace so only the new text shows.
  String _displayBody() {
    final lines = NymFormat.stripForPreview(entry.body)
        .split('\n')
        .where((l) => !l.startsWith('>'))
        .join(' ');
    final collapsed = lines.replaceAll(RegExp(r'\s+'), ' ').trim();
    return collapsed.length > 200 ? collapsed.substring(0, 200) : collapsed;
  }

  @override
  ConsumerState<_NotificationRow> createState() => _NotificationRowState();
}

class _NotificationRowState extends ConsumerState<_NotificationRow> {
  bool _hover = false;

  @override
  void initState() {
    super.initState();
    RelativeTimeTicker.instance.addListener(_onRelativeTick);
  }

  @override
  void dispose() {
    RelativeTimeTicker.instance.removeListener(_onRelativeTick);
    super.dispose();
  }

  void _onRelativeTick() {
    if (mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final entry = widget.entry;
    // Avatar and author come from the sender pubkey, falling back to the route for older entries.
    final sender = entry.senderPubkey ?? '';
    final route = entry.route ?? '';
    final locked = NotificationHistoryNotifier.lockedEntry?.call(entry) ?? false;
    final pubkey = locked
        ? ''
        : (_isPubkey(sender) ? sender : (_isPubkey(route) ? route : ''));
    final hasPubkey = pubkey.isNotEmpty;
    final picture = hasPubkey
        ? GroupInvites.bellPicture(
            entry.eventId, ref.watch(usersProvider)[pubkey]?.profile?.picture)
        : null;
    final ringId = !hasPubkey ||
            (entry.eventId ?? '').startsWith(GroupInvites.notifyPrefix) ||
            ref.watch(appStateProvider
                .select((s) => s.personMaskLabel(pubkey).isNotEmpty))
        ? null
        : ref.watch(userCosmeticsProvider(pubkey).select((x) => x.ringId));
    final hide = ref.watch(settingsProvider.select((s) => s.hidePreviews));
    final prefs = EventToastPrefs(hidePreviews: hide);
    String etr(String s, [Map<String, Object?>? p]) =>
        EventToasts.fill(tr(s), p);
    final topic = EventToasts.entryTopic(entry.eventId, entry.title, etr);
    final system =
        route.isEmpty && sender.isEmpty && (entry.eventId ?? '').isEmpty;
    final groups = ref.watch(appStateProvider.select((a) => a.groups));
    ref.watch(appStateProvider.select((a) => a.contentFilterSignature));
    final labels = ref.read(appStateProvider);
    String groupName(String id) {
      for (final g in groups) {
        if (g.id == id) return labels.groupLabel(g);
      }
      return tr('Group');
    }

    final label = locked
        ? tr(ChatLockStrings.lockedChats)
        : widget._contextLabel(
            topic: topic,
            textHidden: hide && !system,
            groupName: groupName,
            etr: etr,
          );
    final shownTitle =
        EventToasts.systemTitle(entry.title, prefs, topic: topic, tr: etr);
    final text = widget._displayBody();
    final body = locked
        ? tr(ChatLockStrings.notifBody)
        : EventToasts.listBody(
            EventToastEvent(
                body: text,
                viewOnce: EventToasts.isViewOnce(text, etr),
                system: system),
            prefs,
            etr);

    return MouseRegion(
      cursor: SystemMouseCursors.click,
      onEnter: (_) => setState(() => _hover = true),
      onExit: (_) => setState(() => _hover = false),
      child: GestureDetector(
        onTap: widget.onTap,
        behavior: HitTestBehavior.opaque,
        child: Container(
          // Edge rules sit outside the rounded fill: every row has a bottom hairline, unread rows add a left rule.
          decoration: BoxDecoration(
            border: Border(
              left: widget.viewed
                  ? BorderSide.none
                  : BorderSide(color: c.primary, width: 2),
              bottom: widget.isLast
                  ? BorderSide.none
                  : BorderSide(color: Colors.white.withValues(alpha: 0.04)),
            ),
          ),
          child: AnimatedContainer(
            duration: NymMotion.transition,
            curve: NymMotion.curve,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: BoxDecoration(
              // Hover fill outranks the unread wash (fixed cyan, not theme primary), keeping the left rule.
              color: _hover
                  ? Colors.white.withValues(alpha: 0.05)
                  : (widget.viewed
                      ? Colors.transparent
                      : const Color.fromRGBO(0, 255, 255, 0.06)),
              borderRadius: NymRadius.rxs,
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (hasPubkey) ...[
                  Padding(
                    padding: const EdgeInsets.only(top: 2),
                    child: NymAvatar(
                        seed: pubkey,
                        size: 28,
                        imageUrl: picture,
                        ring: c.avatarRing,
                        ringId: ringId,
                        ringClass: AvatarRingClass.tiny),
                  ),
                  const SizedBox(width: 6),
                ],
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      // Brackets show in IRC mode only.
                      _Author(
                        entry: locked || shownTitle != entry.title
                            ? NotificationEntry(
                                type: entry.type,
                                title: locked
                                    ? tr(ChatLockStrings.notifTitle)
                                    : shownTitle,
                                body: body,
                                ts: entry.ts,
                              )
                            : entry,
                        pubkey: pubkey,
                        brackets: !ref.watch(
                            settingsProvider.select((s) => s.useBubbles)),
                      ),
                      if (body.isNotEmpty || !hide) const SizedBox(height: 2),
                      // Custom `:shortcode:` emoji render as images; 2-line clamp.
                      if (body.isNotEmpty || !hide)
                        InlineEmojiText(
                          text: body,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                              color: c.text, fontSize: 13, height: 1.4),
                          dim: locked
                              ? const []
                              : mergeNymRanges(
                                  mentionSuffixRanges(body),
                                  nymSuffixRanges(body,
                                      known: hasPubkey &&
                                              ref
                                                  .read(nostrControllerProvider)
                                                  .isVerifiedBot(pubkey)
                                          ? null
                                          : knownNymSuffix(sender: pubkey))),
                          dimStyle: nymSuffixStyle(
                              TextStyle(
                                  color: c.text, fontSize: 13, height: 1.4),
                              contrast: context.highContrast),
                        ),
                      const SizedBox(height: 2),
                      Row(
                        children: [
                          if (label != null) ...[
                            Flexible(
                              child: Text(label,
                                  maxLines: 1,
                                  softWrap: false,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(
                                      color: c.textDim, fontSize: 11)),
                            ),
                            const SizedBox(width: 6),
                          ],
                          Builder(builder: (context) {
                            final at =
                                DateTime.fromMillisecondsSinceEpoch(entry.ts);
                            final (timeFormat, dateFormat) = ref.watch(
                                settingsProvider.select(
                                    (s) => (s.timeFormat, s.dateFormat)));
                            return NymTooltip(
                              message: formatFullTimestamp(
                                  at, timeFormat, dateFormat),
                              triggerMode: TooltipTriggerMode.longPress,
                              child: Text(formatRelativeTime(at),
                                  style: TextStyle(
                                      color: c.textDim, fontSize: 11)),
                            );
                          }),
                        ],
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Author in literal `<…>` brackets with the decorated nym; non-pubkey entries bracket the bare title.
class _Author extends ConsumerWidget {
  const _Author(
      {required this.entry, required this.pubkey, required this.brackets});
  final NotificationEntry entry;

  /// Sender pubkey to decorate; empty renders the bare title.
  final String pubkey;

  /// Brackets only in IRC mode, matching the in-chat author.
  final bool brackets;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = context.nym;
    final bracket =
        TextStyle(color: c.primary, fontSize: 13, fontWeight: FontWeight.w600);
    // Watch the live profile nym over the one frozen at record time, so rows repaint when the profile arrives.
    final liveNym = pubkey.isEmpty
        ? ''
        : (ref.watch(usersProvider.select((u) => u[pubkey]?.nym)) ?? '');
    final shownNym = pubkey.isEmpty && !isPlaceholderNym(entry.title)
        ? splitNymSuffix(entry.title).base
        : pickDisplayNym(liveNym, entry.title);
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (brackets) Text('<', style: bracket),
        Flexible(
          child: pubkey.isNotEmpty
              ? CallNym(
                  pubkey: pubkey,
                  nym: shownNym,
                  baseColor: c.primary,
                  baseStyle: const TextStyle(
                      fontSize: 13, fontWeight: FontWeight.w600),
                  badgeSize: 12,
                )
              : Text(
                  shownNym,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                      color: c.primary,
                      fontSize: 13,
                      fontWeight: FontWeight.w600),
                ),
        ),
        if (brackets) Text('>', style: bracket),
      ],
    );
  }
}

class _CloseChip extends StatefulWidget {
  const _CloseChip({super.key, required this.onTap});
  final VoidCallback onTap;

  @override
  State<_CloseChip> createState() => _CloseChipState();
}

class _CloseChipState extends State<_CloseChip> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return HitSlop(child: NymFocusable(
      onActivate: widget.onTap,
      tooltip: tr('Close'),
      excludeChildSemantics: true,
      radius: const BorderRadius.all(Radius.circular(16)),
      child: MouseRegion(
        onEnter: (_) => setState(() => _hover = true),
        onExit: (_) => setState(() => _hover = false),
        cursor: SystemMouseCursors.click,
        child: GestureDetector(
          onTap: widget.onTap,
          child: Container(
            width: 32,
            height: 32,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: _hover
                  ? c.danger.withValues(alpha: 0.12)
                  : Colors.white.withValues(alpha: 0.05),
              border: Border.all(
                color: _hover ? c.danger.withValues(alpha: 0.3) : c.glassBorder,
              ),
            ),
            child: Icon(
              Icons.close,
              size: 16,
              color: _hover ? c.danger : c.textDim,
            ),
          ),
        ),
      ),
    ));
  }
}

/// Shown when notifications are on in-app but something outside stops them; [onAction] offers a fix.
class _NotifyNotice extends StatelessWidget {
  const _NotifyNotice({
    required this.text,
    this.actionLabel,
    this.onAction,
  });

  final String text;
  final String? actionLabel;
  final Future<void> Function()? onAction;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return Padding(
      padding: const EdgeInsets.only(top: 8, left: 20),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            child: Text(
              text,
              style: TextStyle(fontSize: 12, color: c.warning),
            ),
          ),
          if (actionLabel != null && onAction != null) ...[
            const SizedBox(width: 8),
            GestureDetector(
              onTap: () => onAction!(),
              child: Text(
                actionLabel!,
                style: TextStyle(
                  fontSize: 12,
                  color: c.primary,
                  decoration: TextDecoration.underline,
                  decorationColor: c.primary,
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}
