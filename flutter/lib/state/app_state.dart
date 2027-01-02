import 'dart:async';
import 'dart:collection';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart'
    show ValueNotifier, immutable, visibleForTesting;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../core/constants/event_kinds.dart';
import '../core/constants/history_window.dart';
import '../core/utils/channel_name.dart';
import '../core/utils/nym_utils.dart';
import '../features/accounts/account_host.dart';
import '../features/sync/sync_merge.dart'
    show SyncMergeCaps, tsMapMerge, tsMapNorm;
import '../features/channels/channel_manager.dart';
import '../features/commands/command_handler.dart' show NymIndex, UsersView;
import '../features/chat_tools/chat_tools.dart'
    show
        ChatToolsLimits,
        EditCandidate,
        copyRewrites,
        editHead,
        editVerdict,
        newerCopy,
        newerEdit;
import '../features/chat_nav/chat_nav_service.dart'
    show chatNavNoteEdit, chatNavNoteTrim;
import '../features/chat_tools/chat_tools_service.dart' show chatToolsHidden;
import '../features/emoji/custom_emoji.dart'
    show
        CustomEmojiPack,
        customEmojiMissingSink,
        CustomEmojiState,
        emojiPrefsProvider,
        kCustomEmojiMapKey,
        kCustomEmojiPacksKey,
        kCustomEmojiPinnedKey,
        kEmojiPackCoordRx,
        kEmojiPacksUsedKey,
        loadCustomEmojiState;
import '../features/emoji/emoji_block.dart';
import '../features/emoji/emoji_data.dart';
import '../features/sync/synced_stores.dart';
import '../features/emoji/emoji_prefetch.dart' show scheduleCustomEmojiPrefetch;
import '../features/groups/group_invited.dart';
import '../features/groups/group_logic.dart';
import '../features/i18n/i18n.dart';
import '../features/messages/avif.dart' show isAvifUrl;
import '../features/messages/bridge_block.dart';
import '../features/messages/encrypted_blob.dart';
import '../features/messages/first_msg_gate.dart';
import '../features/messages/server_quiet.dart';
import '../services/filter/content_filter.dart';
import '../features/messages/spam_filter.dart';
import '../features/notifications/notification_routing.dart';
import '../features/notifications/notify_view.dart';
import '../features/nymbot/bot_runs.dart' show anchorBotReply;
import '../features/shop/shop_purchase_policy.dart' show iosBotBuyRewrite;
import '../features/messages/trust_graph.dart';
import '../features/mesh/mesh_channel.dart' show isBluetoothMeshChannel;
import '../features/pms/last_seen.dart';
import '../features/presence/geo_presence.dart';
import '../features/presence/nyms_online.dart' show channelOnlineNyms;
import '../features/pms/pm_logic.dart';
import '../features/pms/upload_activity.dart';
import '../features/polls/poll_logic.dart';
import '../features/polls/poll_quote.dart';
import '../features/toasts/toast_center.dart';
import '../features/zaps/zap_logic.dart';
import '../models/channel.dart';
import '../models/group.dart';
import '../models/message.dart';
import '../models/nostr_event.dart';
import '../models/pm_conversation.dart';
import '../core/crypto/bitchat_react.dart';
import '../core/crypto/pow.dart' show validatedPowBits;
import '../features/messages/cross_content_flood.dart';
import '../models/poll.dart';
import '../models/user.dart';
import '../services/filter/filter_packs.dart';
import '../services/attest/attest_service.dart';
import '../services/nostr/channel_expiry.dart';
import '../services/nostr/event_mapper.dart';
import 'settings_provider.dart';

/// The verified Nymchat developer pubkey: a web-of-trust root, exempt from spam-gating.
const String kVerifiedDeveloperPubkey =
    'd49a9023a21dba1b3c8306ca369bf3243d8b44b8f0b6d1196607f7b0990fa8df';

/// The verified Nymbot pubkey: the second trust root, exempt from spam-gating.
const String kNymbotPubkey =
    'fb242a282d605f5f8141da8087a3ff0c16b255935306b324b578b43c6cf54bb2';

/// Kept as a set to match the PWA's `verifiedBotPubkeys` shape.
const Set<String> kVerifiedBotPubkeys = {kNymbotPubkey};

final RegExp _askerKeyRe = RegExp(r'^[0-9a-f]{64}$');

List<String> botAskerOf(NostrEvent e) {
  if (!kVerifiedBotPubkeys.contains(e.pubkey)) return const <String>[];
  final out = <String>[];
  final asker = (e.tagValue('asker') ?? '').toLowerCase();
  if (_askerKeyRe.hasMatch(asker)) out.add(asker);
  for (final t in e.tags) {
    if (out.length >= 26) break;
    if (t.length < 2 || t[0] != 'about') continue;
    final pk = t[1].toLowerCase();
    if (_askerKeyRe.hasMatch(pk) && !out.contains(pk)) out.add(pk);
  }
  return out.isEmpty ? const <String>[] : out;
}

const String kNymbotAvatarAsset = 'assets/images/nymbot-icon.png';
const String kNymbotBannerAsset = 'assets/images/nymbot-banner.png';

UserProfile pinVerifiedBotMedia(String pubkey, UserProfile p) {
  if (!kVerifiedBotPubkeys.contains(pubkey)) return p;
  p.picture = kNymbotAvatarAsset;
  p.banner = kNymbotBannerAsset;
  return p;
}

/// Seeded bot user that always reports online, so every `effectiveStatus()` read agrees with the PWA.
class VerifiedBotUser extends User {
  VerifiedBotUser({
    required super.pubkey,
    super.nym,
    super.lastSeen,
    super.status,
    super.profile,
  });

  @override
  UserStatus effectiveStatus({int? nowMs, bool isVerifiedBot = false}) =>
      super.effectiveStatus(nowMs: nowMs, isVerifiedBot: true);
}

/// Web-of-trust roots seeded on go-live; every vouch chain is anchored here.
const Set<String> kTrustRootPubkeys = {
  kVerifiedDeveloperPubkey,
  kNymbotPubkey,
};

/// Master switch for the web-of-trust message-hiding gate; off everywhere, vouches are still tracked.
bool nymVouchSpamGateEnabled = false;

/// Module-global mirrors of the content spam filter flags so pure code can read them; seeded at boot.
bool appSpamFilterEnabled = true;
bool appSpamFilterAggressive = true;

final List<void Function()> _spamFilterWatchers = <void Function()>[];

void setAppSpamFilter({required bool enabled, required bool aggressive}) {
  if (appSpamFilterEnabled == enabled && appSpamFilterAggressive == aggressive) {
    return;
  }
  appSpamFilterEnabled = enabled;
  appSpamFilterAggressive = aggressive;
  for (final w in List.of(_spamFilterWatchers)) {
    w();
  }
}

/// Module-global mirror of the threads setting so [visibleMessagesFor] can read it; seeded at boot.
bool appThreadsEnabled = true;

/// Inbound PoW exclusion threshold for public-channel messages, in leading zero bits; 0 disables it.
int appPowFilterBits = 0;

/// Inbound verified-app filter: 'off', 'verified' (platform-attested) or 'any' (also web tier).
String appVerifiedFilter = 'off';

AttestRegistry appAttestRegistry = AttestRegistry();
String appAttestAuthority = '';

bool acceptsNymOnlyEvent(
  NostrEvent event, {
  required String selfPubkey,
  required Set<String> friends,
}) =>
    appAttestRegistry.acceptsNymOnly(
      event,
      authorityPubkey: appAttestAuthority,
      trusted: (pk) =>
          pk == selfPubkey ||
          kVerifiedBotPubkeys.contains(pk) ||
          friends.contains(pk),
    );

bool appFirstMsgFilter = false;
FirstMsgGate appFirstMsgGate = FirstMsgGate();
bool Function(String pubkey)? appOwnOtherKey;

/// Whether [pubkey] clears [appVerifiedFilter]; self, friends and Nymbot always pass.
bool passesVerifiedFilter(
  String pubkey, {
  required String selfPubkey,
  required Set<String> friends,
}) {
  if (appVerifiedFilter == 'off') return true;
  if (pubkey == selfPubkey) return true;
  if (kVerifiedBotPubkeys.contains(pubkey)) return true;
  if (friends.contains(pubkey)) return true;
  return appAttestRegistry.tierOf(pubkey) != null;
}

/// Mirrors the PWA's mutually exclusive current channel / PM / group state.
enum ViewKind { channel, pm, group }

final RegExp _hex64AnyCaseRe = RegExp(r'^[0-9a-fA-F]{64}$');

/// The active conversation; [storageKey] is `#<key>`, `pm-<pubkey>` or `group-<id>`.
class ChatView {
  const ChatView.channel(this.id)
      : kind = ViewKind.channel,
        storageKey = '#$id';
  const ChatView.pm(this.id)
      : kind = ViewKind.pm,
        storageKey = 'pm-$id';
  const ChatView.group(this.id)
      : kind = ViewKind.group,
        storageKey = 'group-$id';

  final ViewKind kind;

  /// Channel key (geohash or name), PM peer pubkey, or group id.
  final String id;

  final String storageKey;

  bool get inPMMode => kind != ViewKind.channel;

  @override
  bool operator ==(Object other) =>
      other is ChatView && other.kind == kind && other.id == id;

  @override
  int get hashCode => Object.hash(kind, id);
}

class MessageReaction {
  const MessageReaction({
    required this.emoji,
    required this.count,
    this.userReacted = false,
  });
  final String emoji;
  final int count;
  final bool userReacted;
}

/// [receipts] dedups verify-URL and NIP-57 confirmations; [unverified] maps receipt key to sats.
class MessageZaps {
  MessageZaps({
    int? totalSats,
    Set<String>? zappers,
    Set<String>? receipts,
    Map<String, int>? unverified,
    Map<String, int>? byZapper,
  })  : totalSats = totalSats ?? 0,
        zappers = zappers ?? <String>{},
        receipts = receipts ?? <String>{},
        unverified = unverified ?? <String, int>{},
        byZapper = byZapper ?? <String, int>{};

  int totalSats;
  final Set<String> zappers;
  final Set<String> receipts;
  final Map<String, int> byZapper;

  ({int sats, int zappers}) visible(bool Function(String pubkey) hidden) {
    var sats = totalSats;
    var count = zappers.length;
    for (final pk in zappers) {
      if (!hidden(pk)) continue;
      count--;
      sats -= byZapper[pk] ?? 0;
    }
    return (sats: sats < 0 ? 0 : sats, zappers: count < 0 ? 0 : count);
  }

  final Map<String, int> unverified;

  MessageZaps? scruple;

  bool get any => totalSats > 0 || (scruple?.totalSats ?? 0) > 0;

  int get zapperCount => zappers.length;

  int get unverifiedSats {
    var sum = 0;
    for (final s in unverified.values) {
      sum += s;
    }
    return sum;
  }
}

class ReactionDelta {
  ReactionDelta(this.entries, this.dropped);

  final Map<String, List<dynamic>> entries;
  final Set<String> dropped;
}

class RelayCell {
  RelayCell(this.connected, this.poolLinked)
      : onlineSinceMs =
            connected > 0 ? DateTime.now().millisecondsSinceEpoch : 0;

  int connected;
  bool poolLinked;
  int onlineSinceMs;
}

@immutable
class RelayStatus {
  const RelayStatus({this.connected = 0, this.poolLinked = false});

  final int connected;
  final bool poolLinked;

  bool get linked => connected > 0 || poolLinked;

  @override
  bool operator ==(Object other) =>
      other is RelayStatus &&
      other.connected == connected &&
      other.poolLinked == poolLinked;

  @override
  int get hashCode => Object.hash(connected, poolLinked);
}

/// [AppState.seed] builds a sample store for tests and demos only; production starts from [AppState.empty].
class AppState {
  AppState({
    required this.selfPubkey,
    required this.selfNym,
    required this.channels,
    required this.pmConversations,
    required this.groups,
    required this.users,
    required this.messages,
    required this.reactions,
    required this.unreadCounts,
    required this.view,
    int connectedRelays = 0,
    bool poolLinked = false,
    RelayCell? relayCell,
    this.proxyMode = true,
    this.displayRev = 0,
    this.globalRev = 0,
    this.usersRev = 0,
    Map<String, int>? keyRevs,
    Map<String, int>? typing,
    Map<String, String>? typingActivity,
    Map<String, String>? typingThread,
    Map<String, Poll>? polls,
    Map<String, MessageZaps>? zaps,
    Set<String>? pinnedChannels,
    Set<String>? hiddenChannels,
    Set<String>? blockedChannels,
    Map<String, int>? channelLastActivity,
    Map<String, List<int>>? geohashD1Activity,
    Set<String>? friends,
    Set<String>? blockedUsers,
    Map<String, int>? autoMutedUsers,
    Map<String, Set<String>>? autoMuteHeld,
    Set<String>? blockedKeywords,
    Set<String>? nymchatPubkeys,
    Set<String>? nymchatVouches,
    Set<String>? trustedPubkeys,
    Set<String>? archiveUnavailable,
  })  : _relay = relayCell ?? RelayCell(connectedRelays, poolLinked),
        keyRevs = keyRevs ?? <String, int>{},
        typing = typing ?? <String, int>{},
        typingActivity = typingActivity ?? <String, String>{},
        typingThread = typingThread ?? <String, String>{},
        polls = polls ?? <String, Poll>{},
        zaps = zaps ?? <String, MessageZaps>{},
        pinnedChannels = pinnedChannels ?? <String>{},
        hiddenChannels = hiddenChannels ?? <String>{},
        blockedChannels = blockedChannels ?? <String>{},
        channelLastActivity = channelLastActivity ?? <String, int>{},
        geohashD1Activity = geohashD1Activity ?? <String, List<int>>{},
        friends = friends ?? <String>{},
        blockedUsers = blockedUsers ?? <String>{},
        autoMutedUsers = autoMutedUsers ?? <String, int>{},
        autoMuteHeld = autoMuteHeld ?? <String, Set<String>>{},
        blockedKeywords = blockedKeywords ?? <String>{},
        nymchatPubkeys = nymchatPubkeys ?? <String>{},
        nymchatVouches = nymchatVouches ?? <String>{},
        trustedPubkeys = trustedPubkeys ?? <String>{},
        archiveUnavailable = archiveUnavailable ?? <String>{};

  final String selfPubkey;
  final String selfNym;

  final RelayCell _relay;

  int get connectedRelays => _relay.connected;

  int get onlineSinceMs => _relay.onlineSinceMs;

  bool get poolLinked => _relay.poolLinked;

  bool get relayLinked => connectedRelays > 0 || poolLinked;

  final bool proxyMode;

  /// Client-side automatic spam heuristics only run in direct mode; explicit user filters apply in both.
  bool get clientGatesActive => !proxyMode;

  /// Bumped when rendered list content changes; ambient churn skips it to avoid list rebuilds.
  final int displayRev;

  final int globalRev;

  final int usersRev;

  final Map<String, int> keyRevs;

  (int, int) viewRevOf(String key) => (globalRev, keyRevs[key] ?? 0);

  bool hasKind0(String pubkey) => (users[pubkey]?.profile?.kind0Ts ?? 0) > 0;

  String? kind0Name(String pubkey) {
    final p = users[pubkey]?.profile;
    if (p == null || p.kind0Ts <= 0) return null;
    for (final v in [p.name, p.username, p.displayName]) {
      if (v != null && v.isNotEmpty) return v;
    }
    return null;
  }

  String? pmNymFor(String pubkey) {
    final live = users[pubkey]?.nym;
    if (!isPlaceholderNym(live)) return live;
    for (final c in pmConversations) {
      if (c.pubkey == pubkey && !isPlaceholderNym(c.nym)) return c.nym;
    }
    return live;
  }

  final List<ChannelEntry> channels;
  final List<PMConversation> pmConversations;
  final List<Group> groups;

  final Map<String, User> users;

  /// view storageKey → ordered messages (oldest first).
  final Map<String, List<Message>> messages;

  final Map<String, List<MessageReaction>> reactions;

  final Map<String, int> unreadCounts;

  /// `<storageKey>|<pubkey>` → typing-stop expiry (ms since epoch).
  final Map<String, int> typing;

  final Map<String, String> typingActivity;

  final Map<String, String> typingThread;

  /// pollId → Poll (kind 30078 `nym-poll`); channel-only.
  final Map<String, Poll> polls;

  final Map<String, MessageZaps> zaps;

  final Set<String> pinnedChannels;

  final Set<String> hiddenChannels;

  final Set<String> blockedChannels;

  /// channel storage key (`#<key>`) → last-activity ms.
  final Map<String, int> channelLastActivity;

  /// bare geohash → 24 hourly D1 activity counts (`buckets[0]` is this hour) for the globe heatmap.
  final Map<String, List<int>> geohashD1Activity;

  final Set<String> friends;

  final Set<String> blockedUsers;

  final Map<String, int> autoMutedUsers;

  final Map<String, Set<String>> autoMuteHeld;

  bool isAutoMuted(String pubkey) {
    final until = autoMutedUsers[pubkey];
    if (until == null) return false;
    return DateTime.now().millisecondsSinceEpoch < until;
  }

  /// Blocked keywords, all lowercased; matched against content or author nym.
  final Set<String> blockedKeywords;

  /// Web-of-trust graph of pubkeys believed to run Nymchat; members are never spam-gated.
  final Set<String> nymchatPubkeys;

  /// Our own vouch list, published as kind-30078 `nym-vouches`.
  final Set<String> nymchatVouches;

  /// Pubkeys trusted by sending at least two messages this session.
  final Set<String> trustedPubkeys;

  final Set<String> archiveUnavailable;

  bool get channelHistoryMissing {
    if (proxyMode || view.kind != ViewKind.channel) return false;
    return archiveUnavailable.contains(view.id.toLowerCase());
  }

  final ChatView view;

  bool isFriend(String pubkey) => friends.contains(pubkey);

  bool isUserBlocked(String pubkey) => blockedUsers.contains(pubkey);

  /// Case-insensitive match on [text] or the base nym of [nickname] (suffix/flair stripped).
  bool hasBlockedKeyword(String text, [String? nickname, String? pubkey]) =>
      ContentFilter.textBlocked(_cf, text, nickname ?? '', pubkey ?? '');

  late final ContentFilterCtx _cf = contentFilter();

  late final ContentFilterCtx _cfNamed = contentFilter(hold: false);

  ContentFilterCtx contentFilter({bool friendsOnly = false, bool hold = true}) =>
      ContentFilterCtx(
        self: selfPubkey,
        blockedUsers: blockedUsers,
        keywords: blockedKeywords,
        blockedChannels: blockedChannels,
        hiddenChannels: hiddenChannels,
        friendsOnly: friendsOnly,
        packs: FilterPacks.active.isNotEmpty,
        friend: friends.contains,
        bot: kVerifiedBotPubkeys.contains,
        pack: (text, nym) {
          if (FilterPacks.active.isEmpty) return false;
          final nick = stripPubkeySuffix(nym);
          return FilterPacks.matches(text, nym: nick.isEmpty ? null : nick);
        },
        muted: (pk) => clientGatesActive && isAutoMuted(pk),
        deleted: (r) =>
            r is Message && (autoMuteHeld[r.pubkey]?.contains(r.id) ?? false),
        nymOf: (pk) => users[pk]?.nym ?? '',
        quiet: (r) => r is Message && ServerQuiet.hides(r.pubkey, r.id),
        spam: (r) =>
            r is Message &&
            (r.isPM || r.isGroup || clientGatesActive) &&
            SpamFilter.isSpamMessageFor(r.id, r.content,
                enabled: appSpamFilterEnabled,
                aggressive: appSpamFilterAggressive),
        gated: (r) =>
            r is Message &&
            ((clientGatesActive &&
                    nymVouchSpamGateEnabled &&
                    isSpamGated(r,
                        verifiedDeveloper: kVerifiedDeveloperPubkey,
                        verifiedBots: kVerifiedBotPubkeys)) ||
                (hold && firstMsgHeld(r))),
        held: firstMsgHeldKey,
      );

  bool _firstMsgExempt(String pk) {
    if (pk.isEmpty || pk == selfPubkey) return true;
    if (kVerifiedBotPubkeys.contains(pk) || pk == kVerifiedDeveloperPubkey) {
      return true;
    }
    if (friends.contains(pk)) return true;
    if (appAttestRegistry.tierOf(pk) != null) return true;
    for (final c in pmConversations) {
      if (c.pubkey == pk) return true;
    }
    return appOwnOtherKey?.call(pk) ?? false;
  }

  bool firstMsgHeldKey(String pk) {
    if (!appFirstMsgFilter || pk.isEmpty) return false;
    if (appFirstMsgGate.isKnown(pk)) return false;
    return !_firstMsgExempt(pk);
  }

  bool firstMsgHeld(Message m) {
    if (!appFirstMsgFilter) return false;
    if (m.isOwn || m.isPM || m.isGroup || m.viaMesh || m.isSystemRow) {
      return false;
    }
    if (m.nymClient) return false;
    if ((m.geohash ?? '').isEmpty && (m.channel ?? '').isEmpty) return false;
    return firstMsgHeldKey(m.pubkey);
  }

  bool firstMsgHeldEvent(NostrEvent ev, {int posts = 1}) {
    if (posts >= 2) return false;
    if (FirstMsgGate.nymchatSender(ev.tags,
        verified: appAttestRegistry.tierOf(ev.pubkey) != null,
        powBits: validatedPowBits(ev.tags, ev.id))) {
      return false;
    }
    return firstMsgHeldKey(ev.pubkey);
  }

  CfItem _liveItem(Message m) {
    if (m.isOwn || m.isSystemRow) return cfItem(m);
    final live = users[m.pubkey]?.nym;
    if (live == null || isPlaceholderNym(live)) return cfItem(m);
    return CfItem(
      pubkey: m.pubkey,
      content: m.content,
      nym: live,
      own: m.isOwn,
      system: m.isSystemRow,
      mesh: m.viaMesh,
      people: m.people,
      quoted: m.quoted,
    );
  }

  static CfItem cfItem(Message m) => CfItem(
        pubkey: m.pubkey,
        content: m.content,
        nym: m.author,
        own: m.isOwn,
        system: m.isSystemRow,
        mesh: m.viaMesh,
        people: m.people,
        quoted: m.quoted,
      );

  bool get contentFiltersActive =>
      ContentFilter.activeFilters(contentFilter());

  bool emojiSourceHidden(String pubkey, String nym, String content,
      {bool pm = false,
      String id = '',
      List<String> quoted = const [],
      List<String> people = const [],
      Message? msg}) {
    if (pubkey.isEmpty || pubkey == selfPubkey) return false;
    if (blockedUsers.contains(pubkey)) return true;
    final author = nym.isNotEmpty ? nym : (users[pubkey]?.nym ?? '');
    if (isPersonHidden(pubkey, author)) return true;
    if (msg != null && !msg.isOwn && isMessageFiltered(msg)) return true;
    return isMessageFiltered(Message(
        id: id,
        author: author,
        pubkey: pubkey,
        content: content,
        createdAt: 0,
        isPM: pm,
        quoted: quoted,
        people: people));
  }

  bool get nymFiltersActive =>
      blockedKeywords.any((k) => k.trim().isNotEmpty) ||
      FilterPacks.active.isNotEmpty;

  static final Expando<(int, Message?, String, String)> _lastVisibleMemo =
      Expando();

  static int _visibilityRev = 0;

  int _listSig(List<Message> list) {
    final last = list.last;
    return Object.hash(
      list.length,
      last.id,
      last.content,
      last.author,
      contentFilterSignature,
      autoMutedUsers.length,
      identityHashCode(ServerQuiet.keys),
      clientGatesActive,
      _visibilityRev,
      appSpamFilterEnabled,
      appSpamFilterAggressive,
      DateTime.now().millisecondsSinceEpoch ~/ 60000,
    );
  }

  static final Expando<(int, int)> _visibleCountMemo = Expando();

  int visibleMessageCount(List<Message>? list) {
    if (list == null || list.isEmpty) return 0;
    final sig = _listSig(list);
    final hit = _visibleCountMemo[list];
    if (hit != null && hit.$1 == sig) return hit.$2;
    var n = 0;
    for (final m in list) {
      if (!m.isSystemRow && !isMessageFiltered(m)) n++;
    }
    _visibleCountMemo[list] = (sig, n);
    return n;
  }

  Message? lastVisibleMessage(List<Message>? list) {
    if (list == null || list.isEmpty) return null;
    final sig = _listSig(list);
    final hit = _lastVisibleMemo[list];
    if (hit != null &&
        hit.$1 == sig &&
        (hit.$2 == null ||
            (hit.$2!.content == hit.$3 && hit.$2!.author == hit.$4))) {
      return hit.$2;
    }
    final i = ContentFilter.lastVisible<Message>(_cf, list, _liveItem);
    final m = i < 0 ? null : list[i];
    _lastVisibleMemo[list] = (sig, m, m?.content ?? '', m?.author ?? '');
    return m;
  }

  String stripBlockedQuotes(String text,
          [List<String> quoted = const <String>[]]) =>
      ContentFilter.stripBlockedQuotes(_cf, text, quoted);

  String shownContent(Message m) => stripBlockedQuotes(m.content, m.quoted);

  bool isPersonHidden(String pubkey, [String? nym]) =>
      ContentFilter.personHidden(
          _cf, pubkey, nym ?? (users[pubkey]?.nym ?? ''));

  bool isChannelHidden(String key) => ContentFilter.channelHidden(_cf, key);

  String groupLabel(Group g, [String? fallback]) => groupMetaHidden(g, 'name')
      ? (fallback ?? tr('Group'))
      : groupNameLabel(g.name, fallback);

  String groupNameLabel(String raw, [String? fallback]) {
    final name = raw.trim();
    if (name.isEmpty || hasBlockedKeyword(name)) return fallback ?? tr('Group');
    return raw;
  }

  bool labelHidden(String label) => ContentFilter.labelHidden(_cf, label);

  List<String> groupVisibleMembers(Group g) => [
        for (final pk in g.members)
          if (pk == selfPubkey || !isPersonHidden(pk)) pk,
      ];

  List<int> storeOverflow(List<Message> list, int limit) =>
      ContentFilter.storeOverflow(
          _cf,
          [for (final m in list) CfItem(pubkey: m.pubkey, own: m.isOwn)],
          limit,
          ContentFilter.blockedKeep);

  bool emojiPackHidden(String pubkey, String title, {bool chosen = false}) {
    if (pubkey.isNotEmpty && pubkey == selfPubkey) return false;
    if (pubkey.isNotEmpty && blockedUsers.contains(pubkey)) return true;
    if (chosen) return false;
    return title.trim().isNotEmpty && hasBlockedKeyword(title, '', pubkey);
  }

  List<String> groupInfoMembers(Group g) => GroupLogic.canModerate(g, selfPubkey)
      ? List.of(g.members)
      : groupVisibleMembers(g);

  bool groupMetaHidden(Group g, [String field = 'avatar']) =>
      ContentFilter.metaHidden(
          _cf, GroupLogic.metaSetter(g, field), GroupLogic.metaRoles(g));

  String? groupAvatar(Group g) =>
      groupMetaHidden(g, 'avatar') ? null : g.avatar;

  String? groupBanner(Group g) =>
      groupMetaHidden(g, 'banner') ? null : g.banner;

  String groupDescription(Group g) {
    if (groupMetaHidden(g, 'description')) return '';
    final d = g.description ?? '';
    return d.isNotEmpty && hasBlockedKeyword(d) ? '' : d;
  }

  late final int contentFilterSignature = Object.hash(
        Object.hashAllUnordered(blockedUsers),
        Object.hashAllUnordered(blockedKeywords),
        Object.hashAllUnordered(blockedChannels),
        Object.hashAllUnordered(hiddenChannels),
        Object.hashAllUnordered(friends),
        FilterPacks.revision,
      );

  bool isRefHidden({
    required String pubkey,
    required String author,
    required String body,
    String channel = '',
    bool profile = false,
    List<String> quoted = const <String>[],
    List<String> people = const <String>[],
  }) {
    if (profile) return isPersonHidden(pubkey, author);
    if (channel.isNotEmpty && isChannelHidden(channel)) return true;
    return ContentFilter.hidden(
        _cf,
        CfItem(
            pubkey: pubkey,
            content: body,
            nym: author,
            quoted: quoted,
            people: people));
  }

  bool isPollHidden(Poll p) => ContentFilter.hidden(
        _cf,
        CfItem(
          pubkey: p.pubkey,
          content: [p.question, for (final o in p.options) o.text].join('\n'),
          nym: p.nym,
        ),
      );

  Message pollRow(Poll p) =>
      PollMessage.of(p, isOwn: p.pubkey == selfPubkey);

  Message? pollMessage(String id) {
    final p = polls[id];
    return p == null || isPollHidden(p) ? null : pollRow(p);
  }

  Message? pollInChat(String storageKey, String id) {
    final p = polls[id];
    return p == null || !PollMessage.inChat(p, storageKey)
        ? null
        : pollMessage(id);
  }

  Poll visiblePoll(Poll p) {
    if (!p.votes.keys.any(isPersonHidden)) return p;
    return Poll(
      id: p.id,
      question: p.question,
      options: p.options,
      votes: {
        for (final e in p.votes.entries)
          if (!isPersonHidden(e.key)) e.key: e.value
      },
      pubkey: p.pubkey,
      nym: p.nym,
      geohash: p.geohash,
      createdAt: p.createdAt,
    );
  }

  bool isChannelBlockedKey(String key) =>
      ContentFilter.channelBlocked(_cf, key);

  /// True when the web-of-trust spam gate hides a message from a low-trust sender.
  bool isSpamGated(
    Message m, {
    String? verifiedDeveloper,
    Set<String> verifiedBots = const {},
  }) {
    if (m.isOwn) return false;
    if (isFriend(m.pubkey)) return false;
    if (nymchatPubkeys.contains(m.pubkey)) return false;
    if (verifiedDeveloper != null && m.pubkey == verifiedDeveloper) {
      return false;
    }
    if (verifiedBots.contains(m.pubkey)) return false;
    if (trustedPubkeys.contains(m.pubkey)) return false;
    return true;
  }

  /// True when [m] should be hidden: blocked author, keyword match, non-own heuristic spam, or spam-gated.
  bool isMessageFiltered(Message m) {
    final poll = m.poll;
    if (poll != null) return isPollHidden(poll);
    if (m.people.isNotEmpty && m.isSystemRow) return _unmaskableRow(m);
    return ContentFilter.hidden(_cf, _liveItem(m), m);
  }

  String _knownName(String pubkey) {
    final nym = users[pubkey]?.nym;
    if (nym == null || isPlaceholderNym(nym)) return '';
    return getNymFromPubkey(stripPubkeySuffix(nym), pubkey);
  }

  bool _unmaskableRow(Message m) {
    for (var i = 0; i < m.people.length; i++) {
      if (i < m.names.length && m.names[i].isNotEmpty) continue;
      final pk = m.people[i];
      if (pk == selfPubkey || personMaskLabel(pk).isEmpty) continue;
      final name = _knownName(pk);
      if (name.isEmpty || !m.content.contains(name)) return true;
    }
    return false;
  }

  String personMaskLabel(String pubkey, [String? nym]) {
    final mask = ContentFilter.personMask(
        _cf, pubkey, nym ?? (users[pubkey]?.nym ?? ''));
    if (mask.isEmpty) return '';
    return mask == 'blocked' ? tr('Blocked user') : tr('Hidden member');
  }

  String systemRowText(Message m) {
    if (m.people.isEmpty || !m.isSystemRow) return m.content;
    var text = m.content;
    for (var i = 0; i < m.people.length; i++) {
      final pk = m.people[i];
      if (pk == selfPubkey) continue;
      final mask = personMaskLabel(pk);
      if (mask.isEmpty) continue;
      final stored = i < m.names.length ? m.names[i] : '';
      final name = stored.isNotEmpty ? stored : _knownName(pk);
      if (name.isNotEmpty) text = text.replaceAll(name, mask);
    }
    return text;
  }

  bool countsTowardUnread(Message m) =>
      ContentFilter.countsUnread(_cf, _liveItem(m), m);

  AppState copyWith({
    String? selfPubkey,
    String? selfNym,
    ChatView? view,
    int? connectedRelays,
    bool? poolLinked,
    bool? proxyMode,
    int? displayRev,
    int? globalRev,
    int? usersRev,
  }) =>
      AppState(
        selfPubkey: selfPubkey ?? this.selfPubkey,
        selfNym: selfNym ?? this.selfNym,
        channels: channels,
        pmConversations: pmConversations,
        groups: groups,
        users: users,
        messages: messages,
        reactions: reactions,
        unreadCounts: unreadCounts,
        view: view ?? this.view,
        relayCell: connectedRelays == null && poolLinked == null
            ? _relay
            : RelayCell(connectedRelays ?? this.connectedRelays,
                poolLinked ?? this.poolLinked),
        proxyMode: proxyMode ?? this.proxyMode,
        displayRev: displayRev ?? this.displayRev,
        globalRev: globalRev ?? this.globalRev,
        usersRev: usersRev ?? this.usersRev + 1,
        keyRevs: keyRevs,
        typing: typing,
        typingActivity: typingActivity,
        typingThread: typingThread,
        polls: polls,
        zaps: zaps,
        pinnedChannels: pinnedChannels,
        hiddenChannels: hiddenChannels,
        blockedChannels: blockedChannels,
        channelLastActivity: channelLastActivity,
        geohashD1Activity: geohashD1Activity,
        friends: friends,
        blockedUsers: blockedUsers,
        autoMutedUsers: autoMutedUsers,
        autoMuteHeld: autoMuteHeld,
        blockedKeywords: blockedKeywords,
        nymchatPubkeys: nymchatPubkeys,
        nymchatVouches: nymchatVouches,
        trustedPubkeys: trustedPubkeys,
        archiveUnavailable: archiveUnavailable,
      );

  /// Test/demo only; production uses [AppState.empty] / [AppState.live].
  factory AppState.seed() => _seedAppState();

  /// The production logged-out initial state: an empty shell with only #nymchat.
  factory AppState.empty() => AppState.live('', '');

  factory AppState.live(String pubkey, String nym) => AppState(
        selfPubkey: pubkey,
        selfNym: nym,
        channels: [ChannelEntry(channel: kDefaultChannel)],
        pmConversations: [],
        groups: [],
        users: {},
        messages: {},
        reactions: {},
        unreadCounts: {},
        view: const ChatView.channel(kDefaultChannel),
      );
}

// Sample data (test/demo only).

// The last 4 hex chars form the display suffix.
const String _selfPubkey =
    '0000000000000000000000000000000000000000000000000000000000001a2b';
const String _pkSatoshi =
    '11111111111111111111111111111111111111111111111111111111deadbeef';
const String _pkNeo =
    '2222222222222222222222222222222222222222222222222222222222223c4d';
const String _pkTrinity =
    '33333333333333333333333333333333333333333333333333333333000099ff';
const String _pkOracle =
    '4444444444444444444444444444444444444444444444444444444444445e6f';
const String _pkBot =
    '5555555555555555555555555555555555555555555555555555555555550b07';

const String _selfNym = 'you#1a2b';

AppState _seedAppState() {
  final now = DateTime.now();
  int secAgo(int s) =>
      now.subtract(Duration(seconds: s)).millisecondsSinceEpoch ~/ 1000;

  final channels = <ChannelEntry>[
    ChannelEntry(channel: 'nymchat'),
    ChannelEntry(channel: 'bitcoin'),
    ChannelEntry(channel: 'dev'),
    ChannelEntry(channel: '9q8y', geohash: '9q8y'),
  ];

  final users = <String, User>{
    _selfPubkey: User(
      pubkey: _selfPubkey,
      nym: _selfNym,
      status: UserStatus.online,
      lastSeen: now.millisecondsSinceEpoch,
    ),
    _pkSatoshi: User(
      pubkey: _pkSatoshi,
      nym: 'satoshi#beef',
      status: UserStatus.online,
      lastSeen: now.millisecondsSinceEpoch,
    ),
    _pkNeo: User(
      pubkey: _pkNeo,
      nym: 'neo#3c4d',
      status: UserStatus.online,
      lastSeen: now.millisecondsSinceEpoch,
    ),
    _pkTrinity: User(
      pubkey: _pkTrinity,
      nym: 'trinity#99ff',
      status: UserStatus.away,
      lastSeen:
          now.subtract(const Duration(minutes: 12)).millisecondsSinceEpoch,
      awayMessage: 'afk',
    ),
    _pkOracle: User(
      pubkey: _pkOracle,
      nym: 'oracle#5e6f',
      status: UserStatus.offline,
      lastSeen: now.subtract(const Duration(hours: 3)).millisecondsSinceEpoch,
    ),
    _pkBot: User(
      pubkey: _pkBot,
      nym: 'nymbot#0b07',
      status: UserStatus.online,
      lastSeen: now.millisecondsSinceEpoch,
    ),
  };

  final pms = <PMConversation>[
    PMConversation(
      pubkey: _pkSatoshi,
      nym: 'satoshi#beef',
      lastMessageTime:
          now.subtract(const Duration(minutes: 4)).millisecondsSinceEpoch,
    ),
    PMConversation(
      pubkey: _pkNeo,
      nym: 'neo#3c4d',
      lastMessageTime:
          now.subtract(const Duration(hours: 1)).millisecondsSinceEpoch,
    ),
  ];

  final groups = <Group>[
    Group(
      id: 'aaaa0000000000000000000000000000000000000000000000000000group01',
      name: 'flutter-rewrite',
      members: [_selfPubkey, _pkNeo, _pkTrinity],
      createdBy: _selfPubkey,
      lastMessageTime:
          now.subtract(const Duration(minutes: 30)).millisecondsSinceEpoch,
    ),
  ];

  int seq = 0;
  Message msg({
    required String id,
    required String pubkey,
    required String author,
    required String content,
    required int createdAt,
    bool isOwn = false,
    bool isPM = false,
    bool isGroup = false,
    bool isBot = false,
    String? channel,
    String? geohash,
    String? conversationKey,
    String? conversationPubkey,
    DeliveryStatus deliveryStatus = DeliveryStatus.sent,
    bool isEdited = false,
  }) {
    return Message(
      id: id,
      pubkey: pubkey,
      author: author,
      content: content,
      createdAt: createdAt,
      seq: seq++,
      isOwn: isOwn,
      isPM: isPM,
      isGroup: isGroup,
      isBot: isBot,
      channel: channel,
      geohash: geohash,
      conversationKey: conversationKey,
      conversationPubkey: conversationPubkey,
      deliveryStatus: deliveryStatus,
      isEdited: isEdited,
      senderVerified: true,
    );
  }

  final nymchatMsgs = <Message>[
    msg(
      id: 'm01',
      pubkey: _pkSatoshi,
      author: 'satoshi#beef',
      channel: 'nymchat',
      content: 'gm everyone — the native Flutter shell is looking sharp today',
      createdAt: secAgo(60 * 18),
    ),
    msg(
      id: 'm02',
      pubkey: _pkNeo,
      author: 'neo#3c4d',
      channel: 'nymchat',
      content: 'wake up… the messenger has you 🐇',
      createdAt: secAgo(60 * 16),
    ),
    msg(
      id: 'm03',
      pubkey: _selfPubkey,
      author: _selfNym,
      channel: 'nymchat',
      content: 'pixel-matching the IRC layout to the PWA right now',
      createdAt: secAgo(60 * 15),
      isOwn: true,
    ),
    msg(
      id: 'm04',
      pubkey: _pkTrinity,
      author: 'trinity#99ff',
      channel: 'nymchat',
      content:
          '> pixel-matching the IRC layout to the PWA right now\nboth bubble and IRC modes? nice.',
      createdAt: secAgo(60 * 14),
    ),
    msg(
      id: 'm05',
      pubkey: _pkSatoshi,
      author: 'satoshi#beef',
      channel: 'nymchat',
      content:
          'here is the wire shape:\n```dart\nfinal wire = channelWire(key);\nevent.kind = wire.kind; // 20000 | 23333\n```',
      createdAt: secAgo(60 * 12),
    ),
    msg(
      id: 'm06',
      pubkey: _pkNeo,
      author: 'neo#3c4d',
      channel: 'nymchat',
      content: '🔥🔥🔥',
      createdAt: secAgo(60 * 11),
    ),
    msg(
      id: 'm07',
      pubkey: _selfPubkey,
      author: _selfNym,
      channel: 'nymchat',
      content: 'shipping the shell, relay layer plugs in next',
      createdAt: secAgo(60 * 3),
      isOwn: true,
    ),
    msg(
      id: 'm08',
      pubkey: _selfPubkey,
      author: _selfNym,
      channel: 'nymchat',
      content: 'then PMs and groups over NIP-17',
      createdAt: secAgo(60 * 3 - 20),
      isOwn: true,
    ),
  ];

  final geoMsgs = <Message>[
    msg(
      id: 'g01',
      pubkey: _pkOracle,
      author: 'oracle#5e6f',
      geohash: '9q8y',
      content: 'anyone around the bay? 37.77°N, 122.41°W',
      createdAt: secAgo(60 * 40),
    ),
    msg(
      id: 'g02',
      pubkey: _pkNeo,
      author: 'neo#3c4d',
      geohash: '9q8y',
      content: 'right here. geohash channels are wild',
      createdAt: secAgo(60 * 22),
    ),
    msg(
      id: 'g03',
      pubkey: _selfPubkey,
      author: _selfNym,
      geohash: '9q8y',
      content: 'local-first social. love it 🌉',
      createdAt: secAgo(60 * 5),
      isOwn: true,
    ),
  ];

  final bitcoinMsgs = <Message>[
    msg(
      id: 'b01',
      pubkey: _pkSatoshi,
      author: 'satoshi#beef',
      channel: 'bitcoin',
      content: 'running bitcoin',
      createdAt: secAgo(60 * 90),
    ),
    msg(
      id: 'b02',
      pubkey: _pkBot,
      author: 'nymbot#0b07',
      channel: 'bitcoin',
      content: 'block height looks healthy ⚡',
      createdAt: secAgo(60 * 50),
      isBot: true,
    ),
  ];

  final devMsgs = <Message>[
    msg(
      id: 'd01',
      pubkey: _pkNeo,
      author: 'neo#3c4d',
      channel: 'dev',
      content: 'who owns the messages_list widget?',
      createdAt: secAgo(60 * 33),
    ),
    msg(
      id: 'd02',
      pubkey: _selfPubkey,
      author: _selfNym,
      channel: 'dev',
      content: 'me — IRC + bubble in one row builder',
      createdAt: secAgo(60 * 31),
      isOwn: true,
    ),
  ];

  final pmKeySat = 'pm-$_pkSatoshi';
  final pmSat = <Message>[
    msg(
      id: 'pm01',
      pubkey: _pkSatoshi,
      author: 'satoshi#beef',
      content: 'hey, can you review the gift-wrap envelope?',
      createdAt: secAgo(60 * 30),
      isPM: true,
      conversationKey: pmKeySat,
      conversationPubkey: _pkSatoshi,
    ),
    msg(
      id: 'pm02',
      pubkey: _selfPubkey,
      author: _selfNym,
      content: 'on it — NIP-17 rumor → seal → wrap, right?',
      createdAt: secAgo(60 * 28),
      isOwn: true,
      isPM: true,
      conversationKey: pmKeySat,
      conversationPubkey: _pkSatoshi,
      deliveryStatus: DeliveryStatus.read,
    ),
    msg(
      id: 'pm03',
      pubkey: _pkSatoshi,
      author: 'satoshi#beef',
      content: 'exactly. fresh ephemeral key per wrap.',
      createdAt: secAgo(60 * 5),
      isPM: true,
      conversationKey: pmKeySat,
      conversationPubkey: _pkSatoshi,
    ),
    msg(
      id: 'pm04',
      pubkey: _selfPubkey,
      author: _selfNym,
      content: 'shipping the delivery ticks too ✓✓',
      createdAt: secAgo(60 * 4),
      isOwn: true,
      isPM: true,
      conversationKey: pmKeySat,
      conversationPubkey: _pkSatoshi,
      deliveryStatus: DeliveryStatus.delivered,
    ),
  ];

  final pmKeyNeo = 'pm-$_pkNeo';
  final pmNeo = <Message>[
    msg(
      id: 'pn01',
      pubkey: _pkNeo,
      author: 'neo#3c4d',
      content: 'follow the white rabbit',
      createdAt: secAgo(60 * 60),
      isPM: true,
      conversationKey: pmKeyNeo,
      conversationPubkey: _pkNeo,
    ),
  ];

  final groupId = groups.first.id;
  final groupKey = 'group-$groupId';
  final groupMsgs = <Message>[
    msg(
      id: 'gr01',
      pubkey: _pkTrinity,
      author: 'trinity#99ff',
      content: 'sidebar sections collapsing cleanly now',
      createdAt: secAgo(60 * 35),
      isGroup: true,
      conversationKey: groupKey,
    ),
    msg(
      id: 'gr02',
      pubkey: _selfPubkey,
      author: _selfNym,
      content: 'nice. composer SEND wired for local echo',
      createdAt: secAgo(60 * 30),
      isOwn: true,
      isGroup: true,
      conversationKey: groupKey,
      deliveryStatus: DeliveryStatus.delivered,
    ),
  ];

  final messages = <String, List<Message>>{
    '#nymchat': nymchatMsgs,
    '#9q8y': geoMsgs,
    '#bitcoin': bitcoinMsgs,
    '#dev': devMsgs,
    pmKeySat: pmSat,
    pmKeyNeo: pmNeo,
    groupKey: groupMsgs,
  };

  final reactions = <String, List<MessageReaction>>{
    'm02': const [MessageReaction(emoji: '🐇', count: 3)],
    'm05': const [
      MessageReaction(emoji: '👍', count: 5, userReacted: true),
      MessageReaction(emoji: '🤯', count: 2),
    ],
    'm06': const [MessageReaction(emoji: '🔥', count: 7, userReacted: true)],
    'g02': const [MessageReaction(emoji: '🌍', count: 2)],
  };

  final unread = <String, int>{
    'bitcoin': 3,
    'dev': 1,
    _pkNeo: 2,
  };

  return AppState(
    selfPubkey: _selfPubkey,
    selfNym: _selfNym,
    channels: channels,
    pmConversations: pms,
    groups: groups,
    users: users,
    messages: messages,
    reactions: reactions,
    unreadCounts: unread,
    view: const ChatView.channel('nymchat'),
    // Demo authors are seeded into the trust graph so the spam gate doesn't hide the sample messages.
    nymchatPubkeys: {
      ...kTrustRootPubkeys,
      _pkSatoshi,
      _pkNeo,
      _pkTrinity,
      _pkOracle,
      _pkBot,
    },
  );
}

class AppStateNotifier extends StateNotifier<AppState> {
  // Starts as the empty logged-out shell, not the demo seed; the controller swaps to live on boot.
  AppStateNotifier() : super(AppState.empty()) {
    FilterPacks.addListener(_onFilterPacksChanged);
    _spamFilterWatchers.add(_onFilterPacksChanged);
  }

  void _onFilterPacksChanged() {
    if (mounted) recountForFilters();
  }

  @override
  void dispose() {
    _geoPresenceFlush?.cancel();
    FilterPacks.removeListener(_onFilterPacksChanged);
    _spamFilterWatchers.remove(_onFilterPacksChanged);
    relayTicks.dispose();
    super.dispose();
  }

  final ValueNotifier<int> relayTicks = ValueNotifier<int>(0);

  void _visibilityChanged() => AppState._visibilityRev++;

  final NymIndex nymIndex = NymIndex();

  final UserFilterVerdicts userVerdicts = UserFilterVerdicts();

  User _userFor(String pubkey, User Function() create) {
    final users = state.users;
    final had = users.length;
    final u = users.putIfAbsent(pubkey, create);
    if (users.length != had) nymIndex.put(users, pubkey);
    return u;
  }

  @visibleForTesting
  int nymRecountWalks = 0;

  void _noteNym(String pubkey, String? before, String after, {Message? skip}) {
    nymIndex.renamed(state.users, pubkey, after);
    if (stripPubkeySuffix(before ?? '').toLowerCase() ==
        stripPubkeySuffix(after).toLowerCase()) {
      return;
    }
    _visibilityChanged();
    final s = state;
    if (pubkey.isEmpty || pubkey == s.selfPubkey) return;
    if (FilterPacks.active.isEmpty &&
        !s.blockedKeywords.any((k) => k.trim().isNotEmpty)) {
      return;
    }
    final beforeLive = before != null && !isPlaceholderNym(before);
    final afterLive = !isPlaceholderNym(after);
    if (beforeLive &&
        afterLive &&
        s.isPersonHidden(pubkey, before) == s.isPersonHidden(pubkey, after)) {
      return;
    }
    CfItem viewAs(Message m, String? nym, bool live) => live
        ? CfItem(
            pubkey: m.pubkey,
            content: m.content,
            nym: nym ?? '',
            own: m.isOwn,
            system: m.isSystemRow,
            mesh: m.viaMesh,
          )
        : AppState.cfItem(m);
    var changed = false;
    nymRecountWalks++;
    s.messages.forEach((key, list) {
      final isPm = key.startsWith('pm-');
      final unreadKey = isPm ? key.substring(3) : key;
      final a = _channelLastRead[unreadKey] ?? 0;
      final b = _channelLastRead[key] ?? 0;
      final lastRead = a > b ? a : b;
      var delta = 0;
      for (final m in list) {
        if (identical(m, skip) || m.pubkey != pubkey) continue;
        if (m.isOwn || m.isSystemRow || m.slowHeld) continue;
        if (m.createdAt <= lastRead) continue;
        final was =
            ContentFilter.hidden(s._cf, viewAs(m, before, beforeLive), m);
        final now = ContentFilter.hidden(s._cf, viewAs(m, after, afterLive), m);
        if (was != now) delta += now ? -1 : 1;
      }
      if (delta == 0) return;
      final next = (s.unreadCounts[unreadKey] ?? 0) + delta;
      if (next > 0 && !_isConversationSeen(key)) {
        s.unreadCounts[unreadKey] = next;
      } else {
        s.unreadCounts.remove(unreadKey);
      }
      changed = true;
    });
    if (changed) _scheduleEmit();
  }

  /// Fired when a conversation opens so the controller can backfill its D1 history.
  void Function(ChatView view)? onViewOpened;

  /// Fired after a PM/group message is inserted so the controller can flush its cache.
  void Function(String storageKey)? onPmMessageIngested;

  void Function(String id, String nymMessageId)? onNymIdAdopted;

  bool Function(String id)? pmPieceHeld;

  void Function(Message host, List<String> ids)? onPmPiecesAbsorbed;

  final LinkedHashSet<String> _pmUnreadCounted = LinkedHashSet<String>();

  void _notePmUnreadCounted(String id) {
    if (id.isEmpty) return;
    _pmUnreadCounted.add(id);
    if (_pmUnreadCounted.length > 500) {
      _pmUnreadCounted.remove(_pmUnreadCounted.first);
    }
  }

  bool Function(Message m, List<Message> list)? absorbLiveHook;

  void Function(String groupId, List<Message> list, String sender)?
      slowmodeHook;

  void Function(Message m, String newContent, int editAt)? onBeforeEdit;

  void Function(Message m, String text, int editAt)? onStaleEdit;

  void Function(String storageKey, Message m)? onEditStored;

  /// Fired when a new PM row is created so the critical REQ starts watching the contact's profile.
  void Function(String peerPubkey)? onPMConversationAdded;

  void Function(String pubkey)? onKind0Stale;

  /// Fired when the closed-PM set changes so deleted PMs stay deleted across relaunches.
  void Function()? onClosedPmsChanged;

  /// Fired when the read watermark changes so it is persisted and backfill isn't re-counted as unread.
  void Function()? onChannelReadChanged;

  bool Function(String key)? readMarkQuiet;

  final Map<String, int> _pmQuietReopens = {};

  Map<String, int> get pmQuietReopens => Map.unmodifiable(_pmQuietReopens);

  bool quietReopened(String peer) => _pmQuietReopens.containsKey(peer);

  void hydratePmQuietReopens(Map<String, int> stamps) =>
      _pmQuietReopens.addAll(stamps);

  void _noteReopen(String peer, {bool anon = false}) {
    if (anon || (readMarkQuiet?.call(peer) ?? false)) {
      _pmQuietReopens[peer] = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    } else {
      _pmQuietReopens.remove(peer);
    }
  }

  void _pmConversationAdded(String peer, {bool anon = false}) {
    if (anon || (readMarkQuiet?.call(peer) ?? false)) return;
    onPMConversationAdded?.call(peer);
  }

  bool _quietReopenWins(String peer, Map<String, int> times) {
    final at = _pmQuietReopens[peer];
    return at != null && (times[peer] ?? 0) <= at;
  }

  void Function()? onQuietChannelRead;

  /// Fired on any group store mutation to drive the debounced cross-device group sync.
  void Function()? onGroupStoreChanged;

  /// Storage key → last-read created_at (sec); only newer messages bump the unread badge.
  final Map<String, int> _channelLastRead = <String, int>{};

  Map<String, int> get channelLastRead => Map.unmodifiable(_channelLastRead);

  /// Fired when a watermark advances so matching notifications are marked seen.
  void Function(String key, int tsSec)? onChannelReadMarked;

  List<Message>? _pmListFor(String key) {
    if (key.startsWith('pm-')) return state.messages[key];
    if (key.length != 64) return null;
    return state.messages[PmLogic.pmStorageKey(key)];
  }

  bool laneOnlyRead(String key, int fromSec, int toSec) {
    final list = _pmListFor(key);
    if (list == null || list.isEmpty) return false;
    var lane = false;
    var loud = false;
    for (final m in list) {
      final inRange = m.createdAt > fromSec && m.createdAt <= toSec;
      if (m.anonLane) {
        final at = m.anchorAt ?? m.createdAt;
        if (inRange || (at > fromSec && at <= toSec)) return true;
        lane = true;
        continue;
      }
      if (m.isSystemRow) continue;
      if (inRange) loud = true;
    }
    return lane && !loud;
  }

  bool laneOnlyEntry(String key) => laneOnlyRead(key, _channelLastRead[key] ?? 0,
      DateTime.now().millisecondsSinceEpoch ~/ 1000 + 1);

  bool laneOnlyIds(String key, num at, Iterable<String> ids) {
    final list = _pmListFor(key);
    if (list == null || list.isEmpty) return false;
    final want = ids.toSet();
    if (list.any((m) => m.anonLane && want.contains(m.id))) return true;
    var top = at.floor();
    for (final m in list) {
      if (!want.contains(m.id)) continue;
      if (!m.isSystemRow) return false;
      if (m.createdAt > top) top = m.createdAt;
    }
    Message? last;
    for (final m in list) {
      if (m.createdAt > top || (!m.anonLane && m.isSystemRow)) continue;
      if (last == null || m.createdAt >= last.createdAt) last = m;
    }
    return last != null && last.anonLane;
  }

  /// Records that [key] was read up to [tsSec], keeping the max.
  void markChannelRead(String key, int tsSec, {bool quiet = false}) {
    if (key.isEmpty || tsSec <= 0) return;
    final cur = _channelLastRead[key] ?? 0;
    if (tsSec <= cur) return;
    final laneOnly = !quiet && laneOnlyRead(key, cur, tsSec);
    _channelLastRead[key] = tsSec;
    _dropReadUnread(key, tsSec);
    if (quiet || laneOnly || (readMarkQuiet?.call(key) ?? false)) {
      onQuietChannelRead?.call();
    } else {
      onChannelReadChanged?.call();
    }
    onChannelReadMarked?.call(key, tsSec);
    onNavReadMarked?.call(key, tsSec);
  }

  void Function(String key, int tsSec)? onNavReadMarked;

  void Function(String fromKey, String toKey, bool columns)? onViewEntering;

  bool Function(ChatView from, ChatView to)? viewGate;

  int _pmReadMark(String peer) {
    final a = _channelLastRead[peer] ?? 0;
    final b = _channelLastRead[PmLogic.pmStorageKey(peer)] ?? 0;
    return a > b ? a : b;
  }

  static final RegExp _bareHexKey = RegExp(r'^[0-9a-f]{64}$');

  void _dropReadPmUnread(String peer, int tsSec) {
    final cur = state.unreadCounts[peer] ?? 0;
    if (cur <= 0) return;
    final msgs =
        state.messages[PmLogic.pmStorageKey(peer)] ?? const <Message>[];
    if (!msgs.any((x) => x.createdAt <= tsSec)) return;
    final left = msgs
        .where((x) =>
            x.createdAt > tsSec &&
            !x.isOwn &&
            !x.isSystemRow &&
            state.countsTowardUnread(x))
        .length;
    if (left >= cur) return;
    if (left > 0) {
      state.unreadCounts[peer] = left;
    } else {
      state.unreadCounts.remove(peer);
    }
    _scheduleEmit();
  }

  void _dropReadUnread(String key, int tsSec) {
    if (key.startsWith('pm-')) {
      _dropReadPmUnread(key.substring(3), tsSec);
    } else if (_bareHexKey.hasMatch(key)) {
      _dropReadPmUnread(key, tsSec);
      return;
    }
    if (key.startsWith('#')) {
      if ((state.unreadCounts[key] ?? 0) > 0) _setChannelUnread(key);
      return;
    }
    if (!key.startsWith('pm-') &&
        !key.startsWith('group-') &&
        (state.unreadCounts['#$key'] ?? 0) > 0) {
      _setChannelUnread('#$key');
    }
    final cur = state.unreadCounts[key] ?? 0;
    if (cur <= 0) return;
    final msgs = state.messages[key] ?? const <Message>[];
    final covered = msgs.any((x) => x.createdAt <= tsSec);
    if (!covered) return;
    final left = msgs
        .where((x) =>
            x.createdAt > tsSec && !x.isOwn && state.countsTowardUnread(x))
        .length;
    if (left >= cur) return;
    if (left > 0) {
      state.unreadCounts[key] = left;
    } else {
      state.unreadCounts.remove(key);
    }
    _scheduleEmit();
  }

  void hydrateChannelLastRead(Map<String, int> m) {
    m.forEach((k, v) {
      if (v > (_channelLastRead[k] ?? 0)) _channelLastRead[k] = v;
    });
  }

  /// True when [m] is newer than its conversation's read watermark.
  bool _isUnreadByWatermark(String key, Message m) =>
      m.createdAt > channelReadMark(key);

  Set<String> Function()? ownKeysGate;

  void Function()? onFirstMsgChanged;

  final Map<String, Set<String>> _firstMsgRooms = <String, Set<String>>{};

  void _noteFirstMsgRoom(String pk, String key) {
    if (pk.isEmpty || key.isEmpty) return;
    var rooms = _firstMsgRooms[pk];
    if (rooms == null) {
      rooms = <String>{};
      _firstMsgRooms[pk] = rooms;
      final max = appFirstMsgGate.limits.pendingMax;
      if (_firstMsgRooms.length > max) {
        for (final k in _firstMsgRooms.keys.toList()) {
          if (_firstMsgRooms.length <= max) break;
          if (k != pk && !appFirstMsgGate.isPending(k)) _firstMsgRooms.remove(k);
        }
        while (_firstMsgRooms.length > max) {
          _firstMsgRooms.remove(_firstMsgRooms.keys.first);
        }
      }
    }
    rooms.add(key);
  }

  int _firstMsgHeldAt(String key) {
    if (!appFirstMsgFilter) return 0;
    final list = state.messages[key];
    if (list == null) return 0;
    var at = 0;
    for (final m in list) {
      if (m.createdAt > at && state.firstMsgHeld(m)) at = m.createdAt;
    }
    return at;
  }

  bool _firstMsgCovers(String key, int ms) {
    if (ms <= 0) return false;
    final at = _firstMsgHeldAt(key);
    return at > 0 && at * 1000 >= ms;
  }

  void _noteFirstMsg(String pk, String id, int at, String key,
      {bool nymchat = false}) {
    final nym = nymchat || appAttestRegistry.tierOf(pk) != null;
    final r = appFirstMsgGate.admit(pk, id, at, nymchat: nym);
    if (r == 'first' || r == 'promoted' || r == 'nymchat') {
      onFirstMsgChanged?.call();
    }
    if (r == 'first') _noteFirstMsgRoom(pk, key);
    if (r == 'promoted' ||
        (r == 'nymchat' && _firstMsgRooms.containsKey(pk))) {
      _revealFirstMsg(pk);
    }
  }

  void _revealFirstMsg(String pk) {
    _visibilityChanged();
    final rooms = _firstMsgRooms.remove(pk) ??
        {
          for (final e in state.messages.entries)
            if (e.key.startsWith('#') && e.value.any((m) => m.pubkey == pk))
              e.key,
        };
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    final unnamed = _unnamed(pk);
    Message? named;
    for (final key in rooms) {
      final list = state.messages[key];
      if (list == null || !key.startsWith('#')) continue;
      final k = key.substring(1);
      Message? first;
      var newest = 0;
      for (final m in list) {
        if (m.pubkey != pk || m.isOwn || state.isMessageFiltered(m)) continue;
        first ??= m;
        if (m.timestamp > newest) newest = m.timestamp;
        if (unnamed &&
            !m.viaMesh &&
            !isPlaceholderNym(m.author) &&
            (named == null || m.createdAt > named.createdAt) &&
            _messageCarriesName(m)) {
          named = m;
        }
      }
      if (first == null) continue;
      if (newest > (state.channelLastActivity[key] ?? 0)) {
        state.channelLastActivity[key] = newest;
      }
      final u = state.users[pk];
      if (u != null) {
        u.lastSeen = mergeLastSeen(u.lastSeen, newest, nowMs);
        u.channels.add(k.toLowerCase());
        u.postedIn.add(k.toLowerCase());
        _notePerson(k.toLowerCase(), pk);
      }
      _recountChannelSoon(key);
      if (_hasChannel(k) ||
          state.blockedChannels.contains(k) ||
          state.hiddenChannels.contains(k)) {
        continue;
      }
      final isGeo = (first.geohash ?? '').isNotEmpty;
      _addChannelEntry(ChannelEntry(
        channel: first.channel ?? (isGeo ? first.geohash! : k),
        geohash: isGeo ? first.geohash! : '',
      ));
    }
    if (named != null) {
      noteTaggedName(pk, stripPubkeySuffix(named.author), named.createdAt);
    }
    _scheduleEmit();
  }

  void setFirstMsgFilter(bool on) {
    if (appFirstMsgFilter == on) return;
    appFirstMsgFilter = on;
    recountForFilters();
    _scheduleEmit();
  }

  void hydrateFirstMsg(
    Map<String, dynamic>? saved,
    Map<String, List<Message>> restored, {
    Set<String> trusted = const <String>{},
  }) {
    final now = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final seen = <Message>[
      for (final e in restored.entries)
        if (!e.key.startsWith('pm-') && !e.key.startsWith('group-'))
          for (final m in e.value)
            if (!m.isOwn &&
                !m.isPM &&
                !m.isGroup &&
                m.id.isNotEmpty &&
                m.pubkey.isNotEmpty &&
                m.pubkey != state.selfPubkey)
              m,
    ];
    if (saved != null) {
      appFirstMsgGate.load(saved);
      for (final m in seen) {
        appFirstMsgGate.admit(m.pubkey, m.id, m.createdAt,
            nymchat: m.nymClient);
      }
      for (final e in restored.entries) {
        if (e.key.startsWith('pm-') || e.key.startsWith('group-')) continue;
        for (final m in e.value) {
          if (appFirstMsgGate.isPending(m.pubkey)) {
            _noteFirstMsgRoom(m.pubkey, e.key);
          }
        }
      }
    } else {
      appFirstMsgGate.seed([for (final m in seen) m.pubkey], now);
      appFirstMsgGate.seed(trusted, now);
    }
    appFirstMsgGate.prune(now);
    recountForFilters();
    _scheduleEmit();
  }

  final Set<String> _unreadRecountPending = <String>{};

  int channelReadMark(String key) {
    final a = _channelLastRead[key] ?? 0;
    if (!key.startsWith('#')) return a;
    final b = _channelLastRead[key.substring(1)] ?? 0;
    return a > b ? a : b;
  }

  Set<String> _unreadOwnKeys() {
    final out = <String>{};
    if (state.selfPubkey.isNotEmpty) out.add(state.selfPubkey);
    final gate = ownKeysGate;
    if (gate != null) {
      try {
        out.addAll(gate());
      } catch (_) {}
    }
    return out;
  }

  @visibleForTesting
  int unreadScans = 0;

  int channelUnreadShown(String key) {
    unreadScans++;
    final list = state.messages[key] ?? const <Message>[];
    return _shownUnreadIn(key, list, list);
  }

  int _shownUnreadIn(String key, List<Message> list, Iterable<Message> subset) {
    final s = state;
    if (key.startsWith('#') && s.isChannelBlockedKey(key)) return 0;
    if (list.isEmpty) return 0;
    final lastRead = channelReadMark(key);
    final own = _unreadOwnKeys();
    final canFilter = _canFilter(s);
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    Set<String>? roots;
    var n = 0;
    for (final m in subset) {
      if (m.isSystemRow || m.isOwn || m.slowHeld) continue;
      if (m.createdAt <= lastRead || own.contains(m.pubkey)) continue;
      if (!s.countsTowardUnread(m)) continue;
      if (appThreadsEnabled && m.threadRoot != null) {
        roots ??= channelThreadRootIds(s, list,
            canFilter: canFilter, nowSec: nowSec, storageKey: key);
      }
      if (!channelMessageShown(s, m, list,
          canFilter: canFilter, nowSec: nowSec, rootIds: roots)) {
        continue;
      }
      n++;
    }
    return n;
  }

  bool _setChannelUnread(String key) {
    final count = _isConversationSeen(key) ? 0 : channelUnreadShown(key);
    if ((state.unreadCounts[key] ?? 0) == count &&
        state.unreadCounts.containsKey(key) == count > 0) {
      return false;
    }
    if (count > 0) {
      state.unreadCounts[key] = count;
    } else {
      state.unreadCounts.remove(key);
    }
    _scheduleEmit();
    return true;
  }

  void _recountChannelUnreads(Iterable<String> keys) {
    for (final k in keys.toList()) {
      if (k.startsWith('#')) _setChannelUnread(k);
    }
  }

  bool _plainUnreadArrival(String key, Message m) {
    if (!plainlyVisible(state, m) || state.isChannelBlockedKey(key)) {
      return false;
    }
    final list = state.messages[key] ?? const <Message>[];
    final id = threadKeyForMessage(m);
    return !list.any((x) => x.threadRoot != null && x.threadRoot == id);
  }

  void _countChannelArrival(String key, Message m, [int trimmed = 0]) {
    if (_unreadRecountPending.contains(key)) return;
    if (trimmed < 0 || !_plainUnreadArrival(key, m)) {
      _recountChannelSoon(key);
      return;
    }
    var n = state.unreadCounts[key] ?? 0;
    if (!m.isOwn &&
        !m.isSystemRow &&
        !m.slowHeld &&
        m.createdAt > channelReadMark(key) &&
        !_unreadOwnKeys().contains(m.pubkey) &&
        state.countsTowardUnread(m)) {
      n++;
    }
    _putChannelUnread(key, n - trimmed);
  }

  void _recountChannelSoon(String key) {
    if (_batchDepth > 0) {
      _unreadRecountPending.add(key);
    } else {
      _setChannelUnread(key);
    }
  }

  void _putChannelUnread(String key, int n) {
    if (n > 0) {
      state.unreadCounts[key] = n;
    } else {
      state.unreadCounts.remove(key);
    }
  }

  void _dropTrimmedUnread(String key, int counted) {
    if (counted == 0 ||
        _unreadRecountPending.contains(key) ||
        _isConversationSeen(key)) {
      return;
    }
    if (counted < 0) {
      _setChannelUnread(key);
      return;
    }
    _putChannelUnread(key, (state.unreadCounts[key] ?? 0) - counted);
    _scheduleEmit();
  }

  bool _isLivePmUnreadByWatermark(String key, Message m) {
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    final live = !m.isHistorical && nowMs - m.timestamp <= 30000;
    final lastRead = _pmReadMark(key);
    if (!live) return m.createdAt > lastRead;
    return NotifyView.readTs(m.createdAt, nowMs ~/ 1000, live) >= lastRead;
  }

  /// Columns-mode read gate: true only when the key's column is focused, at the bottom, and the app is visible.
  bool Function(String storageKey)? columnsReadGate;

  /// The open thread, wired by the UI; unwired reads as no thread open.
  ActiveThread? Function()? openThreadGate;

  bool Function(String storageKey)? columnHoldsGate;

  bool get columnsShown => columnHoldsGate != null;

  void Function()? onChatsGone;
  void Function(String storageKey)? onChatBack;

  bool chatGone(String storageKey) {
    if (storageKey.startsWith('pm-')) {
      final pk = storageKey.substring(3);
      return _closedPMs.contains(pk) &&
          !state.pmConversations.any((c) => c.pubkey == pk);
    }
    if (storageKey.startsWith('group-')) {
      final gid = storageKey.substring(6);
      return _leftGroups.contains(gid) && !state.groups.any((g) => g.id == gid);
    }
    return false;
  }

  /// True when a new message for [storageKey] is already seen (active view, or columns gate passes).
  bool _isConversationSeen(String storageKey) {
    final gate = columnsReadGate;
    if (gate != null) return gate(storageKey);
    return appVisible && storageKey == state.view.storageKey;
  }

  bool appVisible = true;

  void setAppVisible(bool visible) {
    appVisible = visible;
    if (visible) {
      flushGeoPresence();
    } else {
      _geoPresenceFlush?.cancel();
      _geoPresenceFlush = null;
    }
  }

  bool isConversationSeen(String storageKey) => _isConversationSeen(storageKey);

  /// Replies collapsed behind a hidden thread must not advance the read watermark, or their mentions land pre-viewed.
  bool _hiddenThreadReply(String storageKey, Message m) => threadReplyHidden(
        state: state,
        openThread: openThreadGate?.call(),
        storageKey: storageKey,
        threadRoot: m.threadRoot,
      );

  /// Clears [key]'s unread badge and stamps its read watermark to max(now, newest message).
  void clearUnread(String key) {
    if (key.isEmpty) return;
    var lastTs = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final msgs = state.messages[key];
    if (msgs != null) {
      for (final m in msgs) {
        if (m.createdAt > lastTs) lastTs = m.createdAt;
      }
    }
    // Badges may be bucketed under the storage key or the bare id, so clear both.
    String? alt;
    if (key.startsWith('pm-')) {
      alt = key.substring(3);
    } else if (key.startsWith('group-')) {
      alt = key.substring(6);
    } else if (key.startsWith('#')) {
      alt = key.substring(1);
    }
    var removed = state.unreadCounts.remove(key) != null;
    if (alt != null && state.unreadCounts.remove(alt) != null) removed = true;
    markChannelRead(key, lastTs);
    if (alt != null) markChannelRead(alt, lastTs);
    // Ambient: unread badges render only in the sidebar, so clearing must not rebuild the conversation.
    if (removed) runAmbient(_scheduleEmit);
  }

  List<String> unreadStorageKeys({bool Function(String storageKey)? skip}) => [
        for (final key in <String>{
          for (final e in state.unreadCounts.entries)
            if (e.value > 0) _unreadStorageKey(e.key),
        })
          if (!(skip?.call(key) ?? false)) key,
      ];

  void markAllChatsRead({bool Function(String storageKey)? skip}) {
    unreadStorageKeys(skip: skip).forEach(clearUnread);
  }

  /// Clears unread for every column the [columnsReadGate] passes, when the app returns to the foreground.
  void markVisibleColumnsRead() {
    final gate = columnsReadGate;
    if (gate == null) {
      final key = state.view.storageKey;
      if (!appVisible || key.isEmpty) return;
      if ((state.unreadCounts[key] ?? 0) > 0 ||
          (state.unreadCounts[state.view.id] ?? 0) > 0) {
        clearUnread(_unreadStorageKey(key));
      }
      return;
    }
    // Snapshot because `clearUnread` mutates; bare ids are resolved to storage keys so both buckets clear.
    for (final key in state.unreadCounts.keys.toList()) {
      if (gate(key)) clearUnread(_unreadStorageKey(key));
    }
  }

  /// Resolves a storage key or bare id to the storage key [clearUnread] derives its buckets from.
  String _unreadStorageKey(String key) {
    if (key.startsWith('#') ||
        key.startsWith('pm-') ||
        key.startsWith('group-')) {
      return key;
    }
    if (state.messages.containsKey('pm-$key') || state.users.containsKey(key)) {
      return 'pm-$key';
    }
    if (state.messages.containsKey('group-$key') ||
        state.groups.any((g) => g.id == key)) {
      return 'group-$key';
    }
    return '#$key';
  }

  /// Clears the session dedup sets so a restore after a cache wipe isn't dropped as duplicates.
  void clearSessionDedup() {
    _seenIds.clear();
    _seenCopyKeys.clear();
    _seenNymMessageIds.clear();
    _deletedEventIds.clear();
    _pendingDeletions.clear();
    // Dropped in lockstep with the caller's `messages` wipe.
    _msgByAnyId.clear();
    _convKeyByAnyId.clear();
  }

  int _localSeq = 1000000;
  int _ingestSeq = 1;
  final Set<String> _seenIds = <String>{};
  final Set<String> _seenCopyKeys = <String>{};

  bool _claimCopy(String pubkey, int ms, String content) {
    if (pubkey.isEmpty || ms <= 0) return true;
    return _seenCopyKeys.add('$pubkey|$ms|$content');
  }

  /// nymMessageIds already ingested; wrap ids differ per recipient copy.
  final Set<String> _seenNymMessageIds = <String>{};

  @visibleForTesting
  int get seenNymIdCount => _seenNymMessageIds.length;

  String _nymIdKey(String pubkey, String nid, {bool verified = true}) =>
      '${verified ? '' : '?'}$pubkey|$nid';

  bool _noteNymId(Message m, String nid) {
    final key = _nymIdKey(m.pubkey, nid, verified: m.senderVerified != false);
    if (_seenNymMessageIds.contains(key)) return false;
    _rememberNymId(key);
    return true;
  }

  void _rememberNymId(String key) {
    _seenNymMessageIds.add(key);
    if (_seenNymMessageIds.length > 20000) {
      final keep = _seenNymMessageIds
          .skip(_seenNymMessageIds.length - 16000)
          .toList(growable: false);
      _seenNymMessageIds
        ..clear()
        ..addAll(keep);
    }
  }

  /// Edits that arrived before their original: originalId → editor pubkey → new content (capped).
  final Map<String, Map<String, String>> _pendingEdits =
      <String, Map<String, String>>{};

  final Map<String, EditCandidate> _pendingEditCand =
      <String, EditCandidate>{};

  final Map<String, EditCandidate> _editHeads = <String, EditCandidate>{};

  final Map<String, List<EditCandidate>> _staleEdits =
      <String, List<EditCandidate>>{};

  /// PM peers the user closed; their older backlog is ignored.
  final Set<String> _closedPMs = <String>{};

  /// peer → close time (sec); only a strictly newer message re-opens the thread.
  final Map<String, int> _closedPMTimes = <String, int>{};

  final Set<String> _leftGroups = <String>{};

  /// group id → leave time (sec); only a strictly newer re-invite/add/unban resurrects the group.
  final Map<String, int> _leftGroupTimes = <String, int>{};

  /// Per-session nonce so optimistic ids are never reused across launches and stale keys can't re-attach.
  final String _sessionNonce = () {
    final r = Random.secure();
    return List.generate(
        4, (_) => r.nextInt(256).toRadixString(16).padLeft(2, '0')).join();
  }();

  int _nextLocalSeq() => _localSeq++;
  int _nextIngestSeq() => _ingestSeq++;

  Set<String> get closedPMs => _closedPMs;

  /// The leave time (sec) for [groupId], or 0 if never left.
  int leftGroupTime(String groupId) => _leftGroupTimes[groupId] ?? 0;

  bool isLeftGroup(String groupId) => _leftGroups.contains(groupId);

  /// Clears the left mark so a re-invite can resurrect the group; with [createdAtSec], only if newer than the leave.
  bool clearLeftGroup(String groupId, {int? createdAtSec}) {
    if (!_leftGroups.contains(groupId)) return true;
    if (createdAtSec != null &&
        createdAtSec <= (_leftGroupTimes[groupId] ?? 0)) {
      return false;
    }
    _leftGroups.remove(groupId);
    _leftGroupTimes.remove(groupId);
    return true;
  }

  /// Switches to a live, identity-backed empty state once an identity boots.
  void goLive(String pubkey, String nym) {
    _seenIds.clear();
    _nameTimes.clear();
    _placeholderNameTimes.clear();
    _seenCopyKeys.clear();
    _seenNymMessageIds.clear();
    _pendingEdits.clear();
    _editHeads.clear();
    _staleEdits.clear();
    _closedPMs.clear();
    _closedPMTimes.clear();
    _leftGroups.clear();
    _leftGroupTimes.clear();
    _reactors.clear();
    _bitchatRx.clear();
    _bitchatRxIds.clear();
    _bitchatRxCap.clear();
    _bitchatRxOrphans.clear();
    _dirtyReactionIds.clear();
    _droppedReactionIds.clear();
    _reactionLastAction.clear();
    _liveReactionPairs.clear();
    _heldReactionIds.clear();
    _heldScopedReactions.clear();
    _channelMessageReaders.clear();
    _closedPolls.clear();
    _readIdsByReader.clear();
    _pendingPmReceipts.clear();
    _pendingBitchatReceipts.clear();
    _processedPollVoteIds.clear();
    _pendingPollVotes.clear();
    _pendingDeletions.clear();
    _msgByAnyId.clear();
    _convKeyByAnyId.clear();
    _channelPeople.clear();
    _clearFirstMsg();
    SpamFilter.clearVerdicts();
    state = AppState.live(pubkey, nym);
    _syncShownSelf();
    state.nymchatPubkeys.addAll(kTrustRootPubkeys);
    // Seeds Nymbot with its brand avatar and an always-online status so every surface renders it consistently.
    state.users[kNymbotPubkey] = VerifiedBotUser(
      pubkey: kNymbotPubkey,
      nym: 'Nymbot',
      status: UserStatus.online,
      lastSeen: DateTime.now().millisecondsSinceEpoch,
      profile: UserProfile(
        picture: kNymbotAvatarAsset,
        banner: kNymbotBannerAsset,
      ),
    );
    nymIndex.put(state.users, kNymbotPubkey);
  }

  /// Resets to the empty logged-out shell, clearing all session-scoped dedup and private maps.
  void reset() {
    _seenIds.clear();
    _seenCopyKeys.clear();
    _seenNymMessageIds.clear();
    _pendingEdits.clear();
    _editHeads.clear();
    _staleEdits.clear();
    _closedPMs.clear();
    _closedPMTimes.clear();
    _leftGroups.clear();
    _leftGroupTimes.clear();
    _reactors.clear();
    _bitchatRx.clear();
    _bitchatRxIds.clear();
    _bitchatRxCap.clear();
    _bitchatRxOrphans.clear();
    _dirtyReactionIds.clear();
    _droppedReactionIds.clear();
    _reactionLastAction.clear();
    _liveReactionPairs.clear();
    _heldReactionIds.clear();
    _heldScopedReactions.clear();
    _channelMessageReaders.clear();
    _closedPolls.clear();
    _readIdsByReader.clear();
    _pendingPmReceipts.clear();
    _pendingBitchatReceipts.clear();
    _processedPollVoteIds.clear();
    _pendingPollVotes.clear();
    _pendingDeletions.clear();
    // NIP-09 memory goes too: the on-disk copy was wiped or belongs to the departing identity.
    _deletedEventIds.clear();
    _msgByAnyId.clear();
    _convKeyByAnyId.clear();
    _channelPeople.clear();
    _clearFirstMsg();
    SpamFilter.clearVerdicts();
    state = AppState.empty();
    _syncShownSelf();
  }

  void _clearFirstMsg() {
    appFirstMsgGate = FirstMsgGate(limits: appFirstMsgGate.limits);
    _firstMsgRooms.clear();
    onFirstMsgChanged = null;
  }

  void setIdentity(String pubkey, String nym) {
    state = state.copyWith(selfPubkey: pubkey, selfNym: nym);
    _syncShownSelf();
  }

  void setConnectedRelays(int count) {
    if (count == state.connectedRelays) return;
    _setRelay(() => state._relay.connected = count);
  }

  void setPoolLinked(bool linked) {
    if (linked == state.poolLinked) return;
    _setRelay(() => state._relay.poolLinked = linked);
  }

  void _setRelay(void Function() apply) {
    final online = state.connectedRelays > 0;
    final linked = state.relayLinked;
    apply();
    if (online != state.connectedRelays > 0) {
      state._relay.onlineSinceMs =
          online ? 0 : DateTime.now().millisecondsSinceEpoch;
    }
    relayTicks.value++;
    if (online != state.connectedRelays > 0 || linked != state.relayLinked) {
      state = state.copyWith(usersRev: state.usersRev);
    }
  }

  void setProxyMode(bool proxy) {
    if (proxy == state.proxyMode) return;
    state = state.copyWith(proxyMode: proxy);
  }

  void setChannelArchiveAvailable(Iterable<String> names, bool ok) {
    var changed = false;
    for (final raw in names) {
      final name = raw.toLowerCase();
      if (name.isEmpty) continue;
      changed |= ok
          ? state.archiveUnavailable.remove(name)
          : state.archiveUnavailable.add(name);
    }
    if (changed) state = state.copyWith();
  }

  // Web of trust ("nym-vouch").

  /// Adds [pubkey] to the trust graph; returns true when newly added.
  bool markNymchatPubkey(String pubkey) {
    final added = TrustGraph.add(
      state.nymchatPubkeys,
      pubkey,
      selfPubkey: state.selfPubkey,
    );
    if (added) {
      _visibilityChanged();
      _scheduleEmit();
    }
    return added;
  }

  /// Records [pubkey] in our own vouch list; returns true when newly added; doesn't notify listeners.
  bool observeNymchatPubkey(String pubkey) {
    return TrustGraph.add(
      state.nymchatVouches,
      pubkey,
      selfPubkey: state.selfPubkey,
    );
  }

  /// Ingests a peer's vouch list, honored only if [authorPubkey] is already trusted; true when something new was added.
  bool ingestVouchList({
    required String authorPubkey,
    required List<String> vouchedPubkeys,
  }) {
    if (authorPubkey.isEmpty || authorPubkey == state.selfPubkey) return false;
    if (state.blockedUsers.contains(authorPubkey)) return false;
    // Rooted trust: a stranger can't inject vouches.
    if (!state.nymchatPubkeys.contains(authorPubkey)) return false;
    var added = false;
    for (final pk in vouchedPubkeys) {
      if (pk == state.selfPubkey) continue;
      if (TrustGraph.add(state.nymchatPubkeys, pk,
          selfPubkey: state.selfPubkey)) {
        added = true;
      }
    }
    if (added) {
      _visibilityChanged();
      _scheduleEmit();
    }
    return added;
  }

  /// Counts a message toward earned trust (two distinct messages); true when [pubkey] just became trusted.
  bool trackPubkeyMessage(String pubkey, String eventId) {
    if (pubkey.isEmpty || eventId.isEmpty) return false;
    if (state.trustedPubkeys.contains(pubkey)) return false;
    final ids = _pubkeyMsgIds.putIfAbsent(pubkey, () => <String>{});
    if (_pubkeyMsgIds.length > 20000) {
      _pubkeyMsgIds.remove(_pubkeyMsgIds.keys.first);
    }
    ids.add(eventId);
    if (ids.length >= 2) {
      _pubkeyMsgIds.remove(pubkey);
      state.trustedPubkeys.add(pubkey);
      if (state.trustedPubkeys.length > 50000) {
        state.trustedPubkeys.remove(state.trustedPubkeys.first);
      }
      if (nymVouchSpamGateEnabled) _visibilityChanged();
      _scheduleEmit();
      return true;
    }
    return false;
  }

  /// Loads persisted web-of-trust sets on boot, additive over the seeded roots.
  void hydrateTrustSets(
    Set<String> pubkeys,
    Set<String> vouches,
    Set<String> trusted,
  ) {
    if (pubkeys.isEmpty && vouches.isEmpty && trusted.isEmpty) return;
    state.nymchatPubkeys.addAll(pubkeys);
    state.nymchatVouches.addAll(vouches);
    state.trustedPubkeys.addAll(trusted);
    _visibilityChanged();
    _scheduleEmit();
  }

  /// pubkey → distinct message ids seen this session until trust is earned (capped at 20000 senders).
  final Map<String, Set<String>> _pubkeyMsgIds = {};

  /// messageId → emoji → reactor pubkey → nym; [AppState.reactions] is derived from this.
  final Map<String, Map<String, Map<String, String>>> _reactors = {};

  final Map<String, Map<String, Map<String, _BitchatRxEntry>>> _bitchatRx = {};
  final Set<String> _bitchatRxIds = {};
  final Map<String, int> _bitchatRxCap = {};
  final Map<String, List<_BitchatRxPending>> _bitchatRxOrphans = {};

  /// `messageId:emoji:pubkey` → last action ts (sec); latest action wins on out-of-order delivery.
  final Map<String, int> _reactionLastAction = {};

  final Set<String> _liveReactionPairs = <String>{};

  void _noteLiveReaction(String messageId, String emoji, String reactor) {
    _liveReactionPairs.add('$messageId\n$emoji\n$reactor');
    if (_liveReactionPairs.length > 4000) {
      _liveReactionPairs.remove(_liveReactionPairs.first);
    }
  }
  final Set<String> _heldReactionIds = {};
  final Map<String, Set<String>> _heldScopedReactions = {};

  /// Channel read receipts: message id → reader pubkey → nym, kept separately so early receipts can replay.
  final Map<String, Map<String, String>> _channelMessageReaders = {};

  final Map<String, Set<String>> _readIdsByReader = {};

  /// Live-only PM/group receipts that beat their own message's restore, keyed by nymMessageId, replayed on index.
  final Map<String, DeliveryStatus> _pendingPmReceipts = {};

  final Map<String, Map<String, DeliveryStatus>> _pendingBitchatReceipts = {};

  /// Dedup set for poll-vote events (capped at 3000).
  final Set<String> _processedPollVoteIds = {};

  /// Votes that arrived before their poll.
  final Map<String, List<PollVote>> _pendingPollVotes = {};

  Set<String> get processedPollVoteIds => _processedPollVoteIds;

  // Coalesced emission.

  /// Depth of the current [runBatched] scope; nested batches flush with the outermost.
  int _batchDepth = 0;
  bool _pendingEmit = false;

  /// Lists that need one sort at batch flush; only populated while batching.
  final Set<String> _dirtySortKeys = <String>{};

  /// Bumped by every [_scheduleEmit]; ambient emits leave it alone.
  int _displayRev = 0;

  /// When > 0 the current emit is ambient and must not advance [_displayRev].
  int _ambientDepth = 0;

  /// Notifies listeners now, or at the end of the enclosing [runBatched].
  void _scheduleEmit() {
    if (_usersKeptDepth == 0) _usersTouched = true;
    if (_ambientDepth == 0) {
      _displayRev++;
      _globalRev++;
    }
    if (_batchDepth > 0) {
      _pendingEmit = true;
      return;
    }
    _emitNow();
  }

  int _globalRev = 0;
  int _emittedSig = 0;

  int _visibilitySig() => Object.hash(
        state.contentFilterSignature,
        state.autoMutedUsers.length,
        identityHashCode(ServerQuiet.keys),
        state.clientGatesActive,
        AppState._visibilityRev,
        appSpamFilterEnabled,
        appSpamFilterAggressive,
        state.blockedUsers.length,
        state.blockedKeywords.length,
      );

  void _scheduleEmitFor(String key) {
    if (_usersKeptDepth == 0) _usersTouched = true;
    if (_ambientDepth > 0 || _visibilitySig() != _emittedSig) {
      _scheduleEmit();
      return;
    }
    state.keyRevs[key] = (state.keyRevs[key] ?? 0) + 1;
    _displayRev++;
    if (_batchDepth > 0) {
      _pendingEmit = true;
      return;
    }
    _emitNow();
  }

  bool _usersTouched = false;
  int _usersKeptDepth = 0;

  T _usersKept<T>(T Function() body) {
    _usersKeptDepth++;
    try {
      return body();
    } finally {
      _usersKeptDepth--;
    }
  }

  void _emitNow() {
    final usersRev = _usersTouched ? state.usersRev + 1 : state.usersRev;
    _usersTouched = false;
    final next = state.copyWith(
        displayRev: _displayRev, globalRev: _globalRev, usersRev: usersRev);
    _emittedSig = 0;
    state = next;
    _emittedSig = _visibilitySig();
  }

  /// Emits without advancing [AppState.displayRev]; use only for changes the message list never renders.
  T runAmbient<T>(T Function() body) {
    _ambientDepth++;
    try {
      return body();
    } finally {
      _ambientDepth--;
    }
  }

  /// Coalesces notifies and sorts in [body] into one emit; [body] must be synchronous.
  T runBatched<T>(T Function() body) {
    _batchDepth++;
    try {
      return body();
    } finally {
      _batchDepth--;
      if (_batchDepth == 0) {
        _flushDirtySorts();
        if (_pendingEmit) {
          _pendingEmit = false;
          _emitNow();
        }
      }
    }
  }

  void ingestEvents(Iterable<NostrEvent> events) {
    runBatched(() {
      for (final e in events) {
        try {
          ingestEvent(e);
        } catch (_) {
          // Skip a malformed event; never abort the batch.
        }
      }
    });
  }

  /// Keeps [list] sorted: binary insertion live, one deferred sort inside a batch.
  void _insertMessageSorted(String key, List<Message> list, Message m) {
    _indexMessage(key, m);
    if (_batchDepth > 0) {
      list.add(m);
      _dirtySortKeys.add(key);
      return;
    }
    var lo = 0;
    var hi = list.length;
    while (lo < hi) {
      final mid = (lo + hi) >> 1;
      if (compareMessages(list[mid], m) <= 0) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    list.insert(lo, m);
  }

  /// Channel keys to re-cap once the batch's deferred sort restores order.
  final Set<String> _channelCapPending = <String>{};

  /// Channel history is a rolling 24-hour window; set by [NostrController], null in tests.
  void Function()? onAgedChannelMessage;

  void Function(String pubkey, int untilMs)? onAutoMuted;

  Set<String> pruneChannelHistoryWindow() {
    final floor = channelWindowFloorSec();
    final dropped = <String>{};
    final swept = <String>[];
    for (final entry in state.messages.entries) {
      final key = entry.key;
      if (key.startsWith('pm-') || key.startsWith('group-')) continue;
      final list = entry.value;
      if (list.isEmpty || !list.any((m) => m.createdAt < floor)) continue;

      // Keep thread roots so in-window replies don't reflow inline.
      final keep = <Message>[];
      final wanted = <String>{};
      for (final m in list) {
        if (m.createdAt < floor) continue;
        keep.add(m);
        final root = m.threadRoot;
        if (root != null && root.isNotEmpty) wanted.add(root);
      }
      for (final m in keep) {
        wanted.remove(threadKeyForMessage(m));
      }
      final pinned = <Message>[];
      for (final m in list) {
        if (m.createdAt >= floor) continue;
        if (wanted.isNotEmpty && wanted.remove(threadKeyForMessage(m))) {
          pinned.add(m);
        } else {
          dropped.add(m.id);
          final shared = m.nymMessageId;
          if (shared != null && shared.isNotEmpty) dropped.add(shared);
          _unindexMessage(m);
          state.reactions.remove(m.id);
        }
      }
      list
        ..clear()
        ..addAll(pinned)
        ..addAll(keep);
      chatNavNoteEdit(list);
      swept.add(key);
    }
    for (final key in swept) {
      _setChannelUnread(key);
    }
    if (dropped.isNotEmpty) _scheduleEmit();
    return dropped;
  }

  /// Trims a channel to the newest [_kChannelHistoryCap] messages; [list] must be oldest-first.
  int _capChannelHistory(List<Message> list, {String? key}) {
    if (list.length <= _kChannelHistoryCap) return 0;
    final gone = state.storeOverflow(list, _kChannelHistoryCap).toSet();
    if (gone.isEmpty) return 0;
    final wanted = <String>{};
    for (var i = 0; i < list.length; i++) {
      if (gone.contains(i)) continue;
      final root = list[i].threadRoot;
      if (root != null && root.isNotEmpty) wanted.add(root);
    }
    for (var i = 0; i < list.length && wanted.isNotEmpty; i++) {
      if (!gone.contains(i)) wanted.remove(threadKeyForMessage(list[i]));
    }
    final kept = <Message>[];
    final removed = <Message>[];
    for (var i = 0; i < list.length; i++) {
      final m = list[i];
      if (!gone.contains(i) ||
          (wanted.isNotEmpty && wanted.remove(threadKeyForMessage(m)))) {
        kept.add(m);
      } else {
        _unindexMessage(m);
        removed.add(m);
      }
    }
    var counted = 0;
    if (key != null && key.startsWith('#') && removed.isNotEmpty) {
      counted = removed.any((m) => m.expiresAt != null)
          ? -1
          : _shownUnreadIn(key, list, removed);
    }
    list
      ..clear()
      ..addAll(kept);
    chatNavNoteTrim(list, removed.length);
    return counted;
  }

  // Message id index: event id and nymMessageId → message; stale entries only cost memory, never a wrong match.
  final Map<String, Message> _msgByAnyId = <String, Message>{};
  final Map<String, String> _convKeyByAnyId = <String, String>{};

  /// Indexes [m]'s event id and nymMessageId against [convKey]; idempotent.
  void _indexMessage(String convKey, Message m) {
    if (m.id.isNotEmpty) {
      _msgByAnyId[m.id] = m;
      _convKeyByAnyId[m.id] = convKey;
      _heldReactionIds.remove(m.id);
    }
    final nid = m.nymMessageId;
    if (nid != null && nid.isNotEmpty) {
      if (_takesNymIndex(nid, m)) {
        _msgByAnyId[nid] = m;
        _convKeyByAnyId[nid] = convKey;
      }
      final held = _heldReactionIds.remove(nid);
      if (m.id.isNotEmpty &&
          m.id != nid &&
          (held || _reactors.containsKey(nid))) {
        _migrateReactionKey(nid, m.id);
      }
      _releaseScopedReactions(nid, m);
      // Replay receipts that arrived before this own message was indexed.
      if (m.isOwn && _pendingPmReceipts.isNotEmpty) {
        final pending = _pendingPmReceipts.remove(nid.toLowerCase());
        if (pending != null &&
            PmLogic.statusOrder(pending) >
                PmLogic.statusOrder(m.deliveryStatus)) {
          m.deliveryStatus = pending;
        }
      }
    }
    final bid = m.bitchatMessageId;
    if (m.isOwn && bid != null && bid.isNotEmpty) {
      _msgByAnyId[bid] = m;
      _convKeyByAnyId[bid] = convKey;
      _pendingPmReceipts.remove(bid.toLowerCase());
      final byReader = _pendingBitchatReceipts.remove(bid.toLowerCase());
      final peer = convKey.startsWith('pm-') ? convKey.substring(3) : null;
      final pending = peer == null ? null : byReader?[peer];
      if (pending != null &&
          PmLogic.statusOrder(pending) > PmLogic.statusOrder(m.deliveryStatus)) {
        m.deliveryStatus = pending;
      }
    }
  }

  bool _takesNymIndex(String nid, Message m) {
    final ex = _msgByAnyId[nid];
    if (ex == null || identical(ex, m) || m.isOwn) return true;
    if (!ex.isOwn && ex.pubkey == m.pubkey && m.senderVerified != false) {
      return true;
    }
    final key = _convKeyByAnyId[nid];
    final list = key == null ? null : state.messages[key];
    return list == null || !list.any((e) => identical(e, ex));
  }

  /// The stored message for its event/wrap id or shared nymMessageId, or null.
  Message? messageById(String id) => id.isEmpty ? null : _rowFor(id);

  Message? _rowFor(String id) {
    final held = _msgByAnyId[id];
    if (held != null) return held;
    final poll = state.polls[id];
    return poll == null ? null : state.pollRow(poll);
  }

  String? _convKeyFor(String id) {
    final held = _convKeyByAnyId[id];
    if (held != null) return held;
    final poll = state.polls[id];
    return poll == null ? null : PollMessage.keyOf(poll);
  }

  Message? quoteSourceFor(String id, String fullNym, {String pubkey = ''}) {
    if (id.isEmpty) return null;
    final pk = pubkey.toLowerCase();
    final sfx = ContentFilter.nymSuffix(fullNym);
    bool byAuthor(Message m) => pk.isNotEmpty
        ? m.pubkey.toLowerCase() == pk
        : sfx.isEmpty ||
            m.pubkey.length != 64 ||
            m.pubkey.toLowerCase().endsWith(sfx);
    final indexed = _msgByAnyId[id];
    Message? hit = indexed != null && byAuthor(indexed) ? indexed : null;
    for (final list in state.messages.values) {
      for (final m in list) {
        if ((m.id != id && m.nymMessageId != id) || !byAuthor(m)) continue;
        if (hit == null || newerCopy(hit, m)) hit = m;
      }
    }
    return hit;
  }

  bool quoteSourceDeleted(String id, String pubkey, String fullNym) {
    if (id.isEmpty) return false;
    if (_deletedEventIds.contains(id)) return true;
    if (pubkey.isNotEmpty) {
      return _deletedEventIds.contains(_scopedDeletedId(pubkey, id));
    }
    final sfx = ContentFilter.nymSuffix(fullNym);
    if (sfx.isEmpty) return false;
    final tail = ':$id';
    return _deletedEventIds.any((k) =>
        k.length == 64 + tail.length &&
        k.endsWith(tail) &&
        k.substring(0, 64).toLowerCase().endsWith(sfx));
  }

  String shownTextFor(String text, String messageId) {
    if (!text.contains('>')) return text;
    final m = messageById(messageId);
    return state.stripBlockedQuotes(text, m?.quoted ?? const <String>[]);
  }

  ({String shown, String head}) editSeed(String raw, String messageId) {
    final shown = shownTextFor(raw, messageId);
    final head = shown != raw && raw.endsWith(shown)
        ? raw.substring(0, raw.length - shown.length)
        : '';
    return (shown: shown, head: head);
  }

  /// Drops [m]'s index entries only while they still point at [m].
  void _unindexMessage(Message m) {
    if (m.id.isNotEmpty && identical(_msgByAnyId[m.id], m)) {
      _msgByAnyId.remove(m.id);
      _convKeyByAnyId.remove(m.id);
    }
    final nid = m.nymMessageId;
    if (nid != null && nid.isNotEmpty && identical(_msgByAnyId[nid], m)) {
      _msgByAnyId.remove(nid);
      _convKeyByAnyId.remove(nid);
    }
  }

  /// Drops lingering failed optimistic twins of [content] once a copy is reconciled as sent; returns true if any removed.
  bool _dropFailedOptimisticTwins(
      List<Message> list, String content, Message keep) {
    var removed = false;
    for (var i = list.length - 1; i >= 0; i--) {
      final ex = list[i];
      if (identical(ex, keep)) continue;
      if (ex.id.startsWith('_optim_') &&
          ex.deliveryStatus == DeliveryStatus.failed &&
          ex.content == content) {
        _unindexMessage(ex);
        list.removeAt(i);
        chatNavNoteEdit(list);
        removed = true;
      }
    }
    return removed;
  }

  final Set<String> _blockedCapPending = <String>{};

  void _capBlockedSender(String key, List<Message> list, String pubkey) {
    if (pubkey.isEmpty ||
        pubkey == state.selfPubkey ||
        !state.blockedUsers.contains(pubkey)) {
      return;
    }
    if (_batchDepth > 0) {
      _blockedCapPending.add(key);
      return;
    }
    _trimBlocked(list);
  }

  void _trimBlocked(List<Message> list) {
    if (list.length <= ContentFilter.blockedKeep) return;
    var blocked = 0;
    for (final m in list) {
      if (!m.isOwn &&
          m.pubkey != state.selfPubkey &&
          state.blockedUsers.contains(m.pubkey)) {
        blocked++;
      }
    }
    if (blocked <= ContentFilter.blockedKeep) return;
    final drop = ContentFilter.blockedOverflow(
        state._cf,
        [for (final m in list) CfItem(pubkey: m.pubkey, own: m.isOwn)],
        ContentFilter.blockedKeep);
    if (drop.isEmpty) return;
    for (final i in drop.reversed) {
      _unindexMessage(list[i]);
      list.removeAt(i);
    }
    chatNavNoteEdit(list);
  }

  void _sortNoted(List<Message> list) {
    var ordered = true;
    for (var i = 1; i < list.length; i++) {
      if (compareMessages(list[i - 1], list[i]) >= 0) {
        ordered = false;
        break;
      }
    }
    list.sort(compareMessages);
    if (!ordered) chatNavNoteEdit(list);
  }

  /// Sorts lists touched out of order during a batch, then re-caps overgrown channels.
  void _flushDirtySorts() {
    if (_dirtySortKeys.isNotEmpty) {
      for (final key in _dirtySortKeys) {
        final list = state.messages[key];
        if (list != null) _sortNoted(list);
      }
      _dirtySortKeys.clear();
    }
    if (_blockedCapPending.isNotEmpty) {
      for (final key in _blockedCapPending) {
        final list = state.messages[key];
        if (list != null) _trimBlocked(list);
      }
      _blockedCapPending.clear();
    }
    if (_channelCapPending.isNotEmpty) {
      final capped = _channelCapPending.toList();
      _channelCapPending.clear();
      for (final key in capped) {
        final list = state.messages[key];
        if (list != null) {
          _dropTrimmedUnread(key, _capChannelHistory(list, key: key));
        }
      }
    }
    if (_unreadRecountPending.isNotEmpty) {
      final keys = _unreadRecountPending.toList();
      _unreadRecountPending.clear();
      _recountChannelUnreads(keys);
    }
  }

  final Set<String> _blobDroppedIds = <String>{};

  void noteDroppedBlobId(String id) {
    if (id.isEmpty || !_blobDroppedIds.add(id)) return;
    if (_blobDroppedIds.length > 5000) {
      final keep = _blobDroppedIds.skip(_blobDroppedIds.length - 4000).toList();
      _blobDroppedIds
        ..clear()
        ..addAll(keep);
    }
    _purgeBlobPointers(id);
  }

  void Function(Set<String> storageKeys)? onBlobPointersPurged;

  void _purgeBlobPointers(String id) {
    final hits = <Message>[];
    final keys = <String>{};
    state.messages.forEach((key, list) {
      if (!key.startsWith('#')) return;
      for (final m in list) {
        if (m.id.isNotEmpty && m.threadRoot == id) {
          hits.add(m);
          keys.add(key);
        }
      }
    });
    for (final m in hits) {
      _applyVerifiedDeletion(m.id, author: m.pubkey);
    }
    if (hits.isNotEmpty) onDeletedIdsChanged?.call();
    var changed = hits.isNotEmpty;
    final hadBitchat = _bitchatRx.remove(id) != null;
    if (_reactors.remove(id) != null || hadBitchat) {
      _markReactionDirty(id);
      changed = true;
    }
    if (state.reactions.remove(id) != null) changed = true;
    if (state.zaps.remove(id) != null) changed = true;
    if (keys.isNotEmpty) onBlobPointersPurged?.call(keys);
    if (changed) _scheduleEmit();
  }

  bool dropsEncryptedBlob(NostrEvent e) {
    if (isEncryptedBlobChannelEvent(e)) {
      noteDroppedBlobId(e.id);
      return true;
    }
    return pointsAtDroppedBlob(e, _blobDroppedIds);
  }

  /// Routes a verified inbound event into the store; [historical] marks a replayed backlog restore by provenance.
  void ingestEvent(NostrEvent e, {bool historical = false}) {
    if (isBridgeBlockedEvent(e)) return;
    if (dropsEncryptedBlob(e)) return;
    switch (e.kind) {
      case EventKind.geoChannel:
      case EventKind.namedChannel:
        _ingestChannelMessage(e, historical: historical);
      case EventKind.profile:
        _ingestProfile(e);
      case EventKind.reaction:
        _ingestReaction(e);
      case EventKind.zapReceipt:
        ingestZapReceipt(e);
      case EventKind.deletion:
        ingestDeletionEvent(e);
      case EventKind.appData:
        if (!acceptsNymOnlyEvent(e,
            selfPubkey: state.selfPubkey, friends: state.friends)) {
          return;
        }
        if (PollLogic.isPollEvent(e)) {
          ingestPoll(e);
        } else if (PollLogic.isPollVoteEvent(e)) {
          ingestPollVote(e);
        }
    }
  }

  void restoreChannelEvent(NostrEvent e) {
    if (e.kind != EventKind.geoChannel && e.kind != EventKind.namedChannel) {
      return;
    }
    for (final list in state.messages.values) {
      if (list.any((m) => m.id == e.id || m.nymMessageId == e.id)) return;
    }
    _seenIds.remove(e.id);
    ingestEvent(e, historical: true);
  }

  void _ingestChannelMessage(NostrEvent e, {bool historical = false}) {
    if (e.id.isNotEmpty && !_seenIds.add(e.id)) return;
    final sendAsPlaceholder = _sendAsEchoes.remove(e.id);
    if (sendAsPlaceholder != null) _dropPlaceholder(sendAsPlaceholder);
    appAttestRegistry.ingest(e, appAttestAuthority);
    if (!passesVerifiedFilter(e.pubkey,
        selfPubkey: state.selfPubkey, friends: state.friends)) {
      return;
    }
    // NIP-13 inbound exclusion for public channel messages; Nymbot is exempt because it doesn't mine.
    if (appPowFilterBits > 0 &&
        !kVerifiedBotPubkeys.contains(e.pubkey) &&
        validatedPowBits(e.tags, e.id) < appPowFilterBits) {
      return;
    }
    if (isNymbotImpostor(e.tagValue('n'), e.pubkey)) return;
    final senderBlocked = e.pubkey != state.selfPubkey &&
        state.blockedUsers.contains(e.pubkey);
    final clientGates = state.clientGatesActive;
    if (clientGates &&
        e.pubkey != state.selfPubkey &&
        state.isAutoMuted(e.pubkey)) {
      return;
    }
    if (isBitchatChannelControl(e)) {
      _ingestBitchatChannelReaction(e);
      return;
    }
    if (clientGates &&
        e.pubkey != state.selfPubkey &&
        !state.friends.contains(e.pubkey) &&
        !kVerifiedBotPubkeys.contains(e.pubkey)) {
      final verdict = crossContentFlood.check(e.content, e.pubkey,
          createdAtMs: e.createdAt * 1000);
      if (verdict.flood) return;
    }
    // Incoming edits rewrite the original in place; out-of-order edits are buffered.
    final editId = e.tagValue('edit');
    if (editId != null && editId.isNotEmpty) {
      applyEditOrDefer(editId, e.content,
          editorPubkey: e.pubkey, editAt: e.createdAt, editId: e.id);
      return;
    }
    // `nymmesh` tag marks a relay replay of a mesh message; registering its id drops whichever copy arrives second.
    final meshReplayId = e.tagValue('nymmesh');
    if (meshReplayId != null &&
        meshReplayId.isNotEmpty &&
        !_seenIds.add(meshReplayId)) {
      return;
    }
    if (!_claimCopy(
        e.pubkey, int.tryParse(e.tagValue('ms') ?? '') ?? 0, e.content)) {
      return;
    }
    final m = EventMapper.channelMessage(e, selfPubkey: state.selfPubkey);
    if (m != null) {
      if (meshReplayId != null && meshReplayId.isNotEmpty) {
        m.meshAlias = meshReplayId;
      }
      _iosBotReply(m);
      final asker = botAskerOf(e);
      if (asker.isNotEmpty) m.people = asker;
    }
    if (m == null) return;
    // Stripped on the render model only; the signed event keeps what was published.
    m.content = SpamFilter.stripMaliciousDomains(m.content);
    // Already outside the 24-hour window, so request the sweep now.
    if (m.createdAt < channelWindowFloorSec()) onAgedChannelMessage?.call();
    // A backlog restore is historical by provenance, even if its timestamp reads as now.
    if (historical) m.isHistorical = true;
    // NIP-09: drop messages already deleted or matched by a parked deletion.
    if (suppressDeletedMessage(m)) return;
    final key = EventMapper.channelKeyOf(e);
    if (key == null) return;
    if (senderBlocked &&
        key != state.view.storageKey &&
        !(key.startsWith('#') && _hasChannel(key.substring(1))) &&
        !_hasChannel(key)) {
      return;
    }
    final nymClient = e.pubkey != state.selfPubkey &&
        FirstMsgGate.nymchatSender(e.tags,
            verified: appAttestRegistry.tierOf(e.pubkey) != null,
            powBits: validatedPowBits(e.tags, e.id));
    m.nymClient = nymClient;
    if (e.pubkey != state.selfPubkey && !senderBlocked) {
      _noteFirstMsg(e.pubkey, e.id, e.createdAt, key, nymchat: nymClient);
    }
    m.seq = _ingestSeq++;

    final list = state.messages.putIfAbsent(key, () => <Message>[]);

    // Reconcile our own optimistic placeholder with its relay echo in place, preferring a live row over a failed one.
    var matchIdx = -1;
    for (var i = 0; i < list.length; i++) {
      final ex = list[i];
      if ((ex.optimistic || ex.id.startsWith('_optim_')) &&
          ex.isOwn &&
          ex.pubkey == m.pubkey &&
          ex.content == m.content &&
          (ex.createdAt - m.createdAt).abs() < 60) {
        if (ex.deliveryStatus != DeliveryStatus.failed) {
          matchIdx = i;
          break;
        }
        if (matchIdx < 0) {
          matchIdx = i;
        }
      }
    }
    if (matchIdx >= 0) {
      final ex = list[matchIdx];
      _unindexMessage(ex);
      final placeholderId = ex.id;
      ex.id = m.id;
      chatNavNoteEdit(list);
      ex.optimistic = false;
      ex.deliveryStatus = DeliveryStatus.sent;
      final shifted = ex.createdAt != m.createdAt;
      if (m.createdAt > 0) {
        ex.createdAt = m.createdAt;
        ex.timestamp = m.timestamp;
      }
      if (m.ms > 0) ex.ms = m.ms;
      _indexMessage(key, ex);
      // Carry over reactions filed under the placeholder id.
      _migrateReactionKey(placeholderId, ex.id);
      // Replay read receipts that arrived while the row still had its placeholder id.
      final reconciledReaders = _channelMessageReaders[ex.id];
      if (reconciledReaders != null) {
        _remirrorForReaders(reconciledReaders.keys.toList());
      }
      // A copy landed as sent, so collapse stale failed placeholders of the same content.
      _dropFailedOptimisticTwins(list, ex.content, ex);
      // PoW can shift created_at; re-sort, deferring to the batch sort mid-backfill.
      if (shifted) {
        if (_batchDepth > 0) {
          _dirtySortKeys.add(key);
        } else {
          _sortNoted(list);
        }
      }
      // The early return below skips the normal activity bookkeeping; own messages never count toward unread.
      if (m.timestamp > (state.channelLastActivity[key] ?? 0)) {
        state.channelLastActivity[key] = m.timestamp;
      }
      _scheduleEmitFor(key);
      return;
    }

    _insertMessageSorted(key, list, m);
    _channelNameMiss.remove(e.pubkey);
    if (_bitchatRxOrphans.isNotEmpty) _bitchatRxRetry(key, m);
    var trimmed = 0;
    // Mid-batch the list isn't sorted yet, so defer the trim to [_flushDirtySorts].
    if (_batchDepth > 0) {
      _channelCapPending.add(key);
    } else {
      trimmed = _capChannelHistory(list, key: key);
    }
    if (senderBlocked) _capBlockedSender(key, list, e.pubkey);

    final authorBefore = state.users[e.pubkey]?.nym;
    final u = _userFor(
      e.pubkey,
      () => User(pubkey: e.pubkey, nym: m.author),
    );
    final placeholder = isPlaceholderNym(m.author);
    if (!_blankNym(e.tagValue('n')) &&
        _messageCarriesName(m) &&
        _nameWins(e.pubkey, e.createdAt, placeholder: placeholder)) {
      final shown = u.nym;
      _noteNym(e.pubkey, shown, m.author, skip: m);
      u.nym = m.author;
      _noteNameTime(e.pubkey, e.createdAt, placeholder: placeholder);
      if (shown != m.author) _syncPmConversationNym(e.pubkey);
    }
    if (placeholder) _seedAuthorFromStore(m);
    final held = state.firstMsgHeld(m);
    if (!held) {
      u.lastSeen = mergeLastSeen(
          u.lastSeen, m.timestamp, DateTime.now().millisecondsSinceEpoch);
    }
    // Membership uses the bare lowercase key: geohash when present, else the channel name.
    final memberKey =
        ((m.geohash?.isNotEmpty ?? false) ? m.geohash! : m.channel)
            ?.toLowerCase();
    if (!held && memberKey != null && memberKey.isNotEmpty) {
      u.channels.add(memberKey);
      u.postedIn.add(memberKey);
      _notePerson(memberKey, e.pubkey);
    }

    // Only ever raise last activity, so backfilled history can't sink busy channels.
    final hidden = state.isMessageFiltered(m);
    if (!hidden && m.timestamp > (state.channelLastActivity[key] ?? 0)) {
      state.channelLastActivity[key] = m.timestamp;
    }

    // Surface any channel we receive a message for, unless blocked or hidden.
    final isGeo = (m.geohash ?? '').isNotEmpty;
    final regKey = (isGeo ? m.geohash! : (m.channel ?? '')).toLowerCase();
    if (!hidden &&
        regKey.isNotEmpty &&
        !state.blockedChannels.contains(regKey) &&
        !state.hiddenChannels.contains(regKey) &&
        !_hasChannel(regKey)) {
      _addChannelEntry(ChannelEntry(
        channel: m.channel ?? (isGeo ? m.geohash! : regKey),
        geohash: isGeo ? m.geohash! : '',
      ));
    }

    // Bump unread only for unseen messages that count and are newer than the read watermark.
    final seen = _isConversationSeen(key);
    if (!seen && key.startsWith('#')) {
      _countChannelArrival(key, m, trimmed);
    } else if (!seen &&
        state.countsTowardUnread(m) &&
        _isUnreadByWatermark(key, m)) {
      state.unreadCounts[key] = (state.unreadCounts[key] ?? 0) + 1;
    } else if (seen &&
        columnsReadGate != null &&
        !hidden &&
        !_hiddenThreadReply(key, m)) {
      // A seen column stays clear, except for replies collapsed inside a thread.
      state.unreadCounts.remove(key);
      markChannelRead(key, m.createdAt);
    }

    // Replay channel read receipts that raced ahead of this message.
    final landedReaders = m.isOwn ? _channelMessageReaders[m.id] : null;
    if (landedReaders != null) {
      // Move readers' avatars onto this newer own message.
      _remirrorForReaders(landedReaders.keys.toList());
    }

    _consumePendingEdit(id: m.id);

    if (authorBefore != null && authorBefore == u.nym) {
      _scheduleEmitFor(key);
    } else if (authorBefore == null &&
        key != state.view.storageKey &&
        !state.isPersonHidden(e.pubkey, u.nym)) {
      _scheduleEmitFor(key);
    } else {
      _scheduleEmit();
    }
  }

  static String? _kind0DisplayName(UserProfile p) {
    for (final v in [p.name, p.username, p.displayName]) {
      if (v != null && normalizeNym(v).isNotEmpty) {
        return capNym(v);
      }
    }
    return null;
  }

  String? _kind0NameFor(UserProfile p, String pubkey) {
    final n = _kind0DisplayName(p);
    return n != null && pubkey == state.selfPubkey
        ? withOwnNymSuffix(n, pubkey)
        : n;
  }

  final Set<String> _placeholderAuthors = <String>{};

  void _seedAuthorFromStore(Message m) {
    if (!isPlaceholderNym(m.author)) return;
    final known = state.users[m.pubkey]?.nym;
    if (!isPlaceholderNym(known)) {
      m.author = getNymFromPubkey(stripPubkeySuffix(known!), m.pubkey);
      return;
    }
    if (m.pubkey.isEmpty) return;
    _placeholderAuthors.add(m.pubkey);
    if (_placeholderAuthors.length > 5000) {
      _placeholderAuthors.remove(_placeholderAuthors.first);
    }
  }

  bool _rewriteStoredAuthors(String pubkey) {
    if (!_placeholderAuthors.contains(pubkey)) return false;
    final known = state.users[pubkey]?.nym;
    if (isPlaceholderNym(known)) return false;
    final display = getNymFromPubkey(stripPubkeySuffix(known!), pubkey);
    var changed = false;
    for (final list in state.messages.values) {
      for (final m in list) {
        if (m.pubkey != pubkey || !isPlaceholderNym(m.author)) continue;
        m.author = display;
        changed = true;
      }
    }
    _placeholderAuthors.remove(pubkey);
    if (changed) _visibilityChanged();
    return changed;
  }

  final Map<String, int> _nameTimes = {};
  final Set<String> _placeholderNameTimes = {};

  bool _nameInFuture(int ts) =>
      ts > DateTime.now().millisecondsSinceEpoch ~/ 1000 + 600;

  static bool _blankNym(String? nym) =>
      nym == null || stripPubkeySuffix(nym).trim().isEmpty;

  bool _nameWins(String pubkey, int ts,
      {bool kind0 = false, bool placeholder = false}) {
    if (_nameInFuture(ts)) return false;
    if (placeholder && !kind0 && !isPlaceholderNym(state.kind0Name(pubkey))) {
      if (ts > (state.users[pubkey]?.profile?.kind0Ts ?? 0)) {
        onKind0Stale?.call(pubkey);
      }
      return false;
    }
    final rec = _nameTimes[pubkey];
    if (rec == null) return true;
    if (kind0 && !placeholder && _placeholderNameTimes.contains(pubkey)) {
      return true;
    }
    return ts > rec;
  }

  void _noteNameTime(String pubkey, int ts, {bool placeholder = false}) {
    if (_nameInFuture(ts)) return;
    _nameTimes[pubkey] = ts;
    if (placeholder) {
      _placeholderNameTimes.add(pubkey);
    } else {
      _placeholderNameTimes.remove(pubkey);
    }
  }

  bool _nymChosen(String pubkey) =>
      isPlaceholderNym(state.users[pubkey]?.nym) &&
      _nameTimes.containsKey(pubkey);

  void notePresenceName(String pubkey, String? nym, int ts) {
    final u = state.users[pubkey];
    if (u == null || _blankNym(nym)) return;
    final placeholder = isPlaceholderNym(nym);
    if (!_nameWins(pubkey, ts, placeholder: placeholder)) return;
    final next = getNymFromPubkey(nym!, pubkey);
    _noteNameTime(pubkey, ts, placeholder: placeholder);
    if (u.nym == next) return;
    _noteNym(pubkey, u.nym, next);
    u.nym = next;
    _rewriteStoredAuthors(pubkey);
    _syncPmConversationNym(pubkey);
    _scheduleEmit();
  }

  void noteTaggedName(String pubkey, String? nym, int ts) {
    if (pubkey.isEmpty || _blankNym(nym)) return;
    if (normalizeNym(nym!, pubkey: pubkey).isEmpty) return;
    final clean = receivedNymBase(nym, pubkey);
    final placeholder = isPlaceholderNym(clean);
    if (placeholder && !isPlaceholderNym(state.kind0Name(pubkey))) return;
    if (!_nameWins(pubkey, ts, placeholder: placeholder)) return;
    final next = getNymFromPubkey(clean, pubkey);
    _noteNameTime(pubkey, ts, placeholder: placeholder);
    final u = _userFor(
        pubkey, () => User(pubkey: pubkey, nym: next));
    if (u.nym != next) {
      _noteNym(pubkey, u.nym, next);
      u.nym = next;
    }
    _rewriteStoredAuthors(pubkey);
    _syncPmConversationNym(pubkey);
    _scheduleEmit();
  }

  bool _messageCarriesName(Message m) =>
      !ContentFilter.hidden(state._cf, AppState.cfItem(m), m);

  final Set<String> _channelNameMiss = <String>{};

  bool _unnamed(String pubkey) =>
      isPlaceholderNym(state.users[pubkey]?.nym) && !_nymChosen(pubkey);

  bool noteStoredChannelName(String pubkey) {
    if (pubkey.isEmpty || pubkey == state.selfPubkey) return false;
    if (!_unnamed(pubkey)) return false;
    if (_channelNameMiss.contains(pubkey)) return false;
    Message? best;
    for (final e in state.messages.entries) {
      if (e.key.startsWith('pm-') || e.key.startsWith('group-')) continue;
      for (final m in e.value) {
        if (m.pubkey != pubkey || m.isOwn || m.viaMesh || m.isSystemRow) {
          continue;
        }
        if (best != null && m.createdAt <= best.createdAt) continue;
        if (isPlaceholderNym(m.author)) continue;
        if (ContentFilter.hidden(state._cfNamed, AppState.cfItem(m), m)) {
          continue;
        }
        best = m;
      }
    }
    if (best == null) {
      _channelNameMiss.add(pubkey);
      if (_channelNameMiss.length > 2000) {
        _channelNameMiss.remove(_channelNameMiss.first);
      }
      return false;
    }
    noteTaggedName(pubkey, stripPubkeySuffix(best.author), best.createdAt);
    return !isPlaceholderNym(state.users[pubkey]?.nym);
  }

  void _ingestProfile(NostrEvent e) {
    final mapped = EventMapper.profile(e);
    if (mapped == null) return;
    final p = pinVerifiedBotMedia(e.pubkey, mapped);
    final resolvedName = _kind0NameFor(p, e.pubkey);
    final existing = state.users[e.pubkey];
    var changed = false;
    if (existing != null) {
      final prev = existing.profile;
      if (prev == null ||
          p.kind0Ts >= prev.kind0Ts ||
          _nameInFuture(prev.kind0Ts)) {
        // Skip no-op refreshes so periodic re-fetches don't rebuild every user-watching widget.
        if (prev == null ||
            prev.kind0Ts != p.kind0Ts ||
            prev.picture != p.picture ||
            prev.name != p.name ||
            prev.username != p.username ||
            prev.displayName != p.displayName ||
            prev.about != p.about ||
            prev.banner != p.banner ||
            prev.nip05 != p.nip05 ||
            prev.lud16 != p.lud16 ||
            prev.lud06 != p.lud06) {
          existing.profile = p;
          changed = true;
        }
        if (resolvedName != null &&
            _nameWins(e.pubkey, p.kind0Ts,
                kind0: true, placeholder: isPlaceholderNym(resolvedName))) {
          final next = getNymFromPubkey(resolvedName, e.pubkey);
          _noteNameTime(e.pubkey, p.kind0Ts);
          if (existing.nym != next) {
            _noteNym(e.pubkey, existing.nym, next);
            existing.nym = next;
            changed = true;
          }
        }
      }
    } else {
      // The PWA never renders 'anon'.
      state.users[e.pubkey] = User(
        pubkey: e.pubkey,
        nym: getNymFromPubkey(resolvedName ?? 'nym', e.pubkey),
        profile: p,
      );
      nymIndex.put(state.users, e.pubkey);
      if (resolvedName != null) _noteNameTime(e.pubkey, p.kind0Ts);
      changed = true;
    }
    // Keep the PM row's nym in sync with the kind-0 name.
    if (e.pubkey != state.selfPubkey && resolvedName != null) {
      if (_syncPmConversationNym(e.pubkey)) changed = true;
    }
    if (resolvedName != null && _rewriteStoredAuthors(e.pubkey)) changed = true;
    // Outside the no-op guard: boot hydration may pre-seed the profile while the header still shows the ephemeral nym.
    String? selfNym;
    if (e.pubkey == state.selfPubkey) {
      final stored = state.users[e.pubkey]?.profile;
      final name = stored == null ? null : _kind0NameFor(stored, e.pubkey);
      if (name != null) {
        final resolved = getNymFromPubkey(name, e.pubkey);
        if (resolved != state.selfNym) selfNym = resolved;
      }
    }
    if (selfNym != null) {
      state = state.copyWith(selfNym: selfNym);
    }
    // Row-visible avatar/nym changes must bump `displayRev` so already-painted rows repaint.
    if (changed || selfNym != null) {
      _scheduleEmit();
    }
  }

  void _ingestReaction(NostrEvent e) {
    if (state.blockedUsers.contains(e.pubkey)) return;
    if (eventExpired(e)) return;

    // A present `k` tag must name a supported kind, or the reaction belongs to another app.
    final kTag = e.tagValue('k');
    if (kTag != null &&
        kTag != '20000' &&
        kTag != '23333' &&
        kTag != '1059' &&
        kTag != '14') {
      return;
    }

    final r = EventMapper.reaction(e);
    if (r == null || r.emoji.isEmpty) return;

    // Without a `k` tag, accept only reactions to known messages.
    if (kTag == null && !isKnownMessageId(r.messageId)) return;

    // PM/group reactions reference the shared id; store the tally under the rendered `Message.id`.
    final gid = kTag == '14' ? e.tagValue('g') : null;
    final p = e.tagValue('p');
    Message? target;
    var holdKey = r.messageId;
    if (gid != null && gid.isNotEmpty) {
      target = _groupReactionTarget(r.messageId, gid);
      holdKey = '${r.messageId}|g|$gid';
    } else if (kTag == '1059' || kTag == '14') {
      target = _privateReactionTarget(r.messageId, p, r.reactor);
      if (p != null &&
          p.isNotEmpty &&
          p != r.reactor &&
          p != state.selfPubkey) {
        holdKey = '${r.messageId}|p|$p';
      }
    } else {
      target = _rowFor(r.messageId);
    }
    final canonicalId = target?.id ?? holdKey;
    if (target == null) _holdReaction(r.messageId, holdKey);

    // Latest-by-timestamp wins on out-of-order delivery.
    final actionKey = '$canonicalId:${r.emoji}:${r.reactor}';
    final last = _reactionLastAction[actionKey];
    if (last != null && last > r.ts) return;
    _reactionLastAction[actionKey] = r.ts;
    _bitchatRxYield(canonicalId, r.emoji, r.reactor, r.ts);
    if (_reactionLastAction.length > 5000) {
      final entries = _reactionLastAction.entries.toList();
      _reactionLastAction
        ..clear()
        ..addEntries(entries.sublist(entries.length - 4000));
    }

    applyReaction(
      messageId: canonicalId,
      emoji: r.emoji,
      reactor: r.reactor,
      removed: r.removed,
      reactorNym: _nymForPubkey(r.reactor),
    );
  }

  void _holdReaction(String nid, String key) {
    _heldReactionIds.add(key);
    if (key != nid) (_heldScopedReactions[nid] ??= <String>{}).add(key);
    if (_heldReactionIds.length > 4000) {
      final drop = _heldReactionIds.first;
      _heldReactionIds.remove(drop);
      final cut = drop.indexOf('|');
      if (cut > 0) {
        final base = drop.substring(0, cut);
        final keys = _heldScopedReactions[base];
        keys?.remove(drop);
        if (keys != null && keys.isEmpty) _heldScopedReactions.remove(base);
      }
      _dropUnloadedReactions(drop);
    }
  }

  void _dropUnloadedReactions(String id) {
    if (_rowFor(id) != null) return;
    if (_reactors.remove(id) == null) return;
    state.reactions.remove(id);
    _dirtyReactionIds.remove(id);
    if (_reactionDeltaOn) _droppedReactionIds.add(id);
  }

  final Set<String> _dirtyReactionIds = <String>{};
  final Set<String> _droppedReactionIds = <String>{};
  bool _reactionDeltaOn = true;

  void _markReactionDirty(String id) {
    if (_reactionDeltaOn) _dirtyReactionIds.add(id);
  }

  void setReactionDeltaTracking(bool on) {
    if (_reactionDeltaOn == on) return;
    _reactionDeltaOn = on;
    if (on) {
      _dirtyReactionIds.addAll(_reactors.keys);
      _dirtyReactionIds.addAll(_bitchatRx.keys);
    } else {
      _dirtyReactionIds.clear();
      _droppedReactionIds.clear();
    }
  }

  ReactionDelta takeReactionDelta() {
    final entries = <String, List<dynamic>>{};
    for (final id in _dirtyReactionIds) {
      if (id.startsWith('_optim_')) continue;
      final e = _reactionEntriesOf(id);
      if (e != null) {
        entries[id] = e;
      } else {
        _droppedReactionIds.add(id);
      }
    }
    _dirtyReactionIds.clear();
    final dropped = {
      for (final id in _droppedReactionIds)
        if (!entries.containsKey(id)) id,
    };
    _droppedReactionIds.clear();
    return ReactionDelta(entries, dropped);
  }

  void restoreReactionDelta(ReactionDelta delta) {
    if (!_reactionDeltaOn) return;
    _dirtyReactionIds.addAll(delta.entries.keys);
    for (final id in delta.dropped) {
      if (_reactionEntriesOf(id) == null) _droppedReactionIds.add(id);
    }
  }

  List<dynamic>? _reactionEntriesOf(String messageId) {
    final byEmoji = _reactors[messageId];
    final entries = <dynamic>[];
    byEmoji?.forEach((emoji, reactors) {
      entries.add([
        emoji,
        reactors.entries.map((e) => [e.key, e.value]).toList(),
      ]);
    });
    entries.addAll(_bitchatRxEntriesOf(messageId));
    return entries.isEmpty ? null : entries;
  }

  void _releaseScopedReactions(String nid, Message m) {
    final keys = _heldScopedReactions[nid];
    if (keys == null || m.id.isEmpty) return;
    final groupKey = '$nid|g|';
    final authorKey = '$nid|p|';
    for (final k in keys.toList()) {
      final fits = k.startsWith(groupKey)
          ? m.isGroup && m.groupId == k.substring(groupKey.length)
          : k.startsWith(authorKey) &&
              (m.isOwn || m.pubkey == k.substring(authorKey.length));
      if (!fits) continue;
      keys.remove(k);
      _heldReactionIds.remove(k);
      _migrateReactionKey(k, m.id);
    }
    if (keys.isEmpty) _heldScopedReactions.remove(nid);
  }

  Message? _groupReactionTarget(String id, String gid) {
    final indexed = _msgByAnyId[id];
    if (indexed != null && indexed.isGroup && indexed.groupId == gid) {
      return indexed;
    }
    for (final m in state.messages[GroupLogic.groupStorageKey(gid)] ??
        const <Message>[]) {
      if (m.id == id || m.nymMessageId == id) return m;
    }
    return null;
  }

  Message? _privateReactionTarget(String id, String? author, String reactor) {
    final indexed = _msgByAnyId[id];
    if (indexed == null ||
        author == null ||
        author.isEmpty ||
        indexed.pubkey == author) {
      return indexed;
    }
    Message? own;
    for (final list in state.messages.values) {
      for (final m in list) {
        if (m.id != id && m.nymMessageId != id) continue;
        if (m.pubkey == author) return m;
        if (m.isOwn) own ??= m;
      }
    }
    if (own != null) return own;
    return indexed.isOwn || author == reactor || author == state.selfPubkey
        ? indexed
        : null;
  }

  bool isChannelReactionKey(String id) {
    final m = _rowFor(id);
    return m != null && !m.isPM && !m.isGroup;
  }

  List<String> reactionKeysOutsideChannels() => [
        for (final id in _reactors.keys)
          if (!isChannelReactionKey(id)) id,
      ];

  /// True when [messageId] matches any stored message by event id or nymMessageId.
  bool isKnownMessageId(String messageId) {
    if (messageId.isEmpty) return false;
    return _rowFor(messageId) != null;
  }

  /// Applies one reaction add/remove and recomputes the tally; idempotent per (messageId, emoji, reactor).
  void applyReaction({
    required String messageId,
    required String emoji,
    required String reactor,
    required bool removed,
    String? reactorNym,
  }) {
    final byEmoji = _reactors.putIfAbsent(messageId, () => {});
    _droppedReactionIds.remove(messageId);
    _noteLiveReaction(messageId, emoji, reactor);
    if (removed) {
      final reactors = byEmoji[emoji];
      if (reactors != null) {
        reactors.remove(reactor);
        if (reactors.isEmpty) byEmoji.remove(emoji);
        if (byEmoji.isEmpty) _reactors.remove(messageId);
      }
    } else {
      byEmoji.putIfAbsent(emoji, () => {})[reactor] =
          reactorNym ?? _nymForPubkey(reactor);
    }
    _recomputeReactionTally(messageId);
    _markReactionDirty(messageId);
    final key = _convKeyFor(messageId);
    if (key == null && !_msgByAnyId.containsKey(messageId)) return;
    _usersKept(() => key == null ? _scheduleEmit() : _scheduleEmitFor(key));
  }

  /// Moves reaction state from [oldId] to [newId] when an optimistic row adopts its real id.
  void _migrateReactionKey(String oldId, String newId) {
    if (oldId.isEmpty || newId.isEmpty || oldId == newId) return;
    // Dedup keys embed the message id, so re-file them too.
    final stale =
        _reactionLastAction.keys.where((k) => k.startsWith('$oldId:')).toList();
    for (final k in stale) {
      final ts = _reactionLastAction.remove(k);
      if (ts != null) {
        _reactionLastAction['$newId:${k.substring(oldId.length + 1)}'] = ts;
      }
    }
    final from = _reactors.remove(oldId);
    if (from == null || from.isEmpty) return;
    _markReactionDirty(oldId);
    _markReactionDirty(newId);
    _droppedReactionIds.remove(newId);
    final into = _reactors.putIfAbsent(newId, () => {});
    from.forEach((emoji, reactors) {
      into.putIfAbsent(emoji, () => {}).addAll(reactors);
    });
    _recomputeReactionTally(oldId);
    _recomputeReactionTally(newId);
  }

  bool isBitchatChannelControl(NostrEvent e) {
    if (e.kind != EventKind.geoChannel) return false;
    final key = EventMapper.channelKeyOf(e);
    return key != null &&
        !isBluetoothMeshChannel(key) &&
        BitchatReact.parse(e.content) != null;
  }

  bool _bitchatRxBlocked(String pubkey) =>
      (pubkey != state.selfPubkey && state.blockedUsers.contains(pubkey)) ||
      state.isAutoMuted(pubkey) ||
      !passesVerifiedFilter(pubkey,
          selfPubkey: state.selfPubkey, friends: state.friends);

  void _ingestBitchatChannelReaction(NostrEvent e) {
    final rx = BitchatReact.parse(e.content);
    final key = EventMapper.channelKeyOf(e);
    if (rx == null || key == null) return;
    if (e.tags.any((t) => t.isNotEmpty && t[0] == 'ms')) return;
    if (_bitchatRxBlocked(e.pubkey)) return;
    if (!BitchatReact.isStrictReactionEmoji(rx.emoji)) return;
    _bitchatRxTake(_BitchatRxPending(
      id: e.id,
      pubkey: e.pubkey,
      createdAt: e.createdAt,
      shortId: rx.shortId,
      emoji: rx.emoji,
      key: key,
      nym: getNymFromPubkey(e.tagValue('n') ?? 'nym', e.pubkey),
    ));
  }

  void _bitchatRxFromRow(String key, Message m) {
    final rx = BitchatReact.parse(m.content);
    if (rx == null || m.id.isEmpty || _bitchatRxBlocked(m.pubkey)) return;
    if (!BitchatReact.isStrictReactionEmoji(rx.emoji)) return;
    _bitchatRxTake(_BitchatRxPending(
      id: m.id,
      pubkey: m.pubkey,
      createdAt: m.createdAt,
      shortId: rx.shortId,
      emoji: rx.emoji,
      key: key,
      nym: m.author,
      quiet: true,
    ));
  }

  bool _bitchatRxRowKey(String key) =>
      key.length > 1 &&
      key.startsWith('#') &&
      !isBluetoothMeshChannel(key) &&
      isValidGeohash(key.substring(1));

  void _bitchatRxTake(_BitchatRxPending rx) {
    if (_bitchatRxIds.contains(rx.id)) return;
    final capKey = '${rx.pubkey}|${rx.key}|${rx.createdAt ~/ 60}';
    final used = _bitchatRxCap[capKey] ?? 0;
    if (used >= 30) return;
    _bitchatRxCap[capKey] = used + 1;
    if (_bitchatRxCap.length > 5000) {
      final keep = _bitchatRxCap.entries.toList().sublist(_bitchatRxCap.length - 4000);
      _bitchatRxCap
        ..clear()
        ..addEntries(keep);
    }
    _bitchatRxIds.add(rx.id);
    if (_bitchatRxIds.length > 20000) {
      final keep = _bitchatRxIds.toList().sublist(_bitchatRxIds.length - 15000);
      _bitchatRxIds
        ..clear()
        ..addAll(keep);
    }
    if (_bitchatRxApply(rx)) return;
    final list = _bitchatRxOrphans.putIfAbsent(rx.key, () => <_BitchatRxPending>[]);
    rx.at = DateTime.now().millisecondsSinceEpoch;
    list.add(rx);
    if (list.length > 200) list.removeRange(0, list.length - 200);
  }

  Message? _bitchatRxTarget(String key, String shortId) {
    Message? best;
    for (final m in state.messages[key] ?? const <Message>[]) {
      if (m.id.isEmpty || !_bitchatRxHit(m, key, shortId)) continue;
      if (best == null ||
          m.createdAt > best.createdAt ||
          (m.createdAt == best.createdAt && m.seq > best.seq)) {
        best = m;
      }
    }
    return best;
  }

  bool _bitchatRxApply(_BitchatRxPending rx) {
    final target = _bitchatRxTarget(rx.key, rx.shortId);
    if (target == null) return false;
    final entry = _bitchatRx
        .putIfAbsent(target.id, () => {})
        .putIfAbsent(rx.emoji, () => {})
        .putIfAbsent(rx.pubkey, () => _BitchatRxEntry(rx.nym));
    if (rx.nym.isNotEmpty) entry.nym = rx.nym;
    if (!entry.ids.add(rx.id)) return true;
    _droppedReactionIds.remove(target.id);
    _recomputeReactionTally(target.id);
    _markReactionDirty(target.id);
    _usersKept(() => _scheduleEmitFor(rx.key));
    if (!rx.quiet &&
        entry.ids.length.isOdd &&
        !state.isPersonHidden(rx.pubkey, rx.nym)) {
      onBitchatReactionOn?.call(rx.id, rx.pubkey, target, rx.emoji, rx.createdAt, rx.key);
    }
    return true;
  }

  void Function(String eventId, String reactorPubkey, Message target,
      String emoji, int createdAt, String key)? onBitchatReactionOn;

  String? bitchatMirrorChannel(String messageId) {
    if (!RegExp(r'^[0-9a-fA-F]{64}$').hasMatch(messageId)) return null;
    for (final entry in state.messages.entries) {
      if (!_bitchatRxRowKey(entry.key)) continue;
      if (entry.value.any((m) => m.id == messageId)) {
        return entry.key.substring(1);
      }
    }
    return null;
  }

  bool _bitchatRxHit(Message m, String key, String shortId) {
    final ids = isBluetoothMeshChannel(key)
        ? <String?>[m.id, m.meshAlias]
        : key.startsWith('pm-')
            ? <String?>[m.bitchatMessageId, m.nymMessageId, m.rumorId, m.bitchatMid, m.id]
            : <String?>[m.id];
    for (final id in ids) {
      if (id != null && id.isNotEmpty && BitchatReact.matches(id, shortId)) {
        return true;
      }
    }
    return false;
  }

  void _bitchatRxYield(String messageId, String emoji, String pubkey, int ts) {
    final entry = _bitchatRx[messageId]?[emoji]?[pubkey];
    if (entry == null || entry.ids.length.isEven) return;
    entry.ids.add('nip25:$ts');
  }

  void takeBitchatReaction({
    required String id,
    required String pubkey,
    required int createdAt,
    required String shortId,
    required String emoji,
    required String key,
    String nym = '',
    bool quiet = false,
  }) {
    if (id.isEmpty || pubkey.isEmpty || key.isEmpty) return;
    if (pubkey != state.selfPubkey && state.blockedUsers.contains(pubkey)) return;
    if (!BitchatReact.isStrictReactionEmoji(emoji)) return;
    _bitchatRxTake(_BitchatRxPending(
      id: id,
      pubkey: pubkey,
      createdAt: createdAt,
      shortId: shortId,
      emoji: emoji,
      key: key,
      nym: nym,
      quiet: quiet,
    ));
  }

  void _bitchatRxRetry(String key, Message m) {
    final list = _bitchatRxOrphans[key];
    if (list == null || m.id.isEmpty) return;
    final now = DateTime.now().millisecondsSinceEpoch;
    list.removeWhere((rx) =>
        now - rx.at > 15 * 60 * 1000 ||
        (_bitchatRxHit(m, key, rx.shortId) && _bitchatRxApply(rx)));
    if (list.isEmpty) _bitchatRxOrphans.remove(key);
  }

  Map<String, Map<String, String>>? _reactionsUnion(String messageId) {
    final a = _reactors[messageId];
    final b = _bitchatRx[messageId];
    if (b == null) return a;
    final out = <String, Map<String, String>>{};
    a?.forEach((emoji, reactors) => out[emoji] = Map.of(reactors));
    b.forEach((emoji, byPk) {
      byPk.forEach((pk, entry) {
        if (entry.ids.length.isEven) return;
        if (pk != state.selfPubkey && state.blockedUsers.contains(pk)) return;
        out.putIfAbsent(emoji, () => {}).putIfAbsent(
            pk, () => entry.nym.isNotEmpty ? entry.nym : _nymForPubkey(pk));
      });
    });
    return out;
  }

  List<dynamic> _bitchatRxEntriesOf(String messageId) {
    final out = <dynamic>[];
    _bitchatRx[messageId]?.forEach((emoji, byPk) {
      final rows = [
        for (final e in byPk.entries)
          if (e.value.ids.isNotEmpty) [e.key, e.value.nym, e.value.ids.toList()],
      ];
      if (rows.isNotEmpty) out.add({'bitchat': emoji, 'r': rows});
    });
    return out;
  }

  void _bitchatRxRestore(String messageId, Map<dynamic, dynamic> saved) {
    final emoji = saved['bitchat'];
    final rows = saved['r'];
    if (emoji is! String || rows is! List || !BitchatReact.isStrictReactionEmoji(emoji)) return;
    for (final row in rows) {
      if (row is! List || row.length < 3 || row[0] is! String || row[2] is! List) continue;
      final entry = _bitchatRx
          .putIfAbsent(messageId, () => {})
          .putIfAbsent(emoji, () => {})
          .putIfAbsent(row[0] as String, () => _BitchatRxEntry(row[1] is String ? row[1] as String : ''));
      for (final id in row[2] as List) {
        if (id is! String) continue;
        entry.ids.add(id);
        _bitchatRxIds.add(id);
      }
    }
  }

  void _recomputeReactionTally(String messageId) {
    final byEmoji = _reactionsUnion(messageId);
    if (byEmoji == null || byEmoji.isEmpty) {
      state.reactions.remove(messageId);
      return;
    }
    final tally = <MessageReaction>[];
    byEmoji.forEach((emoji, reactors) {
      var count = 0;
      reactors.forEach((pk, nym) {
        if (!state.isPersonHidden(pk, nym)) count++;
      });
      if (count == 0) return;
      tally.add(MessageReaction(
        emoji: emoji,
        count: count,
        userReacted: reactors.containsKey(state.selfPubkey),
      ));
    });
    if (tally.isEmpty) {
      state.reactions.remove(messageId);
      return;
    }
    state.reactions[messageId] = tally;
  }

  String _nymForPubkey(String pubkey) {
    final u = state.users[pubkey];
    if (u != null && u.nym.isNotEmpty) return u.nym;
    // The PWA never shows 'anon'.
    return getNymFromPubkey('nym', pubkey);
  }

  int? nameAtFor(String pubkey, String author) {
    final rec = _nameTimes[pubkey];
    if (rec == null) return null;
    final base = stripPubkeySuffix(author).trim();
    if (base.isEmpty) return null;
    if (isPlaceholderNym(base) && !_placeholderNameTimes.contains(pubkey)) {
      return null;
    }
    return rec;
  }

  void _stampPmAuthors(String pubkey, String display) {
    final at = nameAtFor(pubkey, display);
    if (at == null) return;
    final key = 'pm-$pubkey';
    final list = state.messages[key];
    if (list == null) return;
    var renamed = false;
    var stamped = false;
    for (final m in list) {
      if (m.pubkey != pubkey || m.isOwn || m.isGroup) continue;
      if (m.author == display && m.nameAt == at) continue;
      if (m.author != display) renamed = true;
      m.author = display;
      m.nameAt = at;
      stamped = true;
    }
    if (stamped) onPmMessageIngested?.call(key);
    if (renamed) _visibilityChanged();
  }

  /// Refreshes a PM row's nym from the users map; returns true if changed; doesn't emit.
  bool _syncPmConversationNym(String pubkey) {
    final known = state.users[pubkey]?.nym;
    if (known == null || (isPlaceholderNym(known) && !_nymChosen(pubkey))) {
      return false;
    }
    final clean = stripPubkeySuffix(known);
    if (clean.isEmpty) return false;
    _stampPmAuthors(pubkey, getNymFromPubkey(clean, pubkey));
    for (final c in state.pmConversations) {
      if (c.pubkey == pubkey) {
        final next = getNymFromPubkey(clean, pubkey);
        if (c.nym == next) return false;
        c.nym = next;
        return true;
      }
    }
    return false;
  }

  // Polls (kind 30078), channel-only.

  /// Ingests a poll-create event (dedup, expiration, question + at least 2 options) and replays buffered votes.
  void ingestPoll(NostrEvent e) {
    if (!PollLogic.isPollEvent(e)) return;
    if (PollLogic.isExpired(e)) return;
    if (state.polls.containsKey(e.id)) return;
    final poll = PollLogic.parsePoll(e);
    if (poll == null || suppressDeletedMessage(state.pollRow(poll))) return;
    _storePoll(poll);

    final buffered = _pendingPollVotes.remove(e.id);
    if (buffered != null) {
      for (final v in buffered) {
        if (!poll.options.any((o) => o.index == v.optionIndex)) continue;
        poll.votes.putIfAbsent(v.voter, () => v.optionIndex);
      }
    }
    _scheduleEmit();
  }

  /// Ingests a poll vote: deduped, expiring, buffered until the poll is known, first vote per pubkey wins.
  void ingestPollVote(NostrEvent e) {
    if (!PollLogic.isPollVoteEvent(e)) return;
    if (e.id.isNotEmpty && !_processedPollVoteIds.add(e.id)) return;
    if (PollLogic.isExpired(e)) return;
    if (_processedPollVoteIds.length > 3000) {
      final arr = _processedPollVoteIds.toList();
      _processedPollVoteIds
        ..clear()
        ..addAll(arr.sublist(arr.length - 2000));
    }
    final vote = PollLogic.parseVote(e);
    if (vote == null) return;

    final poll = state.polls[vote.pollId];
    if (poll == null) {
      if (!_pendingPollVotes.containsKey(vote.pollId) &&
          _pendingPollVotes.length >= PollLogic.maxPendingPolls) {
        _pendingPollVotes.remove(_pendingPollVotes.keys.first);
      }
      final pending = _pendingPollVotes.putIfAbsent(vote.pollId, () => []);
      if (pending.length < PollLogic.maxPendingVotes) pending.add(vote);
      return;
    }
    if (!poll.options.any((o) => o.index == vote.optionIndex)) return;
    if (poll.votes.containsKey(vote.voter)) return;
    poll.votes[vote.voter] = vote.optionIndex;
    onPollsChanged?.call();
    _scheduleEmit();
  }

  /// Registers a local poll so the UI updates immediately.
  void upsertPoll(Poll poll) {
    _storePoll(poll);
    _scheduleEmit();
  }

  void Function()? onPollsChanged;

  int restorePolls(Object? rows) {
    var added = 0;
    for (final poll in PollCache.read(rows)) {
      final held = state.polls[poll.id];
      if (held == null) {
        if (suppressDeletedMessage(state.pollRow(poll))) continue;
        state.polls[poll.id] = poll;
        _pollThreadMoved(poll);
        added++;
      } else {
        poll.votes.forEach((k, v) => held.votes.putIfAbsent(k, () => v));
      }
      final target = held ?? poll;
      for (final v in _pendingPollVotes.remove(poll.id) ?? const <PollVote>[]) {
        if (!target.options.any((o) => o.index == v.optionIndex)) continue;
        target.votes.putIfAbsent(v.voter, () => v.optionIndex);
      }
    }
    if (added > 0) _scheduleEmit();
    return added;
  }

  void _pollThreadMoved(Poll poll) {
    if (!appThreadsEnabled) return;
    for (final e in state.messages.entries) {
      if (!PollMessage.inChat(poll, e.key)) continue;
      if (!e.value.any((m) => m.threadRoot == poll.id)) continue;
      _visibilityChanged();
      _recountChannelSoon(e.key);
    }
  }

  void _dropPoll(Poll poll) {
    if (state.polls.remove(poll.id) == null) return;
    _closedPolls.remove(poll.id);
    _pollThreadMoved(poll);
    onPollsChanged?.call();
  }

  void _storePoll(Poll poll) {
    state.polls[poll.id] = poll;
    _pollThreadMoved(poll);
    onPollsChanged?.call();
    if (state.polls.length <= PollLogic.maxPolls) return;
    for (final old in state.polls.values.toList()) {
      if (state.polls.length <= PollLogic.maxPolls) return;
      if (old.id == poll.id || old.pubkey == state.selfPubkey) continue;
      state.polls.remove(old.id);
      _closedPolls.remove(old.id);
      _pollThreadMoved(old);
    }
  }

  final Set<String> _closedPolls = <String>{};

  bool isPollClosed(String pollId) => _closedPolls.contains(pollId);

  void markPollClosed(String pollId) {
    if (!state.polls.containsKey(pollId) || !_closedPolls.add(pollId)) return;
    _scheduleEmit();
  }

  /// Applies our own vote optimistically; no-op if the poll is unknown or already voted.
  bool applyLocalVote(String pollId, int optionIndex) {
    final poll = state.polls[pollId];
    if (poll == null) return false;
    if (poll.votes.containsKey(state.selfPubkey)) return false;
    poll.votes[state.selfPubkey] = optionIndex;
    onPollsChanged?.call();
    _scheduleEmit();
    return true;
  }

  // Zaps (kind 9735 receipts).

  /// Ingests a zap receipt for a message (`e` tag), deduped by lowercased bolt11.
  void ingestZapReceipt(NostrEvent e) {
    final info = ZapLogic.parseReceipt(e);
    if (info == null) return;
    recordMessageZap(
      messageId: info.messageId,
      zapperPubkey: info.zapperPubkey,
      amountSats: info.amountSats,
      dedupKey: info.dedupKey,
    );
  }

  /// Records a zap once per [dedupKey]; a later verified receipt clears the unverified mark without double-counting.
  bool recordMessageZap({
    required String messageId,
    required String zapperPubkey,
    required int amountSats,
    required String dedupKey,
    bool verified = true,
  }) {
    if (messageId.isEmpty || amountSats <= 0) return false;
    return _addZap(
      state.zaps.putIfAbsent(messageId, MessageZaps.new),
      zapperPubkey,
      amountSats,
      dedupKey,
      verified,
    );
  }

  bool recordScrupleZap({
    required String messageId,
    required String zapperPubkey,
    required int grains,
    required String dedupKey,
    bool verified = true,
  }) {
    if (messageId.isEmpty || grains <= 0) return false;
    final mz = state.zaps.putIfAbsent(messageId, MessageZaps.new);
    return _addZap(
      mz.scruple ??= MessageZaps(),
      zapperPubkey,
      grains,
      dedupKey,
      verified,
    );
  }

  bool _addZap(
    MessageZaps mz,
    String zapperPubkey,
    int amountSats,
    String dedupKey,
    bool verified,
  ) {
    if (mz.receipts.contains(dedupKey)) {
      // Already counted; a verified receipt only flips the unverified flag.
      if (verified && mz.unverified.remove(dedupKey) != null) {
        _scheduleEmit();
        return true;
      }
      return false;
    }
    mz.receipts.add(dedupKey);
    if (!verified) mz.unverified[dedupKey] = amountSats;
    mz.totalSats += amountSats;
    mz.zappers.add(zapperPubkey);
    mz.byZapper[zapperPubkey] = (mz.byZapper[zapperPubkey] ?? 0) + amountSats;
    _scheduleEmit();
    return true;
  }

  // PM / group / presence ingest, called by the controller after unwrap.

  bool isKnownEventId(String id) => id.isNotEmpty && _seenIds.contains(id);

  bool ingestPMMessage(Message m, {bool countUnread = true}) {
    _iosBotReply(m);
    final rawPeer = m.conversationPubkey;
    if (rawPeer == null) return false;
    // Canonical lowercase hex: the peer id is matched exactly against lowercase constants.
    final peer =
        _hex64AnyCaseRe.hasMatch(rawPeer) ? rawPeer.toLowerCase() : rawPeer;
    final hidden = !m.isOwn && state.isMessageFiltered(m);
    // A closed conversation re-opens only for a message strictly newer than the close time.
    if (_closedPMs.contains(peer)) {
      final closedAt = _closedPMTimes[peer] ?? 0;
      if (m.createdAt <= closedAt) return false;
      if (!hidden) {
        _closedPMs.remove(peer);
        _closedPMTimes.remove(peer);
        _noteReopen(peer, anon: m.anonLane);
        // Persist the re-open so it survives relaunch.
        onClosedPmsChanged?.call();
      }
    }
    if (m.id.isNotEmpty && !_seenIds.add(m.id)) return false;
    // NIP-09: drop deleted PM/group copies.
    if (suppressDeletedMessage(m)) return false;

    final key =
        _canonicalPmStorageKey(m.conversationKey ?? PmLogic.pmStorageKey(peer));
    final list = state.messages.putIfAbsent(key, () => <Message>[]);

    // Dual-wrap merge: match the Bitchat and Nymchat copies by nymMessageId (or content within 5s) and upgrade in place.
    final nymId = m.nymMessageId;
    Message? dup;
    if (nymId != null && nymId.isNotEmpty) {
      for (final e in list) {
        if (e.pubkey == m.pubkey && e.nymMessageId == nymId) {
          dup = e;
          break;
        }
      }
    }
    if (dup == null) {
      final incoming = NotifyPmKey(
        pubkey: m.pubkey,
        content: m.content,
        createdAt: m.createdAt,
        nymId: nymId ?? '',
        replyTo: m.replyTo ?? '',
      );
      for (final e in list) {
        if (NotifyView.samePm(
            incoming,
            NotifyPmKey(
              pubkey: e.pubkey,
              content: e.content,
              createdAt: e.createdAt,
              nymId: e.nymMessageId ?? '',
              replyTo: e.replyTo ?? '',
            ))) {
          dup = e;
          break;
        }
      }
    }
    List<String>? absorbed;
    if (dup == null && !m.isOwn) {
      NotifyPmKey keyOf(Message e) => NotifyPmKey(
            pubkey: e.pubkey,
            content: e.content,
            createdAt: e.createdAt,
            nymId: e.nymMessageId ?? '',
            replyTo: e.replyTo ?? '',
          );
      final incoming = keyOf(m);
      if (nymId == null || nymId.isEmpty) {
        if (list.any((e) =>
            e.senderVerified == true && NotifyView.pmPiece(incoming, keyOf(e)))) {
          return false;
        }
      } else if (m.senderVerified == true) {
        final pieces = [
          for (final e in list)
            if (NotifyView.pmPiece(keyOf(e), incoming)) e,
        ];
        if (pieces.isNotEmpty) {
          final held = pmPieceHeld;
          final host = pieces.firstWhere(
              (e) => held == null || !held(e.id),
              orElse: () => pieces.first);
          absorbed = <String>[];
          for (final p in pieces) {
            if (identical(p, host)) continue;
            list.remove(p);
            chatNavNoteEdit(list);
            _unindexMessage(p);
            absorbed.add(p.id);
            if (_pmUnreadCounted.remove(p.id)) {
              final n = (state.unreadCounts[peer] ?? 0) - 1;
              if (n > 0) {
                state.unreadCounts[peer] = n;
              } else {
                state.unreadCounts.remove(peer);
              }
            }
          }
          dup = host;
        }
      }
    }
    if (dup != null) {
      var changed = false;
      if (absorbed == null &&
          m.isOwn &&
          peer != kNymbotPubkey &&
          !m.anonLane &&
          _reconcileOwnSend(key, dup, m.id)) {
        changed = true;
      }
      final mayRewrite =
          m.senderVerified == true || dup.senderVerified != true;
      if (mayRewrite &&
          (dup.nymMessageId == null || dup.nymMessageId!.isEmpty) &&
          nymId != null &&
          nymId.isNotEmpty) {
        dup.nymMessageId = nymId;
        chatNavNoteEdit(list);
        _noteNymId(m, nymId);
        // Index the adopted nymMessageId so receipts can find it.
        _indexMessage(key, dup);
        if (absorbed == null) onNymIdAdopted?.call(dup.id, nymId);
        changed = true;
      }
      if (mayRewrite && copyRewrites(dup, m.content)) {
        dup.content = m.content;
        _visibilityChanged();
        onPmMessageIngested?.call(key);
        changed = true;
      }
      if (m.senderVerified == true && dup.senderVerified != true) {
        dup.senderVerified = true;
        if (!dup.isEdited && dup.content != m.content) {
          dup.content = m.content;
          _visibilityChanged();
        }
        changed = true;
      }
      // Upgrade-only PQ flag, never for our own message: its self-copy says nothing about the recipient's copy.
      if (m.pqEncrypted && !dup.pqEncrypted && !dup.isOwn) {
        dup.pqEncrypted = true;
        // Carried along, or a legacy key would jump straight to the full shield.
        dup.pqRoot = m.pqRoot;
        changed = true;
      }
      if (m.pqCoverage != null && dup.pqCoverage == null) {
        dup.pqCoverage = m.pqCoverage;
        changed = true;
      }
      if (absorbed != null) {
        onPmPiecesAbsorbed?.call(dup, [dup.id, ...absorbed]);
        onPmMessageIngested?.call(key);
        changed = true;
      }
      if (changed) _scheduleEmit();
      return false;
    }
    if (m.nymMessageId != null && !_noteNymId(m, m.nymMessageId!)) {
      return false;
    }
    if (botThreadForeign(m, list)) {
      _holdBotThreadOrphan(m);
      return false;
    }
    if (m.replyTo != null && m.anchorAt == null && peer == kNymbotPubkey) {
      anchorBotReply(list, m);
    }
    if (absorbLiveHook?.call(m, list) == true) {
      _scheduleEmit();
      return false;
    }
    m.seq = _nextIngestSeq();

    _insertMessageSorted(key, list, m);
    if (_bitchatRxOrphans.isNotEmpty) _bitchatRxRetry(key, m);
    _adoptBotThreadOrphans(key, list, m);
    if (!m.isOwn) _capBlockedSender(key, list, m.pubkey);

    // Prefer the users-map nym on every message so a late kind-0 still corrects the row.
    final existing = state.pmConversations.where((c) => c.pubkey == peer);
    if (hidden && existing.isEmpty) {
      _consumePendingEdit(id: m.id, nymMessageId: m.nymMessageId);
      _scheduleEmitFor(key);
      onPmMessageIngested?.call(key);
      return true;
    }
    final convo = state.pmConversations.firstWhere(
      (c) => c.pubkey == peer,
      orElse: () {
        // Never an empty nym, which would render as a bare '#xxxx' title.
        final c = PMConversation(
          pubkey: peer,
          nym: m.isOwn ? getNymFromPubkey('nym', peer) : m.author,
        );
        state.pmConversations.add(c);
        _pmConversationAdded(peer, anon: m.anonLane);
        return c;
      },
    );
    if (!_syncPmConversationNym(peer)) {
      if (!m.isOwn && convo.nym.isEmpty) convo.nym = m.author;
    }
    if (!hidden && m.timestamp > convo.lastMessageTime) {
      convo.lastMessageTime = m.timestamp;
    }

    if (!m.isOwn) {
      final u = _userFor(
        m.pubkey,
        () => User(pubkey: m.pubkey, nym: m.author),
      );
      _seedAuthorFromStore(m);
      u.lastSeen = mergeLastSeen(
          u.lastSeen, m.timestamp, DateTime.now().millisecondsSinceEpoch);
    }

    // Seen means the active PM, or a focused, at-bottom, visible column.
    final seenPm = _isConversationSeen(key);
    if (!seenPm &&
        countUnread &&
        state.countsTowardUnread(m) &&
        _isLivePmUnreadByWatermark(peer, m)) {
      state.unreadCounts[peer] = (state.unreadCounts[peer] ?? 0) + 1;
      _notePmUnreadCounted(m.id);
    } else if (seenPm &&
        columnsReadGate != null &&
        (m.isOwn || !state.isMessageFiltered(m)) &&
        !_hiddenThreadReply(key, m)) {
      state.unreadCounts.remove(peer);
      state.unreadCounts.remove(key);
      markChannelRead(peer, m.createdAt, quiet: m.anonLane);
      markChannelRead(key, m.createdAt, quiet: m.anonLane);
    }
    // Apply a buffered out-of-order edit, matching on id or nymMessageId.
    _consumePendingEdit(id: m.id, nymMessageId: m.nymMessageId);
    _scheduleEmitFor(key);
    onPmMessageIngested?.call(key);
    return true;
  }

  bool releaseHeldPmUnread(Message m) {
    final rawPeer = m.conversationPubkey;
    if (rawPeer == null) return false;
    final peer =
        _hex64AnyCaseRe.hasMatch(rawPeer) ? rawPeer.toLowerCase() : rawPeer;
    final key =
        _canonicalPmStorageKey(m.conversationKey ?? PmLogic.pmStorageKey(peer));
    final list = state.messages[key];
    if (list == null || !list.any((e) => identical(e, m))) return false;
    if (!_isConversationSeen(key) &&
        state.countsTowardUnread(m) &&
        _isLivePmUnreadByWatermark(peer, m)) {
      state.unreadCounts[peer] = (state.unreadCounts[peer] ?? 0) + 1;
      _notePmUnreadCounted(m.id);
      _scheduleEmit();
    }
    return true;
  }

  /// Inserts a decrypted group message; returns false on dedup or left group so metadata merges are skipped.
  bool ingestGroupMessage(Message m, {bool countUnread = true}) {
    final gid = m.groupId;
    if (gid == null) return false;
    if (_leftGroups.contains(gid)) return false;
    if (m.id.isNotEmpty && !_seenIds.add(m.id)) return false;
    final ownNym = m.isOwn ? m.nymMessageId : null;
    final ownRow = ownNym == null || ownNym.isEmpty ? null : _msgByAnyId[ownNym];
    if (ownRow != null &&
        ownRow.isOwn &&
        ownRow.groupId == gid &&
        ownRow.nymMessageId == ownNym) {
      final rowKey = _convKeyByAnyId[ownNym];
      if (rowKey != null && _reconcileOwnSend(rowKey, ownRow, m.id)) {
        _scheduleEmit();
      }
      return false;
    }
    if (m.nymMessageId != null && !_noteNymId(m, m.nymMessageId!)) {
      return false;
    }
    // NIP-09: drop deleted group messages.
    if (suppressDeletedMessage(m)) return false;
    m.seq = _nextIngestSeq();

    final key = m.conversationKey ?? GroupLogic.groupStorageKey(gid);
    final list = state.messages.putIfAbsent(key, () => <Message>[]);
    if (absorbLiveHook?.call(m, list) == true) {
      _scheduleEmit();
      return false;
    }
    _insertMessageSorted(key, list, m);
    slowmodeHook?.call(gid, list, m.pubkey);
    final blockedMember =
        !m.isOwn && state.blockedUsers.contains(m.pubkey);
    if (blockedMember) _capBlockedSender(key, list, m.pubkey);

    final idx = state.groups.indexWhere((g) => g.id == gid);
    if (idx >= 0 &&
        m.timestamp > state.groups[idx].lastMessageTime &&
        !m.slowHeld &&
        (m.isOwn || !state.isMessageFiltered(m))) {
      state.groups[idx].lastMessageTime = m.timestamp;
    }
    if (!m.isOwn) {
      final u = _userFor(
        m.pubkey,
        () => User(pubkey: m.pubkey, nym: m.author),
      );
      _seedAuthorFromStore(m);
      u.lastSeen = mergeLastSeen(
          u.lastSeen, m.timestamp, DateTime.now().millisecondsSinceEpoch);
    }
    final seenGroup = _isConversationSeen(key);
    if (!seenGroup &&
        countUnread &&
        !m.slowHeld &&
        state.countsTowardUnread(m) &&
        _isUnreadByWatermark(key, m)) {
      // Keyed by the group's storage key, which the sidebar row reads.
      state.unreadCounts[key] = (state.unreadCounts[key] ?? 0) + 1;
    } else if (seenGroup &&
        columnsReadGate != null &&
        (m.isOwn || (!m.slowHeld && !state.isMessageFiltered(m))) &&
        !_hiddenThreadReply(key, m)) {
      state.unreadCounts.remove(key);
      markChannelRead(key, m.createdAt);
    }
    _consumePendingEdit(id: m.id, nymMessageId: m.nymMessageId);
    _scheduleEmitFor(key);
    onPmMessageIngested?.call(key);
    if (!blockedMember &&
        (idx >= 0 || m.isOwn || !state.isMessageFiltered(m))) {
      _groupStoreChanged();
    }
    return true;
  }

  /// Ingests a mesh channel message (no NostrEvent); returns false on dedup.
  bool ingestMeshChannelMessage(Message m, {required String channelKey}) {
    if (state.isChannelBlockedKey(m.channel ?? channelKey)) return false;
    if (m.id.isNotEmpty && !_seenIds.add(m.id)) return false;
    if (suppressDeletedMessage(m)) return false;
    m.seq = _ingestSeq++;
    final list = state.messages.putIfAbsent(channelKey, () => <Message>[]);

    // Reconcile our own optimistic echo so a round-tripped self-send isn't shown twice.
    if (!m.isOwn) {
      for (var i = 0; i < list.length; i++) {
        final ex = list[i];
        if ((ex.optimistic || ex.id.startsWith('_optim_')) &&
            ex.pubkey == m.pubkey &&
            ex.content == m.content &&
            (ex.createdAt - m.createdAt).abs() < 60) {
          return false;
        }
      }
    }

    _insertMessageSorted(channelKey, list, m);
    if (_bitchatRxOrphans.isNotEmpty) _bitchatRxRetry(channelKey, m);
    final trimmed = _capChannelHistory(list, key: channelKey);

    if (!m.isOwn) {
      final u = _userFor(
        m.pubkey,
        () => User(pubkey: m.pubkey, nym: m.author),
      );
      if (!isPlaceholderNym(m.author)) {
        if (_messageCarriesName(m) && _nameWins(m.pubkey, m.createdAt)) {
          final shown = u.nym;
          _noteNym(m.pubkey, shown, m.author, skip: m);
          u.nym = m.author;
          _noteNameTime(m.pubkey, m.createdAt);
          if (shown != m.author) _syncPmConversationNym(m.pubkey);
        }
      } else {
        _seedAuthorFromStore(m);
      }
      u.lastSeen = mergeLastSeen(
          u.lastSeen, m.timestamp, DateTime.now().millisecondsSinceEpoch);
      final memberKey = (m.channel ?? '').toLowerCase();
      if (memberKey.isNotEmpty) {
        u.channels.add(memberKey);
        u.postedIn.add(memberKey);
        _notePerson(memberKey, u.pubkey);
      }
    }

    final hidden = state.isMessageFiltered(m);
    if (!hidden && m.timestamp > (state.channelLastActivity[channelKey] ?? 0)) {
      state.channelLastActivity[channelKey] = m.timestamp;
    }

    final regKey = (m.channel ?? '').toLowerCase();
    if (!hidden &&
        regKey.isNotEmpty &&
        !state.hiddenChannels.contains(regKey) &&
        !_hasChannel(regKey)) {
      _addChannelEntry(ChannelEntry(channel: m.channel!));
    }

    if (!_isConversationSeen(channelKey)) {
      _countChannelArrival(channelKey, m, trimmed);
    }
    _scheduleEmit();
    return true;
  }

  void upsertGroup(Group group) {
    if (_leftGroups.contains(group.id)) return;
    final idx = state.groups.indexWhere((g) => g.id == group.id);
    if (idx >= 0) {
      state.groups[idx] = group;
    } else {
      state.groups.add(group);
    }
    _scheduleEmit();
    _groupStoreChanged();
  }

  void Function()? onGroupStorePersist;

  void _groupStoreChanged() => onGroupStoreChanged?.call();

  void saveGroupLocally(Group group) {
    if (_leftGroups.contains(group.id)) return;
    final idx = state.groups.indexWhere((g) => g.id == group.id);
    if (idx < 0) return;
    state.groups[idx] = group;
    _scheduleEmit();
    onGroupStorePersist?.call();
  }

  /// Fills missing avatar/owner onto an existing shell group without clobbering real metadata; returns whether it changed.
  bool enrichGroupIdentity(
    String groupId, {
    String? createdBy,
    String? name,
    String? avatar,
    String? banner,
    String? description,
    List<String>? members,
    List<String>? admins,
    List<String>? mods,
    int membersAt = 0,
    String? by,
  }) {
    final g = groupById(groupId);
    if (g == null) return false;
    bool has(String? v) => v != null && v.isNotEmpty;
    final metaBefore = GroupLogic.metaSnapshot(g);
    var changed = false;
    if (!has(g.createdBy) && has(createdBy)) {
      g.createdBy = createdBy;
      changed = true;
    }
    if (g.name.isEmpty && has(name)) {
      g.name = name!;
      changed = true;
    }
    if (!has(g.avatar) && has(avatar)) {
      g.avatar = avatar;
      changed = true;
    }
    if (!has(g.banner) && has(banner)) {
      g.banner = banner;
      changed = true;
    }
    if (!has(g.description) && has(description)) {
      g.description = description;
      changed = true;
    }
    if (by != null) GroupLogic.noteMetaSetters(g, metaBefore, by);
    if (members != null) {
      final admit = GroupLogic.admitMembers(
          g, {for (final pk in members) pk: membersAt});
      if (admit.changed) changed = true;
    }
    final roles = GroupLogic.guardRoles(
        g.createdBy, g.members, admins ?? g.admins, mods ?? const []);
    if (admins != null && g.admins.isEmpty && roles.admins.isNotEmpty) {
      g.admins.addAll(roles.admins);
      changed = true;
    }
    if (mods != null && g.mods.isEmpty) {
      final seeded = [
        for (final pk in roles.mods)
          if (!g.admins.contains(pk)) pk,
      ];
      if (seeded.isNotEmpty) {
        g.mods.addAll(seeded);
        changed = true;
      }
    }
    if (changed) {
      _scheduleEmit();
      _groupStoreChanged();
    }
    return changed;
  }

  /// Merges a group message's metadata into its entry: members, owner-only subject, last time; creates unknown groups.
  void notifyGroupsChanged() {
    _scheduleEmit();
    _groupStoreChanged();
  }

  void mergeGroupFromMessage({
    required String groupId,
    String? name,
    required int timestampMs,
    String senderPubkey = '',
    bool hidden = false,
  }) {
    final existing = groupById(groupId);
    final guardedName = GroupLogic.guardName(name);
    if (existing == null) {
      if (_leftGroups.contains(groupId) || hidden) return;
      final created = Group(
        id: groupId,
        name: guardedName ?? '',
        lastMessageTime: timestampMs,
      );
      if (senderPubkey.isNotEmpty) {
        GroupLogic.adoptMetaSetter(created, 'name', senderPubkey);
      }
      state.groups.add(created);
      _scheduleEmit();
      // A group learned from a message (missed invite) is synced immediately.
      _groupStoreChanged();
      return;
    }
    var changed = false;
    final nameAuthoritative =
        senderPubkey.isNotEmpty && existing.createdBy == senderPubkey;
    if (nameAuthoritative &&
        guardedName != null &&
        guardedName != existing.name) {
      existing.name = guardedName;
      GroupLogic.adoptMetaSetter(existing, 'name', senderPubkey);
      changed = true;
    }
    if (!hidden && timestampMs > existing.lastMessageTime) {
      existing.lastMessageTime = timestampMs;
      changed = true;
    }
    if (changed) {
      _scheduleEmit();
      _groupStoreChanged();
    }
  }

  Map<String, int> Function(String groupId)? groupMemberKeyTs;

  GroupInvitedView groupInvitedView(Group g) => GroupInvited.view(
        self: state.selfPubkey,
        members: g.members,
        invited: g.invited,
        keyTs: groupMemberKeyTs?.call(g.id) ?? const <String, int>{},
        removedAt: g.memberRemovedAt,
        now: DateTime.now().millisecondsSinceEpoch ~/ 1000,
      );

  List<String> groupAccepted(Group g, [Iterable<String>? list]) {
    final src = list ?? g.members;
    if (g.invited.isEmpty) return List<String>.of(src);
    final v = groupInvitedView(g);
    return [
      for (final pk in src)
        if (v.statusOf(pk) == GroupInvited.memberStatus) pk,
    ];
  }

  void _setInvited(Group g, Map<String, int> map) => g.invited
    ..clear()
    ..addAll(map);

  void markGroupInvited(Group g, Iterable<String> pks, int it) => _setInvited(
      g, GroupInvited.mark(g.invited, pks.toList(), it, state.selfPubkey));

  bool adoptGroupInvited(Group g, Map<String, dynamic> incoming) {
    final src = incoming[GroupInvited.field];
    if (src is! Map) return false;
    final merged = GroupInvited.merge(g.invited, src);
    if (GroupInvited.same(merged, g.invited)) return false;
    _setInvited(g, merged);
    return true;
  }

  bool _pruneInvited(Group g) {
    if (g.invited.isEmpty) return false;
    final keep = groupInvitedView(g).keep;
    if (GroupInvited.same(keep, g.invited)) return false;
    _setInvited(g, keep);
    return true;
  }

  bool groupInvitedSeen(String groupId) {
    final g = groupById(groupId);
    if (g == null || !_pruneInvited(g)) return false;
    _scheduleEmit();
    return true;
  }

  Group? groupById(String id) {
    for (final g in state.groups) {
      if (g.id == id) return g;
    }
    return null;
  }

  /// Per-group history cap applied after merging a restored backlog.
  static const int _kGroupHistoryCap = 1000;

  /// In-memory cap per public channel; older history stays in the sqflite cache.
  static const int _kChannelHistoryCap = 1000;

  /// Applies one synced group entry, creating or monotonically merging it; returns whether changed.
  bool applyGroupConversationSync(String groupId, Map<String, dynamic> data) {
    if (_leftGroups.contains(groupId)) return false;
    List<String> strList(Object? v) =>
        (v is List) ? v.map((e) => e.toString()).toList() : <String>[];
    String? nz(Object? v) => (v is String && v.isNotEmpty) ? v : null;
    List<ModLogEntry> parseLog(Object? v) {
      final out = <ModLogEntry>[];
      if (v is List) {
        for (final e in v) {
          if (e is Map) {
            try {
              out.add(ModLogEntry.fromJson(e.cast<String, dynamic>()));
            } catch (_) {
              // Skip a malformed log entry.
            }
          }
        }
      }
      return out;
    }

    // Seed unknown member nyms from synced snapshots; never clobbers a live user.
    final memberProfiles = data['memberProfiles'];
    if (memberProfiles is Map) {
      memberProfiles.forEach((pkRaw, prof) {
        final pk = pkRaw.toString();
        if (prof is! Map || state.users.containsKey(pk)) return;
        final name = prof['name'];
        if (name is! String || name.isEmpty) return;
        final pic = GroupLogic.guardPicture(prof['picture']);
        state.users[pk] = User(
          pubkey: pk,
          nym: name,
          profile: pic != null ? UserProfile(picture: pic) : null,
        );
        nymIndex.put(state.users, pk);
      });
    }

    final syncedAt = Group.parseTimeMap(data['memberAt']) ?? <String, int>{};
    final syncedClaimAt =
        Group.parseTimeMap(data['memberClaimAt']) ?? <String, int>{};
    final syncedRemovedAt =
        Group.parseTimeMap(data['memberRemovedAt']) ?? <String, int>{};
    int syncedClaimOf(String pk) => syncedClaimAt[pk] ?? syncedAt[pk] ?? 0;
    Map<String, int> syncedMembers(int unknownAt, Map<String, int> removed) => {
          for (final pk in strList(data['members']))
            if ((removed[pk] ?? -1) <= syncedClaimOf(pk))
              pk: syncedAt[pk] ?? unknownAt,
        };
    final syncedClaims = <String, int>{
      for (final pk in strList(data['members']))
        if (syncedClaimAt.containsKey(pk)) pk: syncedClaimAt[pk]!,
    };
    String? syncedUrl(Object? v) {
      final u = GroupLogic.guardUrl(v);
      return (u == null || u.isEmpty) ? null : u;
    }
    String? syncedDescription(Object? v) {
      final d = GroupLogic.guardDescription(v);
      return (d == null || d.isEmpty) ? null : d;
    }

    final existing = groupById(groupId);
    if (existing == null) {
      final created = Group(
        id: groupId,
        name: GroupLogic.guardName(data['name']) ?? '',
        memberRemovedAt: syncedRemovedAt,
        joinedVia: nz(data['joinedVia']),
        lastMessageTime: (data['lastMessageTime'] as num?)?.toInt() ??
            DateTime.now().millisecondsSinceEpoch,
        createdBy: nz(data['createdBy']),
        banned: GroupLogic.guardBanned(strList(data['banned'])),
        avatar: syncedUrl(data['avatar']),
        banner: syncedUrl(data['banner']),
        description: syncedDescription(data['description']),
        allowMemberInvites: data['allowMemberInvites'] != false,
        inviteEnabled: data['inviteEnabled'] == true,
        inviteEpoch: (data['inviteEpoch'] as num?)?.toInt() ?? 0,
        metaUpdatedAt: (data['metaUpdatedAt'] as num?)?.toInt() ?? 0,
        metaUpdatedBy: nz(data['metaUpdatedBy']),
        metaBy: Group.parseMetaBy(data['metaBy']),
        metaAdmins: Group.parseKeyList(data['metaAdmins']),
        lastModTs: (data['lastModTs'] as num?)?.toInt() ?? 0,
        lastModEventId: nz(data['lastModEventId']),
        shareHistory: data['shareHistory'] == true,
        historyReceived: data['historyReceived'] == true,
        modTsByTarget: data['modTsByTarget'] is Map
            ? (data['modTsByTarget'] as Map).map(
                (k, v) => MapEntry(k.toString(), (v as num?)?.toInt() ?? 0))
            : null,
        modSeenIds: data['modSeenIds'] is List
            ? (data['modSeenIds'] as List).map((e) => e.toString()).toList()
            : null,
        modLog: parseLog(data['modLog']),
      );
      final synced = syncedMembers(0, syncedRemovedAt);
      final order = GroupLogic.groupBootstrap(
        candidates: synced.keys.toList(),
        self: state.selfPubkey,
        owner: created.createdBy,
      ).members;
      GroupLogic.admitMembers(created, {for (final pk in order) pk: synced[pk]!},
          keepClaimAt: true, claims: syncedClaims);
      final roles = GroupLogic.guardRoles(created.createdBy, created.members,
          strList(data['admins']), strList(data['mods']));
      created.admins.addAll(roles.admins);
      created.mods.addAll(roles.mods);
      adoptGroupInvited(created, data);
      state.groups.add(created);
      _scheduleEmit();
      return true;
    }

    final g = existing;
    var changed = false;
    syncedRemovedAt.forEach((pk, at) {
      if (at > (g.memberRemovedAt[pk] ?? -1)) {
        g.memberRemovedAt[pk] = at;
        changed = true;
      }
      if (pk != state.selfPubkey &&
          g.members.contains(pk) &&
          at > GroupLogic.claimOf(g, pk)) {
        g.members.remove(pk);
        g.mods.remove(pk);
        g.admins.remove(pk);
        g.memberAt.remove(pk);
        g.memberClaimAt.remove(pk);
        changed = true;
      }
    });
    final syncAdmit = GroupLogic.admitMembers(
        g,
        syncedMembers(DateTime.now().millisecondsSinceEpoch ~/ 1000,
            g.memberRemovedAt),
        keepClaimAt: true,
        claims: syncedClaims);
    if (syncAdmit.changed) changed = true;
    if (adoptGroupInvited(g, data)) {
      _pruneInvited(g);
      changed = true;
    }
    if ((g.createdBy == null || g.createdBy!.isEmpty)) {
      final owner = nz(data['createdBy']);
      if (owner != null) {
        g.createdBy = owner;
        changed = true;
      }
    }
    final incomingMetaTs = (data['metaUpdatedAt'] as num?)?.toInt() ?? 0;
    if (incomingMetaTs > g.metaUpdatedAt) {
      final name = GroupLogic.guardName(data['name']);
      if (name != null) g.name = name;
      g.banner = syncedUrl(data['banner']);
      g.avatar = syncedUrl(data['avatar']);
      g.description = syncedDescription(data['description']);
      // Absence-safe: synced blobs may lack this key, and absence must not flip a disabled policy.
      if (data.containsKey('allowMemberInvites')) {
        g.allowMemberInvites = data['allowMemberInvites'] != false;
      }
      g.inviteEnabled = data['inviteEnabled'] == true;
      g.inviteEpoch = (data['inviteEpoch'] as num?)?.toInt() ?? 0;
      // Absence-safe, like allowMemberInvites.
      if (data.containsKey('shareHistory')) {
        g.shareHistory = data['shareHistory'] == true;
      }
      g.metaUpdatedAt = incomingMetaTs;
      final syncedBy = nz(data['metaUpdatedBy']);
      if (syncedBy != null) g.metaUpdatedBy = syncedBy;
      g.metaBy = Group.parseMetaBy(data['metaBy']);
      changed = true;
    } else {
      final syncedSetters = Group.parseMetaBy(data['metaBy']);
      String setterOf(String field) => syncedSetters != null
          ? (syncedSetters[field] ?? '')
          : (nz(data['metaUpdatedBy']) ?? '');
      if (g.banner == null && syncedUrl(data['banner']) != null) {
        g.banner = syncedUrl(data['banner']);
        GroupLogic.adoptMetaSetter(g, 'banner', setterOf('banner'));
        changed = true;
      }
      if (g.avatar == null && syncedUrl(data['avatar']) != null) {
        g.avatar = syncedUrl(data['avatar']);
        GroupLogic.adoptMetaSetter(g, 'avatar', setterOf('avatar'));
        changed = true;
      }
      if (g.description == null && syncedDescription(data['description']) != null) {
        g.description = syncedDescription(data['description']);
        GroupLogic.adoptMetaSetter(g, 'description', setterOf('description'));
        changed = true;
      }
    }
    for (final pk in strList(data['mods'])) {
      if (!g.mods.contains(pk)) {
        g.mods.add(pk);
        changed = true;
      }
    }
    for (final pk in strList(data['admins'])) {
      if (pk.isNotEmpty && !g.admins.contains(pk)) {
        g.admins.add(pk);
        changed = true;
      }
    }
    final heldBefore = g.metaAdmins.length;
    GroupLogic.mergeMetaAdmins(g, data['metaAdmins']);
    if (g.metaAdmins.length != heldBefore) changed = true;
    for (final pk in strList(data['banned'])) {
      if (!g.banned.contains(pk)) {
        g.banned.add(pk);
        changed = true;
      }
    }
    final bannedKept = GroupLogic.guardBanned(g.banned);
    if (bannedKept.length != g.banned.length) {
      g.banned
        ..clear()
        ..addAll(bannedKept);
      changed = true;
    }
    final rolesKept =
        GroupLogic.guardRoles(g.createdBy, g.members, g.admins, g.mods);
    if (rolesKept.admins.length != g.admins.length ||
        rolesKept.mods.length != g.mods.length) {
      g.admins
        ..clear()
        ..addAll(rolesKept.admins);
      g.mods
        ..clear()
        ..addAll(rolesKept.mods);
      changed = true;
    }
    final incomingLog = parseLog(data['modLog']);
    if (incomingLog.isNotEmpty) {
      String key(ModLogEntry e) => '${e.type}:${e.actor}:${e.target}:${e.ts}';
      final seen = g.modLog.map(key).toSet();
      for (final e in incomingLog) {
        if (seen.add(key(e))) {
          g.modLog.add(e);
          changed = true;
        }
      }
      g.modLog.sort((a, b) => a.ts - b.ts);
      if (g.modLog.length > 50) {
        g.modLog.removeRange(0, g.modLog.length - 50);
      }
    }
    // The moderation watermark merges monotonically regardless of the metaUpdatedAt gate.
    final incomingModTs = (data['lastModTs'] as num?)?.toInt() ?? 0;
    if (incomingModTs > g.lastModTs) {
      g.lastModTs = incomingModTs;
      g.lastModEventId = nz(data['lastModEventId']);
      changed = true;
    }
    // Per-target moderation clocks and seen ids merge monotonically too.
    final incomingTargets = data['modTsByTarget'];
    if (incomingTargets is Map) {
      incomingTargets.forEach((k, v) {
        final ts = (v as num?)?.toInt() ?? 0;
        final pk = k.toString();
        if (ts > (g.modTsByTarget[pk] ?? 0)) {
          g.modTsByTarget[pk] = ts;
          changed = true;
        }
      });
    }
    final incomingSeen = data['modSeenIds'];
    if (incomingSeen is List) {
      for (final e in incomingSeen) {
        final id = e.toString();
        if (id.isNotEmpty && !g.modSeenIds.contains(id)) {
          g.modSeenIds.add(id);
          changed = true;
        }
      }
      if (g.modSeenIds.length > 100) {
        g.modSeenIds.removeRange(0, g.modSeenIds.length - 100);
      }
    }
    if (data['historyReceived'] == true && !g.historyReceived) {
      g.historyReceived = true;
      changed = true;
    }
    if (changed) _scheduleEmit();
    return changed;
  }

  /// Merges synced group history: dedup, sort and cap to [_kGroupHistoryCap]; skips left groups; returns changed keys.
  Set<String> applyGroupHistorySync(Map<String, List<dynamic>> byConvKey) {
    final changed = <String>{};
    byConvKey.forEach((convKey, backup) {
      if (backup.isEmpty || !convKey.startsWith('group-')) return;
      final gid = convKey.substring(6);
      if (_leftGroups.contains(gid)) return;
      final existing = state.messages[convKey] ?? <Message>[];
      final existingIds = existing.map((m) => m.id).toSet();
      final newMsgs = <Message>[];
      for (final raw in backup) {
        if (raw is! Map) continue;
        final id = raw['id'];
        if (id is! String || id.isEmpty || existingIds.contains(id)) continue;
        // Register globally so a later live copy is deduped.
        if (!_seenIds.add(id)) continue;
        final pubkey = (raw['pubkey'] ?? '') as String;
        final nymMessageId = raw['nymMessageId'] as String?;
        if (nymMessageId != null) {
          _rememberNymId(_nymIdKey(pubkey, nymMessageId));
        }
        newMsgs.add(Message(
          id: id,
          pubkey: pubkey,
          author: _nymForPubkey(pubkey),
          content: (raw['content'] ?? '') as String,
          createdAt: (raw['created_at'] as num?)?.toInt() ?? 0,
          isOwn: raw['isOwn'] == true,
          isPM: true,
          isGroup: true,
          groupId: (raw['groupId'] as String?) ?? gid,
          conversationKey: convKey,
          isHistorical: true,
          nymMessageId: nymMessageId,
          seq: _nextIngestSeq(),
          deliveryStatus: DeliveryStatus.sent,
        ));
        existingIds.add(id);
      }
      if (newMsgs.isEmpty) return;
      final merged = [...existing, ...newMsgs]..sort(compareMessages);
      final gone = merged.length > _kGroupHistoryCap
          ? state.storeOverflow(merged, _kGroupHistoryCap).toSet()
          : const <int>{};
      final capped = <Message>[];
      for (var i = 0; i < merged.length; i++) {
        if (gone.contains(i)) {
          _unindexMessage(merged[i]);
        } else {
          capped.add(merged[i]);
        }
      }
      state.messages[convKey] = capped;
      final kept = Set<Message>.identity()..addAll(capped);
      for (final m in newMsgs) {
        if (kept.contains(m)) _indexMessage(convKey, m);
      }
      changed.add(convKey);
    });
    if (changed.isNotEmpty) _scheduleEmit();
    return changed;
  }

  /// Applies a verified group control rumor in place and returns the outcome.
  GroupControlResult applyGroupControl({
    required String groupId,
    required String type,
    required List<List<String>> tags,
    required String senderPubkey,
    required int ts,
    String? eventId,
    bool piggyback = false,
  }) {
    final g = groupById(groupId);
    if (g == null) return GroupControlResult.ignored;
    var controlTags = tags;
    if (type == GroupControlType.deleteMessage) {
      final targetId = GroupLogic.tagValue(tags, 'e');
      final claimed = GroupLogic.tagValue(tags, 'target_pubkey');
      final stored = targetId == null
          ? null
          : _groupMessageAuthor(GroupLogic.groupStorageKey(groupId), targetId,
              claimed: claimed);
      if (stored == null) {
        if (claimed == null || claimed.isEmpty) {
          return GroupControlResult.invalid;
        }
      } else if (claimed != null && claimed.isNotEmpty && claimed != stored) {
        return GroupControlResult.unauthorized;
      } else if (claimed == null || claimed.isEmpty) {
        controlTags = [
          for (final t in tags)
            if (t.isEmpty || t[0] != 'target_pubkey') t,
          ['target_pubkey', stored],
        ];
      }
    }
    final result = GroupLogic.applyControlEvent(
      group: g,
      type: type,
      tags: controlTags,
      senderPubkey: senderPubkey,
      ts: ts,
      eventId: eventId,
      selfPubkey: state.selfPubkey,
      piggyback: piggyback,
    );
    if (result == GroupControlResult.applied) {
      // When removed, stamp the leave time so only a newer event can resurrect the group.
      if (type == 'group-remove-member' &&
          !g.members.contains(state.selfPubkey)) {
        _leftGroups.add(groupId);
        _leftGroupTimes[groupId] = ts;
        state.groups.removeWhere((x) => x.id == groupId);
        state.messages.remove(GroupLogic.groupStorageKey(groupId));
        onChatsGone?.call();
      }
      // [GroupLogic.applyControlEvent] only role-checks; the message removal happens here.
      if (type == GroupControlType.deleteMessage) {
        final targetId = GroupLogic.tagValue(controlTags, 'e');
        final targetAuthor =
            GroupLogic.tagValue(controlTags, 'target_pubkey');
        if (targetId != null && targetId.isNotEmpty && targetAuthor != null) {
          removeMessage(targetId,
              author: targetAuthor,
              storageKey: GroupLogic.groupStorageKey(groupId));
        }
      }
      _scheduleEmit();
      _groupStoreChanged();
    }
    return result;
  }

  String? _groupMessageAuthor(String storageKey, String messageId,
      {String? claimed}) {
    final list = state.messages[storageKey];
    if (list == null || messageId.isEmpty) return null;
    String? first;
    for (final m in list) {
      if (m.id != messageId && m.nymMessageId != messageId) continue;
      if (m.pubkey.isEmpty) continue;
      if (claimed != null && m.pubkey == claimed) return claimed;
      first ??= m.pubkey;
    }
    return first;
  }

  /// Applies a receipt to our own message by nymMessageId: PMs advance ticks, groups record the reader.
  void applyReceipt(ReceiptInfo receipt) {
    if (receipt.messageIds.length > 1) {
      for (final id in receipt.messageIds) {
        applyReceipt(ReceiptInfo(
          messageId: id,
          receiptType: receipt.receiptType,
          readerPubkey: receipt.readerPubkey,
        ));
      }
      return;
    }
    final target = receipt.messageId.toLowerCase();
    final next = PmLogic.deliveryFromReceipt(receipt.receiptType);
    final m = _msgByAnyId[receipt.messageId] ?? _msgByAnyId[target];

    // Own group messages are indexed on send, so a read receipt always resolves.
    final readerPk = receipt.readerPubkey;
    if (m != null &&
        m.isOwn &&
        m.isGroup &&
        receipt.receiptType == 'read' &&
        readerPk != null &&
        readerPk.isNotEmpty) {
      final nid = m.nymMessageId;
      final gid = m.groupId;
      final group = gid == null ? null : groupById(gid);
      if (group == null || !GroupLogic.isMember(group, readerPk)) return;
      if (nid != null && nid.toLowerCase() == target) {
        final nym =
            state.users[readerPk]?.nym ?? getNymFromPubkey('nym', readerPk);
        applyChannelReader(
            messageId: nid, readerPubkey: readerPk, readerNym: nym);
      }
      return;
    }

    if (m == null) {
      // Buffer receipts that beat the restore; they are never archived, so dropping one loses it.
      final cur = _pendingPmReceipts[target];
      if (cur == null || PmLogic.statusOrder(next) > PmLogic.statusOrder(cur)) {
        _pendingPmReceipts[target] = next;
      }
      if (readerPk != null && readerPk.isNotEmpty) {
        final byReader = _pendingBitchatReceipts.putIfAbsent(
            target, () => <String, DeliveryStatus>{});
        final had = byReader[readerPk];
        if (byReader.length < 8 &&
            (had == null ||
                PmLogic.statusOrder(next) > PmLogic.statusOrder(had))) {
          byReader[readerPk] = next;
        }
        while (_pendingBitchatReceipts.length > 2000) {
          _pendingBitchatReceipts.remove(_pendingBitchatReceipts.keys.first);
        }
      }
      return;
    }
    if (!m.isOwn) return;
    final nid = m.nymMessageId;
    final bid = m.bitchatMessageId;
    final byNym = nid != null && nid.toLowerCase() == target;
    final byBitchat = bid != null && bid.toLowerCase() == target;
    if (!byNym && !byBitchat) return;
    final key = _convKeyByAnyId[m.id] ?? _convKeyByAnyId[byNym ? nid : bid];
    if (!byNym &&
        (readerPk == null ||
            readerPk.isEmpty ||
            key != PmLogic.pmStorageKey(readerPk))) {
      return;
    }
    if (PmLogic.statusOrder(next) > PmLogic.statusOrder(m.deliveryStatus)) {
      m.deliveryStatus = next;
      _usersKept(() => key == null ? _scheduleEmit() : _scheduleEmitFor(key));
    }
  }

  /// Records a channel read receipt and mirrors it onto the matching own message's readers.
  void applyChannelReader({
    required String messageId,
    required String readerPubkey,
    required String readerNym,
  }) {
    if (messageId.isEmpty || readerPubkey.isEmpty) return;
    if (readerPubkey == state.selfPubkey) return;
    if (state.blockedUsers.contains(readerPubkey)) return;
    final readers =
        _channelMessageReaders.putIfAbsent(messageId, () => <String, String>{});
    // The store keeps every message a reader saw; the waterfall decides where the avatar shows.
    readers[readerPubkey] = readerNym;
    final target = _msgByAnyId[messageId];
    if (target == null || target.isOwn) {
      (_readIdsByReader[readerPubkey] ??= <String>{}).add(messageId);
    }
    // Re-mirror so the reader's avatar moves to their newest-seen own message.
    final changed = _remirrorKeys([readerPubkey]);
    if (changed.isEmpty) return;
    _usersKept(() => runBatched(() {
          for (final key in changed) {
            if (key == null) {
              _scheduleEmit();
            } else {
              _scheduleEmitFor(key);
            }
          }
        }));
  }

  @visibleForTesting
  int get readerIndexSize =>
      _readIdsByReader.values.fold(0, (sum, ids) => sum + ids.length);

  /// Re-mirrors waterfalled readers for every own message [pubkeys] read; true if any visible set changed.
  bool _remirrorForReaders(Iterable<String> pubkeys) =>
      _remirrorKeys(pubkeys).isNotEmpty;

  Set<String?> _remirrorKeys(Iterable<String> pubkeys) {
    final ids = <String>{
      for (final pk in pubkeys) ...?_readIdsByReader[pk],
    };
    final changed = <String?>{};
    for (final id in ids) {
      if (_mirrorChannelReaders(id)) changed.add(_convKeyByAnyId[id]);
    }
    return changed;
  }

  /// Mirrors the waterfalled reader set for [messageId] onto its own message; true if changed.
  bool _mirrorChannelReaders(String messageId) {
    final stored = _channelMessageReaders[messageId];
    if (stored == null) return false;
    final m = _msgByAnyId[messageId];
    if (m == null || !m.isOwn) return false;
    // Channel receipts reference the event id, group receipts the nymMessageId.
    if (m.id != messageId && m.nymMessageId != messageId) return false;
    final conv = _readerScopeOf(m);
    final display = <String, String>{};
    stored.forEach((pk, nym) {
      if (_waterfallTargetId(pk, conv) == messageId) display[pk] = nym;
    });
    if (_readersEqual(m.readers, display)) return false;
    m.readers
      ..clear()
      ..addAll(display);
    return true;
  }

  /// Receipt key of [readerPubkey]'s newest-seen landed own message in [conv], or null.
  String? _waterfallTargetId(String readerPubkey, String? conv) {
    String? bestId;
    Message? best;
    for (final id in _readIdsByReader[readerPubkey] ?? const <String>{}) {
      final m = _msgByAnyId[id];
      if (m == null || !m.isOwn) continue;
      if (m.id != id && m.nymMessageId != id) continue;
      if (_readerScopeOf(m) != conv) continue;
      if (best == null || compareMessages(m, best) > 0) {
        best = m;
        bestId = id;
      }
    }
    return bestId;
  }

  String? _readerScopeOf(Message m) {
    final conv = _conversationIdOf(m);
    final root = m.threadRoot;
    if (conv == null || root == null || root.isEmpty || root == m.id) return conv;
    if (!appThreadsEnabled || m.isPM || m.groupId != null) return conv;
    final rootMsg = _rowFor(root);
    if (rootMsg == null || rootMsg.threadRoot != null) return conv;
    if (_conversationIdOf(rootMsg) != conv) return conv;
    return '$conv|$root';
  }

  /// Per-conversation identity so avatars never move between conversations.
  String? _conversationIdOf(Message m) {
    final ck = m.conversationKey;
    if (ck != null && ck.isNotEmpty) return ck;
    final g = m.geohash;
    if (g != null && g.isNotEmpty) return '#$g';
    final ch = m.channel;
    if (ch != null && ch.isNotEmpty) return '#$ch';
    return m.groupId;
  }

  static bool _readersEqual(Map<String, String> a, Map<String, String> b) {
    if (a.length != b.length) return false;
    for (final e in a.entries) {
      if (b[e.key] != e.value) return false;
    }
    return true;
  }

  /// Marks [pubkey] as typing in [storageKey]; [expiresAtMs] defaults to now + 5s.
  void setTyping({
    required String storageKey,
    required String pubkey,
    required bool typing,
    int? expiresAtMs,
    String? nym,
    String? activity,
    String? threadRoot,
    bool everywhere = false,
  }) {
    // Seed an unknown typer's nym from the `n` tag so the row isn't "Someone".
    final seeded = typing &&
        nym != null &&
        nym.isNotEmpty &&
        !state.users.containsKey(pubkey);
    if (seeded) {
      _userFor(pubkey,
          () => User(pubkey: pubkey, nym: getNymFromPubkey(nym, pubkey)));
    }
    final k = '$storageKey|$pubkey';
    if (typing) {
      state.typing[k] =
          expiresAtMs ?? DateTime.now().millisecondsSinceEpoch + 5000;
      if (activity != null && activity.isNotEmpty) {
        state.typingActivity[k] = activity;
      } else {
        state.typingActivity.remove(k);
      }
      if (everywhere) {
        state.typingThread[k] = TypingThread.everywhere;
      } else if (threadRoot != null && threadRoot.isNotEmpty) {
        state.typingThread[k] = threadRoot;
      } else {
        state.typingThread.remove(k);
      }
    } else {
      state.typing.remove(k);
      state.typingActivity.remove(k);
      state.typingThread.remove(k);
    }
    // Ambient: the typing indicator is its own widget.
    if (seeded) {
      runAmbient(_scheduleEmit);
    } else {
      _usersKept(() => runAmbient(_scheduleEmit));
    }
  }

  void notePeerActivity(String pubkey, int atMs) {
    if (pubkey.isEmpty || pubkey == state.selfPubkey) return;
    if (state.blockedUsers.contains(pubkey)) return;
    _presenceOnly.remove(pubkey);
    final now = DateTime.now().millisecondsSinceEpoch;
    final existing = state.users[pubkey];
    final prev = existing?.lastSeen ?? 0;
    final next = mergeLastSeen(prev, atMs > 0 ? atMs : now, now);
    if (existing != null && next == prev) return;
    final u = _userFor(
      pubkey,
      () => User(pubkey: pubkey, nym: getNymFromPubkey('nym', pubkey)),
    );
    u.lastSeen = next;
    runAmbient(_scheduleEmit);
  }

  /// Applies a presence event to the user; `hidden` updates lastSeen/away but leaves [User.status] alone.
  void setUserPresence({
    required String pubkey,
    required UserStatus status,
    String? nym,
    String? awayMessage,
    int? lastSeenMs,
    bool stampLastSeen = true,
    String? avatarUrl,
    bool hasAvatarTag = false,
    int? nameTs,
    int? statusAtMs,
    bool own = false,
  }) {
    // Snapshot row-visible fields to tell a row repaint from an ambient presence change.
    final existingUser = state.users[pubkey];
    final beforeNym = existingUser?.nym;
    final beforePic = existingUser?.profile?.picture;
    final u = _userFor(
      pubkey,
      () => User(pubkey: pubkey, nym: getNymFromPubkey(nym ?? 'nym', pubkey)),
    );
    u.status = status;
    if (own) u.ownAway = status == UserStatus.away;
    if (status != UserStatus.away) {
      u.awayAt = 0;
    } else if (statusAtMs != null && statusAtMs > 0) {
      final now = DateTime.now().millisecondsSinceEpoch;
      final at = statusAtMs < now ? statusAtMs : now;
      if (at > u.awayAt) u.awayAt = at;
    }
    final placeholder = isPlaceholderNym(nym);
    if (!_blankNym(nym) &&
        (nameTs == null
            ? !placeholder
            : _nameWins(pubkey, nameTs, placeholder: placeholder))) {
      final next = getNymFromPubkey(nym!, pubkey);
      _noteNym(pubkey, u.nym, next);
      u.nym = next;
      if (nameTs != null) {
        _noteNameTime(pubkey, nameTs, placeholder: placeholder);
      }
      _rewriteStoredAuthors(pubkey);
      _syncPmConversationNym(pubkey);
    }
    u.awayMessage = (awayMessage != null && awayMessage.isNotEmpty)
        ? awayMessage
        : (status == UserStatus.away ? u.awayMessage : null);
    if (stampLastSeen && lastSeenMs != null) {
      u.lastSeen = mergeLastSeen(
          u.lastSeen, lastSeenMs, DateTime.now().millisecondsSinceEpoch);
    }

    // An `avatar-update` tag sets, or clears when empty, the picture.
    if (hasAvatarTag && !kVerifiedBotPubkeys.contains(pubkey)) {
      if (avatarUrl != null && avatarUrl.isNotEmpty) {
        (u.profile ??= UserProfile()).picture = avatarUrl;
      } else {
        u.profile?.picture = null;
      }
    }

    // Only a nym/avatar change is drawn in message rows; otherwise the emit is ambient.
    final rowVisibleChanged = existingUser == null ||
        u.nym != beforeNym ||
        u.profile?.picture != beforePic;
    if (rowVisibleChanged) {
      _scheduleEmit();
    } else {
      runAmbient(_scheduleEmit);
    }
  }

  final Map<String, Set<String>> _channelPeople = <String, Set<String>>{};

  void _notePerson(String key, String pubkey) {
    if (key.isEmpty || pubkey.isEmpty) return;
    (_channelPeople[key.toLowerCase()] ??= <String>{}).add(pubkey);
  }

  Iterable<User> channelOnlinePeople(String key,
      {required int nowMs, AppState? from}) {
    final pks = _channelPeople[key.toLowerCase()];
    final s = from ?? state;
    final me = selfCountedIn(key, nowMs: nowMs, from: s);
    final others = pks == null || pks.isEmpty
        ? const <User>[]
        : channelOnlineNyms(
            [for (final pk in pks) ?s.users[pk]],
            key,
            nowMs: nowMs,
            selfPubkey: s.selfPubkey,
            isPersonHidden: (u) => s.isPersonHidden(u.pubkey, u.nym));
    return me == null ? others : [me, ...others];
  }

  bool _selfShown = true;
  bool _selfInCounts = true;

  void setSelfShown({required bool shown, required bool inCounts}) {
    if (_selfShown == shown && _selfInCounts == inCounts) return;
    _selfShown = shown;
    _selfInCounts = inCounts;
    _syncShownSelf();
    if (state.selfPubkey.isNotEmpty) {
      state = state.copyWith(usersRev: state.usersRev);
    }
  }

  void _syncShownSelf() => User.shownSelf =
      _selfShown && state.selfPubkey.isNotEmpty ? state.selfPubkey : null;

  User? selfCountedIn(String key, {required int nowMs, AppState? from}) {
    final s = from ?? state;
    if (!_selfShown || s.selfPubkey.isEmpty || key.isEmpty) return null;
    final u = s.users[s.selfPubkey];
    final open = s.view.kind == ViewKind.channel &&
        s.view.id.toLowerCase() == key.toLowerCase();
    if (!(_selfInCounts && open) && !(u?.onlineIn(key, nowMs) ?? false)) {
      return null;
    }
    return u ??
        User(
            pubkey: s.selfPubkey,
            nym: s.selfNym,
            lastSeen: nowMs,
            status: UserStatus.online);
  }

  int channelOnlineCount(String key, {required int nowMs, AppState? from}) =>
      channelOnlinePeople(key, nowMs: nowMs, from: from).length;

  bool _geoPresenceDirty = false;
  Timer? _geoPresenceFlush;
  final Set<String> _presenceOnly = <String>{};
  int _presenceOnlySweptAt = 0;

  @visibleForTesting
  int get presenceOnlyCount => _presenceOnly.length;

  bool get geoPresenceFlushScheduled => _geoPresenceFlush != null;

  void noteGeoPresence({
    required String pubkey,
    required String geohash,
    required int seenMs,
    int channelAtMs = 0,
    bool open = false,
    int? nowMs,
  }) {
    final key = geohash.toLowerCase();
    final now = nowMs ?? DateTime.now().millisecondsSinceEpoch;
    if (!state.users.containsKey(pubkey)) _presenceOnly.add(pubkey);
    final u = _userFor(
      pubkey,
      () => User(pubkey: pubkey, nym: getNymFromPubkey('nym', pubkey)),
    );
    final before = u.lastSeen;
    final had = u.channels.contains(key);
    final wasIn = u.seenIn(key, now);
    u.lastSeen = mergeLastSeen(u.lastSeen, seenMs, now);
    u.channels.add(key);
    u.noteChannelSeen(key, channelAtMs > 0 ? channelAtMs : seenMs, now);
    _notePerson(key, pubkey);
    _sweepPresenceOnly(now);
    if (before == u.lastSeen && had && wasIn) return;
    if (open) {
      runAmbient(_scheduleEmit);
    } else {
      _markGeoPresenceDirty();
    }
  }

  Set<String> _nonPresenceKeys() => <String>{
        state.selfPubkey,
        ...kVerifiedBotPubkeys,
        ...state.friends,
        ...state.blockedUsers,
        for (final c in state.pmConversations) c.pubkey,
        for (final g in state.groups) ...g.members,
      };

  void _sweepPresenceOnly(int now) {
    if (_presenceOnly.isEmpty ||
        now - _presenceOnlySweptAt < GeoPresence.wideSweepMs) {
      return;
    }
    _presenceOnlySweptAt = now;
    Set<String>? keep;
    var removed = false;
    for (final pk in _presenceOnly.toList()) {
      final u = state.users[pk];
      if (u == null) {
        _presenceOnly.remove(pk);
        continue;
      }
      keep ??= _nonPresenceKeys();
      if (keep.contains(pk) || u.postedIn.isNotEmpty) {
        _presenceOnly.remove(pk);
        continue;
      }
      if (lastSeenIsActive(u.lastSeen, now) ||
          u.channelSeen.values.any((at) => lastSeenIsActive(at, now))) {
        continue;
      }
      _presenceOnly.remove(pk);
      for (final k in u.channels) {
        _channelPeople[k]?.remove(pk);
      }
      state.users.remove(pk);
      nymIndex.removed(state.users, pk);
      _nameTimes.remove(pk);
      _placeholderNameTimes.remove(pk);
      removed = true;
    }
    if (removed) _markGeoPresenceDirty();
  }

  void _markGeoPresenceDirty() {
    _geoPresenceDirty = true;
    if (_geoPresenceFlush != null || !appVisible) return;
    _geoPresenceFlush = Timer(
        const Duration(milliseconds: GeoPresence.wideUiFlushMs),
        flushGeoPresence);
  }

  void flushGeoPresence() {
    _geoPresenceFlush?.cancel();
    _geoPresenceFlush = null;
    if (!_geoPresenceDirty) return;
    _geoPresenceDirty = false;
    runAmbient(_scheduleEmit);
  }

  /// Closes a PM, stamping the close time so only a strictly newer message re-opens it.
  ClosedPm? closePM(String peerPubkey, {int? nowSec}) {
    final ts = nowSec ?? (DateTime.now().millisecondsSinceEpoch ~/ 1000);
    final key = PmLogic.pmStorageKey(peerPubkey);
    final chat = state.pmConversations
        .where((c) => c.pubkey == peerPubkey)
        .firstOrNull;
    final was = chat == null
        ? null
        : ClosedPm(
            chat: chat,
            messages: List.of(state.messages[key] ?? const <Message>[]),
            read: {
              for (final k in [peerPubkey, key]) k: ?_channelLastRead[k]
            },
            unread: {
              for (final k in [peerPubkey, key]) k: ?state.unreadCounts[k]
            },
          );
    _closedPMs.add(peerPubkey);
    _closedPMTimes[peerPubkey] = ts;
    _pmQuietReopens.remove(peerPubkey);
    state.pmConversations.removeWhere((c) => c.pubkey == peerPubkey);
    state.messages.remove(PmLogic.pmStorageKey(peerPubkey));
    // Stamp the watermark and drop the badge so a re-open can't resurrect a stale count.
    markChannelRead(peerPubkey, ts);
    markChannelRead(PmLogic.pmStorageKey(peerPubkey), ts);
    state.unreadCounts.remove(peerPubkey);
    state.unreadCounts.remove(PmLogic.pmStorageKey(peerPubkey));
    onClosedPmsChanged?.call();
    onChatsGone?.call();
    _scheduleEmit();
    return was;
  }

  void undeletePM(ClosedPm was) {
    final peer = was.chat.pubkey;
    final key = PmLogic.pmStorageKey(peer);
    _closedPMs.remove(peer);
    _closedPMTimes.remove(peer);
    final since = state.messages[key] ?? const <Message>[];
    final have = {for (final m in was.messages) m.id};
    final late = [for (final m in since) if (!have.contains(m.id)) m];
    if (was.messages.isNotEmpty || late.isNotEmpty) {
      state.messages[key] = [...was.messages, ...late]..sort(compareMessages);
    }
    final now = state.pmConversations
        .where((c) => c.pubkey == peer)
        .firstOrNull;
    if (now == null) {
      state.pmConversations.add(was.chat);
    } else if (was.chat.lastMessageTime > now.lastMessageTime) {
      now.lastMessageTime = was.chat.lastMessageTime;
    }
    for (final k in [peer, key]) {
      final read = was.read[k];
      read == null ? _channelLastRead.remove(k) : _channelLastRead[k] = read;
      final unread = was.unread[k] ?? 0;
      if (unread > (state.unreadCounts[k] ?? 0)) state.unreadCounts[k] = unread;
    }
    onClosedPmsChanged?.call();
    onQuietChannelRead?.call();
    _scheduleEmit();
    onChatBack?.call(key);
  }

  void movePmThread(String fromPubkey, String toPubkey) {
    if (fromPubkey == toPubkey) return;
    final fromKey = PmLogic.pmStorageKey(fromPubkey);
    final toKey = PmLogic.pmStorageKey(toPubkey);
    final moving = state.messages.remove(fromKey);
    if (moving != null && moving.isNotEmpty) {
      final list = state.messages.putIfAbsent(toKey, () => <Message>[]);
      final have = {for (final m in list) m.id};
      for (final m in moving) {
        if (!have.add(m.id)) continue;
        if (!m.isOwn) m.pubkey = toPubkey;
        m.conversationPubkey = toPubkey;
        if (m.conversationKey != null) m.conversationKey = toKey;
        list.add(m);
      }
      list.sort(compareMessages);
    }
    for (final k in [fromPubkey, fromKey]) {
      final n = state.unreadCounts.remove(k);
      if (n != null && n > 0) {
        final to = k == fromKey ? toKey : toPubkey;
        state.unreadCounts[to] = (state.unreadCounts[to] ?? 0) + n;
      }
    }
    final from = state.pmConversations.where((c) => c.pubkey == fromPubkey);
    final nym = from.isEmpty ? null : from.first.nym;
    state.pmConversations.removeWhere((c) => c.pubkey == fromPubkey);
    ensurePMConversation(toPubkey, nym: nym);
    if (state.view.kind == ViewKind.pm && state.view.id == fromPubkey) {
      switchView(ChatView.pm(toPubkey));
    }
    _scheduleEmit();
  }

  void forgetPMThread(String peerPubkey) {
    final key = PmLogic.pmStorageKey(peerPubkey);
    state.pmConversations.removeWhere((c) => c.pubkey == peerPubkey);
    state.messages.remove(key);
    state.unreadCounts.remove(peerPubkey);
    state.unreadCounts.remove(key);
    _scheduleEmit();
  }

  /// Seeds or updates a user's nym (mesh announcements) and refreshes the PM row.
  void upsertUserNym(String pubkey, String rawNym) {
    if (pubkey.isEmpty || rawNym.isEmpty) return;
    final nym = capNym(rawNym);
    var changed = false;
    final u = state.users[pubkey];
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final placeholder = isPlaceholderNym(nym);
    if (u == null) {
      state.users[pubkey] = User(pubkey: pubkey, nym: nym);
      nymIndex.put(state.users, pubkey);
      if (!placeholder) _noteNameTime(pubkey, nowSec);
      changed = true;
    } else if (!placeholder && u.nym != nym && _nameWins(pubkey, nowSec)) {
      _noteNym(pubkey, u.nym, nym);
      u.nym = nym;
      _noteNameTime(pubkey, nowSec);
      changed = true;
    }
    if (_syncPmConversationNym(pubkey)) changed = true;
    if (changed) _scheduleEmit();
  }

  /// Opens or creates a PM conversation without a message.
  void ensurePMConversation(String peerPubkey, {String? nym}) {
    final wasClosed = _closedPMs.remove(peerPubkey);
    _closedPMTimes.remove(peerPubkey);
    if (wasClosed) {
      _noteReopen(peerPubkey);
      onClosedPmsChanged?.call();
    }
    noteStoredChannelName(peerPubkey);
    final exists = state.pmConversations.any((c) => c.pubkey == peerPubkey);
    if (!exists) {
      // Prefer the users-map nym, then [nym], then the `nym#xxxx` default.
      final known = state.users[peerPubkey]?.nym;
      state.pmConversations.add(PMConversation(
        pubkey: peerPubkey,
        nym: capNym((!isPlaceholderNym(known) || _nymChosen(peerPubkey))
            ? known!
            : (!isPlaceholderNym(nym)
                ? nym!
                : (known ?? nym ?? getNymFromPubkey('nym', peerPubkey)))),
        lastMessageTime: DateTime.now().millisecondsSinceEpoch,
      ));
      _pmConversationAdded(peerPubkey);
      _scheduleEmit();
    } else {
      if (_syncPmConversationNym(peerPubkey)) _scheduleEmit();
    }
  }

  bool ingestMeshPm(Message m, {String? nym}) {
    final peer = m.conversationPubkey;
    if (peer != null && (m.isOwn || !state.isMessageFiltered(m))) {
      ensurePMConversation(peer, nym: nym);
    }
    return ingestPMMessage(m);
  }

  /// Restores the closed-PM set and close times at boot.
  void hydrateClosedPMs(Set<String> closed, Map<String, int> closedTimes) {
    if (closed.isEmpty && closedTimes.isEmpty) return;
    _closedPMs.addAll(closed);
    _closedPMTimes.addAll(closedTimes);
  }

  /// Merges synced closed PMs: set union, and per-key max of close times.
  void mergeClosedPmSync(Iterable<String> closed, Map<String, int> times) {
    var changed = false;
    for (final pk in closed) {
      if (pk.isNotEmpty && !_quietReopenWins(pk, times) && _closedPMs.add(pk)) {
        changed = true;
      }
    }
    times.forEach((pk, ts) {
      if (ts <= 0 || _quietReopenWins(pk, times)) return;
      if (ts > (_closedPMTimes[pk] ?? 0)) {
        _closedPMTimes[pk] = ts;
        changed = true;
      }
    });
    if (changed) {
      onClosedPmsChanged?.call();
      onChatsGone?.call();
    }
  }

  /// Merges left groups (union, newest leave time) and drops newly-left groups from the live store; idempotent.
  void mergeLeftGroups(Set<String> ids, Map<String, int> times) {
    if (ids.isEmpty && times.isEmpty) return;
    _leftGroups.addAll(ids);
    times.forEach((gid, ts) {
      if (ts > (_leftGroupTimes[gid] ?? 0)) _leftGroupTimes[gid] = ts;
    });
    var changed = false;
    for (final gid in _leftGroups) {
      final idx = state.groups.indexWhere((g) => g.id == gid);
      if (idx < 0) continue;
      state.groups.removeAt(idx);
      state.messages.remove(GroupLogic.groupStorageKey(gid));
      changed = true;
    }
    onChatsGone?.call();
    if (changed) _scheduleEmit();
  }

  Set<String> get leftGroups => Set.unmodifiable(_leftGroups);
  Map<String, int> get leftGroupTimes => Map.unmodifiable(_leftGroupTimes);

  Map<String, int> get closedPmTimes => Map.unmodifiable(_closedPMTimes);

  /// One-shot hint for the columns deck to spawn a new column instead of repurposing the primary.
  bool _forceNewColumnHint = false;

  int _viewSwitchCount = 0;

  int get viewSwitchCount => _viewSwitchCount;

  final ValueNotifier<int> viewSwitches = ValueNotifier<int>(0);

  ChatView get currentView => state.view;

  AppState get currentState => state;

  bool consumeForceNewColumnHint() {
    final v = _forceNewColumnHint;
    _forceNewColumnHint = false;
    return v;
  }

  void switchView(ChatView view, {bool forceNewColumn = false}) {
    // Canonicalize PM ids to lowercase hex here, since every downstream match is exact.
    if (view.kind == ViewKind.pm &&
        _hex64AnyCaseRe.hasMatch(view.id) &&
        view.id != view.id.toLowerCase()) {
      view = ChatView.pm(view.id.toLowerCase());
    }
    final viewGateFn = viewGate;
    if (viewGateFn != null && !viewGateFn(state.view, view)) return;
    _forceNewColumnHint = forceNewColumn;
    _viewSwitchCount++;
    viewSwitches.value = _viewSwitchCount;
    final entering = onViewEntering;
    if (entering != null) {
      try {
        entering(state.view.storageKey, view.storageKey, columnsReadGate != null);
      } catch (_) {}
    }
    // Clear unread and stamp the watermark on entry; in columns view only when the column read gate passes.
    final gate = columnsReadGate;
    if (gate == null || gate(view.storageKey)) {
      state.unreadCounts.remove(view.id);
      state.unreadCounts.remove(view.storageKey);
      final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
      markChannelRead(view.id, nowSec);
      markChannelRead(view.storageKey, nowSec);
    }
    state = state.copyWith(view: view);
    // Best-effort D1 history backfill on open.
    final cb = onViewOpened;
    if (cb != null) {
      try {
        cb(view);
      } catch (_) {}
    }
  }

  // Social / moderation.

  /// Toggles [pubkey] as a friend; returns true when now a friend.
  bool toggleFriend(String pubkey) {
    if (pubkey.isEmpty) return state.friends.contains(pubkey);
    final bool nowFriend;
    if (state.friends.contains(pubkey)) {
      state.friends.remove(pubkey);
      nowFriend = false;
    } else {
      state.friends.add(pubkey);
      nowFriend = true;
    }
    _visibilityChanged();
    _scheduleEmit();
    return nowFriend;
  }

  void addFriend(String pubkey) {
    if (pubkey.isEmpty) return;
    if (state.friends.add(pubkey)) {
      _visibilityChanged();
      _scheduleEmit();
    }
  }

  void removeFriend(String pubkey) {
    if (state.friends.remove(pubkey)) {
      _visibilityChanged();
      _scheduleEmit();
    }
  }

  /// Blocks [pubkey] and hides their messages; returns true if newly blocked.
  bool blockUser(String pubkey) {
    if (pubkey.isEmpty) return false;
    final added = state.blockedUsers.add(pubkey);
    if (added) recountForFilters();
    return added;
  }

  void Function()? onContentFiltersChanged;

  int _filterBatchDepth = 0;
  bool _filterRecountPending = false;

  void beginFilterBatch() => _filterBatchDepth++;

  void endFilterBatch() {
    if (_filterBatchDepth > 0) _filterBatchDepth--;
    if (_filterBatchDepth == 0 && _filterRecountPending) {
      _filterRecountPending = false;
      recountForFilters();
    }
  }


  Future<void> setActiveFilterPacks(Iterable<String> ids) =>
      FilterPacks.setActive(ids);

  void recountForFilters() {
    _visibilityChanged();
    _channelNameMiss.clear();
    if (_filterBatchDepth > 0) {
      _filterRecountPending = true;
      return;
    }
    final s = state;
    s.messages.forEach((key, list) {
      if (list.isEmpty) return;
      final isPm = key.startsWith('pm-');
      final unreadKey = isPm ? key.substring(3) : key;
      final a = _channelLastRead[unreadKey] ?? 0;
      final b = _channelLastRead[key] ?? 0;
      final lastRead = a > b ? a : b;
      var count = 0;
      var newestAll = 0;
      var newestVisible = 0;
      for (final m in list) {
        if (m.isSystemRow) continue;
        if (m.timestamp > newestAll) newestAll = m.timestamp;
        if (s.isMessageFiltered(m)) continue;
        if (m.timestamp > newestVisible) newestVisible = m.timestamp;
        if (m.isOwn || m.slowHeld) continue;
        if (m.createdAt > lastRead) count++;
      }
      if (!isPm && !key.startsWith('group-')) {
        count = channelUnreadShown(key);
      }
      if (count > 0 && !_isConversationSeen(key)) {
        s.unreadCounts[unreadKey] = count;
      } else {
        s.unreadCounts.remove(unreadKey);
      }
      if (isPm) {
        if (newestVisible > 0) {
          var found = false;
          for (final c in s.pmConversations) {
            if (c.pubkey == unreadKey) {
              c.lastMessageTime = newestVisible;
              found = true;
            }
          }
          final closed = _closedPMs.contains(unreadKey);
          if (!found &&
              (!closed ||
                  newestVisible ~/ 1000 > (_closedPMTimes[unreadKey] ?? 0)) &&
              !list.any((m) => m.isGroup)) {
            if (closed) {
              _closedPMs.remove(unreadKey);
              _closedPMTimes.remove(unreadKey);
              _noteReopen(unreadKey, anon: list.any((m) => m.anonLane));
              onClosedPmsChanged?.call();
            }
            final known = s.users[unreadKey]?.nym;
            s.pmConversations.add(PMConversation(
              pubkey: unreadKey,
              nym: (known != null && known.isNotEmpty)
                  ? known
                  : getNymFromPubkey('nym', unreadKey),
              lastMessageTime: newestVisible,
            ));
            onPMConversationAdded?.call(unreadKey);
          }
        }
      } else if (key.startsWith('group-')) {
        if (newestVisible > 0) {
          final gid = key.substring(6);
          for (final g in s.groups) {
            if (g.id == gid) g.lastMessageTime = newestVisible;
          }
        }
      } else {
        final cur = s.channelLastActivity[key];
        if (cur == null || cur <= newestAll) {
          if (newestVisible > 0) {
            s.channelLastActivity[key] = newestVisible;
          } else if (cur != null) {
            s.channelLastActivity.remove(key);
          }
        }
      }
    });
    for (final id in {..._reactors.keys, ..._bitchatRx.keys}) {
      _recomputeReactionTally(id);
    }
    onContentFiltersChanged?.call();
    _scheduleEmit();
  }

  void _dropSenderInfluence(String pubkey) {
    final channels = <String>[];
    state.messages.forEach((key, list) {
      var counted = 0;
      var senderNewest = 0;
      var visibleNewest = 0;
      final unreadKey = key.startsWith('pm-') ? key.substring(3) : key;
      for (final m in list) {
        if (m.pubkey == pubkey && !m.isOwn && !m.isSystemRow) {
          if (m.timestamp > senderNewest) senderNewest = m.timestamp;
          if (_isUnreadByWatermark(unreadKey, m)) counted++;
        } else if (m.timestamp > visibleNewest && !state.isMessageFiltered(m)) {
          visibleNewest = m.timestamp;
        }
      }
      if (senderNewest == 0) return;
      final unread = state.unreadCounts[unreadKey];
      if (key.startsWith('#')) {
        channels.add(key);
      } else if (unread != null && counted > 0) {
        if (unread > counted) {
          state.unreadCounts[unreadKey] = unread - counted;
        } else {
          state.unreadCounts.remove(unreadKey);
        }
      }
      final activity = state.channelLastActivity[key];
      if (activity != null && activity <= senderNewest) {
        if (visibleNewest > 0) {
          state.channelLastActivity[key] = visibleNewest;
        } else {
          state.channelLastActivity.remove(key);
        }
      }
    });
    _recountChannelUnreads(channels);
  }

  void _autoMutesLifted() {
    _visibilityChanged();
    _recountChannelUnreads(state.messages.keys);
    _scheduleEmit();
  }

  bool unblockUser(String pubkey) {
    final removed = state.blockedUsers.remove(pubkey);
    if (removed) {
      state.autoMuteHeld.remove(pubkey);
      recountForFilters();
    }
    return removed;
  }

  static const Duration autoMuteDuration = Duration(hours: 24);

  bool autoMuteUser(String pubkey, {DateTime? now}) {
    if (pubkey.isEmpty || pubkey == state.selfPubkey) return false;
    if (state.friends.contains(pubkey) ||
        kVerifiedBotPubkeys.contains(pubkey)) {
      return false;
    }
    final t = (now ?? DateTime.now()).millisecondsSinceEpoch;
    final fresh = !state.isAutoMuted(pubkey);
    final until = t + autoMuteDuration.inMilliseconds;
    state.autoMutedUsers[pubkey] = until;
    if (!fresh) return false;
    final held = <String>{
      for (final list in state.messages.values)
        for (final m in list)
          if (m.pubkey == pubkey && !m.isOwn && !m.isSystemRow) m.id,
    };
    if (held.isNotEmpty) {
      (state.autoMuteHeld[pubkey] ??= <String>{}).addAll(held);
    }
    _visibilityChanged();
    _dropSenderInfluence(pubkey);
    _scheduleEmit();
    onAutoMuted?.call(pubkey, until);
    return true;
  }

  bool clearAutoMute(String pubkey) {
    final removed = state.autoMutedUsers.remove(pubkey) != null;
    final released = state.autoMuteHeld.remove(pubkey) != null;
    if (removed || released) _autoMutesLifted();
    return removed;
  }

  bool expireAutoMutes({DateTime? now}) {
    final t = (now ?? DateTime.now()).millisecondsSinceEpoch;
    final before = state.autoMutedUsers.length;
    state.autoMutedUsers.removeWhere((_, until) => until <= t);
    if (state.autoMutedUsers.length == before) return false;
    _autoMutesLifted();
    return true;
  }

  void hydrateAutoMuted(Map<String, int> entries, {DateTime? now}) {
    final t = (now ?? DateTime.now()).millisecondsSinceEpoch;
    entries.forEach((pk, until) {
      if (pk.isNotEmpty && until > t) state.autoMutedUsers[pk] = until;
    });
    _visibilityChanged();
  }

  void removeBlockedUser(String pubkey) => unblockUser(pubkey);

  void removeHiddenChannel(String key) => unhideChannel(key);

  void removeBlockedChannel(String key) => unblockChannel(key);

  /// Toggles [pubkey]'s blocked state; returns true when now blocked.
  bool toggleBlockUser(String pubkey) {
    if (state.blockedUsers.contains(pubkey)) {
      unblockUser(pubkey);
      return false;
    }
    blockUser(pubkey);
    return true;
  }

  /// Adds a lowercased, trimmed keyword; returns it, or null when empty or duplicate.
  String? addBlockedKeyword(String keyword) {
    final kw = keyword.trim().toLowerCase();
    if (kw.isEmpty) return null;
    if (!state.blockedKeywords.add(kw)) return null;
    recountForFilters();
    return kw;
  }

  bool removeBlockedKeyword(String keyword) {
    final removed = state.blockedKeywords.remove(keyword.toLowerCase());
    if (removed) recountForFilters();
    return removed;
  }

  /// Hydrates the social sets from KV at boot; keywords are lowercased.
  void hydrateSocialState({
    Set<String>? friends,
    Set<String>? blockedUsers,
    Set<String>? blockedKeywords,
    Set<String>? pinnedChannels,
    Set<String>? hiddenChannels,
    Set<String>? blockedChannels,
  }) {
    if (friends != null) state.friends.addAll(friends);
    if (blockedUsers != null) state.blockedUsers.addAll(blockedUsers);
    if (blockedKeywords != null) {
      state.blockedKeywords.addAll(blockedKeywords.map((k) => k.toLowerCase()));
    }
    // Fold channel keys to lowercase rather than trust an older build's casing.
    if (pinnedChannels != null) {
      state.pinnedChannels.addAll(pinnedChannels.map((k) => k.toLowerCase()));
    }
    if (hiddenChannels != null) {
      state.hiddenChannels.addAll(hiddenChannels.map((k) => k.toLowerCase()));
    }
    if (blockedChannels != null) {
      state.blockedChannels.addAll(blockedChannels.map((k) => k.toLowerCase()));
    }
    _visibilityChanged();
    _scheduleEmit();
  }

  /// Replaces a stored message's content and flags it edited; no-op if not found.
  bool applyLocalEdit(String messageId, String newContent,
      {String? authorPubkey, int editAt = 0, String editId = ''}) {
    var changed = false;
    final touched = <String>{};
    final stored = <(String, Message)>[];
    final at =
        editAt > 0 ? editAt : DateTime.now().millisecondsSinceEpoch ~/ 1000;
    for (final entry in state.messages.entries) {
      for (final m in entry.value) {
        if ((m.id == messageId || m.nymMessageId == messageId) &&
            (authorPubkey == null || m.pubkey == authorPubkey)) {
          if (m.content != newContent) {
            onBeforeEdit?.call(m, newContent, editAt);
          }
          if (authorPubkey == null) {
            final head = EditCandidate(newContent, at);
            _setEditHead('${m.id}|${m.pubkey}', head);
            final nid = m.nymMessageId;
            if (nid != null && nid.isNotEmpty) {
              _setEditHead('$nid|${m.pubkey}', head);
            }
          }
          m.content = newContent;
          _iosBotReply(m);
          m.isEdited = true;
          m.editAt = at;
          m.editId = editId;
          changed = true;
          stored.add((entry.key, m));
          if (entry.key.startsWith('#')) touched.add(entry.key);
        }
      }
    }
    if (changed) {
      _visibilityChanged();
      for (final key in touched) {
        _recountChannelSoon(key);
      }
      for (final (key, m) in stored) {
        onEditStored?.call(key, m);
      }
      _scheduleEmit();
    }
    return changed;
  }

  /// Applies an incoming edit in place, or buffers it until the original arrives; never append it as a new message.
  void applyEditOrDefer(String originalId, String newContent,
      {required String editorPubkey,
      bool verified = true,
      int editAt = 0,
      String editId = ''}) {
    if (!verified || originalId.isEmpty || editorPubkey.isEmpty) return;
    final cand = EditCandidate(newContent,
        editAt > 0 ? editAt : DateTime.now().millisecondsSinceEpoch ~/ 1000,
        editId);
    final headKey = '$originalId|$editorPubkey';
    final target = _findEditTarget(originalId, editorPubkey);
    if (target != null) {
      final verdict = editVerdict(
          newerEdit(_editHeads[headKey], editHead(target)),
          cand,
          target.createdAt);
      if (verdict == 'stale') {
        onStaleEdit?.call(target, cand.text, cand.at);
        return;
      }
      if (verdict == 'invalid') return;
      if (verdict == 'same' && target.isEdited && target.content == newContent) {
        return;
      }
      _setEditHead(headKey, cand);
      applyLocalEdit(originalId, newContent,
          authorPubkey: editorPubkey, editAt: cand.at, editId: cand.id);
    } else {
      final prior = _editHeads[headKey];
      final verdict = editVerdict(prior, cand, 0);
      if (verdict == 'stale') {
        _parkStaleEdit(headKey, cand);
        return;
      }
      if (verdict != 'apply') return;
      if (prior != null) _parkStaleEdit(headKey, prior);
      _setEditHead(headKey, cand);
      final byEditor =
          _pendingEdits.putIfAbsent(originalId, () => <String, String>{});
      byEditor.remove(editorPubkey);
      byEditor[editorPubkey] = newContent;
      _pendingEditCand[headKey] = cand;
      if (_pendingEditCand.length > 4000) {
        _pendingEditCand.remove(_pendingEditCand.keys.first);
      }
      if (byEditor.length > 8) byEditor.remove(byEditor.keys.first);
      // Bound the buffer for originals that never land.
      if (_pendingEdits.length > 2000) {
        _pendingEdits.remove(_pendingEdits.keys.first);
      }
    }
  }

  bool editHeld(String originalId, String editorPubkey, [String editId = '']) {
    if (_pendingEdits[originalId]?.containsKey(editorPubkey) != true) {
      return false;
    }
    if (editId.isEmpty) return true;
    final held = _pendingEditCand['$originalId|$editorPubkey'];
    return held == null || held.id == editId;
  }

  /// Applies and clears any buffered edit for a just-ingested message; returns true if applied.
  bool _consumePendingEdit({String? id, String? nymMessageId}) {
    if (_pendingEdits.isEmpty) return false;
    String? hitKey;
    if (id != null && id.isNotEmpty && _pendingEdits.containsKey(id)) {
      hitKey = id;
    } else if (nymMessageId != null &&
        nymMessageId.isNotEmpty &&
        _pendingEdits.containsKey(nymMessageId)) {
      hitKey = nymMessageId;
    }
    if (hitKey == null) return false;
    final pending = _pendingEdits[hitKey];
    if (pending == null) return false;
    var applied = false;
    for (final entry in pending.entries.toList()) {
      final target = _findEditTarget(hitKey, entry.key);
      if (target == null) continue;
      pending.remove(entry.key);
      final headKey = '$hitKey|${entry.key}';
      final held = _pendingEditCand.remove(headKey);
      final cand = EditCandidate(entry.value, held?.at ?? 0, held?.id ?? '');
      final stale = _staleEdits.remove(headKey) ?? const <EditCandidate>[];
      final verdict = editVerdict(editHead(target), cand, target.createdAt);
      if (verdict == 'invalid') continue;
      if (verdict == 'stale') {
        onStaleEdit?.call(target, cand.text, cand.at);
      } else if (verdict == 'apply' &&
          applyLocalEdit(hitKey, cand.text,
              authorPubkey: entry.key, editAt: cand.at, editId: cand.id)) {
        applied = true;
      }
      for (final s in stale) {
        if (editVerdict(null, s, target.createdAt) == 'invalid') continue;
        onStaleEdit?.call(target, s.text, s.at);
      }
    }
    if (pending.isEmpty) _pendingEdits.remove(hitKey);
    return applied;
  }

  bool _mergeCachedEdit(Message cached) {
    final nid = cached.nymMessageId;
    var live = _msgByAnyId[cached.id];
    if ((live == null || live.pubkey != cached.pubkey) &&
        nid != null &&
        nid.isNotEmpty) {
      live = _msgByAnyId[nid];
    }
    if (live == null ||
        identical(live, cached) ||
        live.pubkey != cached.pubkey) {
      return false;
    }
    final key = _convKeyByAnyId[live.id] ??
        (nid == null ? null : _convKeyByAnyId[nid]);
    if (newerCopy(live, cached)) {
      if (live.content != cached.content) {
        onBeforeEdit?.call(live, cached.content, cached.editAt);
      }
      live.content = cached.content;
      _iosBotReply(live);
      live.isEdited = true;
      live.editAt = cached.editAt;
      live.editId = cached.editId;
      _visibilityChanged();
      if (key != null && key.startsWith('#')) _recountChannelSoon(key);
    } else if (!newerCopy(cached, live)) {
      return false;
    }
    if (key != null) onEditStored?.call(key, live);
    return true;
  }

  Message? _findEditTarget(String originalId, String authorPubkey) {
    for (final list in state.messages.values) {
      for (final m in list) {
        if ((m.id == originalId || m.nymMessageId == originalId) &&
            m.pubkey == authorPubkey) {
          return m;
        }
      }
    }
    return null;
  }

  void _setEditHead(String key, EditCandidate head) {
    _editHeads.remove(key);
    _editHeads[key] = head;
    if (_editHeads.length > 4000) _editHeads.remove(_editHeads.keys.first);
  }

  void _parkStaleEdit(String key, EditCandidate edit) {
    final list = _staleEdits.remove(key) ?? <EditCandidate>[];
    list.add(edit);
    if (list.length > ChatToolsLimits.editVersionsMax) list.removeAt(0);
    _staleEdits[key] = list;
    if (_staleEdits.length > 2000) _staleEdits.remove(_staleEdits.keys.first);
  }

  // Inbound NIP-09 deletions.

  /// Ids verified as NIP-09 deleted so replays can't resurrect them; capped at 5000, pruned to the newest 4000.
  final Set<String> _deletedEventIds = <String>{};

  Set<String> get deletedEventIds => Set.unmodifiable(_deletedEventIds);

  /// Deletions awaiting their original: deleted id → claimant pubkeys.
  final Map<String, Set<String>> _pendingDeletions = <String, Set<String>>{};

  /// Fired when [_deletedEventIds] grows so the controller can persist it.
  void Function()? onDeletedIdsChanged;

  void hydrateDeletedIds(Set<String> ids) {
    _deletedEventIds.addAll(ids);
  }

  /// Applies a NIP-09 deletion; only the original author may delete, and unknown originals are parked.
  void ingestDeletionEvent(NostrEvent e) {
    final requester = e.pubkey;
    if (requester.isEmpty) return;
    if (eventExpired(e)) return;
    var deleted = false;
    for (final t in e.tagsNamed('e')) {
      if (t.length < 2 || t[1].isEmpty) continue;
      final deletedId = t[1];
      final originalAuthor = findMessageAuthor(deletedId, author: requester);
      if (originalAuthor != null && originalAuthor != requester) continue;
      if (originalAuthor == null) {
        (_pendingDeletions[deletedId] ??= <String>{}).add(requester);
        if (_pendingDeletions.length > 5000) {
          final entries = _pendingDeletions.entries.toList();
          _pendingDeletions
            ..clear()
            ..addEntries(entries.sublist(entries.length - 4000));
        }
        continue;
      }
      _applyVerifiedDeletion(deletedId, author: requester);
      deleted = true;
    }
    if (deleted) onDeletedIdsChanged?.call();
  }

  void retractMessage(String eventId) {
    if (eventId.isEmpty) return;
    _applyVerifiedDeletion(eventId);
    onDeletedIdsChanged?.call();
  }

  /// The stored author of the message with [id] (event id or nymMessageId), or null.
  String? findMessageAuthor(String id, {String? author}) {
    if (id.isEmpty) return null;
    if (author != null && author.isNotEmpty && _hasMessageBy(id, author)) {
      return author;
    }
    final m = _rowFor(id);
    if (m == null) return null;
    return m.pubkey.isEmpty ? null : m.pubkey;
  }

  bool _hasMessageBy(String id, String author) {
    final indexed = _rowFor(id);
    if (indexed != null && indexed.pubkey == author) return true;
    for (final list in state.messages.values) {
      for (final m in list) {
        if ((m.id == id || m.nymMessageId == id) && m.pubkey == author) {
          return true;
        }
      }
    }
    return false;
  }

  /// Records [deletedId] and its paired id as deleted and removes the message everywhere.
  void _applyVerifiedDeletion(String deletedId, {String? author}) {
    if (author == null) {
      _deletedEventIds.add(deletedId);
    } else {
      _deletedEventIds.add(_scopedDeletedId(author, deletedId));
    }
    // Pair with the message's other id so a delivery keyed on either form is suppressed.
    final m = _msgByAnyId[deletedId];
    if (m != null && (author == null || m.pubkey == author)) {
      final nid = m.nymMessageId;
      if (author == null) {
        if (m.id.isNotEmpty) _deletedEventIds.add(m.id);
        if (nid != null && nid.isNotEmpty) {
          _deletedEventIds
              .add(m.pubkey.isEmpty ? nid : _scopedDeletedId(m.pubkey, nid));
        }
      } else {
        if (m.id.isNotEmpty) {
          _deletedEventIds.add(_scopedDeletedId(author, m.id));
        }
        if (nid != null && nid.isNotEmpty) {
          _deletedEventIds.add(_scopedDeletedId(author, nid));
        }
      }
    }
    if (_deletedEventIds.length > 5000) {
      final arr = _deletedEventIds.toList();
      _deletedEventIds
        ..clear()
        ..addAll(arr.sublist(arr.length - 4000));
    }
    removeMessage(deletedId, author: author);
  }

  static String _scopedDeletedId(String author, String id) => '$author:$id';

  /// True when [m] was already deleted, or a parked deletion from the same author matches it.
  bool suppressDeletedMessage(Message m) {
    final nid = m.nymMessageId;
    if (_deletedEventIds.contains(m.id) ||
        (nid != null && _deletedEventIds.contains(nid))) {
      return true;
    }
    if (m.pubkey.isEmpty) return false;
    if ((m.id.isNotEmpty &&
            _deletedEventIds.contains(_scopedDeletedId(m.pubkey, m.id))) ||
        (nid != null &&
            nid.isNotEmpty &&
            _deletedEventIds.contains(_scopedDeletedId(m.pubkey, nid)))) {
      return true;
    }
    for (final id in <String>[m.id, if (nid != null && nid.isNotEmpty) nid]) {
      if (id.isEmpty) continue;
      final claimants = _pendingDeletions[id];
      if (claimants != null && claimants.contains(m.pubkey)) {
        _pendingDeletions.remove(id);
        if (m.id.isNotEmpty) {
          _deletedEventIds.add(_scopedDeletedId(m.pubkey, m.id));
        }
        if (nid != null && nid.isNotEmpty) {
          _deletedEventIds.add(_scopedDeletedId(m.pubkey, nid));
        }
        onDeletedIdsChanged?.call();
        return true;
      }
    }
    return false;
  }

  /// Removes a message locally, matching event id or nymMessageId.
  List<String> sweepExpiredMessages(bool Function(Message m) hidden) {
    final touched = <String>[];
    state.messages.forEach((key, list) {
      if (!list.any((m) => m.expiresAt != null)) return;
      final before = list.length;
      list.removeWhere((m) {
        final hit = hidden(m);
        if (hit) _unindexMessage(m);
        return hit;
      });
      if (list.length != before) {
        chatNavNoteEdit(list);
        touched.add(key);
      }
    });
    if (touched.isNotEmpty) {
      _visibilityChanged();
      _recountChannelUnreads(touched);
      for (final k in touched) {
        onPmMessageIngested?.call(k);
      }
      _scheduleEmit();
    }
    return touched;
  }

  void touch() => _scheduleEmit();

  List<String> purgePmBlocked(bool Function(Message m) hit) {
    final changed = <String>[];
    for (final e in state.messages.entries.toList()) {
      final key = e.key;
      final group = key.startsWith('group-');
      if (!group && !key.startsWith('pm-')) continue;
      final list = e.value;
      if (list.isEmpty) continue;
      String? peer;
      if (!group) {
        for (final m in list) {
          peer ??= m.conversationPubkey;
        }
        peer ??= key.substring(3);
      }
      final unreadKey = group ? key : peer!;
      final lastRead = _channelLastRead[unreadKey] ?? 0;
      var unreadGone = 0;
      final before = list.length;
      list.removeWhere((m) {
        if (!hit(m)) return false;
        _unindexMessage(m);
        final counted = _pmUnreadCounted.remove(m.id);
        if (counted || (!m.isOwn && m.createdAt > lastRead)) unreadGone++;
        return true;
      });
      if (list.length == before) continue;
      changed.add(key);
      chatNavNoteEdit(list);
      _visibilityChanged();
      if (!group && list.isEmpty && !state.isFriend(unreadKey)) {
        forgetPMThread(unreadKey);
        continue;
      }
      if (unreadGone == 0) continue;
      _putChannelUnread(
          unreadKey, (state.unreadCounts[unreadKey] ?? 0) - unreadGone);
    }
    if (changed.isNotEmpty) _scheduleEmit();
    return changed;
  }

  bool removeMessage(String messageId, {String? author, String? storageKey}) {
    var changed = false;
    bool matches(Message m) =>
        (m.id == messageId || m.nymMessageId == messageId) &&
        (author == null || m.pubkey == author);
    bool sweep(List<Message> list) {
      final before = list.length;
      list.removeWhere((m) {
        final hit = matches(m);
        if (hit) _unindexMessage(m);
        return hit;
      });
      if (list.length == before) return false;
      chatNavNoteEdit(list);
      _visibilityChanged();
      return true;
    }

    bool sweepKey(String key, List<Message> list) {
      if (!sweep(list)) return false;
      if (key.startsWith('#')) _setChannelUnread(key);
      return true;
    }

    if (storageKey != null) {
      final list = state.messages[storageKey];
      if (list != null && sweepKey(storageKey, list)) changed = true;
      if (changed) _scheduleEmit();
      return changed;
    }
    final poll = state.polls[messageId];
    if (poll != null && (author == null || poll.pubkey == author)) {
      _dropPoll(poll);
      _scheduleEmit();
      return true;
    }
    final convKey = _convKeyByAnyId[messageId];
    if (convKey != null) {
      final list = state.messages[convKey];
      if (list != null && sweepKey(convKey, list)) changed = true;
    }
    if (convKey == null || (!changed && author != null)) {
      // Fall back to a full scan so a deletion is never skipped.
      for (final e in state.messages.entries.toList()) {
        if (sweepKey(e.key, e.value)) changed = true;
      }
    }
    if (changed) _scheduleEmit();
    return changed;
  }

  /// Real reactor nyms for [messageId] / [emoji].
  List<String> reactorNyms(String messageId, String emoji) {
    final byEmoji = _reactionsUnion(messageId);
    if (byEmoji == null) return const [];
    final reactors = byEmoji[emoji];
    if (reactors == null) return const [];
    return reactors.values.where((n) => n.isNotEmpty).toList();
  }

  Map<String, String>? reactorsFor(String messageId, String emoji) {
    final all = _reactionsUnion(messageId)?[emoji];
    if (all == null) return null;
    return {
      for (final e in all.entries)
        if (!state.isPersonHidden(e.key, e.value)) e.key: e.value
    };
  }

  // Channel management; the controller persists via change callbacks.

  /// Adds a channel if not present; a non-empty [geohash] marks a geohash channel.
  ChannelEntry addChannel(String channel, {String geohash = ''}) {
    final key = (geohash.isNotEmpty ? geohash : channel).toLowerCase();
    final existing = _channelIndex()[key];
    if (existing != null) return existing;
    final entry = ChannelEntry(channel: channel, geohash: geohash);
    _addChannelEntry(entry);
    _scheduleEmit();
    return entry;
  }

  List<ChannelEntry>? _indexedChannels;
  int _indexedChannelCount = -1;
  final Map<String, ChannelEntry> _channelByKey = <String, ChannelEntry>{};

  Map<String, ChannelEntry> _channelIndex() {
    final list = state.channels;
    if (!identical(list, _indexedChannels) ||
        list.length != _indexedChannelCount) {
      _channelByKey.clear();
      for (final c in list) {
        _channelByKey.putIfAbsent(c.key, () => c);
      }
      _indexedChannels = list;
      _indexedChannelCount = list.length;
    }
    return _channelByKey;
  }

  bool _hasChannel(String key) => _channelIndex().containsKey(key);

  bool hasChannel(String key) => _channelIndex().containsKey(key);

  void _addChannelEntry(ChannelEntry entry) {
    final index = _channelIndex();
    state.channels.add(entry);
    index.putIfAbsent(entry.key, () => entry);
    _indexedChannelCount = state.channels.length;
  }

  void _orderChannelsBy(List<ChannelEntry> joined) {
    final index = _channelIndex();
    final taken = Set<ChannelEntry>.identity();
    final out = <ChannelEntry>[];
    void take(ChannelEntry? c) {
      if (c != null && taken.add(c)) out.add(c);
    }

    take(index[kDefaultChannel]);
    for (final c in joined) {
      take(index[c.key]);
    }
    for (final c in state.channels) {
      take(c);
    }
    final list = state.channels;
    var same = out.length == list.length;
    for (var i = 0; same && i < out.length; i++) {
      same = identical(out[i], list[i]);
    }
    if (same) return;
    list
      ..clear()
      ..addAll(out);
  }

  final Set<String> _discoveredChannels = <String>{};

  void noteChannelJoined(String key) =>
      _discoveredChannels.remove(key.toLowerCase());

  bool isDiscoveredChannel(String key) =>
      _discoveredChannels.contains(key.toLowerCase());

  List<String> dropHiddenDiscoveredChannels() {
    final dropped = <String>[];
    for (final key in _discoveredChannels.toList()) {
      if (!state.hasBlockedKeyword(key)) continue;
      if (state.view.kind == ViewKind.channel &&
          state.view.id.toLowerCase() == key) {
        continue;
      }
      _discoveredChannels.remove(key);
      if (removeChannel(key)) dropped.add(key);
    }
    return dropped;
  }

  List<String> splitLegacyMeshChannel({
    required String legacyKey,
    required String bluetoothKey,
    required bool bluetooth,
  }) {
    final oldStore = '#$legacyKey';
    final newStore = '#$bluetoothKey';
    final touched = <String>[];
    final legacy = state.messages[oldStore];
    if (legacy != null && legacy.isNotEmpty) {
      final radio = [for (final m in legacy) if (m.viaMesh) m];
      if (radio.isNotEmpty) {
        final into = [...(state.messages[newStore] ?? const <Message>[])];
        final seen = {for (final m in into) m.id};
        for (final m in radio) {
          if (!seen.add(m.id)) continue;
          m.channel = bluetoothKey;
          into.add(m);
        }
        into.sort(compareMessages);
        state.messages[newStore] = into;
        touched.add(newStore);
      }
      if (bluetooth) {
        state.messages[oldStore] = <Message>[];
        touched.add(oldStore);
      } else if (radio.isNotEmpty) {
        state.messages[oldStore] = [for (final m in legacy) if (!m.viaMesh) m];
        touched.add(oldStore);
      }
    }
    if (bluetooth) {
      final at = state.channels.indexWhere((c) => c.key == legacyKey);
      if (at >= 0) {
        final hasBt = state.channels.any((c) => c.key == bluetoothKey);
        if (hasBt) {
          state.channels.removeAt(at);
        } else {
          state.channels[at] = ChannelEntry(channel: bluetoothKey);
        }
        _indexedChannels = null;
      } else if (touched.contains(newStore) &&
          !state.channels.any((c) => c.key == bluetoothKey)) {
        _addChannelEntry(ChannelEntry(channel: bluetoothKey));
      }
      if (state.pinnedChannels.remove(legacyKey)) {
        state.pinnedChannels.add(bluetoothKey);
      }
      for (final map in [
        state.unreadCounts,
        state.channelLastActivity,
        _channelLastRead,
      ]) {
        final v = map.remove(oldStore);
        if (v != null) map.putIfAbsent(newStore, () => v);
        final bare = map.remove(legacyKey);
        if (bare != null) map.putIfAbsent(bluetoothKey, () => bare);
      }
    }
    _scheduleEmit();
    return touched;
  }

  /// Switches to a channel, adding it first if unknown.
  void switchChannel(String channel, {String geohash = ''}) {
    final key = (geohash.isNotEmpty ? geohash : channel).toLowerCase();
    if (!_hasChannel(key)) {
      addChannel(channel, geohash: geohash);
    }
    switchView(ChatView.channel(geohash.isNotEmpty ? geohash : channel));
  }

  /// Removes a channel (never `#nymchat`), switching to `#nymchat` if it was active; true if removed.
  bool removeChannel(String key) {
    final k = key.toLowerCase();
    if (k == kDefaultChannel) return false;
    final before = state.channels.length;
    state.channels.removeWhere((c) => c.key == k);
    state.pinnedChannels.remove(k);
    if (state.view.kind == ViewKind.channel &&
        state.view.id.toLowerCase() == k) {
      switchView(const ChatView.channel(kDefaultChannel));
    } else {
      _scheduleEmit();
    }
    return state.channels.length != before;
  }

  /// Toggles a channel's pinned state (no-op for `#nymchat`); returns the new state.
  bool togglePin(String key) {
    final k = key.toLowerCase();
    // #nymchat is always at the top; the PWA neither pins nor unpins it.
    if (k == kDefaultChannel) return state.pinnedChannels.contains(k);
    if (state.pinnedChannels.contains(k)) {
      state.pinnedChannels.remove(k);
      _scheduleEmit();
      return false;
    }
    state.pinnedChannels.add(k);
    _scheduleEmit();
    return true;
  }

  /// Hides a channel from the sidebar (never `#nymchat`); returns the new state.
  bool hideChannel(String key) {
    final k = key.toLowerCase();
    if (k == kDefaultChannel) return false;
    final added = state.hiddenChannels.add(k);
    if (added) {
      onContentFiltersChanged?.call();
      _scheduleEmit();
    }
    return added;
  }

  void unhideChannel(String key) {
    if (state.hiddenChannels.remove(key.toLowerCase())) {
      onContentFiltersChanged?.call();
      _scheduleEmit();
    }
  }

  /// Blocks a channel from discovery and the sidebar (never `#nymchat`), switching away if active.
  bool blockChannel(String key) {
    final k = key.toLowerCase();
    if (k == kDefaultChannel) return false;
    state.blockedChannels.add(k);
    state.channels.removeWhere((c) => c.key == k);
    state.unreadCounts.remove('#$k');
    state.unreadCounts.remove(k);
    onContentFiltersChanged?.call();
    // A block deliberately leaves the channel's favorite intact.
    if (state.view.kind == ViewKind.channel &&
        state.view.id.toLowerCase() == k) {
      switchView(const ChatView.channel(kDefaultChannel));
    } else {
      _scheduleEmit();
    }
    return true;
  }

  void unblockChannel(String key, {String geohash = ''}) {
    final k = key.toLowerCase();
    if (state.blockedChannels.remove(k)) {
      addChannel(geohash.isNotEmpty ? geohash : key, geohash: geohash);
      onContentFiltersChanged?.call();
    }
  }

  /// Hydrates channel sets from KV; [replace] replaces rather than unions them so remote unpins propagate.
  void hydrateChannelState({
    Set<String>? pinned,
    Set<String>? hidden,
    Set<String>? blocked,
    Map<String, int>? unreadCounts,
    Map<String, int>? lastActivity,
    List<ChannelEntry>? joinedChannels,
    bool replace = false,
  }) {
    if (replace) {
      if (pinned != null) {
        state.pinnedChannels
          ..clear()
          ..addAll(pinned);
      }
      if (hidden != null) {
        state.hiddenChannels
          ..clear()
          ..addAll(hidden);
      }
      if (blocked != null) {
        state.blockedChannels
          ..clear()
          ..addAll(blocked);
      }
    } else {
      if (pinned != null) state.pinnedChannels.addAll(pinned);
      if (hidden != null) state.hiddenChannels.addAll(hidden);
      if (blocked != null) state.blockedChannels.addAll(blocked);
    }
    if (unreadCounts != null) state.unreadCounts.addAll(unreadCounts);
    if (lastActivity != null) state.channelLastActivity.addAll(lastActivity);
    if (joinedChannels != null) {
      for (final c in joinedChannels) {
        if (state.blockedChannels.contains(c.key)) continue;
        if (!_hasChannel(c.key)) {
          _addChannelEntry(c);
        }
      }
      if (replace) _orderChannelsBy(joinedChannels);
    }
    if (blocked != null) {
      for (final k in state.blockedChannels) {
        state.channels.removeWhere((c) => c.key == k);
        state.unreadCounts.remove('#$k');
        state.unreadCounts.remove(k);
      }
      if (state.view.kind == ViewKind.channel &&
          state.blockedChannels.contains(state.view.id.toLowerCase())) {
        switchView(const ChatView.channel(kDefaultChannel));
      }
    }
    if (blocked != null || hidden != null) onContentFiltersChanged?.call();
    _scheduleEmit();
  }

  void hydrateMessages(String key, List<Message> msgs) {
    if (msgs.isEmpty) return;
    _hydrateMessagesInto(key, msgs);
    _scheduleEmit();
  }

  /// Boot hydration of all cached histories, seeding dedup ids and channel activity, with one emit at the end.
  void hydrateAllMessages(Map<String, List<Message>> byKey) {
    var changed = false;
    _channelNameMiss.clear();
    byKey.forEach((key, msgs) {
      if (key.isEmpty || msgs.isEmpty) return;
      // Re-key legacy-cased PM threads onto the canonical key so restored and live history share one thread.
      if (_hydrateMessagesInto(_canonicalPmStorageKey(key), msgs)) {
        changed = true;
      }
    });
    _recountChannelUnreads(byKey.keys);
    // Rebuild PM sidebar rows from hydrated threads; groups are skipped and closed PMs stay closed.
    for (final entry in state.messages.entries) {
      final msgs = entry.value;
      if (!entry.key.startsWith('pm-') || msgs.isEmpty) continue;
      if (msgs.any((m) => m.isGroup)) continue;
      String? peer;
      for (final m in msgs) {
        final p = m.conversationPubkey;
        if (p != null && p.isNotEmpty) {
          peer = p;
          break;
        }
      }
      if (peer == null) continue;
      // Canonical lowercase hex so the row matches exact routing and unread keys.
      if (_hex64AnyCaseRe.hasMatch(peer)) peer = peer.toLowerCase();
      if (_closedPMs.contains(peer)) continue;
      if (state.pmConversations.any((c) => c.pubkey == peer)) continue;
      final shown = state.lastVisibleMessage(msgs);
      if (shown == null) continue;
      final ts = shown.timestamp;
      Message? said;
      Message? newest;
      for (final m in msgs) {
        if (m.pubkey != peer || m.isOwn || m.author.isEmpty) continue;
        if (newest == null || m.createdAt >= newest.createdAt) newest = m;
        if (!_authorNamed(m)) continue;
        if (said == null || m.createdAt >= said.createdAt) said = m;
      }
      said ??= newest;
      final saidBase =
          said == null ? '' : stripPubkeySuffix(said.author).trim();
      final saidAt = said?.nameAt;
      final named = said != null &&
          saidBase.isNotEmpty &&
          (saidAt != null || !isPlaceholderNym(saidBase));
      if (named && !_nameTimes.containsKey(peer)) {
        _noteNameTime(peer, saidAt ?? said.createdAt,
            placeholder: isPlaceholderNym(saidBase));
        final display = getNymFromPubkey(saidBase, peer);
        final pk = peer;
        final u =
            _userFor(pk, () => User(pubkey: pk, nym: display));
        if (isPlaceholderNym(u.nym)) {
          nymIndex.renamed(state.users, pk, display);
          u.nym = display;
        }
      }
      if (!named) noteStoredChannelName(peer);
      final known = state.users[peer]?.nym;
      state.pmConversations.add(PMConversation(
        pubkey: peer,
        nym: named
            ? getNymFromPubkey(saidBase, peer)
            : (known != null && known.isNotEmpty)
                ? known
                : getNymFromPubkey('nym', peer),
        lastMessageTime: ts > 0 ? ts : DateTime.now().millisecondsSinceEpoch,
      ));
      onPMConversationAdded?.call(peer);
      changed = true;
    }
    if (changed) _scheduleEmit();
  }

  static final RegExp _meshPeerIdRe = RegExp(r'^[0-9a-f]{16}$');

  static bool _authorNamed(Message m) {
    final base = stripPubkeySuffix(m.author).trim();
    if (base.isEmpty || _meshPeerIdRe.hasMatch(base)) return false;
    return m.nameAt != null || !isPlaceholderNym(base);
  }

  /// Lowercases the peer id of a `pm-<pubkey>` key; other keys pass through.
  String _canonicalPmStorageKey(String key) {
    if (!key.startsWith('pm-')) return key;
    final id = key.substring(3);
    if (_hex64AnyCaseRe.hasMatch(id) && id != id.toLowerCase()) {
      return 'pm-${id.toLowerCase()}';
    }
    return key;
  }

  void _iosBotReply(Message m) {
    if (m.isOwn || !(m.isBot || m.pubkey == kNymbotPubkey)) return;
    m.content = iosBotBuyRewrite(m.content);
    final thinking = m.thinking;
    if (thinking != null) m.thinking = iosBotBuyRewrite(thinking);
  }

  /// Dedup-seeds, appends and re-sorts one key's cached messages; returns true if any landed; doesn't emit.
  bool _hydrateMessagesInto(String key, List<Message> msgs) {
    final list = state.messages.putIfAbsent(key, () => <Message>[]);
    var added = false;
    var healed = false;
    var lastTs = 0;
    final isChannelKey = !key.startsWith('pm-') && !key.startsWith('group-');
    final fresh = <Message>[];
    final rxKey = isChannelKey && _bitchatRxRowKey(key);
    final rxRows = <Message>[];
    final pmRxKey = key.startsWith('pm-');
    final pmRxRows = <Message>[];
    for (final m in msgs) {
      if (rxKey && BitchatReact.parse(m.content) != null) {
        rxRows.add(m);
        continue;
      }
      if (pmRxKey && !m.isOwn && BitchatReact.parse(m.content) != null) {
        pmRxRows.add(m);
        continue;
      }
      if (m.id.isNotEmpty && !_seenIds.add(m.id)) {
        if (_mergeCachedEdit(m)) healed = true;
        continue;
      }
      if (isChannelKey && !_claimCopy(m.pubkey, m.ms, m.content)) continue;
      _iosBotReply(m);
      _seedAuthorFromStore(m);
      if (m.isOwn &&
          !m.isGroup &&
          key.startsWith('pm-') &&
          m.deliveryStatus == DeliveryStatus.sending) {
        m.deliveryStatus = DeliveryStatus.failed;
      }
      m.seq = _nextIngestSeq();
      list.add(m);
      _indexMessage(key, m);
      if (_pendingEdits.isNotEmpty) fresh.add(m);
      added = true;
      if (m.timestamp > lastTs && !state.isMessageFiltered(m)) {
        lastTs = m.timestamp;
      }
    }
    if (added) list.sort(compareMessages);
    for (final m in rxRows) {
      _bitchatRxFromRow(key, m);
    }
    for (final m in pmRxRows) {
      final rx = BitchatReact.parse(m.content);
      if (rx == null || m.id.isEmpty) continue;
      takeBitchatReaction(
        id: 'dm:${m.id.toUpperCase()}',
        pubkey: m.pubkey,
        createdAt: m.createdAt,
        shortId: rx.shortId,
        emoji: rx.emoji,
        key: key,
        quiet: true,
      );
    }
    if (added && key.startsWith('pm-')) pruneForeignBotThreads(key);
    // Apply the live retention cap to hydrated channels too.
    if (isChannelKey) _capChannelHistory(list);
    // Only channel keys feed the sidebar recency sort.
    if (lastTs > 0 && isChannelKey) {
      if (lastTs > (state.channelLastActivity[key] ?? 0)) {
        state.channelLastActivity[key] = lastTs;
      }
    }
    for (final m in fresh) {
      if (_consumePendingEdit(id: m.id, nymMessageId: m.nymMessageId)) {
        healed = true;
      }
    }
    return added || healed;
  }

  final Map<String, List<Message>> _botThreadOrphans = <String, List<Message>>{};

  bool holdForeignBotThread(Message m) {
    final peer = m.conversationPubkey;
    if (peer == null) return false;
    final key =
        _canonicalPmStorageKey(m.conversationKey ?? PmLogic.pmStorageKey(peer));
    final list = state.messages[key] ?? const <Message>[];
    if (!botThreadForeign(m, list)) return false;
    _holdBotThreadOrphan(m);
    return true;
  }

  void _holdBotThreadOrphan(Message m) {
    final root = m.threadRoot;
    if (root == null || root.isEmpty) return;
    final held = _botThreadOrphans.putIfAbsent(root, () => <Message>[]);
    final nymId = m.nymMessageId;
    if (held.any((e) =>
        e.id == m.id ||
        (nymId != null && nymId.isNotEmpty && e.nymMessageId == nymId))) {
      return;
    }
    held.add(m);
    if (held.length > 50) held.removeRange(0, held.length - 50);
    if (_botThreadOrphans.length > 500) {
      _botThreadOrphans.remove(_botThreadOrphans.keys.first);
    }
  }

  int _adoptBotThreadOrphans(String key, List<Message> list, Message root) {
    if (root.threadRoot != null || _botThreadOrphans.isEmpty) return 0;
    final held = _botThreadOrphans.remove(threadKeyForMessage(root));
    if (held == null || held.isEmpty) return 0;
    var added = 0;
    for (final m in held) {
      final peer = m.conversationPubkey;
      if (peer == null) continue;
      final mine = _canonicalPmStorageKey(
          m.conversationKey ?? PmLogic.pmStorageKey(peer));
      if (mine != key) continue;
      if (list.any((e) => e.id == m.id)) continue;
      m.seq = _nextIngestSeq();
      _insertMessageSorted(key, list, m);
      added++;
    }
    if (added > 0) _scheduleEmit();
    return added;
  }

  int pruneForeignBotThreads(String key) {
    final list = state.messages[key];
    if (list == null || list.isEmpty) return 0;
    final drop = Set<Message>.identity();
    for (final m in list) {
      if (botThreadForeign(m, list)) drop.add(m);
    }
    if (drop.isEmpty) return 0;
    list.removeWhere(drop.contains);
    chatNavNoteEdit(list);
    return drop.length;
  }

  void hydrateProfiles(Map<String, UserProfile> profiles) {
    final touched = <String>[];
    var renamed = false;
    profiles.forEach((pubkey, hydrated) {
      final p = pinVerifiedBotMedia(pubkey, hydrated);
      touched.add(pubkey);
      final existing = state.users[pubkey];
      // Same name chain and cap as live kind-0 ingest.
      final resolvedName = _kind0NameFor(p, pubkey);
      if (existing != null) {
        if (existing.profile == null ||
            p.kind0Ts >= existing.profile!.kind0Ts ||
            _nameInFuture(existing.profile!.kind0Ts)) {
          existing.profile = p;
          if (resolvedName != null &&
              _nameWins(pubkey, p.kind0Ts,
                  kind0: true, placeholder: isPlaceholderNym(resolvedName))) {
            final next = getNymFromPubkey(resolvedName, pubkey);
            _noteNym(pubkey, existing.nym, next);
            if (existing.nym != next) renamed = true;
            existing.nym = next;
            _noteNameTime(pubkey, p.kind0Ts);
          }
        }
      } else {
        // The PWA never shows 'anon'.
        state.users[pubkey] = User(
          pubkey: pubkey,
          nym: getNymFromPubkey(resolvedName ?? 'nym', pubkey),
          profile: p,
        );
        nymIndex.put(state.users, pubkey);
        if (resolvedName != null) _noteNameTime(pubkey, p.kind0Ts);
      }
    });
    for (final pubkey in touched) {
      if (_rewriteStoredAuthors(pubkey)) renamed = true;
      if (_syncPmConversationNym(pubkey)) renamed = true;
    }
    // Restore the header nym from the cached self profile before a live kind-0 (which the no-op guard may skip).
    String? selfNym;
    if (state.selfPubkey.isNotEmpty) {
      final stored = state.users[state.selfPubkey]?.profile;
      final name =
          stored == null ? null : _kind0NameFor(stored, state.selfPubkey);
      if (name != null) {
        final resolved = getNymFromPubkey(name, state.selfPubkey);
        if (resolved != state.selfNym) selfNym = resolved;
      }
    }
    state = state.copyWith(selfNym: selfNym);
    if (renamed || selfNym != null) _scheduleEmit();
  }

  /// Hydrates cached reactions (`[[emoji,[[reactor,nym]]]]`) and recomputes tallies.
  void hydrateReactions(Map<String, List<dynamic>> entriesByMessage) {
    entriesByMessage.forEach((messageId, entries) {
      // Placeholder ids are session-local; restoring one would graft a reaction onto an unrelated message.
      if (messageId.startsWith('_optim_')) return;
      var dirty = _reactors.containsKey(messageId);
      final byEmoji = _reactors.putIfAbsent(messageId, () => {});
      for (final e in entries) {
        if (e is Map) _bitchatRxRestore(messageId, e);
        if (e is! List || e.length < 2) continue;
        final emoji = e[0].toString();
        final reactors = e[1];
        if (reactors is! List) continue;
        for (final r in reactors) {
          if (r is List && r.isNotEmpty) {
            final reactor = r[0].toString();
            if (_liveReactionPairs.contains('$messageId\n$emoji\n$reactor')) {
              dirty = true;
              continue;
            }
            byEmoji.putIfAbsent(emoji, () => {})[reactor] =
                r.length > 1 ? r[1].toString() : '';
          }
        }
      }
      if (byEmoji.isEmpty) _reactors.remove(messageId);
      if (dirty) _markReactionDirty(messageId);
      _recomputeReactionTally(messageId);
    });
    _scheduleEmit();
  }

  /// Snapshot of reactions in the CacheStore `entries` shape.
  Map<String, List<dynamic>> reactionEntriesSnapshot() {
    final out = <String, List<dynamic>>{};
    _reactors.forEach((messageId, byEmoji) {
      // Never persist placeholder-keyed reactions.
      if (messageId.startsWith('_optim_')) return;
      final entries = <dynamic>[];
      byEmoji.forEach((emoji, reactors) {
        entries.add([
          emoji,
          reactors.entries.map((e) => [e.key, e.value]).toList(),
        ]);
      });
      entries.addAll(_bitchatRxEntriesOf(messageId));
      if (entries.isNotEmpty) out[messageId] = entries;
    });
    _bitchatRx.forEach((messageId, _) {
      if (out.containsKey(messageId) || _reactors.containsKey(messageId)) return;
      final entries = _bitchatRxEntriesOf(messageId);
      if (entries.isNotEmpty) out[messageId] = entries;
    });
    return out;
  }

  /// Records channel activity so the sort floats it up.
  void touchChannelActivity(String storageKey, {int? ms}) {
    state.channelLastActivity[storageKey] =
        ms ?? DateTime.now().millisecondsSinceEpoch;
    _scheduleEmit();
  }

  void applyChannelActivity(
    Map<String, List<int>> activity,
    Map<String, int> last, {
    bool geohash = false,
    bool seedUnread = false,
  }) {
    if (activity.isEmpty && last.isEmpty) return;
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    var changed = false;

    // Stash geohash buckets for the globe heatmap, pruning blank or all-zero entries.
    if (geohash) {
      activity.forEach((rawKey, buckets) {
        final key = rawKey.toLowerCase();
        if (key.isEmpty || state.blockedChannels.contains(key)) return;
        final hasActivity = buckets.any((b) => b > 0);
        if (hasActivity) {
          state.geohashD1Activity[key] = List<int>.of(buckets);
        } else {
          state.geohashD1Activity.remove(key);
        }
      });
    }

    // Raise last activity to the newest D1 ts.
    last.forEach((rawKey, tsSec) {
      final key = rawKey.toLowerCase();
      if (key.isEmpty || tsSec <= 0) return;
      if (state.blockedChannels.contains(key)) return;
      final storageKey = '#$key';
      final tsMs = tsSec * 1000;
      if (tsMs > (state.channelLastActivity[storageKey] ?? 0) &&
          !_firstMsgCovers(storageKey, tsMs)) {
        state.channelLastActivity[storageKey] = tsMs;
        changed = true;
      }
    });

    // Add the most recently active unlisted channels, up to the discovery limit.
    final candidates = <({String key, int ts, int at})>[];
    activity.forEach((rawKey, buckets) {
      final key = rawKey.toLowerCase();
      if (key.isEmpty || key == kDefaultChannel) return;
      if (state.blockedChannels.contains(key) ||
          state.hiddenChannels.contains(key)) {
        return;
      }
      if (!_isSimpleChannelName(key)) return;
      if (state.hasBlockedKeyword(key)) return;
      if (_hasChannel(key)) return;
      final tsMs = state.channelLastActivity['#$key'] ??
          _approxLastFromBuckets(buckets, nowMs);
      if (tsMs <= 0 || _firstMsgCovers('#$key', tsMs)) return;
      candidates.add((key: key, ts: tsMs, at: candidates.length));
    });
    if (candidates.isNotEmpty) {
      candidates.sort(
          (a, b) => a.ts != b.ts ? b.ts.compareTo(a.ts) : a.at - b.at);
      for (final c in candidates.take(_kDiscoverSidebarLimit)) {
        // Geohash discovery registers geohash channels; named discovery plain names.
        addChannel(c.key, geohash: geohash ? c.key : '');
        _discoveredChannels.add(c.key);
        if ((state.channelLastActivity['#${c.key}'] ?? 0) < c.ts) {
          state.channelLastActivity['#${c.key}'] = c.ts;
        }
        changed = true;
      }
    }

    if (seedUnread) {
      activity.forEach((rawKey, _) {
        final key = rawKey.toLowerCase();
        if (key.isEmpty) return;
        final storageKey = '#$key';
        if (state.view.kind == ViewKind.channel &&
            state.view.storageKey == storageKey) {
          return;
        }
        if (state.blockedChannels.contains(key) ||
            state.hiddenChannels.contains(key)) {
          return;
        }
        if (!_hasChannel(key)) return;
        if (_setChannelUnread(storageKey)) changed = true;
      });
    }

    if (changed) _scheduleEmit();
  }

  /// Max never-opened channels one discovery pass adds to the sidebar.
  static const int _kDiscoverSidebarLimit = 30;

  /// True when [name] is a single run of letters/digits.
  static bool _isSimpleChannelName(String name) => isChannelName(name);

  /// Approximates last activity from each bucket's older edge so it never outranks a known value; 0 if empty.
  static int _approxLastFromBuckets(List<int> buckets, int nowMs) {
    for (var h = 0; h < buckets.length; h++) {
      if (buckets[h] > 0) return nowMs - (h + 1) * 3600 * 1000;
    }
    return 0;
  }

  /// Appends a local echo of our message to the current view; PM/group sends pass [nymMessageId] for receipts.
  Message? sendLocal(String text,
      {String? nymMessageId,
      String? pubkeyOverride,
      String? authorOverride,
      Map<String, dynamic>? fileOffer,
      String? threadRoot,
      ChatView? viewOverride,
      bool own = true,
      bool sending = false}) {
    final trimmed = text.trim();
    if (trimmed.isEmpty) return null;
    final view = viewOverride ?? state.view;
    final list = state.messages.putIfAbsent(view.storageKey, () => <Message>[]);
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    final nowSec = nowMs ~/ 1000;
    final pubkey = pubkeyOverride ?? state.selfPubkey;
    final author = authorOverride ?? state.selfNym;

    final m = Message(
      id: '_optim_${_sessionNonce}_${_nextLocalSeq().toRadixString(36)}',
      pubkey: pubkey,
      author: author,
      content: trimmed,
      createdAt: nowSec,
      ms: nowMs,
      seq: _localSeq,
      isOwn: own,
      isPM: view.kind == ViewKind.pm,
      isGroup: view.kind == ViewKind.group,
      groupId: view.kind == ViewKind.group ? view.id : null,
      channel: view.kind == ViewKind.channel ? view.id : null,
      conversationKey: view.kind != ViewKind.channel ? view.storageKey : null,
      conversationPubkey: view.kind == ViewKind.pm ? view.id : null,
      nymMessageId: nymMessageId,
      threadRoot: threadRoot,
      deliveryStatus: own && !sending ? DeliveryStatus.sent : DeliveryStatus.sending,
      senderVerified: true,
      isFileOffer: fileOffer != null,
      fileOffer: fileOffer,
    );
    if (view.kind != ViewKind.channel && absorbLiveHook?.call(m, list) == true) {
      if (nymMessageId != null) _noteNymId(m, nymMessageId);
      _scheduleEmit();
      return m;
    }
    m.foreignKey = pubkeyOverride != null && pubkeyOverride != state.selfPubkey;
    list.add(m);
    m.optimistic = true;
    if (!own) {
      _scheduleEmit();
      return m;
    }
    // Index PM/group echoes by nymMessageId so ephemeral receipts can find them; channels index via [replaceOptimistic].
    if (view.kind != ViewKind.channel) _indexMessage(view.storageKey, m);
    if (nymMessageId != null) _noteNymId(m, nymMessageId);

    // Own-message local-hide notices; the message is still sent, and file offers are exempt.
    if (fileOffer == null) {
      final keywordHit = state.hasBlockedKeyword(trimmed);
      if (keywordHit || state.blockedUsers.contains(pubkey)) {
        // Keyword/block hit: hidden locally, with a line explaining it was still sent.
        final reason = keywordHit
            ? tr('matched one of your blocked keywords')
            : tr('matched a block rule');
        showToast(tr(
            'Your message {reason} and was hidden locally. It was still sent.',
            {'reason': reason}));
      } else if (state.clientGatesActive &&
          SpamFilter.isSpamMessage(trimmed,
              enabled: appSpamFilterEnabled,
              aggressive: appSpamFilterAggressive)) {
        // Own heuristic spam isn't hidden from us; a self-only line offers "Report false positive".
        addSystemMessageWithAction(
          tr('Your message was flagged by the spam filter and not shown to '
              'anyone but yourself.'),
          SystemAction(
            kind: SystemActionKind.reportSpamFalsePositive,
            label: tr('Report false positive'),
            payload: trimmed,
          ),
        );
      }
    }

    // Bump the conversation's sort key on send so it jumps to the top immediately.
    if (view.kind == ViewKind.pm) {
      for (final conv in state.pmConversations) {
        if (conv.pubkey == view.id) {
          if (m.timestamp > conv.lastMessageTime) {
            conv.lastMessageTime = m.timestamp;
          }
          break;
        }
      }
    } else if (view.kind == ViewKind.group) {
      final g = groupById(view.id);
      if (g != null && m.timestamp > g.lastMessageTime) {
        g.lastMessageTime = m.timestamp;
      }
    }

    _scheduleEmit();
    return m;
  }

  bool adoptOwnSendId(String nymMessageId, String realId) {
    if (nymMessageId.isEmpty) return false;
    final m = _msgByAnyId[nymMessageId];
    final key = _convKeyByAnyId[nymMessageId];
    if (m == null || key == null || m.nymMessageId != nymMessageId) {
      return false;
    }
    if (!_reconcileOwnSend(key, m, realId)) return false;
    _scheduleEmit();
    return true;
  }

  bool _reconcileOwnSend(String key, Message m, String realId) {
    if (realId.isEmpty || realId.startsWith('_optim_')) return false;
    if (!m.isOwn || m.foreignKey || m.anonLane) return false;
    if (!m.optimistic && !m.id.startsWith('_optim_')) return false;
    if (!m.isPM && !m.isGroup) return false;
    final list = state.messages[key];
    if (list == null || !list.any((e) => identical(e, m))) return false;
    _seenIds.add(realId);
    _unindexMessage(m);
    final placeholderId = m.id;
    m.id = realId;
    m.optimistic = false;
    chatNavNoteEdit(list);
    _indexMessage(key, m);
    _migrateReactionKey(placeholderId, realId);
    onPmMessageIngested?.call(key);
    return true;
  }

  /// Rewrites an optimistic channel echo to its signed event and registers [realId] so the relay echo dedups.
  void replaceOptimistic(
    String optimisticId,
    String realId, {
    int? realCreatedAt,
    int? realMs,
    int? powTarget,
  }) {
    if (realId.isEmpty) return;
    // Register the real id first so a racing relay echo can't slip a second copy through.
    final alreadySeen = !_seenIds.add(realId);
    for (final entry in state.messages.entries) {
      final key = entry.key;
      final list = entry.value;
      final idx = list.indexWhere((m) => m.id == optimisticId);
      if (idx < 0) continue;
      final m = list[idx];
      if (realMs != null && realMs > 0) _claimCopy(m.pubkey, realMs, m.content);
      // A relay echo already landed, so drop the placeholder.
      final landed = list.where((x) => x.id == realId && !identical(x, m));
      if (alreadySeen && landed.isNotEmpty) {
        _unindexMessage(m);
        list.removeAt(idx);
        chatNavNoteEdit(list);
        // Also collapse any stale failed twin, keeping the row that landed.
        _dropFailedOptimisticTwins(list, m.content, landed.first);
        _scheduleEmit();
        return;
      }
      final oldCreated = m.createdAt;
      // The placeholder was never indexed, so re-index under the real id.
      _unindexMessage(m);
      final placeholderId = m.id;
      m.id = realId;
      chatNavNoteEdit(list);
      if (realCreatedAt != null && realCreatedAt > 0) {
        m.createdAt = realCreatedAt;
        m.timestamp = realCreatedAt * 1000;
      }
      if (realMs != null && realMs > 0) m.ms = realMs;
      if (powTarget != null) m.powTarget = powTarget;
      m.optimistic = false;
      _indexMessage(key, m);
      // Carry over reactions filed under the placeholder id.
      _migrateReactionKey(placeholderId, m.id);
      // Collapse stale failed placeholders of the same content (the common ordering).
      _dropFailedOptimisticTwins(list, m.content, m);
      if (oldCreated != m.createdAt) list.sort(compareMessages);
      _scheduleEmit();
      return;
    }
    // Placeholder gone; the registered real id still prevents a duplicate echo.
    _scheduleEmit();
  }

  final Map<String, String> _sendAsEchoes = {};

  void awaitSendAsEcho(String placeholderId, String realId) {
    if (realId.isEmpty) return;
    if (_seenIds.contains(realId)) {
      _dropPlaceholder(placeholderId);
      return;
    }
    _sendAsEchoes[realId] = placeholderId;
    for (final list in state.messages.values) {
      final idx = list.indexWhere((m) => m.id == placeholderId);
      if (idx < 0) continue;
      list[idx].deliveryStatus = DeliveryStatus.sent;
      _scheduleEmit();
      return;
    }
  }

  void markSendAsPending(String placeholderId) {
    for (final list in state.messages.values) {
      final idx = list.indexWhere((m) => m.id == placeholderId);
      if (idx < 0) continue;
      list[idx].deliveryStatus = DeliveryStatus.sending;
      _scheduleEmit();
      return;
    }
  }

  void dropSendAsPlaceholder(String placeholderId) {
    _sendAsEchoes.removeWhere((_, v) => v == placeholderId);
    _dropPlaceholder(placeholderId);
  }

  void _dropPlaceholder(String placeholderId) {
    for (final list in state.messages.values) {
      final idx = list.indexWhere((m) => m.id == placeholderId);
      if (idx < 0) continue;
      list.removeAt(idx);
      chatNavNoteEdit(list);
      _scheduleEmit();
      return;
    }
  }

  Message? _ownByNymId(String nymMessageId) {
    for (final list in state.messages.values) {
      for (var i = list.length - 1; i >= 0; i--) {
        final m = list[i];
        if (m.isOwn && m.nymMessageId == nymMessageId) return m;
      }
    }
    return null;
  }

  DeliveryStatus? ownSendStatus(String nymMessageId) =>
      _ownByNymId(nymMessageId)?.deliveryStatus;

  void markOwnSendState(String nymMessageId, DeliveryStatus to) {
    final m = _ownByNymId(nymMessageId);
    if (m == null) return;
    final from = m.deliveryStatus;
    final ok = switch (to) {
      DeliveryStatus.sent =>
        from == DeliveryStatus.sending || from == DeliveryStatus.failed,
      DeliveryStatus.failed => from == DeliveryStatus.sending,
      DeliveryStatus.sending => from == DeliveryStatus.failed,
      _ => false,
    };
    if (!ok) return;
    m.deliveryStatus = to;
    final key = _convKeyByAnyId[nymMessageId];
    if (key != null) onPmMessageIngested?.call(key);
    _scheduleEmit();
  }

  bool ownSendingWith(String storageKey, String content, {String? threadRoot}) {
    final list = state.messages[storageKey];
    if (list == null) return false;
    final root = threadRoot ?? '';
    for (var i = list.length - 1; i >= 0 && i >= list.length - 50; i--) {
      final m = list[i];
      if (m.isOwn &&
          !m.isHistorical &&
          m.deliveryStatus == DeliveryStatus.sending &&
          m.content == content &&
          (m.threadRoot ?? '') == root) {
        return true;
      }
    }
    return false;
  }

  void markOwnSendTaken(String id) {
    for (final list in state.messages.values) {
      final idx = list.indexWhere((m) => m.id == id);
      if (idx < 0) continue;
      if (list[idx].deliveryStatus != DeliveryStatus.failed) return;
      list[idx].deliveryStatus = DeliveryStatus.sent;
      _scheduleEmit();
      return;
    }
  }

  /// Flips an optimistic channel echo to failed after the publish threw; no-op if gone.
  void markOptimisticFailed(String optimisticId) {
    for (final list in state.messages.values) {
      final idx = list.indexWhere((m) => m.id == optimisticId);
      if (idx < 0) continue;
      list[idx].deliveryStatus = DeliveryStatus.failed;
      _scheduleEmit();
      return;
    }
  }

  /// Upgrades the on-screen echo's PQ root verdict once known; never downgrades a definite legacy verdict.
  List<String> pqPendingIds(String pubkey) {
    final out = <String>[];
    for (final list in state.messages.values) {
      for (final m in list) {
        if (!m.pqPending || m.isOwn || m.pubkey != pubkey) continue;
        final id = m.nymMessageId;
        if (id != null && id.isNotEmpty && !out.contains(id)) out.add(id);
      }
    }
    return out;
  }

  List<String> owedPqSenders() {
    final out = <String>{};
    for (final list in state.messages.values) {
      for (final m in list) {
        if (m.pqPending &&
            !m.isOwn &&
            m.pubkey.isNotEmpty &&
            !state.blockedUsers.contains(m.pubkey)) {
          out.add(m.pubkey);
        }
      }
    }
    return out.toList();
  }

  void settlePqPending(String nymMessageId, bool root) {
    var touched = false;
    state.messages.forEach((key, list) {
      for (final m in list) {
        if (m.nymMessageId != nymMessageId || !m.pqPending) continue;
        m.pqPending = false;
        if (root) m.pqRoot = true;
        onPmMessageIngested?.call(key);
        touched = true;
      }
    });
    if (touched) _scheduleEmit();
  }

  void markMessagePqRoot(String nymMessageId) {
    for (final e in state.messages.entries) {
      final list = e.value;
      final idx = list.indexWhere((m) => m.nymMessageId == nymMessageId);
      if (idx < 0) continue;
      if (list[idx].pqRoot) return;
      list[idx].pqRoot = true;
      onPmMessageIngested?.call(e.key);
      _scheduleEmit();
      return;
    }
  }

  void markOwnMessageRoute(String nymMessageId, {required bool viaMesh}) {
    for (final list in state.messages.values) {
      final idx = list.indexWhere((m) =>
          m.isOwn && (m.nymMessageId == nymMessageId || m.id == nymMessageId));
      if (idx < 0) continue;
      if (list[idx].viaMesh == viaMesh) return;
      list[idx].viaMesh = viaMesh;
      _scheduleEmit();
      return;
    }
  }

  void setOwnBitchatMessageId(String nymMessageId, String bitchatMessageId) {
    if (nymMessageId.isEmpty || bitchatMessageId.isEmpty) return;
    for (final entry in state.messages.entries) {
      final idx = entry.value
          .indexWhere((m) => m.isOwn && m.nymMessageId == nymMessageId);
      if (idx < 0) continue;
      final m = entry.value[idx];
      m.bitchatMessageId = bitchatMessageId;
      _indexMessage(entry.key, m);
      return;
    }
  }

  void markOwnRumorId(String nymMessageId, String rumorId) {
    for (final list in state.messages.values) {
      final idx =
          list.indexWhere((m) => m.isOwn && m.nymMessageId == nymMessageId);
      if (idx < 0) continue;
      list[idx].rumorId = rumorId;
      return;
    }
  }

  int upgradeOwnPq(String storageKey, Set<String> nymMessageIds,
      {required bool root}) {
    final list = state.messages[storageKey];
    if (list == null || nymMessageIds.isEmpty) return 0;
    var n = 0;
    for (final m in list) {
      if (!m.isOwn || m.pqEncrypted) continue;
      final id = m.nymMessageId;
      if (id == null || !nymMessageIds.contains(id)) continue;
      m.pqEncrypted = true;
      m.pqRoot = root && !m.anonLane;
      n++;
    }
    if (n > 0) {
      onPmMessageIngested?.call(storageKey);
      _scheduleEmit();
    }
    return n;
  }

  void markOwnMessagePq(String nymMessageId,
      {bool? pqEncrypted, bool? pqRoot, ({int pq, int total})? coverage}) {
    for (final list in state.messages.values) {
      final idx =
          list.indexWhere((m) => m.isOwn && m.nymMessageId == nymMessageId);
      if (idx < 0) continue;
      if (pqEncrypted != null) list[idx].pqEncrypted = pqEncrypted;
      if (pqRoot != null) list[idx].pqRoot = pqRoot;
      if (coverage != null) list[idx].pqCoverage = coverage;
      _scheduleEmit();
      return;
    }
  }

  /// Injects a system/action pill into [storageKey] or the active view.
  void addSystemMessage(String content,
      {bool action = false,
      String? storageKey,
      List<String> people = const [],
      List<String> names = const [],
      int? createdAtMs,
      String? id}) {
    if (content.isEmpty) return;
    final key = storageKey ?? state.view.storageKey;
    final list = state.messages.putIfAbsent(key, () => <Message>[]);
    if (id != null && list.any((m) => m.id == id)) return;
    final ms = createdAtMs ?? DateTime.now().millisecondsSinceEpoch;
    final row = Message.system(content,
        action: action, createdAtMs: ms, people: people, names: names, id: id)
      ..seq = _nextLocalSeq();
    final at = createdAtMs == null
        ? -1
        : list.indexWhere((m) => m.timestamp > ms);
    if (at < 0) {
      list.add(row);
    } else {
      list.insert(at, row);
    }
    _scheduleEmit();
  }

  /// Like [addSystemMessage] but with an inline [SystemAction] button.
  void addSystemMessageWithAction(String content, SystemAction action,
      {String? storageKey}) {
    if (content.isEmpty) return;
    final key = storageKey ?? state.view.storageKey;
    final list = state.messages.putIfAbsent(key, () => <Message>[]);
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    list.add(Message.systemWithAction(content, action, createdAtMs: nowMs)
      ..seq = _nextLocalSeq());
    _scheduleEmit();
  }
}

final appStateProvider =
    StateNotifierProvider<AppStateNotifier, AppState>((ref) {
  return AppStateNotifier();
});

final currentViewProvider = Provider<ChatView>((ref) {
  return ref.watch(appStateProvider).view;
});

final channelsProvider = Provider<List<ChannelEntry>>((ref) {
  return ref.watch(appStateProvider).channels;
});

final pmListProvider = Provider<List<PMConversation>>((ref) {
  final s = ref.watch(appStateProvider);
  final pms = [
    for (final c in s.pmConversations)
      if (c.pubkey == s.selfPubkey || !s.isPersonHidden(c.pubkey)) c,
  ];
  pms.sort((a, b) => b.lastMessageTime - a.lastMessageTime);
  return pms;
});

/// Returns a fresh view each emit because groups mutate in place and identity-only watchers must still rebuild.
final groupsProvider = Provider<List<Group>>((ref) {
  return UnmodifiableListView(ref.watch(appStateProvider).groups);
});

class RelayStatusNotifier extends StateNotifier<RelayStatus> {
  RelayStatusNotifier(super.state);

  void set(RelayStatus next) {
    if (next != state) state = next;
  }
}

final relayStatusProvider =
    StateNotifierProvider<RelayStatusNotifier, RelayStatus>((ref) {
  final ticks = ref.watch(appStateProvider.notifier).relayTicks;
  RelayStatus read() {
    final s = ref.read(appStateProvider);
    return RelayStatus(connected: s.connectedRelays, poolLinked: s.poolLinked);
  }

  final relay = RelayStatusNotifier(read());
  void sync() => relay.set(read());
  ticks.addListener(sync);
  ref.onDispose(() => ticks.removeListener(sync));
  ref.listen(
      appStateProvider.select((s) => (s.connectedRelays, s.poolLinked)),
      (_, _) => sync());
  return relay;
});

class UserFilterVerdicts {
  final Map<String, ({String nym, bool keyword})> _byPubkey = {};
  Set<String> _keywords = const <String>{};

  @visibleForTesting
  int keywordChecks = 0;

  void sync(Set<String> keywords, int users) {
    if (keywords.length == _keywords.length &&
        _keywords.containsAll(keywords) &&
        _byPubkey.length <= users * 2 + 64) {
      return;
    }
    _byPubkey.clear();
    _keywords = Set<String>.of(keywords);
  }

  ({String nym, bool keyword}) _entry(String pubkey, String nym) {
    final seen = _byPubkey[pubkey];
    if (seen != null && seen.nym == nym) return seen;
    keywordChecks++;
    final fresh = (
      nym: nym,
      keyword: ContentFilter.keywordHit(_keywords, '', nym),
    );
    _byPubkey[pubkey] = fresh;
    return fresh;
  }

  bool keywordHit(String pubkey, String nym) => _entry(pubkey, nym).keyword;
}

/// Users by pubkey, minus blocked users and keyword-matched nyms.
final usersProvider = Provider<Map<String, User>>((ref) {
  ref.watch(appStateProvider.select((s) => (
        s.usersRev,
        identityHashCode(s.users),
        s.selfPubkey,
      )));
  final s = ref.read(appStateProvider);
  final notifier = ref.read(appStateProvider.notifier);
  final index = notifier.nymIndex;
  if (s.blockedUsers.isEmpty && s.blockedKeywords.isEmpty) {
    return UsersView(s.users, index, s.users);
  }
  final verdicts = notifier.userVerdicts
    ..sync(s.blockedKeywords, s.users.length);
  final out = <String, User>{};
  s.users.forEach((pubkey, user) {
    if (pubkey == s.selfPubkey) {
      out[pubkey] = user;
      return;
    }
    if (s.blockedUsers.contains(pubkey)) return;
    if (verdicts.keywordHit(pubkey, user.nym)) return;
    out[pubkey] = user;
  });
  return UsersView(out, index, s.users);
});

final nymsListUsersProvider = Provider<Map<String, User>>((ref) {
  final users = ref.watch(usersProvider);
  ref.watch(appStateProvider.select((s) => (s.usersRev, s.selfPubkey)));
  final s = ref.read(appStateProvider);
  return {
    for (final e in users.entries)
      if (e.key == s.selfPubkey || !s.isPersonHidden(e.key, e.value.nym))
        e.key: e.value,
  };
});

@visibleForTesting
int debugVisibleMessagesRuns = 0;

/// Filtered, ordered messages for [storageKey], shared by the single view and every column.
List<Message> visibleMessagesFor(AppState s, String storageKey) {
  debugVisibleMessagesRuns++;
  if (storageKey.startsWith('#') && s.isChannelBlockedKey(storageKey)) {
    return <Message>[];
  }
  final list = s.messages[storageKey] ?? const <Message>[];
  final canFilter = _canFilter(s);
  final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
  final roots = appThreadsEnabled && list.any((m) => m.threadRoot != null)
      ? channelThreadRootIds(s, list,
          canFilter: canFilter, nowSec: nowSec, storageKey: storageKey)
      : null;
  final visible = [
    for (final m in list)
      if (channelMessageShown(s, m, list,
          canFilter: canFilter, nowSec: nowSec, rootIds: roots))
        m,
  ];
  visible.sort(compareMessages);
  return visible;
}

class VisibleMessagesMemo {
  Object? _key;
  List<Message> _shown = const <Message>[];

  List<Message> of(AppState s, String storageKey) {
    final source = s.messages[storageKey];
    final key = (
      s,
      storageKey,
      source,
      source?.length ?? -1,
      DateTime.now().millisecondsSinceEpoch ~/ 1000,
      appThreadsEnabled,
      appSpamFilterEnabled,
      appSpamFilterAggressive,
      nymVouchSpamGateEnabled,
      ServerQuiet.keys,
      FilterPacks.revision,
      AppState._visibilityRev,
    );
    if (key == _key) return _shown;
    final shown = visibleMessagesFor(s, storageKey);
    _key = key;
    _shown = shown;
    return shown;
  }
}

Set<String> channelThreadRootIds(AppState s, List<Message> list,
        {required bool canFilter, required int nowSec, String? storageKey}) =>
    <String>{
      for (final m in list)
        if (m.threadRoot == null &&
            threadRootShown(s, m, canFilter: canFilter, nowSec: nowSec))
          threadKeyForMessage(m),
      if (storageKey != null && storageKey.startsWith('#'))
        for (final p in s.polls.values)
          if (PollMessage.inChat(p, storageKey) && !s.isPollHidden(p)) p.id,
    }..remove('');

bool threadRootShown(AppState s, Message root,
    {required bool canFilter, required int nowSec}) {
  if (canFilter && s.isMessageFiltered(root)) return false;
  return root.expiresAt == null || !chatToolsHidden(root, nowSec);
}

bool threadRootLoaded(AppState s, String storageKey, String root) =>
    root.isNotEmpty && threadRootMessage(s, storageKey, root) != null;

bool typingShownIn(
    AppState s, String typingKey, String storageKey, String? viewRoot) {
  final root = s.typingThread[typingKey];
  final rootMsg = root == null || root.isEmpty
      ? null
      : threadRootMessage(s, storageKey, root);
  final placed = root == null ||
      root.isEmpty ||
      !appThreadsEnabled ||
      (rootMsg != null &&
          threadRootShown(s, rootMsg,
              canFilter: _canFilter(s),
              nowSec: DateTime.now().millisecondsSinceEpoch ~/ 1000));
  return TypingThread.shownIn(root, viewRoot,
      threadsOn: appThreadsEnabled, rootLocal: placed);
}

bool channelMessageShown(AppState s, Message m, List<Message> list,
    {required bool canFilter, required int nowSec, Set<String>? rootIds}) {
  if (canFilter && s.isMessageFiltered(m)) return false;
  if (m.expiresAt != null && chatToolsHidden(m, nowSec)) return false;
  final root = m.threadRoot;
  if (root == null) return true;
  if (appThreadsEnabled && rootIds != null && rootIds.contains(root)) {
    return false;
  }
  return !botThreadForeign(m, list);
}

bool channelFilterActive(AppState s) => _canFilter(s);

bool _canFilter(AppState s) =>
    appSpamFilterEnabled ||
    s.autoMutedUsers.isNotEmpty ||
    s.autoMuteHeld.isNotEmpty ||
    ServerQuiet.keys.isNotEmpty ||
    s.contentFiltersActive;

bool plainlyVisible(AppState s, Message m) {
  if (m.expiresAt != null || m.threadRoot != null) return false;
  return !_canFilter(s) || !s.isMessageFiltered(m);
}

bool replyVisibleAlone(AppState s, Message m, bool rootLocal) {
  if (_canFilter(s) && s.isMessageFiltered(m)) return false;
  final root = m.threadRoot;
  if (root == null || root.isEmpty) return true;
  final held = rootLocal ||
      (!m.isPM && !m.isGroup && s.pollMessage(root) != null);
  if (appThreadsEnabled && held) return false;
  final peer = m.conversationPubkey;
  final bot = m.isPM &&
      !m.isGroup &&
      peer != null &&
      peer.toLowerCase() == kNymbotPubkey;
  return !bot || rootLocal;
}

/// The id a thread reply points at: nymMessageId for PM/group, event id for channels.
String threadKeyForMessage(Message m) =>
    (m.isPM || m.isGroup) ? (m.nymMessageId ?? m.id) : m.id;

bool botThreadForeign(Message m, List<Message> list) {
  if (!m.isPM || m.isGroup) return false;
  final root = m.threadRoot;
  if (root == null || root.isEmpty) return false;
  final peer = m.conversationPubkey;
  if (peer == null || peer.toLowerCase() != kNymbotPubkey) return false;
  for (final e in list) {
    if (identical(e, m)) continue;
    if (e.threadRoot == null && threadKeyForMessage(e) == root) return false;
  }
  return true;
}

/// Raw reply counts per thread root for one conversation.
Map<String, int> threadReplyCounts(AppState s, String storageKey) {
  if (!appThreadsEnabled) return const {};
  final list = s.messages[storageKey];
  if (list == null || list.isEmpty) return const {};
  final counts = <String, int>{};
  for (final m in list) {
    final root = m.threadRoot;
    if (root == null || root.isEmpty) continue;
    if (s.isMessageFiltered(m)) continue;
    counts[root] = (counts[root] ?? 0) + 1;
  }
  return counts;
}

List<Message> threadRepliesFor(AppState s, String storageKey, String rootId) {
  final list = s.messages[storageKey] ?? const <Message>[];
  final replies = list
      .where((m) => m.threadRoot == rootId && !s.isMessageFiltered(m))
      .toList()
    ..sort(compareMessages);
  return replies;
}

/// The open thread, identified by its conversation [view] and root thread key [rootId].
class ActiveThread {
  const ActiveThread({required this.view, required this.rootId});
  final ChatView view;
  final String rootId;

  @override
  bool operator ==(Object other) =>
      other is ActiveThread && other.view == view && other.rootId == rootId;

  @override
  int get hashCode => Object.hash(view, rootId);
}

final activeThreadProvider = StateProvider<ActiveThread?>((ref) => null);

class ThreadLand {
  const ThreadLand(this.thread, this.id);
  final ActiveThread thread;
  final String id;
}

final threadLandProvider = StateProvider<ThreadLand?>((ref) => null);

final columnThreadsProvider = StateProvider<Map<String, ActiveThread>>((ref) {
  ref.watch(settingsProvider.select((s) => (s.useColumns, s.threadsEnabled)));
  return const {};
});

({Map<String, ActiveThread> parked, ActiveThread? active})? columnThreadSwap(
    Map<String, ActiveThread> parked,
    ActiveThread? at,
    ChatView next,
    bool Function(String storageKey) holds) {
  if (at != null && at.view == next) return null;
  final back = parked[next.storageKey];
  if (at == null && back == null) return null;
  final map = {...parked}..remove(next.storageKey);
  if (at != null && holds(at.view.storageKey)) map[at.view.storageKey] = at;
  return (parked: map, active: back != null && back.view == next ? back : null);
}

/// A thread root needs a real shared id and must not itself be a reply.
bool threadEligibleRoot(Message m) {
  if (m.threadRoot != null || m.isSystemRow || m.isMeAction) return false;
  if (m.isPM || m.isGroup) return (m.nymMessageId ?? '').isNotEmpty;
  return m.id.length == 64 && !m.id.startsWith('_optim_');
}

final threadCountsProvider =
    Provider.family<Map<String, int>, String>((ref, storageKey) {
  ref.watch(appStateProvider.select((s) => s.viewRevOf(storageKey)));
  final next = threadReplyCounts(ref.read(appStateProvider), storageKey);
  final memo = _threadCountsMemo[ref.read(appStateProvider.notifier)] ??=
      <String, Map<String, int>>{};
  final prev = memo[storageKey];
  if (prev != null && _sameCounts(prev, next)) return prev;
  memo[storageKey] = next;
  return next;
});

final Expando<Map<String, Map<String, int>>> _threadCountsMemo = Expando();

bool _sameCounts(Map<String, int> a, Map<String, int> b) {
  if (a.length != b.length) return false;
  for (final e in a.entries) {
    if (b[e.key] != e.value) return false;
  }
  return true;
}

Message? threadRootMessage(AppState s, String storageKey, String rootId) {
  final list = s.messages[storageKey] ?? const <Message>[];
  for (final m in list) {
    if (m.threadRoot == null && threadKeyForMessage(m) == rootId) return m;
  }
  return s.pollInChat(storageKey, rootId);
}

/// True when [threadRoot]'s reply is collapsed behind a thread that isn't open, so it was never on screen.
bool threadReplyHidden({
  required AppState state,
  required ActiveThread? openThread,
  required String storageKey,
  required String? threadRoot,
}) {
  if (!appThreadsEnabled) return false;
  if (threadRoot == null || threadRoot.isEmpty || storageKey.isEmpty) {
    return false;
  }
  final root = threadRootMessage(state, storageKey, threadRoot);
  if (root == null ||
      !threadRootShown(state, root,
          canFilter: _canFilter(state),
          nowSec: DateTime.now().millisecondsSinceEpoch ~/ 1000)) {
    return false;
  }
  return !NotifyView.threadOpen(
    NotifyViewState(
      thread: openThread == null
          ? null
          : NotifyThread(
              key: openThread.view.storageKey, root: openThread.rootId),
    ),
    NotifyEvent(key: storageKey, root: threadRoot),
  );
}

bool threadJoinedByMe({
  required AppState state,
  required String storageKey,
  required String? threadRoot,
  String? excludeId,
}) {
  if (!appThreadsEnabled) return false;
  if (threadRoot == null || threadRoot.isEmpty || storageKey.isEmpty) {
    return false;
  }
  final list = state.messages[storageKey] ?? const <Message>[];
  for (final m in list) {
    if (m.threadRoot != threadRoot || !m.isOwn) continue;
    if (excludeId != null && m.id == excludeId) continue;
    return true;
  }
  return false;
}

String notifyRootFor(AppState state, String storageKey, String? threadRoot) {
  if (!appThreadsEnabled) return '';
  if (threadRoot == null || threadRoot.isEmpty || storageKey.isEmpty) {
    return '';
  }
  final root = threadRootMessage(state, storageKey, threadRoot);
  return root == null ||
          !threadRootShown(state, root,
              canFilter: _canFilter(state),
              nowSec: DateTime.now().millisecondsSinceEpoch ~/ 1000)
      ? ''
      : threadRoot;
}

/// True when the thread's root is the user's own message, so replies notify like a mention.
bool threadRootIsOwn({
  required AppState state,
  required String storageKey,
  required String? threadRoot,
}) {
  if (!appThreadsEnabled) return false;
  if (threadRoot == null || threadRoot.isEmpty || storageKey.isEmpty) {
    return false;
  }
  return threadRootMessage(state, storageKey, threadRoot)?.isOwn ?? false;
}

/// Whether [threadRoot] marks a thread reply, handing its notification to the thread rules.
bool isThreadReplyMarker(String? threadRoot) =>
    appThreadsEnabled && threadRoot != null && threadRoot.isNotEmpty;

/// Ordered messages for the active view, via [visibleMessagesFor].
final messagesForCurrentViewProvider = Provider<List<Message>>((ref) {
  ref.watch(appStateProvider.select(
      (s) => (s.view.storageKey, s.viewRevOf(s.view.storageKey))));
  final s = ref.read(appStateProvider);
  return visibleMessagesFor(s, s.view.storageKey);
});

/// Id of the message showing its scroll-flash highlight, or null.
class FlashedMessageNotifier extends StateNotifier<String?> {
  FlashedMessageNotifier() : super(null);

  /// The PWA clears the class after 1.6s.
  static const Duration _flashDuration = Duration(milliseconds: 1600);

  Timer? _timer;

  /// Flashes [messageId], restarting the timer, and auto-clears after [_flashDuration].
  void flash(String messageId) {
    if (messageId.isEmpty) return;
    _timer?.cancel();
    // Clear then set on the next microtask so re-flashing the same id re-triggers the pulse.
    if (state == messageId) state = null;
    state = messageId;
    _timer = Timer(_flashDuration, () {
      if (mounted) state = null;
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }
}

final flashedMessageProvider =
    StateNotifierProvider<FlashedMessageNotifier, String?>((ref) {
  return FlashedMessageNotifier();
});

final contentFilterRevisionProvider = Provider<int>((ref) =>
    ref.watch(appStateProvider.select((s) => s.contentFilterSignature)));

final reactionsProvider = Provider<Map<String, List<MessageReaction>>>((ref) {
  // Reactions render in the list, so refresh on the display revision.
  ref.watch(appStateProvider.select((s) => s.displayRev));
  return ref.read(appStateProvider).reactions;
});

/// Unread counts (channel key / pm pubkey / group id → count).
final unreadCountsProvider = Provider<Map<String, int>>((ref) {
  return ref.watch(appStateProvider).unreadCounts;
});

final typingForCurrentViewProvider = Provider<List<String>>((ref) {
  final s = ref.watch(appStateProvider);
  final at = ref.watch(activeThreadProvider);
  final viewRoot =
      at != null && appThreadsEnabled && at.view == s.view ? at.rootId : null;
  final prefix = '${s.view.storageKey}|';
  final now = DateTime.now().millisecondsSinceEpoch;
  final out = <String>[];
  s.typing.forEach((k, expiry) {
    if (k.startsWith(prefix) &&
        expiry > now &&
        typingShownIn(s, k, s.view.storageKey, viewRoot)) {
      final pk = k.substring(prefix.length);
      if (!s.isPersonHidden(pk)) out.add(pk);
    }
  });
  return out;
});

/// Polls in the active channel view, time-ordered; empty for PM/group views.
final pollsForCurrentViewProvider = Provider<List<Poll>>((ref) {
  ref.watch(appStateProvider.select(
      (s) => (s.view.storageKey, s.viewRevOf(s.view.storageKey))));
  final s = ref.read(appStateProvider);
  if (s.view.kind != ViewKind.channel) return const [];
  return channelPolls(s, s.view.id);
});

List<Poll> channelPolls(AppState s, String channel) {
  if (s.polls.isEmpty) return const [];
  final key = channel.toLowerCase();
  return [
    for (final p in s.polls.values)
      if (p.geohash.toLowerCase() == key && !s.isPollHidden(p)) s.visiblePoll(p)
  ]..sort((a, b) => a.createdAt - b.createdAt);
}

final zapsProvider = Provider<Map<String, MessageZaps>>((ref) {
  return ref.watch(appStateProvider).zaps;
});

final friendsProvider = Provider<Set<String>>((ref) {
  return ref.watch(appStateProvider).friends;
});

final blockedUsersProvider = Provider<Set<String>>((ref) {
  return ref.watch(appStateProvider).blockedUsers;
});

final blockedKeywordsProvider = Provider<Set<String>>((ref) {
  return ref.watch(appStateProvider).blockedKeywords;
});

/// The user's geolocation for proximity sorting, or null when unavailable.
final userLocationProvider = StateProvider<UserLocation?>((ref) => null);

final sortedChannelsProvider = Provider<List<ChannelEntry>>((ref) {
  final s = ref.watch(appStateProvider);
  final sortByProximity = ref
      .watch(settingsProvider.select((settings) => settings.sortByProximity));
  // When on, only pinned channels (plus the default) are shown.
  final hideNonPinned =
      ref.watch(settingsProvider.select((settings) => settings.hideNonPinned));
  final location = ref.watch(userLocationProvider);
  final activeKey =
      s.view.kind == ViewKind.channel ? s.view.id.toLowerCase() : '';
  final visible = s.channels
      .where((c) => !s.blockedChannels.contains(c.key))
      .where((c) =>
          c.key == kDefaultChannel ||
          c.key == activeKey ||
          (!s.hiddenChannels.contains(c.key) &&
              !(hideNonPinned && !s.pinnedChannels.contains(c.key))))
      .toList();
  final sorted = ChannelManager.sortChannels(
    visible,
    ChannelSortContext(
      activeKey: activeKey,
      pinned: s.pinnedChannels,
      lastActivity: s.channelLastActivity,
      unreadCounts: s.unreadCounts,
      sortByProximity: sortByProximity,
      userLocation: location,
    ),
  );
  // Stable within each band, like flex `order` ties.
  int orderBand(ChannelEntry ch) {
    if (ch.key == kDefaultChannel) return -4;
    if (s.pinnedChannels.contains(ch.key)) return -3;
    if (ch.key == activeKey) return -2;
    if ((s.unreadCounts[ch.storageKey] ?? 0) > 0) return -1;
    return 0;
  }

  return [
    for (var band = -4; band <= 0; band++)
      ...sorted.where((ch) => orderBand(ch) == band),
  ];
});

// Recent emojis.

class RecentEmojisNotifier extends StateNotifier<List<String>> {
  RecentEmojisNotifier(this._ref) : super(const []) {
    _hydrate();
  }

  final Ref _ref;
  EmojiRecentsStore? _store;

  Future<void> _hydrate() async {
    try {
      _store = (await _ref.read(syncedStoresProvider.future)).recents;
      final loaded = _store!.load();
      if (mounted && loaded.isNotEmpty) state = loaded;
    } catch (_) {
      // Best-effort; an unavailable store yields empty recents.
    }
  }

  /// Records [emoji] as most recent and persists in the background.
  void record(String emoji) {
    if (emoji.isEmpty) return;
    state = addRecentEmoji(state, emoji);
    final store = _store;
    if (store != null) {
      store.add(emoji);
    } else {
      // Store not hydrated yet: hydrate, then persist this pick.
      _persistWhenReady(emoji);
    }
  }

  void replaceAll(List<String> next) {
    state = next.length > kRecentEmojisCap
        ? next.sublist(0, kRecentEmojisCap)
        : List<String>.of(next);
  }

  Future<void> _persistWhenReady(String emoji) async {
    try {
      _store = (await _ref.read(syncedStoresProvider.future)).recents;
      await _store!.add(emoji);
    } catch (_) {}
  }
}

final recentEmojisProvider =
    StateNotifierProvider<RecentEmojisNotifier, List<String>>(
  (ref) => RecentEmojisNotifier(ref),
);

// Notification history (24h-trimmed).

class NotificationEntry {
  NotificationEntry({
    required this.type,
    required this.title,
    required this.body,
    required this.ts,
    int? receivedAt,
    this.route,
    this.eventId,
    this.senderPubkey,
    this.contextLabel,
    this.threadRoot,
    this.viewed = false,
    this.live = false,
    this.stableId = false,
    this.locked = false,
    this.subject,
    this.channel,
    this.quoted = const <String>[],
    this.source,
  }) : receivedAt = (receivedAt != null && receivedAt > 0) ? receivedAt : ts;

  /// `'message' | 'mention' | 'reaction' | 'call' | 'pm' | 'group' | …`.
  final String type;
  final String title;
  final String body;

  /// Milliseconds since epoch.
  final int ts;

  /// When this client first observed it (ms); viewed checks use this, falling back to [ts].
  final int receivedAt;

  /// Navigation target for taps (PM pubkey, channel key or group id), or null.
  final String? route;

  /// Source event id for dedup; mutable because sync merges adopt a synced copy's id.
  String? eventId;

  /// Sender pubkey for the no-eventId dedup fallback.
  final String? senderPubkey;

  /// Footer context label (`in #geohash` or `in <GroupName>`); null for PM/mention sources.
  final String? contextLabel;

  /// Source thread, so tapping opens it instead of the flat conversation.
  final String? threadRoot;
  bool viewed;

  final bool live;

  bool stableId;

  final bool locked;
  final String? subject;

  final String? channel;

  final List<String> quoted;

  final String? source;

  int get readTs => NotifyView.readTs(ts, receivedAt, live);

  NotifyAlertKey get alertKey {
    final id = eventId ?? '';
    final t = type == 'message' ? '' : type;
    final sender = senderPubkey ?? '';
    return NotifyAlertKey(
      eventId: id,
      title: title,
      body: body,
      sender: sender,
      ts: ts,
      exact: locked,
      stable: id.isNotEmpty && stableId,
      scope: NotifyView.alertScope(t, route ?? '', sender),
      typed: t.isNotEmpty,
    );
  }

  NotificationEntry copyWith({
    String? type,
    String? body,
    String? route,
    String? senderPubkey,
    String? contextLabel,
    String? threadRoot,
    String? subject,
    String? channel,
    List<String>? quoted,
    String? source,
  }) =>
      NotificationEntry(
        type: type ?? this.type,
        title: title,
        body: body ?? this.body,
        ts: ts,
        receivedAt: receivedAt,
        route: route ?? this.route,
        eventId: eventId,
        senderPubkey: senderPubkey ?? this.senderPubkey,
        contextLabel: contextLabel ?? this.contextLabel,
        threadRoot: threadRoot ?? this.threadRoot,
        viewed: viewed,
        live: live,
        stableId: stableId,
        locked: locked,
        subject: subject ?? this.subject,
        channel: channel ?? this.channel,
        quoted: quoted ?? this.quoted,
        source: source ?? this.source,
      );

  /// Copy with [ts] clamped to [receivedAt], never to `now`, so re-running is idempotent.
  NotificationEntry clampedToObserved() => NotificationEntry(
        type: type,
        title: title,
        body: body,
        ts: ts > receivedAt ? receivedAt : ts,
        receivedAt: receivedAt,
        route: route,
        eventId: eventId,
        senderPubkey: senderPubkey,
        contextLabel: contextLabel,
        threadRoot: threadRoot,
        viewed: viewed,
        live: live,
        stableId: stableId,
        locked: locked,
        subject: subject,
        channel: channel,
        quoted: quoted,
        source: source,
      );

  /// `timestamp` is the PWA field name so either client's blob round-trips; nulls are omitted.
  Map<String, dynamic> toJson() => {
        'type': type,
        'title': title,
        'body': body,
        'timestamp': ts,
        if (receivedAt > 0) 'receivedAt': receivedAt,
        if (route != null) 'route': route,
        if (eventId != null) 'eventId': eventId,
        if (senderPubkey != null) 'senderPubkey': senderPubkey,
        if (contextLabel != null) 'contextLabel': contextLabel,
        if (threadRoot != null) 'threadRoot': threadRoot,
        if (viewed) 'viewed': true,
        if (live) 'live': true,
        if (stableId && (eventId ?? '').isNotEmpty) 'stableId': true,
        if (locked) 'locked': true,
        if (subject != null && subject!.isNotEmpty) 'subject': subject,
        if (channel != null && channel!.isNotEmpty) 'channel': channel,
        if (quoted.isNotEmpty) 'quoted': quoted,
        if (source != null && source!.isNotEmpty) 'source': source,
      };

  /// Rebuilds an entry from native JSON or a PWA `channelInfo` record; null when required fields are missing.
  static NotificationEntry? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final title = raw['title'];
    final body = raw['body'];
    final ts = raw['timestamp'];
    if (title is! String || body is! String || ts is! num) return null;
    String? ciType;
    String? ciRoute;
    String? ciEventId;
    String? ciPubkey;
    String? ciThreadRoot;
    var ciStable = false;
    String? ciSubject;
    String? ciChannel;
    String? ciSource;
    final ci = raw['channelInfo'];
    if (ci is Map) {
      if (ci['subject'] is String) ciSubject = ci['subject'] as String;
      if (ci['type'] == 'geohash' || ci['type'] == 'channel') {
        final v = ci['geohash'] is String && (ci['geohash'] as String).isNotEmpty
            ? ci['geohash']
            : ci['channel'];
        if (v is String && v.isNotEmpty) ciChannel = v;
      } else if (ci['sourceType'] == 'geohash' ||
          ci['sourceType'] == 'channel') {
        final v = ci['sourceGeohash'] is String &&
                (ci['sourceGeohash'] as String).isNotEmpty
            ? ci['sourceGeohash']
            : ci['sourceChannel'];
        if (v is String && v.isNotEmpty) ciChannel = v;
      }
      if (ci['eventId'] is String) ciEventId = ci['eventId'] as String;
      ciStable = ci['stableId'] == true;
      if (ci['pubkey'] is String) ciPubkey = ci['pubkey'] as String;
      // The PWA files the thread on `channelInfo`, so synced entries still open their thread.
      if (ci['threadRoot'] is String) ciThreadRoot = ci['threadRoot'] as String;
      String? str(String k) => ci[k] is String ? ci[k] as String : null;
      switch (ci['type']) {
        case 'pm':
          ciType = 'pm';
          ciRoute = ciPubkey;
        case 'group':
          ciType = 'group';
          ciRoute = str('groupId');
        case 'geohash':
          ciType = 'mention';
          ciRoute = str('channel') ?? str('geohash');
        case 'reaction':
          ciType = 'reaction';
          ciRoute = switch (ci['sourceType']) {
            'pm' => str('sourcePubkey'),
            'group' => str('sourceGroupId'),
            'geohash' => str('sourceChannel') ?? str('sourceGeohash'),
            _ => null,
          };
          final src = ciRoute ?? '';
          if (src.isNotEmpty) {
            ciSource = switch (ci['sourceType']) {
              'pm' => 'pm-$src',
              'group' => 'group-$src',
              _ => ciChannel != null ? '#$ciChannel' : '#$src',
            };
          }
        case 'call':
          ciType = 'call';
          ciRoute = ci['isGroup'] == true ? str('groupId') : ciPubkey;
      }
    }
    final receivedAt = raw['receivedAt'];
    final eventId =
        raw['eventId'] is String ? raw['eventId'] as String : ciEventId;
    final stable = (eventId ?? '').isNotEmpty &&
        (raw['stableId'] == true || (ciStable && ciEventId == eventId));
    return NotificationEntry(
      type:
          raw['type'] is String ? raw['type'] as String : (ciType ?? 'message'),
      title: title,
      body: body,
      ts: ts.toInt(),
      receivedAt: receivedAt is num ? receivedAt.toInt() : null,
      route: raw['route'] is String ? raw['route'] as String : ciRoute,
      eventId: eventId,
      stableId: stable,
      locked: raw['locked'] == true,
      senderPubkey: raw['senderPubkey'] is String &&
              (raw['senderPubkey'] as String).isNotEmpty
          ? raw['senderPubkey'] as String
          : ciPubkey,
      contextLabel:
          raw['contextLabel'] is String ? raw['contextLabel'] as String : null,
      threadRoot: raw['threadRoot'] is String
          ? raw['threadRoot'] as String
          : ciThreadRoot,
      viewed: raw['viewed'] == true,
      live: raw['live'] == true,
      subject: raw['subject'] is String ? raw['subject'] as String : ciSubject,
      channel: raw['channel'] is String ? raw['channel'] as String : ciChannel,
      quoted: Message.quotedKeys(raw['quoted'] is List
          ? raw['quoted']
          : (ci is Map ? ci['quoted'] : null)),
      source: raw['source'] is String ? raw['source'] as String : ciSource,
    );
  }
}

class NotificationHistoryState {
  const NotificationHistoryState({this.entries = const [], this.unread = 0});

  final List<NotificationEntry> entries;
  final int unread;

  NotificationHistoryState copyWith({
    List<NotificationEntry>? entries,
    int? unread,
  }) =>
      NotificationHistoryState(
        entries: entries ?? this.entries,
        unread: unread ?? this.unread,
      );
}

class NotificationHistoryNotifier
    extends StateNotifier<NotificationHistoryState> {
  /// [ref] is optional so tests can skip persistence and hydration.
  NotificationHistoryNotifier([this._ref])
      : super(const NotificationHistoryState()) {
    if (_ref != null) {
      _hydrating = true;
      _hydrate();
    }
  }

  final Ref? _ref;
  SharedPreferences? _prefs;

  /// Debounced history write, flushed on dispose.
  Timer? _historyPersistTimer;

  Timer? _seenKeysPersistTimer;

  /// True while hydrating; records arriving now are buffered and replayed so they dedup against the real history.
  bool _hydrating = false;
  final List<void Function()> _pendingRecords = [];

  /// Records buffered during hydration, exposed so the alert path can dedup against them.
  final List<NotificationEntry> _pendingEntries = [];

  /// Kept literal so the synced key matches the PWA byte-for-byte.
  static const String _historyKey = 'nym_notification_history';

  static const int _maxAgeMs = 24 * 60 * 60 * 1000; // 24h
  static const int _cap = 100;

  /// Seen keys (key → first-seen ms) synced so a notification read on one device is silenced on others.
  Map<String, int> _seenKeys = <String, int>{};

  /// Kept literal so the synced key matches the PWA byte-for-byte.
  static const String _seenKeysStoreKey = 'nym_notification_seen';
  static const int _seenKeysTtlMs = 48 * 60 * 60 * 1000; // 48h
  static const int _maxSeenKeys = 500;

  /// Synced "read before this" watermark (ms), only adopted from other devices; entries under it land pre-viewed.
  int _lastReadTimeMs = 0;
  static const String _lastReadStoreKey = 'nym_notification_last_read';

  int get notificationLastReadTime => _lastReadTimeMs;

  /// Fired when the seen map grows locally so the controller republishes; never by inbound merges.
  void Function()? onSeenChanged;

  void Function()? onHistoryRepaired;

  /// Hydrates the 24h bell history at boot; best-effort.
  Future<void> _hydrate() async {
    final ref = _ref;
    if (ref == null) return;
    try {
      final prefs = await ref.read(emojiPrefsProvider.future);
      _prefs = prefs;
      // Merge rather than overwrite, since keys can arrive during the async window; re-persist if so.
      final seenRaw = prefs.getString(_seenKeysStoreKey);
      if (seenRaw != null && seenRaw.isNotEmpty) {
        final loaded = _decodeSeenKeys(seenRaw);
        if (_seenKeys.isEmpty) {
          _seenKeys = loaded;
        } else {
          loaded.forEach((k, v) => _seenKeys.putIfAbsent(k, () => v));
          _persistSeenKeys();
        }
      } else if (_seenKeys.isNotEmpty) {
        _persistSeenKeys();
      }
      // A sync adopt that raced hydration wins (monotonic max).
      final lastReadRaw = prefs.getString(_lastReadStoreKey);
      final lastRead = int.tryParse(lastReadRaw ?? '') ?? 0;
      if (lastRead > _lastReadTimeMs) _lastReadTimeMs = lastRead;
      final raw = prefs.getString(_historyKey);
      if (raw == null || raw.isEmpty) return;
      final decoded = jsonDecode(raw);
      if (decoded is! List) return;
      final now = DateTime.now().millisecondsSinceEpoch;
      final entries = <NotificationEntry>[];
      for (final item in decoded) {
        final e = NotificationEntry.fromJson(item);
        if (e == null) continue;
        if (now - e.ts >= _maxAgeMs) continue; // 24h window
        // Repair future-dated entries against their own observation time, not this launch's clock.
        entries.add(e.ts > e.receivedAt ? e.clampedToObserved() : e);
      }
      if (entries.isEmpty || !mounted) return;
      final repaired = collapseEntries(entries);
      final kept = repaired.entries;
      if (kept.length > _cap) kept.removeRange(_cap, kept.length);
      state = NotificationHistoryState(
        entries: kept,
        unread: _countUnread(kept),
      );
      if (repaired.changed) _persist();
    } catch (_) {
      // Best-effort; an unavailable or corrupt store yields an empty history.
    } finally {
      // Replay buffered records after the state overwrite so ingest never precedes hydration.
      _hydrating = false;
      _pendingEntries.clear();
      if (_pendingRecords.isNotEmpty && mounted) {
        final pending = List.of(_pendingRecords);
        _pendingRecords.clear();
        for (final replay in pending) {
          replay();
        }
      } else {
        _pendingRecords.clear();
      }
    }
  }

  /// Schedules a debounced write of the entries still within 24h; no-op in tests.
  void _persist() {
    if (_prefs == null) return;
    _historyPersistTimer?.cancel();
    _historyPersistTimer = Timer(const Duration(seconds: 2), () {
      _historyPersistTimer = null;
      _persistNow();
    });
  }

  void _persistNow() {
    final prefs = _prefs;
    if (prefs == null) return;
    try {
      final now = DateTime.now().millisecondsSinceEpoch;
      final recent = state.entries
          .where((e) => now - e.ts < _maxAgeMs)
          .map((e) => e.toJson())
          .toList();
      prefs.setString(_historyKey, jsonEncode(recent));
    } catch (_) {
      // Quota/serialization failures are non-fatal.
    }
  }

  @override
  void dispose() {
    // Flush pending writes so teardown never loses recent history.
    if (_historyPersistTimer != null) {
      _historyPersistTimer!.cancel();
      _historyPersistTimer = null;
      _persistNow();
    }
    if (_seenKeysPersistTimer != null) {
      _seenKeysPersistTimer!.cancel();
      _seenKeysPersistTimer = null;
      _persistSeenKeysNow();
    }
    super.dispose();
  }

  /// Blocked senders, excluded from the badge count.
  Set<String> _blocked = const {};

  /// Updates the blocked set and re-derives the unread count.
  void setBlocked(Set<String> blocked) {
    _blocked = blocked;
    final unread = _countUnread(state.entries);
    if (unread != state.unread) {
      state = state.copyWith(unread: unread);
    }
  }

  /// Unread count: within 24h, not viewed, sender not blocked, observed after the last-read watermark.
  static bool Function(NotificationEntry e)? lockedEntry;

  static bool Function(NotificationEntry e)? hiddenEntry;

  void recountUnread() {
    final unread = _countUnread(state.entries);
    if (unread != state.unread) state = state.copyWith(unread: unread);
  }

  void redactWhere(
      bool Function(NotificationEntry e) test, String title, String body) {
    var changed = false;
    final entries = [
      for (final e in state.entries)
        if (test(e) && (e.title != title || e.body != body || e.contextLabel != null))
          (() {
            changed = true;
            return NotificationEntry(
              type: e.type,
              title: title,
              body: body,
              ts: e.ts,
              receivedAt: e.receivedAt,
              route: e.route,
              eventId: e.eventId,
              senderPubkey: e.senderPubkey,
              threadRoot: e.threadRoot,
              viewed: e.viewed,
              live: e.live,
              stableId: e.stableId,
              locked: true,
              subject: e.subject,
              channel: e.channel,
              source: e.source,
            );
          })()
        else
          e,
    ];
    if (!changed) return;
    state = state.copyWith(entries: entries, unread: _countUnread(entries));
    _persist();
  }

  int _countUnread(List<NotificationEntry> entries) =>
      _unreadEntries(entries).length;

  bool get hydrating => _hydrating;

  Set<String> unreadConversationKeys() => {
        for (final e in _unreadEntries(state.entries))
          notificationConversationKey(historyType: e.type, route: e.route ?? ''),
      };

  Iterable<NotificationEntry> _unreadEntries(List<NotificationEntry> entries) {
    final cutoff = DateTime.now().millisecondsSinceEpoch - _maxAgeMs;
    final lastRead = _channelLastReadSnapshot();
    final locked = lockedEntry;
    final hidden = hiddenEntry;
    return entries
        .where((e) =>
            !e.viewed &&
            !(locked != null && locked(e)) &&
            !(hidden != null && hidden(e)) &&
            e.ts > cutoff &&
            // Observed at or under the synced watermark means read elsewhere.
            e.receivedAt > _lastReadTimeMs &&
            (_blocked.isEmpty || !_blocked.contains(e.senderPubkey)) &&
            !_alreadySeenByWatermark(e, lastRead));
  }

  Map<String, int> _channelLastReadSnapshot() {
    final ref = _ref;
    if (ref == null) return const {};
    try {
      return ref.read(appStateProvider.notifier).channelLastRead;
    } catch (_) {
      return const {};
    }
  }

  NotifyViewState Function()? currentView;

  Map<String, int> _threadLastRead = <String, int>{};
  bool _threadLastReadLoaded = false;
  static const String _threadLastReadStoreKey = 'nym_thread_last_read';

  Map<String, int> get _threadReads {
    final prefs = _prefs;
    if (!_threadLastReadLoaded && prefs != null) {
      _threadLastReadLoaded = true;
      try {
        final raw = prefs.getString(_threadLastReadStoreKey);
        if (raw != null && raw.isNotEmpty) {
          final decoded = jsonDecode(raw);
          final cutoff =
              DateTime.now().millisecondsSinceEpoch ~/ 1000 - 48 * 60 * 60;
          if (decoded is Map) {
            decoded.forEach((k, v) {
              if (k is String && v is num && v.toInt() > cutoff) {
                _threadLastRead.putIfAbsent(k, () => v.toInt());
              }
            });
          }
        }
      } catch (_) {}
    }
    return _threadLastRead;
  }

  void Function()? onThreadReadChanged;

  int threadReadAt(String key, String root) => _threadReads['$key|$root'] ?? 0;

  Map<String, int> threadReadsForSync() =>
      tsMapNorm(_threadReads, SyncMergeCaps.threadLastRead);

  void applyRemoteThreadReads(Object? raw) {
    final cur = threadReadsForSync();
    final cutoff = DateTime.now().millisecondsSinceEpoch ~/ 1000 - 48 * 60 * 60;
    final merged = tsMapMerge(cur, raw, SyncMergeCaps.threadLastRead);
    final next = <String, int>{
      for (final e in merged.entries)
        if (e.value > cutoff || cur[e.key] == e.value) e.key: e.value,
    };
    if (jsonEncode(tsMapNorm(next)) == jsonEncode(cur)) return;
    _threadLastRead = next;
    try {
      _prefs?.setString(_threadLastReadStoreKey, jsonEncode(_threadLastRead));
    } catch (_) {}
    var changed = false;
    var seenGrew = false;
    for (final e in state.entries) {
      if (e.viewed) continue;
      final ev = _entryEvent(e);
      if (ev.key.isEmpty || ev.root.isEmpty) continue;
      final t = next['${ev.key}|${ev.root}'];
      if (t == null || e.ts ~/ 1000 > t) continue;
      e.viewed = true;
      changed = true;
      if (_rememberSeen(e, derived: true)) seenGrew = true;
    }
    if (!changed) return;
    final entries = List.of(state.entries);
    state = state.copyWith(entries: entries, unread: _countUnread(entries));
    _persist();
    if (seenGrew) _persistSeenKeys();
  }

  bool _setThreadRead(String key, String root, int tsSec) {
    if (key.isEmpty || root.isEmpty) return false;
    final reads = _threadReads;
    final k = '$key|$root';
    if ((reads[k] ?? 0) >= tsSec) return false;
    reads[k] = tsSec;
    if (reads.length > 500) {
      final newest = reads.entries.toList()
        ..sort((a, b) => b.value.compareTo(a.value));
      _threadLastRead = {for (final e in newest.take(500)) e.key: e.value};
    }
    try {
      _prefs?.setString(_threadLastReadStoreKey, jsonEncode(_threadLastRead));
    } catch (_) {}
    onThreadReadChanged?.call();
    return true;
  }

  String _entryKey(NotificationEntry n) =>
      NotifyView.storageKeyFor(n.type, n.route ?? '');

  NotifyEvent _entryEvent(NotificationEntry n) {
    final key = _entryKey(n);
    var root = '';
    final ref = _ref;
    if (ref != null) {
      try {
        root = notifyRootFor(ref.read(appStateProvider), key, n.threadRoot);
      } catch (_) {
        root = '';
      }
    } else if (appThreadsEnabled) {
      root = n.threadRoot ?? '';
    }
    return NotifyEvent(key: key, root: root);
  }

  NotifyViewState _view() {
    final f = currentView;
    if (f == null) return const NotifyViewState();
    try {
      return f();
    } catch (_) {
      return const NotifyViewState();
    }
  }

  Set<String> unreadThreadKeys() {
    final lastRead = _channelLastReadSnapshot();
    final cutoff = DateTime.now().millisecondsSinceEpoch - _maxAgeMs;
    final out = <String>{};
    for (final e in state.entries) {
      final root = e.threadRoot;
      if (root == null || root.isEmpty || e.viewed) continue;
      if (e.ts <= cutoff || e.receivedAt <= _lastReadTimeMs) continue;
      if (_blocked.contains(e.senderPubkey)) continue;
      if (hiddenEntry?.call(e) == true) continue;
      if (_alreadySeenByWatermark(e, lastRead)) continue;
      final key = _entryKey(e);
      if (key.isNotEmpty) out.add('$key|$root');
    }
    return out;
  }

  void markThreadSeen(String storageKey, String root) {
    if (storageKey.isEmpty || root.isEmpty) return;
    if (_hydrating) {
      _pendingRecords.add(() => markThreadSeen(storageKey, root));
      return;
    }
    _setThreadRead(
        storageKey, root, DateTime.now().millisecondsSinceEpoch ~/ 1000);
    var changed = false;
    var seenGrew = false;
    for (final e in state.entries) {
      if (e.viewed || e.threadRoot != root) continue;
      if (_entryKey(e) != storageKey) continue;
      e.viewed = true;
      changed = true;
      if (_rememberSeen(e)) seenGrew = true;
    }
    if (!changed) return;
    final entries = List.of(state.entries);
    state = state.copyWith(entries: entries, unread: _countUnread(entries));
    _persist();
    if (seenGrew) {
      _persistSeenKeys();
      onSeenChanged?.call();
    }
  }

  bool landsViewed({
    required String type,
    required String title,
    required String body,
    String? route,
    int? ts,
    String? eventId,
    String? senderPubkey,
    String? threadRoot,
    bool live = false,
  }) {
    final now = DateTime.now().millisecondsSinceEpoch;
    final raw = ts ?? now;
    final probe = NotificationEntry(
      type: type,
      title: title,
      body: body,
      ts: raw > now ? now : raw,
      receivedAt: now,
      route: route,
      eventId: eventId,
      senderPubkey: senderPubkey,
      threadRoot: threadRoot,
      live: live,
    );
    return _isSeen(probe) ||
        probe.receivedAt <= _lastReadTimeMs ||
        _seenNow(probe) ||
        _alreadySeenByWatermark(probe, _channelLastReadSnapshot());
  }

  bool _seenNow(NotificationEntry e) {
    final view = _view();
    if (e.type != 'reaction') return NotifyView.sees(view, _entryEvent(e));
    final route = e.route ?? '';
    return route.isNotEmpty &&
        (NotifyView.sees(view, NotifyEvent(key: 'pm-$route')) ||
            NotifyView.sees(view, NotifyEvent(key: 'group-$route')));
  }

  /// True when the source conversation's read watermark is at or after this notification.
  bool _alreadySeenByWatermark(NotificationEntry n, Map<String, int> lastRead) {
    final ev = _entryEvent(n);
    final sec = n.readTs ~/ 1000;
    bool before(int t) => n.live ? sec < t : sec <= t;
    if (ev.key.isNotEmpty && ev.root.isNotEmpty) {
      final t = _threadReads['${ev.key}|${ev.root}'] ?? 0;
      return t > 0 && before(t);
    }
    final route = n.route;
    if (lastRead.isEmpty || route == null || route.isEmpty || n.ts <= 0) {
      return false;
    }
    final keys = switch (n.type) {
      'pm' => [route, 'pm-$route'],
      'group' => [route, 'group-$route'],
      'channel' || 'mention' => [route, '#$route'],
      'reaction' => [route, 'pm-$route', 'group-$route'],
      _ => [route],
    };
    var seen = 0;
    for (final k in keys) {
      final v = lastRead[k] ?? 0;
      if (v > seen) seen = v;
    }
    if (seen == 0) return false;
    return before(seen);
  }

  /// Records a notification, trimming to 24h and deduping by [eventId] or title+body+sender within 60s.
  void record({
    required String type,
    required String title,
    required String body,
    String? route,
    int? ts,
    String? eventId,
    String? senderPubkey,
    String? contextLabel,
    String? threadRoot,
    int? receivedAtMs,
    bool exactOnly = false,
    bool live = false,
    bool stableId = false,
    String? subject,
    String? channel,
    List<String> quoted = const <String>[],
    String? source,
  }) {
    // Channel digests never enter the bell history, on any path.
    if (body.contains('10 recent messages:')) return;
    // Boot race: buffer until hydration finishes.
    if (_hydrating) {
      // Freeze receivedAt at buffer time so the replay doesn't shift it.
      final observedAt = receivedAtMs ?? DateTime.now().millisecondsSinceEpoch;
      _pendingEntries.add(NotificationEntry(
        type: type,
        title: title,
        body: body,
        ts: ts ?? observedAt,
        receivedAt: observedAt,
        route: route,
        eventId: eventId,
        senderPubkey: senderPubkey,
        contextLabel: contextLabel,
        threadRoot: threadRoot,
        live: live,
        stableId: stableId && (eventId ?? '').isNotEmpty,
        locked: exactOnly,
        subject: subject,
        channel: channel,
        quoted: quoted,
        source: source,
      ));
      _pendingRecords.add(() => record(
            type: type,
            title: title,
            body: body,
            route: route,
            ts: ts,
            eventId: eventId,
            senderPubkey: senderPubkey,
            contextLabel: contextLabel,
            threadRoot: threadRoot,
            receivedAtMs: observedAt,
            exactOnly: exactOnly,
            live: live,
            stableId: stableId,
            subject: subject,
            channel: channel,
            quoted: quoted,
            source: source,
          ));
      return;
    }
    final now = DateTime.now().millisecondsSinceEpoch;
    // Clamp future-dated times to the stored observation time so the entry doesn't pin to the top.
    final observedAt = receivedAtMs ?? now;
    final raw = ts ?? observedAt;
    final stamp = raw > observedAt ? observedAt : raw;
    // Events older than the 24h window never land.
    if (now - stamp >= _maxAgeMs) return;

    final entry = NotificationEntry(
      type: type,
      title: title,
      body: body,
      ts: stamp,
      receivedAt: observedAt,
      route: route,
      eventId: eventId,
      senderPubkey: senderPubkey,
      contextLabel: contextLabel,
      threadRoot: threadRoot,
      live: live,
      stableId: stableId && (eventId ?? '').isNotEmpty,
      locked: exactOnly,
      subject: subject,
      channel: channel,
      quoted: quoted,
      source: source,
    );
    if (_absorb(entry)) return;
    // Land pre-viewed when seen on another device or under a read watermark; remember newly viewed keys.
    final seenNow = _seenNow(entry);
    if (_isSeen(entry) ||
        seenNow ||
        entry.receivedAt <= _lastReadTimeMs ||
        _alreadySeenByWatermark(entry, _channelLastReadSnapshot())) {
      entry.viewed = true;
      if (_rememberSeen(entry, derived: !seenNow)) _persistSeenKeys();
    }
    if (seenNow) {
      final ev = _entryEvent(entry);
      if (ev.root.isNotEmpty) {
        final sec = stamp ~/ 1000;
        final nowSec = now ~/ 1000;
        _setThreadRead(ev.key, ev.root, sec > nowSec ? sec : nowSec);
      }
    }
    // Insert in newest-first order; the cap and sync read the list positionally.
    final kept = [
      entry,
      ...state.entries.where((e) => now - e.ts < _maxAgeMs),
    ]..sort((a, b) => b.ts.compareTo(a.ts));
    if (kept.length > _cap) kept.removeRange(_cap, kept.length);
    final unread = _countUnread(kept);
    state = NotificationHistoryState(entries: kept, unread: unread);
    _persist();
  }

  /// Marks entries for [route] viewed (optionally up to [tsSec]) and re-derives the badge.
  void markShownSeen(String storageKey, num atSec) {
    if (storageKey.isEmpty || !(atSec > 0)) return;
    if (_hydrating) {
      _pendingRecords.add(() => markShownSeen(storageKey, atSec));
      return;
    }
    final view = _view();
    if (!view.focused) return;
    var changed = false;
    var seenGrew = false;
    for (final e in state.entries) {
      if (e.viewed || e.type == 'reaction') continue;
      if (!NotifyView.shownSeen(view, _entryEvent(e), e.ts, storageKey, atSec)) {
        continue;
      }
      e.viewed = true;
      changed = true;
      if (_rememberSeen(e)) seenGrew = true;
    }
    if (!changed) return;
    final entries = List.of(state.entries);
    state = state.copyWith(entries: entries, unread: _countUnread(entries));
    _persist();
    if (seenGrew) {
      _persistSeenKeys();
      onSeenChanged?.call();
    }
  }

  void markConversationSeen(String route, {int? tsSec, bool synced = false}) {
    if (route.isEmpty) return;
    // Boot race: operate on the hydrated history.
    if (_hydrating) {
      _pendingRecords.add(
          () => markConversationSeen(route, tsSec: tsSec, synced: synced));
      return;
    }
    var changed = false;
    var seenGrew = false;
    final view = _view();
    final open = view.thread;
    if (view.focused &&
        open != null &&
        (open.key == route ||
            NotifyView.storageKeyFor('channel', route) == open.key ||
            NotifyView.storageKeyFor('pm', route) == open.key ||
            NotifyView.storageKeyFor('group', route) == open.key)) {
      _setThreadRead(open.key, open.root,
          tsSec ?? DateTime.now().millisecondsSinceEpoch ~/ 1000);
    }
    for (final e in state.entries) {
      if (e.viewed) continue;
      if (e.route != route) continue;
      if (tsSec != null && (synced ? e.ts : e.readTs) ~/ 1000 > tsSec) continue;
      final ev = _entryEvent(e);
      if (ev.root.isNotEmpty && !NotifyView.sees(view, ev)) continue;
      e.viewed = true;
      changed = true;
      if (_rememberSeen(e, derived: synced)) seenGrew = true;
    }
    if (!changed) return;
    final entries = List.of(state.entries);
    state = state.copyWith(entries: entries, unread: _countUnread(entries));
    _persist();
    if (seenGrew) {
      _persistSeenKeys();
      onSeenChanged?.call();
    }
  }

  /// Marks every entry viewed, zeroes unread, and remembers seen keys for other devices.
  void markAllViewed() {
    // Boot race: defer until the persisted history has loaded.
    if (_hydrating) {
      _pendingRecords.add(markAllViewed);
      return;
    }
    var seenGrew = false;
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    for (final e in state.entries) {
      if (!e.viewed) {
        final ev = _entryEvent(e);
        if (ev.root.isNotEmpty) _setThreadRead(ev.key, ev.root, nowSec);
        e.viewed = true;
        if (_rememberSeen(e)) seenGrew = true;
      }
    }
    state = state.copyWith(entries: List.of(state.entries), unread: 0);
    _persist();
    if (seenGrew) {
      _persistSeenKeys();
      onSeenChanged?.call();
    }
  }

  /// Marks [entries] viewed (scroll-into-view reads) and remembers their seen keys.
  void markEntriesViewed(Iterable<NotificationEntry> entries) {
    if (_hydrating) {
      final captured = List.of(entries);
      _pendingRecords.add(() => markEntriesViewed(captured));
      return;
    }
    var changed = false;
    var seenGrew = false;
    for (final e in entries) {
      if (e.viewed || !state.entries.contains(e)) continue;
      e.viewed = true;
      changed = true;
      if (_rememberSeen(e)) seenGrew = true;
    }
    if (!changed) return;
    final list = List.of(state.entries);
    state = state.copyWith(entries: list, unread: _countUnread(list));
    _persist();
    if (seenGrew) {
      _persistSeenKeys();
      onSeenChanged?.call();
    }
  }

  /// Seen key: `e:<id>` when known, else sender+minute+40-char body prefix, matching truncated synced copies.
  String? _seenKey(NotificationEntry n) {
    final evId = n.eventId ?? '';
    if (evId.isNotEmpty) return 'e:$evId';
    final pk = n.senderPubkey ?? '';
    if (pk.isEmpty && n.ts == 0) return null;
    final body = n.body;
    final prefix = body.length > 40 ? body.substring(0, 40) : body;
    return 'f:$pk:${n.ts ~/ 60000}:$prefix';
  }

  bool _isSeen(NotificationEntry n) {
    final k = _seenKey(n);
    return k != null && _seenKeys.containsKey(k);
  }

  final Set<String> _seenDerived = <String>{};

  bool Function(String key)? readMarkQuiet;

  bool seenKeyQuiet(String key) => _seenDerived.contains(key);

  /// Records [n]'s key as seen; true only when newly added.
  bool _rememberSeen(NotificationEntry n, {bool derived = false}) {
    final k = _seenKey(n);
    if (k == null || _seenKeys.containsKey(k)) return false;
    if (derived || (readMarkQuiet?.call(_entryKey(n)) ?? false)) {
      _seenDerived.add(k);
    }
    _seenKeys[k] = n.ts != 0 ? n.ts : DateTime.now().millisecondsSinceEpoch;
    return true;
  }

  /// Prunes the seen map by 48h TTL, then caps it at the newest 500.
  void _pruneSeenKeys() {
    final cutoff = DateTime.now().millisecondsSinceEpoch - _seenKeysTtlMs;
    _seenKeys.removeWhere((_, ts) => ts <= cutoff);
    if (_seenKeys.length > _maxSeenKeys) {
      final ordered = _seenKeys.entries.toList()
        ..sort((a, b) => b.value - a.value);
      _seenKeys = {
        for (final e in ordered.take(_maxSeenKeys)) e.key: e.value,
      };
    }
  }

  void _persistSeenKeys() {
    if (_prefs == null) return;
    _seenKeysPersistTimer?.cancel();
    _seenKeysPersistTimer = Timer(const Duration(seconds: 2), () {
      _seenKeysPersistTimer = null;
      _persistSeenKeysNow();
    });
  }

  void _persistSeenKeysNow() {
    final prefs = _prefs;
    if (prefs == null) return;
    _pruneSeenKeys();
    try {
      prefs.setString(_seenKeysStoreKey, jsonEncode(_seenKeys));
    } catch (_) {}
  }

  Map<String, int> _decodeSeenKeys(String raw) {
    final out = <String, int>{};
    try {
      final decoded = jsonDecode(raw);
      if (decoded is Map) {
        final cutoff = DateTime.now().millisecondsSinceEpoch - _seenKeysTtlMs;
        decoded.forEach((k, v) {
          if (k is String && v is num && v.toInt() > cutoff) {
            out[k] = v.toInt();
          }
        });
      }
    } catch (_) {}
    return out;
  }

  /// The pruned seen map for the outbound sync wrap.
  Map<String, dynamic> seenNotificationsForSync() {
    _pruneSeenKeys();
    return Map<String, dynamic>.from(_seenKeys);
  }

  /// Merges another device's seen keys and retro-marks matching entries viewed; idempotent, true if changed.
  bool mergeSeenNotifications(dynamic incoming) {
    if (incoming is! Map) return false;
    // Boot race: merge after hydration; the caller ignores the result.
    if (_hydrating) {
      _pendingRecords.add(() => mergeSeenNotifications(incoming));
      return false;
    }
    final cutoff = DateTime.now().millisecondsSinceEpoch - _seenKeysTtlMs;
    var added = false;
    incoming.forEach((k, v) {
      if (k is! String || v is! num) return;
      final ts = v.toInt();
      if (ts <= cutoff) return;
      if (!_seenKeys.containsKey(k)) {
        _seenKeys[k] = ts;
        added = true;
      }
    });
    if (!added) return false;
    _persistSeenKeys();
    var retro = false;
    for (final e in state.entries) {
      if (e.viewed) continue;
      final key = _seenKey(e);
      if (key != null && _seenKeys.containsKey(key)) {
        e.viewed = true;
        retro = true;
      }
    }
    if (retro) {
      final entries = List.of(state.entries);
      state = state.copyWith(entries: entries, unread: _countUnread(entries));
      _persist();
    }
    return true;
  }

  /// Adopts a newer synced last-read watermark and retro-marks entries under it viewed; idempotent.
  void adoptNotificationLastReadTime(int tsMs) {
    if (tsMs <= 0 || tsMs <= _lastReadTimeMs) return;
    if (_hydrating) {
      _pendingRecords.add(() => adoptNotificationLastReadTime(tsMs));
      return;
    }
    _lastReadTimeMs = tsMs;
    try {
      _prefs?.setString(_lastReadStoreKey, '$tsMs');
    } catch (_) {}
    var retro = false;
    var seenGrew = false;
    for (final e in state.entries) {
      if (e.viewed) continue;
      if (e.receivedAt > _lastReadTimeMs) continue;
      e.viewed = true;
      retro = true;
      // Inbound merges remember without republishing.
      if (_rememberSeen(e, derived: true)) seenGrew = true;
    }
    if (seenGrew) _persistSeenKeys();
    if (retro) {
      final entries = List.of(state.entries);
      state = state.copyWith(entries: entries, unread: _countUnread(entries));
      _persist();
    } else {
      // The watermark alone can change the badge.
      final unread = _countUnread(state.entries);
      if (unread != state.unread) state = state.copyWith(unread: unread);
    }
  }

  bool mergeHistory(
    List<dynamic> incoming, {
    bool Function(String callId)? isCallAnswered,
  }) {
    if (incoming.isEmpty) return false;
    if (_hydrating) {
      _pendingRecords
          .add(() => mergeHistory(incoming, isCallAnswered: isCallAnswered));
      return false;
    }
    final cutoff = DateTime.now().millisecondsSinceEpoch - _maxAgeMs;
    final added = <NotificationEntry>[];
    for (final raw in incoming) {
      var n = NotificationEntry.fromJson(raw);
      if (n == null || n.ts <= cutoff) continue;
      // Clamp future-dated synced entries to the origin's observation time, not our clock.
      if (n.ts > n.receivedAt) n = n.clampedToObserved();
      final pk = n.senderPubkey ?? '';
      if (pk.isNotEmpty && _blocked.contains(pk)) continue;
      // Skip missed-call entries for calls answered anywhere.
      final evId = n.eventId ?? '';
      if (evId.startsWith('missed-call-') &&
          (isCallAnswered?.call(evId.substring(12)) ?? false)) {
        continue;
      }
      // `receivedAt` already falls back to `timestamp` for legacy entries.
      if (!n.viewed && (n.receivedAt <= _lastReadTimeMs || _isSeen(n))) {
        n.viewed = true;
      }
      added.add(n);
    }
    if (added.isEmpty) return false;
    if (collapseEntries([
      for (final e in added) NotificationEntry.fromJson(e.toJson())!,
    ]).changed) {
      onHistoryRepaired?.call();
    }
    final before = jsonEncode([for (final e in state.entries) e.toJson()]);
    final merged = collapseEntries([...state.entries, ...added]);
    final kept = merged.entries.where((e) => e.ts > cutoff).toList();
    if (kept.length > _cap) kept.removeRange(_cap, kept.length);
    var seenAdded = false;
    for (final e in kept) {
      if (e.viewed && _rememberSeen(e, derived: true)) seenAdded = true;
    }
    if (seenAdded) _persistSeenKeys();
    if (jsonEncode([for (final e in kept) e.toJson()]) == before) return false;
    state = NotificationHistoryState(entries: kept, unread: _countUnread(kept));
    _persist();
    return true;
  }

  static NotificationEntry mergeEntries(NotificationEntry a, NotificationEntry b) {
    final ka = a.alertKey;
    final kb = b.alertKey;
    var base = (kb.typed && !ka.typed) ? b : a;
    final other = identical(base, a) ? b : a;
    final pick = ka.stable
        ? ka
        : kb.stable
            ? kb
            : ka.eventId.isNotEmpty
                ? ka
                : kb;
    final viewed = a.viewed || b.viewed;
    if ((base.senderPubkey ?? '').isEmpty &&
        (other.senderPubkey ?? '').isNotEmpty) {
      base = base.copyWith(senderPubkey: other.senderPubkey);
    }
    if (((base.subject ?? '').isEmpty && (other.subject ?? '').isNotEmpty) ||
        ((base.channel ?? '').isEmpty && (other.channel ?? '').isNotEmpty)) {
      base = base.copyWith(
          subject: (base.subject ?? '').isEmpty ? other.subject : null,
          channel: (base.channel ?? '').isEmpty ? other.channel : null);
    }
    if ((base.source ?? '').isEmpty && (other.source ?? '').isNotEmpty) {
      base = base.copyWith(source: other.source);
    }
    if (pick.eventId.isNotEmpty) base.eventId = pick.eventId;
    base.stableId = pick.stable;
    base.viewed = viewed;
    return base;
  }

  static ({List<NotificationEntry> entries, bool changed}) collapseEntries(
      List<NotificationEntry> list) {
    final order = [for (var i = 0; i < list.length; i++) (list[i], i)]
      ..sort((p, q) {
        final c = p.$1.ts.compareTo(q.$1.ts);
        return c != 0 ? c : p.$2.compareTo(q.$2);
      });
    final kept = <(NotificationEntry, NotifyAlertKey)>[];
    var changed = false;
    for (final (n, _) in order) {
      final k = n.alertKey;
      var j = -1;
      for (var m = 0; m < kept.length; m++) {
        if (NotifyView.sameAlert(kept[m].$2, k)) {
          j = m;
          break;
        }
      }
      if (j < 0) {
        kept.add((n, k));
        continue;
      }
      final merged = mergeEntries(kept[j].$1, n);
      kept[j] = (merged, merged.alertKey);
      changed = true;
    }
    final out = [for (final k in kept) k.$1]
      ..sort((a, b) => b.ts.compareTo(a.ts));
    return (entries: out, changed: changed);
  }

  bool _absorb(NotificationEntry entry) {
    final k = entry.alertKey;
    final entries = List.of(state.entries);
    final i = entries.indexWhere((e) => NotifyView.sameAlert(e.alertKey, k));
    if (i < 0) return false;
    final cur = entries[i];
    final before = jsonEncode(cur.toJson());
    final merged = mergeEntries(cur, entry);
    if (identical(merged, cur) && jsonEncode(merged.toJson()) == before) {
      return true;
    }
    entries[i] = merged;
    entries.sort((a, b) => b.ts.compareTo(a.ts));
    if (merged.viewed && _rememberSeen(merged)) _persistSeenKeys();
    state = NotificationHistoryState(entries: entries, unread: _countUnread(entries));
    _persist();
    return true;
  }

  void rekey(String oldId, String newId) => rekeyAll([oldId], newId);

  bool retext(List<String> ids, String body) {
    final want = {
      for (final id in ids)
        if (id.isNotEmpty) id,
    };
    if (want.isEmpty || body.isEmpty) return false;
    if (_hydrating) {
      _pendingRecords.add(() => retext(ids, body));
      return false;
    }
    var hit = false;
    final next = <NotificationEntry>[];
    for (final e in state.entries) {
      if (e.locked ||
          e.type == 'reaction' ||
          e.type == 'zap' ||
          e.body == body ||
          !want.contains(e.eventId)) {
        next.add(e);
        continue;
      }
      next.add(e.copyWith(body: body));
      hit = true;
    }
    if (!hit) return false;
    state = state.copyWith(entries: next);
    _persist();
    return true;
  }

  void rekeyAll(List<String> oldIds, String newId,
      {String? body, List<String>? quoted}) {
    final olds = {
      for (final id in oldIds)
        if (id.isNotEmpty && id != newId) id,
    };
    if (olds.isEmpty || newId.isEmpty) return;
    if (_hydrating) {
      _pendingRecords
          .add(() => rekeyAll(oldIds, newId, body: body, quoted: quoted));
      return;
    }
    var hit = false;
    var seenGrew = false;
    final next = <NotificationEntry>[];
    for (final e in state.entries) {
      if (e.stableId || !olds.contains(e.eventId)) {
        next.add(e);
        continue;
      }
      final r = (body != null && body.isNotEmpty && !e.locked)
          ? e.copyWith(body: body, quoted: quoted)
          : e;
      r.eventId = newId;
      r.stableId = true;
      if (r.viewed && _rememberSeen(r)) seenGrew = true;
      next.add(r);
      hit = true;
    }
    if (!hit) return;
    final kept = collapseEntries(next).entries;
    state = NotificationHistoryState(entries: kept, unread: _countUnread(kept));
    _persist();
    if (seenGrew) _persistSeenKeys();
  }

  /// History for the sync wrap: 24h window, newest 100, oldest-first, bodies clipped to 240 chars.
  List<Map<String, dynamic>> historyForSync() {
    final cutoff = DateTime.now().millisecondsSinceEpoch - _maxAgeMs;
    final recent = state.entries
        .where((e) =>
            e.ts > cutoff && !(e.eventId ?? '').startsWith('group-invite-'))
        .take(100)
        .toList();
    return [
      for (final e in recent.reversed)
        {
          ...e.toJson(),
          'body': e.body.length > 240 ? e.body.substring(0, 240) : e.body,
          'viewed': e.viewed,
        },
    ];
  }

  /// Live history plus hydration-buffered entries, so boot duplicates don't double-popup.
  List<NotificationEntry> get entriesForAlertDedup =>
      _hydrating ? [...state.entries, ..._pendingEntries] : state.entries;

  /// Removes the entry with [eventId] (a missed call answered elsewhere) and re-derives the badge.
  void removeByEventId(String eventId) {
    if (eventId.isEmpty) return;
    // Boot race: defer past the load or the persisted blob restores the entry.
    if (_hydrating) {
      _pendingRecords.add(() => removeByEventId(eventId));
      return;
    }
    final kept = state.entries.where((e) => e.eventId != eventId).toList();
    if (kept.length == state.entries.length) return;
    state = NotificationHistoryState(
      entries: kept,
      unread: _countUnread(kept),
    );
    _persist();
  }

  void removeWhere(bool Function(NotificationEntry e) test) {
    if (_hydrating) {
      _pendingRecords.add(() => removeWhere(test));
      return;
    }
    final kept = state.entries.where((e) => !test(e)).toList();
    if (kept.length == state.entries.length) return;
    state = NotificationHistoryState(
      entries: kept,
      unread: _countUnread(kept),
    );
    _persist();
  }

  /// Clears the history and the seen map so panic/clear-data leaves no read state.
  void clear() {
    _pendingRecords.clear();
    _pendingEntries.clear();
    _seenKeys = <String, int>{};
    _prefs?.remove(_seenKeysStoreKey);
    // The last-read watermark is identity-scoped read state too.
    _lastReadTimeMs = 0;
    _prefs?.remove(_lastReadStoreKey);
    state = const NotificationHistoryState();
    _persist();
  }
}

final readStateSettledProvider = StateProvider<bool>((ref) => true);

final bellUnreadProvider = Provider<int>((ref) =>
    ref.watch(readStateSettledProvider)
        ? ref.watch(notificationHistoryProvider.select((s) => s.unread))
        : 0);

/// The shell reads `.unread` for the bell; the modal reads `.entries`.
final notificationHistoryProvider = StateNotifierProvider<
    NotificationHistoryNotifier, NotificationHistoryState>(
  (ref) => NotificationHistoryNotifier(ref),
);

final threadNewRepliesProvider = Provider<Set<String>>((ref) {
  ref.watch(notificationHistoryProvider);
  return ref.read(notificationHistoryProvider.notifier).unreadThreadKeys();
});

// Live custom emoji (NIP-30), persisted under the PWA's cache keys.

final RegExp _kEmojiShortcodeRx = RegExp(r'^[a-zA-Z0-9_]+$');
final RegExp _kEmojiUrlRx = RegExp(r'^https?://', caseSensitive: false);

class LiveCustomEmojiNotifier extends StateNotifier<CustomEmojiState> {
  LiveCustomEmojiNotifier(this._ref) : super(CustomEmojiState.empty) {
    customEmojiMissingSink = noteMissing;
    _hydrate();
  }

  final Set<String> _tagged = <String>{};

  static const int pinnedMax = 120;
  static const int usedMax = 40;
  final List<String> _used = <String>[];
  final Set<String> _wanted = <String>{};
  final Set<String> _coordsTried = <String>{};
  void Function()? _onCoordsWanted;
  Timer? _coordTimer;

  set onCoordsWanted(void Function()? f) => _onCoordsWanted = f;

  Set<String> pinnedKeys() {
    final keys = <String>{};
    try {
      final raw = jsonDecode(
          _ref.read(keyValueStoreProvider).getString(kEmojiPackFavoritesKey) ??
              '[]');
      if (raw is List) keys.addAll(raw.whereType<String>());
    } catch (_) {}
    String? self;
    try {
      self = _ref.read(appStateProvider).selfPubkey;
    } catch (_) {
      self = null;
    }
    if (self != null && self.isNotEmpty) {
      for (final p in _packsByKey.values) {
        if (p.pubkey == self) keys.add(p.key);
      }
    }
    for (final ref in _userPackRefs) {
      if (ref.length > 6) keys.add(ref.substring(6));
    }
    keys.addAll(_used.reversed);
    return keys;
  }

  Set<String> _ownPubkeys() {
    final out = <String>{};
    try {
      final self = _ref.read(appStateProvider).selfPubkey;
      if (self.isNotEmpty) out.add(self);
    } catch (_) {}
    try {
      final accounts = _ref.read(accountsProvider);
      if (accounts != null) {
        for (final a in accounts.changes.value.accounts) {
          if (a.pubkey.isNotEmpty) out.add(a.pubkey);
        }
      }
    } catch (_) {}
    return out;
  }

  Future<List<Map<String, dynamic>>> fetchWanted(
      Future<({List<Map<String, dynamic>> events, List<String> answered})>
              Function(List<String> coords)
          load) async {
    final wanted = wantedCoords();
    if (wanted.isEmpty) return const [];
    final got = await load(wanted);
    markCoordsTried(got.answered);
    return got.events;
  }

  List<String> wantedCoords() {
    final out = <String>[];
    final seen = <String>{};
    final global = _globalCoords();
    void add(String coord) {
      if (!kEmojiPackCoordRx.hasMatch(coord) || !seen.add(coord)) return;
      if (global.contains(coord)) return;
      if (_packsByKey.containsKey(coord.substring(6))) return;
      if (_coordsTried.contains(coord)) return;
      out.add(coord);
    }

    for (final k in pinnedKeys()) {
      add('30030:$k');
    }
    for (final c in _wanted) {
      add(c);
    }
    return out;
  }

  void markCoordsTried(Iterable<String> coords) {
    for (final c in coords) {
      _coordsTried.add(c);
      _wanted.remove(c);
    }
  }

  void requestPack(String coord) {
    if (!kEmojiPackCoordRx.hasMatch(coord)) return;
    if (_globalCoords().contains(coord)) return;
    if (_packsByKey.containsKey(coord.substring(6))) return;
    if (_wanted.length >= 500) return;
    _wanted.add(coord);
    scheduleCoordFetch();
  }

  void scheduleCoordFetch() {
    if (_coordTimer != null) return;
    _coordTimer = Timer(const Duration(milliseconds: 300), () {
      _coordTimer = null;
      final run = _onCoordsWanted;
      if (run != null && mounted) run();
    });
  }

  bool isPackUsed(CustomEmojiPack pack) => _used.contains(pack.key);

  void noteUsed(String key) {
    if (key.isEmpty) return;
    if (_used.isNotEmpty && _used.last == key) return;
    _used.remove(key);
    _used.add(key);
    while (_used.length > usedMax) {
      _used.removeAt(0);
    }
    try {
      _prefs?.setString(kEmojiPacksUsedKey, jsonEncode(_used));
    } catch (_) {}
    _persist();
  }

  String packKeyFor(String code, String url) {
    final pinned = pinnedKeys();
    final own = _ownPubkeys();
    String found = '';
    for (final p in _packsByKey.values) {
      if (own.contains(p.pubkey)) continue;
      for (final e in p.emojis) {
        if (e.shortcode == code && e.url == url) {
          if (found.isEmpty || pinned.contains(p.key)) found = p.key;
          break;
        }
      }
    }
    return found;
  }

  final Set<String> _asked = <String>{};
  bool _askPending = false;
  Timer? _askTimer;
  int _askAt = 0;
  void Function()? _onLookup;

  set onLookup(void Function()? f) {
    _onLookup = f;
    if (f != null && _askPending && _askTimer == null) _scheduleAsk();
  }

  void noteMissing(String code) {
    if (!_kEmojiShortcodeRx.hasMatch(code) ||
        !RegExp(r'[a-zA-Z_]').hasMatch(code)) {
      return;
    }
    if (kBuiltinEmoji.containsKey(code.toLowerCase())) return;
    if (_codeToUrl.containsKey(code)) return;
    if (_asked.contains(code) || _asked.length >= 2000) return;
    _asked.add(code);
    _askPending = true;
    if (_askTimer == null && _onLookup != null) _scheduleAsk();
  }

  void lookupDone({required bool more}) {
    if (!more || !mounted) return;
    String? again;
    for (final code in _asked) {
      if (!_codeToUrl.containsKey(code)) {
        again = code;
        break;
      }
    }
    if (again == null) return;
    _asked.remove(again);
    noteMissing(again);
  }

  void _scheduleAsk() {
    final now = DateTime.now().millisecondsSinceEpoch;
    final wait = _askAt + 60000 - now;
    _askTimer = Timer(Duration(milliseconds: wait > 400 ? wait : 400), () {
      _askTimer = null;
      final run = _onLookup;
      if (!_askPending || run == null || !mounted) return;
      _askPending = false;
      _askAt = DateTime.now().millisecondsSinceEpoch;
      run();
    });
  }

  final Ref _ref;
  SharedPreferences? _prefs;

  /// Loose shortcode → url; [state] is rebuilt from this and [_packsByKey].
  final Map<String, String> _codeToUrl = {};

  /// Pack key (`pubkey:identifier`) → pack.
  final Map<String, CustomEmojiPack> _packsByKey = {};

  /// Subscribed `30030:<pubkey>:<identifier>` refs; newest list wins.
  final Set<String> _userPackRefs = {};
  int _userListTs = 0;

  /// Hydrates the persisted cache so seen emoji render at launch.
  Future<void> _hydrate() async {
    try {
      final prefs = await _ref.read(emojiPrefsProvider.future);
      _prefs = prefs;
      final blocked = _blockedTest();
      final cached = loadCustomEmojiState(prefs,
          skipPack: blocked == null ? null : (k) => blocked('30030:$k'));
      try {
        final used = jsonDecode(prefs.getString(kEmojiPacksUsedKey) ?? '[]');
        if (used is List) {
          _used.addAll(used.whereType<String>().take(usedMax));
        }
      } catch (_) {}
      _codeToUrl.addAll(cached.codeToUrl);
      _tagged.addAll(cached.tagged);
      for (final p in cached.packs) {
        _packsByKey[p.key] = p;
      }
      if (mounted && (_codeToUrl.isNotEmpty || _packsByKey.isNotEmpty)) {
        _publish();
        if (blocked != null) _repointBlocked();
        _schedulePrefetch();
      }
    } catch (_) {
      // Best-effort; an unavailable store yields live-only emoji.
    }
  }

  /// Schedules the debounced image prefetch; best-effort.
  void _schedulePrefetch() {
    try {
      scheduleCustomEmojiPrefetch(_ref.container);
    } catch (_) {
      // Prefetch is a warm-up only; never let it break registration.
    }
  }

  /// Registers a loose emoji (valid shortcode, http(s) url, no built-in shadowing); true if added or changed.
  bool registerEmoji(String? shortcode, String? url) {
    if (shortcode == null || url == null) return false;
    if (!_kEmojiShortcodeRx.hasMatch(shortcode) ||
        !_kEmojiUrlRx.hasMatch(url) ||
        isAvifUrl(url)) {
      return false;
    }
    if (kBuiltinEmoji.containsKey(shortcode.toLowerCase())) return false;
    if (_codeToUrl[shortcode] == url) return false;
    _codeToUrl[shortcode] = url;
    // Cap the loose map at 5000, like the PWA.
    if (_codeToUrl.length > 5000) {
      final victims = _codeToUrl.keys
          .where((k) => !_tagged.contains(k))
          .take(_codeToUrl.length - 5000)
          .toList();
      for (final k in victims) {
        _codeToUrl.remove(k);
      }
    }
    _publish();
    _persist();
    _schedulePrefetch();
    return true;
  }

  /// Ingests `['emoji', shortcode, url]` tags from any inbound event.
  void ingestEmojiTags(List<List<String>> tags) {
    _noteTagCoords(tags);
    var changed = false;
    var marked = false;
    for (final t in tags) {
      if (t.length >= 3 && t[0] == 'emoji') {
        if (registerEmojiQuiet(t[1], t[2])) changed = true;
        if (_codeToUrl[t[1]] == t[2] && _tagged.add(t[1])) {
          marked = true;
          if (_tagged.length > 4000) _tagged.remove(_tagged.first);
        }
        if (t.length >= 4 && !_codeToUrl.containsKey(t[1])) requestPack(t[3]);
      }
    }
    if (changed) {
      _publish();
      _schedulePrefetch();
    }
    if (changed || marked) _persist();
  }

  /// Like [registerEmoji] but defers publish/persist for batch ingest.
  bool registerEmojiQuiet(String? shortcode, String? url) {
    if (shortcode == null || url == null) return false;
    if (!_kEmojiShortcodeRx.hasMatch(shortcode) ||
        !_kEmojiUrlRx.hasMatch(url) ||
        isAvifUrl(url)) {
      return false;
    }
    if (kBuiltinEmoji.containsKey(shortcode.toLowerCase())) return false;
    if (_codeToUrl[shortcode] == url) return false;
    _codeToUrl[shortcode] = url;
    return true;
  }

  /// Stores a kind-30030 pack (newest per key wins) and registers its emoji.
  void storePack(CustomEmojiPack pack) {
    if (pack.pubkey.isEmpty || pack.emojis.isEmpty) return;
    final app = _ref.read(appStateProvider);
    if (pack.pubkey != app.selfPubkey &&
        app.blockedUsers.contains(pack.pubkey)) {
      return;
    }
    final existing = _packsByKey[pack.key];
    if (existing != null && existing.createdAt >= pack.createdAt) return;
    _packsByKey[pack.key] = pack;
    final packBlocked = _isBlockedCoord(EmojiBlock.packCoord(pack));
    if (!packBlocked) {
      for (final e in pack.emojis) {
        registerEmojiQuiet(e.shortcode, e.url);
      }
    }
    _publish();
    if (packBlocked) _repointBlocked();
    _persist();
    _schedulePrefetch();
  }

  /// Records the user's kind-10030 pack list (newest wins); [refs] are `30030:<pubkey>:<identifier>` values.
  void setUserPackRefs(List<String> refs, int createdAt,
      {List<List<String>> inlineEmojiTags = const []}) {
    if (createdAt < _userListTs) return;
    _userListTs = createdAt;
    _userPackRefs
      ..clear()
      ..addAll(refs);
    var changed = false;
    for (final t in inlineEmojiTags) {
      if (t.length >= 3 && t[0] == 'emoji') {
        if (registerEmojiQuiet(t[1], t[2])) changed = true;
      }
    }
    if (changed) _publish();
    _persist();
    scheduleCoordFetch();
  }

  bool isPackSubscribed(CustomEmojiPack pack) =>
      _userPackRefs.contains('30030:${pack.pubkey}:${pack.identifier}');

  /// NIP-30 emoji tags for known custom shortcodes in [content].
  List<List<String>> emojiTagsForContent(String content, {bool anon = false}) {
    if (content.isEmpty || _codeToUrl.isEmpty) return const [];
    final hidden = _hiddenUrls();
    final out = <List<String>>[];
    final added = <String>{};
    for (final m in RegExp(r':([a-zA-Z0-9_]+):').allMatches(content)) {
      final code = m.group(1)!;
      if (added.contains(code)) continue;
      final url = _codeToUrl[code];
      if (url != null && !hidden.contains(url)) {
        added.add(code);
        final packKey = anon ? '' : packKeyFor(code, url);
        if (packKey.isNotEmpty) {
          out.add(['emoji', code, url, '30030:$packKey']);
          noteUsed(packKey);
        } else {
          out.add(['emoji', code, url]);
        }
      }
    }
    return out;
  }

  Set<String> _userBlockedCoords() {
    try {
      return _ref.read(blockedEmojiPacksProvider.notifier).coords;
    } catch (_) {
      return const {};
    }
  }

  GlobalEmojiBlocks _global() {
    try {
      return _ref.read(globalEmojiBlocksProvider);
    } catch (_) {
      return GlobalEmojiBlocks.none;
    }
  }

  Set<String> _globalCoords() => _global().coordSet;

  bool Function(String)? _blockedTest() {
    final user = _userBlockedCoords();
    final global = _globalCoords();
    if (user.isEmpty && global.isEmpty) return null;
    if (user.isEmpty) return global.contains;
    if (global.isEmpty) return user.contains;
    return (c) => user.contains(c) || global.contains(c);
  }

  bool _isBlockedCoord(String coord) => _blockedTest()?.call(coord) ?? false;

  EmojiBlockSt _blockSt() {
    try {
      final list = _ref.read(blockedEmojiPacksProvider);
      final global = _global();
      if (list.isEmpty && global.isEmpty) return EmojiBlockSt.empty;
      final st = EmojiBlock.state(list, _packsByKey.values,
          global: global.coords, globalUrls: global.urls);
      EmojiBlock.learnTags(
          _ref.read(emojiTagCoordsProvider.notifier).asTags(), st);
      return st;
    } catch (_) {
      return EmojiBlockSt.empty;
    }
  }

  Set<String> _hiddenUrls() => _blockSt().urls;

  void _noteTagCoords(List<List<String>> tags) {
    if (!tags.any((t) => t.length >= 4 && t[0] == 'emoji')) return;
    try {
      _ref.read(emojiTagCoordsProvider.notifier).note(tags, _blockedTest());
    } catch (_) {}
  }

  void _repointBlocked() {
    final st = _blockSt();
    if (st.urls.isEmpty) return;
    var changed = false;
    for (final p in _packsByKey.values) {
      if (st.coords.contains(EmojiBlock.packCoord(p))) continue;
      for (final e in p.emojis) {
        if (st.urls.contains(e.url)) continue;
        final cur = _codeToUrl[e.shortcode];
        if (cur != null &&
            st.urls.contains(cur) &&
            registerEmojiQuiet(e.shortcode, e.url)) {
          changed = true;
        }
      }
    }
    if (changed) {
      _publish();
      _persist();
    }
  }

  void blocksChanged() {
    _repointBlocked();
    for (final c in _userBlockedCoords()) {
      if (!_packsByKey.containsKey(c.substring(6))) requestPack(c);
    }
  }

  void unblocked(String coord) {
    if (!EmojiBlock.validCoord(coord)) return;
    final pack = _packsByKey[coord.substring(6)];
    if (pack == null || _isBlockedCoord(coord)) return;
    try {
      final app = _ref.read(appStateProvider);
      if (pack.pubkey != app.selfPubkey &&
          app.blockedUsers.contains(pack.pubkey)) {
        return;
      }
    } catch (_) {}
    var changed = false;
    for (final e in pack.emojis) {
      if (!_codeToUrl.containsKey(e.shortcode) &&
          registerEmojiQuiet(e.shortcode, e.url)) {
        changed = true;
      }
    }
    if (changed) {
      _publish();
      _persist();
    }
  }

  bool applyGlobalBlocks(Object? ep, Object? epu) {
    try {
      final g = _ref.read(globalEmojiBlocksProvider.notifier);
      final before = _globalCoords();
      if (!g.apply(ep, epu)) return false;
      _repointBlocked();
      final kept = _globalCoords();
      for (final c in before) {
        if (!kept.contains(c)) unblocked(c);
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  void clearAll() {
    // Cancel a pending write so it can't re-persist what we wipe.
    _persistTimer?.cancel();
    _persistTimer = null;
    _codeToUrl.clear();
    _tagged.clear();
    _asked.clear();
    _packsByKey.clear();
    _userPackRefs.clear();
    _userListTs = 0;
    _used.clear();
    _wanted.clear();
    _coordsTried.clear();
    _coordTimer?.cancel();
    _coordTimer = null;
    if (mounted) state = CustomEmojiState.empty;
    final prefs = _prefs;
    if (prefs != null) {
      prefs.remove(kCustomEmojiMapKey);
      prefs.remove(kCustomEmojiPacksKey);
      prefs.remove(kCustomEmojiPinnedKey);
      prefs.remove(kEmojiPacksUsedKey);
    }
  }

  /// Rebuilds the immutable snapshot, newest packs first.
  void _publish() {
    if (!mounted) return;
    final packs = _packsByKey.values.toList()
      ..sort((a, b) => b.createdAt.compareTo(a.createdAt));
    state = CustomEmojiState(
      codeToUrl: Map.unmodifiable(_codeToUrl),
      packs: List.unmodifiable(packs),
    );
  }

  Timer? _persistTimer;

  /// Schedules a throttled persist so bursts write once.
  void _persist() {
    // Throttle, not debounce, so a steady trickle still gets written.
    if (_persistTimer != null) return;
    _persistTimer = Timer(const Duration(seconds: 2), () {
      _persistTimer = null;
      _persistNow();
    });
  }

  @override
  void dispose() {
    _askTimer?.cancel();
    _askTimer = null;
    _coordTimer?.cancel();
    _coordTimer = null;
    if (customEmojiMissingSink == noteMissing) customEmojiMissingSink = null;
    // Flush a pending write so teardown never loses registrations.
    if (_persistTimer != null) {
      _persistTimer!.cancel();
      _persistTimer = null;
      _persistNow();
    }
    super.dispose();
  }

  /// Persists both caches in the PWA shape: loose map ≤5000, packs newest-first ≤200.
  void _persistNow() {
    final prefs = _prefs;
    if (prefs == null) return;
    try {
      final mapEntries = <List<Object>>[
        for (final e in _codeToUrl.entries)
          if (!_tagged.contains(e.key)) [e.key, e.value],
        for (final e in _codeToUrl.entries)
          if (_tagged.contains(e.key)) [e.key, e.value, 1],
      ];
      final kept = mapEntries.length > 5000
          ? mapEntries.sublist(mapEntries.length - 5000)
          : mapEntries;
      prefs.setString(kCustomEmojiMapKey, jsonEncode(kept));
      final pinned = <CustomEmojiPack>[];
      final keptKeys = <String>{};
      for (final k in pinnedKeys()) {
        if (pinned.length >= pinnedMax) break;
        final p = _packsByKey[k];
        if (p != null && keptKeys.add(k)) pinned.add(p);
      }
      final packs = <CustomEmojiPack>[
        for (final p in _packsByKey.values)
          if (!keptKeys.contains(p.key)) p,
      ];
      packs.sort((a, b) => b.createdAt.compareTo(a.createdAt));
      final capped = packs.length > 200 ? packs.sublist(0, 200) : packs;
      Map<String, Object> packMap(CustomEmojiPack p) => {
                'pubkey': p.pubkey,
                'identifier': p.identifier,
                'title': p.title,
                'created_at': p.createdAt,
                'emojis': p.emojis
                    .map((e) => {'shortcode': e.shortcode, 'url': e.url})
                    .toList(),
              };
      prefs.setString(
          kCustomEmojiPinnedKey, jsonEncode(pinned.map(packMap).toList()));
      prefs.setString(
          kCustomEmojiPacksKey, jsonEncode(capped.map(packMap).toList()));
    } catch (_) {
      // Quota or serialization failures are non-fatal.
    }
  }
}

/// The live custom-emoji store fed by the controller's NIP-30 subscription.
final liveCustomEmojiProvider =
    StateNotifierProvider<LiveCustomEmojiNotifier, CustomEmojiState>(
  (ref) => LiveCustomEmojiNotifier(ref),
);

class _BitchatRxEntry {
  _BitchatRxEntry(this.nym);
  final Set<String> ids = <String>{};
  String nym;
}

class _BitchatRxPending {
  _BitchatRxPending({
    required this.id,
    required this.pubkey,
    required this.createdAt,
    required this.shortId,
    required this.emoji,
    required this.key,
    required this.nym,
    this.quiet = false,
  });
  final String id;
  final String pubkey;
  final int createdAt;
  final String shortId;
  final String emoji;
  final String key;
  final String nym;
  final bool quiet;
  int at = 0;
}
