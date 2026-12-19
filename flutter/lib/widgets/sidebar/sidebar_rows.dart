import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../features/channels/channel_manager.dart';
import '../../features/chat_lock/chat_lock_providers.dart';
import '../../core/utils/nym_utils.dart';
import '../../features/chat_nav/chat_nav.dart' show pinKey, pinList, pinSort;
import '../../features/chat_nav/chat_nav_providers.dart';
import '../../features/groups/group_logic.dart';
import '../../features/mesh/mesh_bridge.dart'
    show MeshReach, isBluetoothMeshChannel;
import '../../features/mesh/mesh_controller.dart';
import '../../features/presence/nyms_online.dart';
import '../../features/sidebar_folders/folders.dart';
import '../../features/sidebar_folders/folders_providers.dart';
import '../../models/channel.dart';
import '../../models/group.dart';
import '../../models/pm_conversation.dart';
import '../../models/user.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../../state/settings_provider.dart';

@immutable
class SidebarRow<T> {
  const SidebarRow(this.item, this.sig);

  final T item;
  final Object sig;

  @override
  bool operator ==(Object other) => other is SidebarRow<T> && other.sig == sig;

  @override
  int get hashCode => sig.hashCode;
}

@immutable
class SidebarRows<T> {
  const SidebarRows(this.rows, {this.count = 0, this.flag = false});

  final List<SidebarRow<T>> rows;
  final int count;
  final bool flag;

  @override
  bool operator ==(Object other) =>
      other is SidebarRows<T> &&
      other.count == count &&
      other.flag == flag &&
      listEquals(other.rows, rows);

  @override
  int get hashCode => Object.hash(count, flag, Object.hashAll(rows));
}

@immutable
class _Inputs {
  const _Inputs(this.head, this.rows);

  final List<Object?> head;
  final List<Object?> rows;

  @override
  bool operator ==(Object other) =>
      other is _Inputs &&
      listEquals(other.head, head) &&
      listEquals(other.rows, rows);

  @override
  int get hashCode => Object.hash(Object.hashAll(head), Object.hashAll(rows));
}

class _ChannelInputsMemo {
  List<Object?> head = const [];
  List<Object?> rows = const [];
  int rev = 0;

  bool same(AppState s) {
    if (head.length != s.pinnedChannels.length ||
        rows.length != s.channels.length * 5) {
      return false;
    }
    var i = 0;
    for (final p in s.pinnedChannels) {
      if (head[i++] != p) return false;
    }
    i = 0;
    for (final ch in s.channels) {
      final key = ch.key;
      final storageKey = ch.storageKey;
      if (!identical(rows[i], ch) ||
          rows[i + 1] != s.blockedChannels.contains(key) ||
          rows[i + 2] != s.hiddenChannels.contains(key) ||
          rows[i + 3] != s.channelLastActivity[storageKey] ||
          rows[i + 4] != s.unreadCounts[storageKey]) {
        return false;
      }
      i += 5;
    }
    return true;
  }

  int update(AppState s) {
    if (same(s)) return rev;
    final next = <Object?>[];
    for (final ch in s.channels) {
      final key = ch.key;
      final storageKey = ch.storageKey;
      next
        ..add(ch)
        ..add(s.blockedChannels.contains(key))
        ..add(s.hiddenChannels.contains(key))
        ..add(s.channelLastActivity[storageKey])
        ..add(s.unreadCounts[storageKey]);
    }
    head = [...s.pinnedChannels];
    rows = next;
    return ++rev;
  }
}

final _channelInputsMemoProvider =
    Provider<_ChannelInputsMemo>((ref) => _ChannelInputsMemo());

final _channelInputsProvider = Provider<int>((ref) {
  final s = ref.watch(appStateProvider);
  return ref.read(_channelInputsMemoProvider).update(s);
});

String _shownMembers(AppState s, Group g, Map<String, User> users) => [
      for (final pk in g.members.where((pk) => pk != s.selfPubkey).take(3))
        '$pk|${users[pk]?.nym}|${users[pk]?.profile?.picture}',
    ].join('\n');

final _pmInputsProvider = Provider<_Inputs>((ref) {
  final s = ref.watch(appStateProvider);
  final users = ref.watch(usersProvider);
  return _Inputs([s.selfPubkey], [
    for (final c in s.pmConversations) ...[
      c,
      c.pubkey,
      c.nym,
      c.lastMessageTime,
      c.pubkey != s.selfPubkey && s.isPersonHidden(c.pubkey),
      s.unreadCounts[c.pubkey],
    ],
    for (final g in s.groups) ...[
      g,
      g.id,
      g.lastMessageTime,
      s.groupLabel(g),
      ref.read(appStateProvider.notifier).groupAccepted(g).length,
      g.avatar,
      _shownMembers(s, g, users),
      s.unreadCounts[GroupLogic.groupStorageKey(g.id)],
    ],
  ]);
});

typedef SidebarChannelSig = ({
  ChannelEntry entry,
  bool active,
  bool pinned,
  int unread,
  bool mesh
});

class SidebarPmEntry {
  SidebarPmEntry.pm(PMConversation this.pm)
      : group = null,
        lastMessageTime = pm.lastMessageTime;
  SidebarPmEntry.group(Group g)
      : pm = null,
        group = g,
        lastMessageTime = g.lastMessageTime;

  final PMConversation? pm;
  final Group? group;
  final int lastMessageTime;
  bool active = false;
  int unread = 0;
  bool mesh = false;
  bool meshRelayed = false;

  String get key => group != null
      ? 'group-${group!.id}'
      : 'pm-${pm!.pubkey.toLowerCase()}';
}

final sidebarChannelOrderProvider =
    Provider<ChannelOrder>((ref) => ChannelOrder());

final sidebarChannelRowsProvider =
    Provider<SidebarRows<ChannelEntry>>((ref) {
  ref.watch(_channelInputsProvider);
  final app = ref.read(appStateProvider);
  final view = ref.watch(currentViewProvider);
  final meshOpen = ref.watch(meshScreenOpenProvider);
  final meshRecent =
      ref.watch(meshControllerProvider.select((s) => s.meshRecentChannels));
  final sortByProximity =
      ref.watch(settingsProvider.select((s) => s.sortByProximity));
  final hideNonPinned =
      ref.watch(settingsProvider.select((s) => s.hideNonPinned));
  final location = ref.watch(userLocationProvider);
  ref.watch(chatLockRevisionProvider);
  final chatLock = ref.read(chatLockProvider);
  final activeChannelKey = (!meshOpen && view.kind == ViewKind.channel)
      ? view.id.toLowerCase()
      : '';
  final visibleChannels = app.channels
      .where((ch) => !app.blockedChannels.contains(ch.key))
      .where((ch) =>
          ch.key == kDefaultChannel ||
          ch.key == activeChannelKey ||
          (!app.hiddenChannels.contains(ch.key) &&
              !(hideNonPinned && !app.pinnedChannels.contains(ch.key))))
      .toList();
  final sorted = ref.read(sidebarChannelOrderProvider).sort(
    visibleChannels,
    ChannelSortContext(
      activeKey: activeChannelKey,
      pinned: app.pinnedChannels,
      lastActivity: app.channelLastActivity,
      unreadCounts: app.unreadCounts,
      sortByProximity: sortByProximity,
      userLocation: location,
    ),
  );
  final locked = chatLock.lockedChannels;
  final bands = [for (var i = 0; i < 5; i++) <SidebarRow<ChannelEntry>>[]];
  for (final ch in sorted) {
    final key = ch.key;
    final storageKey = ch.storageKey;
    if (locked.contains(key)) continue;
    final pinned = app.pinnedChannels.contains(key);
    final unread = app.unreadCounts[storageKey] ?? 0;
    final band = key == kDefaultChannel
        ? 0
        : pinned
            ? 1
            : key == activeChannelKey
                ? 2
                : unread > 0
                    ? 3
                    : 4;
    bands[band].add(SidebarRow(
      ch,
      (
        entry: ch,
        active: !meshOpen && view.kind == ViewKind.channel && view.id == key,
        pinned: pinned,
        unread: unread,
        mesh: isBluetoothMeshChannel(key) || meshRecent.contains(key),
      ),
    ));
  }
  return SidebarRows([
    for (final b in bands) ...b,
  ], flag: app.channels.any((ch) => ch.key != kDefaultChannel));
});

final sidebarPmRowsProvider = Provider<SidebarRows<SidebarPmEntry>>((ref) {
  ref.watch(_pmInputsProvider);
  final app = ref.read(appStateProvider);
  final view = ref.watch(currentViewProvider);
  final meshOpen = ref.watch(meshScreenOpenProvider);
  final pms = ref.read(pmListProvider);
  final groups = ref.read(groupsProvider);
  final users = ref.read(usersProvider);
  final meshReach =
      ref.watch(meshControllerProvider.select((s) => s.meshReach));
  ref.watch(chatLockRevisionProvider);
  final chatLock = ref.read(chatLockProvider);
  ref.watch(chatNavRevisionProvider);
  final byTime = <SidebarPmEntry>[
    for (final pm in pms) SidebarPmEntry.pm(pm),
    for (final g in groups) SidebarPmEntry.group(g),
  ]..sort((a, b) => b.lastMessageTime.compareTo(a.lastMessageTime));
  final entryByKey = <String, SidebarPmEntry>{
    for (final e in byTime) e.key: e,
  };
  final ordered = pinSort(
      entryByKey.keys.toList(), ref.read(chatNavProvider).pinState());
  final unread = app.unreadCounts;
  final rows = <SidebarRow<SidebarPmEntry>>[];
  for (final k in ordered) {
    if (chatLock.isConversationLocked(k)) continue;
    final e = entryByKey[k]!;
    final g = e.group;
    if (g != null) {
      e
        ..active = !meshOpen && view.kind == ViewKind.group && view.id == g.id
        ..unread = unread[GroupLogic.groupStorageKey(g.id)] ?? 0;
      final shown = _shownMembers(app, g, users);
      rows.add(SidebarRow(e, (
        g,
        app.groupLabel(g),
        ref.read(appStateProvider.notifier).groupAccepted(g).length,
        g.avatar,
        shown,
        e.active,
        e.unread,
        app.selfPubkey,
      )));
    } else {
      final pm = e.pm!;
      e
        ..active = !meshOpen && view.kind == ViewKind.pm && view.id == pm.pubkey
        ..unread = unread[pm.pubkey] ?? 0
        ..mesh = meshReach.containsKey(pm.pubkey.toLowerCase())
        ..meshRelayed =
            meshReach[pm.pubkey.toLowerCase()] == MeshReach.relayed;
      rows.add(SidebarRow(e,
          (pm.pubkey, pm.nym, e.active, e.unread, e.mesh, e.meshRelayed)));
    }
  }
  return SidebarRows(rows);
});

final nymsListClockProvider = StateProvider<int>((ref) => 0);

int nymsListNextChangeAt(WidgetRef ref) => ref.read(_nymOrderProvider).nextChange;

final sidebarNymRowsProvider = Provider<SidebarRows<User>>((ref) {
  ref.watch(nymsListClockProvider);
  final pmOnly =
      ref.watch(settingsProvider.select((s) => s.groupChatPMOnlyMode));
  final nymsList = ref.watch(nymsListUsersProvider);
  Set<String>? only;
  if (pmOnly) {
    only = {
      for (final pm in ref.watch(pmListProvider)) pm.pubkey,
      for (final g in ref.watch(groupsProvider)) ...g.members,
    };
  }
  final now = DateTime.now().millisecondsSinceEpoch;
  final self = ref.read(appStateProvider).selfPubkey;
  final users = nymsList.values.where((u) =>
      (only == null || only.contains(u.pubkey)) &&
      nymListed(u, now, selfPubkey: self));
  final controller = ref.read(nostrControllerProvider);
  final order = ref.read(_nymOrderProvider)
    ..update(users, now, controller.isVerifiedBot);
  return SidebarRows(order.rows,
      count: nymsListOnlineCount(order.users, now));
});

final _nymOrderProvider = Provider<NymListOrder>((ref) => NymListOrder());

class _NymSlot {
  _NymSlot(this.user, this.rank, this.nym)
      : name = stripPubkeySuffix(nym).toLowerCase();

  User user;
  int rank;
  String nym;
  String name;
  int seen = 0;
  int seq = 0;
  SidebarRow<User>? row;
}

int _nymRank(User u, int now) => switch (nymStatus(u, now)) {
      UserStatus.online => 0,
      UserStatus.away => 1,
      _ => 2,
    };

int _slotOrder(_NymSlot a, _NymSlot b) {
  final r = a.rank - b.rank;
  if (r != 0) return r;
  final n = a.name.compareTo(b.name);
  if (n != 0) return n;
  return a.seq - b.seq;
}

class NymListOrder {
  final Map<String, _NymSlot> _slots = {};
  List<_NymSlot> _order = [];
  int _gen = 0;
  int _seq = 0;

  @visibleForTesting
  int fullSorts = 0;

  @visibleForTesting
  int moves = 0;

  List<User> users = const [];
  List<SidebarRow<User>> rows = const [];
  int nextChange = 0;

  int _find(_NymSlot slot) {
    var lo = 0;
    var hi = _order.length;
    while (lo < hi) {
      final mid = (lo + hi) >> 1;
      if (_slotOrder(_order[mid], slot) < 0) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  }

  void update(Iterable<User> next, int now, bool Function(String) isBot) {
    final gen = ++_gen;
    final moved = <(_NymSlot, int, String)>[];
    final added = <_NymSlot>[];
    var kept = 0;
    var last = 0;
    var resequence = false;
    var soonest = 0;
    for (final u in next) {
      for (final at in [u.lastSeen, u.awayAt]) {
        final ends = at + kActiveThresholdMs;
        if (at > 0 && ends > now && (soonest == 0 || ends < soonest)) {
          soonest = ends;
        }
      }
      final nym = u.nym;
      final rank = _nymRank(u, now);
      final slot = _slots[u.pubkey];
      if (slot == null) {
        added.add(_slots[u.pubkey] = _NymSlot(u, rank, nym)
          ..seen = gen
          ..seq = last = ++_seq);
        continue;
      }
      kept++;
      if (slot.seq < last) resequence = true;
      last = slot.seq;
      slot
        ..seen = gen
        ..user = u;
      if (slot.rank != rank || slot.nym != nym) {
        moved.add((slot, rank, nym));
      }
    }
    final gone = kept == _order.length
        ? const <_NymSlot>[]
        : [for (final s in _order) if (s.seen != gen) s];
    final churn = moved.length + added.length + gone.length;
    if (resequence) {
      for (final u in next) {
        _slots[u.pubkey]!.seq = ++_seq;
      }
    }
    if (churn > 0 || resequence) {
      if (resequence ||
          _order.isEmpty ||
          churn * 8 > _order.length + added.length) {
        for (final (slot, rank, nym) in moved) {
          slot
            ..rank = rank
            ..nym = nym
            ..name = stripPubkeySuffix(nym).toLowerCase();
        }
        for (final s in gone) {
          _slots.remove(s.user.pubkey);
        }
        _order = _slots.values.toList()..sort(_slotOrder);
        fullSorts++;
      } else {
        for (final s in [...gone, for (final m in moved) m.$1]) {
          final i = _find(s);
          if (i < _order.length && identical(_order[i], s)) {
            _order.removeAt(i);
          } else {
            _order.remove(s);
          }
        }
        for (final s in gone) {
          _slots.remove(s.user.pubkey);
        }
        for (final (slot, rank, nym) in moved) {
          slot
            ..rank = rank
            ..nym = nym
            ..name = stripPubkeySuffix(nym).toLowerCase();
        }
        for (final s in [for (final m in moved) m.$1, ...added]) {
          _order.insert(_find(s), s);
          moves++;
        }
      }
    }
    nextChange = soonest;
    users = [for (final s in _order) s.user];
    rows = [
      for (final s in _order) _rowFor(s, isBot),
    ];
  }

  SidebarRow<User> _rowFor(_NymSlot s, bool Function(String) isBot) {
    final u = s.user;
    final sig = (
      u,
      s.nym,
      u.effectiveStatus(isVerifiedBot: isBot(u.pubkey)),
      u.profile?.picture,
    );
    final row = s.row;
    if (row != null && row.sig == sig) return row;
    return s.row = SidebarRow(u, sig);
  }
}

@immutable
class SidebarFolderSlice {
  const SidebarFolderSlice(this.id, this.name, this.rows, this.unread, this.label);

  final String id;
  final String name;
  final SidebarRows<Object> rows;
  final int unread;
  final String label;

  @override
  bool operator ==(Object other) =>
      other is SidebarFolderSlice &&
      other.id == id &&
      other.name == name &&
      other.unread == unread &&
      other.label == label &&
      other.rows == rows;

  @override
  int get hashCode => Object.hash(id, name, unread, label, rows);
}

@immutable
class SidebarFolderSplit {
  const SidebarFolderSplit(this.folders);

  static const SidebarFolderSplit none = SidebarFolderSplit({});

  final Map<String, SidebarFolderSlice> folders;

  @override
  bool operator ==(Object other) =>
      other is SidebarFolderSplit && mapEquals(other.folders, folders);

  @override
  int get hashCode => Object.hashAllUnordered(folders.values);
}

int _folderActivity(int? v) {
  final x = v ?? 0;
  return x > 100000000000 ? x ~/ 1000 : x;
}

final sidebarFolderSplitProvider = Provider<SidebarFolderSplit>((ref) {
  ref.watch(sidebarFoldersRevisionProvider);
  ref.watch(appStateProvider.select((s) => s.selfPubkey));
  final service = ref.watch(sidebarFoldersProvider);
  if (!service.ready) return SidebarFolderSplit.none;
  final state = service.state;
  if (state.folders.isEmpty) return SidebarFolderSplit.none;
  ref.watch(_channelInputsProvider);
  ref.watch(_pmInputsProvider);
  final app = ref.read(appStateProvider);
  final view = ref.watch(currentViewProvider);
  final meshOpen = ref.watch(meshScreenOpenProvider);
  final meshRecent =
      ref.watch(meshControllerProvider.select((s) => s.meshRecentChannels));
  final pmOnly =
      ref.watch(settingsProvider.select((s) => s.groupChatPMOnlyMode));
  final meshReach =
      ref.watch(meshControllerProvider.select((s) => s.meshReach));
  ref.watch(chatLockRevisionProvider);
  final chatLock = ref.read(chatLockProvider);
  ref.watch(chatNavRevisionProvider);
  final pins = pinList(ref.read(chatNavProvider).pinState());
  final users = ref.read(usersProvider);
  final wanted = <String>{
    for (final f in state.folders.values) ...f.items.keys,
  };
  final exists = <String>{};
  final hidden = <String>{};
  final blocked = <String>{};
  final locked = <String>{};
  final rowOf = <String, SidebarRow<Object>>{};
  final unreadOf = <String, int>{};
  final activity = <String, int>{};
  final unread = app.unreadCounts;
  final activeChannelKey = (!meshOpen && view.kind == ViewKind.channel)
      ? view.id.toLowerCase()
      : '';
  for (final ch in app.channels) {
    final r = pinKey('channel', ch.key);
    if (!wanted.contains(r) || exists.contains(r)) continue;
    final storageKey = ch.storageKey;
    exists.add(r);
    if (app.hiddenChannels.contains(ch.key)) hidden.add(r);
    if (app.blockedChannels.contains(ch.key)) blocked.add(r);
    if (chatLock.isConversationLocked(storageKey)) locked.add(r);
    final n = unread[storageKey] ?? 0;
    unreadOf[r] = n;
    activity[r] = _folderActivity(app.channelLastActivity[storageKey]);
    rowOf[r] = SidebarRow<Object>(ch, (
      entry: ch,
      active: !meshOpen && view.kind == ViewKind.channel && view.id == ch.key,
      pinned: app.pinnedChannels.contains(ch.key),
      unread: n,
      mesh: isBluetoothMeshChannel(ch.key) || meshRecent.contains(ch.key),
    ));
  }
  for (final pm in ref.read(pmListProvider)) {
    final r = pinKey('dm', pm.pubkey);
    if (!wanted.contains(r) || exists.contains(r)) continue;
    exists.add(r);
    final e = SidebarPmEntry.pm(pm);
    if (chatLock.isConversationLocked(e.key)) locked.add(r);
    e
      ..active = !meshOpen && view.kind == ViewKind.pm && view.id == pm.pubkey
      ..unread = unread[pm.pubkey] ?? 0
      ..mesh = meshReach.containsKey(pm.pubkey.toLowerCase())
      ..meshRelayed = meshReach[pm.pubkey.toLowerCase()] == MeshReach.relayed;
    unreadOf[r] = e.unread;
    activity[r] = _folderActivity(pm.lastMessageTime);
    rowOf[r] = SidebarRow<Object>(e,
        (pm.pubkey, pm.nym, e.active, e.unread, e.mesh, e.meshRelayed));
  }
  for (final g in ref.read(groupsProvider)) {
    final r = pinKey('group', g.id);
    if (!wanted.contains(r) || exists.contains(r)) continue;
    exists.add(r);
    final e = SidebarPmEntry.group(g);
    if (chatLock.isConversationLocked(e.key)) locked.add(r);
    e
      ..active = !meshOpen && view.kind == ViewKind.group && view.id == g.id
      ..unread = unread[GroupLogic.groupStorageKey(g.id)] ?? 0;
    unreadOf[r] = e.unread;
    activity[r] = _folderActivity(g.lastMessageTime);
    rowOf[r] = SidebarRow<Object>(e, (
      g,
      app.groupLabel(g),
      ref.read(appStateProvider.notifier).groupAccepted(g).length,
      g.avatar,
      _shownMembers(app, g, users),
      e.active,
      e.unread,
      app.selfPubkey,
    ));
  }
  final vis = FolderVisibility(
    exists: exists,
    hidden: hidden,
    blocked: blocked,
    locked: locked,
    active: activeChannelKey.isEmpty ? '' : pinKey('channel', activeChannelKey),
    pmOnly: pmOnly,
  );
  final ctx = {'pins': pins, 'activity': activity};
  final out = <String, SidebarFolderSlice>{};
  for (final f in folderList(state)) {
    final order = folderSort(visibleRefs(f.refs, vis), ctx);
    final total = folderUnread([for (final r in order) unreadOf[r] ?? 0]);
    out[f.id] = SidebarFolderSlice(
      f.id,
      f.name,
      SidebarRows<Object>(List.unmodifiable([for (final r in order) rowOf[r]!])),
      total.n,
      total.label,
    );
  }
  return SidebarFolderSplit(Map.unmodifiable(out));
});
