import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:crypto/crypto.dart' show sha256;
import 'package:flutter/foundation.dart'
    show kIsWeb, visibleForTesting;

import '../../core/constants/relays.dart';
import '../../core/constants/storage_keys.dart';
import '../../core/crypto/keys.dart' as keys;
import '../../core/crypto/nym_sync_builder.dart';
import '../../models/channel.dart' show kDefaultChannel;
import '../../models/settings.dart';
import '../../features/chat_tools/chat_tools.dart'
    show ChatToolsKeys, trimSavedPayload;
import '../../features/chat_nav/chat_nav.dart'
    show ChatNavKeys, markStoreNorm, trimPinnedPayload;
import '../../features/sidebar_folders/folders.dart'
    show FoldersKeys, trimFoldersPayload;
import '../../features/groups/group_invited.dart';
import '../../features/groups/group_invites.dart';
import '../../features/sync/sync_merge.dart'
    show
        SyncMergeCaps,
        colWire,
        kColWire,
        kSetSuffix,
        kStampedPrefs,
        kSyncedSets,
        prefFp,
        prefRowStamp,
        setRealign,
        setRowStamp,
        setShed,
        setWires,
        tsMapNorm, marksMerge, tsMapMerge;
import '../../features/pms/pm_logic.dart';
import '../../features/away/away_sync.dart';
import '../../features/toasts/event_toast_settings_store.dart';
import '../../features/media_notes/media_notes.dart' show parseSpeed, speedWire;
import '../../features/sync/pref_stamps.dart';
import '../../features/sync/privacy_row.dart';
import '../../features/sync/set_stamps.dart';
import '../../features/sync/sync_rows.dart';
import '../../features/relays/relay_add.dart';
import '../../features/relays/relay_block.dart';
import '../attest/attest_badge.dart' show normalizeAppVerifiedFilter;
import '../filter/filter_packs.dart' show kFilterPackIds;
import '../../features/chat_lock/chat_lock.dart'
    show ChatLockKeys, trimLockedPayload;
import '../../features/groups/group_logic.dart'
    show kPmDepositQueueMax, kPmDepositFlushMs, kPmDepositFlushJitterMs,
        kPmDepositBacklogMs, kPmDepositBatchMin, kPmDepositBatchMax;
import '../../features/groups/wrap_outbox.dart';
import '../../core/crypto/pq.dart' as pq;
import '../../features/identity/pq_registry.dart'
    show pqRootCandidates, pqSelfCandidates;
import '../../features/identity/pq_root.dart';
import '../nostr/event_signer.dart';
import '../storage/key_value_store.dart';
import 'api_client.dart';
import 'api_config.dart';
import 'd1_cursor.dart';
import '../../features/emoji/emoji_block.dart';
import '../../features/reports/report_record.dart';
import '../../core/utils/isolate_gate.dart';

const int kPmDepositRetryBaseMs = 2000;

const int kPmDepositRetryMaxMs = 120000;

const int kPmDepositMaxAttempts = 5;

const int kPmDepositMaxAgeMs = 7 * 24 * 60 * 60 * 1000;

const int kPmDepositPersistMs = 300;

const String kPmDepositStoreKey = 'pmDepositQueue';

const String kCallsDTag = 'nymchat-calls';

const String kGroupToolsDTag = 'nymchat-grouptools';

typedef ArchiveReplay = Future<Map<String, String>> Function(
    List<Map<String, dynamic>> wraps);

class _PmPage {
  _PmPage({
    required this.events,
    required this.rows,
    required this.oldest,
    required this.hasMore,
  });
  final List<Map<String, dynamic>> events;
  final int rows;
  final int oldest;
  final bool hasMore;
}

class _HeldWrap {
  _HeldWrap({
    required this.id,
    required this.wrap,
    required this.since,
    required this.persist,
    required this.after,
    required this.keys,
  });
  final String id;
  final Map<String, dynamic> wrap;
  final int since;
  final bool persist;
  final String? after;
  final List<String> keys;
}

class _Deposit {
  _Deposit(this.wrap, this.tier, this.seq, this.at, this.tries);

  final Map<String, dynamic> wrap;
  final int tier;
  final int seq;
  final int at;
  int tries;

  String get id => wrap['id'] as String;

  Map<String, dynamic> toJson() =>
      {'ev': wrap, 'tier': tier, 'seq': seq, 'at': at, 'tries': tries};
}

/// Cross-device `/api/storage` sync (settings, profile mirror, PM archive); every call is lazy and best-effort.
class StorageSync {
  StorageSync({
    required this._api,
    required this._signer,
    required String pubkey,
    required bool durableIdentity,
    this._kv,
    DateTime Function()? now,
  })  : _pubkey = pubkey.toLowerCase(),
        _durable = durableIdentity,
        _now = now ?? DateTime.now;

  final DateTime Function() _now;

  final ApiClient _api;
  final EventSigner _signer;
  final String _pubkey;

  /// KV store for synced prefs; null restricts the payload to the typed [Settings] subset.
  final KeyValueStore? _kv;

  /// Lazily opened fallback for [_kv], so legacy construction doesn't publish a stripped payload.
  KeyValueStore? _openedKv;
  bool _kvOpenAttempted = false;

  Future<KeyValueStore?> _kvOrOpen() async {
    if (_kv != null) return _kv;
    if (!_kvOpenAttempted) {
      _kvOpenAttempted = true;
      try {
        _openedKv = await KeyValueStore.open();
      } catch (_) {
        // No SharedPreferences backend: keep the typed-[Settings] subset.
      }
    }
    return _openedKv;
  }

  /// True for a logged-in identity; ephemeral identities skip the durable PM archive.
  final bool _durable;

  bool get durableIdentity => _durable;

  // Synced vs device-local settings

  /// Section to keys map (PWA `NYM_SETTINGS_SECTION_KEYS`); each section is its own encrypted category, else `misc`.
  static const Set<String> neverSyncedKeys = {
    'connectionMode',
    'relayUrl',
    'relayDirectMode',
    'relayDirectAck',
    'relayFallbackNoticeOff',
    'meshEnabled',
    'meshGhostMode',
    'ghostMode',
    'attestAuthority',
    'sidebarSectionCollapsed',
    'settingsSectionsCollapsed',
    'settingsSectionsSplit',
    'globalEmojiBlocks',
    'globalEmojiBlockUrls',
    'aiConsent',
    'aiTranslateConsent',
    'autoEphemeral',
    'vault',
    'screenSecurity',
    'incognitoKeyboard',
    'syncDevice',
    'pqDeviceId',
    'backgroundConnectivity',
    'backgroundConnectivityChosen',
    'backgroundConnectivityTs',
    'backgroundConnectivityFp',
    'rememberSearches',
  };

  static const Map<String, List<String>> syncedSectionKeys = {
    'appearance': [
      'theme',
      'sound',
      'autoscroll',
      'showTimestamps',
      'timeFormat',
      'dateFormat',
      'blurOthersImages',
      'chatLayout',
      'chatViewMode',
      'columnsLayout',
      'nickStyle',
      'colorMode',
      'wallpaperType',
      'wallpaperCustomUrl',
      'textSize',
      'transparencyEnabled',
      'columnsWallpaper',
      'sidebarSectionOrder',
      // Filed under `appearance` as in the PWA, so it never lives in two categories.
      'uiLanguage',
      'colorfulMessages',
      'colorfulMessagesTs',
      'pubkeyFormat',
      'pubkeyFormatTs',
      'largeTargets',
      'largeTargetsTs',
      'highContrast',
      'highContrastTs',
      'sidebarChannelsMode',
      'sidebarChannelsModeTs',
      'streetDetail',
    ],
    'privacy': [
      'blockedUsers',
      'friends',
      'blockedKeywords',
      'blockedChannels',
      'blockedEmojiPacks',
      'blockedRelays',
      'addedRelays',
      'hiddenChannels',
      'lightningAddress',
      'dmForwardSecrecyEnabled',
      'dmTTLSeconds',
      'readReceiptsEnabled',
      'readReceiptsScope',
      'typingIndicatorsEnabled',
      'typingIndicatorsScope',
      'acceptPMs',
      'acceptCalls',
      'showStatus',
      'channelCounts',
      'powDifficulty',
      'appVerifiedFilter',
      'filterPacks',
      'encryptAtRestPreferred',
      'remotePanic',
      'spamFilterEnabled',
      'spamFilterAggressive',
      'firstMsgFilter',
      'spamFilterTs',
    ],
    'messaging': [
      'groupChatPMOnlyMode',
      'threadsEnabled',
      'translateLanguage',
      'translateFavoriteLanguages',
      'emojiPackFavorites',
      'emojiCategoryFavorites',
      'favoriteGifs',
      'recentEmojis',
      'gesturesEnabled',
      'swipeLeftAction',
      'swipeRightAction',
      'swipeThreshold',
      'swipeReactEmoji',
      'swipeReactEmojiTs',
      'hoverActions',
      'notificationsEnabled',
      'groupNotifyMentionsOnly',
      'threadNotifyMentionsOnly',
      'notifyFriendsOnly',
      'eventToasts',
      'syncMLSHistory',
      'seenCalls',
      'hidePreviews',
      'hidePreviewsTs',
      'voiceSpeed',
      'voiceSpeedTs',
      'keepCallHistory',
      'keepCallHistoryTs',
    ],
    'channels': [
      'pinnedChannels',
      'userJoinedChannels',
      'sortByProximity',
      'pinnedLandingChannel',
      'hideNonPinned',
      'closedPMs',
      'leftGroups',
      'closedPMTimes',
      'leftGroupTimes',
      'leftGroupRoles',
    ],
    'data': [
      'lowDataMode',
      'cachePMs',
      'tutorialSeen',
      'botPmWelcomed',
      'botPmClearedAt',
      'botMaxRuns',
      'botAnonEnabled',
      'botProModel',
      'reportedTargets',
      'coverTraffic',
      'keepServerHistory',
      'strictForwardSecrecy',
      'meshPrefer',
      'meshGateway',
      'meshCover',
      'meshWifi',
    ],
  };

  static final Map<String, String> sectionLookup = () {
    final out = <String, String>{};
    syncedSectionKeys.forEach((section, keys) {
      for (final k in keys) {
        out[k] = section;
      }
    });
    kStampedPrefs.forEach((name, keys) {
      final section = out[keys.first];
      if (section == null) return;
      out.putIfAbsent('${name}Ts', () => section);
      out.putIfAbsent('${name}Fp', () => section);
    });
    for (final name in kSyncedSets.keys) {
      final section = out[name];
      if (section != null) out.putIfAbsent('$name$kSetSuffix', () => section);
    }
    final cols = out['columnsLayout'];
    if (cols != null) out.putIfAbsent(kColWire, () => cols);
    return out;
  }();

  void forgetPublishedSets(Iterable<String> names) {
    for (final name in names) {
      final section = sectionLookup[name];
      if (section == null) continue;
      final dTag = sectionCategory(section);
      _publishedSectionJson.remove(dTag);
      _rows.forgetSynced(d1Category(dTag));
      _repairRows.add(dTag);
    }
  }

  static Map<String, List<dynamic>> syncedSetLists(KeyValueStore kv) => {
        'blockedUsers': _kvJsonList(kv, StorageKeys.blocked),
        'friends': _kvJsonList(kv, StorageKeys.friends),
        'blockedKeywords': _kvJsonList(kv, StorageKeys.blockedKeywords),
        'blockedChannels': _kvJsonList(kv, StorageKeys.blockedChannels),
        'hiddenChannels': _kvJsonList(kv, StorageKeys.hiddenChannels),
        'pinnedChannels': _kvJsonList(kv, StorageKeys.pinnedChannels),
        'userJoinedChannels': _kvJsonList(kv, StorageKeys.userJoinedChannels),
        'translateFavoriteLanguages':
            _kvJsonList(kv, StorageKeys.translateFavorites),
        'emojiPackFavorites': _kvJsonList(kv, StorageKeys.emojiPackFavorites),
        'emojiCategoryFavorites':
            _kvJsonList(kv, StorageKeys.emojiCategoryFavorites),
        'favoriteGifs': _favoriteGifsForSync(kv),
        EmojiBlock.syncField: _blockedEmojiPacksForSync(kv),
      };

  void forgetPublishedPrefs(Iterable<String> names) {
    for (final name in names) {
      final keys = kStampedPrefs[name];
      final section = keys == null ? null : sectionLookup[keys.first];
      if (section == null) continue;
      final dTag = sectionCategory(section);
      _publishedSectionJson.remove(dTag);
      _rows.forgetSynced(d1Category(dTag));
      _repairRows.add(dTag);
    }
  }

  /// Only identity key material stays device-local; no key, salt or credential leaves the device.
  static const Set<String> deviceLocalKeys = {
    'vault', // Keypair/secret material never leaves the device.
  };

  /// Routing category `nymchat-settings-<section>`, carried inside the blob as `__cat`.
  static String sectionCategory(String section) => 'nymchat-settings-$section';

  /// Opaque per-account D1 column `nymchat-<sha256("<pubkey>:d1:<dTag>")>`, hiding group membership.
  String d1Category(String dTag) =>
      'nymchat-${_sha256Hex('$_pubkey:d1:$dTag')}';

  // Encrypted settings sync

  /// Per-section payloads with PWA field names and `v: 2`; [kv], [extras] and landing/seen-call inputs are optional.
  static Map<String, Map<String, dynamic>> buildSectionPayloads(
    Settings s, {
    String? pinnedLandingChannelJson,
    Map<String, dynamic>? seenCalls,
    KeyValueStore? kv,
    String? selfPubkey,
    Map<String, dynamic>? extras,
    int? stampSetsAt,
  }) {
    // The flat synced payload with PWA field names.
    final flat = <String, dynamic>{
      'theme': s.theme.id,
      'sound': s.sound,
      'autoscroll': s.autoscroll,
      'showTimestamps': s.showTimestamps,
      'timeFormat': s.timeFormat,
      'dateFormat': s.dateFormat,
      'chatLayout': s.chatLayout,
      'chatViewMode': s.chatViewMode,
      'columnsLayout': kv != null
          ? _kvJsonList(kv, StorageKeys.columnsLayout)
          : const <dynamic>[],
      'columnsWallpaper': s.columnsWallpaper,
      'nickStyle': s.nickStyle,
      'colorMode': s.colorMode.name,
      'wallpaperType': s.wallpaperType,
      'textSize': s.textSize,
      'transparencyEnabled': s.transparencyEnabled,
      'dmForwardSecrecyEnabled': s.dmForwardSecrecyEnabled,
      'dmTTLSeconds': s.dmTtlSeconds,
      'readReceiptsEnabled': s.readReceiptsScope != 'disabled',
      'readReceiptsScope': s.readReceiptsScope,
      'typingIndicatorsEnabled': s.typingIndicatorsScope != 'disabled',
      'typingIndicatorsScope': s.typingIndicatorsScope,
      'acceptPMs': s.acceptPMs,
      'acceptCalls': s.acceptCalls,
      'showStatus': _showStatusForSync(s.showStatus),
      'channelCounts': s.channelCounts,
      'groupChatPMOnlyMode': s.groupChatPMOnlyMode,
      'threadsEnabled': s.threadsEnabled,
      'translateLanguage': s.translateLanguage,
      'gesturesEnabled': s.gesturesEnabled,
      'swipeLeftAction': s.swipeLeftAction,
      'swipeRightAction': s.swipeRightAction,
      'swipeThreshold': s.swipeThreshold,
      'swipeReactEmoji': s.swipeReactEmoji,
      'hoverActions': s.hoverActions,
      'notificationsEnabled': s.notificationsEnabled,
      'syncMLSHistory': s.syncMLSHistory,
      'sortByProximity': s.sortByProximity,
      'hideNonPinned': s.hideNonPinned,
      'lowDataMode': s.lowDataMode,
      'cachePMs': s.cachePMs,
      'uiLanguage': s.uiLanguage,
      'hidePreviews': s.hidePreviews,
      'colorfulMessages': s.colorfulMessages,
      'largeTargets': s.largeTargets,
      'highContrast': s.highContrast,
      'sidebarChannelsMode': s.sidebarChannelsMode,
    };

    if (kv != null) {
      // KV-backed synced prefs; image blur syncs as true | false | 'friends'.
      flat['blurOthersImages'] = _blurForSync(kv, selfPubkey);
      flat['wallpaperCustomUrl'] =
          kv.getString(StorageKeys.wallpaperCustomUrl) ?? '';
      // Sidebar order falls back to the default section ids.
      flat['sidebarSectionOrder'] = _sidebarOrderForSync(kv);
      // Moderation and social lists, stored as JSON arrays in KV.
      flat['blockedUsers'] = _kvJsonList(kv, StorageKeys.blocked);
      flat['friends'] = _kvJsonList(kv, StorageKeys.friends);
      flat['blockedKeywords'] = _kvJsonList(kv, StorageKeys.blockedKeywords);
      flat['blockedChannels'] = _kvJsonList(kv, StorageKeys.blockedChannels);
      flat[EmojiBlock.syncField] = _blockedEmojiPacksForSync(kv);
      flat['blockedRelays'] = _blockedRelaysForSync(kv);
      flat['addedRelays'] = _addedRelaysForSync(kv);
      flat['hiddenChannels'] = _kvJsonList(kv, StorageKeys.hiddenChannels);
      flat['pinnedChannels'] = _kvJsonList(kv, StorageKeys.pinnedChannels);
      flat['userJoinedChannels'] =
          _kvJsonList(kv, StorageKeys.userJoinedChannels);
      // Closed-PM and left-group read state.
      flat['closedPMs'] = _kvJsonList(kv, StorageKeys.closedPms);
      flat['leftGroups'] = const <dynamic>[];
      flat['closedPMTimes'] = _kvJsonMap(kv, StorageKeys.closedPmTimes);
      flat['leftGroupTimes'] = <String, dynamic>{};
      flat['leftGroupRoles'] = <String, dynamic>{};
      // Per-pubkey lightning address, falling back to the global key, so a null never overwrites another device's.
      flat['lightningAddress'] = selfPubkey == null
          ? kv.getString(StorageKeys.lightningAddressGlobal)
          : kv.getString(StorageKeys.lightningAddressFor(selfPubkey)) ??
              kv.getString(StorageKeys.lightningAddressGlobal);
      flat['powDifficulty'] =
          kv.getInt(StorageKeys.powDifficulty, defaultValue: 0);
      // Only the non-sensitive at-rest hint is synced.
      flat['encryptAtRestPreferred'] =
          kv.getBool(StorageKeys.encryptAtRestPref);
      flat['remotePanic'] = kv.getBool(StorageKeys.remotePanic);
      flat['translateFavoriteLanguages'] =
          _kvJsonList(kv, StorageKeys.translateFavorites);
      flat['emojiPackFavorites'] =
          _kvJsonList(kv, StorageKeys.emojiPackFavorites);
      flat['emojiCategoryFavorites'] =
          _kvJsonList(kv, StorageKeys.emojiCategoryFavorites);
      final gifs = _favoriteGifsForSync(kv);
      if (gifs.isNotEmpty) {
        // Absent when empty, as in the PWA.
        flat['favoriteGifs'] = gifs;
      }
      flat['recentEmojis'] =
          _kvJsonList(kv, StorageKeys.recentEmojis).take(24).toList();
      // Publish swipe-react only for a real pick, with its timestamp, so defaults never clobber another device.
      if ((kv.getString(StorageKeys.swipeReactEmoji) ?? '').isEmpty) {
        flat.remove('swipeReactEmoji');
      } else {
        flat['swipeReactEmojiTs'] =
            kv.getInt(StorageKeys.swipeReactEmojiTs, defaultValue: 0);
      }
      flat['groupNotifyMentionsOnly'] =
          kv.getString(StorageKeys.groupNotifyMentionsOnly) == 'true';
      flat['threadNotifyMentionsOnly'] =
          kv.getString(StorageKeys.threadNotifyMentionsOnly) == 'true';
      flat['notifyFriendsOnly'] =
          kv.getString(StorageKeys.notifyFriendsOnly) == 'true';
      if (kv.contains(StorageKeys.eventToasts)) {
        flat['eventToasts'] = readEventToastSettings(kv).toJson();
      }
      flat['tutorialSeen'] = kv.getString(StorageKeys.tutorialSeen) == 'true';
      flat['botPmWelcomed'] = kv.getString(StorageKeys.botpmWelcomed) == 'true';
      flat['botPmClearedAt'] =
          kv.getInt(StorageKeys.botpmClearedAt, defaultValue: 0);
      flat['botMaxRuns'] = kv.getInt(StorageKeys.botpmMaxRuns, defaultValue: 0);
      flat['botProModel'] = kv.getString(StorageKeys.botpmProModel) ?? '';
      flat[ReportRecord.syncField] = _reportedTargetsForSync(kv);
      flat['streetDetail'] = kv.getString(StorageKeys.streetDetail) != '0';
      flat['coverTraffic'] = kv.getBool(StorageKeys.coverTraffic);
      flat['keepServerHistory'] =
          kv.getBool(StorageKeys.keepServerHistory, defaultValue: true);
      flat['strictForwardSecrecy'] =
          kv.getBool(StorageKeys.strictForwardSecrecy);
      flat['meshPrefer'] = kv.getBool(StorageKeys.meshPrefer, defaultValue: true);
      flat['meshGateway'] = !kv.getBool(StorageKeys.meshGatewayOff);
      flat['meshCover'] = kv.getBool(StorageKeys.meshCover);
      flat['meshWifi'] = !kv.getBool(StorageKeys.meshWifiOff);
      flat['appVerifiedFilter'] =
          normalizeAppVerifiedFilter(kv.getString(StorageKeys.appVerifiedFilter));
      flat['filterPacks'] = _kvJsonList(kv, StorageKeys.filterPacks)
          .where(kFilterPackIds.contains)
          .toList();
      flat['botAnonEnabled'] = kv.getString(StorageKeys.botAnonEnabled) == 'true';
      final stamps = PrefStamps.read(kv);
      flat['spamFilterEnabled'] =
          kv.getBool(StorageKeys.spamFilterEnabled, defaultValue: true);
      flat['spamFilterAggressive'] =
          kv.getBool(StorageKeys.spamFilterAggressive, defaultValue: true);
      flat['firstMsgFilter'] =
          kv.getBool(StorageKeys.firstMsgFilter, defaultValue: true);
      flat['spamFilterTs'] = stamps['spamFilter'] ?? 0;
      flat['hidePreviewsTs'] = stamps['hidePreviews'] ?? 0;
      flat['colorfulMessagesTs'] = stamps['colorfulMessages'] ?? 0;
      flat['largeTargetsTs'] = stamps['largeTargets'] ?? 0;
      flat['highContrastTs'] = stamps['highContrast'] ?? 0;
      flat['sidebarChannelsModeTs'] = stamps['sidebarChannelsMode'] ?? 0;
      flat['pubkeyFormat'] =
          kv.getString(StorageKeys.pubkeyFormat) == 'hex' ? 'hex' : 'npub';
      flat['pubkeyFormatTs'] = stamps['pubkeyFormat'] ?? 0;
      flat['voiceSpeed'] =
          speedWire(parseSpeed(kv.getString(StorageKeys.voiceSpeed)));
      flat['voiceSpeedTs'] = stamps['voiceSpeed'] ?? 0;
      flat['keepCallHistory'] =
          kv.getString(StorageKeys.keepCallHistory) != 'off';
      flat['keepCallHistoryTs'] = stamps['keepCallHistory'] ?? 0;
    }

    // Landing channel: threaded JSON, then KV, then the PWA default; omitted without [kv] when invalid.
    final landing = _parsePinnedLandingChannel(pinnedLandingChannelJson) ??
        (kv == null
            ? null
            : _parsePinnedLandingChannel(
                    kv.getString(StorageKeys.pinnedLandingChannel)) ??
                {'type': 'geohash', 'geohash': 'nymchat'});
    if (landing != null) {
      flat['pinnedLandingChannel'] = landing;
    }

    // Seen-call map `{callId: {t,s}}` in `messaging` when the caller passes one.
    if (seenCalls != null) {
      flat['seenCalls'] = seenCalls;
    }

    // Controller-owned state overrides the defaults above.
    if (extras != null) {
      extras.forEach((k, v) => flat[k] = v);
    }

    if (kv != null && stampSetsAt != null) {
      final lists = <String, List<dynamic>>{
        for (final name in kSyncedSets.keys)
          name: flat[name] is List ? flat[name] as List : const [],
      };
      final states = SetStamps.observe(kv, lists, stampSetsAt);
      flat.addAll(setWires({...lists, ...flat}, states));
    }

    if (kv != null) {
      final stamps = PrefStamps.read(kv);
      kStampedPrefs.forEach((name, keys) {
        if (!keys.any(flat.containsKey)) return;
        flat['${name}Ts'] = stamps[name] ?? 0;
        flat['${name}Fp'] = prefFp(flat, keys);
      });
    }

    final cols = flat['columnsLayout'];
    if (kv != null && stampSetsAt != null && cols is List) {
      final ts = flat['columnsLayoutTs'] is int ? flat['columnsLayoutTs'] as int : 0;
      flat[kColWire] = colWire(ColStamps.observe(kv, cols, stampSetsAt, ts), cols, ts);
    }

    final lookup = sectionLookup;

    flat.removeWhere((key, _) => neverSyncedKeys.contains(key));
    final out = <String, Map<String, dynamic>>{};
    flat.forEach((key, value) {
      final section = lookup[key] ?? 'misc';
      (out[section] ??= <String, dynamic>{'v': 2})[key] = value;
    });
    return out;
  }

  /// `showStatus` on the wire: `true | false | 'friends'`.
  static dynamic _showStatusForSync(String showStatus) {
    if (showStatus == 'false') return false;
    if (showStatus == 'friends') return 'friends';
    return true;
  }

  static Map<String, Map<String, int>> _blockedRelaysForSync(
      KeyValueStore kv) {
    Object? raw;
    try {
      final s = kv.getString(StorageKeys.blockedRelays);
      if (s != null && s.isNotEmpty) raw = jsonDecode(s);
    } catch (_) {
      raw = null;
    }
    return RelayBlock.norm(raw, DateTime.now().millisecondsSinceEpoch);
  }

  static List<String> _addedRelaysForSync(KeyValueStore kv) {
    Object? raw;
    try {
      final s = kv.getString(StorageKeys.addedRelays);
      if (s != null && s.isNotEmpty) raw = jsonDecode(s);
    } catch (_) {
      raw = null;
    }
    return RelayAdd.norm(raw, defaults: RelayConfig.defaultRelays);
  }

  /// Decodes a KV JSON array; anything else is empty.
  static List<dynamic> _kvJsonList(KeyValueStore kv, String key) {
    final raw = kv.getString(key);
    if (raw == null || raw.isEmpty) return const [];
    try {
      final decoded = jsonDecode(raw);
      if (decoded is List) return decoded;
    } catch (_) {
      // Corrupt JSON: treat as empty.
    }
    return const [];
  }

  /// Decodes a KV JSON object; anything else is empty.
  static Map<String, int> _reportedTargetsForSync(KeyValueStore kv) {
    try {
      final raw = kv.getString(ReportRecord.storeKey);
      if (raw == null || raw.isEmpty) return const {};
      return ReportRecord.merge(jsonDecode(raw), null);
    } catch (_) {
      return const {};
    }
  }

  static List<Map<String, Object>> _blockedEmojiPacksForSync(KeyValueStore kv) {
    try {
      final raw = kv.getString(EmojiBlock.settingsKey);
      if (raw == null || raw.isEmpty) return const [];
      return [for (final e in EmojiBlock.normalize(jsonDecode(raw))) e.toJson()];
    } catch (_) {
      return const [];
    }
  }

  static Map<String, dynamic> _kvJsonMap(KeyValueStore kv, String key) {
    final raw = kv.getString(key);
    if (raw == null || raw.isEmpty) return <String, dynamic>{};
    try {
      final decoded = jsonDecode(raw);
      if (decoded is Map) return Map<String, dynamic>.from(decoded);
    } catch (_) {
      // Corrupt JSON: treat as empty.
    }
    return <String, dynamic>{};
  }

  /// Image-blur wire value: per-pubkey key, then global, defaulting to blur.
  static dynamic _blurForSync(KeyValueStore kv, String? selfPubkey) {
    String? v;
    if (selfPubkey != null && selfPubkey.isNotEmpty) {
      v = kv.getString(StorageKeys.imageBlurFor(selfPubkey));
    }
    v ??= kv.getString(StorageKeys.imageBlur);
    if (v == null) return true; // Default to blur.
    if (v == 'friends') return 'friends';
    return v == 'true';
  }

  /// Stored sidebar order, else `['channels','pms','nyms']`.
  static List<dynamic> _sidebarOrderForSync(KeyValueStore kv) {
    final stored = _kvJsonList(kv, StorageKeys.sidebarSectionOrder);
    if (stored.isNotEmpty) return stored;
    return const ['channels', 'pms', 'nyms'];
  }

  /// Favorite GIFs normalized to `{url, title}`, capped at 100.
  static List<Map<String, dynamic>> _favoriteGifsForSync(KeyValueStore kv) {
    final out = <Map<String, dynamic>>[];
    for (final g in _kvJsonList(kv, StorageKeys.favoriteGifs)) {
      if (g is! Map || g['url'] is! String) continue;
      out.add({
        'url': g['url'],
        'title': g['title'] is String ? g['title'] : '',
      });
      if (out.length >= 100) break;
    }
    return out;
  }

  /// Normalized `{type, geohash}` landing channel, or null when absent or invalid; `type` defaults to 'geohash'.
  static Map<String, dynamic>? _parsePinnedLandingChannel(String? raw) {
    if (raw == null) return null;
    final trimmed = raw.trim();
    if (trimmed.isEmpty) return null;
    try {
      final m = jsonDecode(trimmed);
      if (m is Map &&
          m['geohash'] is String &&
          (m['geohash'] as String).isNotEmpty) {
        final type = m['type'] is String ? m['type'] as String : 'geohash';
        return {'type': type, 'geohash': m['geohash'] as String};
      }
    } catch (_) {
      // Corrupt JSON: omit rather than poison the channels section.
    }
    return null;
  }

  /// Publishes changed settings sections to D1 encrypted to self with `__cat`; returns the sections sent; never throws.
  Future<Set<String>> settingsSet(
    Settings settings, {
    String? pinnedLandingChannelJson,
    Map<String, dynamic>? seenCalls,
    Map<String, dynamic>? extras,
    Map<String, int>? channelActivity,
  }) async {
    final sent = <String>{};
    settingsFailed = <String>{};
    settingsOversize = <String>{};
    final sections = buildSectionPayloads(
      settings,
      pinnedLandingChannelJson: pinnedLandingChannelJson,
      seenCalls: seenCalls,
      kv: await _kvOrOpen(),
      selfPubkey: _pubkey,
      extras: extras,
      stampSetsAt: DateTime.now().millisecondsSinceEpoch,
    );
    for (final entry in sections.entries) {
      // The real category rides inside the blob as `__cat`; only channels carries a trim fn.
      final ok = await _publishCategoryWrap(
        Map<String, dynamic>.of(entry.value),
        sectionCategory(entry.key),
        trim: switch (entry.key) {
          'channels' => channelsTrimmer(channelActivity ?? const {}),
          'messaging' => trimMessagingSection,
          _ => null,
        },
      );
      if (ok) sent.add(entry.key);
      if (_lastRowResult == _rowFailed) settingsFailed.add(entry.key);
      if (_lastRowOversize) settingsOversize.add(entry.key);
    }
    final ping = sent.toList();
    final join = onJoinSettingsPing;
    if (join != null) {
      try {
        if (await join()) ping.add(FoldersKeys.section);
      } catch (_) {}
    }
    await publishSettingsChangedPing(ping);
    return sent;
  }

  Set<String> settingsFailed = <String>{};

  Set<String> settingsOversize = <String>{};

  /// Stable id for this client, so a device ignores its own ping echo.
  String? _syncInstanceIdCache;
  String get syncInstanceId =>
      _syncInstanceIdCache ??= '$syncDeviceId.${Random().nextInt(1 << 32).toRadixString(36)}'
          '${DateTime.now().millisecondsSinceEpoch.toRadixString(36)}';

  String _syncDeviceId = '';

  String get syncDeviceId => _syncDeviceId.isNotEmpty
      ? _syncDeviceId
      : (_syncDeviceId = '${Random().nextInt(1 << 32).toRadixString(36)}'
          '${DateTime.now().millisecondsSinceEpoch.toRadixString(36)}');

  void setSyncDeviceId(String id) {
    if (_syncInstanceIdCache != null || id.isEmpty) return;
    _syncDeviceId = id;
  }

  int _pingSeq = 0;

  /// Content-free "settings changed" ping to our other devices over the open self gift-wrap sub; they re-read D1.
  Future<void> publishSettingsChangedPing(List<String> sections) async {
    if (sections.isEmpty) return;
    final publisher = _syncWrapPublisher;
    if (publisher == null) return;
    try {
      await publisher({
        'src': syncInstanceId,
        'sections': sections,
        'ts': DateTime.now().millisecondsSinceEpoch ~/ 1000,
        'n': ++_pingSeq,
      }, 'nymchat-sync-ping');
    } catch (_) {
      // Best-effort: a failed ping only delays the other device to its next D1 read.
    }
  }

  /// Injected relay `nym-sync` publisher, called after the D1 write with the payload minus `__cat`; null means D1 only.
  Future<void> Function(Map<String, dynamic> payload, String dTag)?
      _syncWrapPublisher;

  void setSyncWrapPublisher(
    Future<void> Function(Map<String, dynamic> payload, String dTag) publisher,
  ) {
    _syncWrapPublisher = publisher;
  }

  /// Last-published payload JSON per d-tag, to skip unchanged categories.
  final Map<String, String> _publishedSectionJson = {};

  // NIP-44 padding is a step function across seal and wrap; modeled exactly, the real rumor cliff is 28,672 bytes.
  static const int _rumorOverhead = 256;
  static const int _relayEventLimit = 65000;

  /// NIP-44 v2 `calc_padded_len`.
  static int nip44PaddedLen(int len) {
    if (len <= 32) return 32;
    final nextPower = 1 << ((log(len - 1) / ln2).floor() + 1);
    final chunk = nextPower <= 256 ? 32 : nextPower ~/ 8;
    return chunk * (((len - 1) ~/ chunk) + 1);
  }

  /// NIP-44 v2 payload length: base64(version | nonce | ciphertext | mac).
  static int nip44PayloadLen(int plaintextBytes) {
    final raw = 1 + 32 + (2 + nip44PaddedLen(plaintextBytes)) + 32;
    return ((raw + 2) ~/ 3) * 4;
  }

  /// pq2 framing: `pq2.` plus a fixed 1088-byte ML-KEM ciphertext and the AEAD output, all base64url.
  static const int _pq2PrefixLen = 4;
  static const int _mlKemCipherTextBytes = 1088;

  static int _b64uLen(int n) => (n * 4 + 2) ~/ 3;

  static int pq2PayloadLen(int innerLen) =>
      _pq2PrefixLen +
      _b64uLen(_mlKemCipherTextBytes) +
      1 +
      _b64uLen(innerLen + 16);

  /// Size of the final `["EVENT", wrapped]` frame; [pq2] inflates both layers substantially.
  static int wrappedSizeForRumor(int rumorBytes, {bool pq2 = false}) {
    const sealOverhead = 200; // kind/created_at/tags/pubkey/id/sig
    const wrapOverhead = 320; // Same, plus the p/d/k tags.
    int layer(int n) =>
        pq2 ? pq2PayloadLen(nip44PayloadLen(n)) : nip44PayloadLen(n);
    final sealJson = layer(rumorBytes) + sealOverhead;
    return layer(sealJson) + wrapOverhead + 10;
  }

  /// Largest rumor whose wrapped event still clears the relay gate.
  static int maxRumorBytesForWrap(
      [int limit = _relayEventLimit, bool pq2 = false]) {
    var lo = 32, hi = 64 * 1024, best = 32;
    while (lo <= hi) {
      final mid = (lo + hi) >> 1;
      if (wrappedSizeForRumor(mid, pq2: pq2) <= limit) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return best;
  }

  static final int _maxRumorBytesClassical = maxRumorBytesForWrap();
  static final int _maxRumorBytesPq2 =
      maxRumorBytesForWrap(_relayEventLimit, true);

  /// The ceiling for the encryption a self-addressed wrap will actually use.
  int get _maxRumorBytes =>
      _pqSealToSelf ? _maxRumorBytesPq2 : _maxRumorBytesClassical;

  /// Approximate rumor size: UTF-8 length of the double-stringified payload plus overhead.
  static int _rumorByteSize(Map<String, dynamic> payload) =>
      utf8.encode(jsonEncode(jsonEncode(payload))).length + _rumorOverhead;

  /// Under size pressure only, trims joined channels first, then read-state arrays oldest first.
  static bool Function(Map<String, dynamic>) channelsTrimmer(
      Map<String, int> activity) {
    return (Map<String, dynamic> p) {
      final joined = p['userJoinedChannels'];
      var bigAt = -1;
      var bigBytes = 0;
      if (joined is List) {
        for (var i = 0; i < joined.length; i++) {
          final b = utf8.encode('${joined[i]}').length;
          if (b > bigBytes) {
            bigBytes = b;
            bigAt = i;
          }
        }
      }
      List<dynamic> without(List<dynamic> l) =>
          [for (var i = 0; i < l.length; i++) if (i != bigAt) l[i]];
      if (joined is List && bigBytes > 1024) {
        p['userJoinedChannels'] = without(joined);
        return true;
      }

      // 1. Least-recently-active joined channels.
      if (joined is List && joined.length > 20) {
        final ordered = joined.map((e) => '$e').toList()
          ..sort((a, b) => (activity[a] ?? 0).compareTo(activity[b] ?? 0));
        var n = (ordered.length * 0.25).floor();
        if (n < 1) n = 1;
        final drop = ordered.take(n).toSet();
        p['userJoinedChannels'] =
            joined.where((e) => !drop.contains('$e')).toList();
        return true;
      }

      final roles = p['leftGroupRoles'];
      if (roles is Map && roles.isNotEmpty) {
        p['leftGroupRoles'] = <String, dynamic>{};
        return true;
      }

      // 2. Read-state arrays, oldest first by their companion times map.
      for (final pair in const [
        ('closedPMs', 'closedPMTimes'),
        ('leftGroups', 'leftGroupTimes'),
      ]) {
        final arr = p[pair.$1];
        final rawTimes = p[pair.$2];
        final times = rawTimes is Map ? rawTimes : null;
        if (arr is List && arr.length > 30) {
          num at(String k) {
            final v = times?[k];
            return v is num ? v : 0;
          }

          final ordered = arr.map((e) => '$e').toList()
            ..sort((a, b) => at(a).compareTo(at(b)));
          var n = (ordered.length * 0.25).floor();
          if (n < 1) n = 1;
          final drop = ordered.take(n).toSet();
          p[pair.$1] = arr.where((e) => !drop.contains('$e')).toList();
          // Keep the companion map in step so it cannot outlive its set.
          if (times != null) {
            for (final k in drop) {
              times.remove(k);
            }
          }
          return true;
        }
      }

      // 3. Any time map that outgrew its set, or has no set.
      for (final key in const ['closedPMTimes', 'leftGroupTimes']) {
        final m = p[key];
        if (m is! Map || m.length <= 30) continue;
        final entries = m.entries.toList()
          ..sort((a, b) {
            final na = a.value is num ? a.value as num : 0;
            final nb = b.value is num ? b.value as num : 0;
            return na.compareTo(nb);
          });
        var drop = (entries.length * 0.25).floor();
        if (drop < 1) drop = 1;
        for (var i = 0; i < drop; i++) {
          m.remove(entries[i].key);
        }
        return true;
      }
      if (joined is List && bigAt >= 0) {
        p['userJoinedChannels'] = without(joined);
        return true;
      }
      return false;
    };
  }

  /// Sheds messaging bulk (GIFs, recent emoji, seen calls, emoji favorites) so the scalars still publish.
  static bool trimMessagingSection(Map<String, dynamic> p) {
    for (final key in const [
      'favoriteGifs',
      'recentEmojis',
      'seenCalls',
      'emojiPackFavorites',
      'emojiCategoryFavorites',
    ]) {
      final v = p[key];
      final isEmpty = (v is List && v.isEmpty) ||
          (v is Map && v.isEmpty) ||
          v == null;
      if (isEmpty) continue;
      p.remove(key);
      return true;
    }
    return false;
  }

  /// Drops the oldest ~10% of the synced bell history.
  static bool _trimOldestNotifications(Map<String, dynamic> p) {
    final arr = p['notificationHistory'];
    if (arr is! List || arr.length <= 1) return false;
    final drop = (arr.length * 0.1).ceil().clamp(1, arr.length);
    p['notificationHistory'] = arr.sublist(drop);
    return true;
  }

  /// Notifications trim chain: history first, then seen keys, one trim per round.
  static bool _trimNotifications(Map<String, dynamic> p) =>
      _trimOldestNotifications(p) || _trimOldestSeen(p);

  /// Drops the oldest 25% of seen-notification keys.
  static bool _trimOldestSeen(Map<String, dynamic> p) {
    final o = p['seenNotifications'];
    if (o is! Map) return false;
    if (o.length <= 1) return false;
    final keys = o.keys.toList()
      ..sort((a, b) {
        final na = o[a] is num ? o[a] as num : 0;
        final nb = o[b] is num ? o[b] as num : 0;
        return na.compareTo(nb);
      });
    var drop = (keys.length * 0.25).ceil();
    if (drop < 1) drop = 1;
    for (var i = 0; i < drop; i++) {
      o.remove(keys[i]);
    }
    return true;
  }

  /// Publishes a D1 blob plus relay wrap, trimming to fit (≤500 rounds) and skipping unchanged; returns whether D1 was sent.
  Future<bool> _publishCategoryWrap(
    Map<String, dynamic> payload,
    String dTag, {
    bool Function(Map<String, dynamic> p)? trim,
    bool serverOnly = false,
  }) async {
    _lastRowResult = _rowSame;
    _lastRowOversize = false;
    final shed =
        kSyncedSets.keys.any((n) => payload['$n$kSetSuffix'] is Map);
    final over = _rumorByteSize(payload) > _maxRumorBytes;
    final keep = over && _d1Bytes(payload, dTag) <= PrivacyRow.d1Bytes;
    final before = shed && !keep
        ? jsonDecode(jsonEncode(payload)) as Map<String, dynamic>
        : null;
    final cut = shed
        ? (Map<String, dynamic> p) => (trim?.call(p) ?? false) || setShed(p)
        : trim;
    if (cut != null && !keep) {
      var guard = 0;
      while (_rumorByteSize(payload) > _maxRumorBytes && guard++ < 500) {
        if (!cut(payload)) break;
      }
    }
    if (before != null) payload = setRealign(before, payload);
    final relay = !keep && _rumorByteSize(payload) <= _maxRumorBytes;
    if (!relay && !keep && _d1Bytes(payload, dTag) > PrivacyRow.d1Bytes) {
      _lastRowResult = _rowFailed;
      _lastRowOversize = true;
      onRowOversize?.call(dTag);
      return false;
    }

    payload = _mergeUnknownSectionKeys(dTag, payload);
    final json = jsonEncode(payload);
    if (_publishedSectionJson[dTag] == json) return false; // unchanged

    final r = await _putRow(dTag, jsonEncode(_withCat(payload, dTag)),
        payload: payload);
    _lastRowResult = r;
    if (r == _rowSame) _publishedSectionJson[dTag] = json;
    // Mark published only after success, or a failed write is never retried.
    if (r != _rowSent) {
      if (r != _rowSame) _publishedSectionJson.remove(dTag);
      return false;
    }
    _publishedSectionJson[dTag] = json;

    // The relay wrap is best-effort; D1 is what restores read back.
    final wrapPublisher = _syncWrapPublisher;
    if (wrapPublisher != null &&
        relay &&
        !serverOnly &&
        (rowPlan?.call(dTag) ?? '').isEmpty) {
      try {
        await wrapPublisher(payload, dTag);
      } catch (_) {
        // Best-effort relay push.
      }
    }
    return true;
  }

  final Map<String, Map<String, dynamic>> _lastInboundSections = {};

  int _lastRowResult = _rowSame;

  bool _lastRowOversize = false;

  void Function(String dTag)? onRowOversize;

  int _d1Bytes(Map<String, dynamic> payload, String dTag) => utf8
      .encode(jsonEncode(
          _withCat(_mergeUnknownSectionKeys(dTag, payload), dTag)))
      .length;

  /// Carries forward keys from the last inbound payload that we don't write, so the other client's settings survive.
  Map<String, dynamic> _mergeUnknownSectionKeys(
      String dTag, Map<String, dynamic> payload) {
    final prev = _lastInboundSections[dTag];
    if (prev == null || prev.isEmpty) return payload;
    final out = Map<String, dynamic>.from(payload);
    for (final e in prev.entries) {
      if (e.key == 'v' ||
          e.key == '__cat' ||
          neverSyncedKeys.contains(e.key)) {
        continue;
      }
      final k = e.key;
      if (kSyncedSets.containsKey(k) ||
          (k.endsWith(kSetSuffix) &&
              kSyncedSets.containsKey(
                  k.substring(0, k.length - kSetSuffix.length)))) {
        continue;
      }
      out.putIfAbsent(e.key, () => e.value);
    }
    return out;
  }

  /// Last inbound `nymchat-notifications` payload, so writes carry another device's bell state forward.
  Map<String, dynamic>? _lastInboundNotifications;

  // Post-quantum root record

  Map<String, dynamic>? _lastInboundPqRoot;

  /// Whether a settings read completed this session; no record and could-not-look differ.
  bool _pqRootLoadSucceeded = false;

  /// Whether the account has a root record, from the D1 column list even if undecryptable.
  bool _pqRootRowPresent = false;

  /// Rows sealed to a root this device lacks; saving stays off so defaults don't replace them.
  bool _settingsRestoreUnreadable = false;

  bool get settingsRestoreUnreadable => _settingsRestoreUnreadable;

  /// Whether this device is locked out of the account's root, set by the controller.
  bool _pqRootLockedOut = false;

  /// Rows the last completed load could not open, for recomputing the verdict.
  int _lastLoadPending = 0;

  set pqRootLocked(bool v) {
    _pqRootLockedOut = v;
    // The lock is decided after the load, so recompute the verdict here.
    _settingsRestoreUnreadable = v && _lastLoadPending > 0;
  }

  bool get pqRootLoadSucceeded => _pqRootLoadSucceeded;

  bool get pqRootRowPresent => _pqRootRowPresent;

  /// The parsed record, or null when absent or unopened.
  PqRootRecord? get pqRootRecord {
    final raw = _lastInboundPqRoot;
    return raw == null ? null : PqRootRecord.fromJson(raw);
  }

  /// Notes the pq-root row under either the hashed column or the bare routing name.
  void _notePqRootColumns(Map<dynamic, dynamic> cats) {
    _pqRootLoadSucceeded = true;
    _pqRootRowPresent = false;
    _pqRootRowHybrid = false;
    _lastInboundPqRoot = null;
    final hashed = d1Category(pqRootCategory);
    for (final k in cats.keys) {
      final name = k.toString();
      if (name != hashed && name != pqRootCategory) continue;
      final entry = cats[k];
      if (entry is! Map) continue;
      final blob = entry['blob'];
      if (blob is String && blob.isNotEmpty) {
        _pqRootRowPresent = true;
        _pqRootRowHybrid = pq.isPqPayload(blob) || pq.isPq2Payload(blob);
        return;
      }
    }
  }

  bool _pqRootRowHybrid = false;

  bool get pqRootRowHybrid => _pqRootRowHybrid;

  bool get pqRootRowUnreadable {
    if (!_pqRootRowPresent) return false;
    final rec = pqRootRecord;
    return rec == null || !rec.isValid;
  }

  /// Publishes the root record, forced classical to avoid a circular lock.
  Future<bool> pqRootRecordSet(PqRootRecord record) async {
    final ok = await _setSettingsCategory(
      pqRootCategory,
      jsonEncode(_withCat(record.toJson(), pqRootCategory)),
      allowPq: false,
    );
    if (ok) {
      _lastInboundPqRoot = record.toJson();
      _pqRootRowPresent = true;
      _pqRootRowHybrid = false;
    }
    return ok;
  }

  /// Publishes `nymchat-notifications`, defaulting unowned fields to the last inbound values; no-op when empty or unchanged.
  Future<bool> notificationsWrapSet(
    Map<String, dynamic> seenNotifications, {
    List<dynamic>? notificationHistory,
    int? notificationLastReadTime,
  }) async {
    const dTag = 'nymchat-notifications';
    if (rowPlan?.call(dTag) == 'skip') return false;
    final inbound = _lastInboundNotifications;
    final history = List<dynamic>.of(notificationHistory ??
        (inbound?['notificationHistory'] is List
            ? inbound!['notificationHistory'] as List
            : const <dynamic>[]));
    final lastRead = notificationLastReadTime ??
        (inbound?['notificationLastReadTime'] as num?)?.toInt() ??
        0;
    if (history.isEmpty && lastRead <= 0 && seenNotifications.isEmpty) {
      return false;
    }
    final payload = <String, dynamic>{
      'notificationHistory': history,
      'notificationLastReadTime': lastRead,
      if (seenNotifications.isNotEmpty)
        'seenNotifications': Map<String, dynamic>.of(seenNotifications),
    };
    // Same hashed-column scheme and wrap path as the settings sections.
    return _publishCategoryWrap(payload, dTag, trim: _trimNotifications);
  }

  /// D1-only `nymchat-readstate` `{channelLastRead}`, keeping the newest 2000 positive entries; no-op when empty or unchanged.
  Future<bool> readStateSet(
    Map<String, int> channelLastRead, {
    Map<String, int> threadLastRead = const {},
    Map<String, dynamic> seenMarks = const {},
    Map<String, dynamic> seenNotifications = const {},
    bool Function(String key)? keep,
    bool Function(String key)? quiet,
    bool Function(String key)? quietSeen,
  }) async {
    final map = readStateCapped(channelLastRead, keep: keep);
    final cutoff = _nowMs() - readStateRecentMs;
    final comparing = _rowMode == SyncRowMode.snapshot;
    final seen = tsMapNorm({
      for (final e in seenNotifications.entries)
        if (e.value is num &&
            (e.value as num) > cutoff &&
            !(comparing && (quietSeen?.call(e.key) ?? false)))
          e.key: e.value,
    }, readStateSeenMax);
    if (map.isEmpty &&
        threadLastRead.isEmpty &&
        seenMarks.isEmpty &&
        seen.isEmpty) {
      return false;
    }
    const dTag = 'nymchat-readstate';
    // Bare `{channelLastRead}` as in the PWA; `__cat` keeps the D1 column opaque.
    final payload = _mergeUnknownSectionKeys(dTag, <String, dynamic>{
      'channelLastRead': map,
      'threadLastRead': tsMapNorm(threadLastRead, SyncMergeCaps.threadLastRead),
      'seenMarks': markStoreNorm(seenMarks),
      if (seen.isNotEmpty) 'seenNotifications': seen,
    });
    final json = jsonEncode(_withCat(payload, dTag));
    if (json == _readStateJson) return false;
    final sent = _readStateSent;
    final settled = sent != null &&
        !readStateAhead(payload, sent, _pubkey,
            nowMs: _nowMs(), quiet: quiet, quietSeen: quietSeen);
    if (settled && !comparing) return false;
    final r = await _putRow(dTag, json,
        payload: settled ? _lastInboundSections[dTag] ?? payload : payload);
    if (r == _rowSame) {
      _readStateJson = json;
      _readStateSent = payload;
    }
    if (r != _rowSent) return false;
    _readStateJson = json;
    _readStateSent = payload;
    try {
      await publishSettingsChangedPing(const ['readstate']);
    } catch (_) {}
    return true;
  }

  String? _readStateJson;
  Map<String, dynamic>? _readStateSent;

  static const int readStateMax = 2000;
  static const int readStateSeenMax = 300;
  static const int readStateRecentMs = 47 * 60 * 60 * 1000;
  static final RegExp _bareHex = RegExp(r'^[0-9a-f]{64}$');

  static bool readStateAhead(
      Map<String, dynamic> local, Map<String, dynamic> remote, String self,
      {required int nowMs,
      bool Function(String key)? quiet,
      bool Function(String key)? quietSeen}) {
    Map<String, int> mapped(Object? raw, String Function(String k) key) {
      final out = <String, int>{};
      if (raw is Map) {
        raw.forEach((k, v) {
          if (v is! num) return;
          final to = key('$k');
          if (v.toInt() > (out[to] ?? 0)) out[to] = v.toInt();
        });
      }
      return out;
    }

    bool ahead(String field, String Function(String k) key, int cap,
        bool Function(String k, int v) skip) {
      final ours = mapped(local[field], key);
      final theirs = mapped(remote[field], key);
      final merged = tsMapMerge(theirs, ours, cap);
      for (final e in ours.entries) {
        if (e.value <= (theirs[e.key] ?? 0)) continue;
        if (merged.containsKey(e.key) && !skip(e.key, e.value)) return true;
      }
      return false;
    }

    bool hushed(String k) => quiet?.call(k) ?? false;
    final recent = nowMs - readStateRecentMs;
    if (ahead('channelLastRead', (k) => PmLogic.readMarkToWire(k, self),
        readStateMax, (k, v) => _bareHex.hasMatch(k) || hushed(k))) {
      return true;
    }
    if (ahead('threadLastRead', (k) => PmLogic.threadReadToWire(k, self),
        SyncMergeCaps.threadLastRead,
        (k, v) => v <= recent ~/ 1000 || hushed(k))) {
      return true;
    }
    if (ahead('seenNotifications', (k) => k, readStateSeenMax,
        (k, v) => v <= recent || (quietSeen?.call(k) ?? false))) {
      return true;
    }
    final ours = PmLogic.seenMarksToWire(local['seenMarks'], self);
    final theirs = PmLogic.seenMarksToWire(remote['seenMarks'], self);
    final merged = marksMerge(theirs, ours);
    for (final k in ours.keys) {
      final top = merged[k];
      final was = theirs[k];
      if (top == null || hushed(k)) continue;
      if (was != null &&
          was['at'] == top['at'] &&
          (was['ids'] as List).length == (top['ids'] as List).length) {
        continue;
      }
      return true;
    }
    return false;
  }

  static Map<String, int> readStateCapped(Map<String, int> channelLastRead,
      {bool Function(String key)? keep}) {
    var entries = <MapEntry<String, int>>[
      for (final e in channelLastRead.entries)
        if (e.value > 0) MapEntry(e.key, e.value),
    ];
    entries.sort((a, b) => b.value.compareTo(a.value));
    const maxEntries = readStateMax;
    if (keep != null && entries.length > maxEntries) {
      entries = [
        ...entries.where((e) => keep(e.key)),
        ...entries.where((e) => !keep(e.key)),
      ];
    }
    final capped =
        entries.length > maxEntries ? entries.sublist(0, maxEntries) : entries;
    return <String, int>{for (final e in capped) e.key: e.value};
  }

  // Per-group sync categories, on the same hashed-column path; applied in [settingsGet].

  /// Per-group d-tag `<prefix>-<lowercased gid>`, for `nymchat-keys` and `nymchat-history`.
  static String _groupSyncDTag(String prefix, String groupId) =>
      '$prefix-${groupId.toLowerCase()}';

  /// Overwrites a left group's `nymchat-keys-<gid>` with `{}` so a fresh device can't restore its keys; history is kept.
  Future<void> clearGroupSyncData(String groupId) async {
    final dTag = _groupSyncDTag('nymchat-keys', groupId);
    await _putRow(dTag, jsonEncode(_withCat(<String, dynamic>{}, dTag)),
        payload: <String, dynamic>{}, exact: true);
  }

  /// `YYYYMM` bucket for a unix-seconds timestamp, one month of history per wrap.
  static String _historyBucketId(int tsSeconds) {
    final d = DateTime.fromMillisecondsSinceEpoch(
        (tsSeconds < 0 ? 0 : tsSeconds) * 1000,
        isUtc: true);
    final mm = d.month.toString().padLeft(2, '0');
    return '${d.year}$mm';
  }

  Future<bool> savedSyncSet(Map<String, dynamic> saved) async {
    const dTag = ChatToolsKeys.savedDTag;
    final payload = <String, dynamic>{'savedMessages': saved};
    try {
      final changed =
          await _publishCategoryWrap(payload, dTag, trim: trimSavedPayload);
      if (changed) {
        try {
          await publishSettingsChangedPing(const ['saved']);
        } catch (_) {}
        return true;
      }
      return _publishedSectionJson[dTag] ==
          jsonEncode(_mergeUnknownSectionKeys(dTag, payload));
    } catch (_) {
      return false;
    }
  }

  Future<bool> pinnedSyncSet(Map<String, dynamic> pinned) async {
    const dTag = ChatNavKeys.pinnedDTag;
    final payload = <String, dynamic>{'pinnedChats': pinned};
    try {
      final changed =
          await _publishCategoryWrap(payload, dTag, trim: trimPinnedPayload);
      if (changed) {
        try {
          await publishSettingsChangedPing(const ['pinned']);
        } catch (_) {}
        return true;
      }
      return _publishedSectionJson[dTag] ==
          jsonEncode(_mergeUnknownSectionKeys(dTag, payload));
    } catch (_) {
      return false;
    }
  }

  Future<({bool ok, bool changed})> foldersSyncSet(Map<String, dynamic> state,
      {bool ping = true}) async {
    const dTag = FoldersKeys.dTag;
    final payload = <String, dynamic>{FoldersKeys.payload: state};
    try {
      final changed =
          await _publishCategoryWrap(payload, dTag, trim: trimFoldersPayload);
      if (changed) {
        if (ping) {
          try {
            await publishSettingsChangedPing(const [FoldersKeys.section]);
          } catch (_) {}
        }
        return (ok: true, changed: true);
      }
      return (
        ok: _publishedSectionJson[dTag] ==
            jsonEncode(_mergeUnknownSectionKeys(dTag, payload)),
        changed: false,
      );
    } catch (_) {
      return (ok: false, changed: false);
    }
  }

  Future<bool> Function()? onJoinSettingsPing;

  Future<bool> groupInvitesSyncSet(Map<String, dynamic> payload) async {
    const dTag = GroupInvites.dTag;
    try {
      final changed = await _publishCategoryWrap(payload, dTag,
          trim: GroupInvites.trimPayload);
      if (changed) {
        try {
          await publishSettingsChangedPing(const [GroupInvites.section]);
        } catch (_) {}
        return true;
      }
      return _publishedSectionJson[dTag] ==
          jsonEncode(_mergeUnknownSectionKeys(dTag, payload));
    } catch (_) {
      return false;
    }
  }

  Future<bool> awaySyncSet(Map<String, dynamic> payload) async {
    const dTag = AwaySync.dTag;
    try {
      final changed = await _publishCategoryWrap(payload, dTag);
      if (changed) {
        try {
          await publishSettingsChangedPing(const ['away']);
        } catch (_) {}
        return true;
      }
      return _publishedSectionJson[dTag] ==
          jsonEncode(_mergeUnknownSectionKeys(dTag, payload));
    } catch (_) {
      return false;
    }
  }

  Future<bool> lockedSyncSet(Map<String, dynamic> locked) async {
    const dTag = ChatLockKeys.lockedDTag;
    final payload = <String, dynamic>{'lockedChats': locked};
    try {
      final changed =
          await _publishCategoryWrap(payload, dTag, trim: trimLockedPayload);
      if (changed) {
        try {
          await publishSettingsChangedPing(const ['locked']);
        } catch (_) {}
        return true;
      }
      return _publishedSectionJson[dTag] ==
          jsonEncode(_mergeUnknownSectionKeys(dTag, payload));
    } catch (_) {
      return false;
    }
  }

  Future<Map<String, dynamic>> scheduleAction(
      String action, Map<String, dynamic> body) {
    return _signedWrite(<String, dynamic>{
      ...body,
      'action': action,
      'pubkey': _pubkey,
    });
  }

  bool _hasSyncRow(String dTag) =>
      _lastInboundSections.containsKey(dTag) ||
      _publishedSectionJson.containsKey(dTag);

  bool get hasCallsRow => _hasSyncRow(kCallsDTag);

  bool callsDeletePending = false;

  Future<bool> settingsDelete(String dTag) async {
    if (_pubkey.isEmpty || _rowMode == SyncRowMode.snapshot) return false;
    final category = d1Category(dTag);
    try {
      final res = await _signedWrite(<String, dynamic>{
        'action': 'settings-delete',
        'pubkey': _pubkey,
        'category': category,
      });
      if (res['ok'] != true) return false;
    } catch (_) {
      return false;
    }
    _rows.forgetRow(category);
    _lastInboundSections.remove(dTag);
    _publishedSectionJson.remove(dTag);
    return true;
  }

  Future<bool> callsSyncSet(Map<String, dynamic>? calls) async {
    if (calls == null) return false;
    if (calls['on'] != true) {
      if (_rowMode == SyncRowMode.snapshot) return false;
      if (!callsDeletePending && !_hasSyncRow(kCallsDTag)) return false;
      final gone = await settingsDelete(kCallsDTag);
      if (!gone) return false;
      callsDeletePending = false;
      try {
        await publishSettingsChangedPing(const ['calls']);
      } catch (_) {}
      return true;
    }
    try {
      final changed = await _publishCategoryWrap(
          {'callHistory': calls}, kCallsDTag, trim: _trimCalls);
      if (changed) {
        try {
          await publishSettingsChangedPing(const ['calls']);
        } catch (_) {}
      }
      return changed;
    } catch (_) {
      return false;
    }
  }

  static bool _trimCalls(Map<String, dynamic> p) {
    final ch = p['callHistory'];
    final items = ch is Map ? ch['items'] : null;
    if (items is! List || items.length <= 1) return false;
    (ch as Map)['items'] = items.sublist(0, max(1, (items.length * 0.9).floor()));
    return true;
  }

  Future<bool> groupToolsSyncSet(Map<String, dynamic>? tools,
      {bool hasData = true}) async {
    if (tools == null) return false;
    if (!hasData && !_hasSyncRow(kGroupToolsDTag)) return false;
    try {
      final changed = await _publishCategoryWrap(
          {'groupTools': tools}, kGroupToolsDTag, trim: _trimGroupTools);
      if (changed) {
        try {
          await publishSettingsChangedPing(const ['grouptools']);
        } catch (_) {}
      }
      return changed;
    } catch (_) {
      return false;
    }
  }

  static bool _trimGroupTools(Map<String, dynamic> p) {
    final gt = p['groupTools'];
    if (gt is! Map) return false;
    final r = gt['rsvps'];
    if (r is Map && r.length > 1) {
      final ids = r.keys.toList();
      for (final id in ids.sublist(max(1, (ids.length * 0.75).floor()))) {
        r.remove(id);
      }
      return true;
    }
    final rem = gt['reminders'];
    final gone = rem is Map ? rem['removed'] : null;
    if (gone is Map && gone.isNotEmpty) {
      gone.clear();
      return true;
    }
    return false;
  }

  Map<String, dynamic>? get inboundWallet {
    final row = _lastInboundSections[walletDTag]?['wallet'];
    return row is Map ? row.cast<String, dynamic>() : null;
  }

  static const String walletDTag = 'nymchat-wallet';

  Future<void> walletSyncSet(Map<String, dynamic> row) async {
    try {
      if (await _publishCategoryWrap(
        {'wallet': row},
        walletDTag,
        serverOnly: true,
      )) {
        await publishSettingsChangedPing(const ['wallet']);
      }
    } catch (_) {}
  }

  Future<bool?> botAnonSyncSet(Map<String, dynamic> payload) async {
    try {
      final changed =
          await _publishCategoryWrap({'botAnon': payload}, 'nymchat-botanon');
      if (changed) {
        try {
          await publishSettingsChangedPing(const ['botanon']);
        } catch (_) {}
      }
      final held = _publishedSectionJson['nymchat-botanon'];
      if (held == null) return null;
      final row = jsonDecode(held);
      final pk = row is Map && row['botAnon'] is Map && row['botAnon']['current'] is Map
          ? row['botAnon']['current']['pk']
          : null;
      final want = payload['current'] is Map ? payload['current']['pk'] : null;
      return pk != null && pk == want ? changed : null;
    } catch (_) {
      return null;
    }
  }

  final Set<String> _keysWritten = {};

  Future<bool> groupKeysRowSet(String gid, Map<String, dynamic> entry) async {
    _keysWritten.remove(gid);
    await groupSyncSet(
      groupConversations: const {},
      ephemeralKeysByGroup: {gid: entry},
      historyByConvKey: const {},
    );
    return _keysWritten.remove(gid);
  }

  Future<void> groupSyncSet({
    required Map<String, Map<String, dynamic>> groupConversations,
    required Map<String, Map<String, dynamic>> ephemeralKeysByGroup,
    required Map<String, List<Map<String, dynamic>>> historyByConvKey,
    Set<String> leftGroups = const {},
  }) async {
    // Group ephemeral keys → nymchat-keys-<gid>, one wrap per group.
    for (final e in ephemeralKeysByGroup.entries) {
      final gid = e.key;
      if (leftGroups.contains(gid)) continue;
      try {
        final entry = _pruneEphemeralEntry(
          Map<String, dynamic>.of(e.value),
          groupConversations[gid],
        );
        if (await _publishCategoryWrap(
          {
            'groupEphemeralKeys': {gid: entry},
          },
          _groupSyncDTag('nymchat-keys', gid),
          trim: (p) =>
              _trimEphemeralKeys(p, groupConversations[gid]?[GroupInvited.field]),
        )) {
          _keysWritten.add(gid);
        }
      } catch (_) {
        // Best-effort per group.
      }
    }

    // Left groups get `{}` over their keys blob so a fresh device can't restore them.
    for (final gid in leftGroups) {
      try {
        await clearGroupSyncData(gid);
      } catch (_) {
        // Best-effort.
      }
    }

    // Group conversation metadata → nymchat-groups.
    if (groupConversations.isNotEmpty) {
      try {
        await _publishCategoryWrap(
          {'groupConversations': groupConversations},
          'nymchat-groups',
          trim: _trimGroupModLogs,
        );
      } catch (_) {
        // Best-effort.
      }
    }

    // History shards: raw JSON may use 0.628 of the rumor ceiling, leaving room for escaping (PQ lowers the ceiling).
    final shardBudget = (_maxRumorBytes * 0.628).floor();
    if (rowPlan?.call('nymchat-history-') == 'skip') return;
    for (final e in historyByConvKey.entries) {
      final convKey = e.key;
      final msgs = e.value;
      if (msgs.isEmpty) continue;
      try {
        final gid =
            convKey.startsWith('group-') ? convKey.substring(6) : convKey;
        final base = _groupSyncDTag('nymchat-history', gid);
        final buckets = <String, List<Map<String, dynamic>>>{};
        for (final m in msgs) {
          final b = _historyBucketId((m['created_at'] as num?)?.toInt() ?? 0);
          (buckets[b] ??= <Map<String, dynamic>>[]).add(m);
        }
        for (final be in buckets.entries) {
          final bucket = be.key;
          final list = be.value
            ..sort((a, b) {
              final ca = (a['created_at'] as num?)?.toInt() ?? 0;
              final cb = (b['created_at'] as num?)?.toInt() ?? 0;
              if (ca != cb) return ca - cb;
              final ia = a['id']?.toString() ?? '';
              final ib = b['id']?.toString() ?? '';
              return ia.compareTo(ib);
            });
          var shard = 0;
          var shardMsgs = <Map<String, dynamic>>[];
          var shardBytes = 0;
          Future<void> flush() async {
            if (shardMsgs.isEmpty) return;
            await _publishCategoryWrap(
              {
                'groupMessageHistory': {convKey: shardMsgs},
              },
              '$base-$bucket-$shard',
              trim: _trimOldestHistory,
            );
            shard++;
            shardMsgs = <Map<String, dynamic>>[];
            shardBytes = 0;
          }

          for (final m in list) {
            final sz = jsonEncode(m).length + 4;
            if (shardBytes + sz > shardBudget && shardMsgs.isNotEmpty) {
              await flush();
            }
            shardMsgs.add(m);
            shardBytes += sz;
          }
          await flush();
        }
      } catch (_) {
        // Best-effort per conversation.
      }
    }
  }

  /// Drops ephemeral-key entries for non-members to bound the payload; returns [entry].
  static Map<String, dynamic> _pruneEphemeralEntry(
    Map<String, dynamic> entry,
    Map<String, dynamic>? group,
  ) {
    final memberList = group?['members'];
    final members = entry['members'];
    if (memberList is! List || members is! Map) return entry;
    final memberSet = memberList.map((m) => m.toString()).toSet();
    final ts = entry['memberKeyTs'];
    for (final realPk in members.keys.toList()) {
      if (!memberSet.contains(realPk.toString())) {
        members.remove(realPk);
        if (ts is Map) ts.remove(realPk);
      }
    }
    return entry;
  }

  static bool _trimEphemeralKeys(Map<String, dynamic> p, [Object? invited]) {
    final map = p['groupEphemeralKeys'];
    if (map is! Map || map.isEmpty) return false;
    final entry = map.values.first;
    if (entry is! Map) return false;
    final self = entry['self'];
    if (self is Map) {
      final prev = self['prev'];
      if (prev is List && prev.isNotEmpty) {
        final dropCount = (prev.length * 0.25).ceil().clamp(1, prev.length);
        prev.removeRange(prev.length - dropCount, prev.length);
        if (prev.isEmpty) self.remove('prev');
        return true;
      }
    }
    final ts = entry['memberKeyTs'];
    if (ts is Map) {
      final next = GroupInvited.trimKeyTs(ts, invited);
      if (next.isNotEmpty) {
        entry['memberKeyTs'] = next;
      } else {
        entry.remove('memberKeyTs');
      }
      return true;
    }
    return false;
  }

  /// Halves every group's modLog when the payload is oversized.
  static bool _trimGroupModLogs(Map<String, dynamic> p) {
    final groups = p['groupConversations'];
    if (groups is! Map) return false;
    var trimmed = false;
    for (final g in groups.values) {
      if (g is! Map) continue;
      final modLog = g['modLog'];
      if (modLog is List && modLog.isNotEmpty) {
        final keep = modLog.length - (modLog.length / 2).ceil();
        g['modLog'] = modLog.sublist(modLog.length - keep);
        trimmed = true;
      }
    }
    return trimmed;
  }

  /// Last resort: drops the oldest ~10% of a shard when one message is enormous.
  static bool _trimOldestHistory(Map<String, dynamic> p) {
    final hist = p['groupMessageHistory'];
    if (hist is! Map || hist.isEmpty) return false;
    final k = hist.keys.first;
    final arr = hist[k];
    if (arr is! List || arr.length <= 1) return false;
    final drop = (arr.length * 0.1).ceil().clamp(1, arr.length);
    final next = arr.sublist(drop);
    if (next.isEmpty) {
      hist.remove(k);
    } else {
      hist[k] = next;
    }
    return true;
  }

  /// Embeds the real category as `__cat` so the cleartext D1 column stays opaque.
  Map<String, dynamic> _withCat(Map<String, dynamic> payload, String category) {
    return {...payload, '__cat': category};
  }

  static const int _rowSent = 1;
  static const int _rowSame = 0;
  static const int _rowHeld = 2;
  static const int _rowFailed = -1;

  static final Object _rowModeKey = Object();

  static SyncRowMode? get _rowMode {
    final v = Zone.current[_rowModeKey];
    return v is SyncRowMode ? v : null;
  }

  Future<T> runRows<T>(SyncRowMode mode, Future<T> Function() body) =>
      runZoned(body, zoneValues: {_rowModeKey: mode});

  SyncRowLedger? _ledger;

  SyncRowLedger get _rows {
    final held = _ledger;
    if (held != null) return held;
    final kv = _kv;
    return _ledger = SyncRowLedger(
      _pubkey,
      read: kv == null ? null : () => kv.getString(SyncRowLedger.kvKey),
      write: kv == null
          ? null
          : (v) => unawaited(kv.setString(SyncRowLedger.kvKey, v)),
    );
  }

  final Set<String> _remoteChanged = {};
  final Set<String> _repairRows = {};

  void markUnsent() => _rows.markUnsent(_nowMs());

  void markKeysRowUnsent(String groupId) =>
      _rows.markUnsentRow(_groupSyncDTag('nymchat-keys', groupId));

  void markReadStateUnsent() => _rows.markUnsentRow('nymchat-readstate');

  int get unsentGen => _rows.unsentGen;

  void flushDone(int gen) => _rows.flushDone(gen);

  bool get needsReconcile =>
      _repairRows.isNotEmpty ||
      _rows.unsentAt > 0 ||
      _rows.unsentRows.isNotEmpty;

  @visibleForTesting
  SyncRowLedger get rowsForTest => _rows;

  @visibleForTesting
  Map<String, dynamic> carryForwardForTest(String dTag,
      Map<String, dynamic> inbound, Map<String, dynamic> payload) {
    _lastInboundSections[dTag] = Map<String, dynamic>.of(inbound);
    return _mergeUnknownSectionKeys(dTag, payload);
  }

  @visibleForTesting
  Set<String> get repairRowsForTest => _repairRows;

  static String _short(String hex) => hex.length > 32 ? hex.substring(0, 32) : hex;

  void _noteRowRead(String key, String realCat, String blob, String plain) {
    if (key != d1Category(realCat)) return;
    final mode = pq.isPqPayload(blob) || pq.isPq2Payload(blob) ? 'pq' : 'c';
    if (!_rows.noteRead(key, mode, _short(_sha256Hex(plain)))) return;
    _remoteChanged.add(realCat);
    _publishedSectionJson.remove(realCat);
    if (realCat == 'nymchat-readstate') {
      _readStateJson = null;
      _readStateSent = null;
    }
  }

  static Map<String, dynamic>? _coverView(
      String dTag, Map<String, dynamic>? raw) {
    if (raw == null) return raw;
    final payload = Map<String, dynamic>.of(raw);
    for (final name in kSyncedSets.keys) {
      final wire = payload['$name$kSetSuffix'];
      if (wire is Map) payload['$name$kSetSuffix'] = {'r': wire['r']};
    }
    if (dTag != sectionCategory('channels')) return payload;
    final joined = payload['userJoinedChannels'];
    if (joined is! List) return payload;
    return {
      ...payload,
      'userJoinedChannels': [
        for (final c in joined)
          if (c != kDefaultChannel && c != 'nym') c,
      ],
    };
  }

  void _snapshotRow(String dTag, String category, String hash,
      Map<String, dynamic>? local, bool exact) {
    if (!_remoteChanged.remove(dTag)) return;
    final inbound = _coverView(dTag, _lastInboundSections[dTag]);
    final payload = _coverView(dTag, local);
    var covered =
        inbound != null && payload != null && syncCovers(inbound, payload);
    if (covered && (exact || _rows.unsent(dTag))) {
      covered = syncCovers(payload, inbound);
    }
    if (covered) {
      _rows.noteSynced(category, _short(hash));
      _repairRows.remove(dTag);
    } else {
      _repairRows.add(dTag);
    }
  }

  Future<int> _putRow(String dTag, String plaintext,
      {Map<String, dynamic>? payload,
      bool allowPq = true,
      bool exact = false}) async {
    final category = d1Category(dTag);
    try {
      if (_settingsRestoreUnreadable) return _rowHeld;
      final rows = _rows;
      final selfKem = allowPq ? await _pqSelfKeyCandidates() : const [];
      final mode = (allowPq && _pqSealToSelf && selfKem.isNotEmpty) ? 'pq' : 'c';
      final hash = _sha256Hex('$_pubkey|$mode|$plaintext');
      final short = _short(hash);
      final rowMode = _rowMode;
      if (rowMode == SyncRowMode.snapshot) {
        _snapshotRow(dTag, category, hash, payload, exact);
        return _rowHeld;
      }
      final inSync = rows.synced(category) == short;
      final sealed = rows.d1Mode(category);
      final reseal = sealed != null && sealed != mode && !inSync;
      if (!_repairRows.contains(dTag) && !reseal) {
        if (inSync) return _rowSame;
        if (rowMode == SyncRowMode.gated && !rows.unsent(dTag)) {
          return _rowHeld;
        }
      }
      final blob = await _encryptToSelf(plaintext, allowPq: allowPq);
      if (blob == null) {
        rows.markUnsentRow(dTag);
        return _rowFailed;
      }
      final res = await _signedWrite(<String, dynamic>{
        'action': 'settings-set',
        'pubkey': _pubkey,
        'category': category,
        'blob': blob,
        'contentHash': hash,
      });
      rows.noteWritten(
          category, short, mode, _short(_sha256Hex(plaintext)), dTag);
      _repairRows.remove(dTag);
      _remoteChanged.remove(dTag);
      if (payload != null) {
        _lastInboundSections[dTag] = Map<String, dynamic>.of(payload);
      }
      final at = res['updatedAt'];
      if (at is num) _settingsNoteOwnWrite(category, at.toInt(), plaintext);
      return _rowSent;
    } catch (_) {
      _rows.markUnsentRow(dTag);
      return _rowFailed;
    }
  }

  Future<bool> _setSettingsCategory(String dTag, String plaintext,
      {bool allowPq = true}) async {
    final r = await _putRow(dTag, plaintext, allowPq: allowPq);
    return r == _rowSent || r == _rowSame;
  }

  /// Deletes this account's server rows on wipe, signed while the key is still here.
  Future<bool> purgeAccount() async {
    try {
      if (_pubkey.isEmpty) return false;
      final body = <String, dynamic>{
        'action': 'account-purge',
        'app': 'nymchat',
        'pubkey': _pubkey,
      };
      final auth = await _writeAuth('account-purge', body);
      if (auth == null) return false;
      final res = await _api.storageAction(<String, dynamic>{
        ...body,
        'auth': auth,
      });
      return res['ok'] == true;
    } catch (_) {
      return false;
    }
  }

  Future<Map<String, dynamic>?> panicCheck() async {
    try {
      if (_pubkey.isEmpty) return null;
      final res = await _api.storageAction({
        'action': 'panic-check',
        'pubkey': _pubkey,
        'auth': await _auth('panic-check'),
      });
      final mark = res['mark'];
      return mark is Map ? Map<String, dynamic>.from(mark) : null;
    } catch (_) {
      return null;
    }
  }

  Future<bool> panicClear() async {
    try {
      if (_pubkey.isEmpty) return false;
      final res = await _signedWrite(<String, dynamic>{
        'action': 'panic-clear',
        'pubkey': _pubkey,
      });
      return res['ok'] == true;
    } catch (_) {
      return false;
    }
  }

  /// Loads and merges D1 settings (newest wins); null only on a real failure or rows a remote signer couldn't open.
  static const int settingsDeltaOverlapMs = 120000;
  static const int settingsHaveMax = 5000;
  static const String settingsHaveKey = 'settingsHave';

  int? _settingsCursor;
  bool _settingsFullOk = false;
  bool _settingsHasSections = false;
  bool _settingsAnswered = false;
  final Map<String, int> _settingsKnown = {};
  Map<String, int>? _settingsHave;

  int? get settingsCursor => _settingsCursor;

  int _settingsReqAt = 0;
  int _settingsFullAt = 0;

  int get settingsFullAt => _settingsFullAt;

  bool get settingsFullOk => _settingsFullOk;

  bool get settingsAnswered => _settingsAnswered;

  Future<SettingsLoadResult?> settingsGet(
          {SettingsReadMode mode = SettingsReadMode.full}) =>
      _settingsRead(mode.name);

  Future<Map<String, int>> _settingsHaveLoad() async {
    final cached = _settingsHave;
    if (cached != null) return cached;
    final out = <String, int>{};
    final load = _cursorLoad;
    if (load != null) {
      Map<String, dynamic>? rec;
      try {
        rec = await load(settingsHaveKey);
      } catch (_) {
        rec = null;
      }
      final pk = rec?['pk'];
      final map = rec?['map'];
      if (map is Map && (pk is! String || pk.isEmpty || pk == _pubkey)) {
        map.forEach((k, v) {
          if (k is String && k.startsWith('nymchat-') && v is num) {
            out[k] = v.toInt();
          }
        });
      }
    }
    _settingsHave ??= out;
    return _settingsHave!;
  }

  void _settingsHaveCommit(Map<String, int> have) {
    _settingsHave = have;
    final commit = _cursorCommit;
    if (commit == null) return;
    final keys = have.keys.take(settingsHaveMax);
    commit(settingsHaveKey, {
      'pk': _pubkey,
      'map': {for (final k in keys) k: have[k]},
    });
  }

  void _settingsNoteKnown(Map<dynamic, dynamic> cats) {
    cats.forEach((k, entry) {
      if (entry is! Map) return;
      final at = entry['updatedAt'];
      if (at is! num) return;
      final key = k.toString();
      _settingsKnown.remove(key);
      _settingsKnown[key] = at.toInt();
    });
    while (_settingsKnown.length > settingsHaveMax) {
      _settingsKnown.remove(_settingsKnown.keys.first);
    }
  }

  void _settingsNoteFull(int? cursor, bool hasSections,
      List<_DecodedCategory> decoded, Map<String, int> stubbed, Map cats) {
    _settingsHasSections = hasSections;
    _settingsKnown.clear();
    if (cursor == null) {
      _settingsFullOk = false;
      _settingsCursor = null;
      _settingsFullAt = 0;
      return;
    }
    _settingsFullOk = true;
    _settingsCursor = cursor;
    _settingsFullAt = _settingsReqAt;
    _settingsNoteKnown(cats);
    final have = <String, int>{...stubbed};
    for (final d in decoded) {
      if (d.key.isEmpty || !d.category.startsWith('nymchat-history-')) continue;
      have[d.key] = d.updatedAt;
    }
    _settingsHaveCommit(have);
  }

  void _settingsNoteOwnWrite(
      String category, int updatedAt, String plaintext) {
    _settingsNoteKnown({
      category: {'updatedAt': updatedAt},
    });
    if (!_settingsFullOk ||
        !plaintext.contains('"__cat":"nymchat-history-')) {
      return;
    }
    final have = <String, int>{...?_settingsHave};
    have[category] = updatedAt;
    _settingsHaveCommit(have);
  }

  Future<SettingsLoadResult?> _settingsRead(String mode) async {
    if (mode == 'root' && !_settingsAnswered) mode = 'full';
    final wantDelta =
        mode == 'delta' && _settingsFullOk && _settingsCursor != null;
    if (mode == 'delta' && !wantDelta) mode = 'full';
    final req = <String, dynamic>{};
    Map<String, int>? sentHave;
    if (mode == 'root') {
      final hashed = d1Category(pqRootCategory);
      req['categories'] = [
        hashed,
        if (hashed != pqRootCategory) pqRootCategory,
      ];
    } else if (wantDelta) {
      final since = max(0, _settingsCursor! - settingsDeltaOverlapMs);
      req['app'] = 'nymchat';
      req['since'] = since;
      final near = <String, int>{
        for (final e in _settingsKnown.entries)
          if (e.value > since) e.key: e.value,
      };
      if (near.isNotEmpty) req['have'] = near;
    } else if (mode == 'full') {
      _settingsReqAt = _nowMs();
      req['app'] = 'nymchat';
      final have = await _settingsHaveLoad();
      if (have.isNotEmpty) {
        req['have'] = Map<String, int>.of(have);
        sentHave = have;
      }
    }
    Map<String, dynamic> data;
    try {
      data = await _api.storageAction({
        'action': 'settings-get',
        'pubkey': _pubkey,
        ...req,
        'auth': await _auth('settings-get'),
      });
    } catch (_) {
      return null;
    }
    final cats = data['categories'];
    if (cats is! Map) return null;
    final rawCursor = data['cursor'];
    final serverCursor = rawCursor is num ? rawCursor.toInt() : null;
    if (wantDelta && serverCursor != null) {
      return _settingsApplyDelta(cats, serverCursor);
    }
    if (mode == 'root' && serverCursor != null) {
      return _settingsApplyRoot(cats);
    }
    _settingsAnswered = true;
    _notePqRootColumns(cats);

    final decoded = <_DecodedCategory>[];
    var storedBlobs = 0;
    var stubs = 0;
    final stubbed = <String, int>{};
    var pending = 0; // Rows that did not open.
    _lastInboundSections.remove(kCallsDTag);
    for (final e in cats.entries) {
      final entry = e.value;
      if (entry is! Map) continue;
      final key = e.key.toString();
      if (entry['same'] == 1 &&
          sentHave != null &&
          sentHave.containsKey(key)) {
        stubs++;
        stubbed[key] = sentHave[key]!;
        continue;
      }
      final blob = entry['blob'];
      if (blob is! String || blob.isEmpty) continue;
      storedBlobs++;
      final updatedAt = (entry['updatedAt'] as num?)?.toInt() ?? 0;
      try {
        final plain = await _decryptFromSelf(blob);
        if (plain == null) {
          pending++;
          continue;
        }
        final payload = jsonDecode(plain);
        if (payload is! Map<String, dynamic>) continue;
        final realCat = payload['__cat'] is String
            ? payload['__cat'] as String
            : e.key.toString();
        payload.remove('__cat');
        // Keep the raw payload for [_mergeUnknownSectionKeys].
        _lastInboundSections[realCat] = Map<String, dynamic>.from(payload);
        _noteRowRead(key, realCat, blob, plain);
        if (realCat == pqRootCategory) {
          _lastInboundPqRoot = Map<String, dynamic>.of(payload);
          _pqRootRowPresent = true;
        }
        decoded.add(_DecodedCategory(
          category: realCat,
          payload: payload,
          updatedAt: updatedAt,
          key: key,
        ));
      } catch (_) {
        // Skip an undecryptable or corrupt category.
        pending++;
      }
    }
    if (stubs > 0 && storedBlobs == 0) return _settingsRead('plain');

    // Unopened rows sealed to a root this device lacks are recoverable, so they must block saving.
    _lastLoadPending = pending;
    _settingsRestoreUnreadable = pending > 0 && _pqRootLockedOut;
    final noteCursor = pending > 0 ? null : serverCursor;
    bool sectionRows(List<_DecodedCategory> list) =>
        list.any((d) => d.category.startsWith('nymchat-settings-'));
    if (decoded.isEmpty) {
      // Null means failure and keeps saves off; empty accounts and rows a local nsec can never open still return a result.
      if (storedBlobs == 0) {
        _settingsNoteFull(serverCursor, false, decoded, stubbed, cats);
        return const SettingsLoadResult(payload: {}, newestTs: 0);
      }
      // Locked out of the root: recoverable by linking, so never final.
      if (_pqRootLockedOut) return null;
      if (_signer is LocalSigner) {
        _settingsNoteFull(noteCursor, false, decoded, stubbed, cats);
        return const SettingsLoadResult(payload: {}, newestTs: 0);
      }
      return null;
    }
    final result = _settingsResult(decoded, delta: false);
    if (result != null) {
      _settingsNoteFull(
          noteCursor, sectionRows(decoded), decoded, stubbed, cats);
    }
    return result;
  }

  Future<SettingsLoadResult?> _settingsApplyRoot(Map cats) async {
    _notePqRootColumns(cats);
    if (!_pqRootRowPresent) return _settingsRead('full');
    final hashed = d1Category(pqRootCategory);
    for (final e in cats.entries) {
      final key = e.key.toString();
      if (key != hashed && key != pqRootCategory) continue;
      final entry = e.value;
      if (entry is! Map) continue;
      final blob = entry['blob'];
      if (blob is! String || blob.isEmpty) continue;
      try {
        final plain = await _decryptFromSelf(blob);
        if (plain == null) continue;
        final payload = jsonDecode(plain);
        if (payload is! Map<String, dynamic>) continue;
        final realCat =
            payload['__cat'] is String ? payload['__cat'] as String : key;
        payload.remove('__cat');
        if (realCat != pqRootCategory) continue;
        _lastInboundSections[realCat] = Map<String, dynamic>.from(payload);
        _noteRowRead(key, realCat, blob, plain);
        _lastInboundPqRoot = Map<String, dynamic>.of(payload);
      } catch (_) {}
    }
    return const SettingsLoadResult(
        payload: {}, newestTs: 0, delta: true, rootOnly: true);
  }

  Future<SettingsLoadResult?> _settingsApplyDelta(
      Map cats, int serverCursor) async {
    final rootHashed = d1Category(pqRootCategory);
    final decoded = <_DecodedCategory>[];
    for (final e in cats.entries) {
      final entry = e.value;
      if (entry is! Map) continue;
      final blob = entry['blob'];
      if (blob is! String || blob.isEmpty) continue;
      final key = e.key.toString();
      if (key == rootHashed || key == pqRootCategory) {
        return _settingsRead('full');
      }
      Map<String, dynamic>? payload;
      String? plain;
      try {
        plain = await _decryptFromSelf(blob);
        final parsed = plain == null ? null : jsonDecode(plain);
        if (parsed is Map<String, dynamic>) payload = parsed;
      } catch (_) {
        payload = null;
      }
      if (payload == null || plain == null) return _settingsRead('full');
      final realCat =
          payload['__cat'] is String ? payload['__cat'] as String : key;
      payload.remove('__cat');
      if (realCat == pqRootCategory) return _settingsRead('full');
      _lastInboundSections[realCat] = Map<String, dynamic>.from(payload);
      _noteRowRead(key, realCat, blob, plain);
      decoded.add(_DecodedCategory(
        category: realCat,
        payload: payload,
        updatedAt: (entry['updatedAt'] as num?)?.toInt() ?? 0,
        key: key,
      ));
    }
    if (serverCursor > (_settingsCursor ?? 0)) _settingsCursor = serverCursor;
    _settingsNoteKnown(cats);
    var historyChanged = false;
    final have = <String, int>{...?_settingsHave};
    for (final d in decoded) {
      if (!d.category.startsWith('nymchat-history-')) continue;
      have[d.key] = d.updatedAt;
      historyChanged = true;
    }
    if (historyChanged) _settingsHaveCommit(have);
    return _settingsResult(decoded, delta: true);
  }

  SettingsLoadResult? _settingsResult(List<_DecodedCategory> decoded,
      {required bool delta}) {

    // Notification read-state wrap, a separate category, for merging seen keys.
    Map<String, dynamic>? notificationsPayload;
    // Non-core `nymchat-readstate`, applied additively regardless of the core ts gate.
    Map<String, dynamic>? readStatePayload;
    // Per-group categories, applied additively regardless of the core ts gate.
    Map<String, dynamic>? groupConversations;
    Map<String, dynamic>? botAnon;
    Map<String, dynamic>? savedMessages;
    Map<String, dynamic>? pinnedChats;
    Map<String, dynamic>? sidebarFolders;
    Map<String, dynamic>? groupInvites;
    Map<String, dynamic>? lockedChats;
    Map<String, dynamic>? callHistory;
    Map<String, dynamic>? groupTools;
    Object? awayStatus;
    Map<String, dynamic>? wallet;
    final groupEphemeralKeys = <String, dynamic>{};
    final groupMessageHistory = <String, List<dynamic>>{};
    for (final d in decoded) {
      final c = d.category;
      if (c == 'nymchat-notifications') {
        notificationsPayload = d.payload;
        // Copied for carry-forward in [notificationsWrapSet].
        _lastInboundNotifications = Map<String, dynamic>.of(d.payload);
      }
      if (c == 'nymchat-readstate') {
        readStatePayload = d.payload;
        _readStateJson = null;
        _readStateSent = Map<String, dynamic>.of(d.payload);
      }
      if (c == 'nymchat-groups') {
        final gc = d.payload['groupConversations'];
        if (gc is Map) {
          groupConversations = {
            ...?groupConversations,
            ...gc.cast<String, dynamic>(),
          };
        }
      } else if (c.startsWith('nymchat-keys-')) {
        final ek = d.payload['groupEphemeralKeys'];
        if (ek is Map) {
          ek.forEach(
              (gid, entry) => groupEphemeralKeys[gid.toString()] = entry);
        }
      } else if (c == ChatToolsKeys.savedDTag) {
        final saved = d.payload['savedMessages'];
        if (saved is Map) savedMessages = saved.cast<String, dynamic>();
      } else if (c == ChatNavKeys.pinnedDTag) {
        final pinned = d.payload['pinnedChats'];
        if (pinned is Map) pinnedChats = pinned.cast<String, dynamic>();
      } else if (c == FoldersKeys.dTag) {
        final folders = d.payload[FoldersKeys.payload];
        if (folders is Map) sidebarFolders = folders.cast<String, dynamic>();
      } else if (c == GroupInvites.dTag) {
        final gi = d.payload[GroupInvites.payloadKey];
        if (gi is Map) groupInvites = gi.cast<String, dynamic>();
      } else if (c == ChatLockKeys.lockedDTag) {
        final locked = d.payload['lockedChats'];
        if (locked is Map) lockedChats = locked.cast<String, dynamic>();
      } else if (c == kCallsDTag) {
        final ch = d.payload['callHistory'];
        if (ch is Map) callHistory = ch.cast<String, dynamic>();
      } else if (c == kGroupToolsDTag) {
        final gt = d.payload['groupTools'];
        if (gt is Map) groupTools = gt.cast<String, dynamic>();
      } else if (c == AwaySync.dTag) {
        awayStatus = d.payload[AwaySync.payloadKey];
      } else if (c == walletDTag) {
        final row = d.payload['wallet'];
        if (row is Map) wallet = row.cast<String, dynamic>();
      } else if (c == 'nymchat-botanon') {
        final anon = d.payload['botAnon'];
        if (anon is Map) botAnon = anon.cast<String, dynamic>();
      } else if (c.startsWith('nymchat-history-')) {
        final hist = d.payload['groupMessageHistory'];
        if (hist is Map) {
          hist.forEach((convKey, msgs) {
            if (msgs is List) {
              (groupMessageHistory[convKey.toString()] ??= <dynamic>[])
                  .addAll(msgs);
            }
          });
        }
      }
    }

    bool isCore(String c) =>
        c == 'nymchat-settings' || c.startsWith('nymchat-settings-');

    // Apply section blobs oldest to newest; the legacy monolithic blob only when none exist.
    final core = decoded.where((d) => isCore(d.category)).toList();
    final sections = core
        .where((d) => d.category != 'nymchat-settings')
        .toList()
      ..sort((a, b) => a.updatedAt.compareTo(b.updatedAt));
    final toApply = sections.isNotEmpty
        ? sections
        : (delta && _settingsHasSections)
            ? <_DecodedCategory>[]
            : core.where((d) => d.category == 'nymchat-settings').toList();
    final hasGroupData = groupConversations != null ||
        groupEphemeralKeys.isNotEmpty ||
        groupMessageHistory.isNotEmpty ||
        botAnon != null ||
        wallet != null ||
        savedMessages != null ||
        pinnedChats != null ||
        sidebarFolders != null ||
        groupInvites != null ||
        lockedChats != null ||
        callHistory != null ||
        groupTools != null ||
        awayStatus != null;
    if (toApply.isEmpty) {
      // Non-core payloads alone are still worth returning.
      return (notificationsPayload == null &&
              readStatePayload == null &&
              !hasGroupData)
          ? (delta
              ? const SettingsLoadResult(payload: {}, newestTs: 0, delta: true)
              : null)
          : SettingsLoadResult(
              delta: delta,
              payload: const {},
              newestTs: 0,
              notificationsPayload: notificationsPayload,
              readStatePayload: readStatePayload,
              groupConversations: groupConversations,
              groupEphemeralKeys: groupEphemeralKeys,
              groupMessageHistory: groupMessageHistory,
              botAnon: botAnon,
              wallet: wallet,
              savedMessages: savedMessages,
              pinnedChats: pinnedChats,
              sidebarFolders: sidebarFolders,
              groupInvites: groupInvites,
              lockedChats: lockedChats,
              callHistory: callHistory,
              groupTools: groupTools,
              awayStatus: awayStatus,
            );
    }

    final merged = <String, dynamic>{};
    var newestTs = 0;
    for (final d in toApply) {
      merged.addAll(
          setRowStamp(prefRowStamp(d.payload, d.updatedAt), d.updatedAt));
      if (d.updatedAt > newestTs) newestTs = d.updatedAt;
    }
    return SettingsLoadResult(
      delta: delta,
      payload: merged,
      newestTs: newestTs,
      notificationsPayload: notificationsPayload,
      readStatePayload: readStatePayload,
      groupConversations: groupConversations,
      groupEphemeralKeys: groupEphemeralKeys,
      groupMessageHistory: groupMessageHistory,
      botAnon: botAnon,
      wallet: wallet,
      savedMessages: savedMessages,
      pinnedChats: pinnedChats,
      sidebarFolders: sidebarFolders,
      groupInvites: groupInvites,
      lockedChats: lockedChats,
      callHistory: callHistory,
      groupTools: groupTools,
      awayStatus: awayStatus,
    );
  }

  /// Settings sections newer than [sinceMs] as accept/decline offers, newest first; empty on failure.
  Future<List<SettingsTransferOffer>> settingsTransfersSince(
      int sinceMs) async {
    Map<String, dynamic> data;
    try {
      data = await _api.storageAction({
        'action': 'settings-get',
        'pubkey': _pubkey,
        'app': 'nymchat',
        'since': sinceMs < 0 ? 0 : sinceMs,
        'auth': await _auth('settings-get'),
      });
    } catch (_) {
      return const [];
    }
    final cats = data['categories'];
    if (cats is! Map) return const [];
    final partial = data['cursor'] is num;
    if (!partial) _notePqRootColumns(cats);

    final decoded = <_DecodedCategory>[];
    for (final e in cats.entries) {
      final entry = e.value;
      if (entry is! Map) continue;
      final blob = entry['blob'];
      if (blob is! String || blob.isEmpty) continue;
      final updatedAt = (entry['updatedAt'] as num?)?.toInt() ?? 0;
      try {
        final plain = await _decryptFromSelf(blob);
        if (plain == null) continue;
        final payload = jsonDecode(plain);
        if (payload is! Map<String, dynamic>) continue;
        final realCat = payload['__cat'] is String
            ? payload['__cat'] as String
            : e.key.toString();
        payload.remove('__cat');
        // Keep the raw payload for [_mergeUnknownSectionKeys].
        _lastInboundSections[realCat] = Map<String, dynamic>.from(payload);
        _noteRowRead(e.key.toString(), realCat, blob, plain);
        if (realCat == 'nymchat-notifications') {
          // Cache for carry-forward in [notificationsWrapSet], as [settingsGet] does.
          _lastInboundNotifications = Map<String, dynamic>.of(payload);
        }
        if (realCat == pqRootCategory) {
          _lastInboundPqRoot = Map<String, dynamic>.of(payload);
          _pqRootRowPresent = true;
        }
        decoded.add(_DecodedCategory(
          category: realCat,
          payload: payload,
          updatedAt: updatedAt,
        ));
      } catch (_) {
        // Skip an undecryptable or corrupt category.
      }
    }
    if (decoded.isEmpty) return const [];

    bool isCore(String c) =>
        c == 'nymchat-settings' || c.startsWith('nymchat-settings-');
    final core = decoded.where((d) => isCore(d.category)).toList();
    final sections =
        core.where((d) => d.category != 'nymchat-settings').toList();
    final source = sections.isNotEmpty
        ? sections
        : (partial && _settingsHasSections)
            ? <_DecodedCategory>[]
            : core.where((d) => d.category == 'nymchat-settings').toList();

    final offers = <SettingsTransferOffer>[];
    for (final d in source) {
      if (d.updatedAt <= sinceMs) continue;
      final section = d.category.startsWith('nymchat-settings-')
          ? d.category.substring('nymchat-settings-'.length)
          : d.category;
      offers.add(SettingsTransferOffer(
        id: d.category,
        section: section,
        payload: d.payload,
        updatedAt: d.updatedAt,
      ));
    }
    // Surface `nymchat-readstate` here too when newer than the last sync.
    for (final d in decoded) {
      if (d.category != 'nymchat-readstate') continue;
      if (d.updatedAt <= sinceMs) continue;
      offers.add(SettingsTransferOffer(
        id: d.category,
        section: d.category,
        payload: d.payload,
        updatedAt: d.updatedAt,
      ));
    }
    offers.sort((a, b) => b.updatedAt.compareTo(a.updatedAt));
    return offers;
  }

  // D1-first profile mirror

  /// Pubkey to ms cached, so fresh profiles skip the D1 round-trip.
  final Map<String, int> _profileCacheAt = {};
  static const int _profileCacheTtlMs = 5 * 60 * 1000;

  /// Batch-reads kind-0s from D1 (public, 100 per request); cache hits count as found; failures return empty.
  static const int profileMissTtlMs = 30 * 60 * 1000;
  final Map<String, int> _profileMissAt = {};

  Future<Map<String, Map<String, dynamic>>> profileGet(
    List<String> pubkeys,
  ) async {
    final now = _nowMs();
    final toFetch = <String>[];
    final foundFromCache = <String>{};
    for (final raw in pubkeys) {
      final pk = raw.toLowerCase();
      if (!_isHex64(pk)) continue;
      final at = _profileCacheAt[pk];
      if (at != null && now - at < _profileCacheTtlMs) {
        foundFromCache.add(pk);
        continue;
      }
      final missAt = _profileMissAt[pk];
      if (missAt != null && now - missAt < profileMissTtlMs) continue;
      toFetch.add(pk);
    }
    final out = <String, Map<String, dynamic>>{};
    // Report cache hits so the caller skips them.
    for (final pk in foundFromCache) {
      out.putIfAbsent(pk, () => const {});
    }
    if (toFetch.isEmpty) return out;

    for (var start = 0; start < toFetch.length; start += 100) {
      final end = start + 100;
      final batch =
          toFetch.sublist(start, end > toFetch.length ? toFetch.length : end);
      StorageStream stream;
      try {
        // profile-get is a public read.
        stream = await _api.storageStream({
          'action': 'profile-get',
          'pubkeys': batch,
        });
      } catch (_) {
        break;
      }
      for (final item in stream.items) {
        // Each line is `[pubkey, rec]`: rec is `{event, updatedAt}` or null.
        if (item is! List || item.length < 2) continue;
        final pk = item[0];
        final rec = item[1];
        if (pk is! String) continue;
        if (rec is! Map) continue;
        final event = rec['event'];
        if (event is! Map) continue;
        out[pk.toLowerCase()] = Map<String, dynamic>.from(event);
        _profileCacheAt[pk.toLowerCase()] = now;
      }
      for (final pk in batch) {
        if (out.containsKey(pk)) {
          _profileMissAt.remove(pk);
        } else {
          _profileMissAt[pk] = now;
        }
      }
      while (_profileMissAt.length > 5000) {
        _profileMissAt.remove(_profileMissAt.keys.first);
      }
    }
    return out;
  }

  /// Marks [pubkey] freshly cached so no D1 read is issued for it.
  void markProfileCached(String pubkey) {
    _profileCacheAt[pubkey.toLowerCase()] =
        DateTime.now().millisecondsSinceEpoch;
  }

  /// Mirrors our signed kind-0 to D1 (`profile-set`) for fast public reads; best-effort.
  Future<void> profileSet(Map<String, dynamic> signedEvent) async {
    try {
      await _signedWrite({
        'action': 'profile-set',
        'pubkey': _pubkey,
        'event': signedEvent,
      });
      final id = signedEvent['id'];
      if (id is String) markProfileCached(_pubkey);
    } catch (_) {
      // Best-effort mirror.
    }
  }

  // PM gift-wrap archive (durable identities only)

  /// Wrap ids uploaded this session, capped like the PWA (6000, trimmed to 4000).
  final Set<String> _archivedIds = {};
  final Set<String> _depositedIds = {};
  final List<_Deposit> _depositQueue = [];
  List<_Deposit>? _depositInflight;
  final Random _depositRandom = Random.secure();
  Timer? _depositTimer;
  Timer? _depositPersistTimer;
  int depositDropped = 0;
  int depositFailed = 0;
  int _depositFailStreak = 0;
  int _depositSeq = 0;
  DateTime? _depositRetryAt;
  WrapBucket? _depositBucket;
  Future<void> Function(Map<String, dynamic> state)? _depositSave;
  Future<Map<String, dynamic>> Function()? _depositLoad;

  int get depositPending => _depositQueue.length;

  void setDepositStore({
    required Future<void> Function(Map<String, dynamic> state) save,
    required Future<Map<String, dynamic>> Function() load,
  }) {
    _depositSave = save;
    _depositLoad = load;
  }

  /// Uploads wraps p-tagged to us into our D1 inbox (`pm-put`); no-op for ephemeral identities. Returns the count sent.
  Future<int> pmPut(List<Map<String, dynamic>> wraps) async {
    if (!_durable) return 0;
    final batch = <Map<String, dynamic>>[];
    for (final w in wraps) {
      final id = w['id'];
      if (id is! String || id.isEmpty) continue;
      if (!_addressedTo(w, _pubkey)) continue;
      if (_archivedIds.contains(id)) continue;
      _archivedIds.add(id);
      batch.add(w);
    }
    _trim(_archivedIds);
    if (batch.isEmpty) return 0;
    try {
      await _signedWrite({
        'action': 'pm-put',
        'pubkey': _pubkey,
        'events': batch.take(100).toList(),
      });
      return batch.length;
    } catch (_) {
      return 0;
    }
  }

  Future<int> pmDeposit(List<Map<String, dynamic>> wraps,
      {int tier = WrapTier.critical}) async {
    final batch = <_Deposit>[];
    for (final w in wraps) {
      final id = w['id'];
      if (id is! String || id.isEmpty) continue;
      final recipient = _recipientOf(w);
      if (recipient == null || recipient == _pubkey) continue;
      if (_depositedIds.contains(id)) continue;
      _depositedIds.add(id);
      batch.add(_Deposit(w, tier, ++_depositSeq, _nowMs(), 0));
    }
    _trim(_depositedIds);
    if (batch.isEmpty) return 0;
    final sent = batch.take(100).toList();
    _depositQueue.addAll(batch.skip(100));
    _depositBucket = wrapBucketTake(
            _depositBucket, _nowMs(), sent.length, kDepositWrapBucket,
            force: true)
        .state;
    try {
      await _api.storageAction({
        'action': 'pm-deposit',
        'events': [for (final e in sent) e.wrap],
      });
      _depositFailStreak = 0;
      _armDepositRetry();
      return batch.length;
    } catch (e) {
      _requeueDeposits(sent, e);
      _armDepositRetry();
      return 0;
    }
  }

  int _nowMs() => _now().millisecondsSinceEpoch;

  void enqueueDeposit(Map<String, dynamic> wrap, {int tier = WrapTier.critical}) {
    final id = wrap['id'];
    if (id is! String || id.isEmpty) return;
    final recipient = _recipientOf(wrap);
    if (recipient == null || recipient == _pubkey) return;
    if (_depositedIds.contains(id)) return;
    _depositedIds.add(id);
    _trim(_depositedIds);
    final t = tier == 0 || tier == 1 || tier == 2 ? tier : WrapTier.normal;
    _depositQueue.add(_Deposit(wrap, t, ++_depositSeq, _nowMs(), 0));
    _enforceDepositCap();
    _persistDepositsSoon();
    _depositTimer ??= Timer(_depositDelay(false), () => _flushDeposits());
  }

  void _enforceDepositCap() {
    if (_depositQueue.length <= kPmDepositQueueMax) return;
    final gone = wrapQueueEvict([
      for (final e in _depositQueue) WrapQueueEntry(e.id, e.tier, e.seq)
    ], kPmDepositQueueMax)
        .evicted
        .toSet();
    _depositQueue.removeWhere((e) => gone.contains(e.id));
    depositDropped += gone.length;
  }

  void _persistDepositsSoon() {
    if (_depositSave == null || _depositPersistTimer != null) return;
    _depositPersistTimer =
        Timer(const Duration(milliseconds: kPmDepositPersistMs), () {
      _depositPersistTimer = null;
      unawaited(_persistDeposits());
    });
  }

  Future<void> _persistDeposits() async {
    final save = _depositSave;
    if (save == null) return;
    final entries = [
      ...?_depositInflight,
      ..._depositQueue,
    ];
    try {
      await save(entries.isEmpty
          ? <String, dynamic>{}
          : {
              'pubkey': _pubkey,
              'entries': [for (final e in entries) e.toJson()],
            });
    } catch (_) {
      return;
    }
  }

  Future<void> persistDepositsNow() async {
    _depositPersistTimer?.cancel();
    _depositPersistTimer = null;
    await _persistDeposits();
  }

  Future<int> restoreDeposits() async {
    final load = _depositLoad;
    if (load == null) return 0;
    Map<String, dynamic> state;
    try {
      state = await load();
    } catch (_) {
      return 0;
    }
    if (state['pubkey'] != _pubkey) return 0;
    final raw = state['entries'];
    if (raw is! List) return 0;
    final now = _nowMs();
    final have = {for (final e in _depositQueue) e.id};
    var added = 0;
    for (final r in raw) {
      if (r is! Map) continue;
      final ev = r['ev'];
      if (ev is! Map) continue;
      final wrap = ev.cast<String, dynamic>();
      final id = wrap['id'];
      if (id is! String || id.isEmpty || have.contains(id)) continue;
      final at = (r['at'] as num?)?.toInt() ?? now;
      if (now - at > kPmDepositMaxAgeMs) continue;
      final tier = (r['tier'] as num?)?.toInt() ?? WrapTier.normal;
      final seq = (r['seq'] as num?)?.toInt() ?? 0;
      have.add(id);
      _depositedIds.add(id);
      if (seq > _depositSeq) _depositSeq = seq;
      _depositQueue.add(_Deposit(wrap, tier == 0 || tier == 1 || tier == 2 ? tier : WrapTier.normal, seq, at, (r['tries'] as num?)?.toInt() ?? 0));
      added++;
    }
    if (added == 0) return 0;
    _enforceDepositCap();
    _depositTimer ??= Timer(_depositDelay(true), () => _flushDeposits());
    return added;
  }

  Duration _depositDelay(bool backlog) => Duration(
      milliseconds: (backlog ? kPmDepositBacklogMs : kPmDepositFlushMs) +
          _depositRandom.nextInt(kPmDepositFlushJitterMs + 1));

  int _depositBatchSize() =>
      kPmDepositBatchMin +
      _depositRandom.nextInt(kPmDepositBatchMax - kPmDepositBatchMin + 1);

  Duration _depositRetryWait() {
    final at = _depositRetryAt;
    if (at == null) return Duration.zero;
    final wait = at.difference(_now());
    return wait.isNegative ? Duration.zero : wait;
  }

  bool _depositRetryable(Object err) {
    if (err is! ApiException) return true;
    final status = err.statusCode;
    if (status == 0) return true;
    return status == 408 || status == 429 || status >= 500;
  }

  Duration _depositRetryDelay(Object err, int streak) {
    final exp = streak < 1 ? 0 : (streak > 17 ? 16 : streak - 1);
    final backoff = min(kPmDepositRetryMaxMs, kPmDepositRetryBaseMs << exp);
    final told = err is ApiException ? err.retryAfter : null;
    final toldMs =
        told == null ? 0 : min(kPmDepositRetryMaxMs, told.inMilliseconds);
    return Duration(
        milliseconds: max(backoff, toldMs) +
            _depositRandom.nextInt(kPmDepositRetryBaseMs ~/ 2 + 1));
  }

  void _requeueDeposits(List<_Deposit> batch, Object err) {
    final retryable = _depositRetryable(err);
    final status = err is ApiException ? err.statusCode : 0;
    final counts = status != 0 && status != 429;
    final keep = <_Deposit>[];
    for (final e in batch) {
      if (!retryable) continue;
      if (counts) e.tries++;
      if (counts && e.tries >= kPmDepositMaxAttempts) continue;
      keep.add(e);
    }
    depositFailed += batch.length - keep.length;
    if (status == 429) _depositBucket = WrapBucket(0, _nowMs());
    if (keep.isNotEmpty) {
      _depositFailStreak++;
      _depositRetryAt = _now().add(_depositRetryDelay(err, _depositFailStreak));
      _depositQueue.addAll(keep);
      _enforceDepositCap();
    }
    _persistDepositsSoon();
  }

  Duration _depositPaceWait() {
    final avail = wrapBucketAvailable(_depositBucket, _nowMs(), kDepositWrapBucket);
    if (avail >= 1) return Duration.zero;
    final r = wrapBucketTake(_depositBucket, _nowMs(), 1, kDepositWrapBucket);
    return Duration(milliseconds: r.waitMs);
  }

  bool _depositsHalted = false;

  void haltDeposits() {
    _depositsHalted = true;
    _depositTimer?.cancel();
    _depositTimer = null;
  }

  void _armDepositRetry() {
    if (_depositsHalted || _depositQueue.isEmpty) return;
    final backlog = _depositDelay(true);
    var wait = _depositRetryWait();
    final pace = _depositPaceWait();
    if (pace > wait) wait = pace;
    _depositTimer ??=
        Timer(wait > backlog ? wait : backlog, () => _flushDeposits());
  }

  Future<void> _flushDeposits({bool rearm = true}) async {
    _depositTimer = null;
    if (_depositsHalted) return;
    final now = _nowMs();
    final before = _depositQueue.length;
    _depositQueue.removeWhere((e) => now - e.at > kPmDepositMaxAgeMs);
    if (_depositQueue.length != before) {
      depositFailed += before - _depositQueue.length;
      _persistDepositsSoon();
    }
    if (_depositQueue.isEmpty) return;
    if (_depositRetryWait() > Duration.zero) {
      if (rearm) _armDepositRetry();
      return;
    }
    final avail =
        wrapBucketAvailable(_depositBucket, now, kDepositWrapBucket);
    if (avail < 1) {
      if (rearm) _armDepositRetry();
      return;
    }
    var n = _depositBatchSize();
    if (n > _depositQueue.length) n = _depositQueue.length;
    if (n > avail) n = avail;
    _depositBucket =
        wrapBucketTake(_depositBucket, now, n, kDepositWrapBucket).state;
    final byId = {for (final e in _depositQueue) e.id: e};
    final order = wrapTierOrder(
      [for (final e in _depositQueue) WrapQueueEntry(e.id, e.tier, e.seq)],
      [for (var i = 0; i < _depositQueue.length; i++) _depositRandom.nextInt(0x40000000)],
    );
    final batch = [for (final id in order.take(n)) byId[id]!];
    final sending = batch.toSet();
    _depositQueue.removeWhere(sending.contains);
    _depositInflight = batch;
    try {
      await _api.storageAction({
        'action': 'pm-deposit',
        'events': [for (final e in batch) e.wrap],
      });
      _depositInflight = null;
      _depositFailStreak = 0;
      _persistDepositsSoon();
    } catch (e) {
      _depositInflight = null;
      _requeueDeposits(batch, e);
    }
    if (rearm) _armDepositRetry();
  }

  Future<void> flushDeposits() async {
    _depositTimer?.cancel();
    _depositTimer = null;
    while (!_depositsHalted &&
        _depositQueue.isNotEmpty &&
        _depositRetryWait() == Duration.zero &&
        _depositPaceWait() == Duration.zero) {
      await _flushDeposits(rearm: false);
    }
    _armDepositRetry();
  }

  /// Deletes wraps from our D1 inbox in 200-id chunks; returns rows removed; no-op for ephemeral identities.
  Future<int> pmDelete(List<String> ids) async {
    if (!_durable) return 0;
    final clean = <String>[];
    final seen = <String>{};
    for (final raw in ids) {
      final id = raw.toLowerCase();
      if (_isHex64(id) && seen.add(id)) clean.add(id);
    }
    var removed = 0;
    for (var i = 0; i < clean.length; i += 200) {
      final end = (i + 200) < clean.length ? i + 200 : clean.length;
      try {
        final res = await _signedWrite({
          'action': 'pm-delete',
          'pubkey': _pubkey,
          'ids': clean.sublist(i, end),
        });
        removed += (res['removed'] as num?)?.toInt() ?? 0;
      } catch (_) {
        // Best-effort purge.
      }
    }
    return removed;
  }

  /// Oldest restored wrap ts and an end-of-history flag for the pager.
  int? _pmOldestTs;
  bool _pmNoMore = false;

  /// Restores a page of archived wraps (oldest to newest, deduped) and advances the pager; empty for ephemeral identities.
  Future<List<Map<String, dynamic>>> pmGet({
    int since = 0,
    int before = 0,
    int limit = 200,
  }) async {
    final page = await _pmLegacyPage(since: since, before: before, limit: limit);
    if (page == null) return const [];
    _pmNotePage(page, limit);
    return page.events;
  }

  Future<_PmPage?> _pmLegacyPage({
    int since = 0,
    int before = 0,
    int limit = 200,
    void Function(String? head)? onHead,
  }) async {
    if (!_durable) return null;
    StorageStream stream;
    try {
      stream = await _api.storageStream({
        'action': 'pm-get',
        'pubkey': _pubkey,
        'since': since,
        if (before > 0) 'before': before,
        'limit': limit,
        'auth': await _auth('pm-get'),
      });
    } catch (_) {
      _pmMissed = true;
      return null;
    }
    onHead?.call(stream.headers['x-cursor-head']);
    var rows = 0;
    var oldest = 0;
    final events = <Map<String, dynamic>>[];
    for (final raw in stream.items) {
      if (raw is! Map) continue;
      final item = keptAsOriginal(raw);
      final id = item['id'];
      if (id is! String || id.isEmpty) continue;
      rows++;
      final ts = (item['created_at'] as num?)?.toInt() ?? 0;
      if (ts > 0 && (oldest == 0 || ts < oldest)) oldest = ts;
      if (_archivedIds.contains(id)) continue;
      _archivedIds.add(id);
      events.add(Map<String, dynamic>.from(item));
    }
    _trim(_archivedIds);
    events.sort((a, b) => _createdAt(a).compareTo(_createdAt(b)));
    return _PmPage(
        events: events, rows: rows, oldest: oldest, hasMore: stream.hasMore);
  }

  void _pmNotePage(_PmPage page, int limit) {
    if (!page.hasMore || page.rows < limit) _pmNoMore = true;
    final oldest = page.oldest;
    if (oldest > 0 && (_pmOldestTs == null || oldest < _pmOldestTs!)) {
      _pmOldestTs = oldest;
    }
  }

  Future<List<Map<String, dynamic>>> pmGapWindow({
    required int floorSec,
    required int sinceSec,
  }) async {
    final events = <Map<String, dynamic>>[];
    var after = D1Cursor.startAfter('${floorSec < 0 ? 0 : floorSec * 1000}');
    if (after == null) return events;
    for (var page = 0; page < D1Cursor.catchupPages; page++) {
      final stream = await _api.storageStream({
        'action': 'pm-get',
        'pubkey': _pubkey,
        'after': after,
        'since': sinceSec < 0 ? 0 : sinceSec,
        'limit': D1Cursor.pageLimit,
        'auth': await _auth('pm-get'),
      });
      for (final raw in stream.items) {
        if (raw is! Map) continue;
        final item = keptAsOriginal(raw);
        final id = item['id'];
        if (id is! String || id.isEmpty) continue;
        if (_archivedIds.contains(id)) continue;
        _archivedIds.add(id);
        events.add(Map<String, dynamic>.from(item));
      }
      final step = D1Cursor.step(page, after, stream.headers['x-cursor'],
          stream.headers['x-has-more']);
      final next = step.next;
      if (!step.serverOk || next == null) break;
      after = next;
    }
    _trim(_archivedIds);
    events.sort((a, b) => _createdAt(a).compareTo(_createdAt(b)));
    return events;
  }

  Future<List<Map<String, dynamic>>> pmScanForward({
    required int since,
    int limit = 500,
    List<String>? pubkeys,
  }) async {
    List<String>? keys;
    if (pubkeys != null) {
      final seen = <String>{};
      keys = [
        for (final raw in pubkeys)
          if (_isHex64(raw.toLowerCase()) && seen.add(raw.toLowerCase()))
            raw.toLowerCase(),
      ].take(200).toList();
      if (keys.isEmpty) return const [];
    } else if (!_durable) {
      throw StateError('no archive');
    }
    final stream = await _api.storageStream({
      'action': 'pm-get',
      if (keys == null) 'pubkey': _pubkey,
      'pubkeys': ?keys,
      'since': since,
      'asc': true,
      'limit': limit,
      if (keys == null) 'auth': await _auth('pm-get'),
    });
    return [
      for (final item in stream.items)
        if (item is Map && item['id'] is String)
          Map<String, dynamic>.from(keys == null ? keptAsOriginal(item) : item),
    ];
  }

  static final RegExp _hexId = RegExp(r'^[0-9a-f]{64}$');

  static Map keptAsOriginal(Map item) {
    final tags = item['tags'];
    if (tags is! List) return item;
    for (final t in tags) {
      if (t is List &&
          t.length > 1 &&
          t[0] == 'o' &&
          t[1] is String &&
          _hexId.hasMatch(t[1] as String)) {
        return {...item, 'id': t[1]};
      }
    }
    return item;
  }

  String Function(String dTag)? rowPlan;

  Future<Map<String, dynamic>> fsRequest(
      String action, Map<String, dynamic> body) async {
    final req = {'action': action, 'pubkey': _pubkey, ...body};
    if (action == 'settings-fs-get') {
      return _api.storageAction({...req, 'auth': await _auth(action)});
    }
    return _signedWrite(req);
  }

  Future<Map<String, dynamic>> callIce(String callTag) => _signedSend({
        'action': 'call-ice',
        'pubkey': _pubkey,
        'call': callTag,
      });

  Future<String?> fsSeal(String plaintext) async {
    final kems = await _pqSelfKeyCandidates();
    if (kems.isEmpty) return null;
    try {
      return await pq.pq2Seal(await _signer.nip44Encrypt(_pubkey, plaintext),
          _pubkey, _pubkey, kems.first.kemPk);
    } catch (_) {
      return null;
    }
  }

  Future<String?> fsOpen(String blob) => _decryptFromSelf(blob);

  Future<void> forgetHistoryRows() async {
    final rows = {
      ...(await _settingsHaveLoad()).keys,
      d1Category('nymchat-notifications'),
    };
    for (final category in rows) {
      if (rowPlan?.call('nymchat-notifications') != 'skip') return;
      await _signedWrite({
        'action': 'settings-delete',
        'pubkey': _pubkey,
        'category': category,
      });
      _rows.forgetRow(category);
    }
    _publishedSectionJson.removeWhere((dTag, _) =>
        dTag.startsWith('nymchat-history-') || dTag == 'nymchat-notifications');
    _settingsHaveCommit({});
  }

  static const String pmCursorKey = 'pmD1Cursor';
  static const String inboxCursorKey = 'pmInboxCursors';

  Future<Map<String, dynamic>?> Function(String key)? _cursorLoad;
  void Function(String key, Map<String, dynamic> rec)? _cursorCommit;
  ({bool anyCapped, int cappedOldest}) Function()? _pmCacheShape;

  void setCursorStore({
    required Future<Map<String, dynamic>?> Function(String key) load,
    required void Function(String key, Map<String, dynamic> rec) commit,
    ({bool anyCapped, int cappedOldest}) Function()? cacheShape,
  }) {
    _cursorLoad = load;
    _cursorCommit = commit;
    _pmCacheShape = cacheShape;
  }

  String? _pmCursor;
  bool _pmCursorLoaded = false;
  final List<_HeldWrap> _pmHolds = [];
  int _pmHeldSince = 0;
  Future<void>? _pmPass;
  int _pmPassDoneAt = 0;
  bool _pmRetrying = false;

  String? get pmD1Cursor => _pmCursor;

  int _pmEvictedTs = 0;

  void notePmEvicted(int tsSec) {
    if (tsSec <= 0) return;
    if (tsSec > _pmEvictedTs) _pmEvictedTs = tsSec;
    if (_pmCursorLoaded && _pmCursor != null) _pmCursorCommitNow();
  }

  int get pmHeldCount => _pmHolds.length;

  void resetD1Cursors() {
    _pmCursor = null;
    _pmCursorLoaded = true;
    _pmHolds.clear();
    _pmHeldSince = 0;
    _pmPassDoneAt = 0;
    _archivedIds.clear();
    _inboxMap = {};
    _inboxLoaded = true;
    _inboxHolds.clear();
    _inboxHeldSince = 0;
    _inboxDoneAt.clear();
    _inboxForced.clear();
    _inboxLegacyServer = false;
    _pmCursorCommitNow();
    _inboxCommitNow();
  }

  bool _pmMissed = false;

  bool get pmRestoreReached => _pmPassDoneAt > 0 && !_pmMissed;

  Future<void> pmRestore({required ArchiveReplay replay, bool force = false}) {
    if (!_durable) return Future.value();
    final running = _pmPass;
    if (running != null) return running;
    if (!force && D1Cursor.coalesce(_pmPassDoneAt, _nowMs())) {
      return Future.value();
    }
    late final Future<void> pass;
    _pmMissed = false;
    pass = _pmRestorePass(replay).whenComplete(() {
      if (identical(_pmPass, pass)) _pmPass = null;
      _pmPassDoneAt = _nowMs();
    });
    _pmPass = pass;
    return pass;
  }

  Future<void> _pmCursorLoad() async {
    if (_pmCursorLoaded) return;
    _pmCursorLoaded = true;
    final load = _cursorLoad;
    if (load == null) return;
    Map<String, dynamic>? rec;
    try {
      rec = await load(pmCursorKey);
    } catch (_) {
      rec = null;
    }
    if (rec == null) return;
    final pk = rec['pk'];
    if (pk is String && pk.isNotEmpty && pk != _pubkey) return;
    final held = (rec['heldSince'] as num?)?.toInt() ?? 0;
    if (held > 0) _pmHeldSince = held;
    final c = rec['c'];
    if (!D1Cursor.valid(c)) return;
    _pmCursor = c as String;
    _pmPagerFromRecord(rec);
  }

  void _pmPagerFromRecord(Map<String, dynamic> rec) {
    final shape = _pmCacheShape?.call() ?? (anyCapped: false, cappedOldest: 0);
    final saved = (rec['oldestTs'] as num?)?.toInt() ?? 0;
    final capStart = shape.anyCapped && shape.cappedOldest > 0
        ? shape.cappedOldest + 172800
        : 0;
    final evicted = (rec['evictedTs'] as num?)?.toInt() ?? 0;
    final evictStart = evicted > 0 ? evicted + 172800 : 0;
    var start = saved > capStart ? saved : capStart;
    if (evictStart > start) start = evictStart;
    _pmOldestTs = start > 0 ? start : null;
    _pmNoMore = rec['noMore'] == true && !shape.anyCapped && evictStart == 0;
    if (_pmOldestTs == null && !_pmNoMore) _pmNoMore = true;
  }

  Future<void> _pmRestorePass(ArchiveReplay replay) async {
    await _pmCursorLoad();
    final start = _pmCursor;
    if (start == null) return _pmRestoreCold(replay);
    var after = D1Cursor.startAfter(start)!;
    String? best = start;
    for (var page = 0; page < D1Cursor.catchupPages; page++) {
      StorageStream stream;
      try {
        stream = await _api.storageStream({
          'action': 'pm-get',
          'pubkey': _pubkey,
          'after': after,
          'limit': D1Cursor.pageLimit,
          'auth': await _auth('pm-get'),
        });
      } catch (_) {
        _pmMissed = true;
        break;
      }
      final events = _freshWraps(stream.items, own: true);
      final step = D1Cursor.step(page, after, stream.headers['x-cursor'],
          stream.headers['x-has-more']);
      if (!step.serverOk) {
        _pmCursor = null;
        _pmHolds.clear();
        _pmHeldSince = 0;
        await replay(events);
        _pmCursorCommitNow();
        return _pmRestoreCold(replay, noCursor: true);
      }
      final verdicts = await replay(events);
      _holdVerdicts(_pmHolds, events, verdicts, after, const [],
          (since) => _pmHeldSince = since, () => _pmHeldSince);
      best = D1Cursor.newer(best, step.cursor);
      _pmCursor = best;
      final next = step.next;
      if (next == null) break;
      after = next;
      if ((page + 1) % D1Cursor.maxPages == 0) _pmCursorCommitNow();
    }
    await pmRetryHeld(replay: replay);
    _pmCursorCommitNow();
  }

  bool _pmColdDone = false;

  Future<void> _pmRestoreCold(ArchiveReplay replay,
      {bool noCursor = false}) async {
    final first = !_pmColdDone;
    if (first) {
      _pmOldestTs = null;
      _pmNoMore = false;
    }
    var before = 0;
    String? head;
    for (var page = 0; page < D1Cursor.maxPages; page++) {
      final got = await _pmLegacyPage(
        before: before,
        limit: D1Cursor.pageLimit,
        onHead: page == 0 ? (h) => head = h : null,
      );
      if (got == null) break;
      _pmColdDone = true;
      _pmNotePage(got, D1Cursor.pageLimit);
      final verdicts = await replay(got.events);
      _holdVerdicts(_pmHolds, got.events, verdicts, null, const [],
          (since) => _pmHeldSince = since, () => _pmHeldSince);
      if (!got.hasMore || got.rows < D1Cursor.pageLimit || got.oldest == 0) {
        break;
      }
      if (!first && got.events.isEmpty) break;
      before = got.oldest;
    }
    if (noCursor) return;
    final c = D1Cursor.fromHead(head);
    if (c == null) return;
    _pmCursorLoaded = true;
    _pmCursor = D1Cursor.newer(_pmCursor, c);
    await pmRetryHeld(replay: replay);
    _pmCursorCommitNow();
  }

  List<Map<String, dynamic>> _freshWraps(List<dynamic> items,
      {bool own = false}) {
    final out = <Map<String, dynamic>>[];
    for (final raw in items) {
      if (raw is! Map) continue;
      final item = own ? keptAsOriginal(raw) : raw;
      final id = item['id'];
      if (id is! String || id.isEmpty) continue;
      _archivedIds.add(id);
      out.add(Map<String, dynamic>.from(item));
    }
    _trim(_archivedIds);
    out.sort((a, b) => _createdAt(a).compareTo(_createdAt(b)));
    return out;
  }

  void _holdVerdicts(
    List<_HeldWrap> holds,
    List<Map<String, dynamic>> events,
    Map<String, String> verdicts,
    String? after,
    List<String> keys,
    void Function(int since) setHeldSince,
    int Function() heldSince,
  ) {
    if (verdicts.isEmpty) return;
    final now = _nowMs();
    for (final ev in events) {
      final id = ev['id'] as String;
      final kind = verdicts[id];
      if (kind != 'hold' && kind != 'retry') continue;
      if (holds.any((h) => h.id == id)) continue;
      final persist = kind == 'hold';
      final prior = heldSince();
      final since =
          persist && prior > 0 && now - prior < D1Cursor.holdMs ? prior : now;
      if (persist && prior == 0) setHeldSince(since);
      holds.add(_HeldWrap(
        id: id,
        wrap: ev,
        since: since,
        persist: persist,
        after: D1Cursor.valid(after) ? after : null,
        keys: keys,
      ));
      while (holds.length > 500) {
        holds.removeAt(0);
      }
    }
  }

  Future<bool> pmRetryHeld({required ArchiveReplay replay}) async {
    var changed = false;
    if (_pmHolds.isNotEmpty && !_pmRetrying) {
      _pmRetrying = true;
      try {
        changed = await _retryHolds(_pmHolds, replay);
        if (_pmHolds.isEmpty) _pmHeldSince = 0;
      } finally {
        _pmRetrying = false;
      }
      if (changed) _pmCursorCommitNow();
    }
    final inbox = await _inboxRetryHeld(replay);
    return changed || inbox;
  }

  Future<bool> _retryHolds(List<_HeldWrap> holds, ArchiveReplay replay) async {
    final now = _nowMs();
    var changed = false;
    final live = <_HeldWrap>[];
    for (final h in holds) {
      if (now - h.since >= D1Cursor.holdMs) {
        changed = true;
      } else {
        live.add(h);
      }
    }
    final seen = {for (final h in holds) h.id};
    if (live.isEmpty) {
      holds.clear();
      return changed;
    }
    final verdicts = await replay([for (final h in live) h.wrap]);
    final keep = [
      for (final h in live)
        if (verdicts[h.id] == 'hold' || verdicts[h.id] == 'retry') h,
    ];
    if (keep.length != live.length) changed = true;
    final kept = {for (final h in keep) h.id};
    holds.removeWhere((h) => seen.contains(h.id) && !kept.contains(h.id));
    return changed;
  }

  void _pmCursorCommitNow() {
    final commit = _cursorCommit;
    if (commit == null) return;
    final now = _nowMs();
    final held = [
      for (final h in _pmHolds)
        if (h.persist) (since: h.since as int?, after: h.after as Object?),
    ];
    final active = held.where((h) => now - h.since! < D1Cursor.holdMs);
    commit(pmCursorKey, {
      'pk': _pubkey,
      'c': D1Cursor.persistable(_pmCursor, held, now),
      'noMore': _pmNoMore,
      'oldestTs': _pmOldestTs ?? 0,
      'evictedTs': _pmEvictedTs,
      'heldSince': active.isNotEmpty
          ? (_pmHeldSince > 0 ? _pmHeldSince : now)
          : 0,
    });
  }

  /// Loads the next older page; empty when there is no more history.
  bool get pmArchiveHasOlder => !_pmNoMore && _pmOldestTs != null;

  Future<List<Map<String, dynamic>>> pmLoadOlderFromD1() async {
    if (_pmNoMore || _pmOldestTs == null) return const [];
    final got = await pmGet(before: _pmOldestTs!, limit: 200);
    if (D1Cursor.valid(_pmCursor)) _pmCursorCommitNow();
    return got;
  }

  Map<String, String> _inboxMap = {};
  bool _inboxLoaded = false;
  final List<_HeldWrap> _inboxHolds = [];
  int _inboxHeldSince = 0;
  final Map<String, int> _inboxDoneAt = {};
  final Set<String> _inboxQueue = {};
  final Set<String> _inboxForced = {};
  Future<void>? _inboxRunning;
  bool _inboxLegacyServer = false;
  bool _inboxRetrying = false;
  List<String>? Function()? _inboxLiveKeys;

  Map<String, String> get pmInboxCursors => Map.unmodifiable(_inboxMap);

  void setInboxLiveKeys(List<String>? Function() live) => _inboxLiveKeys = live;

  Future<void> pmInboxRestore(List<String> keys,
      {required ArchiveReplay replay, bool force = false}) {
    for (final raw in keys) {
      final pk = raw.toLowerCase();
      if (!_isHex64(pk)) continue;
      _inboxQueue.add(pk);
      if (force) _inboxForced.add(pk);
    }
    final running = _inboxRunning;
    if (running != null) return running;
    late final Future<void> run;
    run = _inboxDrain(replay).whenComplete(() {
      if (identical(_inboxRunning, run)) _inboxRunning = null;
    });
    _inboxRunning = run;
    return run;
  }

  Future<void> _inboxDrain(ArchiveReplay replay) async {
    while (_inboxQueue.isNotEmpty) {
      final batch = _inboxQueue.toList();
      _inboxQueue.clear();
      final now = _nowMs();
      final due = [
        for (final k in batch)
          if (_inboxForced.contains(k) ||
              !D1Cursor.coalesce(_inboxDoneAt[k], now))
            k,
      ];
      _inboxForced.removeAll(batch);
      if (due.isEmpty) continue;
      try {
        await _inboxPass(due, replay);
      } catch (_) {}
    }
  }

  Future<void> _inboxLoad() async {
    if (_inboxLoaded) return;
    _inboxLoaded = true;
    final load = _cursorLoad;
    if (load == null) return;
    Map<String, dynamic>? rec;
    try {
      rec = await load(inboxCursorKey);
    } catch (_) {
      rec = null;
    }
    if (rec == null) return;
    final pk = rec['pk'];
    if (pk is String && pk.isNotEmpty && pk != _pubkey) return;
    final map = rec['map'];
    if (map is Map) {
      _inboxMap = D1Cursor.inboxStore(
          map.cast<String, Object?>(), const [], null, null);
    }
    final held = (rec['heldSince'] as num?)?.toInt() ?? 0;
    if (held > 0) _inboxHeldSince = held;
  }

  Future<StorageStream> _inboxRead(List<String> chunk,
          [Map<String, dynamic>? extra]) =>
      _api.storageStream({
        'action': 'pm-get',
        'pubkeys': chunk,
        ...?extra,
      }, statsAction: 'pm-get:inbox');

  void _inboxDone(List<String> keys) {
    final t = _nowMs();
    for (final k in keys) {
      _inboxDoneAt[k] = t;
    }
  }

  Future<void> _inboxPass(List<String> keys, ArchiveReplay replay) async {
    await _inboxLoad();
    final plan = D1Cursor.inboxPlan(keys, _inboxMap);
    for (final chunk in plan.legacy) {
      StorageStream stream;
      try {
        stream = await _inboxRead(chunk);
      } catch (_) {
        continue;
      }
      final events = _freshWraps(stream.items);
      final verdicts = await replay(events);
      _holdVerdicts(_inboxHolds, events, verdicts, null, chunk,
          (since) => _inboxHeldSince = since, () => _inboxHeldSince);
      final head = D1Cursor.fromHead(stream.headers['x-cursor-head']);
      if (head != null) {
        _inboxMap = D1Cursor.inboxStore(_inboxMap, chunk, head, null);
      }
      _inboxDone(chunk);
    }
    for (final group in plan.cursor) {
      var after = group.after;
      String? best;
      var legacy = false;
      try {
        for (var page = 0; page < D1Cursor.catchupPages; page++) {
          final stream = await _inboxRead(
              group.keys, {'after': after, 'limit': D1Cursor.pageLimit});
          final events = _freshWraps(stream.items);
          final step = D1Cursor.step(page, after, stream.headers['x-cursor'],
              stream.headers['x-has-more']);
          if (!step.serverOk) {
            legacy = true;
            await replay(events);
            break;
          }
          final verdicts = await replay(events);
          _holdVerdicts(_inboxHolds, events, verdicts, after, group.keys,
              (since) => _inboxHeldSince = since, () => _inboxHeldSince);
          best = D1Cursor.newer(best, step.cursor);
          final next = step.next;
          if (next == null) break;
          after = next;
          if ((page + 1) % D1Cursor.maxPages == 0) {
            _inboxMap = D1Cursor.inboxStore(_inboxMap, group.keys, best, null);
            _inboxCommitNow();
          }
        }
      } catch (_) {}
      if (legacy) {
        _inboxMap = {
          for (final e in _inboxMap.entries)
            if (!group.keys.contains(e.key)) e.key: e.value,
        };
        _inboxLegacyServer = true;
        try {
          final stream = await _inboxRead(group.keys);
          await replay(_freshWraps(stream.items));
        } catch (_) {}
        _inboxDone(group.keys);
        continue;
      }
      if (best != null) {
        _inboxMap = D1Cursor.inboxStore(_inboxMap, group.keys, best, null);
      }
      _inboxDone(group.keys);
    }
    if (_inboxLegacyServer) _inboxMap = {};
    await _inboxRetryHeld(replay);
    _inboxCommitNow();
  }

  Future<void> pmAnonInboxRestore(List<({String pk, Uint8List sk})> ids,
      {required ArchiveReplay replay, bool force = false}) async {
    if (ids.isEmpty) return;
    await _inboxLoad();
    for (final id in ids) {
      final key = id.pk.toLowerCase();
      if (!_isHex64(key) ||
          (!force && D1Cursor.coalesce(_inboxDoneAt[key], _nowMs()))) {
        continue;
      }
      try {
        final cur = _inboxMap[key];
        if (!D1Cursor.valid(cur)) {
          final stream = await _anonRead(
              id, {'since': 0, 'before': 0, 'limit': 1000});
          await replay(_freshWraps(stream.items));
          final head = D1Cursor.fromHead(stream.headers['x-cursor-head']);
          if (head != null) {
            _inboxMap = D1Cursor.inboxStore(_inboxMap, [key], head, null);
          }
        } else {
          var after = D1Cursor.startAfter(cur)!;
          String? best;
          var legacy = false;
          for (var page = 0; page < D1Cursor.catchupPages; page++) {
            final stream = await _anonRead(
                id, {'after': after, 'limit': D1Cursor.pageLimit});
            final step = D1Cursor.step(page, after,
                stream.headers['x-cursor'], stream.headers['x-has-more']);
            await replay(_freshWraps(stream.items));
            if (!step.serverOk) {
              legacy = true;
              break;
            }
            best = D1Cursor.newer(best, step.cursor);
            final next = step.next;
            if (next == null) break;
            after = next;
          }
          if (legacy) {
            _inboxMap = Map.of(_inboxMap)..remove(key);
            final stream = await _anonRead(
                id, {'since': 0, 'before': 0, 'limit': 1000});
            await replay(_freshWraps(stream.items));
          } else if (best != null) {
            _inboxMap = D1Cursor.inboxStore(_inboxMap, [key], best, null);
          }
        }
        _inboxDoneAt[key] = _nowMs();
      } catch (_) {}
    }
    _inboxCommitNow();
  }

  Future<StorageStream> _anonRead(
      ({String pk, Uint8List sk}) id, Map<String, dynamic> extra) {
    final body = <String, dynamic>{
      'action': 'pm-get',
      'pubkey': id.pk.toLowerCase(),
      ...extra,
    };
    body['auth'] = Nip98Auth.build(
      action: 'pm-get',
      url: storageUrl(),
      privkey: id.sk,
      pubkey: id.pk.toLowerCase(),
      payload: Nip98Auth.payloadHashHex(body),
    );
    return _api.storageStream(body,
        statsAction: 'pm-get:inbox', socket: false);
  }

  Future<bool> _inboxRetryHeld(ArchiveReplay replay) async {
    if (_inboxHolds.isEmpty || _inboxRetrying) return false;
    _inboxRetrying = true;
    var changed = false;
    try {
      changed = await _retryHolds(_inboxHolds, replay);
      if (_inboxHolds.isEmpty) _inboxHeldSince = 0;
    } finally {
      _inboxRetrying = false;
    }
    if (changed) _inboxCommitNow();
    return changed;
  }

  void _inboxCommitNow() {
    final commit = _cursorCommit;
    if (commit == null) return;
    final live = _inboxLiveKeys?.call();
    _inboxMap = D1Cursor.inboxStore(_inboxMap, const [], null, live);
    final now = _nowMs();
    final out = Map<String, String>.of(_inboxMap);
    final active = [
      for (final h in _inboxHolds)
        if (h.persist && now - h.since < D1Cursor.holdMs) h,
    ];
    for (final h in active) {
      for (final k in h.keys) {
        if (!out.containsKey(k)) continue;
        if (!D1Cursor.valid(h.after)) {
          out.remove(k);
        } else {
          out[k] = D1Cursor.older(out[k], h.after)!;
        }
      }
    }
    commit(inboxCursorKey, {
      'pk': _pubkey,
      'map': out,
      'heldSince': active.isNotEmpty
          ? (_inboxHeldSince > 0 ? _inboxHeldSince : now)
          : 0,
    });
  }

  /// Restores group history deposited under our per-group ephemeral keys; public, no `since`, 200-pubkey chunks.
  Future<List<Map<String, dynamic>>> pmGetByPubkeys(
    List<String> pubkeys,
  ) async {
    final keys = <String>[];
    final seen = <String>{};
    for (final raw in pubkeys) {
      final pk = raw.toLowerCase();
      if (!_isHex64(pk) || !seen.add(pk)) continue;
      keys.add(pk);
    }
    if (keys.isEmpty) return const [];
    final events = <Map<String, dynamic>>[];
    for (var i = 0; i < keys.length; i += 200) {
      final end = (i + 200) < keys.length ? i + 200 : keys.length;
      final chunk = keys.sublist(i, end);
      StorageStream stream;
      try {
        // Public read: no pubkey/auth.
        stream = await _api.storageStream({
          'action': 'pm-get',
          'pubkeys': chunk,
        });
      } catch (_) {
        continue;
      }
      for (final item in stream.items) {
        if (item is! Map) continue;
        final id = item['id'];
        if (id is! String || id.isEmpty) continue;
        if (_archivedIds.contains(id)) continue;
        _archivedIds.add(id);
        events.add(Map<String, dynamic>.from(item));
      }
    }
    _trim(_archivedIds);
    events.sort((a, b) => _createdAt(a).compareTo(_createdAt(b)));
    return events;
  }

  // Channel archive (D1 `channel-get`)

  /// Per-channel last-fetched ms, throttling re-fetches.
  final Map<String, int> _channelFetchedAt = {};

  /// Restores channel history for up to 50 channels, skipping ones fetched in the last 60s unless [force]; public.
  Future<List<Map<String, dynamic>>> channelGet(
    List<String> channelNames, {
    bool force = false,
    int sinceSec = 0,
    bool cover = true,
    void Function(bool ok)? onResult,
  }) async {
    final now = DateTime.now().millisecondsSinceEpoch;
    final names = <String>[];
    final seen = <String>{};
    for (final raw in channelNames) {
      if (raw.isEmpty) continue;
      final name = raw.toLowerCase();
      if (!seen.add(name)) continue;
      if (!force && (_channelFetchedAt[name] ?? 0) > now - 60000) continue;
      _channelFetchedAt[name] = now;
      names.add(name);
      if (names.length >= 50) break;
    }
    if (names.isEmpty) return const [];
    final gap = sinceSec > 0 ? sinceSec : 0;
    final bySince = <int, List<String>>{};
    for (final name in names) {
      final covered = cover ? await _channelCoveredSince(name) : 0;
      final since = covered > 0 && gap > 0
          ? min(covered, gap)
          : (covered > 0 ? covered : gap);
      (bySince[since] ??= <String>[]).add(name);
    }
    final events = <Map<String, dynamic>>[];
    var ok = true;
    for (final entry in bySince.entries) {
      StorageStream stream;
      try {
        stream = await _api.storageStream({
          'action': 'channel-get',
          'channels': entry.value,
          if (entry.key > 0) 'since': entry.key,
        });
      } catch (_) {
        ok = false;
        continue;
      }
      var newest = 0;
      for (final item in stream.items) {
        if (item is! Map) continue;
        final at = item['created_at'];
        if (at is num) {
          var t = at.toInt();
          final stored = item['stored_at'];
          if (stored is num && stored > 0 && stored.toInt() ~/ 1000 < t) {
            t = stored.toInt() ~/ 1000;
          }
          if (t > newest) newest = t;
        }
        events.add(Map<String, dynamic>.from(item));
      }
      if ((stream.headers['x-nymchat-archive'] ?? '').toLowerCase() ==
          'partial') {
        ok = false;
        for (final name in entry.value) {
          _channelFetchedAt.remove(name);
        }
        continue;
      }
      if (cover) _noteChannelCovered(entry.value, newest);
    }
    onResult?.call(ok);
    return events;
  }

  static const String channelCoveredKey = 'channelCovered';
  static const int channelCoverOverlapSec = 600;
  static const int channelCoverMax = 200;

  final Map<String, int> _channelCovered = {};
  Map<String, int> _channelCoveredSaved = {};
  bool _channelCoveredLoaded = false;
  bool Function(String name)? _channelCoverGate;

  void setChannelCoverGate(bool Function(String name) gate) =>
      _channelCoverGate = gate;

  void resetChannelCovered() {
    _channelCovered.clear();
    _channelCoveredSaved = {};
    _archiveMarks.clear();
    _channelCoveredLoaded = true;
  }

  Future<void> _channelCoveredLoad() async {
    if (_channelCoveredLoaded) return;
    _channelCoveredLoaded = true;
    final load = _cursorLoad;
    if (load == null) return;
    Map<String, dynamic>? rec;
    try {
      rec = await load(channelCoveredKey);
    } catch (_) {
      rec = null;
    }
    final pk = rec?['pk'];
    final map = rec?['map'];
    if (map is! Map || (pk is String && pk.isNotEmpty && pk != _pubkey)) {
      return;
    }
    final out = <String, int>{};
    map.forEach((k, v) {
      if (k is String && v is num && v > 0) out[k] = v.toInt();
    });
    _channelCoveredSaved = out;
  }

  Future<int> _channelCoveredAt(String name) async {
    await _channelCoveredLoad();
    var covered = _channelCovered[name] ?? 0;
    if (covered <= 0) {
      final saved = _channelCoveredSaved[name] ?? 0;
      if (saved > 0 && (_channelCoverGate?.call(name) ?? false)) {
        covered = saved;
      }
    }
    return covered;
  }

  Future<int> _channelCoveredSince(String name) async {
    final covered = await _channelCoveredAt(name);
    return covered > 0 ? max(1, covered - channelCoverOverlapSec) : 0;
  }

  void _noteChannelCovered(List<String> names, int newest) {
    if (newest <= 0) return;
    for (final name in names) {
      if ((_channelCovered[name] ?? 0) < newest) _channelCovered[name] = newest;
    }
    final commit = _cursorCommit;
    if (commit == null) return;
    commit(channelCoveredKey, _channelCoveredRecord());
  }

  Map<String, dynamic>? channelCoveredRecord() =>
      _channelCoveredLoaded ? _channelCoveredRecord() : null;

  Map<String, dynamic> _channelCoveredRecord() {
    final merged = <String, int>{..._channelCoveredSaved};
    _channelCovered.forEach((k, v) {
      if (v > (merged[k] ?? 0)) merged[k] = v;
    });
    final keys = merged.keys.toList()
      ..sort((a, b) => merged[b]!.compareTo(merged[a]!));
    return {
      'pk': _pubkey,
      'map': {for (final k in keys.take(channelCoverMax)) k: merged[k]},
    };
  }

  Future<List<Map<String, dynamic>>?> channelPeek(String channel) async {
    final name = channel.toLowerCase();
    if (name.isEmpty) return const [];
    StorageStream stream;
    try {
      stream = await _api.storageStream({
        'action': 'channel-get',
        'channel': name,
      });
    } catch (_) {
      return null;
    }
    if ((stream.headers['x-nymchat-archive'] ?? '').toLowerCase() ==
        'partial') {
      return null;
    }
    return [
      for (final item in stream.items)
        if (item is Map) Map<String, dynamic>.from(item),
    ];
  }

  /// One author's rows from an archived channel, unthrottled; callers must verify signatures since D1 is only a cache.
  Future<List<Map<String, dynamic>>> channelGetByAuthor(
    String channel,
    String author,
  ) async {
    if (channel.isEmpty || author.isEmpty) return const [];
    StorageStream stream;
    try {
      stream = await _api.storageStream({
        'action': 'channel-get',
        'channel': channel,
        'authors': [author],
      });
    } catch (_) {
      return const [];
    }
    final events = <Map<String, dynamic>>[];
    for (final item in stream.items) {
      if (item is! Map) continue;
      events.add(Map<String, dynamic>.from(item));
    }
    return events;
  }

  Future<Map<String, dynamic>?> pqKey(String pubkey) async {
    final res = await _api.botAction({'action': 'pq-key', 'pubkey': pubkey});
    if (!res.containsKey('event')) {
      throw ApiException('pq-key', 200, 'missing event');
    }
    final ev = res['event'];
    return ev is Map ? Map<String, dynamic>.from(ev) : null;
  }

  /// Purges a NIP-09-deleted message; public, since the signed kind-5 is the authorization. [channel] has no `#`.
  Future<void> channelDelete(
    String channel,
    Map<String, dynamic> deletionEvent,
  ) async {
    if (channel.isEmpty) return;
    try {
      // Public: no pubkey/auth.
      await _api.storageAction({
        'action': 'channel-delete',
        'channel': channel,
        'deletionEvent': deletionEvent,
      });
    } catch (_) {
      // Best-effort purge.
    }
  }

  // Channel activity discovery (public D1 reads)

  /// Channel activity shape: name to 24 hourly buckets (0 = current hour) plus last-activity seconds.
  final Map<String, List<int>> _emptyActivity = const {};

  /// Recently active geohash channels from D1 (public); empty maps on failure.
  Future<ChannelActivityResult> channelActive() =>
      _channelDiscover('channel-active');

  /// Recently active named channels from D1 (public).
  Future<ChannelActivityResult> channelActiveNamed() =>
      _channelDiscover('channel-active-named');

  Future<ChannelActivityResult> _channelDiscover(String action) async {
    Map<String, dynamic> data;
    try {
      // Public read: no pubkey/auth.
      data = await _api.storageAction({'action': action});
    } catch (_) {
      return ChannelActivityResult(activity: _emptyActivity, last: const {});
    }
    return _parseActivity(data);
  }

  /// Last `channel-activity` fetch in ms, for the 30s throttle.
  int _activityFetchedAt = 0;

  /// Batched activity counts, 200 names a request, throttled to 30s unless [force]; public; empty on failure.
  Future<ChannelActivityResult> channelActivity(
    List<String> channelNames, {
    bool force = false,
  }) async {
    final now = DateTime.now().millisecondsSinceEpoch;
    if (!force && _activityFetchedAt != 0 && now - _activityFetchedAt < 30000) {
      return ChannelActivityResult(activity: _emptyActivity, last: const {});
    }
    final names = <String>[];
    final seen = <String>{};
    for (final raw in channelNames) {
      if (raw.isEmpty) continue;
      final name = raw.toLowerCase();
      if (!seen.add(name)) continue;
      names.add(name);
    }
    if (names.isEmpty) {
      return ChannelActivityResult(activity: _emptyActivity, last: const {});
    }
    _activityFetchedAt = now;
    final answers = [
      for (final data in await _askInChunks('channel-activity', names))
        if (data != null) _parseActivity(data),
    ];
    if (answers.isEmpty) {
      _activityFetchedAt = 0; // Allow a retry on transport failure.
      return ChannelActivityResult(activity: _emptyActivity, last: const {});
    }
    return ChannelActivityResult(activity: {
      for (final a in answers) ...a.activity,
    }, last: {
      for (final a in answers) ...a.last,
    });
  }

  static const int channelNamesPerRequest = 200;

  static List<List<String>> _channelChunks(List<String> names) => [
        for (var i = 0; i < names.length; i += channelNamesPerRequest)
          names.sublist(i, min(i + channelNamesPerRequest, names.length)),
      ];

  Future<List<Map<String, dynamic>?>> _askInChunks(
          String action, List<String> names) =>
      Future.wait([
        for (final chunk in _channelChunks(names))
          _api
              .storageAction({'action': action, 'channels': chunk})
              .then<Map<String, dynamic>?>((d) => d)
              .catchError((_) => null),
      ]);

  final Map<String, ChannelArchiveMark> _archiveMarks = {};

  Future<Map<String, ChannelArchiveMark>> channelLatest(
      Iterable<String> channelNames) async {
    final names = <String>{
      for (final n in channelNames)
        if (n.isNotEmpty) n.toLowerCase(),
    }.toList();
    if (names.isEmpty) return const {};
    final chunks = _channelChunks(names);
    final answers = await _askInChunks('channel-latest', names);
    final out = <String, ChannelArchiveMark>{};
    for (var i = 0; i < chunks.length; i++) {
      final latest = answers[i]?['latest'];
      final stored = answers[i]?['stored'];
      if (latest is! Map || stored is! Map) continue;
      int read(Map<dynamic, dynamic> from, String name) {
        final v = from[name];
        return v is num && v > 0 ? v.toInt() : 0;
      }

      for (final name in chunks[i]) {
        out[name] =
            ChannelArchiveMark(read(latest, name), read(stored, name));
      }
    }
    return out;
  }

  Future<Set<String>> channelsUnchanged(
      Map<String, ChannelArchiveMark> marks) async {
    final same = <String>{};
    for (final e in marks.entries) {
      final seen = _archiveMarks[e.key];
      final held = max(seen?.atSec ?? 0, await _channelCoveredAt(e.key));
      if (e.value.atSec > held) continue;
      if (seen != null && e.value.storedMs > seen.storedMs) continue;
      same.add(e.key);
      _archiveMarks[e.key] = e.value;
    }
    return same;
  }

  void noteArchiveMark(String name, ChannelArchiveMark mark) =>
      _archiveMarks[name.toLowerCase()] = mark;

  /// Parses a channel-activity response, lowercasing names and tolerating malformed fields.
  static ChannelActivityResult _parseActivity(Map<String, dynamic> data) {
    final activity = <String, List<int>>{};
    final rawAct = data['activity'];
    if (rawAct is Map) {
      rawAct.forEach((name, buckets) {
        if (buckets is! List) return;
        activity[name.toString().toLowerCase()] = [
          for (final b in buckets) (b is num) ? b.toInt() : 0,
        ];
      });
    }
    final last = <String, int>{};
    final rawLast = data['last'];
    if (rawLast is Map) {
      rawLast.forEach((name, ts) {
        if (ts is num && ts > 0) {
          last[name.toString().toLowerCase()] = ts.toInt();
        }
      });
    }
    return ChannelActivityResult(activity: activity, last: last);
  }

  // Custom-emoji archive (D1 `emoji-get`)

  /// Last `emoji-get` fetch in ms; refetched at most every 10 minutes.
  int _emojiFetchedAt = 0;

  /// Archived NIP-30 packs and our 10030 list from D1, throttled to 10 minutes; empty on failure.
  static const String emojiMetaKey = 'nym_custom_emoji_d1';
  static const int emojiRefreshMs = 6 * 60 * 60 * 1000;
  static const int emojiPackCacheMax = 200;
  static final RegExp _etagRe = RegExp(r'^[0-9a-f]{32}$');

  Future<List<Map<String, dynamic>>> emojiGet(
      {bool force = false, bool heldPacks = false, bool socket = true}) async {
    final now = _nowMs();
    if (!force && _emojiFetchedAt != 0 && now - _emojiFetchedAt < 600000) {
      return const [];
    }
    final kv = await _kvOrOpen();
    Map<String, dynamic>? meta;
    if (heldPacks && kv != null) {
      try {
        final raw = jsonDecode(kv.getString(emojiMetaKey) ?? 'null');
        if (raw is Map) meta = raw.cast<String, dynamic>();
      } catch (_) {
        meta = null;
      }
    }
    final at = meta?['at'];
    if (!force &&
        at is num &&
        now >= at.toInt() &&
        now - at.toInt() < emojiRefreshMs) {
      return const [];
    }
    _emojiFetchedAt = now;
    final held = meta?['etag'];
    final etag = held is String && _etagRe.hasMatch(held) ? held : null;
    final events = <Map<String, dynamic>>[];
    var packs = 0;
    void take(StorageStream stream) {
      for (final item in stream.items) {
        if (item is! Map) continue;
        if (item['kind'] == 30030) packs++;
        events.add(Map<String, dynamic>.from(item));
      }
    }

    StorageStream head;
    var paged = true;
    try {
      head = await _api.storageStream({
        'action': 'emoji-page',
        'etag': ?etag,
      }, socket: socket);
    } catch (_) {
      paged = false;
      try {
        head = await _api.storageStream({
          'action': 'emoji-get',
          'etag': ?etag,
        }, socket: socket);
      } catch (_) {
        _emojiFetchedAt = 0;
        return const [];
      }
    }
    take(head);
    final tag = head.headers['x-etag'];
    final same = etag != null && head.headers['x-same'] == '1';
    emojiCursor = paged ? (head.headers['x-next'] ?? '') : '';
    for (var page = 1;
        !same && !force && page < emojiPageWalk && emojiCursor.isNotEmpty;
        page++) {
      try {
        final more = await _api.storageStream(
            {'action': 'emoji-page', 'cursor': emojiCursor},
            socket: socket);
        emojiCursor = more.headers['x-next'] ?? '';
        take(more);
      } catch (_) {
        break;
      }
    }
    final keep = tag != null &&
            _etagRe.hasMatch(tag) &&
            (same || packs <= emojiPackCacheMax)
        ? tag
        : null;
    if (kv != null) {
      try {
        await kv.setString(emojiMetaKey, jsonEncode({'at': now, 'etag': keep}));
      } catch (_) {}
    }
    return events;
  }

  static const int emojiPageWalk = 5;
  static const int emojiCoordsChunk = 12;

  String emojiCursor = '';
  int _emojiCursorFails = 0;

  Future<List<Map<String, dynamic>>> emojiNextPage() async {
    final cursor = emojiCursor;
    if (cursor.isEmpty) return emojiGet(force: true, socket: false);
    emojiCursor = '';
    try {
      final more = await _api.storageStream(
          {'action': 'emoji-page', 'cursor': cursor},
          socket: false);
      emojiCursor = more.headers['x-next'] ?? '';
      _emojiCursorFails = 0;
      return [
        for (final item in more.items)
          if (item is Map) Map<String, dynamic>.from(item),
      ];
    } catch (_) {
      _emojiCursorFails++;
      if (_emojiCursorFails < 3) {
        emojiCursor = cursor;
      } else {
        _emojiCursorFails = 0;
      }
      return const [];
    }
  }

  Future<({List<Map<String, dynamic>> events, List<String> answered})>
      emojiCoords(List<String> coords) async {
    final out = <Map<String, dynamic>>[];
    final answered = <String>[];
    for (var i = 0; i < coords.length; i += emojiCoordsChunk) {
      final chunk = coords.sublist(
          i,
          i + emojiCoordsChunk > coords.length
              ? coords.length
              : i + emojiCoordsChunk);
      try {
        final stream =
            await _api.storageStream({'action': 'emoji-coords', 'coords': chunk});
        for (final item in stream.items) {
          if (item is Map) out.add(Map<String, dynamic>.from(item));
        }
        answered.addAll(chunk);
      } catch (_) {
        break;
      }
    }
    return (events: out, answered: answered);
  }

  // Zap-receipt archive (D1 `zap-put` / `zap-get`)

  /// Uploads validated kind-9735 receipts (authed, ≤100 per call); best-effort.
  Future<bool> zapPut(List<Map<String, dynamic>> events) async {
    if (events.isEmpty) return false;
    try {
      await _signedWrite({
        'action': 'zap-put',
        'pubkey': _pubkey,
        'events': events.take(100).toList(),
      });
      return true;
    } catch (_) {
      return false;
    }
  }

  /// Archived receipts for up to 500 [ids] in [scope] 'pm' or 'channel' (profiles use pubkey ids); public.
  Future<List<Map<String, dynamic>>> zapGet(
    String scope,
    List<String> ids,
  ) async {
    final clean = <String>[];
    final seen = <String>{};
    for (final raw in ids) {
      final id = raw.toLowerCase();
      if (!_isHex64(id) || !seen.add(id)) continue;
      clean.add(id);
      if (clean.length >= 500) break; // Server caps at 500.
    }
    if (clean.isEmpty) return const [];
    StorageStream stream;
    try {
      // Public read: no pubkey/auth.
      stream = await _api.storageStream({
        'action': 'zap-get',
        'scope': scope,
        'ids': clean,
      });
    } catch (_) {
      return const [];
    }
    final events = <Map<String, dynamic>>[];
    for (final item in stream.items) {
      if (item is! Map) continue;
      events.add(Map<String, dynamic>.from(item));
    }
    return events;
  }

  // Other users' active shop items (D1 `shop-status`)

  /// Batch-reads up to 100 users' active shop items (public); [fresh] bypasses the server cache; empty on failure.
  Future<Map<String, ShopStatus>> shopStatus(
    List<String> pubkeys, {
    List<String> fresh = const [],
  }) async {
    final pks = <String>[];
    final seen = <String>{};
    for (final raw in pubkeys) {
      final pk = raw.toLowerCase();
      if (!_isHex64(pk) || !seen.add(pk)) continue;
      pks.add(pk);
      if (pks.length >= 100) break; // Server caps at 100.
    }
    if (pks.isEmpty) return const {};
    final freshPks = <String>[];
    final freshSeen = <String>{};
    for (final raw in fresh) {
      final pk = raw.toLowerCase();
      if (!_isHex64(pk) || !freshSeen.add(pk)) continue;
      if (seen.contains(pk)) freshPks.add(pk);
    }
    Map<String, dynamic> data;
    try {
      data = await _api.storageAction({
        'action': 'shop-status',
        'pubkeys': pks,
        if (freshPks.isNotEmpty) 'fresh': freshPks,
      });
    } catch (_) {
      return const {};
    }
    final statuses = data['statuses'];
    if (statuses is! Map) return const {};
    final out = <String, ShopStatus>{};
    statuses.forEach((pk, st) {
      if (pk is! String || st is! Map) return;
      out[pk.toLowerCase()] = ShopStatus.fromJson(st.cast<String, dynamic>());
    });
    return out;
  }

  // Helpers

  /// Signs a kind-27235 auth for [action] via the injected builder; null when there is none or signing fails.
  Future<Map<String, dynamic>?> _auth(String action) async =>
      _authBuilder == null ? null : await _authBuilder!(action);

  Future<Map<String, dynamic>?> _writeAuth(
      String action, Map<String, dynamic> body) async {
    final builder = _writeAuthBuilder;
    if (builder == null) return _auth(action);
    return builder(action, Nip98Auth.payloadHashHex(body));
  }

  Future<bool> Function()? onDeletedRefusal;
  int? Function()? loginAt;

  static const Set<String> _stamped = {
    'settings-set',
    'profile-set',
    'settings-fs-set',
    'pm-put',
    'pm-keep',
    'schedule-add',
    'switch-set',
    'switch-checkin',
  };

  Future<Map<String, dynamic>> _signedWrite(Map<String, dynamic> body) async {
    try {
      return await _signedSend(body);
    } on ApiException catch (e) {
      final ask = onDeletedRefusal;
      if (e.code != 'deleted' || ask == null || !await ask()) rethrow;
      return _signedSend(body);
    }
  }

  Future<Map<String, dynamic>> _signedSend(Map<String, dynamic> body) async {
    final action = body['action'] as String;
    final unsigned = Map<String, dynamic>.of(body)..remove('auth');
    final since = _stamped.contains(action) ? loginAt?.call() : null;
    if (since != null) unsigned['loginAt'] = since;
    final signed = <String, dynamic>{
      ...unsigned,
      'auth': await _writeAuth(action, unsigned),
    };
    return _api.storageAction(signed);
  }

  Future<Map<String, dynamic>?> Function(String action, String payload)?
      _writeAuthBuilder;

  void setWriteAuthBuilder(
    Future<Map<String, dynamic>?> Function(String action, String payload)
        builder,
  ) {
    _writeAuthBuilder = builder;
  }

  /// Injected auth builder returning a signed kind-27235 event or null; when unset, callers pass `auth` themselves.
  Future<Map<String, dynamic>?> Function(String action)? _authBuilder;

  /// Registers the auth builder, signing via the active local or NIP-46 signer.
  void setAuthBuilder(
    Future<Map<String, dynamic>?> Function(String action) builder,
  ) {
    _authBuilder = builder;
  }

  /// Our ML-KEM keypairs, current epoch first; empty until post-quantum is up or for logins that can't.
  List<({Uint8List kemSk, Uint8List kemPk})> _pqSelfKeys = const [];

  void setPqSelfKeys(List<({Uint8List kemSk, Uint8List kemPk})> keys) {
    _pqSelfKeys = List.unmodifiable(keys);
  }

  /// ML-KEM keypairs to try, derived when none were handed over, so the boot read never misses them; root-derived first.
  Future<List<({Uint8List kemSk, Uint8List kemPk})>>
      _pqSelfKeyCandidates() async {
    final root = await _pqRoot();
    if (_pqSelfKeys.isNotEmpty) return _pqSelfKeys;
    final signer = _signer;
    final cached = _derivedPqSelfKeys;
    if (cached != null) return cached;
    final epoch = _pqEpochProvider?.call() ?? 0;
    try {
      if (signer is! LocalSigner) {
        if (root == null) return const [];
        return _derivedPqSelfKeys = pqRootCandidates(root, epoch);
      }
      return _derivedPqSelfKeys =
          pqSelfCandidates(signer.privkey, epoch, root: root);
    } catch (_) {
      return const [];
    }
  }

  int Function()? _pqEpochProvider;

  void setPqEpochProvider(int Function() provider) {
    _pqEpochProvider = provider;
    _derivedPqSelfKeys = null;
  }

  /// Reads the root secret once per instance; null means nsec-derived candidates only (v1).
  Future<Uint8List?> Function()? _pqRootProvider;
  Future<Uint8List?>? _pqRootFuture;

  /// A provider rather than a setter, so the root is available to the boot settings read.
  void setPqRootProvider(Future<Uint8List?> Function() provider) {
    _pqRootProvider = provider;
    _pqRootFuture = null;
    _derivedPqSelfKeys = null;
  }

  Future<Uint8List?> _pqRoot() {
    final provider = _pqRootProvider;
    if (provider == null) return Future.value(null);
    return _pqRootFuture ??= provider().catchError((_) => null);
  }

  /// Cache for [_pqSelfKeyCandidates], since ML-KEM keygen is not free.
  List<({Uint8List kemSk, Uint8List kemPk})>? _derivedPqSelfKeys;

  /// Whether new self blobs may be sealed hybrid (all devices capable); gates writes only and defaults false.
  bool _pqSealToSelf = false;

  void setPqSealToSelf(bool enabled) {
    _pqSealToSelf = enabled;
  }

  bool get pqSealToSelf => _pqSealToSelf;

  /// Seals a self blob hybrid when this device has a root and every device can open it; [allowPq] false forces classical.
  Future<String?> _encryptToSelf(String plaintext,
      {bool allowPq = true}) async {
    try {
      final signer = _signer;
      final candidates = allowPq
          ? await _pqSelfKeyCandidates()
          : const <({Uint8List kemSk, Uint8List kemPk})>[];
      final selfKem = candidates.isEmpty ? null : candidates.first;
      // Local key: run the whole seal off the main isolate; failures fall through to the inline path.
      if (signer is LocalSigner) {
        try {
          final job = <String, dynamic>{
            'sk': keys.bytesToHex(signer.privkey),
            'self': _pubkey,
            'plaintext': plaintext,
            if (allowPq && _pqSealToSelf && selfKem != null)
              'kemPk': selfKem.kemPk,
          };
          final blob = kIsWeb
              ? await encryptToSelfIsolate(job)
              : await gatedCompute(encryptToSelfIsolate, job);
          if (blob != null) return blob;
        } catch (_) {
          // Inline below.
        }
      }
      if (allowPq && _pqSealToSelf && selfKem != null) {
        try {
          // Layered: the outer layer is keyed from the KEM secret alone, so the inner NIP-44 can come from a signer.
          final inner = await signer.nip44Encrypt(_pubkey, plaintext);
          return await pq.pq2Seal(inner, _pubkey, _pubkey, selfKem.kemPk);
        } catch (_) {
          // Fall through to NIP-44 rather than losing the write.
        }
      }
      return await signer.nip44Encrypt(_pubkey, plaintext);
    } catch (_) {
      return null;
    }
  }

  /// Forgets content hashes so post-link writes aren't skipped as unchanged.
  void clearSettingsHashes() {
    _rows.clearSynced();
    _publishedSectionJson.clear();
    _readStateJson = null;
    _readStateSent = null;
  }

  /// Reads NIP-44, `pq1.` or `pq2.` blobs, trying every derivable epoch.
  Future<String?> _decryptFromSelf(String ciphertext) async {
    try {
      final signer = _signer;
      // Layered first: both apps write it, and a signer can open the inner layer.
      if (pq.isPq2Payload(ciphertext)) {
        for (final k in await _pqSelfKeyCandidates()) {
          try {
            final inner = await pq.pq2Open(
                ciphertext, _pubkey, _pubkey, k.kemSk, k.kemPk);
            return await signer.nip44Decrypt(_pubkey, inner);
          } catch (_) {
            // Wrong epoch: try the next.
          }
        }
        return null;
      }
      // The combined form: only a local nsec can open it.
      if (pq.isPqPayload(ciphertext)) {
        if (signer is! LocalSigner) return null;
        for (final k in await _pqSelfKeyCandidates()) {
          try {
            return pq.pqDecrypt(
              ciphertext,
              _pubkey,
              pq.PqIdentity(
                privkey: signer.privkey,
                kemSecretKey: k.kemSk,
                kemPublicKey: k.kemPk,
              ),
            );
          } catch (_) {
            // Wrong epoch: try the next.
          }
        }
        return null;
      }
      return await signer.nip44Decrypt(_pubkey, ciphertext);
    } catch (_) {
      return null;
    }
  }

  static String _sha256Hex(String s) =>
      sha256.convert(utf8.encode(s)).toString();

  static bool _isHex64(String s) =>
      s.length == 64 && RegExp(r'^[0-9a-f]{64}$').hasMatch(s);

  static bool _addressedTo(Map<String, dynamic> wrap, String pubkey) {
    final tags = wrap['tags'];
    if (tags is! List) return false;
    for (final t in tags) {
      if (t is List && t.length > 1 && t[0] == 'p' && t[1] == pubkey) {
        return true;
      }
    }
    return false;
  }

  static String? _recipientOf(Map<String, dynamic> wrap) {
    final tags = wrap['tags'];
    if (tags is! List) return null;
    for (final t in tags) {
      if (t is List && t.length > 1 && t[0] == 'p') {
        final v = t[1];
        if (v is String && _isHex64(v.toLowerCase())) return v.toLowerCase();
      }
    }
    return null;
  }

  static int _createdAt(Map<String, dynamic> ev) =>
      (ev['created_at'] as num?)?.toInt() ?? 0;

  static void _trim(Set<String> ids) {
    if (ids.length <= 6000) return;
    final keep = ids.toList().sublist(ids.length - 4000);
    ids
      ..clear()
      ..addAll(keep);
  }

  /// The storage endpoint URL the NIP-98 `u` tag must bind to.
  static String storageUrl() => 'https://${ApiConfig.apiHost}/api/storage';
}

class _DecodedCategory {
  _DecodedCategory({
    required this.category,
    required this.payload,
    required this.updatedAt,
    this.key = '',
  });
  final String category;
  final Map<String, dynamic> payload;
  final int updatedAt;
  final String key;
}

enum SettingsReadMode { full, delta, root }

/// Merged settings payload and newest core `updatedAt` (ms); apply only when newer than the stored sync ts.
class SettingsLoadResult {
  const SettingsLoadResult({
    required this.payload,
    required this.newestTs,
    this.notificationsPayload,
    this.readStatePayload,
    this.groupConversations,
    this.groupEphemeralKeys = const {},
    this.groupMessageHistory = const {},
    this.botAnon,
    this.wallet,
    this.savedMessages,
    this.pinnedChats,
    this.sidebarFolders,
    this.groupInvites,
    this.lockedChats,
    this.callHistory,
    this.groupTools,
    this.awayStatus,
    this.delta = false,
    this.rootOnly = false,
  });
  final Map<String, dynamic> payload;

  final bool delta;

  final bool rootOnly;

  final Map<String, dynamic>? callHistory;

  final Map<String, dynamic>? groupTools;
  final int newestTs;

  /// Decoded `nymchat-groups` (group id to serialized group), applied additively; null when absent.
  final Map<String, dynamic>? groupConversations;

  /// Merged `nymchat-keys-<gid>` rows: group id to ephemeral-key entry.
  final Map<String, dynamic> groupEphemeralKeys;

  /// Concatenated `nymchat-history` shards: `group-<gid>` to message maps.
  final Map<String, List<dynamic>> groupMessageHistory;

  final Map<String, dynamic>? botAnon;

  final Map<String, dynamic>? wallet;

  final Map<String, dynamic>? savedMessages;

  final Map<String, dynamic>? pinnedChats;

  final Map<String, dynamic>? sidebarFolders;

  final Map<String, dynamic>? groupInvites;

  final Map<String, dynamic>? lockedChats;

  final Object? awayStatus;

  /// Decrypted `nymchat-notifications` payload, merged additively regardless of the ts gate.
  final Map<String, dynamic>? notificationsPayload;

  /// Decrypted `nymchat-readstate` payload, applied additively regardless of the core ts gate.
  final Map<String, dynamic>? readStatePayload;
}

/// One newer synced settings section from another device, shown as an accept/decline row.
class SettingsTransferOffer {
  const SettingsTransferOffer({
    required this.id,
    required this.section,
    required this.payload,
    required this.updatedAt,
  });

  /// Stable id (the D1 category), used as the accept/decline key.
  final String id;

  /// Settings section name, or the raw category for the legacy blob.
  final String section;

  /// The decoded payload (PWA field names, `__cat` removed).
  final Map<String, dynamic> payload;

  /// The category's `updatedAt` in ms (publishing device's clock).
  final int updatedAt;
}

class ChannelArchiveMark {
  const ChannelArchiveMark(this.atSec, this.storedMs);

  final int atSec;
  final int storedMs;
}

/// Channel-activity result: lowercased name to 24 hourly buckets (0 = current hour) and last-activity seconds.
class ChannelActivityResult {
  const ChannelActivityResult({required this.activity, required this.last});

  /// Channel name to 24 hourly message-count buckets.
  final Map<String, List<int>> activity;

  /// Channel name to last-activity unix seconds.
  final Map<String, int> last;

  bool get isEmpty => activity.isEmpty && last.isEmpty;
}

/// Another user's active shop items and `updatedAt`, used to skip unchanged re-renders.
class ShopStatus {
  const ShopStatus({required this.active, required this.updatedAt});

  final ShopStatusActive active;
  final int updatedAt;

  factory ShopStatus.fromJson(Map<String, dynamic> j) => ShopStatus(
        active: ShopStatusActive.fromJson(
          (j['active'] as Map?)?.cast<String, dynamic>(),
        ),
        updatedAt: (j['updatedAt'] as num?)?.toInt() ?? 0,
      );
}

/// `shop-status` active block: `{style, flair, cosmetics, supporter, editions}`.
class ShopStatusActive {
  const ShopStatusActive({
    this.style,
    this.flair = const [],
    this.cosmetics = const [],
    this.supporter = false,
    this.editions = const {},
    this.ring,
  });

  final String? style;

  final String? ring;

  /// Active nickname-flair ids; the last is rendered.
  final List<String> flair;

  final List<String> cosmetics;

  final bool supporter;

  /// Item id to edition number.
  final Map<String, int> editions;

  factory ShopStatusActive.fromJson(Map<String, dynamic>? j) {
    if (j == null) return const ShopStatusActive();
    final ring = j['ring'];
    return ShopStatusActive(
      style: j['style'] is String ? j['style'] as String : null,
      ring: ring is String && ring.isNotEmpty ? ring : null,
      flair: (j['flair'] as List?)?.whereType<String>().toList() ?? const [],
      cosmetics:
          (j['cosmetics'] as List?)?.whereType<String>().toList() ?? const [],
      supporter: j['supporter'] == true,
      editions: (j['editions'] as Map?)?.map(
            (k, v) => MapEntry(k.toString(), (v is num) ? v.toInt() : 0),
          ) ??
          const {},
    );
  }
}
