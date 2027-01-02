import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart' show listEquals;
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:scrollable_positioned_list/scrollable_positioned_list.dart';

import '../chat/nick_tint.dart';
import '../../core/constants/storage_keys.dart';
import '../../features/sync/set_stamps.dart' show ColStamps;
import '../../features/sync/synced_stores.dart' show columnsLayoutRevisionProvider;
import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../core/theme/nym_theme_swap.dart';
import '../../core/utils/nym_utils.dart';
import '../../features/duo/duo_rail.dart';
import '../../features/layout/layout_model.dart';
import '../../features/layout/pointer_input.dart';
import '../../features/toasts/event_toast_center.dart';
import '../../features/groups/group_logic.dart';
import '../../features/chat_nav/chat_nav.dart';
import '../../features/chat_nav/chat_nav_providers.dart';
import '../../features/chat_nav/chat_nav_service.dart';
import '../../features/chat_nav/chat_nav_ui.dart';
import '../../features/day_separators/day_labels.dart';
import '../../features/day_separators/day_separator.dart';
import '../../features/i18n/i18n.dart';
import '../../features/toasts/toast_center.dart';
import '../../features/nymbot/nymbot_providers.dart'
    show BotChatController, botChatControllerProvider, mergeBotThreadWithInfo;
import '../../features/nymbot/bot_runs_view.dart' show botRunTrailing;
import '../../features/pms/pm_logic.dart';
import '../../features/polls/poll_card.dart';
import '../../features/reactions/reaction_picker.dart';
import '../../features/shop/cosmetics.dart';
import '../../models/channel.dart';
import '../../models/group.dart';
import '../../models/pm_conversation.dart';
import '../../models/message.dart';
import '../../models/poll.dart';
import '../../models/settings.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../../state/settings_provider.dart';
import '../chat/message_row.dart';
import '../chat/message_selection.dart';
import '../../features/threads/thread_view.dart' show ThreadView;
import '../chat/list_anchor.dart';
import '../chat/messages_list.dart' show messageListScrollerProvider;
import '../chat/message_skeleton.dart';
import '../../features/layout/info_dock.dart';
import '../chat/typing_indicator.dart';
import '../common/key_resizer.dart';
import '../common/keyboard_dismiss.dart';
import '../common/nym_avatar.dart';
import '../context_menu/profile_badges.dart';
import '../nym_icons.dart';
import '../../features/chat_lock/chat_lock_providers.dart';
import '../common/nym_field.dart';
import '../common/nym_label.dart';
import '../common/nym_sheet.dart';
import '../common/nym_tooltip.dart';
import '../../features/mesh/mesh_channel.dart';

final ValueNotifier<double> cvColumnWidth =
    ValueNotifier<double>(kColumnDefault.toDouble());

class _CvDimens {
  static double get column => cvColumnWidth.value;
  static const double addColumn = 56;
  static const double gap = 12;
  static const double padding = 12;
  // The PWA's mobile snap carousel applies at `width <= 768`.
  static const double mobileBreakpoint = 768;
}

enum _ColumnKind { channel, pm, group }

class _ShownColumns extends ChangeNotifier {
  _ShownColumns(this._test);

  final bool Function(_ColumnDesc desc) _test;

  bool has(_ColumnDesc desc) => _test(desc);

  void recheck() => notifyListeners();
}

/// A deck column descriptor resolving its own storage key, unread key, title and icon.
class _ColumnDesc {
  const _ColumnDesc.channel(this.channel, this.geohash)
      : kind = _ColumnKind.channel,
        pubkey = '',
        nym = '',
        groupId = '';
  const _ColumnDesc.pm(this.pubkey, {this.nym = ''})
      : kind = _ColumnKind.pm,
        channel = '',
        geohash = '',
        groupId = '';
  const _ColumnDesc.group(this.groupId)
      : kind = _ColumnKind.group,
        channel = '',
        geohash = '',
        pubkey = '',
        nym = '';

  final _ColumnKind kind;
  final String channel;
  final String geohash;
  final String pubkey;
  final String nym;
  final String groupId;

  /// Stable identity key, also used as the unread-counts key.
  String get key => switch (kind) {
        _ColumnKind.channel =>
          (geohash.isNotEmpty ? geohash : channel).toLowerCase(),
        _ColumnKind.pm => pubkey,
        _ColumnKind.group => groupId,
      };

  String get storageKey => switch (kind) {
        _ColumnKind.channel => '#${geohash.isNotEmpty ? geohash : channel}',
        _ColumnKind.pm => PmLogic.pmStorageKey(pubkey),
        _ColumnKind.group => GroupLogic.groupStorageKey(groupId),
      };

  /// Same JSON shape the PWA persists under `nym_columns_layout`.
  Map<String, dynamic> toJson() => switch (kind) {
        _ColumnKind.channel => {
            'type': 'channel',
            'channel': channel,
            'geohash': geohash,
          },
        _ColumnKind.pm => {
            'type': 'pm',
            'pubkey': pubkey,
            'nym': nym,
          },
        _ColumnKind.group => {
            'type': 'group',
            'groupId': groupId,
          },
      };

  /// Null for malformed entries so a bad value can't crash the deck.
  static _ColumnDesc? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final type = raw['type'];
    switch (type) {
      case 'channel':
        final channel = (raw['channel'] as String?) ?? '';
        final geohash = (raw['geohash'] as String?) ?? '';
        if (channel.isEmpty && geohash.isEmpty) return null;
        return _ColumnDesc.channel(channel, geohash);
      case 'pm':
        final pubkey = (raw['pubkey'] as String?) ?? '';
        if (pubkey.isEmpty) return null;
        return _ColumnDesc.pm(pubkey, nym: (raw['nym'] as String?) ?? '');
      case 'group':
        final groupId = (raw['groupId'] as String?) ?? '';
        if (groupId.isEmpty) return null;
        return _ColumnDesc.group(groupId);
      default:
        return null;
    }
  }

  @override
  bool operator ==(Object other) =>
      other is _ColumnDesc && other.kind == kind && other.key == key;

  @override
  int get hashCode => Object.hash(kind, key);
}

typedef _PickerEntry = ({_ColumnDesc desc, String label, Widget icon});

/// The multi-column deck: a draggable strip on desktop, a snap carousel on mobile (<=768); layout persisted.
class ColumnsDeck extends ConsumerStatefulWidget {
  const ColumnsDeck({super.key});

  @override
  ConsumerState<ColumnsDeck> createState() => _ColumnsDeckState();
}

class _ColumnsDeckState extends ConsumerState<ColumnsDeck> {
  final List<_ColumnDesc> _columns = [];
  bool _seeded = false;
  bool _quietSeed = false;

  /// One-shot: points the shared header/composer at the initial focused column.
  bool _syncedInitialView = false;

  /// Set while the deck drives `switchView`, so the view listener doesn't recurse into [_onExternalView].
  bool _syncingFromDeck = false;

  final PageController _pageController = PageController();

  final ScrollController _stripScroll = ScrollController();

  final GlobalKey _stripKey = GlobalKey();

  /// The PageView page on mobile; the last-focused column on desktop.
  int _focused = 0;

  bool? _wasMobile;

  /// Key of the primary channel column; sidebar channel taps repurpose it in place while it lives.
  String? _primaryKey;

  /// Desktop only; the add button hides while the picker is open.
  bool _pickerOpen = false;

  /// Current (live-reflowed) index of the dragged column.
  int? _dragIndex;

  /// True once the pointer moved past the 5px start threshold.
  bool _dragActive = false;
  Offset _dragStart = Offset.zero;

  /// The y component is clamped to 40 like the PWA.
  Offset _grabOffset = Offset.zero;

  Size _dragSize = Size.zero;
  BuildContext? _dragBoundary;
  ui.Image? _dragImage;
  OverlayEntry? _dragGhostEntry;
  Offset _ghostPos = Offset.zero;

  /// Per-column at-bottom flags by storage key; absent means at-bottom.
  final Map<String, bool> _atBottomByKey = <String, bool>{};

  /// Kept so [dispose] can unregister without touching `ref`.
  AppStateNotifier? _gateHost;

  late final _ShownColumns _shown = _ShownColumns(_descOnScreen);

  @override
  void initState() {
    super.initState();
    _stripScroll.addListener(_shown.recheck);
    cvColumnWidth.value = clampColumnWidth(
            ref.read(keyValueStoreProvider).getString(StorageKeys.columnWidth),
            textSize: ref.read(settingsProvider).textSize)
        .toDouble();
    cvColumnWidth.addListener(_onColumnWidth);
    // While set, unread bumps and read marks defer to focused + at-bottom + visible columns.
    final notifier = ref.read(appStateProvider.notifier);
    notifier.columnsReadGate = _columnsReadGate;
    // Distinguishes a reply the focused column shows (thread open) from one collapsed behind a reply count.
    notifier.openThreadGate =
        () => mounted ? ref.read(activeThreadProvider) : null;
    notifier.columnHoldsGate = _holdsKey;
    notifier.onChatsGone = _dropGone;
    notifier.onChatBack = _putBack;
    _gateHost = notifier;
    EventToastCenter.instance.columnKeys = _eventToastColumnKeys;
  }

  List<String> _eventToastColumnKeys() {
    if (!mounted || _columns.isEmpty) return const [];
    if (_isMobile || !_stripScroll.hasClients) {
      return [_columns[_focused.clamp(0, _columns.length - 1)].storageKey];
    }
    return [
      for (var i = 0; i < _columns.length; i++)
        if (_stripShows(i)) _columns[i].storageKey,
    ];
  }

  bool _stripShows(int i) {
    final pos = _stripScroll.position;
    final left = _CvDimens.padding + i * (_CvDimens.column + _CvDimens.gap);
    return left < pos.pixels + pos.viewportDimension &&
        left + _CvDimens.column > pos.pixels;
  }

  bool _descOnScreen(_ColumnDesc desc) {
    if (!mounted) return false;
    if (_isMobile) return true;
    final i = _columns.indexOf(desc);
    if (i < 0) return false;
    if (!_stripScroll.hasClients ||
        !_stripScroll.position.hasPixels ||
        !_stripScroll.position.hasViewportDimension) {
      return i == _focused;
    }
    return _stripShows(i);
  }

  @override
  void dispose() {
    // Guarded so another deck's gate is never clobbered.
    final host = _gateHost;
    if (host != null && host.columnsReadGate == _columnsReadGate) {
      host.columnsReadGate = null;
      host.openThreadGate = null;
    }
    if (host != null && host.columnHoldsGate == _holdsKey) {
      host.columnHoldsGate = null;
    }
    if (host != null && host.onChatsGone == _dropGone) {
      host.onChatsGone = null;
      host.onChatBack = null;
    }
    _gateHost = null;
    if (EventToastCenter.instance.columnKeys == _eventToastColumnKeys) {
      EventToastCenter.instance.columnKeys = null;
    }
    cvColumnWidth.removeListener(_onColumnWidth);
    _removeGhost();
    _pageController.dispose();
    _stripScroll.dispose();
    _shown.dispose();
    super.dispose();
  }

  /// Passes when [key] is the focused column's, it is at the bottom, and the app is visible; matches both key forms.
  bool _columnsReadGate(String key) {
    if (key.isEmpty || _columns.isEmpty) return false;
    if (_focused < 0 || _focused >= _columns.length) return false;
    final desc = _columns[_focused];
    if (!_descMatchesKey(desc, key)) return false;
    // Backgrounded apps never mark read; `inactive` still counts as visible, like an unfocused web tab.
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    if (lifecycle == AppLifecycleState.hidden ||
        lifecycle == AppLifecycleState.paused ||
        lifecycle == AppLifecycleState.detached) {
      return false;
    }
    return _atBottomByKey[desc.storageKey] ?? true;
  }

  bool _holdsKey(String key) =>
      mounted && _columns.any((d) => d.storageKey == key);

  void _reconcileThreads() {
    if (!mounted) return;
    _dropThreads((k) => !_columns.any((d) => d.storageKey == k));
    final swap = columnThreadSwap(
        ref.read(columnThreadsProvider),
        ref.read(activeThreadProvider),
        ref.read(appStateProvider).view,
        _holdsKey);
    if (swap == null) return;
    ref.read(columnThreadsProvider.notifier).state = swap.parked;
    ref.read(activeThreadProvider.notifier).state = swap.active;
  }

  void _showFocusedPage() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_isMobile || !_pageController.hasClients) return;
      if (_columns.isEmpty) return;
      final want = _focused.clamp(0, _columns.length - 1);
      if ((_pageController.page?.round() ?? 0) != want) {
        _pageController.jumpToPage(want);
      }
    });
  }

  void _dropThreads(bool Function(String key) gone) {
    final parked = ref.read(columnThreadsProvider);
    if (parked.keys.any(gone)) {
      ref.read(columnThreadsProvider.notifier).state = {
        for (final e in parked.entries)
          if (!gone(e.key)) e.key: e.value,
      };
    }
    final at = ref.read(activeThreadProvider);
    if (at != null && gone(at.view.storageKey)) {
      ref.read(activeThreadProvider.notifier).state = null;
    }
  }

  /// Accepts the storage key, the descriptor key, and a channel's bare lowercase name.
  bool _descMatchesKey(_ColumnDesc desc, String key) {
    if (key == desc.storageKey || key == desc.key) return true;
    if (desc.kind == _ColumnKind.channel) {
      final k = key.toLowerCase();
      return k == desc.key || k == '#${desc.key}';
    }
    return false;
  }

  /// On the scrolled-up to at-bottom transition, mark the column read (the gate is re-checked).
  void _onColumnAtBottom(_ColumnDesc desc, bool atBottom) {
    final was = _atBottomByKey[desc.storageKey] ?? true;
    _atBottomByKey[desc.storageKey] = atBottom;
    if (atBottom && !was) _markColumnRead(desc);
  }

  /// Clears the unread badge and stamps the read watermark when the gate passes.
  void _markColumnRead(_ColumnDesc desc) {
    if (!_columnsReadGate(desc.storageKey)) return;
    ref.read(appStateProvider.notifier).clearUnread(desc.storageKey);
  }

  /// Bound at build time so a scroll racing a reorder can't report under a stale index.
  ValueChanged<bool> _atBottomHandlerFor(_ColumnDesc desc) =>
      (atBottom) => _onColumnAtBottom(desc, atBottom);

  /// Live reset: drop in-memory columns so the next build re-seeds, or `_saveLayout` would undo the reset.
  void _onColumnsReset() {
    if (!mounted) return;
    setState(() {
      _columns.clear();
      _seeded = false;
      _pickerOpen = false;
      _focused = 0;
    });
    _dropThreads((_) => true);
    _primaryKey = null;
    _syncedInitialView = false;
    _atBottomByKey.clear();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && _columns.isNotEmpty) _scrollToIndex(0);
    });
  }

  void _onSyncedLayout() {
    if (!mounted || !_seeded) return;
    final saved = _loadLayout();
    if (saved == null) {
      _quietSeed = true;
      _onColumnsReset();
      return;
    }
    final pmOnly = ref.read(settingsProvider).groupChatPMOnlyMode;
    final lock = ref.read(chatLockProvider);
    final next = [
      for (final d in saved)
        if (!(pmOnly && d.kind == _ColumnKind.channel) &&
            !lock.blocks(d.storageKey) &&
            !_descHidden(d) &&
            !_descGone(d))
          d,
    ];
    if (next.isEmpty || listEquals(next, _columns)) return;
    final focusedDesc = (_focused >= 0 && _focused < _columns.length)
        ? _columns[_focused]
        : null;
    final added = [for (final d in next) if (!_columns.contains(d)) d];
    setState(() {
      _columns
        ..clear()
        ..addAll(next);
      final f = focusedDesc == null ? -1 : _columns.indexOf(focusedDesc);
      _focused = f >= 0 ? f : math.min(_focused, _columns.length - 1);
    });
    if (!_columns.any((d) => d.key == _primaryKey)) {
      _primaryKey = null;
      for (final d in _columns) {
        if (d.kind == _ColumnKind.channel) {
          _primaryKey = d.key;
          break;
        }
      }
    }
    _atBottomByKey
        .removeWhere((k, _) => !_columns.any((d) => d.storageKey == k));
    _dropThreads((k) =>
        !_columns.any((d) => d.storageKey == k) ||
        added.any((d) => d.storageKey == k));
    for (final d in added) {
      _subscribeChannel(d);
    }
    _syncPageController();
    if (focusedDesc == null || !_columns.contains(focusedDesc)) {
      _syncFocusedView();
    }
  }

  void _saveLayout() {
    final kv = ref.read(keyValueStoreProvider);
    final data = _columns.map((c) => c.toJson()).toList();
    final quiet =
        _quietLayoutChange(kv.getString(StorageKeys.columnsLayout), data);
    ColStamps.saveLayout(kv, jsonEncode(data));
    // Every layout save also schedules the synced settings publish, which reads the layout from the KV store.
    if (!quiet) ref.read(settingsProvider.notifier).notifySyncedChange();
  }

  bool _quietLayoutChange(String? before, List<Map<String, dynamic>> after) {
    final quiet = ref.read(appStateProvider.notifier).readMarkQuiet;
    if (quiet == null) return false;
    Set<String> keys(Iterable<dynamic> list) => {
          for (final d in list)
            if (d is Map && d['type'] == 'pm' && d['pubkey'] is String)
              if (quiet(d['pubkey'] as String)) d['pubkey'] as String,
        };
    var prev = const <dynamic>[];
    try {
      final v = jsonDecode(before ?? '[]');
      if (v is List) prev = v;
    } catch (_) {}
    final a = keys(prev);
    final b = keys(after);
    return a.length != b.length || !a.containsAll(b);
  }

  /// Null when absent, empty or malformed.
  List<_ColumnDesc>? _loadLayout() {
    final kv = ref.read(keyValueStoreProvider);
    final raw = kv.getString(StorageKeys.columnsLayout);
    if (raw == null || raw.isEmpty) return null;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! List) return null;
      final out = <_ColumnDesc>[];
      for (final entry in decoded) {
        final desc = _ColumnDesc.fromJson(entry);
        if (desc != null && !out.contains(desc)) out.add(desc);
      }
      return out.isEmpty ? null : out;
    } catch (_) {
      return null;
    }
  }

  void _seedIfNeeded(
    List<ChannelEntry> channels,
    List<PMConversation> pms,
    List<Group> groups,
    bool pmOnly,
  ) {
    if (_seeded) return;
    _seeded = true;
    final quiet = _quietSeed;
    _quietSeed = false;

    final saved = _loadLayout();
    if (saved != null && saved.isNotEmpty) {
      // PM-only mode allows no channel columns.
      _columns.addAll(
          pmOnly ? saved.where((d) => d.kind != _ColumnKind.channel) : saved);
    }
    final lock = ref.read(chatLockProvider);
    _columns.removeWhere((d) =>
        lock.blocks(d.storageKey) || _descHidden(d) || _descGone(d));

    if (_columns.isEmpty) {
      if (!pmOnly) {
        final open = channels
            .where((ch) => !_descHidden(_ColumnDesc.channel(ch.channel, ch.geohash)))
            .toList();
        final nymchat = open.firstWhere(
          (ch) => ch.key == kDefaultChannel,
          orElse: () => open.isNotEmpty
              ? open.first
              : ChannelEntry(channel: kDefaultChannel),
        );
        _columns.add(_ColumnDesc.channel(nymchat.channel, nymchat.geohash));
      }
      final openPms = pms
          .where((p) =>
              !lock.blocks('pm-${p.pubkey.toLowerCase()}') &&
              !_descHidden(_ColumnDesc.pm(p.pubkey, nym: p.nym)))
          .toList();
      if (openPms.isNotEmpty) {
        // Already most-recent-first.
        _columns.add(_ColumnDesc.pm(openPms.first.pubkey, nym: openPms.first.nym));
      }
      final openGroups = groups.where((g) => !lock.blocks('group-${g.id}')).toList();
      if (openGroups.isNotEmpty) {
        final g = [...openGroups]
          ..sort((a, b) => b.lastMessageTime - a.lastMessageTime);
        _columns.add(_ColumnDesc.group(g.first.id));
      }
      // Post-frame since seeding runs inside the first build.
      if (!quiet) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) _saveLayout();
        });
      }
    }

    // The primary column is the first channel column at enable time.
    for (final d in _columns) {
      if (d.kind == _ColumnKind.channel) {
        _primaryKey = d.key;
        break;
      }
    }
    for (final d in _columns) {
      _subscribeChannel(d);
    }
  }

  /// Subscribes a channel column without switching the shared view; post-frame because seeding runs during build.
  void _subscribeChannel(_ColumnDesc desc) {
    if (desc.kind != _ColumnKind.channel) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      ref
          .read(nostrControllerProvider)
          .subscribeChannelColumn(desc.channel, geohash: desc.geohash);
    });
  }

  bool _descHidden(_ColumnDesc d, {bool includeHidden = false}) {
    final app = ref.read(appStateProvider);
    switch (d.kind) {
      case _ColumnKind.channel:
        final key = d.geohash.isNotEmpty ? d.geohash : d.channel;
        return includeHidden
            ? app.isChannelHidden(key)
            : app.isChannelBlockedKey(key);
      case _ColumnKind.pm:
        if (d.pubkey.isEmpty) return false;
        return includeHidden
            ? app.isPersonHidden(d.pubkey, d.nym.isEmpty ? null : d.nym)
            : app.blockedUsers.contains(d.pubkey);
      case _ColumnKind.group:
        return false;
    }
  }

  bool _descGone(_ColumnDesc d) =>
      d.kind != _ColumnKind.channel &&
      ref.read(appStateProvider.notifier).chatGone(d.storageKey);

  final Map<String, ({_ColumnDesc desc, int at, bool primary, bool focused})>
      _taken = {};

  void _dropGone() {
    if (!mounted || !_seeded) return;
    var dropped = false;
    for (final d in List.of(_columns)) {
      if (!_descGone(d)) continue;
      final at = _columns.indexOf(d);
      _taken[d.storageKey] = (
        desc: d,
        at: at,
        primary: d.key == _primaryKey,
        focused: at == _focused,
      );
      _doRemoveColumn(d);
      dropped = true;
    }
    if (dropped && _columns.isEmpty) {
      ref.read(nostrControllerProvider).switchChannel(kDefaultChannel);
    }
  }

  void _putBack(String storageKey) {
    final was = _taken.remove(storageKey);
    if (was == null || !mounted) return;
    final focused = (_focused >= 0 && _focused < _columns.length)
        ? _columns[_focused]
        : null;
    _restoreColumn(was.desc, was.at, was.primary);
    final back = focused == null ? -1 : _columns.indexOf(focused);
    if (!was.focused && back >= 0) _focusColumn(back);
  }

  void _removeColumn(_ColumnDesc desc) {
    final idx = _columns.indexOf(desc);
    if (idx < 0) return;
    final title = _columnTitle(context, desc);
    final wasPrimary = desc.key == _primaryKey;
    _doRemoveColumn(desc);
    showUndoToast(tr('Closed the "{title}" column', {'title': title}),
        () => _restoreColumn(desc, idx, wasPrimary));
  }

  void _restoreColumn(_ColumnDesc desc, int idx, bool wasPrimary) {
    if (!mounted || _columns.any((d) => d.key == desc.key)) return;
    final at = math.min(idx, _columns.length);
    setState(() {
      _columns.insert(at, desc);
      _focused = at;
    });
    if (wasPrimary && _primaryKey == null) _primaryKey = desc.key;
    _subscribeChannel(desc);
    _saveLayout();
    _syncPageController();
    _syncFocusedView();
    _scrollToIndex(at);
  }

  /// Focus moves only when the removed column was the focused one.
  void _doRemoveColumn(_ColumnDesc desc) {
    final idx = _columns.indexOf(desc);
    if (idx < 0) return;
    final wasFocused = idx == _focused;
    final focusedDesc = (_focused >= 0 && _focused < _columns.length)
        ? _columns[_focused]
        : null;
    _dropThreads((k) => k == desc.storageKey);
    setState(() {
      _columns.removeAt(idx);
      if (_columns.isEmpty) {
        _focused = 0;
      } else if (wasFocused) {
        _focused = math.min(idx, _columns.length - 1);
      } else if (focusedDesc != null) {
        final f = _columns.indexOf(focusedDesc);
        if (f >= 0) _focused = f;
      }
    });
    if (desc.key == _primaryKey) _primaryKey = null;
    // Drop the at-bottom flag so a later re-add starts pinned.
    if (!_columns.any((d) => d.storageKey == desc.storageKey)) {
      _atBottomByKey.remove(desc.storageKey);
    }
    _saveLayout();
    _syncPageController();
    // Re-point the shared header/composer only if the focused column was removed.
    if (wasFocused) _syncFocusedView();
  }

  /// Keeps focus pinned to the same column by identity.
  void _commitTabsReorder(int from, int to) {
    if (from < 0 || from >= _columns.length) return;
    if (to < 0 || to >= _columns.length || from == to) return;
    final focusedDesc = (_focused >= 0 && _focused < _columns.length)
        ? _columns[_focused]
        : null;
    setState(() {
      final moved = _columns.removeAt(from);
      _columns.insert(to, moved);
      if (focusedDesc != null) {
        final f = _columns.indexOf(focusedDesc);
        if (f >= 0) _focused = f;
      }
    });
    _saveLayout();
  }

  /// Focuses a clicked column, re-points the shared header/composer, and scrolls it fully into view.
  void _focusColumn(int index) {
    if (index < 0 || index >= _columns.length) return;
    if (_focused == index) return;
    setState(() => _focused = index);
    _revealColumn(index);
    _syncFocusedView();
  }

  ChatView _viewForDesc(_ColumnDesc d) {
    switch (d.kind) {
      case _ColumnKind.channel:
        return ChatView.channel(d.key);
      case _ColumnKind.pm:
        return ChatView.pm(d.pubkey);
      case _ColumnKind.group:
        return ChatView.group(d.groupId);
    }
  }

  /// Points the shared header/composer at the focused column; post-frame so it never mutates during build.
  void _syncFocusedView() {
    if (_columns.isEmpty) return;
    final idx = _focused.clamp(0, _columns.length - 1);
    final desc = _columns[idx];
    final view = _viewForDesc(desc);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      if (ref.read(appStateProvider).view == view) {
        // Mark the refocused column read even when the view already points at it.
        _markColumnRead(desc);
        return;
      }
      _syncingFromDeck = true;
      if (desc.kind == _ColumnKind.channel) {
        // Channels go through `switchChannel` so geo relays and the single typing sub follow focus.
        ref
            .read(nostrControllerProvider)
            .switchChannel(desc.channel, geohash: desc.geohash);
      } else {
        ref.read(appStateProvider.notifier).switchView(view);
      }
      WidgetsBinding.instance.addPostFrameCallback((_) {
        _syncingFromDeck = false;
      });
    });
  }

  /// Falls back to a bare descriptor when the channel isn't registered yet.
  _ColumnDesc _descForView(ChatView v) {
    switch (v.kind) {
      case ViewKind.channel:
        final channels = ref.read(channelsProvider);
        for (final ch in channels) {
          if (ch.key == v.id.toLowerCase()) {
            return _ColumnDesc.channel(ch.channel, ch.geohashKey);
          }
        }
        return isValidGeohash(v.id)
            ? _ColumnDesc.channel('', v.id)
            : _ColumnDesc.channel(v.id, '');
      case ViewKind.pm:
        final nym = ref.read(appStateProvider).users[v.id]?.nym ?? '';
        return _ColumnDesc.pm(v.id, nym: nym);
      case ViewKind.group:
        return _ColumnDesc.group(v.id);
    }
  }

  /// Outside view changes drive the deck: focus an existing column, repurpose the primary channel column, or add one.
  void _onExternalView(ChatView v) {
    // Ignore deck-driven switches and anything before seeding.
    if (_syncingFromDeck || !_seeded) return;
    // Globe geohash opens set `forceNew`, so they never repurpose the primary column.
    final forceNew =
        ref.read(appStateProvider.notifier).consumeForceNewColumnHint();
    final desc = _descForView(v);

    final existing = _columns.indexWhere((d) => d == desc);
    if (existing >= 0) {
      _scrollToIndex(existing);
      return;
    }

    // Once the primary column is closed, channels add new columns instead.
    if (!forceNew && v.kind == ViewKind.channel && _primaryKey != null) {
      final primary = _columns.indexWhere(
          (d) => d.key == _primaryKey && d.kind == _ColumnKind.channel);
      if (primary >= 0) {
        final oldDesc = _columns[primary];
        _dropThreads((k) =>
            k == desc.storageKey ||
            (k == oldDesc.storageKey &&
                !_columns.any((d) => d != oldDesc && d.storageKey == k)));
        setState(() {
          _columns[primary] = desc;
          _focused = primary;
        });
        _primaryKey = desc.key;
        // A repurposed column starts at the bottom, so drop the old key's flag or a stale `false` wedges the read gate.
        if (!_columns.any((d) => d.storageKey == oldDesc.storageKey)) {
          _atBottomByKey.remove(oldDesc.storageKey);
        }
        _atBottomByKey.remove(desc.storageKey);
        _subscribeChannel(desc);
        _saveLayout();
        _scrollToIndex(primary);
        return;
      }
    }

    // The single choke point refusing channel columns in PM-only mode.
    if (desc.kind == _ColumnKind.channel &&
        ref.read(settingsProvider).groupChatPMOnlyMode) {
      return;
    }
    _dropThreads((k) => k == desc.storageKey);
    setState(() {
      _columns.add(desc);
      _focused = _columns.length - 1;
    });
    _subscribeChannel(desc);
    _saveLayout();
    _scrollToIndex(_columns.length - 1);
  }

  /// Navigates the carousel; does not reorder.
  void _stepFocused(int dir) {
    final to = _focused + dir;
    if (to < 0 || to >= _columns.length) return;
    _scrollToIndex(to);
  }

  /// Mobile snaps instantly; desktop smooth-scrolls only if the column is partly off-screen.
  void _scrollToIndex(int idx) {
    if (idx < 0 || idx >= _columns.length) return;
    if (_isMobile) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _pageController.hasClients && _columns.isNotEmpty) {
          _pageController.jumpToPage(idx.clamp(0, _columns.length - 1));
        }
      });
    } else {
      _revealColumn(idx);
    }
    if (_focused != idx) setState(() => _focused = idx);
    _syncFocusedView();
  }

  /// Never nudges a fully visible column; post-frame so a column added this build is in the extent.
  void _revealColumn(int idx) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_stripScroll.hasClients) return;
      if (idx < 0 || idx >= _columns.length) return;
      final pos = _stripScroll.position;
      final left = _CvDimens.padding + idx * (_CvDimens.column + _CvDimens.gap);
      final right = left + _CvDimens.column;
      final shown = pos.viewportDimension - InfoDockInset.peekEndOf(context);
      double? target;
      if (left < pos.pixels) {
        target = left - 12;
      } else if (right > pos.pixels + shown) {
        target = right - shown + 12;
      }
      if (target == null) return;
      _stripScroll.animateTo(
        target.clamp(pos.minScrollExtent, pos.maxScrollExtent),
        duration: NymMotion.transition,
        curve: NymMotion.curve,
      );
    });
  }

  void _scrollStripToEnd() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_stripScroll.hasClients) return;
      _stripScroll.animateTo(
        _stripScroll.position.maxScrollExtent,
        duration: NymMotion.transition,
        curve: NymMotion.curve,
      );
    });
  }

  void _syncPageController() {
    if (!_isMobile || !_pageController.hasClients) return;
    final page = _pageController.page?.round() ?? 0;
    if (page != _focused && _focused < _columns.length) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _pageController.hasClients && _columns.isNotEmpty) {
          _pageController.jumpToPage(_focused.clamp(0, _columns.length - 1));
        }
      });
    }
  }

  bool get _isMobile {
    final w = MediaQuery.of(context).size.width;
    return w <= _CvDimens.mobileBreakpoint;
  }

  /// The drag starts only after 5px of travel, so a plain click just focuses.
  void _onColumnHeaderDown(
      int index, PointerDownEvent e, BuildContext boundaryContext) {
    if (_isMobile) return;
    if (e.buttons != kPrimaryButton) return;
    final box = boundaryContext.findRenderObject() as RenderBox?;
    if (box == null || !box.attached) return;
    final topLeft = box.localToGlobal(Offset.zero);
    _dragIndex = index;
    _dragActive = false;
    _dragStart = e.position;
    _grabOffset = Offset(
      e.position.dx - topLeft.dx,
      math.min(e.position.dy - topLeft.dy, 40.0),
    );
    _dragSize = box.size;
    _dragBoundary = boundaryContext;
  }

  void _onColumnHeaderMove(PointerMoveEvent e) {
    final idx = _dragIndex;
    if (idx == null || _isMobile) return;
    if (!_dragActive) {
      final d = e.position - _dragStart;
      if (d.dx.abs() < 5 && d.dy.abs() < 5) return;
      _dragActive = true;
      _ghostPos = e.position - _grabOffset;
      _insertGhost();
      _captureDragImage();
      setState(() {});
    }
    _ghostPos = e.position - _grabOffset;
    _dragGhostEntry?.markNeedsBuild();
    _updateDragTarget(e.position.dx);
  }

  /// A reorder never changes focus.
  void _onColumnHeaderUp() {
    if (_dragIndex == null) return;
    final wasActive = _dragActive;
    _removeGhost();
    _dragIndex = null;
    _dragActive = false;
    _dragBoundary = null;
    if (wasActive && mounted) {
      setState(() {});
      _saveLayout();
    }
  }

  /// Live reflow: the source column moves as the ghost crosses a neighbor's midpoint.
  void _updateDragTarget(double pointerX) {
    final from = _dragIndex;
    if (from == null || from >= _columns.length) return;
    if (!_stripScroll.hasClients) return;
    final stripBox = _stripKey.currentContext?.findRenderObject() as RenderBox?;
    if (stripBox == null) return;
    final originX =
        stripBox.localToGlobal(Offset.zero).dx - _stripScroll.offset;
    final span = _CvDimens.column + _CvDimens.gap;
    var insertAt = _columns.length - 1;
    var pos = 0;
    var found = false;
    for (var i = 0; i < _columns.length; i++) {
      if (i == from) continue;
      final mid = originX + _CvDimens.padding + i * span + _CvDimens.column / 2;
      if (pointerX < mid) {
        insertAt = pos;
        found = true;
        break;
      }
      pos++;
    }
    if (!found) insertAt = _columns.length - 1;
    if (insertAt == from) return;
    final focusedDesc = (_focused >= 0 && _focused < _columns.length)
        ? _columns[_focused]
        : null;
    setState(() {
      final moved = _columns.removeAt(from);
      _columns.insert(insertAt, moved);
      _dragIndex = insertAt;
      // Reorders never move focus; re-derive the focused index by identity.
      if (focusedDesc != null) {
        final f = _columns.indexOf(focusedDesc);
        if (f >= 0) _focused = f;
      }
    });
  }

  /// Until the async snapshot lands, the ghost shows a live widget clone.
  void _captureDragImage() {
    final ctx = _dragBoundary;
    if (ctx == null || !ctx.mounted) return;
    final ro = ctx.findRenderObject();
    if (ro is! RenderRepaintBoundary) return;
    final ratio = MediaQuery.of(context).devicePixelRatio;
    ro.toImage(pixelRatio: ratio).then((img) {
      if (_dragActive && _dragGhostEntry != null) {
        _dragImage = img;
        _dragGhostEntry?.markNeedsBuild();
      } else {
        img.dispose();
      }
    }).catchError((_) {});
  }

  void _insertGhost() {
    if (_dragGhostEntry != null) return;
    final overlay = Overlay.of(context, rootOverlay: true);
    final entry = OverlayEntry(builder: (ctx) {
      final light = ctx.nym.isLight;
      return Positioned(
        left: _ghostPos.dx,
        top: _ghostPos.dy,
        width: _dragSize.width,
        height: _dragSize.height,
        child: IgnorePointer(
          child: Opacity(
            opacity: 0.92,
            child: Container(
              decoration: BoxDecoration(
                borderRadius: NymRadius.rmd,
                boxShadow: [
                  BoxShadow(
                    color: Colors.black.withValues(alpha: light ? 0.12 : 0.5),
                    offset: const Offset(0, 8),
                    blurRadius: 32,
                  ),
                ],
              ),
              child: _dragImage != null
                  ? ClipRRect(
                      borderRadius: NymRadius.rmd,
                      child: RawImage(image: _dragImage, fit: BoxFit.fill),
                    )
                  : Material(
                      type: MaterialType.transparency,
                      child: _buildGhostClone(),
                    ),
            ),
          ),
        ),
      );
    });
    overlay.insert(entry);
    _dragGhostEntry = entry;
  }

  Widget _buildGhostClone() {
    final idx = _dragIndex;
    if (idx == null || idx < 0 || idx >= _columns.length || !mounted) {
      return const SizedBox.shrink();
    }
    final desc = _columns[idx];
    final style = TextStyle(
      color: context.nym.secondary,
      fontSize: 14,
      fontWeight: FontWeight.w600,
    );
    return _DeckColumn(
      desc: desc,
      titleWidget: _columnTitleWidget(context, desc, style),
      icon: _columnIcon(context, desc),
      focused: idx == _focused,
      transparent: false,
      mobile: false,
      index: idx,
      total: _columns.length,
      onClose: () {},
    );
  }

  void _removeGhost() {
    _dragGhostEntry?.remove();
    _dragGhostEntry = null;
    _dragImage?.dispose();
    _dragImage = null;
  }

  /// Channels (unless PM-only), then PMs, then groups, minus already-open columns.
  List<_PickerEntry> _availableRows(
    BuildContext context,
    List<ChannelEntry> channels,
    List<PMConversation> pms,
    List<Group> groups,
    bool pmOnly,
  ) {
    final open = _columns.toSet();
    final out = <_PickerEntry>[];
    if (!pmOnly) {
      for (final ch in channels) {
        final d = _ColumnDesc.channel(ch.channel, ch.geohashKey);
        if (open.contains(d) || _descHidden(d, includeHidden: true)) continue;
        out.add((
          desc: d,
          label: isBluetoothMeshChannel(ch.key)
              ? kMeshNearbyLabel
              : '#${ch.geohashKey.isNotEmpty ? ch.geohashKey : ch.channel}',
          icon: _pickerRowIcon(context, d),
        ));
      }
    }
    for (final pm in pms) {
      final d = _ColumnDesc.pm(pm.pubkey, nym: pm.nym);
      if (open.contains(d) || _descHidden(d)) continue;
      out.add((
        desc: d,
        label: pm.nym.isNotEmpty
            ? '${stripPubkeySuffix(pm.nym)}#${getPubkeySuffix(pm.pubkey)}'
            : tr('Private message'),
        icon: _pickerRowIcon(context, d),
      ));
    }
    for (final g in groups) {
      final d = _ColumnDesc.group(g.id);
      if (open.contains(d)) continue;
      out.add((
        desc: d,
        label: ref.read(appStateProvider).groupLabel(g, tr('Group chat')),
        icon: _pickerRowIcon(context, d),
      ));
    }
    return out;
  }

  String _channelSvg(_ColumnDesc d) => channelGlyphSvg(
      geohash: ChannelEntry(channel: d.channel, geohash: d.geohash).isGeohash);

  Widget _pickerRowIcon(BuildContext context, _ColumnDesc d) {
    final c = context.nym;
    final app = ref.read(appStateProvider);
    switch (d.kind) {
      case _ColumnKind.channel:
        return NymSvgIcon(_channelSvg(d), size: 16, color: c.textDim);
      case _ColumnKind.pm:
        return Consumer(
          builder: (context, ref, _) => NymAvatar(
            seed: d.pubkey,
            size: 20,
            imageUrl: app.users[d.pubkey]?.profile?.picture,
            ring: c.avatarRing,
            ringId: ref.watch(
                userCosmeticsProvider(d.pubkey).select((x) => x.ringId)),
          ),
        );
      case _ColumnKind.group:
        final g = app.groups.where((g) => g.id == d.groupId).toList();
        final avatar = g.isNotEmpty ? app.groupAvatar(g.first) : null;
        if (avatar != null && avatar.isNotEmpty) {
          return NymAvatar(
            seed: _columnTitle(context, d),
            size: 20,
            imageUrl: avatar,
            ring: c.avatarRing,
          );
        }
        return Text('◧',
            style: TextStyle(color: c.textDim, fontSize: 13, height: 1));
    }
  }

  /// Opens the column-shaped picker; on mobile it is the carousel's trailing page.
  void _openAddColumn() {
    if (_pickerOpen) return;
    setState(() => _pickerOpen = true);
    if (_isMobile) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted || !_pageController.hasClients) return;
        _pageController.animateToPage(
          _columns.length,
          duration: NymMotion.transition,
          curve: NymMotion.curve,
        );
      });
    } else {
      _scrollStripToEnd();
    }
  }

  void _addPickedColumn(_ColumnDesc desc) {
    final existing = _columns.indexOf(desc);
    setState(() {
      _pickerOpen = false;
      if (existing >= 0) {
        _focused = existing;
      } else {
        _columns.add(desc);
        _focused = _columns.length - 1;
      }
    });
    if (existing < 0) {
      // The focused picked column re-points the typing sub through `switchChannel`.
      _subscribeChannel(desc);
      _saveLayout();
    }
    _scrollToIndex(_focused);
  }

  /// Tabs sheet; reorders and removals commit immediately, so dismissing never discards anything.
  Future<void> _openTabsView() async {
    final sheet = useNymSheet(context);
    Widget tabs(BuildContext ctx) => _TabsSheet(
          sheet: sheet,
          columns: List<_ColumnDesc>.from(_columns),
          activeDesc: (_focused >= 0 && _focused < _columns.length)
              ? _columns[_focused]
              : null,
          titleOf: (d) => _columnTitleWidget(
            ctx,
            d,
            TextStyle(
              color: d.kind == _ColumnKind.channel
                  ? ctx.nym.primary
                  : ctx.nym.secondary,
              fontSize: 14,
              fontWeight: FontWeight.w600,
            ),
          ),
          iconOf: (d) => _columnIcon(ctx, d, size: 24),
          onReorder: _commitTabsReorder,
          onRemove: (d) async {
            _removeColumn(d);
            return !_columns.contains(d);
          },
        );
    final barrier = Colors.black.withValues(alpha: 0.5);
    final result = sheet
        ? await showNymBottomSheet<_TabsResult>(
            context,
            tabs,
            barrierColor: barrier,
            dragAnywhere: false,
          )
        : await showGeneralDialog<_TabsResult>(
            context: context,
            barrierDismissible: true,
            barrierLabel: tr('Columns'),
            barrierColor: barrier,
            transitionDuration: Duration.zero,
            pageBuilder: (ctx, _, _) => Material(
              type: MaterialType.transparency,
              child: tabs(ctx),
            ),
          );
    if (result == null || !mounted) return;
    switch (result.action) {
      case _TabsAction.select:
        final i = _columns.indexOf(result.desc!);
        if (i >= 0) _scrollToIndex(i);
      case _TabsAction.add:
        _openAddColumn();
    }
  }

  String _columnTitle(BuildContext context, _ColumnDesc d) =>
      _titleFromState(ref.read(appStateProvider), d);

  /// Pure so the title widget can watch exactly this value; PM nyms and group names change after build.
  static String _titleFromState(AppState app, _ColumnDesc d) {
    switch (d.kind) {
      case _ColumnKind.channel:
        if (isBluetoothMeshChannel(d.channel)) return kMeshNearbyLabel;
        return '#${d.geohash.isNotEmpty ? d.geohash : d.channel}';
      case _ColumnKind.pm:
        final live = app.pmNymFor(d.pubkey);
        if (!isPlaceholderNym(live)) return live!;
        if (!isPlaceholderNym(d.nym)) return d.nym;
        final conv =
            app.pmConversations.where((c) => c.pubkey == d.pubkey).toList();
        final nym = conv.isNotEmpty ? conv.first.nym : null;
        return (nym != null && nym.isNotEmpty)
            ? nym
            : (d.nym.isNotEmpty ? d.nym : (live ?? tr('Private message')));
      case _ColumnKind.group:
        final g = app.groups.where((g) => g.id == d.groupId).toList();
        return g.isNotEmpty
            ? app.groupLabel(g.first, tr('Group chat'))
            : tr('Group chat');
    }
  }

  /// Rich column title with the PM `#suffix` and badges; channels and groups render bare.
  Widget _columnTitleWidget(
      BuildContext context, _ColumnDesc d, TextStyle style) {
    // A Consumer so the title subscribes to what it renders; the State's `ref.watch` is invalid here.
    return Consumer(builder: (context, ref, _) {
      final title = ref.watch(appStateProvider.select((s) => _titleFromState(s, d)));
      return _columnTitleContent(context, ref, d, style, title);
    });
  }

  Widget _columnTitleContent(BuildContext context, WidgetRef ref, _ColumnDesc d,
      TextStyle style, String title) {
    if (d.kind != _ColumnKind.pm || d.pubkey.isEmpty) {
      return Text(title,
          maxLines: 1, overflow: TextOverflow.ellipsis, style: style);
    }
    final base = stripPubkeySuffix(title);
    final suffix = getPubkeySuffix(d.pubkey);
    final controller = ref.read(nostrControllerProvider);
    final isDev = controller.isVerifiedDeveloper(d.pubkey);
    final isBot = !isDev && controller.isVerifiedBot(d.pubkey);
    // Watched so befriending or flair arrival repaints the header.
    final isFriend = ref.watch(
        appStateProvider.select((s) => s.friends.contains(d.pubkey)));
    final cosmetics = ref.watch(userCosmeticsProvider(d.pubkey));
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Flexible(
          child: NymLabel(base,
              suffix: suffix,
              style: style.copyWith(
                  color: nickTint(context, ref, d.pubkey))),
        ),
        CosmeticNymBadges(
          cosmetics: cosmetics,
          flairSize: 20,
          supporterHeight: 20,
        ),
        if (isDev || isBot) ...[
          const SizedBox(width: 4),
          VerifiedBadge(
            size: 20,
            tooltip: isDev ? tr('Nymchat Developer') : tr('Nymchat Bot'),
          ),
        ],
        if (isFriend) ...[
          const SizedBox(width: 4),
          const FriendBadge(size: 20),
        ],
      ],
    );
  }

  Widget _columnIcon(BuildContext context, _ColumnDesc d, {double size = 20}) {
    final c = context.nym;
    final app = ref.read(appStateProvider);
    switch (d.kind) {
      case _ColumnKind.channel:
        return NymSvgIcon(_channelSvg(d), size: size * 0.85, color: c.textDim);
      case _ColumnKind.pm:
        final u = app.users[d.pubkey];
        return Consumer(
          builder: (context, ref, _) => NymAvatar(
            seed: d.pubkey,
            size: size,
            imageUrl: u?.profile?.picture,
            ring: context.nym.avatarRing,
            ringId: ref.watch(
                userCosmeticsProvider(d.pubkey).select((x) => x.ringId)),
          ),
        );
      case _ColumnKind.group:
        final g = app.groups.where((g) => g.id == d.groupId).toList();
        final avatar = g.isNotEmpty ? app.groupAvatar(g.first) : null;
        if (avatar != null && avatar.isNotEmpty) {
          return NymAvatar(
            seed: _columnTitle(context, d),
            size: size,
            imageUrl: avatar,
            ring: context.nym.avatarRing,
          );
        }
        return SizedBox(
          width: 16,
          height: 16,
          child: CustomPaint(painter: _GroupGlyphPainter(color: c.textDim)),
        );
    }
  }

  void _onColumnWidth() {
    if (mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final channels = ref.watch(channelsProvider);
    final pms = ref.watch(pmListProvider);
    final groups = ref.watch(groupsProvider);
    final pmOnly =
        ref.watch(settingsProvider.select((s) => s.groupChatPMOnlyMode));
    final transparentColumns =
        ref.watch(settingsProvider.select((s) => s.columnsWallpaper));
    _seedIfNeeded(channels, pms, groups, pmOnly);
    ref.listen<int>(chatLockRevisionProvider, (_, _) {
      final lock = ref.read(chatLockProvider);
      for (final d in List.of(_columns)) {
        if (lock.blocks(d.storageKey)) _doRemoveColumn(d);
      }
    });
    ref.listen<int>(contentFilterRevisionProvider, (_, _) {
      for (final d in List.of(_columns)) {
        if (_descHidden(d)) _doRemoveColumn(d);
      }
    });
    ref.listen<int>(settingsProvider.select((s) => s.textSize), (_, text) {
      cvColumnWidth.value = clampColumnWidth(
              ref.read(keyValueStoreProvider).getString(StorageKeys.columnWidth),
              textSize: text)
          .toDouble();
    });
    ref.listen<bool>(settingsProvider.select((s) => s.groupChatPMOnlyMode),
        (_, on) {
      if (!on) return;
      for (final d in List.of(_columns)) {
        if (d.kind == _ColumnKind.channel) _doRemoveColumn(d);
      }
    });

    // The deck is the navigation sink in columns mode.
    ref.listen<ChatView>(
      appStateProvider.select((s) => s.view),
      (prev, next) => _onExternalView(next),
    );

    // Reset while mounted re-seeds live, like the PWA.
    ref.listen<int>(
      settingsProvider.select((s) => s.columnsResetTick),
      (prev, next) {
        if (prev != next) _onColumnsReset();
      },
    );

    ref.listen<int>(columnsLayoutRevisionProvider, (prev, next) {
      if (prev != next) _onSyncedLayout();
    });

    if (_focused >= _columns.length) {
      _focused = _columns.isEmpty ? 0 : _columns.length - 1;
    }

    if (!_syncedInitialView && _columns.isNotEmpty) {
      _syncedInitialView = true;
      _syncFocusedView();
      WidgetsBinding.instance
          .addPostFrameCallback((_) => _reconcileThreads());
    }

    final mobile = _isMobile;
    if (mobile && _wasMobile != true) _showFocusedPage();
    _wasMobile = mobile;

    return Container(
      key: const Key('columnsStrip'),
      color: Colors.transparent,
      child: mobile
          ? _buildMobile(c, channels, pms, groups, pmOnly, transparentColumns)
          : _buildDesktop(c, channels, pms, groups, pmOnly, transparentColumns),
    );
  }

  Widget _buildDesktop(
    NymColors c,
    List<ChannelEntry> channels,
    List<PMConversation> pms,
    List<Group> groups,
    bool pmOnly,
    bool transparentColumns,
  ) {
    final titleStyle = TextStyle(
      color: c.secondary,
      fontSize: 14,
      fontWeight: FontWeight.w600,
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_columns.length > 1)
          InfoDockClear(
            child: _Pager(
              count: _columns.length,
              active: _focused,
              onTap: _openTabsView,
            ),
          ),
        Expanded(
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: _CvDimens.padding),
            // Light mode's scrollbar thumb rule is more specific, so the thumb flips to black.
            child: ScrollbarTheme(
              data: ScrollbarThemeData(
                thickness: const WidgetStatePropertyAll(6),
                radius: const Radius.circular(10),
                trackColor: const WidgetStatePropertyAll(Colors.transparent),
                trackBorderColor:
                    const WidgetStatePropertyAll(Colors.transparent),
                thumbColor: WidgetStateProperty.resolveWith(
                  (states) => (c.isLight ? Colors.black : Colors.white)
                      .withValues(
                          alpha: states.contains(WidgetState.hovered)
                              ? 0.2
                              : 0.12),
                ),
              ),
              child: Scrollbar(
                controller: _stripScroll,
                thumbVisibility: true,
                child: NotificationListener<ScrollMetricsNotification>(
                  onNotification: (n) {
                    if (n.depth == 0) _shown.recheck();
                    return false;
                  },
                  child: SingleChildScrollView(
                    key: _stripKey,
                    controller: _stripScroll,
                    scrollDirection: Axis.horizontal,
                    padding: const EdgeInsets.symmetric(
                            horizontal: _CvDimens.padding) +
                        InfoDockInset.of(context),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        for (var i = 0; i < _columns.length; i++) ...[
                          _DesktopColumnSlot(
                            key: ValueKey('cvcol_${_columns[i].key}'),
                            index: i,
                            total: _columns.length,
                            desc: _columns[i],
                            titleWidget: _columnTitleWidget(
                                context, _columns[i], titleStyle),
                            icon: _columnIcon(context, _columns[i]),
                            focused: i == _focused,
                            transparent: transparentColumns,
                            dimmed: _dragActive && _dragIndex == i,
                            onClose: () => _removeColumn(_columns[i]),
                            onFocus: () => _focusColumn(i),
                            onDragDown: (e, boundaryCtx) =>
                                _onColumnHeaderDown(i, e, boundaryCtx),
                            onDragMove: _onColumnHeaderMove,
                            onDragEnd: _onColumnHeaderUp,
                            onAtBottomChanged: _atBottomHandlerFor(_columns[i]),
                            shown: _shown,
                          ),
                          const SizedBox(width: _CvDimens.gap),
                        ],
                        if (_pickerOpen)
                          _PickerColumn(
                            rows: _availableRows(
                                context, channels, pms, groups, pmOnly),
                            onPick: _addPickedColumn,
                            onClose: () => setState(() => _pickerOpen = false),
                          )
                        else
                          _AddColumnButton(
                            c: c,
                            width: _CvDimens.addColumn,
                            onTap: _openAddColumn,
                          ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }

  Widget _buildMobile(
    NymColors c,
    List<ChannelEntry> channels,
    List<PMConversation> pms,
    List<Group> groups,
    bool pmOnly,
    bool transparentColumns,
  ) {
    final pageCount = _columns.length + 1;
    final focusedDesc =
        _focused >= 0 && _focused < _columns.length ? _columns[_focused] : null;
    return DuoRailItems(
      order: 1,
      active: DuoScope.railOf(context) && focusedDesc != null,
      items: [
        DuoRailItem(
            id: 'column-prev',
            label: tr('Previous column'),
            svg: NymIcons.chevronLeft,
            onTap: _focused > 0 ? () => _stepFocused(-1) : null),
        DuoRailItem(
            id: 'column-next',
            label: tr('Next column'),
            svg: NymIcons.chevronRight,
            onTap: _focused < _columns.length - 1
                ? () => _stepFocused(1)
                : null),
        if (focusedDesc != null)
          DuoRailItem(
              id: 'column-close',
              label: tr('Remove column'),
              svg: NymIcons.close,
              onTap: () => _removeColumn(focusedDesc)),
      ],
      child: PageView.builder(
      controller: _pageController,
      // No touch paging between columns (as in the PWA), freeing horizontal drags for row swipes.
      physics: const NeverScrollableScrollPhysics(),
      itemCount: pageCount,
      onPageChanged: (i) {
        if (i < _columns.length && i != _focused) {
          setState(() => _focused = i);
          _syncFocusedView();
        }
      },
      itemBuilder: (context, i) {
        if (i >= _columns.length) {
          // On mobile the picker is the trailing full snap page.
          if (_pickerOpen) {
            return _PickerColumn(
              mobile: true,
              rows: _availableRows(context, channels, pms, groups, pmOnly),
              onPick: _addPickedColumn,
              onClose: () => setState(() => _pickerOpen = false),
            );
          }
          return _AddColumnButton(
            c: c,
            width: double.infinity,
            onTap: _openAddColumn,
          );
        }
        final desc = _columns[i];
        return _MobileColumn(
          index: i,
          total: _columns.length,
          desc: desc,
          transparent: transparentColumns,
          onClose: () => _removeColumn(desc),
          onPrev: () => _stepFocused(-1),
          onNext: () => _stepFocused(1),
          onOpenTabs: _openTabsView,
          onAtBottomChanged: _atBottomHandlerFor(desc),
          shown: _shown,
        );
      },
    ));
  }
}

/// Desktop column slot: a [Listener] focuses on any click, bypassing the rows' gesture recognizers.
class _DesktopColumnSlot extends StatefulWidget {
  const _DesktopColumnSlot({
    super.key,
    required this.index,
    required this.total,
    required this.desc,
    required this.titleWidget,
    required this.icon,
    required this.focused,
    required this.transparent,
    required this.dimmed,
    required this.onClose,
    required this.onFocus,
    required this.onDragDown,
    required this.onDragMove,
    required this.onDragEnd,
    this.onAtBottomChanged,
    this.shown,
  });

  final int index;
  final int total;
  final _ColumnDesc desc;
  final Widget titleWidget;
  final Widget icon;
  final bool focused;
  final bool transparent;

  final bool dimmed;
  final VoidCallback onClose;
  final VoidCallback onFocus;

  final void Function(PointerDownEvent event, BuildContext boundaryContext)
      onDragDown;
  final void Function(PointerMoveEvent event) onDragMove;
  final VoidCallback onDragEnd;

  final ValueChanged<bool>? onAtBottomChanged;

  final _ShownColumns? shown;

  @override
  State<_DesktopColumnSlot> createState() => _DesktopColumnSlotState();
}

class _DesktopColumnSlotState extends State<_DesktopColumnSlot> {
  final GlobalKey _boundaryKey = GlobalKey();

  /// True while a pointer-down started on the close button, so closing never focuses the column first.
  bool _closePressed = false;

  @override
  Widget build(BuildContext context) {
    final column = _DeckColumn(
      desc: widget.desc,
      titleWidget: widget.titleWidget,
      icon: widget.icon,
      focused: widget.focused,
      transparent: widget.transparent,
      mobile: false,
      index: widget.index,
      total: widget.total,
      onClose: widget.onClose,
      // The deepest Listener sees the pointer first, flagging it before the focus Listener.
      onCloseDown: () => _closePressed = true,
      onHeaderDown: (e) {
        final ctx = _boundaryKey.currentContext;
        if (ctx != null) widget.onDragDown(e, ctx);
      },
      onHeaderMove: widget.onDragMove,
      onHeaderUp: widget.onDragEnd,
      onAtBottomChanged: widget.onAtBottomChanged,
      shown: widget.shown,
    );

    // Any click focuses the column, except on the close button.
    return Listener(
      behavior: HitTestBehavior.translucent,
      onPointerDown: (_) {
        if (_closePressed) {
          _closePressed = false;
          return;
        }
        widget.onFocus();
      },
      child: AnimatedOpacity(
        duration: NymMotion.transition,
        curve: NymMotion.curve,
        opacity: widget.dimmed ? 0.4 : 1.0,
        child: RepaintBoundary(key: _boundaryKey, child: column),
      ),
    );
  }
}

class _MobileColumn extends StatelessWidget {
  const _MobileColumn({
    required this.index,
    required this.total,
    required this.desc,
    required this.transparent,
    required this.onClose,
    required this.onPrev,
    required this.onNext,
    required this.onOpenTabs,
    this.onAtBottomChanged,
    this.shown,
  });

  final int index;
  final int total;
  final _ColumnDesc desc;
  final bool transparent;
  final VoidCallback onClose;
  final VoidCallback onPrev;
  final VoidCallback onNext;
  final VoidCallback onOpenTabs;

  final ValueChanged<bool>? onAtBottomChanged;

  final _ShownColumns? shown;

  @override
  Widget build(BuildContext context) {
    return _DeckColumn(
      desc: desc,
      titleWidget: const SizedBox.shrink(),
      icon: const SizedBox.shrink(),
      focused: false,
      transparent: transparent,
      mobile: true,
      index: index,
      total: total,
      onClose: onClose,
      onPrev: onPrev,
      onNext: onNext,
      onOpenTabs: onOpenTabs,
      onAtBottomChanged: onAtBottomChanged,
      shown: shown,
    );
  }
}

class _DeckColumn extends ConsumerStatefulWidget {
  const _DeckColumn({
    required this.desc,
    required this.titleWidget,
    required this.icon,
    required this.focused,
    required this.transparent,
    required this.mobile,
    required this.index,
    required this.total,
    required this.onClose,
    this.onCloseDown,
    this.onPrev,
    this.onNext,
    this.onOpenTabs,
    this.onHeaderDown,
    this.onHeaderMove,
    this.onHeaderUp,
    this.onAtBottomChanged,
    this.shown,
  });

  final _ColumnDesc desc;
  final Widget titleWidget;
  final Widget icon;

  final bool focused;
  final bool transparent;
  final bool mobile;
  final int index;
  final int total;
  final VoidCallback onClose;

  /// Fired before the slot's click-to-focus Listener sees the event.
  final VoidCallback? onCloseDown;

  final VoidCallback? onPrev;
  final VoidCallback? onNext;

  final VoidCallback? onOpenTabs;

  /// Raw pointer plumbing over the header drag region, which excludes the close button.
  final void Function(PointerDownEvent event)? onHeaderDown;
  final void Function(PointerMoveEvent event)? onHeaderMove;
  final VoidCallback? onHeaderUp;

  /// Reports at-bottom transitions for the deck's read gate.
  final ValueChanged<bool>? onAtBottomChanged;

  final _ShownColumns? shown;

  @override
  ConsumerState<_DeckColumn> createState() => _DeckColumnState();
}

class _DeckColumnState extends ConsumerState<_DeckColumn> {
  /// Lets a quote tap jump this column to an off-screen message.
  final ItemScrollController _itemScroll = ItemScrollController();
  final ItemPositionsListener _positions = ItemPositionsListener.create();
  final AnchoredUnits _anchors = AnchoredUnits();
  late final ListAnchorKeeper _keeper =
      ListAnchorKeeper(controller: _itemScroll, units: _anchors);
  late final BottomFollow _follow = BottomFollow()
    ..anchor = (() => _anchors.anchor ?? 0);
  bool _followArmed = false;
  final ReaderAway _reader = ReaderAway();
  late final HoldCatchUp _catchUp;
  final OwnSend _own = OwnSend();
  final OwnPollSend _ownPolls = OwnPollSend();
  final VisibleMessagesMemo _visible = VisibleMessagesMemo();
  bool _ownPin = false;
  Map<int, String> _unitByIndex = const {};
  _ColumnGroups? _groups;
  int _seenScrolls = 0;
  bool _listBuilt = false;
  ({String unit, double alignment})? _restore;
  static const double _bottomInset = 10;

  double _viewportHeight = 0;
  bool _atBottom = true;
  final ValueNotifier<bool> _showScrollButton = ValueNotifier(false);

  /// Detects appended messages for autoscroll.
  int _lastRowCount = 0;

  late final ChatNavListBinding _nav =
      ChatNavListBinding(ref, _positions, inset: _bottomInset)
        ..readerAway = (() => _reader.away);
  late final ChatNavService _navService;
  String? _navBreak;
  final DayFloatController _dayFloat = DayFloatController();
  final GlobalKey _floatHost = GlobalKey();
  final DayFloatCover _navDivider = DayFloatCover();

  @override
  void initState() {
    super.initState();
    _catchUp = HoldCatchUp(
        reader: _reader, atBottom: () => _atBottom, toBottom: _scrollToBottom);
    _positions.itemPositions.addListener(_onPositionsChanged);
    _navService = ref.read(chatNavProvider);
    _nav.onScreen = _isShown;
    widget.shown?.addListener(_onShown);
  }

  bool _isShown() => widget.shown?.has(widget.desc) ?? true;

  void _onShown() {
    if (_isShown()) _nav.recheck();
  }

  @override
  void didUpdateWidget(covariant _DeckColumn old) {
    super.didUpdateWidget(old);
    if (old.shown != widget.shown) {
      old.shown?.removeListener(_onShown);
      widget.shown?.addListener(_onShown);
    }
    if (old.desc.storageKey != widget.desc.storageKey) {
      _navService.release(old.desc.storageKey);
      // A repurposed column re-renders pinned to the newest message.
      _lastRowCount = 0;
      _atBottom = true;
      _showScrollButton.value = false;
      _restore = null;
      _groups = null;
      _keeper.reset();
      _reader.reset();
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        if (_itemScroll.isAttached) _jumpToNewest();
        widget.onAtBottomChanged?.call(true);
      });
    }
  }

  @override
  void dispose() {
    _catchUp.dispose();
    _positions.itemPositions.removeListener(_onPositionsChanged);
    widget.shown?.removeListener(_onShown);
    _navService.release(widget.desc.storageKey);
    _nav.dispose();
    _dayFloat.dispose();
    _showScrollButton.dispose();
    super.dispose();
  }

  /// At-bottom at <120px; index 0's edge rests 10px inside the viewport.
  void _onPositionsChanged() {
    final positions = _positions.itemPositions.value;
    if (positions.isEmpty) return;
    _nav.update();
    ItemPosition? newest;
    final newestIndex = _groups?.offset ?? 0;
    for (final p in positions) {
      if (p.index == newestIndex) {
        newest = p;
        break;
      }
    }
    final double distanceFromBottom;
    if (newest == null) {
      distanceFromBottom = 100000;
    } else if (_viewportHeight <= 0) {
      distanceFromBottom = 0;
    } else {
      distanceFromBottom = 10 - newest.itemLeadingEdge * _viewportHeight;
    }
    final atBottom = distanceFromBottom < 120;
    final showButton = bottomShown(distanceFromBottom, _showScrollButton.value);
    if (atBottom != _atBottom) widget.onAtBottomChanged?.call(atBottom);
    _atBottom = atBottom;
    _showScrollButton.value = showButton;
    final built = _groups;
    if (built != null) {
      ItemPosition? top;
      for (final p in positions) {
        if (p.itemTrailingEdge <= 0 || p.itemLeadingEdge >= 1) continue;
        if (!built.atByIndex.containsKey(p.index)) continue;
        if (top == null || p.index > top.index) top = p;
      }
      _dayFloat.update(
        topCreatedAt: top == null ? null : built.atByIndex[top.index],
        inlineVisible: top != null &&
            built.dayStarts.contains(top.index) &&
            top.itemTrailingEdge <= 1.0,
        atBottom: atBottom,
        cover: _navDivider.measure(_floatHost,
            inset: ChatNavDivider.pad),
      );
    }
  }

  void _scrollToBottom() {
    if (!_itemScroll.isAttached) return;
    ref
        .read(messageListScrollerProvider(widget.desc.storageKey))
        .animateTo(index: 0, alignment: 0);
  }

  List<Message> _messagesNow(AppState app) {
    var messages = _visible.of(app, widget.desc.storageKey);
    if (widget.desc.storageKey == BotChatController.conversationKey) {
      messages = mergeBotThreadWithInfo(
          messages, ref.read(botChatControllerProvider).infoMessages);
    }
    return messages;
  }

  List<Poll> _pollsNow(AppState app) => widget.desc.kind == _ColumnKind.channel
      ? channelPolls(app, widget.desc.storageKey.substring(1))
      : const [];

  List<_ColumnUnit> _unitsOf(AppState app, Settings settings,
      List<Message> messages, List<Poll> polls, String mentionToken) {
    final out = <_ColumnUnit>[];
    void addRun(List<Message> run) {
      if (run.isEmpty) return;
      final groups = splitGroupsByDay(
        buildMessageGroups(
          run,
          reactions: app.reactions,
          useBubbles: settings.useBubbles,
          mentionToken: mentionToken,
          breakBefore: _navBreak,
        ),
        (MessageGroupEntry e) => e.message.createdAt,
      );
      for (final g in groups) {
        out.add(_ColumnUnit.group(g));
      }
    }

    var from = 0;
    for (final poll in polls) {
      var to = from;
      while (to < messages.length &&
          messages[to].createdAt <= poll.createdAt) {
        to++;
      }
      addRun(messages.sublist(from, to));
      out.add(_ColumnUnit.poll(poll));
      from = to;
    }
    addRun(from == 0 ? messages : messages.sublist(from));
    return out;
  }

  _ColumnGroups _groupsFor(AppState app, Settings settings,
      List<Message> messages, List<Poll> polls) {
    final mentionToken = '@${_baseNym(app.selfNym)}';
    final cached = _groups;
    if (cached != null &&
        cached.rev == app.displayRev &&
        cached.count == messages.length &&
        cached.pollCount == polls.length &&
        cached.mentionToken == mentionToken &&
        cached.useBubbles == settings.useBubbles &&
        cached.breakBefore == _navBreak) {
      return cached;
    }
    final groups = _unitsOf(app, settings, messages, polls, mentionToken);
    final clock = DayClock.instance;
    String? lastDay;
    final indexById = <String, int>{};
    final indexByUnit = <String, int>{};
    final unitByIndex = <int, String>{};
    final atByIndex = <int, int>{};
    final dayStarts = <int>{};
    final offset = _slotOffset(cached, groups);
    for (var f = 0; f < groups.length; f++) {
      final revIndex = offset + groups.length - 1 - f;
      atByIndex[revIndex] = groups[f].firstAt;
      if (clock.keyOf(groups[f].firstAt) != lastDay) dayStarts.add(revIndex);
      lastDay = clock.keyOf(groups[f].lastAt);
      for (final e in groups[f].entries) {
        indexById[e.message.id] = revIndex;
      }
      final poll = groups[f].poll;
      if (poll != null) indexById[poll.id] = revIndex;
      final unit = groups[f].id;
      indexByUnit[unit] = revIndex;
      unitByIndex[revIndex] = unit;
    }
    return _groups = _ColumnGroups(
      rev: app.displayRev,
      count: messages.length,
      pollCount: polls.length,
      mentionToken: mentionToken,
      useBubbles: settings.useBubbles,
      breakBefore: _navBreak,
      groups: groups,
      indexById: indexById,
      indexByUnit: indexByUnit,
      unitByIndex: unitByIndex,
      atByIndex: atByIndex,
      dayStarts: dayStarts,
      offset: offset,
    );
  }

  static const int _slotReserve = 64;

  int _slotOffset(_ColumnGroups? prev, List<_ColumnUnit> groups) {
    if (prev == null || prev.groups.isEmpty || groups.isEmpty) {
      return _slotReserve;
    }
    final newest = prev.groups.last.id;
    for (var f = groups.length - 1, k = 0;
        f >= 0 && k <= prev.offset;
        f--, k++) {
      if (groups[f].id != newest) continue;
      return k > 0 && _split(prev.groups.last, groups[f])
          ? _slotReserve
          : prev.offset - k;
    }
    return _slotReserve;
  }

  bool _split(_ColumnUnit was, _ColumnUnit now) =>
      was.entries.isNotEmpty &&
      !now.entries.any((e) => e.message.id == was.entries.last.message.id);

  double _bottomAlignment(int index) => index == 0 || _viewportHeight <= 0
      ? 0
      : _bottomInset / _viewportHeight;

  void _jumpToNewest() {
    final newest = _groups?.offset ?? 0;
    _itemScroll.jumpTo(index: newest, alignment: _bottomAlignment(newest));
    _keeper.reset(target: newest);
  }

  void _keepAnchor() {
    if (!mounted ||
        !_listBuilt ||
        !_itemScroll.isAttached ||
        _viewportHeight <= 0) {
      return;
    }
    final scroller =
        ref.read(messageListScrollerProvider(widget.desc.storageKey));
    _reader.sync(scroller.readerJumps);
    final app = ref.read(appStateProvider);
    final messages = _messagesNow(app);
    final polls = _pollsNow(app);
    final ownMessage = _own.arrived(messages);
    final ownPoll = _ownPolls.arrived(polls, app.selfPubkey);
    if ((ownMessage || ownPoll) && !_ownPin) {
      _reader.reset();
      _ownPin = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        _ownPin = false;
        if (!mounted || !_itemScroll.isAttached) return;
        _jumpToNewest();
      });
    }
    if (scroller.scrollCount != _seenScrolls) {
      _seenScrolls = scroller.scrollCount;
      _keeper.reset();
    }
    if (scroller.animating) return;
    final before = _groups;
    final built =
        _groupsFor(app, ref.read(settingsProvider), messages, polls);
    final positions = _positions.itemPositions.value;
    ItemPosition? newest;
    final newestIndex = before?.offset ?? 0;
    for (final p in positions) {
      if (p.index == newestIndex) {
        newest = p;
        break;
      }
    }
    final follow = !_reader.away &&
        newest != null &&
        _bottomInset - newest.itemLeadingEdge * _viewportHeight < 120;
    final moved = before == null ||
        before.groups.isEmpty ||
        built.indexByUnit[before.groups.last.id] != before.offset;
    if (follow && !moved) {
      if (ref.read(settingsProvider).autoscroll) {
        _follow.armed = true;
        _followArmed = true;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          _follow.armed = false;
        });
      }
      return;
    }
    final old = _unitByIndex;
    _keeper.keep(
      positions: positions,
      unitAt: (index) => old[index],
      indexOf: (unit) => built.indexByUnit[unit],
      viewportHeight: _viewportHeight,
      bottomInset: _bottomInset,
      follow: follow,
      newestIndex: newestIndex,
      newestTo: built.offset,
      newestUnitTo:
          built.groups.isEmpty ? null : built.groups.last.id,
    );
  }

  void _rememberForThread() {
    if (!_listBuilt || _viewportHeight <= 0) return;
    ItemPosition? nearest;
    for (final p in _positions.itemPositions.value) {
      if (nearest == null || p.itemLeadingEdge < nearest.itemLeadingEdge) {
        nearest = p;
      }
    }
    if (nearest == null) return;
    if (nearest.index == (_groups?.offset ?? 0) &&
        nearest.itemLeadingEdge >= -0.01) {
      _restore = null;
      return;
    }
    final unit = _unitByIndex[nearest.index];
    if (unit == null) return;
    var alignment = _anchors.edgeOf(unit) ?? nearest.itemLeadingEdge;
    if (nearest.index == 0) alignment -= _bottomInset / _viewportHeight;
    _restore = (unit: unit, alignment: alignment);
  }

  ({int index, double alignment})? _takeRestore(
      Map<String, int> indexByUnit) {
    final restore = _restore;
    _restore = null;
    if (restore == null) return null;
    final index = indexByUnit[restore.unit];
    if (index == null) return null;
    return (index: index, alignment: restore.alignment);
  }

  bool _onScroll(ScrollNotification n) {
    if (!_keeper.retargeting) {
      _reader
        ..sync(ref
            .read(messageListScrollerProvider(widget.desc.storageKey))
            .readerJumps)
        ..observe(n);
    }
    _keeper.observe(n);
    hideKeyboardOnDrag(context, n);
    if (n.depth == 0) _dayFloat.observe(n);
    if ((n is ScrollUpdateNotification && n.dragDetails != null) ||
        n is UserScrollNotification) {
      _nav.userScrolled();
    }
    if (n is ScrollEndNotification &&
        _keeper.pending &&
        !_keeper.retargeting) {
      _keeper.pending = false;
      _keepAnchor();
    }
    return false;
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final transparent = widget.transparent;
    final mobile = widget.mobile;
    final settings = ref.watch(settingsProvider);
    ref.listen(appStateProvider.select((s) => s.displayRev),
        (_, _) => _keepAnchor());
    ref.listen(activeThreadProvider, (prev, next) {
      final key = widget.desc.storageKey;
      if (next != null &&
          next.view.storageKey == key &&
          (prev == null || prev.view.storageKey != key)) {
        _rememberForThread();
      }
    });
    // Rebuild on display revision and self-nym only, not every ambient emit.
    ref.watch(appStateProvider.select((s) => (s.displayRev, s.selfNym)));
    final app = ref.read(appStateProvider);
    // Columns use the same filtered view as the single chat (blocked users, keywords, spam).
    var messages = _visible.of(app, widget.desc.storageKey);
    // Merge the bot engine's local-only info bubbles, which never enter the shared store.
    if (widget.desc.storageKey == BotChatController.conversationKey) {
      messages = mergeBotThreadWithInfo(
          messages, ref.watch(botChatControllerProvider).infoMessages);
    }

    // Autoscroll new messages while at bottom, unless `settings.autoscroll` is off.
    final polls = _pollsNow(app);
    final rows = messages.length + polls.length;
    _own.prime(messages);
    _ownPolls.prime(polls);
    if (rows != _lastRowCount) {
      final added = rows > _lastRowCount;
      _lastRowCount = rows;
      if (added &&
          settings.autoscroll &&
          _atBottom &&
          !_reader.away &&
          !_followArmed) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted &&
              _atBottom &&
              !_reader.away &&
              _itemScroll.isAttached) {
            _jumpToNewest();
          }
        });
      }
    }
    _followArmed = false;

    // An open thread for this conversation swaps the list for the in-place ThreadView.
    final focusedThread = ref.watch(activeThreadProvider);
    final parkedThread = ref.watch(columnThreadsProvider
        .select((m) => m[widget.desc.storageKey]));
    final activeThread = focusedThread != null &&
            focusedThread.view.storageKey == widget.desc.storageKey
        ? focusedThread
        : parkedThread;
    final threadOpen = activeThread != null && appThreadsEnabled;

    final showFocus = widget.focused && !mobile;
    if (threadOpen || rows == 0) _listBuilt = false;

    final body = AnimatedContainer(
      duration: NymThemeSwap.motion(context, NymMotion.transition),
      curve: NymMotion.curve,
      decoration: BoxDecoration(
        // The columns wallpaper clears only backgrounds; border, shadow and glass header remain.
        color: transparent ? Colors.transparent : c.bgSecondary,
        borderRadius: mobile ? null : NymRadius.rmd,
        border: mobile
            ? null
            : Border.all(color: showFocus ? c.primary : c.glassBorder),
        boxShadow: showFocus
            ? [BoxShadow(color: c.primaryA(0.1), blurRadius: 20)]
            : mobile
                ? null
                : [
                    BoxShadow(
                      color:
                          Colors.black.withValues(alpha: c.isLight ? 0.1 : 0.4),
                      offset: const Offset(0, 4),
                      blurRadius: 16,
                    ),
                  ],
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(
        children: [
          _buildHeader(c, mobile),
          Expanded(
            child: threadOpen
                ? ThreadView(
                    key: ValueKey(activeThread),
                    thread: activeThread,
                    showTyping: false,
                    columnsMode: true,
                    onScreen: _isShown,
                    screenChanges: widget.shown)
                : ColoredBox(
              color: transparent
                  ? Colors.transparent
                  : (c.isLight
                      ? const Color(0x4DFFFFFF)
                      : const Color(0x26000000)),
              child: Stack(
                key: _floatHost,
                children: [
                  Positioned.fill(
                    child: rows == 0
                        // Shimmer then empty note, keyed on the storage key so re-pointing replays it.
                        ? _DeckEmptyOrLoading(
                            key: ValueKey('cvempty_${widget.desc.storageKey}'),
                            useBubbles: settings.useBubbles,
                            emptyNote: _emptyNoteText(),
                          )
                        : Builder(builder: (context) {
                            // Same MessageGroup path as the single view, so bubble columns get the gliding group avatar.
                            _navBreak = _nav.prepare(
                                widget.desc.storageKey, messages);
                            final built =
                                _groupsFor(app, settings, messages, polls);
                            final groups = built.groups;
                            final scroller = ref.read(
                                messageListScrollerProvider(
                                    widget.desc.storageKey));
                            scroller.bind(_itemScroll, built.indexById,
                                newest: built.offset,
                                newestAlignment: () =>
                                    _bottomAlignment(built.offset));
                            _nav.bind(built.indexById,
                                built.offset + groups.length - 1,
                                newestIndex: built.offset);
                            _nav.observeLive(messages,
                                away: !_atBottom ||
                                    !ref
                                        .read(appStateProvider.notifier)
                                        .appVisible ||
                                    !_isShown(),
                                shown: _isShown());
                            _nav.afterBuild(scroller);
                            _unitByIndex = built.unitByIndex;
                            final restore = _listBuilt
                                ? null
                                : _takeRestore(built.indexByUnit);
                            if (!_listBuilt) {
                              _listBuilt = true;
                              _seenScrolls = scroller.scrollCount;
                              _reader
                                ..sync(scroller.readerJumps)
                                ..reset();
                              _keeper.reset(
                                target: restore?.index ?? built.offset,
                                anchorUnit: restore == null
                                    ? null
                                    : built.unitByIndex[restore.index],
                              );
                            }
                            return LayoutBuilder(
                                builder: (context, constraints) {
                              _viewportHeight = constraints.maxHeight;
                              _nav.viewport = constraints.maxHeight;
                              return NotificationListener<ScrollNotification>(
                                onNotification: _onScroll,
                                child: MessageSelection(
                                builder: (keepAlives) => ScrollablePositionedList.builder(
                                addAutomaticKeepAlives: keepAlives,
                                itemScrollController: _itemScroll,
                                itemPositionsListener: _positions,
                                reverse: true,
                                physics: KeepReadingPhysics(follow: _follow),
                                initialScrollIndex:
                                    restore?.index ?? built.offset,
                                initialAlignment: restore?.alignment ??
                                    _bottomAlignment(built.offset),
                                padding: const EdgeInsets.all(10),
                                itemCount: built.offset + groups.length,
                                itemBuilder: (context, revIndex) {
                                  if (revIndex < built.offset) {
                                    return const SizedBox.shrink();
                                  }
                                  final unit = groups[
                                      built.offset + groups.length - 1 - revIndex];
                                  final entries = unit.entries;
                                  final poll = unit.poll;
                                  final unitId = built.unitByIndex[revIndex]!;
                                  // Per-row RepaintBoundary, keyed by the group's lead id so appends don't restart snap-in animations.
                                  final Widget group = poll != null
                                      ? PollCard(
                                          poll: poll,
                                          settings: settings,
                                          columnsMode: true,
                                          scrollKey: widget.desc.storageKey,
                                          onReactionPicker: (msg) =>
                                              showReactionPicker(
                                                  this.context, ref, msg))
                                      : MessageGroup(
                                      entries: entries,
                                      settings: settings,
                                      columnsMode: true,
                                      // Jump within this column on a quote tap.
                                      scrollKey: widget.desc.storageKey,
                                      onReactionPicker: (msg) =>
                                          showReactionPicker(
                                              this.context, ref, msg),
                                      trailingFor: widget.desc.storageKey == BotChatController.conversationKey
                                          ? (m) => botRunTrailing(m, context.nym)
                                          : null,
                                    );
                                  final Widget row = AnchoredUnit(
                                      id: unitId,
                                      units: _anchors,
                                      child: Column(
                                        crossAxisAlignment:
                                            CrossAxisAlignment.stretch,
                                        children: [
                                          if (built.dayStarts
                                              .contains(revIndex))
                                            DaySeparator(
                                              createdAt:
                                                  built.atByIndex[revIndex]!,
                                              useBubbles:
                                                  settings.useBubbles,
                                            ),
                                          if (_navBreak != null &&
                                              entries.isNotEmpty &&
                                              entries.first.message.id ==
                                                  _navBreak)
                                            ChatNavDivider(
                                                cover: _navDivider),
                                          KeyedSubtree(
                                              key: const ValueKey('unit'),
                                              child: group),
                                        ],
                                      ),
                                    );
                                  return RepaintBoundary(
                                    key: ValueKey(unitId),
                                    child: poll != null
                                        ? MessageSelection.plain(
                                            PointerInput.mouseOf(context), row)
                                        : MessageSelection.item(context, row),
                                  );
                                },
                              )),
                              );
                            });
                          }),
                  ),
                  if (rows > 0)
                    Positioned(
                      top: DayLabels.floatTopPx.toDouble(),
                      left: 0,
                      right: 0,
                      child: Center(
                        child: DayFloatLabel(controller: _dayFloat),
                      ),
                    ),
                  if (rows > 0)
                    Positioned(
                      left: ChatFabs.rightColumn,
                      right: fabRight(0, true),
                      bottom: 0,
                      child: ChatFloatInset(
                        child: Align(
                          alignment: Alignment.bottomRight,
                          child: ValueListenableBuilder<bool>(
                            valueListenable: _showScrollButton,
                            builder: (context, show, _) => ChatNavFabs(
                              binding: _nav,
                              slot: 36,
                              bottom: show
                                  ? ColumnScrollBottomFab(onTap: _scrollToBottom)
                                  : null,
                            ),
                          ),
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ),
          TypingIndicatorRow(
              storageKey: widget.desc.storageKey,
              threadRoot: threadOpen ? activeThread.rootId : null),
        ],
      ),
    );

    if (mobile) return body;
    final kv = ref.read(keyValueStoreProvider);
    return SizedBox(
      width: _CvDimens.column,
      child: Stack(
        children: [
          Positioned.fill(child: body),
          Positioned(
            top: 0,
            bottom: 0,
            right: 0,
            width: 6,
            child: Semantics(
              label: tr('Resize columns'),
              value: '${_CvDimens.column.round()}',
              slider: true,
              child: KeyResizer(
                onStep: (dx) {
                  cvColumnWidth.value = clampColumnWidth(
                          cvColumnWidth.value + dx,
                          textSize: settings.textSize)
                      .toDouble();
                  kv.setString(StorageKeys.columnWidth,
                      '${cvColumnWidth.value.round()}');
                },
                child: MouseRegion(
                  cursor: SystemMouseCursors.resizeColumn,
                  child: GestureDetector(
                    key: ValueKey('cvColumnResizer-${widget.desc.storageKey}'),
                    behavior: HitTestBehavior.opaque,
                    dragStartBehavior: DragStartBehavior.down,
                    onHorizontalDragUpdate: (d) => cvColumnWidth.value =
                        clampColumnWidth(cvColumnWidth.value + d.delta.dx,
                                textSize: settings.textSize)
                            .toDouble(),
                    onHorizontalDragEnd: (_) => kv.setString(
                        StorageKeys.columnWidth,
                        '${cvColumnWidth.value.round()}'),
                    child: const SizedBox.expand(),
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  /// Columns always use the generic empty note, not the single view's channel-specific one.
  String _emptyNoteText() => tr('No recent messages');

  String _baseNym(String nym) => splitNymSuffix(nym).base;

  /// Desktop: grip, icon, title (drag region) and close; mobile: dots, prev/next arrows and close.
  Widget _buildHeader(NymColors c, bool mobile) {
    final children = <Widget>[];

    if (mobile) {
      children.add(Expanded(
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: widget.onOpenTabs,
          child: SizedBox(
            height: 20,
            child: _HeaderDots(count: widget.total, active: widget.index),
          ),
        ),
      ));
      if (DuoScope.railOf(context)) {
        return _headerContainer(c, Row(children: children));
      }
      children.add(const SizedBox(width: 8));
      children.add(_HeaderIconButton(
        svg: NymIcons.chevronLeft,
        tooltip: tr('Previous column'),
        enabled: widget.index > 0,
        onTap: widget.onPrev,
      ));
      children.add(const SizedBox(width: 8));
      children.add(_HeaderIconButton(
        svg: NymIcons.chevronRight,
        tooltip: tr('Next column'),
        enabled: widget.index < widget.total - 1,
        onTap: widget.onNext,
      ));
      children.add(const SizedBox(width: 8));
      children.add(_buildCloseButton(c));
      return _headerContainer(c, Row(children: children));
    }

    children.add(_DragHandle(color: c.textDim));
    children.add(const SizedBox(width: 8));
    children.add(widget.icon);
    children.add(const SizedBox(width: 8));
    children.add(Expanded(child: widget.titleWidget));

    Widget dragRegion = Row(children: children);
    if (widget.onHeaderDown != null) {
      // Raw listener (no gesture arena) so the deck can run its 5px-threshold drag.
      dragRegion = Listener(
        behavior: HitTestBehavior.opaque,
        onPointerDown: widget.onHeaderDown,
        onPointerMove: widget.onHeaderMove,
        onPointerUp: (_) => widget.onHeaderUp?.call(),
        onPointerCancel: (_) => widget.onHeaderUp?.call(),
        child: dragRegion,
      );
    }
    dragRegion = MouseRegion(
      cursor: SystemMouseCursors.grab,
      child: dragRegion,
    );

    return _headerContainer(
      c,
      Row(
        children: [
          Expanded(child: dragRegion),
          const SizedBox(width: 8),
          _buildCloseButton(c),
        ],
      ),
    );
  }

  Widget _buildCloseButton(NymColors c) {
    Widget btn = _HoverCloseButton(
      tooltip: tr('Remove column'),
      size: 16,
      hoverColor: c.danger,
      onTap: widget.onClose,
    );
    final down = widget.onCloseDown;
    if (down != null) {
      // Deeper Listeners see the pointer first, so this fires before the slot's focus Listener.
      btn = Listener(onPointerDown: (_) => down(), child: btn);
    }
    return btn;
  }

  /// Stays glass under the columns wallpaper.
  Widget _headerContainer(NymColors c, Widget child) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: c.glassBg,
        border: Border(bottom: BorderSide(color: c.glassBorder)),
      ),
      child: DuoClear(child: child),
    );
  }
}

/// Empty-column shimmer settling into the empty note after about 3s; same flow as the single view.
class _DeckEmptyOrLoading extends StatefulWidget {
  const _DeckEmptyOrLoading({
    super.key,
    required this.useBubbles,
    required this.emptyNote,
  });

  final bool useBubbles;

  final String emptyNote;

  @override
  State<_DeckEmptyOrLoading> createState() => _DeckEmptyOrLoadingState();
}

class _DeckEmptyOrLoadingState extends State<_DeckEmptyOrLoading> {
  static const _settle = Duration(seconds: 3);

  Timer? _timer;
  bool _settled = false;

  @override
  void initState() {
    super.initState();
    _timer = Timer(_settle, () {
      if (mounted) setState(() => _settled = true);
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (!_settled) {
      return MessageSkeleton(useBubbles: widget.useBubbles);
    }
    final c = context.nym;
    return Center(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 24),
        child: Text(
          widget.emptyNote,
          textAlign: TextAlign.center,
          style: TextStyle(color: c.textDim, fontSize: 13),
        ),
      ),
    );
  }
}

class _DragHandle extends StatefulWidget {
  const _DragHandle({required this.color});
  final Color color;

  @override
  State<_DragHandle> createState() => _DragHandleState();
}

class _DragHandleState extends State<_DragHandle> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return MouseRegion(
      cursor: SystemMouseCursors.grab,
      onEnter: (_) => setState(() => _hover = true),
      onExit: (_) => setState(() => _hover = false),
      child: SizedBox(
        width: 14,
        height: 14,
        child: NymSvgIcon(
          NymIcons.dragHandle,
          size: 14,
          color: _hover ? c.textBright : widget.color,
        ),
      ),
    );
  }
}

class _GroupGlyphPainter extends CustomPainter {
  _GroupGlyphPainter({required this.color});
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final s = size.width / 24;
    final paint = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.75 * s
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    Offset p(double x, double y) => Offset(x * s, y * s);

    canvas.drawCircle(p(12, 7), 2.75 * s, paint);
    final centre = Path()
      ..moveTo(5 * s, 21 * s)
      ..relativeLineTo(0, -1.5 * s)
      ..arcToPoint(p(19, 19.5), radius: Radius.circular(7 * s), clockwise: true)
      ..lineTo(19 * s, 21 * s);
    canvas.drawPath(centre, paint);

    canvas.drawCircle(p(4.5, 9.5), 2 * s, paint);
    final left = Path()
      ..moveTo(1 * s, 20 * s)
      ..relativeLineTo(0, -1 * s)
      ..relativeArcToPoint(p(5.5, -4.35),
          radius: Radius.circular(4.5 * s), clockwise: true);
    canvas.drawPath(left, paint);

    canvas.drawCircle(p(19.5, 9.5), 2 * s, paint);
    final right = Path()
      ..moveTo(23 * s, 20 * s)
      ..relativeLineTo(0, -1 * s)
      ..relativeArcToPoint(p(-5.5, -4.35),
          radius: Radius.circular(4.5 * s), clockwise: false);
    canvas.drawPath(right, paint);
  }

  @override
  bool shouldRepaint(_GroupGlyphPainter old) => old.color != color;
}

class _HeaderDots extends StatelessWidget {
  const _HeaderDots({required this.count, required this.active});
  final int count;
  final int active;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return Align(
      alignment: Alignment.centerLeft,
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          for (var i = 0; i < count; i++)
            Container(
              width: 6,
              height: 6,
              margin: const EdgeInsets.symmetric(horizontal: 2),
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color:
                    i == active ? c.primary : c.textDim.withValues(alpha: 0.4),
              ),
            ),
        ],
      ),
    );
  }
}

/// Mobile prev/next arrow; never dimmed at the ends, where taps silently no-op.
class _HeaderIconButton extends StatefulWidget {
  const _HeaderIconButton({
    required this.svg,
    required this.tooltip,
    required this.enabled,
    required this.onTap,
  });

  final String svg;
  final String tooltip;

  /// Gates the tap only; the visual state never changes.
  final bool enabled;
  final VoidCallback? onTap;

  @override
  State<_HeaderIconButton> createState() => _HeaderIconButtonState();
}

class _HeaderIconButtonState extends State<_HeaderIconButton> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final color = _hover ? c.textBright : c.textDim;
    return NymTooltip(
      message: widget.tooltip,
      child: MouseRegion(
        onEnter: (_) => setState(() => _hover = true),
        onExit: (_) => setState(() => _hover = false),
        cursor: SystemMouseCursors.click,
        child: GestureDetector(
          onTap: widget.enabled ? widget.onTap : null,
          behavior: HitTestBehavior.opaque,
          child: Padding(
            padding: const EdgeInsets.all(2),
            child: NymSvgIcon(widget.svg, size: 16, color: color),
          ),
        ),
      ),
    );
  }
}

/// Desktop pager dots above the strip; opens the tabs view; shown only for more than one column.
class _Pager extends StatefulWidget {
  const _Pager(
      {required this.count, required this.active, required this.onTap});
  final int count;
  final int active;
  final VoidCallback onTap;

  @override
  State<_Pager> createState() => _PagerState();
}

class _PagerState extends State<_Pager> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return MouseRegion(
      cursor: SystemMouseCursors.click,
      onEnter: (_) => setState(() => _hover = true),
      onExit: (_) => setState(() => _hover = false),
      child: GestureDetector(
        onTap: widget.onTap,
        behavior: HitTestBehavior.opaque,
        child: NymTooltip(
          message: tr('Switch columns'),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(8, 12, 8, 0),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                // On pager hover every dot, including the active one, dims to 0.7 (CSS specificity).
                for (var i = 0; i < widget.count; i++)
                  AnimatedContainer(
                    duration: NymThemeSwap.motion(context, const Duration(milliseconds: 150)),
                    curve: Curves.ease,
                    width: 7,
                    height: 7,
                    margin: const EdgeInsets.symmetric(horizontal: 2),
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      color: (i == widget.active ? c.primary : c.textDim)
                          .withValues(
                              alpha: _hover
                                  ? 0.7
                                  : (i == widget.active ? 1.0 : 0.4)),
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

class _HoverCloseButton extends StatefulWidget {
  const _HoverCloseButton({
    required this.onTap,
    required this.hoverColor,
    this.size = 16,
    this.padding = const EdgeInsets.all(2),
    this.tooltip,
  });

  final VoidCallback onTap;
  final Color hoverColor;
  final double size;
  final EdgeInsets padding;
  final String? tooltip;

  @override
  State<_HoverCloseButton> createState() => _HoverCloseButtonState();
}

class _HoverCloseButtonState extends State<_HoverCloseButton> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final target = _hover ? widget.hoverColor : c.textDim;
    Widget button = MouseRegion(
      cursor: SystemMouseCursors.click,
      onEnter: (_) => setState(() => _hover = true),
      onExit: (_) => setState(() => _hover = false),
      child: GestureDetector(
        onTap: widget.onTap,
        behavior: HitTestBehavior.opaque,
        child: Padding(
          padding: widget.padding,
          child: TweenAnimationBuilder<Color?>(
            tween: ColorTween(end: target),
            duration: NymThemeSwap.motion(context, NymMotion.transition),
            curve: NymMotion.curve,
            builder: (context, color, _) => NymSvgIcon(
              NymIcons.columnClose,
              size: widget.size,
              color: color ?? target,
            ),
          ),
        ),
      ),
    );
    final t = widget.tooltip;
    if (t != null && t.isNotEmpty) {
      button = NymTooltip(message: t, child: button);
    }
    return button;
  }
}

/// In-strip add-column panel; with [mobile] it is a full carousel page.
class _PickerColumn extends StatelessWidget {
  const _PickerColumn({
    required this.rows,
    required this.onPick,
    required this.onClose,
    this.mobile = false,
  });

  final List<_PickerEntry> rows;
  final ValueChanged<_ColumnDesc> onPick;
  final VoidCallback onClose;
  final bool mobile;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return Container(
      width: mobile ? null : _CvDimens.column,
      clipBehavior: Clip.antiAlias,
      decoration: mobile
          ? BoxDecoration(color: c.bgSecondary)
          : BoxDecoration(
              color: c.bgSecondary,
              borderRadius: NymRadius.rmd,
              border: Border.all(color: c.glassBorder),
              boxShadow: [
                BoxShadow(
                  color: Colors.black.withValues(alpha: c.isLight ? 0.1 : 0.4),
                  offset: const Offset(0, 4),
                  blurRadius: 16,
                ),
              ],
            ),
      child: Column(
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: BoxDecoration(
              color: c.glassBg,
              border: Border(bottom: BorderSide(color: c.glassBorder)),
            ),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    tr('Add a column'),
                    style: TextStyle(
                      color: c.secondary,
                      fontSize: 14,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
                _HoverCloseButton(
                  tooltip: tr('Cancel'),
                  size: 16,
                  hoverColor: c.danger,
                  onTap: onClose,
                ),
              ],
            ),
          ),
          Expanded(
            child: _PickerBody(rows: rows, onPick: onPick),
          ),
        ],
      ),
    );
  }
}

/// The input grabs focus 30ms after opening.
class _PickerBody extends StatefulWidget {
  const _PickerBody({
    required this.rows,
    required this.onPick,
  });

  final List<_PickerEntry> rows;
  final ValueChanged<_ColumnDesc> onPick;

  @override
  State<_PickerBody> createState() => _PickerBodyState();
}

class _PickerBodyState extends State<_PickerBody> {
  final TextEditingController _ctrl = TextEditingController();
  final FocusNode _focusNode = FocusNode();
  Timer? _focusTimer;
  String _term = '';

  @override
  void initState() {
    super.initState();
    _focusTimer = Timer(const Duration(milliseconds: 30), () {
      if (mounted) _focusNode.requestFocus();
    });
  }

  @override
  void dispose() {
    _focusTimer?.cancel();
    _ctrl.dispose();
    _focusNode.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final f = _term.trim().toLowerCase();
    final shown = f.isEmpty
        ? widget.rows
        : widget.rows.where((r) => r.label.toLowerCase().contains(f)).toList();

    final search = Container(
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: c.glassBorder)),
      ),
      child: TextField(
        controller: _ctrl,
        focusNode: _focusNode,
        style: TextStyle(color: c.inputText, fontSize: 14),
        cursorColor: c.isLight ? Colors.black : Colors.white,
        onChanged: (v) => setState(() => _term = v),
        decoration: NymField.decoration(c,
          hint: tr('Search conversations…'),
          fontSize: 14,
          radius: NymRadius.rxs,
          contentPadding:
              const EdgeInsets.symmetric(horizontal: 12, vertical: 10)),
      ),
    );

    final Widget list = shown.isEmpty
        ? Align(
            alignment: Alignment.topCenter,
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Text(
                tr('No conversations'),
                textAlign: TextAlign.center,
                style: TextStyle(color: c.textDim, fontSize: 12),
              ),
            ),
          )
        : ListView(
            padding: const EdgeInsets.all(6),
            children: [
              for (final r in shown)
                _PickerRow(
                  icon: r.icon,
                  label: r.label,
                  desc: r.desc,
                  onTap: () => widget.onPick(r.desc),
                ),
            ],
          );

    return Column(children: [search, Expanded(child: list)]);
  }
}

class _PickerRow extends StatefulWidget {
  const _PickerRow({
    required this.icon,
    required this.label,
    required this.desc,
    required this.onTap,
  });

  final Widget icon;
  final String label;
  final _ColumnDesc desc;
  final VoidCallback onTap;

  @override
  State<_PickerRow> createState() => _PickerRowState();
}

class _PickerRowState extends State<_PickerRow> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return MouseRegion(
      cursor: SystemMouseCursors.click,
      onEnter: (_) => setState(() => _hover = true),
      onExit: (_) => setState(() => _hover = false),
      child: GestureDetector(
        onTap: widget.onTap,
        behavior: HitTestBehavior.opaque,
        child: AnimatedContainer(
          duration: NymMotion.transition,
          curve: NymMotion.curve,
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
          decoration: BoxDecoration(
            borderRadius: NymRadius.rxs,
            color: _hover
                ? Colors.white.withValues(alpha: 0.05)
                : Colors.transparent,
          ),
          child: Row(
            children: [
              SizedBox(
                width: 20,
                height: 20,
                child: Center(child: widget.icon),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Align(
                  alignment: AlignmentDirectional.centerStart,
                  child: Consumer(
                    builder: (context, ref, _) => NymLabel(
                      widget.label,
                      style: TextStyle(
                        color: switch (widget.desc.kind) {
                          _ColumnKind.channel => c.primary,
                          _ColumnKind.pm =>
                            nickTint(context, ref, widget.desc.pubkey) ??
                                c.secondary,
                          _ColumnKind.group => c.secondary,
                        },
                        fontSize: 13,
                      ),
                    ),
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

/// Reorders and removals commit live, so only select/add round-trip.
enum _TabsAction { select, add }

class _TabsResult {
  const _TabsResult.select(this.desc) : action = _TabsAction.select;
  const _TabsResult.add()
      : action = _TabsAction.add,
        desc = null;

  final _TabsAction action;
  final _ColumnDesc? desc;
}

class _TabsSheet extends StatefulWidget {
  const _TabsSheet({
    this.sheet = false,
    required this.columns,
    required this.activeDesc,
    required this.titleOf,
    required this.iconOf,
    required this.onReorder,
    required this.onRemove,
  });

  final bool sheet;
  final List<_ColumnDesc> columns;
  final _ColumnDesc? activeDesc;
  final Widget Function(_ColumnDesc) titleOf;
  final Widget Function(_ColumnDesc) iconOf;

  final void Function(int from, int to) onReorder;

  /// Resolves true when removed; the sheet stays open.
  final Future<bool> Function(_ColumnDesc) onRemove;

  @override
  State<_TabsSheet> createState() => _TabsSheetState();
}

class _TabsSheetState extends State<_TabsSheet> {
  late List<_ColumnDesc> _local;

  @override
  void initState() {
    super.initState();
    _local = List<_ColumnDesc>.from(widget.columns);
  }

  Widget _header(BuildContext context, NymColors c) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: c.glassBorder)),
      ),
      child: Row(
        children: [
          Expanded(
            child: Text(
              tr('Columns'),
              style: TextStyle(
                color: c.primary,
                fontWeight: FontWeight.w600,
                fontSize: 14,
              ),
            ),
          ),
          _HoverCloseButton(
            tooltip: tr('Close'),
            size: 18,
            padding: const EdgeInsets.all(4),
            hoverColor: c.textBright,
            onTap: () => Navigator.of(context).pop(),
          ),
        ],
      ),
    );
  }

  List<Widget> _content(BuildContext context, NymColors c) => [
        Flexible(
          child: ReorderableListView.builder(
            shrinkWrap: true,
            buildDefaultDragHandles: false,
            padding: const EdgeInsets.all(8),
            itemCount: _local.length,
            proxyDecorator: (child, index, animation) {
              final d = _local[index];
              return Material(
                type: MaterialType.transparency,
                child: _TabRow(
                  index: index,
                  active: widget.activeDesc == d,
                  dragging: true,
                  icon: widget.iconOf(d),
                  title: widget.titleOf(d),
                  onTap: () {},
                  onClose: () {},
                ),
              );
            },
            onReorderItem: (oldIndex, newIndex) {
              setState(() {
                final moved = _local.removeAt(oldIndex);
                _local.insert(newIndex, moved);
              });
              widget.onReorder(oldIndex, newIndex);
            },
            itemBuilder: (context, i) {
              final desc = _local[i];
              return _TabRow(
                key: ValueKey('cvtab_${desc.key}'),
                index: i,
                active: widget.activeDesc == desc,
                icon: widget.iconOf(desc),
                title: widget.titleOf(desc),
                onTap: () =>
                    Navigator.of(context).pop(_TabsResult.select(desc)),
                onClose: () async {
                  final removed = await widget.onRemove(desc);
                  if (removed && mounted) {
                    setState(() => _local.remove(desc));
                  }
                },
              );
            },
          ),
        ),
        Padding(
          padding: const EdgeInsets.all(8),
          child: _AddColumnButton(
            c: c,
            width: double.infinity,
            height: 44,
            hoverFill: false,
            onTap: () =>
                Navigator.of(context).pop(const _TabsResult.add()),
          ),
        ),
      ];

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    if (widget.sheet) {
      return Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          NymSheetDragRegion(child: _header(context, c)),
          ..._content(context, c),
        ],
      );
    }
    final size = MediaQuery.of(context).size;
    // Desktop centers the sheet with a 70vh cap; below 769px it is a 75vh bottom sheet.
    final desktop = size.width >= 769;
    final maxHeight = size.height * (desktop ? 0.70 : 0.75);
    return SafeArea(
      top: false,
      child: Align(
        alignment: desktop ? Alignment.center : Alignment.bottomCenter,
        child: ConstrainedBox(
          constraints: BoxConstraints(maxWidth: 520, maxHeight: maxHeight),
          child: Container(
            decoration: BoxDecoration(
              color: c.bgSecondary,
              border: Border.all(color: c.glassBorder),
              borderRadius: desktop
                  ? NymRadius.rlg
                  : const BorderRadius.vertical(
                      top: Radius.circular(NymRadius.lg),
                    ),
              boxShadow: [
                BoxShadow(
                  color: Colors.black.withValues(alpha: c.isLight ? 0.12 : 0.5),
                  blurRadius: 32,
                  offset: const Offset(0, 8),
                ),
              ],
            ),
            clipBehavior: Clip.antiAlias,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                _header(context, c),
                ..._content(context, c),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// With [dragging], renders the dashed reorder drag proxy.
class _TabRow extends StatelessWidget {
  const _TabRow({
    super.key,
    required this.index,
    required this.active,
    required this.icon,
    required this.title,
    required this.onTap,
    required this.onClose,
    this.dragging = false,
  });

  final int index;
  final bool active;
  final Widget icon;
  final Widget title;
  final VoidCallback onTap;
  final VoidCallback onClose;
  final bool dragging;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final borderColor = active ? c.primary : c.glassBorder;
    final inner = Padding(
      padding: const EdgeInsets.all(10),
      child: Row(
        children: [
          ReorderableDragStartListener(
            index: index,
            child: MouseRegion(
              cursor: SystemMouseCursors.grab,
              child: SizedBox(
                width: 16,
                height: 16,
                child: NymSvgIcon(NymIcons.dragHandle,
                    size: 16, color: c.textDim),
              ),
            ),
          ),
          const SizedBox(width: 10),
          SizedBox(width: 24, height: 24, child: Center(child: icon)),
          const SizedBox(width: 10),
          Expanded(child: title),
          _HoverCloseButton(
            tooltip: tr('Remove column'),
            size: 16,
            padding: const EdgeInsets.all(4),
            hoverColor: c.danger,
            onTap: onClose,
          ),
        ],
      ),
    );

    if (dragging) {
      return Padding(
        padding: const EdgeInsets.only(bottom: 6),
        child: Opacity(
          opacity: 0.6,
          child: CustomPaint(
            painter: _DashedBorderPainter(
              color: borderColor,
              radius: NymRadius.sm,
              strokeWidth: 1,
              fill: Colors.white.withValues(alpha: 0.03),
            ),
            child: inner,
          ),
        ),
      );
    }

    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      // No hover state in the PWA, so no ink.
      child: MouseRegion(
        cursor: SystemMouseCursors.click,
        child: GestureDetector(
          onTap: onTap,
          behavior: HitTestBehavior.opaque,
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: Colors.white.withValues(alpha: 0.03),
              borderRadius: NymRadius.rsm,
              border: Border.all(color: borderColor),
            ),
            child: inner,
          ),
        ),
      ),
    );
  }
}

/// Column scroll-to-bottom button; unlike the single-view one it has no light-mode override.
class ColumnScrollBottomFab extends StatefulWidget {
  const ColumnScrollBottomFab({super.key, required this.onTap});
  final VoidCallback onTap;

  @override
  State<ColumnScrollBottomFab> createState() => _ColumnScrollBottomFabState();
}

class _ColumnScrollBottomFabState extends State<ColumnScrollBottomFab> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final fill = _hover ? hoverBarLitFill(c) : c.glassBg;
    final border = _hover ? c.primaryA(0.30) : c.glassBorder;
    final shadow = BoxShadow(
      color: Colors.black.withValues(alpha: c.isLight ? 0.1 : 0.4),
      offset: const Offset(0, 4),
      blurRadius: 16,
    );
    final label = tr('Scroll to bottom');
    final body = MouseRegion(
      onEnter: (_) => setState(() => _hover = true),
      onExit: (_) => setState(() => _hover = false),
      child: GestureDetector(
        onTap: widget.onTap,
        child: AnimatedScale(
          scale: _hover && !MediaQuery.disableAnimationsOf(context) ? 1.1 : 1.0,
          duration: NymMotion.transition,
          curve: NymMotion.curve,
          child: Container(
            key: const ValueKey('chat-nav-bottom'),
            width: 36,
            height: 36,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: fill,
              shape: BoxShape.circle,
              border: Border.all(color: border),
              boxShadow: [shadow],
            ),
            child: NymSvgIcon(NymIcons.chevronDown, size: 20, color: c.primary),
          ),
        ),
      ),
    );
    return NymTooltip(
      message: label,
      excludeFromSemantics: true,
      child: Semantics(button: true, label: label, child: body),
    );
  }
}

/// Dashed "+ Add column" tile; only the strip tile fills on hover, via [hoverFill].
class _AddColumnButton extends StatefulWidget {
  const _AddColumnButton({
    required this.c,
    required this.onTap,
    this.width = _CvDimens.addColumn,
    this.height,
    this.hoverFill = true,
  });

  final NymColors c;
  final VoidCallback onTap;
  final double width;
  final double? height;
  final bool hoverFill;

  @override
  State<_AddColumnButton> createState() => _AddColumnButtonState();
}

class _AddColumnButtonState extends State<_AddColumnButton> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final c = widget.c;
    final borderColor = _hover ? c.primary : c.glassBorder;
    final labelColor = _hover ? c.textBright : c.textDim;
    return SizedBox(
      width: widget.width,
      height: widget.height,
      child: MouseRegion(
        onEnter: (_) => setState(() => _hover = true),
        onExit: (_) => setState(() => _hover = false),
        child: InkWell(
          key: const Key('cvAddColumn'),
          onTap: widget.onTap,
          borderRadius: NymRadius.rmd,
          child: DottedBorderBox(
            color: borderColor,
            radius: NymRadius.md,
            fill: (_hover && widget.hoverFill) ? c.primaryA(0.04) : null,
            child: Center(
              child: RotatedBox(
                quarterTurns: widget.width < 100 ? 1 : 0,
                child: Text(
                  tr('+ Add column'),
                  maxLines: 1,
                  style: TextStyle(
                    color: labelColor,
                    fontSize: widget.width < 100 ? NymType.md : 14,
                    fontWeight: FontWeight.w600,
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

class DottedBorderBox extends StatelessWidget {
  const DottedBorderBox({
    super.key,
    required this.child,
    required this.color,
    required this.radius,
    this.fill,
  });

  final Widget child;
  final Color color;
  final double radius;
  final Color? fill;

  @override
  Widget build(BuildContext context) {
    return CustomPaint(
      painter: _DashedBorderPainter(color: color, radius: radius, fill: fill),
      child: child,
    );
  }
}

class _DashedBorderPainter extends CustomPainter {
  _DashedBorderPainter({
    required this.color,
    required this.radius,
    this.fill,
    this.strokeWidth = 2,
  });

  final Color color;
  final double radius;
  final Color? fill;
  final double strokeWidth;

  @override
  void paint(Canvas canvas, Size size) {
    final inset = strokeWidth / 2;
    final rrect = RRect.fromRectAndRadius(
      Rect.fromLTWH(
          inset, inset, size.width - strokeWidth, size.height - strokeWidth),
      Radius.circular(radius),
    );
    if (fill != null) {
      canvas.drawRRect(rrect, Paint()..color = fill!);
    }
    final paint = Paint()
      ..color = color
      ..strokeWidth = strokeWidth
      ..style = PaintingStyle.stroke;
    final path = Path()..addRRect(rrect);
    const dash = 6.0, gap = 4.0;
    for (final metric in path.computeMetrics()) {
      double dist = 0;
      while (dist < metric.length) {
        canvas.drawPath(
          metric.extractPath(dist, dist + dash),
          paint,
        );
        dist += dash + gap;
      }
    }
  }

  @override
  bool shouldRepaint(_DashedBorderPainter old) =>
      old.color != color ||
      old.radius != radius ||
      old.fill != fill ||
      old.strokeWidth != strokeWidth;
}

class _ColumnUnit {
  const _ColumnUnit.group(this.entries) : poll = null;
  const _ColumnUnit.poll(Poll this.poll) : entries = const [];

  final List<MessageGroupEntry> entries;
  final Poll? poll;

  String get id => poll != null
      ? 'poll_${poll!.id}'
      : 'cvgroup_${entries.first.message.id}';
  int get firstAt => poll?.createdAt ?? entries.first.message.createdAt;
  int get lastAt => poll?.createdAt ?? entries.last.message.createdAt;
}

class _ColumnGroups {
  _ColumnGroups({
    required this.rev,
    required this.count,
    required this.pollCount,
    required this.mentionToken,
    required this.useBubbles,
    this.breakBefore,
    required this.groups,
    required this.indexById,
    required this.indexByUnit,
    required this.unitByIndex,
    required this.atByIndex,
    required this.dayStarts,
    required this.offset,
  });

  final int rev;
  final int count;
  final int pollCount;
  final String mentionToken;
  final bool useBubbles;
  final String? breakBefore;
  final List<_ColumnUnit> groups;
  final Map<String, int> indexById;
  final Map<String, int> indexByUnit;
  final Map<int, String> unitByIndex;
  final Map<int, int> atByIndex;
  final Set<int> dayStarts;
  final int offset;
}
