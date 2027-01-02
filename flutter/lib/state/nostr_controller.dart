import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart' show AppLifecycleState, WidgetsBinding;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/crypto/bech32_codec.dart' as bech32;
import '../core/crypto/key_format.dart'
    show normalizePrivkeyInput, normalizePubkeyInput;
import '../core/crypto/bitchat.dart' as bitchat;
import '../core/crypto/bitchat_react.dart';
import '../core/crypto/crypto_worker.dart' show CryptoWorker;
import '../core/crypto/gift_wrap.dart' as giftwrap;
import '../core/crypto/keys.dart' as keys;
import '../core/crypto/ml_kem.dart';
import '../core/crypto/native_schnorr.dart';
import '../core/crypto/pow.dart' as pow;
import '../core/crypto/pq.dart' as pq;
import '../core/crypto/pq_day.dart';
import '../core/crypto/schnorr.dart' as schnorr;
import '../core/constants/event_kinds.dart';
import '../core/constants/history_window.dart';
import '../core/constants/relays.dart';
import '../core/constants/storage_keys.dart';
import '../core/theme/nym_colors.dart';
import '../core/utils/channel_name.dart';
import '../core/utils/nick_parse.dart';
import '../core/utils/nym_utils.dart';
import '../features/composer/composer_model.dart';
import '../features/search/viewed_chats_provider.dart';
import '../features/ai_consent/ai_consent.dart';
import '../features/away/away_status.dart';
import '../features/away/away_sync.dart';
import '../features/presence/geo_presence.dart';
import '../features/presence/presence_activity.dart';
import '../features/toasts/event_toast_center.dart';
import '../features/toasts/event_toasts.dart';
import '../features/toasts/event_toast_settings_store.dart';
import '../features/toasts/toast_center.dart';
import '../features/groups/group_invited.dart';
import '../features/groups/group_invites.dart';
import '../features/groups/group_invites_service.dart';
import '../features/toasts/toast_model.dart';
import '../services/tor/tor_route.dart';
import '../services/tor/tor_service.dart';
import '../services/api/api_config.dart';
import '../features/calls/call_providers.dart';
import '../features/calls/call_history_providers.dart';
import '../features/commands/action_rate_limit.dart';
import '../features/identity/pq_announcement_source.dart';
import '../features/identity/forward_secrecy.dart';
import '../features/identity/pq_registry.dart';
import '../features/identity/pq_root.dart';
import '../features/mesh/ghost_mode.dart';
import '../features/mesh/mesh_bridge.dart';
import '../features/mesh/mesh_controller.dart';
import '../features/mesh/mesh_outbox.dart';
import '../services/mesh/protocol/nostr_carrier_packet.dart' show NostrCarrierGate;
import '../features/commands/command_handler.dart';
import '../features/commands/command_i18n.dart';
import '../features/commands/command_registry.dart';
import '../features/emoji/custom_emoji.dart';
import '../features/emoji/emoji_block.dart';
import '../features/reports/report_record.dart';
import '../features/dm_polls/dm_polls_providers.dart';
import '../features/accounts/account_host.dart';
import '../features/accounts/switch_outbox_stash.dart';
import '../features/composer/composer_drafts.dart';
import '../features/groups/control_answers.dart';
import '../features/groups/group_logic.dart';
import '../features/identity/decoy_chats.dart';
import '../features/ecash/ecash_service.dart';
import '../features/ecash/ecash_zaps.dart';
import '../features/ecash/scruple_pocket.dart';
import '../features/ecash/scruple_service.dart';
import '../features/ecash/scruple_zaps.dart';
import '../features/wallet/wallet_service.dart';
import '../features/identity/dead_switch.dart';
import '../features/identity/delete_account.dart';
import '../features/group_tools/group_tools.dart';
import '../features/group_tools/group_tools_providers.dart';
import '../features/groups/group_manager.dart';
import '../features/groups/own_ephemeral_subscription.dart';
import '../features/groups/wrap_outbox.dart';
import '../features/i18n/i18n.dart';
import '../features/i18n/localization_service.dart';
import '../features/messages/format/nym_format.dart' show NymFormat;
import '../features/globe/geo_explore.dart';
import '../features/globe/street_cache.dart' show StreetCacheWipe;
import '../features/globe/street_pref.dart';
import 'package:flutter_cache_manager/flutter_cache_manager.dart'
    show DefaultCacheManager;
import '../features/messages/archive_gate.dart';
import '../features/messages/avif_guard.dart'
    show NymImageCache, avifUploadRefusal, isAvifUrl;
import '../features/messages/channel_block.dart';
import '../features/messages/pm_block.dart';
import '../features/messages/bitchat_verify.dart' show kBitchatVerifyLabel;
import '../features/messages/bridge_block.dart';
import '../features/messages/encrypted_blob.dart';
import '../features/messages/own_send_refusal.dart';
import '../features/messages/trust_graph.dart';
import '../features/messages/low_data_media.dart';
import '../features/messages/media_fallbacks.dart';
import '../features/media_notes/media_note_sender.dart' show kMeshNotRunning;
import '../features/media_notes/media_note_stores.dart';
import '../features/media_notes/media_notes.dart' as media_notes;
import '../features/media_notes/bitchat_media.dart' show bitchatMediaNoteFromMarker;
import '../features/notifications/app_badge.dart';
import '../features/notifications/background_catch_up.dart';
import '../features/notifications/catch_up_plan.dart';
import '../features/notifications/live_gap.dart';
import '../features/notifications/notification_routing.dart';
import '../features/notifications/notification_tap_gate.dart';
import '../features/notifications/self_reference.dart';
import '../features/notifications/notifications_service.dart';
import '../features/layout/layout_model.dart' show notifGroupKey;
import '../features/notifications/notify_view.dart';
import '../services/attest/attest_service.dart';
import '../features/composer/send_as_model.dart';
import '../features/send_as/anon_lane.dart';
import '../features/presence/nyms_online.dart';
import '../features/send_as/send_as_service.dart';
import '../features/send_as/send_as_transport.dart';
import '../features/settings/settings_helpers.dart' show LandingChannel;
import '../services/filter/content_filter.dart';
import '../services/filter/filter_packs.dart';
import '../services/notification_service.dart' show NotificationService;
import '../features/shop/shop_controller.dart';
import '../features/nymbot/bot_commands.dart';
import '../features/nymbot/nymbot_providers.dart';
import '../features/nymbot/nymbot_threads.dart';
import '../features/nymbot/standalone_nymbot.dart';
import '../features/p2p/p2p_models.dart';
import '../features/p2p/p2p_service.dart';
import '../features/pms/last_seen.dart';
import '../features/pms/pm_logic.dart';
import '../features/pms/pm_support_tokens.dart';
import '../features/pms/upload_activity.dart';
import '../features/polls/poll_logic.dart';
import '../features/polls/poll_quote.dart';
import '../features/zaps/lnurl.dart';
import '../features/zaps/zap_archive.dart';
import '../features/zaps/zap_logic.dart';
import '../services/api/api_client.dart';
import '../services/api/storage_sync.dart';
import '../services/relay/cover_traffic.dart';
import '../services/relay/dm_outbox.dart';
import '../services/relay/queued_sends.dart';
import '../services/relay/relay_message.dart';
import '../services/nostr/event_provenance.dart';
import '../services/relay/publish_tap.dart';
import '../services/relay/relay_pool.dart';
import '../services/relay/relay_pool_proxy.dart';
import '../services/relay/relay_stats.dart';
import '../models/channel.dart';
import '../models/group.dart';
import '../models/message.dart';
import '../models/nostr_event.dart';
import '../models/poll.dart';
import '../models/settings.dart';
import '../models/user.dart';
import '../features/identity/dev_nsec_modal.dart' show isReservedNick;
import '../features/chat_tools/chat_tools.dart' as chat_tools;
import '../features/backup/backup_file.dart';
import '../features/chat_tools/chat_tools_providers.dart';
import '../features/chat_tools/chat_tools_service.dart';
import '../features/chat_nav/chat_nav.dart';
import '../features/chat_nav/chat_nav_service.dart';
import '../features/chat_nav/chat_nav_providers.dart';
import '../features/threads/thread_nav.dart';
import '../features/sidebar_folders/folders_providers.dart';
import '../features/sidebar_folders/folders.dart';
import '../features/sync/pref_stamps.dart';
import '../features/sync/privacy_row.dart';
import '../features/reactions/hover_actions.dart' show normalizeHoverActions;
import '../features/sync/sync_rows.dart' show SyncRowMode;
import '../features/sync/sync_merge.dart'
    show
        colGate,
        kColWire,
        kStampedPrefs,
        kSyncedSets,
        prefApply,
        prefGate,
        prefRowStamp,
        setGate,
        setKeys,
        setRowStamp;
import '../features/sync/set_stamps.dart';
import '../features/sync/settings_sync_state.dart';
import '../features/sync/synced_stores.dart';
import '../features/chat_lock/chat_lock_providers.dart';
import '../features/chat_lock/chat_lock.dart';
import '../features/identity/deleted_notice.dart';
import '../features/identity/nip46_service.dart';
import '../features/relays/added_relays.dart';
import '../features/relays/blocked_relays.dart';
import '../features/relays/relay_add.dart';
import '../features/relays/relay_add_check.dart';
import '../features/relays/relay_block.dart';
import '../features/identity/panic_wipe.dart';
import '../features/identity/remote_panic.dart';
import '../features/identity/remote_panic_logic.dart';
import '../features/identity/vault_settings_modal.dart'
    show identityVaultProvider;
import '../services/nostr/channel_expiry.dart';
import '../services/nostr/event_mapper.dart';
import '../features/messages/server_quiet.dart';
import '../features/shop/shop_purchase_policy.dart' show iosBotBuyRewrite;
import '../services/nostr/event_signer.dart';
import '../services/nostr/event_time_ceilings.dart';
import '../services/nostr/identity_service.dart';
import '../services/nostr/nostr_service.dart';
import '../services/nostr/nym_generator.dart';
import '../services/nostr/verified_rows.dart';
import '../services/storage/cache_store.dart';
import '../services/storage/key_value_store.dart';
import '../services/storage/revocable_prefs.dart';
import '../services/storage/sealed_key_value.dart';
import '../services/storage/secure_store.dart';
import '../services/storage/storage_guard.dart';
import 'app_state.dart';
import 'network_down.dart';
import 'bitchat_react_tx.dart';
import 'fallback_notice.dart';
import 'last_view.dart';
import 'pm_only_mode.dart';
import 'settings_provider.dart';
import '../features/sidebar/public_stream.dart' show psIsMode;
import '../features/sidebar/sidebar_layout.dart';
import '../core/utils/isolate_gate.dart';
import '../core/utils/media_strip.dart';
import '../widgets/common/nym_label.dart' show isolateNymLabel;

/// Common channels seeded into the sidebar on connect; `nymchat` is named, the rest are geohashes.
const List<String> kCommonGeohashes = [
  'nymchat',
  '9q',
  'w2',
  'dr5r',
  '9q8y',
  'u4pr',
  'gcpv',
  'f2m6',
  'xn77',
  'tjm5',
];

/// A PM awaiting its delivery receipt, keyed by the stable `nymMessageId` since each re-send gets a fresh wrap id.
class _PendingDm {
  _PendingDm({
    required this.rumor,
    required this.recipientPubkey,
    required this.lastAttemptMs,
    this.bitchatIds = const [],
  });

  final UnsignedEvent rumor;
  final String recipientPubkey;
  List<String> bitchatIds;
  int attempts = 0;
  int lastAttemptMs;
}

typedef ZapChat = ({String? groupId, String? peer});

/// Ties identity, relays and crypto to the [AppState] store; composer sends flow through here.
class NostrController {
  NostrController(this._ref) {
    try {
      PmBlockStore.attach(_ref.read(keyValueStoreProvider));
    } catch (_) {}
    try {
      ChannelBlockStore.attach(_ref.read(keyValueStoreProvider));
    } catch (_) {}
    _pmBlockOff = PmBlockStore.listen(_purgePmBlocked);
    _ref.read(appStateProvider.notifier).groupMemberKeyTs =
        (gid) => _groups?.memberKeyTsOf(gid) ?? const <String, int>{};
    _ref.read(otherUsersShopProvider.notifier).ownOtherKey = _shopLookupBarred;
    StorageGuard.pruners
      ..clear()
      ..add(() => DefaultCacheManager().emptyCache())
      ..add(() => NymImageCache.instance.emptyCache())
      ..add(() => StreetCacheWipe().wipe());
    StorageGuard.openKeys = _readMarkOpen;
    try {
      ApiConfig.directMedia = _ref
          .read(keyValueStoreProvider)
          .getBool(StorageKeys.relayDirectMode);
    } catch (_) {
      ApiConfig.directMedia = false;
    }
    _rememberSyncedBaseline();
    _ref.read(settingsProvider.notifier).onGroupChatPMOnlyModeChanged =
        _onGroupChatPMOnlyModeChanged;
    _ref.read(appStateProvider.notifier).onNymIdAdopted = (id, nymId) {
      _ref.read(notificationHistoryProvider.notifier).rekey(id, nymId);
      scheduleMicrotask(() => _releasePmPiece(id));
    };
    _ref.read(appStateProvider.notifier).onEditStored = _onEditStored;
    _ref.read(appStateProvider.notifier).onBitchatReactionOn =
        _notifyBitchatReaction;
    _ref.read(appStateProvider.notifier).pmPieceHeld =
        (id) => _pmPieceHolds.containsKey(id);
    _ref.read(appStateProvider.notifier).onKind0Stale = _refetchKind0;
    _ref.read(appStateProvider.notifier).onPmPiecesAbsorbed =
        _onPmPiecesAbsorbed;
    _ref.read(notificationHistoryProvider.notifier).currentView = _notifyView;
    NotificationHistoryNotifier.hiddenEntry = _notificationEntryHidden;
    _ref.onDispose(() {
      _ownerGone = true;
      notificationTaps.reset();
      if (NotificationHistoryNotifier.hiddenEntry == _notificationEntryHidden) {
        NotificationHistoryNotifier.hiddenEntry = null;
      }
    });
    _ref.read(appStateProvider.notifier).ownKeysGate = () => {
          for (final a in _ref.read(accountsProvider)?.changes.value.accounts ??
              const [])
            if (a.pubkey.isNotEmpty) a.pubkey,
        };
    appOwnOtherKey = _isOwnOtherKey;
    _ref.read(appStateProvider.notifier).onContentFiltersChanged = () {
      try {
        _ref.read(notificationHistoryProvider.notifier).recountUnread();
      } catch (_) {}
      try {
        _ref.read(chatNavProvider).pruneHiddenMentions();
      } catch (_) {}
      try {
        EventToastCenter.instance.pruneHidden();
      } catch (_) {}
      try {
        _ref.read(callServiceProvider).onFiltersChanged();
      } catch (_) {}
      try {
        _releaseHeldTags();
      } catch (_) {}
      try {
        if (_ref.exists(p2pServiceProvider)) {
          _ref.read(p2pServiceProvider).refreshForFilters();
        }
      } catch (_) {}
      try {
        _botThinkingRefreshForFilters();
      } catch (_) {}
      try {
        _dropHiddenDiscoveredChannels();
      } catch (_) {}
      _scheduleHiddenTrayClear();
    };
    _ref.listen<(String, bool)>(
        settingsProvider.select((s) => (s.showStatus, s.channelCounts)),
        (_, v) => _ref.read(appStateProvider.notifier).setSelfShown(
            shown: presenceStatusModeFrom(v.$1) != PresenceStatusMode.disabled,
            inCounts: v.$2),
        fireImmediately: true);
    _ref.listen<bool>(settingsProvider.select((s) => s.threadsEnabled),
        (_, on) {
      if (!on) _ref.read(activeThreadProvider.notifier).state = null;
    });
    _ref.listen<ActiveThread?>(activeThreadProvider, (prev, next) {
      if (next != null && next != prev) {
        final key = next.view.storageKey;
        _ref.read(threadNavProvider).noteOpening(key, next.rootId,
            _ref.read(notificationHistoryProvider.notifier).threadReadAt(key, next.rootId));
      }
      if (next != null) _markOpenThreadSeen();
      for (final at in [prev, next]) {
        if (at != null) _typingThrottle.remove(at.view.storageKey);
      }
    });
    _ref.read(blockedRelaysProvider.notifier).onLocalChange = syncSettings;
    _ref.listen<List<String>>(blockedRelaysProvider, (prev, next) {
      _service?.setBlockedRelays(next);
    });
    _ref.read(addedRelaysProvider.notifier).onLocalChange = syncSettings;
    _ref.listen<List<String>>(addedRelaysProvider, (prev, next) {
      final now = DateTime.now();
      final inUse = _ref.read(addedRelaysProvider.notifier).inUse;
      for (final u in inUse) {
        if (!_addedRelaysUsed.contains(u)) _addedRelayAt[u] = now;
      }
      _addedRelaysUsed = inUse.toSet();
      _service?.setAddedRelays(inUse);
    });
    _addedRelaysUsed = _ref.read(addedRelaysProvider.notifier).inUse.toSet();
  }

  final Map<String, DateTime> _addedRelayAt = {};

  Set<String> _addedRelaysUsed = const {};

  List<String> get addedRelays => _ref.read(addedRelaysProvider);

  int get addedRelayCap => _ref.read(addedRelaysProvider.notifier).cap;

  AddedRelaysController get _addedRelaysTor =>
      _ref.read(addedRelaysProvider.notifier)
        ..onionReady = (() => TorRoute.enabled && !relayChecksViaPool);

  RelayAddCheck addedRelayCheck(String input) => _addedRelaysTor.check(input);

  String addRelay(String input) => _addedRelaysTor.add(input);

  void torChanged() {
    final svc = _service;
    if (svc == null) return;
    svc.setAddedRelays(svc.addedRelays);
    if (!_suspended) svc.networkChanged();
  }

  bool removeAddedRelay(String url) =>
      _ref.read(addedRelaysProvider.notifier).remove(url);

  bool get relayChecksViaPool =>
      _service?.relayChecksViaPool ?? !isUserDirectMode;

  bool get addedRelaysWaitForPool => _service?.addedRelaysWaitForPool ?? false;

  Future<RelayCheckResult> checkAddedRelay(String url) =>
      checkRelayReachable(url,
          viaPool: relayChecksViaPool,
          timeout: TorRoute.enabled
              ? RelayAdd.checkTimeout * 4
              : RelayAdd.checkTimeout);

  String addedRelayStatus(String url) {
    final status = relayConnectionStatus;
    final connected = status[url] == true ||
        status.entries.any((e) => e.value && RelayBlock.canon(e.key) == url);
    final svc = _service;
    final pool = svc?.pool;
    final paused = addedRelaysWaitForPool && pool is! RelayPoolProxy;
    final overCap = _ref.read(addedRelaysProvider.notifier).overCap(url);
    if (svc == null) {
      return paused
          ? 'offline'
          : overCap
              ? 'unused'
              : (connected ? 'connected' : 'connecting');
    }
    final now = DateTime.now();
    final at = _addedRelayAt[url];
    ({bool open, int? openedAgoMs})? shard;
    var connecting = false;
    if (pool is RelayPoolProxy) {
      final s = pool.addedShardState(url);
      if (s != null) {
        final opened = s.openedAt;
        shard = (
          open: s.open,
          openedAgoMs: opened == null ? null : now.difference(opened).inMilliseconds,
        );
      }
    } else if (pool is RelayPool) {
      connecting = pool.isConnecting(url);
    }
    return RelayAdd.status(
      paused: paused,
      overCap: overCap,
      connected: connected,
      addedAgoMs: at == null ? null : now.difference(at).inMilliseconds,
      proxy: pool is RelayPoolProxy,
      shard: shard,
      connecting: connecting,
    );
  }

  final Ref _ref;
  Identity? _identity;
  NostrService? _service;

  late final AwayStatusEngine _away = AwayStatusEngine(
    selfPubkey: () => _identity?.pubkey,
    read: (k) => _ref.read(keyValueStoreProvider).getString(k),
    write: (k, v) => _ref.read(keyValueStoreProvider).setString(k, v),
    reflect: _reflectAway,
    publishPresence: (status, message) =>
        publishPresence(status, awayMessage: message),
    publishSync: (payload) async {
      final sync = _storageSync;
      if (sync == null) return false;
      return sync.awaySyncSet(payload);
    },
    hydrated: () => _settingsHydrated,
    messagesIn: (key) => [
      for (final m
          in _ref.read(appStateProvider).messages[key] ?? const <Message>[])
        <String, Object?>{
          'pubkey': m.pubkey,
          'content': m.content,
          'createdAt': m.createdAt,
        },
    ],
    sendReply: (key, text) => _sendMessageContent(text,
        viewOverride:
            ChatView.channel(key.startsWith('#') ? key.substring(1) : key),
        noThread: true),
  );

  bool get isAway => _away.isAway;

  String get awayMessage => _away.message;

  void _reflectAway(String pubkey, AwayState? state) {
    final appState = _ref.read(appStateProvider.notifier);
    final existing = _ref.read(appStateProvider).users[pubkey];
    if (state != null && state.enabled) {
      appState.setUserPresence(
        pubkey: pubkey,
        status: UserStatus.away,
        awayMessage: state.message,
        stampLastSeen: false,
        own: true,
      );
    } else if (existing?.awayMessage != null) {
      appState.setUserPresence(
        pubkey: pubkey,
        status: UserStatus.online,
        stampLastSeen: false,
        own: true,
      );
    }
  }

  void _applyAwaySync(Object? raw) {
    if (raw == null) return;
    unawaited(_away.applyRemote(raw).catchError((_) {}));
  }

  void _maybeAwayReply(NostrEvent e) {
    final key = EventMapper.channelKeyOf(e);
    if (key == null) return;
    final raw = e.tagValue('n');
    final nym = raw != null && normalizeNym(raw, pubkey: e.pubkey).isNotEmpty
        ? receivedNymBase(raw, e.pubkey)
        : stripPubkeySuffix(_nymDisplayFor(e.pubkey));
    final st = _ref.read(appStateProvider);
    if (st.isChannelHidden(key) || st.isPersonHidden(e.pubkey, nym)) return;
    final stored = _storedMessage(st, key, e.id);
    if (stored == null || st.isMessageFiltered(stored)) return;
    _away.maybeAutoReply(
      nym: nym,
      channelKey: key,
      senderPubkey: e.pubkey,
      mentioned: _refersToSelf(e.content),
      historical: _isHistorical(e.createdAt),
    );
  }

  /// The live relay service, or null before boot.
  NostrService? get relayService => _service;

  GroupManager? _groups;
  EventSigner? _signer;
  bool _started = false;
  int _sessionGen = 0;

  /// Cross-device storage sync; null before boot or without a signer; every call is best-effort.
  StorageSync? _storageSync;

  /// Zap-receipt D1 archive; null before boot.
  ZapArchive? _zapArchive;

  /// Id of the last own kind-0 mirrored to D1, so duplicate receipts and echoes don't re-POST it.
  String? _lastMirroredOwnProfileId;

  /// Full self kind-0 content so [saveProfile] can merge without dropping fields the app doesn't manage.
  Map<String, dynamic>? _cachedKind0Profile;
  int _cachedKind0Ts = 0;

  Future<void>? _ownProfileLookup;
  String? _ownProfileMiss;
  ({String pubkey, String? about, String? picture, String? banner, String? lud16})?
      _heldProfileSave;

  bool _ownProfileKnown(String pubkey) =>
      _cachedKind0Profile != null || _ownProfileMiss == pubkey;

  void _holdProfileSave(String pubkey, String? about, String? picture,
      String? banner, String? lud16) {
    final prev = _heldProfileSave;
    final keep = prev != null && prev.pubkey == pubkey ? prev : null;
    String? set(String? v) => v == null || v.isEmpty ? null : v;
    _heldProfileSave = (
      pubkey: pubkey,
      about: set(about) ?? keep?.about,
      picture: set(picture) ?? keep?.picture,
      banner: set(banner) ?? keep?.banner,
      lud16: set(lud16) ?? keep?.lud16,
    );
    if (_ownProfileLookup != null) return;
    final lookup = resolveProfiles([pubkey]);
    _ownProfileLookup = lookup;
    unawaited(lookup.whenComplete(() {
      if (identical(_ownProfileLookup, lookup)) _ownProfileLookup = null;
    }));
  }

  void _releaseProfileSave() {
    final held = _heldProfileSave;
    if (held == null) return;
    if (_identity?.pubkey != held.pubkey) {
      _heldProfileSave = null;
      return;
    }
    if (!_ownProfileKnown(held.pubkey)) return;
    _heldProfileSave = null;
    scheduleMicrotask(() => unawaited(saveProfile(
        about: held.about,
        picture: held.picture,
        banner: held.banner,
        lud16: held.lud16)));
  }

  void setOwnProfileLookupForTest(Future<void>? lookup) =>
      _ownProfileLookup = lookup;

  void _adoptSelfKind0(NostrEvent event) {
    if (event.createdAt < _cachedKind0Ts) return;
    try {
      final decoded = jsonDecode(event.content);
      if (decoded is Map) {
        final profile = Map<String, dynamic>.from(decoded);
        for (final key in const ['name', 'display_name', 'username']) {
          final value = profile[key];
          if (value is String) {
            profile[key] = withOwnNymSuffix(value, event.pubkey);
          }
        }
        _cachedKind0Profile = profile;
        _cachedKind0Ts = event.createdAt;
        if (!_lnKind0MayFill(event.createdAt)) {
          final ln = ownLightningAddress;
          _adoptSyncedLightning(ln == null || ln.isEmpty ? null : ln);
        }
        _releaseProfileSave();
      }
    } catch (_) {
      // Malformed content: keep the previous cache.
    }
  }

  /// Whether the profile is worth mirroring to D1: durable logins always, ephemeral ones only with custom data.
  bool _hasCustomProfileData() {
    final identity = _identity;
    if (identity == null) return false;
    if (identity.loginMethod != null) return true;
    if (isVerifiedDeveloper(identity.pubkey)) return true;
    final kv = _ref.read(keyValueStoreProvider);
    if ((kv.getString(StorageKeys.avatarUrl) ?? '').isNotEmpty) return true;
    if ((kv.getString(StorageKeys.bannerUrl) ?? '').isNotEmpty) return true;
    if ((kv.getString(StorageKeys.bio) ?? '').trim().isNotEmpty) return true;
    final lightning =
        kv.getString(StorageKeys.lightningAddressFor(identity.pubkey)) ??
            kv.getString(StorageKeys.lightningAddressGlobal);
    if (lightning != null && lightning.isNotEmpty) return true;
    final customNick = kv.getString(StorageKeys.customNick);
    if (customNick != null &&
        customNick.isNotEmpty &&
        stripPubkeySuffix(identity.nym) ==
            normalizeNym(customNick, pubkey: identity.pubkey)) {
      return true;
    }
    return false;
  }

  /// Mirrors our signed kind-0 to D1 when [_hasCustomProfileData]; deduped by event id; best-effort.
  void _mirrorOwnProfileToD1(NostrEvent event) {
    final sync = _storageSync;
    if (sync == null || !_hasCustomProfileData()) return;
    if (event.id.isEmpty || event.sig.isEmpty) return;
    if (event.id == _lastMirroredOwnProfileId) return;
    _lastMirroredOwnProfileId = event.id;
    unawaited(sync.profileSet(event.toJson()));
  }

  ApiClient? _api;

  late final CoverTraffic cover = CoverTraffic(
    enabled: () =>
        _ref.read(keyValueStoreProvider).getBool(StorageKeys.coverTraffic),
    pool: () => _service?.coverSender,
    groupSizes: () => [
      for (final g in _ref.read(appStateProvider).groups)
        if (g.members.length > 1) g.members.length
    ],
    deposit: (pad) async => _api?.sendCover(pad),
    publish: (e) => _service?.publishDecoy(e),
    wrapSelf: (rumor, form) async => _service?.decoySelfWrap(rumor, form,
        expiration: _msgSettings
            .expirationFor(DateTime.now().millisecondsSinceEpoch ~/ 1000)),
    self: () => _service?.identity.pubkey,
    expiresIn: () => _msgSettings.expirationFor(0) ?? 0,
    waiting: () => _service?.pendingDmCount ?? 0,
    day: () => _fs?.selfPublic?.day,
  );

  Future<void> setCoverTraffic(bool on, {bool fromSync = false}) async {
    await _ref.read(keyValueStoreProvider).setBool(StorageKeys.coverTraffic, on);
    cover.arm();
    if (fromSync) {
      _ref.read(coverTrafficRevisionProvider.notifier).state++;
    } else {
      _ref.read(settingsProvider.notifier).notePrefChanged('coverTraffic');
    }
  }

  /// The signed event behind [eventId] from the D1 archive, or null when never archived.
  Future<NostrEvent?> relayEvent(String eventId) async {
    if (!RegExp(r'^[0-9a-f]{64}$').hasMatch(eventId)) return null;
    final service = _service;
    if (service == null) return null;
    Subscription? sub;
    try {
      sub = service.pool.subscribe([
        NostrFilter(ids: [eventId], limit: 1)
      ]);
      return await sub.events
          .firstWhere((e) => e.id == eventId)
          .timeout(const Duration(seconds: 8));
    } catch (_) {
      return null;
    } finally {
      if (sub != null) unawaited(sub.close());
    }
  }

  Future<bool> _verifyArchived(NostrEvent event) =>
      _service?.verifyEvent(event) ??
      Future<bool>.value(schnorr.verifyEvent(event));

  Future<NostrEvent?> archivedEvent(String eventId) async {
    if (!RegExp(r'^[0-9a-f]{64}$').hasMatch(eventId)) return null;
    try {
      final api = _api ??= ApiClient();
      final res = await api.storageAction(<String, dynamic>{
        'action': 'event-get',
        'ids': <String>[eventId],
      });
      final list = res['events'];
      if (list is! List || list.isEmpty) return null;
      final first = list.first;
      if (first is! Map) return null;
      final ev = NostrEvent.fromJson(Map<String, dynamic>.from(first));
      if (ev.id != eventId ||
          isEncryptedBlobChannelEvent(ev) ||
          isBridgeBlockedEvent(ev)) {
        return null;
      }
      return await _verifyArchived(ev) ? ev : null;
    } catch (_) {
      return null;
    }
  }

  Future<bool> openForwardedOrigin(String eventId, String channel) async {
    final name = sanitizeChannelName(channel);
    if (name.isEmpty || !RegExp(r'^[0-9a-f]{64}$').hasMatch(eventId)) {
      return false;
    }
    if (_ref.read(appStateProvider).blockedChannels.contains(name)) return false;
    final geohash = isChannelGeohash(name) ? name : '';
    addChannel(name, geohash: geohash);
    switchChannel(name, geohash: geohash);
    bool held() => _ref
        .read(appStateProvider)
        .messages
        .values
        .any((l) => l.any((m) => m.id == eventId || m.nymMessageId == eventId));
    bool poll() =>
        _ref.read(appStateProvider).pollInChat('#$name', eventId) != null;
    if (held() || poll()) return true;
    var ev = await archivedEvent(eventId);
    final archived = ev != null;
    ev ??= await relayEvent(eventId);
    if (ev != null && PollLogic.isPollEvent(ev)) {
      _ref.read(appStateProvider.notifier).ingestPoll(ev);
      unawaited(fetchChannelPolls(name));
      return poll();
    }
    if (ev == null ||
        (ev.kind != EventKind.geoChannel && ev.kind != EventKind.namedChannel)) {
      return held();
    }
    if (archived) eventProvenance.recordLocal(ev, 'NYMCHAT ARCHIVE');
    _ref.read(appStateProvider.notifier).restoreChannelEvent(ev);
    return held();
  }

  Future<List<Map<String, dynamic>>> editHistoryEvents(
      String surface, String id, int at) async {
    if (surface == 'channel') {
      if (!RegExp(r'^[0-9a-f]{64}$').hasMatch(id)) return const [];
      final api = _api ??= ApiClient();
      final res = await api.storageAction(
          <String, dynamic>{'action': 'channel-edits', 'id': id});
      final list = res['events'];
      final rows = <Map<String, dynamic>>[
        if (list is List)
          for (final e in list)
            if (e is Map) Map<String, dynamic>.from(e),
      ];
      final ok = await verifiedRows(rows, _verifyArchived);
      return [
        for (final e in ok)
          if (e.kind == 20000 || e.kind == 23333) e.toJson(),
      ];
    }
    final sync = _storageSync;
    final service = _service;
    if (sync == null || service == null) throw StateError('no archive');
    final out = <Map<String, dynamic>>[];
    final seen = <String>{};
    Future<void> scan(List<String>? pubkeys) async {
      var from = max(0, at - chat_tools.ChatToolsLimits.editFetchSlackSec);
      for (var i = 0; i < chat_tools.ChatToolsLimits.editFetchPages; i++) {
        final wraps = await sync.pmScanForward(
            since: from,
            limit: chat_tools.ChatToolsLimits.editFetchPageSize,
            pubkeys: pubkeys);
        final probes = <Future<GiftWrapUnwrapped?>>[];
        for (final w in wraps) {
          if (!seen.add('${w['id']}')) continue;
          probes.add(Future<GiftWrapUnwrapped?>.sync(
                  () => service.probeArchivedWrap(NostrEvent.fromJson(w)))
              .catchError((Object _) => null));
        }
        for (final u in await Future.wait(probes)) {
          if (u != null && u.senderVerified) out.add(u.rumor);
        }
        final last = wraps.isEmpty
            ? 0
            : ((wraps.last['created_at'] as num?)?.toInt() ?? 0);
        if (wraps.length < chat_tools.ChatToolsLimits.editFetchPageSize ||
            last <= from) {
          return;
        }
        from = last;
      }
    }

    Future<bool> attempt(List<String>? pubkeys) =>
        scan(pubkeys).then((_) => true, onError: (_) => false);
    final ephPks = surface == 'group'
        ? (_groups?.allEphemeralPubkeys() ?? const <String>[])
        : const <String>[];
    final jobs = <Future<bool>>[
      if (sync.durableIdentity) attempt(null),
      if (ephPks.isNotEmpty) attempt(ephPks),
    ];
    if (jobs.isEmpty) throw StateError('no archive');
    final done = await Future.wait(jobs);
    if (!done.contains(true)) throw StateError('archive unavailable');
    return out;
  }

  /// Debounce for the encrypted settings publish (5s).
  Timer? _settingsSyncTimer;

  /// Debounce for the local group-store and read-watermark persist; each prefs write rewrites the whole file.
  Timer? _groupStorePersistTimer;
  Timer? _channelLastReadPersistTimer;

  /// pubkey/groupId → last typing-start send time (ms).
  final Map<String, int> _typingThrottle = {};

  /// Minimum gap between typing-start broadcasts.
  static const int _typingSendIntervalMs = 12000;
  static const int _typingStartDebounceMs = 1500;
  static const int _typingTtlSec = 15;
  static const int _typingStopDelayMs = 4000;
  final Map<String, Timer> _typingStartTimers = {};
  final Map<String, Timer> _typingStopTimers = {};
  final Set<String> _typingStartedFor = <String>{};

  /// `messageId:emoji` → toggle rate-limit state: 3 toggles per 30s, then a 60s cooldown.
  final Map<String, _ReactionRateTracker> _reactionToggleTracker = {};

  /// Persisted message/profile/reaction cache; null until [init].
  CacheStore? _cache;
  Timer? _flushTimer;

  // Live events buffered for one turn and replayed inside [AppStateNotifier.runBatched] so a burst costs one rebuild.
  final List<NostrEvent> _liveInboundBuffer = <NostrEvent>[];
  Timer? _liveInboundTimer;

  /// Reaching this cap flushes immediately.
  static const int _kLiveInboundFlushCap = 512;

  final Set<String> _dirtyChannelKeys = {};
  final Set<String> _dirtyPmKeys = {};
  final Map<String, Map<String, dynamic>> _pendingCursorRecs = {};
  bool _pollsDirty = false;
  bool _pmCacheHydrated = false;
  bool _cacheHydrated = false;
  bool _flushScheduled = false;

  /// Runtime cache caps, matching app.js.
  static const int _channelMessageLimit = 1000;
  static const int _pmStorageLimit = 1000;

  Identity? get identity => _identity;
  bool get isLive => _identity != null;

  final NotificationTapGate notificationTaps = NotificationTapGate();

  /// The active signer ([LocalSigner] or [Nip46SignerAdapter]), or null before boot.
  EventSigner? get signer => _signer;

  /// Exposed so the NIP-46 transport can ride the connected pool.
  PoolTransport? get pool => _service?.pool;

  /// Per-relay connection status for the stats modal; empty before boot.
  Map<String, bool> get relayConnectionStatus {
    final svc = _service;
    if (svc == null) return const {};
    final pool = svc.pool;
    if (pool is RelayPool) return pool.connectionStatus;
    if (pool is RelayPoolProxy) return pool.relayListStatus;
    return const {};
  }

  String get nip46SignerRelay {
    final kv = _ref.read(keyValueStoreProvider);
    if (kv.getString(StorageKeys.nostrLoginMethod) != 'nip46') return '';
    return kv.getString(StorageKeys.nip46Relay) ?? '';
  }

  String relayBlockGuard(String url) => _ref
      .read(blockedRelaysProvider.notifier)
      .guard(url, signer: nip46SignerRelay);

  String blockRelay(String url, {bool confirmed = false}) {
    final res = _ref
        .read(blockedRelaysProvider.notifier)
        .block(url, signer: nip46SignerRelay, confirmed: confirmed);
    if (res == 'blocked' &&
        nip46SignerRelay.isNotEmpty &&
        RelayBlock.canon(nip46SignerRelay) == RelayBlock.canon(url)) {
      try {
        _ref.read(nip46ServiceProvider).reopenRelay();
      } catch (_) {}
    }
    return res;
  }

  bool unblockRelay(String url) {
    final ok = _ref.read(blockedRelaysProvider.notifier).unblock(url);
    final signer = nip46SignerRelay;
    if (ok &&
        signer.isNotEmpty &&
        RelayBlock.canon(signer) == RelayBlock.canon(url)) {
      try {
        _ref.read(nip46ServiceProvider).reopenRelay();
      } catch (_) {}
    }
    return ok;
  }

  List<String> _nearestGeoRelayUrls() {
    final svc = _service;
    final gh = svc?.activeGeohash;
    if (svc == null || gh == null || gh.isEmpty) return const [];
    if (_ref.read(settingsProvider).groupChatPMOnlyMode) return const [];
    return [for (final r in svc.closestGeoRelays(gh)) r.url];
  }

  String relayBlockGeoNote(String url) {
    final nearest = _nearestGeoRelayUrls();
    if (nearest.isEmpty) return '';
    final target = RelayBlock.canon(url);
    if (!nearest.any((u) => RelayBlock.canon(u) == target)) return '';
    final blocked = _ref.read(blockedRelaysProvider).toSet();
    if (!RelayBlock.geoAllBlocked(nearest, blocked)) return '';
    return _service?.activeGeohash ?? '';
  }

  String relayBlockLeavesGeoBare(String url) {
    final nearest = _nearestGeoRelayUrls();
    if (nearest.isEmpty) return '';
    final target = RelayBlock.canon(url);
    if (!nearest.any((u) => RelayBlock.canon(u) == target)) return '';
    final next = {..._ref.read(blockedRelaysProvider), target};
    if (!RelayBlock.geoAllBlocked(nearest, next)) return '';
    return _service?.activeGeohash ?? '';
  }

  /// Pool-wide relay stats for the stats modal; null before boot.
  RelayStats? get relayStats => _service?.relayStats;

  bool get isProxyMode => _service?.isProxyMode ?? true;

  bool get isProxyFallbackActive => _service?.isFallbackActive ?? false;

  bool get isUserDirectMode =>
      _service?.isUserDirect ??
      _ref.read(keyValueStoreProvider).getBool(StorageKeys.relayDirectMode);

  bool get canSwitchRelayTransport => _service?.canSwitchTransport ?? false;

  bool get isProxyRetryInFlight => _service?.isProxyRetryInFlight ?? false;

  bool get relayDirectAcknowledged =>
      _ref.read(keyValueStoreProvider).getBool(StorageKeys.relayDirectAck);

  void acknowledgeRelayDirect() {
    unawaited(_ref
        .read(keyValueStoreProvider)
        .setBool(StorageKeys.relayDirectAck, true));
  }

  Future<RelaySwitchOutcome> setUserDirectMode(bool direct) async {
    final kv = _ref.read(keyValueStoreProvider);
    if (direct) {
      await kv.setBool(StorageKeys.relayDirectMode, true);
    } else {
      await kv.remove(StorageKeys.relayDirectMode);
    }
    ApiConfig.directMedia = direct;
    final svc = _service;
    if (svc == null) return RelaySwitchOutcome.failed;
    final outcome = await svc.setUserDirect(direct);
    _ref.read(appStateProvider.notifier).setProxyMode(svc.isProxyMode);
    _refreshEphemeralSubscriptions();
    return outcome;
  }

  Future<RelaySwitchOutcome> retryProxyNow() async {
    final svc = _service;
    if (svc == null) return RelaySwitchOutcome.failed;
    final outcome = await svc.tapRetryProxy();
    _ref.read(appStateProvider.notifier).setProxyMode(svc.isProxyMode);
    if (outcome == RelaySwitchOutcome.done) _refreshEphemeralSubscriptions();
    return outcome;
  }

  /// Surfaces command feedback in the active conversation; defaults to a debug print.
  void Function(String text)? _systemMessageSink;

  late final CommandDispatcher _dispatcher = CommandDispatcher(
    engine: _CommandEngineAdapter(this),
    hooks: const CommandHooks(),
    rateLimiter: ActionCommandRateLimiter(),
  )..emoteActor = _bitchatEmoteActor;

  String? _bitchatEmoteActor() {
    final state = _ref.read(appStateProvider);
    if (state.view.kind == ViewKind.pm && isVerifiedBot(state.view.id)) {
      return null;
    }
    final meshBridge = _ref.read(meshControllerProvider.notifier).bridge;
    if (meshBridge != null && meshBridge.shouldSendOverMesh(state.view)) {
      return meshAnnounceNickname(_ref.read(ghostModeProvider), state.selfNym);
    }
    final wire = stripPubkeySuffix(state.selfNym);
    return wire.isEmpty ? null : wire;
  }

  /// Registers the system-message sink and command modal hooks.
  void setCommandHooks({
    void Function(String text)? onSystemMessage,
    CommandHooks? hooks,
  }) {
    if (onSystemMessage != null) _systemMessageSink = onSystemMessage;
    if (hooks != null) _dispatcher.hooksOverride = hooks;
  }

  void showSystemNotice(String text) => _emitSystemMessage(text);

  void _emitAmbiguousNym(NickHit hit) {
    _emitSystemMessage(ambiguousNymText(hit));
    _emitSystemMessage(tr('Please specify using the #xxxx suffix or full pubkey'));
  }

  void _emitSystemMessage(String text) {
    final sink = _systemMessageSink;
    if (sink != null) {
      sink(localizeCommandTokensIn(text));
    } else {
      showToast(localizeCommandTokensIn(text));
    }
  }

  void _emitFeedMessage(String text) => _ref
      .read(appStateProvider.notifier)
      .addSystemMessage(localizeCommandTokensIn(text));

  /// Boots the identity and connects; [unlockedSecrets] holds decrypted vault secrets so the at-rest blob isn't read.
  Future<void> init({Map<String, String>? unlockedSecrets}) async {
    if (_started) return;
    _started = true;
    final gen = _sessionGen;
    bool gone() => gen != _sessionGen;
    _botChannelRunsRecover();
    // Re-arm the hydration gate synchronously, before any await, so the shell can defer the tutorial on it.
    if (_settingsHydratedC.isCompleted) {
      _settingsHydratedC = Completer<void>();
      _awaitReadState(_settingsHydratedC);
    }
    // Load native secp256k1 for the main isolate's inline verify calls; falls back to pure Dart until loaded.
    unawaited(NativeSchnorr.ensureLoaded());
    var wentLive = false;
    try {
      final kv = _ref.read(keyValueStoreProvider);
      final bootView =
          BootViewRestore(_ref.read(appStateProvider.notifier), kv);
      // `secretWrite` keeps post-boot secret writes vault-encrypted instead of plaintext.
      final identityService = IdentityService(
        kv: kv,
        secure: SecureStore(),
        secretWrite: _ref.read(identityVaultProvider).secretSet,
      );

      // PQ policy must resolve before the first send; its first-boot default depends on whether this is an upgrade.
      _loadPqSettings();

      // NIP-46 login restores the remote-signer session; nsec/ephemeral boot through IdentityService.
      Identity identity;
      EventSigner? signer;
      if (kv.getString(StorageKeys.nostrLoginMethod) == 'nip46') {
        final restored = await _restoreNip46Signer(kv);
        if (gone()) return;
        if (restored != null) {
          identity = restored.$1;
          signer = restored.$2;
          await identityService.dropLegacyKeypairMode();
        } else {
          identity =
              await identityService.boot(unlockedSecrets: unlockedSecrets);
          signer =
              identity.privkey != null ? LocalSigner(identity.privkey!) : null;
        }
      } else {
        identity = await identityService.boot(unlockedSecrets: unlockedSecrets);
        signer =
            identity.privkey != null ? LocalSigner(identity.privkey!) : null;
      }
      if (gone()) return;
      _identity = identity;
      _signer = signer;
      if (signer != null) {
        final attest =
            _attest ??= _newAttest();
        unawaited(attest.ensureBadge(signer));
      }

      // Load the PQ root (PQ-ROOT-SPEC §5.3) before anything derives a key; it arrives via [unlockedSecrets].
      await _loadPqRoot(unlockedSecrets: unlockedSecrets);
      if (gone()) return;
      await _seedNewKeyPqRoot(identity,
          freshKey: identityService.generatedFreshKey);
      if (gone()) return;
      if (identityService.generatedFreshKey) _forgetLastKeyNotifications();

      // Durable logins seed the nym from the cached login profile, never the boot chain's ephemeral nick.
      if (identity.loginMethod != null) {
        identity.nym = getNymFromPubkey(
            withOwnNymSuffix(
                _cachedLoginProfileName(kv) ?? 'nym', identity.pubkey),
            identity.pubkey);
        await _dropReplacedSessionNym(kv,
            keep: identity.pubkey, unlockedSecrets: unlockedSecrets);
        if (gone()) return;
        await _repairCachedLoginName(kv, identity.pubkey);
        if (gone()) return;
      }

      await _loadLeftGroupStore();
      if (gone()) return;
      final appState = _ref.read(appStateProvider.notifier);
      bootView.beforeGoLive();
      appState.goLive(identity.pubkey, identity.nym);
      wentLive = true;
      bootView.afterGoLive();
      _away.ensureRestored();

      _hydrateSocialState(appState);
      _wireAutoMute(appState);
      // Restore closed PMs so deleted conversations don't resurrect on relaunch.
      _hydrateClosedPMs(appState);
      MeshBridge.restoreLinkedNames(kv, appState);
      // Restore left groups so they stay suppressed on relaunch.
      _hydrateLeftGroups(appState);
      _pmSupportStore();
      _awaitConvRestore();
      // Restore read watermarks so the relaunch backfill isn't counted as unread.
      _hydrateChannelLastRead(appState);
      // Instantiate eagerly so recents hydrate at boot rather than on the first long-press.
      _ref.read(recentEmojisProvider);
      // Seed the badge's blocked-sender exclusion.
      _ref
          .read(notificationHistoryProvider.notifier)
          .setBlocked(_ref.read(appStateProvider).blockedUsers);

      // Seed the spam-filter module globals once; nothing changes them at runtime.
      final settings = _ref.read(settingsProvider.notifier);
      setAppSpamFilter(
          enabled: settings.spamFilterEnabled,
          aggressive: settings.spamFilterAggressive);
      // The settings toggle updates this live; seed it at boot.
      appThreadsEnabled = _ref.read(settingsProvider).threadsEnabled;
      // Unlike the spam flags this has settings UI, so it's also refreshed on save.
      appPowFilterBits = pow.normalizePowDifficulty(settings.powDifficulty);
      appVerifiedFilter = settings.appVerifiedFilter;
      _ref
          .read(appStateProvider.notifier)
          .setFirstMsgFilter(settings.firstMsgFilter);
      settings.onFirstMsgFilterChanged = (on) =>
          _ref.read(appStateProvider.notifier).setFirstMsgFilter(on);
      unawaited(FilterPacks.setActive(settings.filterPacks));

      // Scopes the per-identity image-blur read.
      settings.activePubkey = identity.pubkey;

      // Mirror Low Data Mode onto the relay layer whenever it flips, including via sync.
      settings.onLowDataModeChanged = _onLowDataModeChanged;

      // Flip the critical REQ's channel-mode gate; the resubscribe is debounced.
      settings.onGroupChatPMOnlyModeChanged = _onGroupChatPMOnlyModeChanged;

      // Hydrate the persisted NIP-30 cache at boot.
      _ref.read(liveCustomEmojiProvider);

      // Hydrate caches before connecting so the replay doesn't redo history; the timeout only guards a broken disk.
      await _hydrateFromCache(appState).timeout(
        const Duration(seconds: 10),
        onTimeout: () {},
      );
      if (gone()) return;
      await _migrateMeshSplit();
      if (gone()) return;

      // Mirror a cached own name onto the identity before the first presence broadcast.
      _syncSelfNymFromProfile();

      PublishTap.refuses = leaksMeshGroup;
      await readMeshGroups(_meshGroupStore());
      if (gone()) return;

      final poolFactory = debugPoolFactory;
      final service = NostrService(
        identity: identity,
        signer: signer,
        pool: poolFactory?.call(),
        userDirect: _ref
            .read(keyValueStoreProvider)
            .getBool(StorageKeys.relayDirectMode),
      );
      service.pmD1Down = _pmD1DownPks.contains(identity.pubkey);
      _service = service;
      _ownSendOff ??= OwnSendRefusals.listen(_onOwnSendResult);
      _wireBlobDrops(service);
      _wireSignerHooks(service);
      service.onDmAccepted = _onDmAccepted;
      service.setBlockedRelays(_ref.read(blockedRelaysProvider));
      service.anonKeys = () => _anonBotPubkeys().toSet();
      service.anonLane = _anonBotLane;
      service.quietPeers = _quietPeers;
      service.setAddedRelays(_ref.read(addedRelaysProvider.notifier).inUse);
      service.onAutoFallback =
          () => _ref.read(fallbackNoticeProvider.notifier).show();
      service.pqPeerKey = _pqLayeredPeerKey;
      service.pqSelfKey = pqSelfKey;
      service.pqSelfLayered = pqSelfUsesLayered;
      service.pqSelfAllCapable = pqSelfAllDevicesCapable;
      service.fsPublicFor = _fsPublicFor;
      service.fsFreshen = _fsFreshen;
      service.fsDayKeysFor = (content) => _fs?.keysFor(content) ?? const [];
      service.fsWaiting = _fsWaiting;
      final attest =
          _attest ??= _newAttest();
      appAttestAuthority = attest.authorityPubkey;
      final selfPubkey = signer?.pubkey;
      if (selfPubkey != null && attest.restore(selfPubkey)) {
        service.setAttestBadge(attest.badge, selfPubkey);
      }
      unawaited(_ensureAttestBadge());
      _groups = GroupManager(service)
        ..onSelfKeysChanged = _ensureOwnEphemeralSub
        ..onWrap = _archiveSentWrap;
      // Restore groups and ephemeral keys before network I/O so an offline launch can still decrypt group wraps.
      await _hydrateGroupStore();
      if (gone()) return;
      seedDecoyChats(appState);
      final restoredView = bootView.apply();
      notificationTaps.markReady();
      if (restoredView?.kind == ViewKind.channel) _persistJoinedChannels();
      // Seed Low Data Mode before the relay layer shards its geo relays.
      _syncChannelScope();
      if (_ref.read(settingsProvider).lowDataMode) {
        unawaited(service.setLowDataMode(true));
      }
      // Critical REQ inputs from the hydrated caches, kept fresh via updateCriticalInputs.
      final bootState = _ref.read(appStateProvider);
      if (!_appInForeground) service.pausePresence();
      await service.start(
        NostrHandlers(
          onEvent: _enqueueLiveEvent,
          onConnectionChanged: _onConnectionChanged,
          onGiftWrap: _onGiftWrap,
          onEventRetracted: _onEventRetracted,
          onShardLost: _onShardLost,
          onShardReconnected: _onShardReconnected,
          onGlobalEmojiBlocks: _onGlobalEmojiBlocks,
        ),
        channelMode: !_ref.read(settingsProvider).groupChatPMOnlyMode,
        vouchAuthors: bootState.nymchatPubkeys,
        profileAuthors: [
          for (final c in bootState.pmConversations) c.pubkey,
        ],
        pqAuthors: _pqAuthorList(),
      );
      if (gone()) {
        unawaited(service.stop().catchError((_) {}));
        return;
      }

      // Live gift-wrap REQ over restored ephemeral keys, since the main `#p` filter only carries the self pubkey.
      _refreshEphemeralSubscriptions();

      // The boot channel skips [switchChannel], so subscribe its typing/receipt feed here.
      _subscribeActiveChannelTyping();
      _syncGeoChannels();

      recordOwnActivity('connect');

      // Seed the sidebar with the common channels.
      discoverChannels();

      // No-op on boot; kept for the one-hop vouch expansion.
      _subscribeVouches();

      // New PM contacts join the critical REQ's kind-0 filter; the service debounces bursts.
      _ref.read(appStateProvider.notifier).onPMConversationAdded = (_) {
        final svc = _service;
        if (svc == null) return;
        svc.updateCriticalInputs(
          profileAuthors: [
            for (final c in _ref.read(appStateProvider).pmConversations)
              c.pubkey,
          ],
          pqAuthors: _pqAuthorList(),
        );
      };

      _dropOtherInflight(identity.pubkey);
      if (identityService.leftThrowawayMode) {
        _dropStoredLightningKeys();
        _dropThrowawayLeftovers(identity.pubkey);
        unawaited(_dropThrowawayGroupKeys(identity.pubkey));
      }
      // Durable (logged-in) identities also use the PM archive; best-effort.
      _initStorageSync(identity, signer);
      cover.start();
      TorService.instance.onReady = torChanged;
      // Resolve the seal policy before anything saves; a single-device account must not keep the default.
      unawaited(_pqDeviceId().then((_) => _refreshPqSealPolicy()));
      unawaited(_bootStorageSync());

      // Restore our own profile (D1 first, relay fallback) so the header shows our real nym and avatar.
      final ownLookup = resolveProfiles([identity.pubkey])
          .then((_) => _syncSelfNymFromProfile());
      _ownProfileLookup = ownLookup;
      unawaited(ownLookup.whenComplete(() {
        if (identical(_ownProfileLookup, ownLookup)) _ownProfileLookup = null;
      }));

      // Backfill the active channel's archive on boot; must run after `_storageSync` is wired.
      final openView = _ref.read(appStateProvider).view;
      if (restoredView != null && openView == restoredView) {
        _onViewOpened(openView);
        if (openView.kind == ViewKind.channel &&
            isChannelGeohash(openView.id)) {
          _mainGeohash = openView.id;
          unawaited(_service?.connectGeoRelaysForGeohash(openView.id) ??
              Future.value());
        }
      } else if (openView.kind == ViewKind.channel) {
        unawaited(_backfillChannelArchive(openView.id));
      }

      // Discover channels and restore every channel's archive up front; arm the reconnect throttle so it doesn't repeat.
      _lastD1BackfillAt = DateTime.now().millisecondsSinceEpoch;
      unawaited(_restoreAllChannelArchives());
      // A killed session can return with a full outbox and no reconnect edge, so flush once here.
      unawaited(flushMeshOutbox());
      unawaited(_replaySwitchOutbox());
    } catch (e, st) {
      if (gone()) return;
      // Never strand the user on seed data: force the empty shell if we never went live.
      debugPrint('NostrController.init failed: $e\n$st');
      if (_identity == null) {
        try {
          _ref.read(appStateProvider.notifier).reset();
        } catch (_) {}
      }
      if (wentLive) notificationTaps.markReady();
      _emitSystemMessage(tr('Connection failed — working offline.'));
      // A failed boot must still release the onboarding gate.
      _markSettingsHydrated();
    }
  }

  void _onGroupChatPMOnlyModeChanged(bool enabled) {
    _service?.updateCriticalInputs(channelMode: !enabled);
    if (enabled) {
      final next = _latestPmOrGroupView();
      if (next != null) {
        _ref.read(appStateProvider.notifier).switchView(next);
      } else {
        _ref.read(pmOnlyEmptyProvider.notifier).show();
      }
      return;
    }
    _ref.read(pmOnlyEmptyProvider.notifier).hide();
    final landing = LandingChannel.tryParse(
        _ref.read(settingsProvider.notifier).pinnedLandingChannelJson);
    final gh = landing != null &&
            landing.type == 'geohash' &&
            landing.geohash.isNotEmpty
        ? landing.geohash
        : kDefaultChannel;
    switchChannel(gh, geohash: isChannelGeohash(gh) ? gh : '');
    discoverChannels();
    unawaited(_restoreAllChannelArchives());
  }

  ChatView? _latestPmOrGroupView() {
    final s = _ref.read(appStateProvider);
    final entries = <({String key, ChatView view, int at})>[
      for (final pm in s.pmConversations)
        if (pm.pubkey == s.selfPubkey || !s.isPersonHidden(pm.pubkey))
          (
            key: 'pm-${pm.pubkey.toLowerCase()}',
            view: ChatView.pm(pm.pubkey),
            at: pm.lastMessageTime
          ),
      for (final g in s.groups)
        (key: 'group-${g.id}', view: ChatView.group(g.id), at: g.lastMessageTime),
    ]..sort((a, b) => b.at.compareTo(a.at));
    final byKey = <String, ChatView>{for (final e in entries) e.key: e.view};
    final lock = _ref.read(chatLockProvider);
    for (final k in pinSort(
        byKey.keys.toList(), _ref.read(chatNavProvider).pinState())) {
      if (!lock.isConversationLocked(k)) return byKey[k];
    }
    return null;
  }

  /// Seeds the common geohash channels; skipped in group/PM-only mode; idempotent.
  void discoverChannels() {
    if (_ref.read(settingsProvider).groupChatPMOnlyMode) return;
    final app = _ref.read(appStateProvider.notifier);
    for (final g in kCommonGeohashes) {
      if (g == 'nymchat') continue;
      app.addChannel(g, geohash: g);
    }
  }

  /// Throttled D1 activity refresh for the globe; safe to call every tick.
  Future<void> refreshGeohashActivity() => _discoverChannelActivity();

  Set<String> _quietPeersSeen = const {};

  Set<String> _quietPeers() {
    final AppState state;
    try {
      state = _ref.read(appStateProvider);
    } catch (_) {
      return _quietPeersSeen;
    }
    final view = state.view;
    return _quietPeersSeen = {
      for (final c in state.pmConversations) c.pubkey,
      for (final g in state.groups) ...g.members,
      if (view.kind == ViewKind.pm) view.id,
    };
  }

  void _onEventRetracted(String eventId) {
    _ref.read(appStateProvider.notifier).retractMessage(eventId);
  }

  void _onShardLost(int lastLiveAtMs) {
    _lossAtMs = DateTime.now().millisecondsSinceEpoch;
    _liveGap.note(lastLiveAtMs: lastLiveAtMs);
  }

  void _onShardReconnected() {
    if (_liveGap.pending) unawaited(_catchUpLiveGap());
  }

  void _onConnectionChanged(int count) {
    final wasOffline = _ref.read(appStateProvider).connectedRelays == 0;
    if (count > 0) _ref.read(networkDownProvider.notifier).state = false;
    _ref.read(appStateProvider.notifier).setConnectedRelays(count);
    final svc = _service;
    _ref
        .read(appStateProvider.notifier)
        .setPoolLinked(svc?.relayLinked ?? false);
    if (svc != null) {
      _ref.read(appStateProvider.notifier).setProxyMode(svc.isProxyMode);
    }
    if (count == 0 && !wasOffline) {
      _lossAtMs = DateTime.now().millisecondsSinceEpoch;
      _liveGap.note();
    }
    if (count > 0 && wasOffline) {
      // Reconnect edge: re-run the full D1 backfill, since relay REQs only carry new events.
      if (_liveGap.pending) {
        unawaited(_catchUpLiveGap());
      } else {
        unawaited(_backfillFromD1OnReconnect());
      }
      // Re-send PMs still waiting on a receipt.
      _retryPendingDmsOnReconnect();
      // Publish what the mesh carried while offline.
      unawaited(flushMeshOutbox());
      if (_carried.isNotEmpty && svc != null) unawaited(_publishCarried(svc));
      _chatNavReconnect();
      // Driven by the connection edge, not the backfill, so failures there can't skip it.
      schedulePqAnnouncement();
    }
  }

  Timer? _pqAnnounceTimer;

  /// Schedules our capability announcement after connecting; idempotent and throttled by [pqRepublishInterval].
  void schedulePqAnnouncement() {
    if (_pqAnnounceTimer != null) return;
    // Long enough for our existing announcement to arrive, so the device roster merges instead of clobbering it.
    _pqAnnounceTimer = Timer(const Duration(seconds: 3), () {
      _pqAnnounceTimer = null;
      if (_service == null || _identity == null) return;
      unawaited(publishPqAnnouncement());
      unawaited(_ensureAttestBadge());
    });
  }

  AttestService? _attest;

  AttestService? get attest => _attest;

  Future<void> _awaitAttestBadge() async {
    final service = _service;
    final attest = _attest;
    final pubkey = service?.signer?.pubkey;
    if (service == null || attest == null || pubkey == null) return;
    if (service.attestBadge != null && attest.badgeFor(pubkey) != null) return;
    if (attest.badgeFor(pubkey) == null && attest.inFlight == null) {
      await _ensureAttestBadge();
    }
    final badge = await attest.awaitBadge(pubkey);
    if (identical(_service, service)) service.setAttestBadge(badge, pubkey);
  }

  Future<void>? _channelSendTail;

  bool _attestPendingFor(NostrService service) {
    final attest = _attest;
    final pubkey = service.signer?.pubkey;
    if (attest == null || pubkey == null) return false;
    return attest.badgeFor(pubkey) == null && attest.inFlight != null;
  }

  /// Enrolls or renews this install's attestation badge; best-effort and silent when the device can't attest.
  Future<void> _ensureAttestBadge() async {
    final service = _service;
    final signer = service?.signer;
    if (service == null || signer == null) return;
    final attest =
        _attest ??= _newAttest();
    appAttestAuthority = attest.authorityPubkey;
    await attest.ensureBadge(signer);
    if (identical(_service, service)) {
      service.setAttestBadge(attest.badgeFor(signer.pubkey), signer.pubkey);
    }
    appAttestAuthority = attest.authorityPubkey;
  }

  final OwnSendRefusals _ownSends = OwnSendRefusals();

  void Function()? _ownSendOff;

  ({String key, Message message})? _ownChannelRow(String id) {
    final self = _identity?.pubkey;
    if (self == null || id.isEmpty) return null;
    for (final entry in _ref.read(appStateProvider).messages.entries) {
      if (!entry.key.startsWith('#')) continue;
      for (final m in entry.value) {
        if (m.id != id) continue;
        if (!m.isOwn || m.isPM || m.isGroup || m.anonLane || m.pubkey != self) {
          return null;
        }
        return (key: entry.key, message: m);
      }
    }
    return null;
  }

  void _onOwnSendResult(
      String id, bool accepted, String reason, String? relayUrl) {
    final verdict = _ownSends.answer(id, accepted, reason, relayUrl);
    if (verdict == OwnSendVerdict.none) return;
    final hit = _ownChannelRow(id);
    if (hit == null) return;
    final appState = _ref.read(appStateProvider.notifier);
    if (verdict == OwnSendVerdict.cleared) {
      if (hit.message.deliveryStatus != DeliveryStatus.failed) return;
      appState.markOwnSendTaken(id);
      _markDirty(hit.key);
      return;
    }
    if (hit.message.deliveryStatus == DeliveryStatus.failed) return;
    appState.markOptimisticFailed(id);
    _ownSends.markedFailed(id);
    _markDirty(hit.key);
    if (OwnSendRefusals.needsBadge(reason)) {
      unawaited(_ownSends.takeBadgeForce()
          ? _forceAttestBadge()
          : _ensureAttestBadge());
    }
  }

  Future<void> _forceAttestBadge() async {
    final service = _service;
    final signer = service?.signer;
    final attest = _attest;
    if (service == null || signer == null || attest == null) return;
    await attest.ensureBadge(signer, force: true);
    if (identical(_service, service)) {
      service.setAttestBadge(attest.badgeFor(signer.pubkey), signer.pubkey);
    }
  }

  Future<bool> retryOwnChannelSend(String id) async {
    final hit = _ownChannelRow(id);
    if (hit == null) return false;
    final m = hit.message;
    if (m.deliveryStatus != DeliveryStatus.failed) return false;
    final content = m.content;
    if (content.trim().isEmpty) return false;
    final root = m.threadRoot;
    _ref
        .read(appStateProvider.notifier)
        .removeMessage(id, storageKey: hit.key);
    _ownSends.forget(id);
    _markDirty(hit.key);
    return _sendMessageContent(content,
        threadRoot: root,
        viewOverride: ChatView.channel(hit.key.substring(1)),
        noThread: root == null);
  }

  /// Last reconnect backfill run (ms), for the 30s throttle.
  int _lastD1BackfillAt = 0;

  final LiveGap _liveGap = LiveGap();
  int _liveGapSinceSec = 0;

  Future<void> _catchUpLiveGap() => _liveGap.run((sinceSec) async {
        final d1Only = _service?.d1Backed ?? false;
        final gapSeq = _liveGap.seq;
        if (!(_service?.pmD1Backed ?? false)) _catchUpGiftWraps(sinceSec);
        if (_storageSync == null) return false;
        _lastD1BackfillAt = 0;
        _liveGapSinceSec = sinceSec;
        if (d1Only) _gapD1FloorSec = sinceSec;
        try {
          await _backfillFromD1OnReconnect();
          await _restoreAllChannelArchives(
              force: true, sinceSec: sinceSec, paced: true, gapSeq: gapSeq);
        } finally {
          _liveGapSinceSec = 0;
          if (_gapD1FloorSec == sinceSec) _gapD1FloorSec = 0;
        }
        if (d1Only) _scheduleLiveGapFollowUps(sinceSec);
        return true;
      });

  Timer? _gapFollowTimer;
  Timer? _gapSettleTimer;
  int _gapFollowFloorSec = 0;

  void _scheduleLiveGapFollowUps(int floorSec) {
    if (floorSec <= 0) return;
    _gapFollowFloorSec = _gapFollowFloorSec == 0
        ? floorSec
        : (floorSec < _gapFollowFloorSec ? floorSec : _gapFollowFloorSec);
    _gapFollowTimer?.cancel();
    _gapFollowTimer = Timer(LiveGap.followUpDelay, () {
      _gapFollowTimer = null;
      unawaited(_liveGapD1Pass(_gapFollowFloorSec, channels: false));
    });
    _gapSettleTimer?.cancel();
    _gapSettleTimer = Timer(LiveGap.settleDelay, () {
      final from = _gapFollowFloorSec;
      _gapSettleTimer = null;
      final busy = _liveGap.inFlight;
      if (!busy) _gapFollowFloorSec = 0;
      unawaited(_liveGapD1Pass(from, channels: !busy));
    });
  }

  void _cancelLiveGapFollowUps() {
    _gapFollowTimer?.cancel();
    _gapFollowTimer = null;
    _gapSettleTimer?.cancel();
    _gapSettleTimer = null;
    _gapFollowFloorSec = 0;
  }

  Future<void> _liveGapD1Pass(int floorSec, {required bool channels}) async {
    final sync = _storageSync;
    if (sync == null || floorSec <= 0 || !(_service?.d1Backed ?? false)) {
      return;
    }
    final prev = _gapD1FloorSec;
    final held = prev == 0 || floorSec < prev;
    if (held) _gapD1FloorSec = floorSec;
    try {
      await _pmGapRestore(sync, floorSec);
      if (!identical(_storageSync, sync)) return;
      await _backfillGroupArchive(force: true);
      if (channels && identical(_storageSync, sync)) {
        await _restoreAllChannelArchives(
            force: true, sinceSec: floorSec, paced: true, skipCovered: false);
      }
    } catch (_) {
    } finally {
      if (held && _gapD1FloorSec == floorSec) {
        _gapD1FloorSec = prev != 0 && _liveGap.inFlight ? prev : 0;
      }
    }
  }

  int _gapD1FloorSec = 0;

  void _noteGapWrapFloor(String wrapId, int floorSec) {
    if (wrapId.isEmpty) return;
    _gapWrapFloors.remove(wrapId);
    _gapWrapFloors[wrapId] = floorSec;
    while (_gapWrapFloors.length > 2000) {
      _gapWrapFloors.remove(_gapWrapFloors.keys.first);
    }
  }

  Future<void> _pmGapRestore(StorageSync sync, int floorSec) async {
    if (sync.durableIdentity) return _restorePmArchive(sync, force: true);
    if (floorSec <= 0) return;
    try {
      final wraps = await sync.pmGapWindow(
          floorSec: floorSec,
          sinceSec: floorSec - NostrService.giftWrapBackdateSec);
      await _replayArchiveAwait(wraps);
    } catch (_) {}
  }

  final Map<String, int> _gapWrapFloors = <String, int>{};

  void _catchUpGiftWraps(int floorSec) {
    final service = _service;
    if (service == null) return;
    final groups = _groups;
    service.catchUpGiftWraps(
      service.d1Backed ? const <String>[] : [...?groups?.allEphemeralPubkeys()],
      floorSec: floorSec,
      onWrap: (wrap) => _noteGapWrapFloor(wrap.id, floorSec),
    );
  }

  ({bool stale, int? cutoffMs}) _gapWrapVerdict(GiftWrapUnwrapped u) {
    final floorSec = _gapWrapFloors.remove(u.wrapId);
    if (floorSec == null) return (stale: false, cutoffMs: null);
    final ts = (u.rumor['created_at'] as num?)?.toInt() ?? 0;
    if (!gapWrapIsFresh(rumorCreatedAtSec: ts, floorSec: floorSec)) {
      return (stale: true, cutoffMs: null);
    }
    return (stale: false, cutoffMs: floorSec * 1000 - 1);
  }

  /// Re-pulls the full D1 backlog on reconnect/resume, since relay REQs only carry new events; throttled and idempotent.
  Future<void> _backfillFromD1OnReconnect() async {
    final sync = _storageSync;
    if (sync == null) return;
    final now = DateTime.now().millisecondsSinceEpoch;
    if (_lastD1BackfillAt != 0 && now - _lastD1BackfillAt < 30000) return;
    _lastD1BackfillAt = now;
    // Retry a failed boot settings restore; a fresh device can only get groups and keys from it.
    if (_settingsGetFailed) {
      await _mergeRemoteSettings(sync);
    } else {
      unawaited(pullReadState());
    }
    _rearmEphemeralSubscriptions();
    final gapFloor = _gapD1FloorSec;
    if (gapFloor > 0) {
      await _pmGapRestore(sync, gapFloor);
      await _backfillGroupArchive(force: true);
    } else {
      await _restorePmArchive(sync);
      await _backfillGroupArchive();
    }
    // Discovery plus archive restore over every current, joined and discovered channel.
    if (_liveGapSinceSec == 0) await _restoreAllChannelArchives();
    // Re-hydrate archived emoji packs that aged off relays on every reconnect.
    unawaited(_restoreEmojiFromD1(sync));
    // Profile zap receipts use a tight relay window, so re-pull them from D1 on every reconnect.
    final selfPk = _identity?.pubkey;
    final zapArchive = _zapArchive;
    if (selfPk != null && zapArchive != null) {
      final appState = _ref.read(appStateProvider.notifier);
      unawaited(zapArchive.backfill(
        [selfPk],
        'profile',
        (receipt) => _onPublicZapReceipt(receipt, appState),
      ));
    }
    // Rebuild the web of trust from D1; the critical REQ only carries the live tail.
    unawaited(_fetchVouchesFromD1(sync));
    // Re-exchange group keys if we were offline long enough for rotations to expire off relays.
    unawaited(_maybeSendGroupKeyResyncs());
    // Also scheduled off the connection edge, so a failure above can't cost us the announcement.
    schedulePqAnnouncement();
  }

  /// Rebuilds the web of trust from D1, verifying signatures and expanding iteratively; best-effort.
  Future<void> _fetchVouchesFromD1(StorageSync sync) async {
    final kv = _ref.read(keyValueStoreProvider);
    final now = DateTime.now().millisecondsSinceEpoch;
    final last = kv.getInt(_kVouchD1AtKey, defaultValue: 0);
    final held = _ref.read(appStateProvider).nymchatPubkeys.isNotEmpty;
    if (held && last > 0 && now >= last && now - last < _kVouchD1RefreshMs) {
      return;
    }
    List<Map<String, dynamic>> rows;
    var answered = false;
    try {
      // force: channelGet's 60s window must not skip this restore.
      rows = await sync.channelGet([AppDataTopic.vouches],
          force: true, cover: false, onResult: (ok) => answered = ok);
    } catch (_) {
      return;
    }
    if (answered) unawaited(kv.setInt(_kVouchD1AtKey, now));
    final parsed = <NostrEvent>[];
    for (final raw in rows) {
      // The archive grows with the whole network, so cap it; live vouches still expand the graph.
      if (parsed.length >= _kVouchD1MaxEvents) break;
      try {
        final ev = NostrEvent.fromJson(raw);
        if (ev.kind != EventKind.appData) continue;
        parsed.add(ev);
      } catch (_) {
        // Skip a malformed archived row.
      }
    }
    if (parsed.isEmpty) return;
    // Verify the cohort off the main isolate in one batch; build every future this turn so they coalesce.
    final service = _service;
    final valid = <NostrEvent>[];
    if (service != null) {
      final oks =
          await Future.wait([for (final ev in parsed) service.verifyEvent(ev)]);
      for (var i = 0; i < parsed.length; i++) {
        if (oks[i]) valid.add(parsed[i]);
      }
    } else {
      for (final ev in parsed) {
        if (schnorr.verifyEvent(ev)) valid.add(ev);
      }
    }
    if (valid.isEmpty) return;
    // Coalesce the expansion's notifies into one rebuild.
    _ref.read(appStateProvider.notifier).runBatched(() {
      // Each vouch is applied at most once; the fixpoint is unchanged.
      final applied = <int>{};
      var changed = true;
      var guard = 0;
      while (changed && guard++ < 20) {
        final before = _ref.read(appStateProvider).nymchatPubkeys.length;
        for (var i = 0; i < valid.length; i++) {
          if (applied.contains(i)) continue;
          final ev = valid[i];
          // Not rooted yet; retry on a later pass.
          if (!_ref.read(appStateProvider).nymchatPubkeys.contains(ev.pubkey)) {
            continue;
          }
          applied.add(i);
          try {
            _ingestVouch(ev);
          } catch (_) {}
        }
        changed = _ref.read(appStateProvider).nymchatPubkeys.length != before;
      }
    });
  }

  /// Max vouch archive rows one rebuild ingests.
  static const int _kVouchD1MaxEvents = 5000;

  static const int _kVouchD1RefreshMs = 30 * 60 * 1000;
  static const String _kVouchD1AtKey = 'nym_vouch_d1_at';

  /// Max concurrent per-channel archive restores, so slow channels don't stall the rest.
  static const int _kChannelBackfillConcurrency = 4;

  /// Awaits discovery first so newly discovered channels are in the restore set and don't open empty; best-effort.
  Future<void> _restoreAllChannelArchives(
      {bool force = false,
      int sinceSec = 0,
      bool paced = false,
      bool skipCovered = true,
      int? gapSeq}) async {
    await _discoverChannelActivity();
    final sync = _storageSync;
    if (_retired || sync == null) return;
    final keys = <String>{
      for (final c in _ref.read(appStateProvider).channels) c.key,
    };
    final view = _ref.read(appStateProvider).view;
    final open =
        view.kind == ViewKind.channel && view.id.isNotEmpty ? view.id : null;
    if (open != null) keys.add(open);
    keys.removeWhere(isMeshOnlyChannel);
    final visible = <String>{
      if (open != null) open.toLowerCase(),
      for (final g in _columnGeohashes) g.toLowerCase(),
    };
    if (sinceSec > 0) {
      final now = DateTime.now().millisecondsSinceEpoch;
      keys.removeWhere((k) {
        final name = k.toLowerCase();
        if (visible.contains(name)) return false;
        final at = _archiveFailedAt[name] ?? 0;
        return at > 0 && now - at < _kArchiveSweepFailBackoffMs;
      });
    }
    final run = ++_channelSweepRun;
    bool stopped() =>
        _retired ||
        run != _channelSweepRun ||
        !identical(_storageSync, sync) ||
        (gapSeq != null && _liveGap.seq != gapSeq);
    CatchUpPlan plan(Iterable<String> names, int first) =>
        planChannelCatchUp(names,
            open: open,
            lastActivityMs: _ref.read(appStateProvider).channelLastActivity,
            restoredAtMs: _archiveRestoredAt,
            coveredSinceMs: paced && skipCovered ? _lossAtMs : 0,
            first: first);
    final wanted = plan(keys, kCatchUpFirst);
    final ordered = [
      ...wanted.first,
      for (final batch in wanted.batches) ...batch,
    ];
    final shown = [
      for (final k in ordered)
        if (visible.contains(k.toLowerCase())) k,
    ];
    final others = [
      for (final k in ordered)
        if (!visible.contains(k.toLowerCase())) k,
    ];
    _channelSweepBudget.take(shown.length, Duration.zero);
    final askedAt = DateTime.now().millisecondsSinceEpoch;
    final check = _archiveChanges(sync, others, askedAt);
    await _backfillChannelArchivesFor(shown, force: force, sinceSec: sinceSec);
    final (:same, :marks) = await check;
    if (stopped()) return;
    final head = kCatchUpFirst - shown.length;
    await runChannelCatchUp(
        plan(others.where((k) => !same.contains(k.toLowerCase())),
            head < 0 ? 0 : head),
        (batch) async {
      await _backfillChannelArchivesFor(batch, force: force, sinceSec: sinceSec);
      for (final k in batch) {
        final name = k.toLowerCase();
        final mark = marks[name];
        if (mark != null && (_archiveRestoredAt[name] ?? 0) >= askedAt) {
          sync.noteArchiveMark(name, mark);
        }
      }
    },
        stopped: stopped,
        pause: paced ? kCatchUpYield : Duration.zero,
        budget: _channelSweepBudget);
  }

  int _channelSweepRun = 0;

  final ChannelSweepBudget _channelSweepBudget = ChannelSweepBudget();

  Future<({Set<String> same, Map<String, ChannelArchiveMark> marks})>
      _archiveChanges(
          StorageSync sync, List<String> keys, int askedAt) async {
    try {
      final marks =
          await sync.channelLatest(keys).timeout(const Duration(seconds: 10));
      final same = await sync.channelsUnchanged(marks);
      if (same.isNotEmpty && !_retired && identical(_storageSync, sync)) {
        for (final name in same) {
          _archiveRestoredAt[name] = askedAt;
          _archiveFailedAt.remove(name);
        }
        _ref
            .read(appStateProvider.notifier)
            .setChannelArchiveAvailable(same, true);
      }
      return (same: same, marks: marks);
    } catch (_) {
      return (
        same: const <String>{},
        marks: const <String, ChannelArchiveMark>{}
      );
    }
  }

  final Map<String, int> _archiveRestoredAt = {};

  final Map<String, int> _archiveFailedAt = {};

  static const int _kArchiveSweepFailBackoffMs = 10 * 60 * 1000;

  int _lossAtMs = 0;

  Future<void> _afterPoolLive(void Function() run) async {
    final svc = _service;
    if (svc != null) await svc.whenPoolLive();
    if (_retired || _suspended) return;
    run();
  }

  /// Restores [keys] with bounded concurrency; [force] bypasses the per-channel 60s freshness window.
  Future<void> _backfillChannelArchivesFor(
    Iterable<String> keys, {
    bool force = false,
    int sinceSec = 0,
    void Function(NostrEvent event)? onRestored,
  }) async {
    final list = <String>{
      for (final k in keys)
        if (k.isNotEmpty) k,
    }.toList();
    if (list.isEmpty) return;
    var next = 0;
    Future<void> worker() async {
      while (next < list.length) {
        await _backfillChannelArchive(list[next++],
            force: force, sinceSec: sinceSec, onRestored: onRestored);
      }
    }

    final workerCount = _kChannelBackfillConcurrency < list.length
        ? _kChannelBackfillConcurrency
        : list.length;
    await Future.wait([for (var i = 0; i < workerCount; i++) worker()]);
  }

  /// Last discovery run (ms) for the ~30s throttle; reset to 0 on failure so the next attempt retries.
  int _lastActivityDiscoveryAt = 0;

  Future<void> _discoverChannelActivity() async {
    final sync = _storageSync;
    if (sync == null) return;
    if (_ref.read(settingsProvider).groupChatPMOnlyMode) return;
    final now = DateTime.now().millisecondsSinceEpoch;
    if (_lastActivityDiscoveryAt != 0 &&
        now - _lastActivityDiscoveryAt < 30000) {
      return;
    }
    _lastActivityDiscoveryAt = now;
    try {
      final app = _ref.read(appStateProvider.notifier);

      final known = <String>{...kCommonGeohashes};
      for (final c in _ref.read(appStateProvider).channels) {
        known.add(c.key);
      }
      for (final storageKey in _ref.read(appStateProvider).messages.keys) {
        if (storageKey.startsWith('#')) known.add(storageKey.substring(1));
      }

      // Failures already resolve to empty results.
      final results = await Future.wait([
        sync.channelActive(),
        sync.channelActiveNamed(),
        sync.channelActivity(known.toList()),
      ]);
      final geo = results[0];
      final named = results[1];
      final knownActivity = results[2];

      // Discovery buckets aren't spam-aware, so they never feed unread floors.
      app.applyChannelActivity(geo.activity, geo.last, geohash: true);
      app.applyChannelActivity(named.activity, named.last);
      app.applyChannelActivity(knownActivity.activity, knownActivity.last,
          seedUnread: true);
    } catch (_) {
      // Allow the next trigger to retry.
      _lastActivityDiscoveryAt = 0;
    }
  }

  /// Restores a persisted NIP-46 session as an identity and signer; null when absent or reconnect fails.
  Future<(Identity, EventSigner)?> _restoreNip46Signer(KeyValueStore kv) async {
    try {
      final svc = _ref.read(nip46ServiceProvider);
      // Reuse a socket the login modal just connected; re-restoring would open a second one.
      if (!(svc.isConnected && svc.pubkey.length == 64)) {
        final ok = await svc.restoreSession();
        if (!ok || svc.pubkey.length != 64) return null;
      }
      final pubkey = svc.pubkey;
      final nym = capNym(kv.getString(StorageKeys.customNick) ??
          kv.getString(StorageKeys.autoEphemeralNick) ??
          NymGenerator().generate(pubkey,
              style: kv.getString(StorageKeys.nickStyle) ?? 'fancy'));
      final identity = Identity(
        pubkey: pubkey,
        privkey: null,
        nym: nym,
        loginMethod: 'nip46',
      );
      return (
        identity,
        Nip46SignerAdapter(svc,
            expectedPubkey: pubkey, onMismatch: (_) => _signerMismatchNotice())
      );
    } catch (_) {
      return null;
    }
  }

  int _signerMismatchShownAt = 0;

  void _signerMismatchNotice() {
    final now = DateTime.now().millisecondsSinceEpoch;
    if (now - _signerMismatchShownAt < 5000) return;
    _signerMismatchShownAt = now;
    showToast(tr('Your remote signer signed with a different key than this '
        'identity, so nothing was sent. Switch the signer back to this '
        'identity\'s key or pick another identity.'));
  }

  Future<void> _dropReplacedSessionNym(KeyValueStore kv,
      {String? keep,
      String? live,
      Map<String, String>? unlockedSecrets}) async {
    await kv.remove(StorageKeys.autoEphemeralNick);
    await kv.remove(StorageKeys.customNick);
    String? replaced = live;
    try {
      final nsec = unlockedSecrets?[SecretKeys.sessionNsec] ??
          await SecureStore().get(SecretKeys.sessionNsec);
      if (nsec != null && nsec.startsWith('nsec1')) {
        replaced = keys.getPublicKeyHex(bech32.decodeNsec(nsec));
      }
    } catch (_) {}
    try {
      await SecureStore().remove(SecretKeys.sessionNsec);
    } catch (_) {}
    if (replaced == null || replaced == keep) return;
    await kv.remove('${ChatNavKeys.pinned}:$replaced');
    await kv.remove('${ChatNavKeys.pinnedPending}:$replaced');
    await _fsForget(replaced);
    if (_pqRootStoreUnreadable ||
        !_pqRootStore.byPubkey.containsKey(replaced)) {
      return;
    }
    await _writePqRootStore(_pqRootStore.without(replaced));
  }

  String? get _liveSessionPubkey {
    final identity = _identity;
    if (identity == null || identity.loginMethod != null) return null;
    return identity.pubkey;
  }

  Future<void> _repairCachedLoginName(KeyValueStore kv, String pubkey) async {
    final raw = kv.getString(StorageKeys.nostrLoginProfile);
    if (raw == null || raw.isEmpty) return;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map<String, dynamic>) return;
      final name = decoded['name'];
      if (name is! String) return;
      final own = withOwnNymSuffix(name, pubkey);
      if (own == name) return;
      await kv.setString(StorageKeys.nostrLoginProfile,
          jsonEncode(Map<String, dynamic>.of(decoded)..['name'] = own));
    } catch (_) {}
  }

  /// The cached login profile name for instant restore, or null.
  String? _cachedLoginProfileName(KeyValueStore kv) {
    final raw = kv.getString(StorageKeys.nostrLoginProfile);
    if (raw == null || raw.isEmpty) return null;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is Map<String, dynamic>) {
        final name = decoded['name'];
        if (name is String && name.isNotEmpty) return name;
      }
    } catch (_) {}
    return null;
  }

  /// Mirrors our resolved kind-0 name onto the live [Identity] and the instant-restore cache; no-op without a name.
  void _syncSelfNymFromProfile() {
    final identity = _identity;
    if (identity == null) return;
    final profile = _ref.read(appStateProvider).users[identity.pubkey]?.profile;
    // Name chain name → username → display_name, capped at 20 chars.
    var name = profile?.name;
    if (name == null || name.isEmpty) name = profile?.displayName;
    if (name == null || name.isEmpty) return;
    name = withOwnNymSuffix(capNym(name), identity.pubkey);
    final nym = getNymFromPubkey(name, identity.pubkey);
    if (identity.nym != nym) identity.nym = nym;
    if (_ref.read(appStateProvider).selfNym != nym) {
      _ref.read(appStateProvider.notifier).setIdentity(identity.pubkey, nym);
    }
    // Persist for instant restore; durable logins only.
    if (identity.loginMethod != null) {
      final kv = _ref.read(keyValueStoreProvider);
      unawaited(kv.setString(
        StorageKeys.nostrLoginProfile,
        jsonEncode({'name': name, 'avatar': profile?.picture}),
      ));
    }
  }

  // Sign out / disconnect.

  /// Tears down the live session without touching persisted state, [AppState] or `_started`; panic passes `flush: false`.
  Future<void> _teardownLiveSession({bool flush = true}) async {
    _sessionGen++;
    _clearCatchUpAlerts();
    notificationTaps.reset();
    if (flush) {
      try {
        _flushQueuedGroupReactions();
      } catch (_) {}
    }
    unawaited(_closeSendAs());
    _cancelLiveGapFollowUps();
    _flushTimer?.cancel();
    _chatToolsTimer?.cancel();
    _chatToolsTimer = null;
    // Drop buffered live events; they'd be re-fetched on the next connect.
    _liveInboundTimer?.cancel();
    _liveInboundTimer = null;
    _liveInboundBuffer.clear();
    _cancelGiftWrapInbound();
    _settingsSyncTimer?.cancel();
    _replayReadStateTimer?.cancel();
    _replayReadStateTimer = null;
    _vouchPublishTimer?.cancel();
    _vouchPublishTimer = null;
    _vouchExpansionTimer?.cancel();
    _vouchExpansionTimer = null;
    _trustPersistTimer?.cancel();
    _trustPersistTimer = null;
    final firstMsgDue = _firstMsgPersistTimer != null;
    _firstMsgPersistTimer?.cancel();
    _firstMsgPersistTimer = null;
    _lastVouchPublishAt = 0;
    // Release the hydration gate; the next [init] re-arms it.
    _settingsHydratedFallback?.cancel();
    _settingsHydratedFallback = null;
    if (!_settingsHydratedC.isCompleted) _settingsHydratedC.complete();
    _deletedIdsPersistTimer?.cancel();
    _deletedIdsPersistTimer = null;
    _pqKeysPersistTimer?.cancel();
    _pqKeysPersistTimer = null;
    _verifiedIdsChanged = false;
    _verifiedCheckpointTimer?.cancel();
    _verifiedCheckpointTimer = null;
    _verifiedDeltaCount = 0;
    NostrService.onVerifiedIdsChanged = null;
    NostrService.clearVerifiedIds();
    _pqAnnounceTimer?.cancel();
    _pqAnnounceTimer = null;
    // Flush pending persists before the handles they read are dropped.
    _flushDebouncedPersists();
    _ref.read(appStateProvider.notifier).onDeletedIdsChanged = null;
    _ref.read(appStateProvider.notifier).onBlobPointersPurged = null;
    _dmRetryTimer?.cancel();
    _dmRetryTimer = null;
    _pendingDms.clear();
    _sentPmBitchat.clear();
    _service?.onDmAccepted = null;
    for (final t in _sendOkTimers.values) {
      t.cancel();
    }
    _sendOkTimers.clear();
    _switchOutboxTimer?.cancel();
    _switchOutboxTimer = null;
    _carried.clear();
    _foreignOutbox = null;
    _profileBackfillTimer?.cancel();
    _profileBackfillTimer = null;
    _profileBackfillQueue.clear();
    _profileBackfillQueued.clear();
    _channelWindowPruneTimer?.cancel();
    _channelWindowPruneTimer = null;
    _flushScheduled = false;
    _dirtyChannelKeys.clear();
    _dirtyPmKeys.clear();
    _pendingCursorRecs.clear();
    _pollsDirty = false;
    _pollFetchedAt.clear();
    _pmCacheHydrated = false;
    _cacheHydrated = false;
    // Identity-scoped kind-0 cache must not leak into the next session.
    _cachedKind0Profile = null;
    _cachedKind0Ts = 0;
    _ownProfileMiss = null;
    _heldProfileSave = null;
    _kind0RefetchAt.clear();
    _kind0Refetch.clear();
    _lastMirroredOwnProfileId = null;
    if (_p2pSub != null) {
      _service?.pool.closeSubscription(_p2pSub!);
      _p2pSub = null;
    }
    if (flush) {
      try {
        await _flush();
      } catch (_) {}
      if (firstMsgDue) await _persistFirstMsg();
    }
    try {
      await _cache?.close();
    } catch (_) {}
    _cache = null;
    _ref.read(appStateProvider.notifier).setReactionDeltaTracking(false);
    try {
      await _service?.stop();
    } catch (_) {}
    cover.stop();
    _api?.dispose();
    _api = null;
    // Clear cached NIP-98 auth so the next identity never reuses it.
    Nip98Auth.clearAuthCache();

    _identity = null;
    _signer = null;
    _service = null;
    _ownSendOff?.call();
    _ownSendOff = null;
    _groups = null;
    _storageSync?.haltDeposits();
    _storageSync = null;
    _remotePanicTimer?.cancel();
    _remotePanicTimer = null;
    _resetPqRootState();
    _zapArchive?.dispose();
    _zapArchive = null;
    _lastOnlineTimer?.cancel();
    _lastOnlineTimer = null;
    _lastOnlineTrackingStarted = false;
    _keyResyncReplyMs.clear();
    _pendingGroupHistory.clear();
    _presenceGate.reset();
    _presenceTimestamps.clear();
    _presenceStatuses.clear();
    _stopGeoPresenceSend();
    _cancelTypingTimers();
    for (final t in _groupReactionTimers.values) {
      t.cancel();
    }
    _groupReactionTimers.clear();
    for (final h in _pmPieceHolds.values) {
      h.timer.cancel();
    }
    _pmPieceHolds.clear();
    _groupReactionQueue.clear();
    _closeAnonLanes();
    _clearChatActivities();
    _sentChannelReadReceipts.clear();
    _sentPmReadReceipts.clear();
    _reactionToggleTracker.clear();

    // The sync binding captured the old signer.
    final settings = _ref.read(settingsProvider.notifier);
    settings.onSyncedChange = null;
    settings.onPrefChanged = null;
    // These hooks captured the old identity.
    settings.activePubkey = null;
    settings.onLowDataModeChanged = null;
    settings.onGroupChatPMOnlyModeChanged = null;
    _mainGeohash = '';
    _columnGeohashes.clear();
    // The binding captured the old storage sync.
    _ref.read(appStateProvider.notifier).onViewOpened = null;
    _ref.read(appStateProvider.notifier).onPmMessageIngested = null;
    _ref.read(appStateProvider.notifier).onPMConversationAdded = null;
    _ref.read(appStateProvider.notifier).onGroupStoreChanged = null;
    _ref.read(appStateProvider.notifier).onGroupStorePersist = null;
    _ref.read(appStateProvider.notifier).onChannelReadMarked = null;
    _ref.read(appStateProvider.notifier).onViewEntering = null;
    _ref.read(appStateProvider.notifier).onNavReadMarked = null;
    _ref.read(appStateProvider.notifier).readMarkQuiet = null;
    _ref.read(appStateProvider.notifier).onQuietChannelRead = null;
    _chatNavTimer?.cancel();
    _chatNavTimer = null;
    // The ephemeral gift-wrap REQ captured the old service.
    _ownEph.close();
    // These bindings captured the old identity/service.
    final shop = _ref.read(shopControllerProvider.notifier);
    shop.onActiveItemsPublished = null;
    shop.giftEventPublisher = null;
    shop.onSystemMessage = null;
    // The ApiClient backing the bot ledger was disposed, so drop the service's request seam too.
    try {
      _ref.read(nymbotServiceProvider).setApiSocketRequest(null);
    } catch (_) {}
  }

  /// Switches the session to an imported nsec account without a restart; throws [FormatException] on a bad key.
  Future<void> loginWithNsec(String nsec,
      {String? pqRootCode, bool newKey = false}) async {
    final kv = _ref.read(keyValueStoreProvider);
    final identityService = IdentityService(
      kv: kv,
      secure: SecureStore(),
      secretWrite: _ref.read(identityVaultProvider).secretSet,
    );
    final candidate = normalizePrivkeyInput(nsec);
    if (candidate != null && candidate.length == 32) {
      final saved = _ref
          .read(accountsProvider)
          ?.savedElsewhere(keys.getPublicKeyHex(candidate));
      if (saved != null) throw AccountAlreadySaved(saved);
    }
    await _drainQueuedSettingsSave();
    // Throws on an invalid key so the modal shows its error.
    final loggedIn = await identityService.loginWithNsec(nsec);
    await RemotePanicPrefs.noteLogin(kv);
    await _dropReplacedSessionNym(kv,
        keep: loggedIn.pubkey, live: _liveSessionPubkey);

    await _teardownLiveSession();
    _started = false;
    if (newKey) {
      final generated = NymGenerator().generate(loggedIn.pubkey,
          style: kv.getString(StorageKeys.nickStyle) ?? 'fancy');
      await kv.setString(StorageKeys.nostrLoginProfile,
          jsonEncode({'name': generated, 'avatar': null}));
    }
    final root = pqRootCode == null ? null : pqRootFromCode(pqRootCode.trim());
    if (root != null) {
      if (newKey) {
        _pqRootForNewKey = (pubkey: loggedIn.pubkey, root: root);
      } else {
        _pqRootCandidate = root;
      }
    }
    await init();
    if (newKey) unawaited(_publishGeneratedNym());

    // Remount the boot gate so it sees the saved login.
    _ref.read(bootEpochProvider.notifier).state++;
  }

  @visibleForTesting
  Future<void> publishGeneratedNymForTest() => _publishGeneratedNym();

  Future<void> _publishGeneratedNym() async {
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null) return;
    final wire = stripPubkeySuffix(identity.nym);
    final profile = Map<String, dynamic>.of(_cachedKind0Profile ?? const {})
      ..['name'] = wire
      ..['display_name'] = wire;
    _cachedKind0Profile = Map<String, dynamic>.of(profile);
    final signed = await service.publishProfile(jsonEncode(profile));
    if (signed == null) return;
    _adoptSelfKind0(signed);
    _ref.read(appStateProvider.notifier).ingestEvent(signed);
    _syncSelfNymFromProfile();
    _mirrorOwnProfileToD1(signed);
  }

  /// Adopts a NIP-46 session the login modal just established by re-booting the controller onto it.
  Future<void> loginWithNip46() async {
    await _drainQueuedSettingsSave();
    final kv = _ref.read(keyValueStoreProvider);
    await RemotePanicPrefs.noteLogin(kv);
    await _dropReplacedSessionNym(kv,
        keep: kv.getString(StorageKeys.nostrLoginPubkey),
        live: _liveSessionPubkey);
    // Teardown leaves `nip46ServiceProvider` alone, so the live socket survives into the re-boot.
    await _teardownLiveSession();
    _started = false;
    await init();
    _ref.read(bootEpochProvider.notifier).state++;
  }

  /// Resets the running session to first-run after [PanicWipe] has shredded storage, then remounts the boot gate.
  Future<void> resetAfterPanic() async {
    // Don't flush: that would re-persist live state into the wiped cache.
    await _teardownLiveSession(flush: false);

    _started = false;

    // The PQ root dies with the identity (spec §5.3).
    _pqRoot = null;
    _pqRootLocked = false;
    try {
      await SecureStore().remove(SecretKeys.pqRoot);
      await SecureStore().remove(SecretKeys.fsChain);
    } catch (_) {}

    _ref.read(appStateProvider.notifier).reset();
    try {
      _ref.read(notificationHistoryProvider.notifier).clear();
    } catch (_) {}
    try {
      _ref.read(pendingSettingsTransfersProvider.notifier).clear();
    } catch (_) {}
    try {
      _ref.read(liveCustomEmojiProvider.notifier).clearAll();
    } catch (_) {}
    try {
      _ref.read(blockedEmojiPacksProvider.notifier).clear();
      _ref.read(emojiTagCoordsProvider.notifier).clear();
    } catch (_) {}

    // Final sweep for anything a straggling writer re-created after the wipe.
    try {
      await _ref.read(keyValueStoreProvider).clear();
    } catch (_) {}
    try {
      _ref.read(callHistoryProvider.notifier).forget();
      _ref.invalidate(callHistoryProvider);
    } catch (_) {}

    // Reset in-memory settings to defaults from the now-empty store.
    try {
      _ref.read(settingsProvider.notifier).resetToDefaults();
    } catch (_) {}

    // Re-enable persistence for the next session.
    PanicWipe.inProgress = false;

    _ref.read(bootEpochProvider.notifier).state++;
  }

  @visibleForTesting
  static PoolTransport Function()? debugPoolFactory;

  @visibleForTesting
  static CacheStore Function()? debugCacheFactory;

  @visibleForTesting
  static AttestService Function(KeyValueStore kv)? debugAttestFactory;

  AttestService _newAttest() {
    final kv = _ref.read(keyValueStoreProvider);
    return debugAttestFactory?.call(kv) ?? AttestService(kv: kv);
  }

  bool _suspended = false;
  bool _retired = false;

  bool get suspended => _suspended;

  int unreadTotal() {
    try {
      return _ref.read(appBadgeCountProvider);
    } catch (_) {
      return 0;
    }
  }

  Future<void> _drainQueuedSettingsSave(
      [Duration budget = const Duration(seconds: 3)]) async {
    final sync = _storageSync;
    if (_settingsSyncTimer == null || sync == null || !_settingsHydrated) {
      return;
    }
    _settingsSyncTimer?.cancel();
    _settingsSyncTimer = null;
    try {
      await _flushSettingsSync(sync).timeout(budget);
    } catch (_) {}
  }

  Future<void> suspendForAccountSwitch({
    bool persist = true,
    Duration drainBudget = const Duration(seconds: 3),
    String? targetId,
  }) async {
    if (_suspended) return;
    _suspended = true;
    _service?.holdForSwitch();
    try {
      await Future.wait([
        _ref.read(ecashProvider).close(),
        _ref.read(scrupleProvider).close(),
      ]).timeout(drainBudget);
    } catch (_) {}
    if (!persist) _storageSync?.haltDeposits();
    if (persist) {
      try {
        _flushQueuedGroupReactions();
      } catch (_) {}
      try {
        _persistMeshOutbox();
      } catch (_) {}
      final sync = _storageSync;
      if (sync != null) {
        try {
          await sync.flushDeposits().timeout(drainBudget);
        } catch (_) {}
      }
      await _drainQueuedSettingsSave(drainBudget);
      if (_replayReadStateTimer != null) {
        try {
          await _flushReplayReadState().timeout(drainBudget);
        } catch (_) {}
      }
      final deadline = DateTime.now().add(drainBudget);
      while ((_service?.unsentDmCount ?? 0) > 0 &&
          DateTime.now().isBefore(deadline)) {
        await Future<void>.delayed(const Duration(milliseconds: 100));
      }
      try {
        await _syncSwitchOutbox().timeout(drainBudget);
      } catch (_) {}
      try {
        await sync?.persistDepositsNow();
      } catch (_) {}
    }
    if (persist) {
      _flushTimer?.cancel();
      _flushScheduled = false;
      try {
        await _flush().timeout(drainBudget);
      } catch (_) {}
      try {
        await _saveVerifiedIdsIfChanged().timeout(drainBudget);
      } catch (_) {}
    }
    await _closeSendAs(
        settle: persist ? drainBudget : null,
        targetId: persist ? targetId : null);
    await _teardownLiveSession(flush: persist);
    _started = false;
    _retired = true;
  }

  Future<void> signOut() async {
    // Capture before teardown nulls the identity; the pubkey-scoped lightning address is removed below.
    final pubkey = _identity?.pubkey;

    await _drainQueuedSettingsSave();
    await _teardownLiveSession();
    _forgetLastKeyNotifications();

    // Remove the persisted login and per-identity caches the PWA's signOut clears.
    final kv = _ref.read(keyValueStoreProvider);
    for (final k in const [
      StorageKeys.autoEphemeral,
      StorageKeys.autoEphemeralNick,
      StorageKeys.autoEphemeralChannel,
      StorageKeys.lastView,
      StorageKeys.colorMode,
      StorageKeys.purchasesCache,
      StorageKeys.activeStyle,
      StorageKeys.activeFlair,
      StorageKeys.nostrLoginMethod,
      StorageKeys.nostrLoginPubkey,
      StorageKeys.nostrLoginNpub,
      StorageKeys.nostrLoginProfile,
      StorageKeys.nip46RemotePubkey,
      StorageKeys.bio,
      StorageKeys.lightningAddressGlobal,
      StorageKeys.avatarUrl,
      StorageKeys.bannerUrl,
      StorageKeys.customNick,
    ]) {
      await kv.remove(k);
    }
    if (pubkey != null && pubkey.isNotEmpty) {
      await kv.remove(StorageKeys.lightningAddressFor(pubkey));
      await EcashService.forget(pubkey);
      await ScrupleService.forget(pubkey);
      await WalletService.forget(pubkey);
    }
    // Clear session/dev/login secrets; the NIP-46 client secret is left to the keystore wipe.
    final secure = SecureStore();
    for (final s in SecretKeys.all) {
      try {
        await secure.remove(s);
      } catch (_) {}
    }
    _pqRoot = null;
    _pqRootLocked = false;

    _ref.read(appStateProvider.notifier).reset();
    try {
      _ref.read(notificationHistoryProvider.notifier).clear();
    } catch (_) {}
    try {
      _ref.read(pendingSettingsTransfersProvider.notifier).clear();
    } catch (_) {}
    try {
      _ref.read(liveCustomEmojiProvider.notifier).clearAll();
    } catch (_) {}
    try {
      _ref.read(blockedEmojiPacksProvider.notifier).clear();
      _ref.read(emojiTagCoordsProvider.notifier).clear();
    } catch (_) {}
    // Re-read settings so the setup screen doesn't keep the signed-out user's color mode.
    try {
      _ref.read(settingsProvider.notifier).reloadFromStore();
    } catch (_) {}
    // Rebuild the shop controller so a new identity doesn't inherit the old cosmetics.
    try {
      _ref.invalidate(shopControllerProvider);
    } catch (_) {}

    _started = false;

    // Bump the boot generation so a fresh BootGate remounts on setup.
    _ref.read(bootEpochProvider.notifier).state++;
  }

  MessagingSettings get _msgSettings {
    final s = _ref.read(settingsProvider);
    return MessagingSettings(
      dmForwardSecrecyEnabled: s.dmForwardSecrecyEnabled,
      dmTtlSeconds: s.dmTtlSeconds,
    );
  }

  // Inbound routing.

  /// Wall clock of the last [_flushLiveInbound].
  int _lastLiveFlushMs = 0;

  /// Minimum gap between live flushes so catch-up bursts don't saturate the UI thread; the size cap still flushes.
  static const int _kLiveInboundMinGapMs = 150;

  bool _channelBlocked(NostrEvent event) {
    final st = ChannelBlockStore.state;
    if (st.empty || isProxyMode) return false;
    return ChannelBlock.eventHit(st, event,
        self: _service?.selfPubkey ?? _identity?.pubkey,
        isBot: isVerifiedBot);
  }

  void _enqueueLiveEvent(NostrEvent event) {
    if (_channelBlocked(event)) return;
    _liveInboundBuffer.add(event);
    if (_liveInboundBuffer.length >= _kLiveInboundFlushCap) {
      _flushLiveInbound();
      return;
    }
    if (_liveInboundTimer != null) return;
    final since = DateTime.now().millisecondsSinceEpoch - _lastLiveFlushMs;
    final delayMs =
        since >= _kLiveInboundMinGapMs ? 0 : _kLiveInboundMinGapMs - since;
    _liveInboundTimer =
        Timer(Duration(milliseconds: delayMs), _flushLiveInbound);
  }

  /// Replays the buffer through [_onEvent] in one batch, preserving order and isolating each event's errors.
  void _flushLiveInbound() {
    _liveInboundTimer?.cancel();
    _liveInboundTimer = null;
    _lastLiveFlushMs = DateTime.now().millisecondsSinceEpoch;
    if (_liveInboundBuffer.isEmpty) return;
    final batch = List<NostrEvent>.of(_liveInboundBuffer);
    _liveInboundBuffer.clear();
    _ref.read(appStateProvider.notifier).runBatched(() {
      for (final event in batch) {
        try {
          _onEvent(event);
        } catch (_) {
          // Skip a single failed event; never abort the batch.
        }
      }
    });
  }

  void _wireBlobDrops(NostrService service) {
    final appState = _ref.read(appStateProvider.notifier);
    service.onEncryptedBlob = appState.noteDroppedBlobId;
    appState.onBlobPointersPurged = (keys) => keys.forEach(_markDirty);
  }

  void _wireSignerHooks(NostrService service) {
    service.onSignerCannotOpenBitchat = (_) => _noteSignerBitchatArrived();
  }

  String? _signerBitchatNoticeFor;

  void _noteSignerBitchatArrived() {
    final self = _identity?.pubkey;
    if (self == null || _signerBitchatNoticeFor == self) return;
    _signerBitchatNoticeFor = self;
    _emitSystemMessage(tr(
        "A Bitchat-format message arrived that this login can't open. Bitchat "
        'replies in location channels need your private key on this device; log '
        'in with your nsec here to read them.'));
  }

  final Set<String> _signerBitchatSendNoted = <String>{};

  void _noteSignerCannotReachBitchat(String self, String peer,
      {bool bitchatCopySent = false}) {
    if (isVerifiedBot(peer)) return;
    if (!_signerBitchatSendNoted
        .add('$self:$peer:${bitchatCopySent ? 'copy' : 'plain'}')) {
      return;
    }
    _ref.read(appStateProvider.notifier).addSystemMessage(
        bitchatCopySent
            ? tr("Sent. Bitchat versions before 2.1 can't read messages from "
                'a remote signer.')
            : tr('Sent as a standard PM only. If this person uses Bitchat, they '
                "can't read it: Bitchat needs your private key on this device, "
                "which a remote signer can't use."),
        storageKey: PmLogic.pmStorageKey(peer),
        id: bitchatCopySent ? 'sys-signer-bitchat-copy' : 'sys-signer-bitchat');
  }

  bool _acceptsNymOnly(NostrEvent event) {
    final state = _ref.read(appStateProvider);
    return acceptsNymOnlyEvent(event,
        selfPubkey: _service?.selfPubkey ?? _identity?.pubkey ?? '',
        friends: state.friends);
  }

  bool _typingPeerKnown(String pubkey) {
    final state = _ref.read(appStateProvider);
    return (state.view.kind == ViewKind.pm && state.view.id == pubkey) ||
        state.friends.contains(pubkey) ||
        kVerifiedBotPubkeys.contains(pubkey) ||
        appAttestRegistry.tierOf(pubkey) != null ||
        state.pmConversations.any((c) => c.pubkey == pubkey);
  }

  void _onEvent(NostrEvent event) {
    if (isBridgeBlockedEvent(event)) return;
    final appState = _ref.read(appStateProvider.notifier);
    if (appState.dropsEncryptedBlob(event)) return;
    if (!_acceptsNymOnly(event)) return;
    if (_localEchoIds.isNotEmpty) _localEchoIds.remove(event.id);
    if (event.kind == EventKind.appData) {
      // Kind 30078 is multiplexed by its `t` topic.
      final topic = event.tagValue('t');
      if (topic == AppDataTopic.vouches) {
        _ingestVouch(event);
      } else if (topic == AppDataTopic.postQuantum) {
        _ingestPqAnnouncement(event);
      } else if (topic == AppDataTopic.poll || topic == AppDataTopic.pollVote) {
        // Live polls/votes use the same store ingest as the D1 replay.
        appState.ingestEvent(event);
      } else {
        _ingestPresence(event);
      }
      return;
    }
    if (event.kind == EventKind.emojiPack) {
      _ingestEmojiPack(event);
      return;
    }
    if (event.kind == EventKind.userEmojiList) {
      _ingestUserEmojiList(event);
      return;
    }
    // Ephemeral channel typing from the active channel's sub.
    if (event.kind == EventKind.channelTyping) {
      _onChannelTypingEvent(event, appState);
      return;
    }
    if (event.kind == EventKind.geoPresence) {
      _onGeoPresence(event);
      return;
    }
    // Ephemeral channel read receipt from the active channel's sub.
    if (event.kind == EventKind.channelReceipt) {
      _onChannelReadReceipt(event);
      return;
    }
    // Public zap receipts; gift-wrapped private zaps arrive via `_onPrivateZap`.
    if (event.kind == EventKind.zapReceipt ||
        event.kind == EventKind.scrupleTip) {
      _onPublicZapReceipt(event, appState);
      return;
    }
    // A live kind-0 refreshes the D1 profile cache so we don't re-fetch it.
    if (event.kind == EventKind.profile) {
      _storageSync?.markProfileCached(event.pubkey);
    }
    final knownBefore = appState.isKnownEventId(event.id);
    appState.ingestEvent(event);
    // A self kind-0 also updates the live identity and the instant-restore cache.
    if (event.kind == EventKind.profile && event.pubkey == _identity?.pubkey) {
      // Keep the full self kind-0 so profile saves merge against the real profile.
      _adoptSelfKind0(event);
      _syncSelfNymFromProfile();
      // Re-mirror our own kind-0 to D1 so edits made in other clients reach D1 readers.
      _mirrorOwnProfileToD1(event);
    }
    final senderBlocked = event.pubkey != (_identity?.pubkey ?? '') &&
        _ref.read(appStateProvider).blockedUsers.contains(event.pubkey);
    // Kind-7 reactions to our messages notify and record; removals are skipped.
    if (event.kind == EventKind.reaction &&
        !senderBlocked &&
        !eventExpired(event)) {
      // Register NIP-30 emoji before routing so custom reactions resolve to images.
      if (event.tags.isNotEmpty &&
          !_ref
              .read(appStateProvider)
              .emojiSourceHidden(event.pubkey, '', '')) {
        _ref.read(liveCustomEmojiProvider.notifier).ingestEmojiTags(event.tags);
      }
      final removed = event
          .tagsNamed('action')
          .any((t) => t.length > 1 && t[1] == 'remove');
      // Unsupported `k` kinds, or a missing `k` on an unknown target, are other apps' reactions and must not notify.
      final kTag = event.tagValue('k');
      final foreignKind = kTag != null &&
          kTag != '20000' &&
          kTag != '23333' &&
          kTag != '1059' &&
          kTag != '14';
      final target = event.tagValue('e');
      final knownTarget = kTag != null ||
          (target != null &&
              _ref.read(appStateProvider.notifier).isKnownMessageId(target));
      if (!removed && !foreignKind && knownTarget) {
        // Resolve the reactor's profile so the reactors sheet shows their avatar.
        _maybeBackfillProfiles(event.pubkey);
        final author = event.tagValue('p');
        if (target != null && author != null) {
          _maybeNotifyReaction(
            messageId: target,
            reactorPubkey: event.pubkey,
            targetAuthorPubkey: author,
            emoji: event.content,
            tsSec: event.createdAt,
            eventId: event.id,
            stableId: true,
            route: event.pubkey,
            channelHint: _eventChannelTag(event),
          );
        }
      }
    }
    // Channel mention notifications run after ingest so the store is current.
    if (event.kind == EventKind.geoChannel ||
        event.kind == EventKind.namedChannel) {
      if (appState.isBitchatChannelControl(event)) return;
      // Register NIP-30 emoji so `:shortcode:` tokens render.
      final editOf = event.tagValue('edit') ?? '';
      final stored = _ref
          .read(appStateProvider.notifier)
          .messageById(editOf.isNotEmpty ? editOf : event.id);
      final emojiHidden = senderBlocked ||
          (editOf.isNotEmpty
              ? (ServerQuiet.hides(event.pubkey, event.id) ||
                  _ref.read(appStateProvider).emojiSourceHidden(
                      event.pubkey,
                      receivedNymBase(event.tagValue('n'), event.pubkey),
                      event.content,
                      id: editOf,
                      quoted: Message.quotedFromTags(event.tags),
                      people: botAskerOf(event),
                      msg: stored != null && stored.pubkey == event.pubkey
                          ? stored
                          : null))
              : (stored == null ||
                  _ref.read(appStateProvider).isMessageFiltered(stored)));
      if (event.tags.isNotEmpty && !emojiHidden) {
        _ref.read(liveCustomEmojiProvider.notifier).ingestEmojiTags(event.tags);
        _ref.read(mediaFallbacksProvider).ingestImetaTags(event.tags);
      } else if (event.tags.isNotEmpty &&
          stored != null &&
          stored.pubkey == event.pubkey &&
          !stored.isOwn) {
        _holdTags(stored, event.tags, EventMapper.channelKeyOf(event));
      }
      // Register inbound P2P file offers so the card's download works; our own are registered at share time.
      if (event.pubkey != (_identity?.pubkey ?? '') && !senderBlocked) {
        final offer = parseFileOfferTag(event.tags, event.pubkey);
        if (offer != null) {
          _ref.read(p2pServiceProvider).registerOffer(offer);
        }
      }
      if (!knownBefore) {
        if (!_sendAsIds.contains(event.id)) _maybeNotifyChannel(event);
        _maybeAwayReply(event);
      }

      if (isVerifiedBot(event.pubkey)) {
        final botChannelKey = EventMapper.channelKeyOf(event);
        if (botChannelKey != null) {
          final botRun = _botRunIdOf(event.tagValue('run'));
          _botRemoteRunEnd(botChannelKey, botRun);
          _botLocalRunLanded(botChannelKey, botRun);
          _paintBotThinking(botChannelKey);
        }
      }

      final channelSenderBlocked = senderBlocked;
      // Earned trust (two messages) and PoW-floor trust-graph observation.
      if (!channelSenderBlocked) _observeMessageTrust(event);

      // Hydrate the author's kind-0 from D1 if missing; batched.
      if (!channelSenderBlocked) _maybeBackfillProfiles(event.pubkey);

      // Send a read receipt for fresh, visible, non-own messages in the open channel.
      final self = _identity?.pubkey ?? '';
      final geohash = event.tagValue('g');
      final isGeo = geohash != null && geohash.isNotEmpty;
      // Raw wire key for the receipt's `g`/`d` tag.
      final wireKey = isGeo ? geohash : event.tagValue('d');
      final key = EventMapper.channelKeyOf(event);
      // Columns view uses the deck's seen gate; single view uses the active view.
      if (event.pubkey != self &&
          key != null &&
          wireKey != null &&
          wireKey.isNotEmpty &&
          _isChannelMessageId(event.id) &&
          !_isHistorical(event.createdAt) &&
          appState.isConversationSeen(key) &&
          _channelReceiptVisible(key, event.id)) {
        unawaited(sendChannelReadReceipt(event.id, event.pubkey, wireKey,
            isGeohash: isGeo));
      }
    }
  }

  /// Ingests a kind-30030 pack (at most 120 deduped emoji); newest wins per pubkey:identifier.
  void _ingestEmojiPack(NostrEvent e) {
    // Validate before dedup and the cap, so invalid tags never count and an all-invalid pack is dropped.
    final rxShortcode = RegExp(r'^[a-zA-Z0-9_]+$');
    final rxUrl = RegExp(r'^https?://', caseSensitive: false);
    final emojis = <({String shortcode, String url})>[];
    final seen = <String>{};
    for (final t in e.tags) {
      if (t.length >= 3 && t[0] == 'emoji') {
        final sc = t[1];
        final url = t[2];
        if (sc.isEmpty || url.isEmpty || seen.contains(sc)) continue;
        if (!rxShortcode.hasMatch(sc) || !rxUrl.hasMatch(url) || isAvifUrl(url)) {
          continue;
        }
        seen.add(sc);
        emojis.add((shortcode: sc, url: url));
        if (emojis.length >= 120) break;
      }
    }
    if (emojis.isEmpty) return;
    final identifier = e.tagValue('d') ?? '';
    final title = e.tagValue('title') ??
        (identifier.isNotEmpty ? identifier : 'Emoji pack');
    _ref.read(liveCustomEmojiProvider.notifier).storePack(
          CustomEmojiPack(
            pubkey: e.pubkey,
            identifier: identifier,
            title: title,
            createdAt: e.createdAt,
            emojis: emojis,
          ),
        );
  }

  /// Ingests our own kind-10030 pack list (newest wins) plus inline `emoji` tags.
  void _ingestUserEmojiList(NostrEvent e) {
    final self = _service?.selfPubkey ?? _identity?.pubkey;
    if (self != null && e.pubkey != self) return;
    final refs = <String>[];
    final inlineEmoji = <List<String>>[];
    for (final t in e.tags) {
      if (t.isEmpty) continue;
      if (t[0] == 'a' && t.length > 1 && t[1].startsWith('30030:')) {
        refs.add(t[1]);
      } else if (t[0] == 'emoji' && t.length >= 3) {
        inlineEmoji.add(t);
      }
    }
    _ref.read(liveCustomEmojiProvider.notifier).setUserPackRefs(
          refs,
          e.createdAt,
          inlineEmojiTags: inlineEmoji,
        );
  }

  // Inbound notifications.

  /// Whether [content] addresses us: an unquoted @-mention, or a quote reply to one of our messages.
  bool _refersToSelf(String content) {
    final identity = _identity;
    if (identity == null || content.isEmpty) return false;
    return contentMentionsSelf(
        content: content,
        nym: identity.nym,
        pubkey: identity.pubkey,
        known: nickKnownIn(_ref.read(usersProvider)));
  }

  /// Replayed backlog: older than 10s.
  bool _isHistorical(int createdAtSec) =>
      DateTime.now().millisecondsSinceEpoch - createdAtSec * 1000 > 10000;

  /// Whether an event at [tsMs] must be recorded silently; see [silentForAlert].
  bool _silentForAlert(
    int tsMs, {
    bool historical = false,
    int liveWindowMs = 10000,
  }) =>
      silentForAlert(
        tsMs: tsMs,
        nowMs: DateTime.now().millisecondsSinceEpoch,
        catchUpCutoffMs: _catchUpAlertCutoffMs,
        historical: historical,
        liveWindowMs: liveWindowMs,
      );

  bool get _notificationsEnabled =>
      _ref.read(settingsProvider).notificationsEnabled;
  bool get _notifyFriendsOnly =>
      _ref
          .read(keyValueStoreProvider)
          .getString(StorageKeys.notifyFriendsOnly) ==
      'true';
  bool get _groupNotifyMentionsOnly =>
      _ref
          .read(keyValueStoreProvider)
          .getString(StorageKeys.groupNotifyMentionsOnly) ==
      'true';

  /// When on, thread replies only notify for mentions or quote replies.
  bool get _threadNotifyMentionsOnly =>
      _ref
          .read(keyValueStoreProvider)
          .getString(StorageKeys.threadNotifyMentionsOnly) ==
      'true';

  bool _appInForeground = true;

  /// True only when [storageKey] is open and the app is foregrounded; a reply collapsed in a thread isn't visible.
  bool _isActiveView(String storageKey, {String? threadRoot}) {
    final app = _ref.read(appStateProvider);
    return NotifyView.sees(
      _notifyView(),
      NotifyEvent(
          key: storageKey,
          root: notifyRootFor(app, storageKey, threadRoot)),
    );
  }

  NotifyViewState _notifyView() {
    final app = _ref.read(appStateProvider);
    final key = app.view.storageKey;
    final open = appThreadsEnabled ? _ref.read(activeThreadProvider) : null;
    return NotifyViewState(
      focused: _appInForeground,
      keys: [if (key.isNotEmpty) key],
      thread: open != null && open.view.storageKey == key
          ? NotifyThread(key: key, root: open.rootId)
          : null,
    );
  }

  void _markOpenThreadSeen() {
    if (!_appInForeground) return;
    final t = _notifyView().thread;
    if (t == null || _anonLaneRef(t.root)) return;
    final open = _ref.read(activeThreadProvider);
    if (open != null && open.rootId == t.root) _markOpenThreadRead(open);
    if (t.key.startsWith('pm-') && isVerifiedBot(t.key.substring(3)) && _botQuietRef(t.root)) return;
    try {
      _ref.read(notificationHistoryProvider.notifier).markThreadSeen(t.key, t.root);
    } catch (_) {}
  }

  void _maybeNotifyChannel(NostrEvent e) {
    final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
    final isOwn = e.pubkey == self;
    final appState = _ref.read(appStateProvider);
    final isBlocked = appState.blockedUsers.contains(e.pubkey);
    final key = EventMapper.channelKeyOf(e);
    final mention = _refersToSelf(e.content);
    final threadRoot = EventMapper.threadRootFromTags(e.tags);
    // A thread-reply mention is hidden behind the reply row, so the active-view gate must not swallow it.
    final isActive = key != null && _isActiveView(key, threadRoot: threadRoot);
    final inThread = isThreadReplyMarker(threadRoot);
    final ownThread = key != null &&
        threadRootIsOwn(
            state: appState, storageKey: key, threadRoot: threadRoot);
    final joinedThread = key != null &&
        threadJoinedByMe(
            state: appState,
            storageKey: key,
            threadRoot: threadRoot,
            excludeId: e.id);
    // Historical mentions still record to history, silently.
    final record = shouldRecordNotification(
      kind: NotifyKind.channel,
      isOwn: isOwn,
      notificationsEnabled: _notificationsEnabled,
      isMention: mention,
      isFriend: appState.isFriend(e.pubkey),
      isBlocked: isBlocked,
      // The verified bot never notifies.
      isBot: isVerifiedBot(e.pubkey),
      isActiveView: isActive,
      friendsOnly: _notifyFriendsOnly,
      // Thread rules let replies to the user's own message reach the bell.
      isThreadReply: inThread,
      isOwnThreadRoot: ownThread,
      isOwnThreadReply: joinedThread,
      threadMentionsOnly: _threadNotifyMentionsOnly,
    );
    if (!record) return;
    var quoted = Message.quotedFromTags(e.tags);
    var shown = e.content;
    if (key != null) {
      if (ContentFilter.channelHidden(appState.contentFilter(), key)) return;
      final stored = _storedMessage(appState, key, e.id);
      if (stored == null || appState.isMessageFiltered(stored)) return;
      quoted = stored.quoted;
      shown = stored.content;
    }
    // A channel mention routes to the channel, labeled `in #<key>`.
    final channelRoute =
        key != null ? (key.startsWith('#') ? key.substring(1) : key) : '';
    final notifTsMs = EventMapper.effectiveMsOf(e);
    _dispatchNotification(
      title: _nymDisplayFor(e.pubkey),
      // Quote replies lead with the quoted message; show the reply itself.
      body: notificationBodyFor(shown),
      senderPubkey: e.pubkey,
      isFriend: appState.isFriend(e.pubkey),
      isMention: mention,
      historyType: channelRoute.isNotEmpty ? 'channel' : 'mention',
      route: channelRoute.isNotEmpty ? channelRoute : e.pubkey,
      eventId: e.id,
      stableId: true,
      // Use the mapper's clamped time so future-dated events don't pin to the top or alert as live.
      tsMs: notifTsMs,
      // Thread replies name the thread as well as the channel.
      contextLabel: key == null
          ? null
          : (inThread
              ? tr('in a thread in {key}', {'key': key})
              : tr('in {key}', {'key': key})),
      threadRoot: inThread ? threadRoot : null,
      // `_silentForAlert` is the whole live-arrival rule; don't OR in `_isHistorical`, which silenced catch-up mentions.
      silent: _silentForAlert(notifTsMs),
      quoted: quoted,
    );
  }

  Message? _storedMessage(AppState s, String key, String id) {
    final list = s.messages[key];
    if (list == null || id.isEmpty) return null;
    for (var i = list.length - 1; i >= 0; i--) {
      if (list[i].id == id) return list[i];
    }
    return null;
  }

  static final RegExp _pubkeyRouteRe = RegExp(r'^[0-9a-f]{64}$', caseSensitive: false);

  String _entryChannel(String type, String? route) {
    final r = route ?? '';
    if (type == 'channel' || type == 'geohash') return r;
    if (type == 'mention' && !_pubkeyRouteRe.hasMatch(r)) return r;
    return '';
  }

  bool _notificationEntryHidden(NotificationEntry e) {
    final st = _ref.read(appStateProvider);
    final sender = e.senderPubkey ?? '';
    return ContentFilter.entryHidden(
      st.contentFilter(friendsOnly: _notifyFriendsOnly),
      CfEntry(
        sender: sender,
        nym: sender.isEmpty ? '' : _nymDisplayFor(sender),
        body: e.body,
        channel: (e.channel != null && e.channel!.isNotEmpty)
            ? e.channel!
            : _entryChannel(e.type, e.route),
        subject: e.subject ?? '',
        quoted: e.quoted,
      ),
    );
  }

  /// PM/group notification: always recorded to history; only the loud alert depends on age.
  void _maybeNotifyMessage(Message m,
      {required bool isGroup, int? alertCutoffMs}) {
    final appState = _ref.read(appStateProvider);
    if (m.slowHeld) return;
    if (!m.isOwn && appState.isMessageFiltered(m)) return;
    final mention = _refersToSelf(m.content) ||
        (isGroup && _ref.read(groupToolsProvider).mentionsAll(m));
    final key = m.conversationKey ??
        (isGroup
            ? GroupLogic.groupStorageKey(m.groupId ?? '')
            : (m.conversationPubkey != null
                ? PmLogic.pmStorageKey(m.conversationPubkey!)
                : ''));
    final inThread = isThreadReplyMarker(m.threadRoot);
    final ownThread = threadRootIsOwn(
        state: appState, storageKey: key, threadRoot: m.threadRoot);
    final joinedThread = threadJoinedByMe(
        state: appState,
        storageKey: key,
        threadRoot: m.threadRoot,
        excludeId: m.id);
    // Not age-gated, since gift-wrapped messages always carry an old `created_at`.
    final record = shouldRecordNotification(
      kind: isGroup ? NotifyKind.group : NotifyKind.pm,
      isOwn: m.isOwn,
      notificationsEnabled: _notificationsEnabled,
      isMention: mention,
      isFriend: appState.isFriend(m.pubkey),
      isBlocked: appState.blockedUsers.contains(m.pubkey),
      // A verified-bot sender is fully silent.
      isBot: m.isBot || isVerifiedBot(m.pubkey),
      isActiveView: _isActiveView(key, threadRoot: m.threadRoot),
      friendsOnly: _notifyFriendsOnly,
      groupMentionsOnly: _groupNotifyMentionsOnly,
      // Group threads use thread rules; PM threads stay exempt since every 1:1 message is addressed to the user.
      isThreadReply: inThread,
      isOwnThreadRoot: ownThread,
      isOwnThreadReply: joinedThread,
      threadMentionsOnly: _threadNotifyMentionsOnly,
    );
    if (!record) return;
    // Loud alert only when fresh; a background catch-up is handled inside [_silentForAlert].
    final treatAsHistorical = alertCutoffMs != null
        ? silentForAlert(
            tsMs: m.timestamp,
            nowMs: DateTime.now().millisecondsSinceEpoch,
            catchUpCutoffMs: alertCutoffMs,
          )
        : _silentForAlert(
            m.timestamp,
            historical: m.isHistorical,
            liveWindowMs: 30000,
          );
    final alert = NotifyView.alertId(x: m.nymMessageId, id: m.id);
    _dispatchNotification(
      // Title is the bare author; the group name goes in the context label.
      title: m.author,
      body: notificationBodyFor(m.content),
      senderPubkey: m.pubkey,
      isFriend: appState.isFriend(m.pubkey),
      isMention: mention,
      isGroup: isGroup,
      historyType: isGroup ? 'group' : 'pm',
      route: isGroup ? (m.groupId ?? '') : m.pubkey,
      eventId: alert.eventId,
      stableId: alert.stable,
      tsMs: m.timestamp,
      contextLabel: _messageContextLabel(
          isGroup: isGroup, inThread: inThread, groupId: m.groupId),
      threadRoot: inThread ? m.threadRoot : null,
      silent: treatAsHistorical,
      quoted: m.quoted,
    );
  }

  /// Bell footer label: `in <GroupName>` for groups, null for PMs; thread replies say so.
  String? _messageContextLabel({
    required bool isGroup,
    required bool inThread,
    required String? groupId,
  }) {
    if (isGroup) {
      final name = _groupNameFor(groupId);
      return inThread
          ? tr('in a thread in {name}', {'name': name})
          : tr('in {name}', {'name': name});
    }
    return inThread ? tr('Private message thread') : null;
  }

  /// Falls back to "Group".
  String _groupNameFor(String? groupId) {
    if (groupId == null) return tr('Group');
    final g = _ref.read(appStateProvider.notifier).groupById(groupId);
    return g == null ? tr('Group') : _ref.read(appStateProvider).groupLabel(g);
  }

  final Map<String, CfEntry> _trayInfo = <String, CfEntry>{};
  final Set<String> _trayCleared = <String>{};
  bool _trayClearQueued = false;
  bool _ownerGone = false;

  @visibleForTesting
  Future<void> Function(String conversationKey) cancelTrayNotification =
      (key) => NotificationService().cancelConversation(key);

  @visibleForTesting
  Iterable<String> get trayKeys => _trayInfo.keys;

  void _scheduleHiddenTrayClear() {
    if (_trayClearQueued) return;
    _trayClearQueued = true;
    scheduleMicrotask(() {
      _trayClearQueued = false;
      if (_ownerGone) return;
      clearHiddenTray();
    });
  }

  @visibleForTesting
  void clearHiddenTray() {
    final ctx = _ref
        .read(appStateProvider)
        .contentFilter(friendsOnly: _notifyFriendsOnly);
    final gone = <String>{
      for (final e in _trayInfo.entries)
        if (ContentFilter.entryHidden(ctx, e.value)) e.key,
    };
    final posted = _trayPostedRefs();
    final hidden = NotificationHistoryNotifier.hiddenEntry;
    final entries = _ref.read(notificationHistoryProvider).entries;
    if (hidden != null) {
      final newest = <String, NotificationEntry>{};
      for (final e in entries) {
        final key = notificationConversationKey(
            historyType: e.type, route: e.route ?? e.senderPubkey ?? '');
        if (key.isEmpty ||
            posted.containsKey(key) ||
            _trayInfo.containsKey(key) ||
            _trayCleared.contains(key)) {
          continue;
        }
        final cur = newest[key];
        if (cur == null || e.ts >= cur.ts) newest[key] = e;
      }
      newest.forEach((key, e) {
        if (hidden(e)) gone.add(key);
      });
    }
    if (posted.isNotEmpty) {
      posted.forEach((key, ref) {
        if (_trayInfo.containsKey(key) || _trayCleared.contains(key)) return;
        final entry = _trayPostedEntry(entries, ref);
        if (entry != null) {
          if (hidden != null && hidden(entry)) gone.add(key);
          return;
        }
        final sender = ref.sender;
        if (ContentFilter.entryHidden(
            ctx,
            CfEntry(
              sender: sender,
              nym: sender.isEmpty ? '' : _nymDisplayFor(sender),
              body: '',
              channel: _entryChannel(ref.type, ref.route),
            ))) {
          gone.add(key);
        }
      });
    }
    for (final key in gone) {
      _trayInfo.remove(key);
      _trayCleared.add(key);
      unawaited(cancelTrayNotification(key));
    }
    if (gone.any(posted.containsKey)) {
      posted.removeWhere((k, _) => gone.contains(k));
      _saveTrayPosted();
    }
  }

  static const String _trayPostedKey = 'nym_tray_posted';

  Map<String, _TrayPost>? _trayPosted;

  Map<String, _TrayPost> _trayPostedRefs() {
    final cached = _trayPosted;
    if (cached != null) return cached;
    final out = <String, _TrayPost>{};
    try {
      final raw = _ref.read(keyValueStoreProvider).getString(_trayPostedKey);
      final decoded = raw == null || raw.isEmpty ? null : jsonDecode(raw);
      if (decoded is Map) {
        decoded.forEach((k, v) {
          final p = _TrayPost.fromJson(v);
          if (k is String && p != null) out[k] = p;
        });
      }
    } catch (_) {}
    return _trayPosted = out;
  }

  void _saveTrayPosted() {
    final m = _trayPosted;
    if (m == null) return;
    try {
      unawaited(_ref.read(keyValueStoreProvider).setString(_trayPostedKey,
          jsonEncode({for (final e in m.entries) e.key: e.value.toJson()})));
    } catch (_) {}
  }

  void _rememberTrayPost(String key, _TrayPost post) {
    final m = _trayPostedRefs();
    m.remove(key);
    m[key] = post;
    while (m.length > 200) {
      m.remove(m.keys.first);
    }
    _saveTrayPosted();
  }

  NotificationEntry? _trayPostedEntry(
      List<NotificationEntry> entries, _TrayPost ref) {
    NotificationEntry? best;
    var bestGap = 2001;
    for (final e in entries) {
      if (e.type != ref.type ||
          (e.senderPubkey ?? '') != ref.sender ||
          (e.route ?? e.senderPubkey ?? '') != ref.route) {
        continue;
      }
      if (ref.eventId.isNotEmpty && e.eventId == ref.eventId) return e;
      final gap = (e.ts - ref.ts).abs();
      if (gap < bestGap) {
        best = e;
        bestGap = gap;
      }
    }
    return best;
  }

  /// Records into the bell history and, unless [silent], fires sound and popup.
  void _dispatchNotification({
    required String title,
    required String body,
    required String senderPubkey,
    required bool isFriend,
    required bool isMention,
    bool isGroup = false,
    String historyType = 'pm',
    String? route,
    String? eventId,
    int? tsMs,
    String? contextLabel,
    String? threadRoot,
    bool silent = false,
    String? toastKind,
    String? source,
    bool stableId = false,
    String? subject,
    bool banner = true,
    List<String> quoted = const <String>[],
  }) {
    final tapRoute = route ?? senderPubkey;
    // One OS notification per conversation, keyed like the bell routes.
    final conversationKey = notificationConversationKey(
      historyType: historyType,
      route: tapRoute,
    );
    final kind = notificationKindFor(historyType);
    // The verified bot never notifies; must precede the loud path.
    if (isVerifiedBot(senderPubkey)) return;
    // Blocked users are gated centrally so every caller, including mesh, is covered.
    final blockState = _ref.read(appStateProvider);
    final isBlocked = senderPubkey.isNotEmpty &&
        blockState.blockedUsers.contains(senderPubkey);
    if (isBlocked) return;
    final cleanBody =
        blockState.stripBlockedQuotes(_stripHiddenEmoji(body), quoted);
    final sourceRef = _notifySource(source);
    final directChannel = _entryChannel(historyType, route);
    final entryChannel = directChannel.isNotEmpty
        ? directChannel
        : (sourceRef != null && sourceRef.type == 'channel'
            ? sourceRef.route
            : '');
    if (ContentFilter.entryHidden(
      blockState.contentFilter(),
      CfEntry(
        sender: senderPubkey,
        nym: senderPubkey.isEmpty ? '' : _nymDisplayFor(senderPubkey),
        body: body,
        channel: entryChannel,
        subject: subject ?? '',
        quoted: quoted,
      ),
    )) {
      return;
    }
    // Friends-only blocks both alert and history for non-friends.
    if (_notifyFriendsOnly && senderPubkey.isNotEmpty && !isFriend) return;
    // Silent replays older than 24h are dropped; the loud path only sees live events.
    if (silent && tsMs != null) {
      final cutoff24hMs =
          DateTime.now().millisecondsSinceEpoch - 24 * 60 * 60 * 1000;
      if (tsMs < cutoff24hMs) return;
    }
    var shownTitle = title;
    var shownBody = NymFormat.stripForPreview(cleanBody);
    var shownLabel = contextLabel;
    var lockedChat = false;
    try {
      final lock = _ref.read(chatLockProvider);
      final src = _notifySource(source);
      lockedChat =
          lock.notificationIsLocked(historyType, tapRoute, senderPubkey) ||
              (src != null &&
                  lock.notificationIsLocked(src.type, src.route, src.sender));
      if (lockedChat) {
        final r = lock.redact(title, shownBody, true);
        shownTitle = r.title;
        shownBody = r.body;
        shownLabel = null;
      }
    } catch (_) {}
    final payload = encodeNotificationPayload(
      type: historyType,
      route: tapRoute,
      senderPubkey: senderPubkey,
      threadRoot: threadRoot,
      source: !lockedChat
          ? source
          : ((source ?? '').isEmpty ? null : kLockedNotificationSource),
    );
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    final recordTs = tsMs == null || tsMs > nowMs ? nowMs : tsMs;
    var landsRead = false;
    try {
      landsRead = _ref.read(notificationHistoryProvider.notifier).landsViewed(
            type: historyType,
            title: shownTitle,
            body: shownBody,
            route: route ?? senderPubkey,
            ts: tsMs,
            eventId: eventId,
            senderPubkey: senderPubkey,
            threadRoot: threadRoot,
            live: !silent,
          );
    } catch (_) {}
    EventToastEvent toastEvent(bool backlog) => _eventToastFor(
          historyType: historyType,
          toastKind: toastKind,
          route: tapRoute,
          senderPubkey: senderPubkey,
          title: title,
          body: shownBody,
          isMention: isMention,
          threadRoot: threadRoot,
          eventId: eventId,
          locked: lockedChat,
          backlog: backlog,
          source: source,
        );
    if (!silent && !landsRead) {
      final preview = _eventToastContent(
        historyType: historyType,
        toastKind: toastKind,
        route: tapRoute,
        senderPubkey: senderPubkey,
        title: title,
        body: shownBody,
        isMention: isMention,
        threadRoot: threadRoot,
        locked: lockedChat,
        source: source,
        eventId: eventId,
      );
      NotifyContext contextFor({bool presentWhileOpen = true}) => NotifyContext(
        senderPubkey: senderPubkey,
        isFriend: isFriend,
        isMention: isMention,
        isGroup: isGroup,
        isThreadReply: threadRoot != null && threadRoot.isNotEmpty,
        isBlocked: isBlocked,
        payload: payload,
        conversationKey: conversationKey,
        kind: kind,
        isBot: isVerifiedBot(senderPubkey),
        eventId: eventId,
        timestampMs: tsMs,
        presentWhileOpen: presentWhileOpen,
        preview: preview,
        stableId: stableId,
        alertScope: NotifyView.alertScope(
            historyType == 'message' ? '' : historyType,
            tapRoute,
            senderPubkey),
      );
      final notifyContext = contextFor();
      final svc = _ref.read(notificationsServiceProvider);
      EventToastDecision? toast;
      if (_ref.read(settingsProvider).notificationsEnabled &&
          !body.contains('10 recent messages:') &&
          !svc.alreadyAlerted(
              title: shownTitle,
              body: shownBody,
              context: notifyContext,
              exactOnly: lockedChat)) {
        toast = EventToastCenter.instance.consider(toastEvent(false));
      }
      if (toast?.system ?? true) {
        _trayInfo.remove(conversationKey);
        _trayCleared.remove(conversationKey);
        _trayInfo[conversationKey] = CfEntry(
          sender: senderPubkey,
          nym: senderPubkey.isEmpty ? '' : _nymDisplayFor(senderPubkey),
          body: body,
          channel: entryChannel,
          subject: subject ?? '',
          quoted: quoted,
        );
        if (_trayInfo.length > 200) _trayInfo.remove(_trayInfo.keys.first);
        _rememberTrayPost(
            conversationKey,
            _TrayPost(
              type: historyType,
              route: route ?? senderPubkey,
              sender: senderPubkey,
              eventId: eventId ?? '',
              ts: recordTs,
            ));
        unawaited(svc.notify(
          title: shownTitle,
          body: shownBody,
          notifyFriendsOnly: _notifyFriendsOnly,
          groupNotifyMentionsOnly: _groupNotifyMentionsOnly,
          threadNotifyMentionsOnly: _threadNotifyMentionsOnly,
          context: contextFor(
              presentWhileOpen: toast == null ||
                  EventToasts.systemWhileOpen(
                      EventToastCenter.instance.settings, toast.category)),
        ));
      }
    }
    final backlogId = silent ? (eventId ?? '') : '';
    final history = _ref.read(notificationHistoryProvider.notifier);
    final backlogNew = backlogId.isNotEmpty &&
        !history.entriesForAlertDedup.any((e) => e.eventId == backlogId);
    try {
      _ref.read(notificationHistoryProvider.notifier).record(
            type: historyType,
            title: shownTitle,
            body: shownBody,
            route: route ?? senderPubkey,
            ts: recordTs,
            eventId: eventId,
            senderPubkey: senderPubkey,
            contextLabel: shownLabel,
            threadRoot: threadRoot,
            exactOnly: lockedChat,
            live: !silent,
            stableId: stableId,
            subject: subject,
            channel: entryChannel.isEmpty ? null : entryChannel,
            quoted: quoted,
            source: sourceRef == null ? null : source,
          );
    } catch (_) {
      // History store may be unavailable in teardown; alerting still happened.
    }
    if (backlogNew &&
        banner &&
        _ref.read(settingsProvider).notificationsEnabled &&
        history.entriesForAlertDedup
            .any((e) => e.eventId == backlogId && !e.viewed)) {
      EventToastCenter.instance.consider(toastEvent(true));
    }
  }

  bool get appInForeground => _appInForeground;

  List<String> Function()? toastColumnKeys;

  bool toastSees(String type, String route, String threadRoot) {
    final key = NotifyView.storageKeyFor(type, route);
    final base = _notifyView();
    final cols = toastColumnKeys?.call();
    final view = cols == null
        ? base
        : NotifyViewState(
            focused: base.focused,
            keys: [...base.keys, ...cols],
            thread: base.thread,
            threads: [
              if (appThreadsEnabled)
                for (final e in _ref.read(columnThreadsProvider).entries)
                  if (cols.contains(e.key))
                    NotifyThread(key: e.key, root: e.value.rootId),
            ]);
    return NotifyView.sees(
      view,
      NotifyEvent(
          key: key,
          root: notifyRootFor(_ref.read(appStateProvider), key, threadRoot)),
    );
  }

  @visibleForTesting
  void debugDispatchNotification({
    required String title,
    required String body,
    required String senderPubkey,
    bool isMention = false,
    bool isGroup = false,
    String historyType = 'pm',
    String? route,
    String? eventId,
    int? tsMs,
    String? threadRoot,
    bool silent = false,
    String? toastKind,
    bool stableId = true,
    String? source,
    String? subject,
  }) =>
      _dispatchNotification(
        source: source,
        subject: subject,
        title: title,
        body: body,
        senderPubkey: senderPubkey,
        isFriend: false,
        isMention: isMention,
        isGroup: isGroup,
        historyType: historyType,
        route: route,
        eventId: eventId,
        tsMs: tsMs,
        threadRoot: threadRoot,
        silent: silent,
        toastKind: toastKind,
        stableId: stableId && eventId != null,
      );

  @visibleForTesting
  void debugNotifyReaction({
    required String messageId,
    required String reactorPubkey,
    required String emoji,
    String? eventId,
    String? route,
    String? channelHint,
  }) =>
      _maybeNotifyReaction(
        messageId: messageId,
        reactorPubkey: reactorPubkey,
        targetAuthorPubkey: eventToastIdentity,
        emoji: emoji,
        tsSec: DateTime.now().millisecondsSinceEpoch ~/ 1000,
        eventId: eventId,
        stableId: eventId != null,
        route: route,
        channelHint: channelHint,
      );

  @visibleForTesting
  void debugNotifyProfileZap(NostrEvent event) {
    _zapProviderPubkeys.putIfAbsent(eventToastIdentity, () => null);
    _maybeNotifyProfileZap(event);
  }

  @visibleForTesting
  void debugOnPrivateReaction(Map<String, dynamic> rumor) =>
      _onPrivateReaction(rumor, _ref.read(appStateProvider.notifier), 'w');

  @visibleForTesting
  void debugNotifyMessageZap({
    required String messageId,
    required String zapperPubkey,
    required int amountSats,
    String? eventId,
    String? channelHint,
  }) =>
      _maybeNotifyZapToMessage(
        messageId: messageId,
        amountSats: amountSats,
        zapperPubkey: zapperPubkey,
        tsSec: DateTime.now().millisecondsSinceEpoch ~/ 1000,
        eventId: eventId,
        stableId: eventId != null,
        channelHint: channelHint,
      );

  @visibleForTesting
  set debugAppInForeground(bool v) => _appInForeground = v;

  String get eventToastIdentity =>
      _service?.selfPubkey ?? _identity?.pubkey ?? '';

  static final RegExp _everyoneRe =
      RegExp(r'(^|[^\w@])@(everyone|here)\b', caseSensitive: false);

  static const List<String> _onceLabels = [
    'View-once photo',
    'View-once video',
    'View-once voice message',
  ];

  EventToastEvent _eventToastFor({
    required String historyType,
    required String? toastKind,
    required String route,
    required String senderPubkey,
    required String title,
    required String body,
    required bool isMention,
    required String? threadRoot,
    required String? eventId,
    required bool locked,
    required bool backlog,
    String? source,
  }) {
    final target = EventToastTarget(
      type: historyType,
      route: route,
      senderPubkey: senderPubkey,
      threadRoot: threadRoot ?? '',
      eventId: eventId ?? '',
      source: _notifySource(source) == null ? '' : source!,
    );
    final token = EventToastCenter.instance.register(target);
    return _eventToastContent(
      historyType: historyType,
      toastKind: toastKind,
      route: route,
      senderPubkey: senderPubkey,
      title: title,
      body: body,
      isMention: isMention,
      threadRoot: threadRoot,
      locked: locked,
      source: source,
      eventId: eventId,
    ).copyWith(
      backlog: backlog,
      identity: eventToastIdentity,
      eventId: token,
      seen: EventToastCenter.instance.sees(target),
    );
  }

  ({String type, String route, String sender})? _notifySource(String? key) {
    final k = key ?? '';
    if (k.startsWith('group-') && k.length > 6) {
      return (type: 'group', route: k.substring(6), sender: '');
    }
    if (k.startsWith('pm-') && k.length > 3) {
      final peer = k.substring(3);
      return (type: 'pm', route: peer, sender: peer);
    }
    if (k.startsWith('#') && k.length > 1) {
      return (type: 'channel', route: k.substring(1), sender: '');
    }
    return null;
  }

  EventToastEvent _eventToastContent({
    required String historyType,
    required String? toastKind,
    required String route,
    required String senderPubkey,
    required String title,
    required String body,
    required bool isMention,
    required String? threadRoot,
    required bool locked,
    String? source,
    String? eventId,
  }) {
    final kind = toastKind ??
        switch (historyType) {
          'pm' => 'pm',
          'group' => 'group',
          'channel' || 'geohash' || 'mention' => 'channel',
          'reaction' => 'reaction',
          'call' => 'invite',
          _ => 'pm',
        };
    final thread = threadRoot != null && threadRoot.isNotEmpty;
    final src = historyType == 'reaction' ? _notifySource(source) : null;
    final chat = src != null
        ? switch (src.type) {
            'channel' => '#${src.route}',
            'group' => _groupNameFor(src.route),
            _ => '',
          }
        : switch (historyType) {
            'channel' || 'geohash' => route.isEmpty ? '' : '#$route',
            'group' => _groupNameFor(route),
            _ => '',
          };
    final trimmed = body.trim();
    final viewOnce = _onceLabels
        .any((l) => trimmed.startsWith(l) || trimmed.startsWith(tr(l)));
    return EventToastEvent(
      kind: kind,
      key: src == null
          ? notifGroupKey(historyType, route, senderPubkey)
          : notifGroupKey(src.type, src.route, src.sender),
      sender: locked
          ? ''
          : (senderPubkey.isNotEmpty
              ? _nymDisplayFor(senderPubkey)
              : EventToasts.systemTitle(
                  title,
                  EventToastPrefs(
                      hidePreviews:
                          _ref.read(settingsProvider).hidePreviews),
                  topic: EventToasts.topicOf(eventId),
                  tr: (s, [p]) => EventToasts.fill(tr(s), p))),
      chat: locked ? '' : chat,
      body: locked ? '' : body,
      mention: kind == 'channel' ? (!thread || isMention) : isMention,
      everyone: !locked && kind == 'group' && _everyoneRe.hasMatch(body),
      thread: thread,
      locked: locked,
      viewOnce: !locked && viewOnce,
    );
  }

  final NostrCarrierGate _meshCarrierGate = NostrCarrierGate();

  /// Handles a signed event carried over the mesh, verifying it first; [publish] relays it for a mesh-only peer.
  Future<void> handleMeshCarriedEvent({
    required Map<String, dynamic> event,
    required String geohash,
    required bool publish,
    String depositor = '',
  }) async {
    final service = _service;
    if (service == null) return;
    NostrEvent parsed;
    try {
      parsed = NostrEvent.fromJson(event);
    } catch (_) {
      return;
    }
    if (isBridgeBlockedEvent(parsed)) return;
    if (isEncryptedBlobChannelEvent(parsed)) {
      if (parsed.id.isNotEmpty && parsed.computeId() == parsed.id) {
        _ref.read(appStateProvider.notifier).noteDroppedBlobId(parsed.id);
      }
      return;
    }
    if (!await service.verifyEvent(parsed)) {
      debugPrint('[mesh] carried event failed verification — dropped');
      return;
    }
    if (publish) {
      if (!_meshCarrierGate.allows(geohash, event, depositor)) {
        debugPrint('[mesh] carried event not published (kind, cell, age or rate)');
        return;
      }
      await service.pool.publish(parsed);
      return;
    }
    // Ingest like an event from our own socket.
    if (parsed.kind == EventKind.geoChannel ||
        parsed.kind == EventKind.namedChannel) {
      if (_channelBlocked(parsed)) return;
      final app = _ref.read(appStateProvider.notifier);
      app.ingestEvent(parsed);
      if (app.isBitchatChannelControl(parsed)) return;
      _maybeNotifyChannel(parsed);
      _maybeAwayReply(parsed);
    }
  }

  Future<bool> verifyMeshEvent(NostrEvent event) async {
    final service = _service;
    if (service == null || isBridgeBlockedEvent(event)) return false;
    if (isEncryptedBlobChannelEvent(event)) return false;
    return service.verifyEvent(event);
  }

  void receiveMeshEvent(NostrEvent event) {
    if ((event.kind == EventKind.geoChannel ||
            event.kind == EventKind.namedChannel) &&
        _channelBlocked(event)) {
      return;
    }
    _service?.receiveCarried(event);
  }

  /// Routes mesh notifications through the same pipeline as Nostr ones.
  void dispatchMeshNotification({
    required String title,
    required String body,
    required String senderPubkey,
    required bool isMention,
    String historyType = 'pm',
    String? route,
    int? tsMs,
    String? eventId,
    String? contextLabel,
  }) {
    final isFriend = _ref.read(appStateProvider).friends.contains(senderPubkey);
    _dispatchNotification(
      title: title,
      body: body,
      senderPubkey: senderPubkey,
      isFriend: isFriend,
      isMention: isMention,
      historyType: historyType,
      route: route,
      eventId: eventId,
      stableId: historyType == 'pm' && (eventId ?? '').isNotEmpty,
      tsMs: tsMs,
      contextLabel: contextLabel,
    );
  }

  @visibleForTesting
  Duration pmPieceHold = const Duration(milliseconds: NotifyView.pieceHoldMs);

  final Map<String, ({Message m, int? cutoff, Timer timer})> _pmPieceHolds =
      {};

  bool _holdsPmPiece(Message m) {
    if (m.isOwn || (m.nymMessageId ?? '').isNotEmpty) return false;
    if (NotifyView.pmOpenPiece(m.content)) return true;
    for (final h in _pmPieceHolds.values) {
      if (h.m.pubkey == m.pubkey &&
          h.m.conversationPubkey == m.conversationPubkey &&
          (h.m.createdAt - m.createdAt).abs() < 5) {
        return true;
      }
    }
    return false;
  }

  void _holdPmPiece(Message m, int? cutoffMs) {
    _pmPieceHolds.remove(m.id)?.timer.cancel();
    _pmPieceHolds[m.id] = (
      m: m,
      cutoff: cutoffMs,
      timer: Timer(pmPieceHold, () => _releasePmPiece(m.id)),
    );
  }

  void _releasePmPiece(String id, {bool drop = false}) {
    final h = _pmPieceHolds.remove(id);
    if (h == null) return;
    h.timer.cancel();
    if (drop) return;
    if (!_ref.read(appStateProvider.notifier).releaseHeldPmUnread(h.m)) return;
    _maybeNotifyMessage(h.m, isGroup: false, alertCutoffMs: h.cutoff);
  }

  void _onPmPiecesAbsorbed(Message host, List<String> ids) {
    for (final id in ids) {
      if (id != host.id) _releasePmPiece(id, drop: true);
    }
    final nymId = host.nymMessageId ?? '';
    if (nymId.isNotEmpty) {
      _ref.read(notificationHistoryProvider.notifier).rekeyAll(ids, nymId,
          body: NymFormat.stripForPreview(_ref
              .read(appStateProvider)
              .stripBlockedQuotes(notificationBodyFor(host.content), host.quoted)),
          quoted: host.quoted);
    }
    scheduleMicrotask(() => _releasePmPiece(host.id));
  }

  /// Notifies and records history when someone else reacts to our message.
  void _maybeNotifyReaction({
    required String messageId,
    required String reactorPubkey,
    required String targetAuthorPubkey,
    required String emoji,
    required int tsSec,
    String? eventId,
    bool stableId = false,
    String? route,
    String? channelHint,
    String? sourceKey,
  }) {
    if (emoji.isEmpty || messageId.isEmpty) return;
    if (_hiddenEmojiToken(emoji)) return;
    final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
    if (self.isEmpty) return;
    if (targetAuthorPubkey != self || reactorPubkey == self) return;
    if (!_notificationsEnabled) return;
    final appState = _ref.read(appStateProvider);
    if (appState.blockedUsers.contains(reactorPubkey)) return;
    if (_notifyFriendsOnly && !appState.isFriend(reactorPubkey)) return;

    // Preview of the reacted message (first non-quoted line, ≤80 chars).
    String? preview;
    String? source;
    for (final entry in appState.messages.entries) {
      for (final m in entry.value) {
        if (m.id == messageId || m.nymMessageId == messageId) {
          preview = m.content
              .split('\n')
              .where((l) => !l.startsWith('>'))
              .join(' ')
              .trim();
          source = entry.key;
          break;
        }
      }
      if (preview != null) break;
    }
    if (preview != null) preview = NymFormat.stripForPreview(preview);
    if (preview != null && preview.length > 80) {
      preview = '${preview.substring(0, 80)}…';
    }
    final body = (preview != null && preview.isNotEmpty)
        ? tr('reacted {emoji} to: "{preview}"',
            {'emoji': emoji, 'preview': preview})
        : tr('reacted {emoji} to your message', {'emoji': emoji});
    source ??= sourceKey ?? _channelSourceHint(channelHint);

    // Replayed reactions record silently.
    _dispatchNotification(
      title: _nymDisplayFor(reactorPubkey),
      body: body,
      senderPubkey: reactorPubkey,
      isFriend: appState.isFriend(reactorPubkey),
      isMention: false,
      historyType: 'reaction',
      route: route ?? reactorPubkey,
      eventId: eventId,
      stableId: stableId,
      tsMs: tsSec * 1000,
      silent: _silentForAlert(tsSec * 1000),
      source: source,
    );
  }

  /// Port of the PWA's `abbreviateNumber`: `<1000` verbatim, `1.2k`/`12k`, `1.2M`.
  static String _abbreviateSats(int n) {
    if (n < 1000) return '$n';
    if (n < 1000000) {
      final v = n / 1000;
      return '${v.toStringAsFixed(n < 10000 ? 1 : 0)}k';
    }
    return '${(n / 1000000).toStringAsFixed(1)}M';
  }

  ({String preview, String? source}) _zappedMessage(String messageId) {
    if (messageId.isEmpty) return (preview: '', source: null);
    for (final entry in _ref.read(appStateProvider).messages.entries) {
      for (final m in entry.value) {
        if (m.id != messageId && m.nymMessageId != messageId) continue;
        final text = NymFormat.stripForPreview(m.content
            .split('\n')
            .where((l) => !l.startsWith('>'))
            .join(' ')
            .trim());
        return (
          preview: text.length > 80 ? '${text.substring(0, 80)}…' : text,
          source: entry.key,
        );
      }
    }
    return (preview: '', source: null);
  }

  /// Notifies when someone else zaps our message; the caller has verified the recipient and counted the zap.
  void _maybeNotifyZapToMessage({
    required String messageId,
    required int amountSats,
    required String zapperPubkey,
    required int tsSec,
    String? eventId,
    bool stableId = false,
    String? channelHint,
  }) {
    if (messageId.isEmpty || amountSats <= 0) return;
    final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
    if (self.isEmpty || zapperPubkey == self) return;
    if (!_notificationsEnabled) return;
    final appState = _ref.read(appStateProvider);
    if (appState.blockedUsers.contains(zapperPubkey)) return;
    if (_notifyFriendsOnly && !appState.isFriend(zapperPubkey)) return;

    final zapped = _zappedMessage(messageId);
    final preview = zapped.preview;
    var source = zapped.source;
    final sats = _abbreviateSats(amountSats);
    final body = preview.isNotEmpty
        ? tr('⚡ zapped {sats} sats to: "{preview}"',
            {'sats': sats, 'preview': preview})
        : tr('⚡ zapped {sats} sats to your message', {'sats': sats});
    source ??= _channelSourceHint(channelHint);

    _dispatchNotification(
      title: _nymDisplayFor(zapperPubkey),
      body: body,
      senderPubkey: zapperPubkey,
      isFriend: appState.isFriend(zapperPubkey),
      isMention: false,
      historyType: 'reaction',
      route: zapperPubkey,
      eventId: eventId,
      stableId: stableId,
      tsMs: tsSec * 1000,
      silent: _silentForAlert(tsSec * 1000),
      toastKind: 'zap',
      source: source,
    );
  }

  String? _channelSourceHint(String? hint) {
    final h = (hint ?? '').trim().toLowerCase().replaceFirst(RegExp(r'^#'), '');
    return h.isEmpty ? null : '#$h';
  }

  String? _eventChannelTag(NostrEvent e) {
    final direct = e.tagValue('g') ?? e.tagValue('d');
    if (direct != null && direct.isNotEmpty) return direct;
    final desc = e.tagValue('description');
    if (desc == null || desc.isEmpty) return null;
    try {
      final req = jsonDecode(desc);
      if (req is! Map || req['tags'] is! List) return null;
      for (final t in req['tags'] as List) {
        if (t is List && t.length > 1 && (t[0] == 'g' || t[0] == 'd') && t[1] is String && (t[1] as String).isNotEmpty) {
          return t[1] as String;
        }
      }
    } catch (_) {}
    return null;
  }

  /// Profile-zap receipt ids already handled, to prevent double notifications.
  final Set<String> _profileZapReceipts = <String>{};

  /// Notifies a profile zap (no `e` tag); deduped by id, "(unverified)" unless from our LNURL provider.
  void _maybeNotifyProfileZap(NostrEvent event) {
    if (!_profileZapReceipts.add(event.id)) return;
    if (_profileZapReceipts.length > 2000) {
      _profileZapReceipts
        ..clear()
        ..add(event.id);
    }
    final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
    if (self.isEmpty) return;
    final appState = _ref.read(appStateProvider);
    if (appState.blockedUsers.contains(event.pubkey)) return;
    final amount = ZapLogic.parseAmountFromBolt11(event.tagValue('bolt11'));
    if (amount == null || amount <= 0) return;
    final zapper = ZapLogic.zapperOf(event);
    if (appState.isPersonHidden(zapper)) return;
    if (zapper == self) return;
    if (!_notificationsEnabled) return;
    if (_notifyFriendsOnly && !appState.isFriend(zapper)) return;

    // Verified only when the receipt author is our LNURL provider.
    _getZapProviderPubkey(self).then((providerPubkey) {
      // A provider is configured but this receipt isn't from it, so drop.
      if (providerPubkey != null &&
          event.pubkey.toLowerCase() != providerPubkey) {
        return;
      }
      final verified = providerPubkey != null &&
          event.pubkey.toLowerCase() == providerPubkey;
      final from = ContentFilter.zapper(zapper, event.pubkey, verified);
      if (from == self || _ref.read(appStateProvider).isPersonHidden(from)) {
        return;
      }
      final sats = _abbreviateSats(amount);
      final body = verified
          ? tr('⚡ zapped {sats} sats to your profile', {'sats': sats})
          : tr('⚡ zapped {sats} sats to your profile (unverified)',
              {'sats': sats});
      _dispatchNotification(
        title: _nymDisplayFor(from),
        body: body,
        senderPubkey: from,
        isFriend: appState.isFriend(from),
        isMention: false,
        historyType: 'reaction',
        route: from,
        eventId: event.id,
        stableId: true,
        tsMs: event.createdAt * 1000,
        silent: _silentForAlert(event.createdAt * 1000),
        toastKind: 'zap',
        source: PmLogic.pmStorageKey(from),
      );
    }).catchError((_) {});
  }

  void _ingestPresence(NostrEvent e) {
    // Skip our own and stale presence events.
    final isPresence = e
        .tagsNamed('t')
        .any((t) => t.length > 1 && t[1] == AppDataTopic.presence);
    if (!isPresence) return;
    if (e.tagValue('status') == null) return;
    final self = _service?.selfPubkey ?? _identity?.pubkey;
    if (self != null && e.pubkey == self) return;
    if (_ref.read(appStateProvider).blockedUsers.contains(e.pubkey)) return;

    final lastTs = _presenceTimestamps[e.pubkey] ?? 0;
    if (e.createdAt < lastTs) {
      _ref
          .read(appStateProvider.notifier)
          .notePresenceName(e.pubkey, e.tagValue('n'), e.createdAt);
      return;
    }
    _presenceTimestamps[e.pubkey] = e.createdAt;
    _presenceStatuses[e.pubkey] = e.tagValue('status') ?? '';

    final statusStr = e.tagValue('status');
    final nym = e.tagValue('n');
    final away = e.tagValue('away');
    final avatar = e.tagValue('avatar-update');
    // `shop-update` is a pure cache-bust flag; items live in D1, so force-refresh the sender's shop status.
    final hasShopUpdate =
        e.tagsNamed('shop-update').any((t) => t.length > 1 && t[1] == '1');
    if (hasShopUpdate) {
      _ref.read(otherUsersShopProvider.notifier).invalidate(e.pubkey);
    }
    final activeMs = presenceActivityMs(statusStr, e.createdAt * 1000);
    final known = _ref.read(appStateProvider).users.containsKey(e.pubkey);
    if (!GeoPresence.listsFromPresence(known, statusStr)) return;
    _ref.read(appStateProvider.notifier).setUserPresence(
          pubkey: e.pubkey,
          status: userStatusFromString(statusStr),
          nym: nym,
          awayMessage: away,
          lastSeenMs: activeMs,
          stampLastSeen: activeMs > 0,
          avatarUrl: avatar,
          hasAvatarTag: avatar != null,
          nameTs: e.createdAt,
          statusAtMs: e.createdAt * 1000,
        );

    // Resolve the user's D1 profile so their avatar shows without a message; guarded on picture.
    _maybeBackfillProfiles(e.pubkey);
  }

  /// Newest presence timestamp per pubkey so older replays can't clobber newer ones.
  final Map<String, int> _presenceTimestamps = {};
  final Map<String, String> _presenceStatuses = {};

  // Web of trust ("nym-vouch"), kind 30078 `['t','nym-vouches']`.

  /// Ingests a trusted author's vouch list and schedules a one-hop expansion when it adds pubkeys.
  void _ingestVouch(NostrEvent e) {
    final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
    if (e.pubkey.isEmpty || e.pubkey == self) return;
    if (_ref.read(appStateProvider).blockedUsers.contains(e.pubkey)) return;
    dynamic decoded;
    try {
      decoded = jsonDecode(e.content.isEmpty ? '[]' : e.content);
    } catch (_) {
      return;
    }
    final list = TrustGraph.parseVouchList(decoded, selfPubkey: self);
    final added = _ref.read(appStateProvider.notifier).ingestVouchList(
          authorPubkey: e.pubkey,
          vouchedPubkeys: list,
        );
    // Newly trusted pubkeys are new vouch authors; expand one hop via a debounced resubscribe.
    if (added) {
      _scheduleVouchExpansion();
      _scheduleTrustPersist();
    }
  }

  /// Marks [pubkey] as running Nymchat in the graph and our vouch list, then schedules a publish.
  void _observeNymchatPubkey(String pubkey) {
    final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
    if (pubkey.isEmpty || pubkey == self) return;
    // Our vouch list is public, so a Ghost Mode key in it would deanonymize the session; fail closed.
    if (_ref.read(ghostModeProvider).pubkeys.contains(pubkey.toLowerCase())) {
      return;
    }
    if (_isOwnOtherKey(pubkey)) return;
    final notifier = _ref.read(appStateProvider.notifier);
    notifier.markNymchatPubkey(pubkey);
    final added = notifier.observeNymchatPubkey(pubkey);
    if (added) _scheduleVouchPublish();
    _scheduleTrustPersist();
  }

  final Set<String> _localEchoIds = <String>{};

  void _noteLocalEcho(String id) {
    if (id.isEmpty) return;
    _localEchoIds.add(id);
    if (_localEchoIds.length > 500) _localEchoIds.remove(_localEchoIds.first);
  }

  bool isOwnShareExcludedKey(String pubkey) {
    final key = pubkey.toLowerCase();
    if (key.isEmpty) return false;
    return _isOwnOtherKey(key) ||
        _isAnonBotPubkey(key) ||
        (_groups?.allEphemeralPubkeys().contains(key) ?? false);
  }

  bool _isOwnOtherKey(String pubkey) {
    final index = _ref.read(accountsProvider)?.changes.value;
    if (index == null) return false;
    return index.accounts.any((a) => a.pubkey == pubkey);
  }

  bool _shopLookupBarred(String pubkey) =>
      _isOwnOtherKey(pubkey) || _isAnonBotPubkey(pubkey);

  /// Earned trust and PoW-floor observation; must also run on the D1 backfill path or restored history is filtered out.
  void _observeMessageTrust(NostrEvent event) {
    final selfPk = _identity?.pubkey ?? '';
    if (event.pubkey.isEmpty || event.pubkey == selfPk) return;
    if (nymVouchSpamGateEnabled) {
      final earnedTrust = _ref
          .read(appStateProvider.notifier)
          .trackPubkeyMessage(event.pubkey, event.id);
      if (earnedTrust) _scheduleTrustPersist();
    }
    if (pow.validatePow(event, _nymchatPowFloor)) {
      _observeNymchatPubkey(event.pubkey);
    }
  }

  /// NIP-13 PoW floor (leading zero bits) that counts as a Nymchat self-attestation.
  static const int _nymchatPowFloor = 16;

  /// At most one vouch publish per 60s, else a 5s coalescing delay.
  Timer? _vouchPublishTimer;
  int _lastVouchPublishAt = 0;

  void _scheduleVouchPublish() {
    if (_vouchPublishTimer != null) return;
    final sinceLast =
        DateTime.now().millisecondsSinceEpoch - _lastVouchPublishAt;
    final delayMs = sinceLast < 60000 ? 60000 - sinceLast : 5000;
    _vouchPublishTimer = Timer(Duration(milliseconds: delayMs), () {
      _vouchPublishTimer = null;
      unawaited(_publishVouches());
    });
  }

  /// Signs and publishes our `nym-vouches` list; best-effort.
  Future<void> _publishVouches() async {
    final service = _service;
    if (service == null) return;
    if (service.pool.connectedCount == 0) return;
    final list = _ref.read(appStateProvider).nymchatVouches.toList();
    if (list.isEmpty) return;
    try {
      await service.publishVouches(list);
      _lastVouchPublishAt = DateTime.now().millisecondsSinceEpoch;
    } catch (_) {
      // best-effort
    }
  }

  /// Debounced (5s) persist of the web-of-trust sets so the graph survives restarts.
  Timer? _trustPersistTimer;
  void _scheduleTrustPersist() {
    if (_trustPersistTimer != null) return;
    _trustPersistTimer = Timer(const Duration(seconds: 5), () {
      _trustPersistTimer = null;
      unawaited(_persistTrust());
    });
  }

  Future<void> _persistTrust() async {
    final cache = _cache;
    if (cache == null) return;
    final s = _ref.read(appStateProvider);
    try {
      await cache.saveMetaSet(CacheStore.metaNymchatPubkeys, s.nymchatPubkeys);
      await cache.saveMetaSet(CacheStore.metaNymchatVouches, s.nymchatVouches);
      await cache.saveMetaSet(CacheStore.metaTrustedPubkeys, s.trustedPubkeys);
    } catch (_) {
      // best-effort
    }
  }

  Timer? _firstMsgPersistTimer;
  void _scheduleFirstMsgPersist() {
    if (_firstMsgPersistTimer != null) return;
    _firstMsgPersistTimer = Timer(const Duration(seconds: 15), () {
      _firstMsgPersistTimer = null;
      unawaited(_persistFirstMsg());
    });
  }

  Future<void> _persistFirstMsg() async {
    final cache = _cache;
    if (cache == null || !cache.isOpen || PanicWipe.inProgress) return;
    appFirstMsgGate.prune(DateTime.now().millisecondsSinceEpoch ~/ 1000);
    try {
      await cache.saveMetaMap(
          CacheStore.metaFirstMsgGate, appFirstMsgGate.toJson());
    } catch (_) {}
  }

  /// One-hop expansion fires 15s after new trusted pubkeys appear.
  Timer? _vouchExpansionTimer;

  void _scheduleVouchExpansion() {
    if (_vouchExpansionTimer != null) return;
    _vouchExpansionTimer = Timer(const Duration(seconds: 15), () {
      _vouchExpansionTimer = null;
      _subscribeVouches();
    });
  }

  /// Feeds the trust graph into the critical REQ's direct-mode vouch filter; no-op when unchanged.
  void _subscribeVouches() {
    final service = _service;
    if (service == null) return;
    final authors = _ref.read(appStateProvider).nymchatPubkeys;
    service.updateCriticalInputs(vouchAuthors: authors);
  }

  /// Unwrapped gift-wraps awaiting one batched ingest, so a restore of hundreds doesn't rebuild per wrap.
  final List<GiftWrapUnwrapped> _giftWrapInbound = <GiftWrapUnwrapped>[];
  Timer? _giftWrapFlushTimer;
  static const int _kGiftWrapFlushCap = 256;
  static const int _kGiftWrapSliceMicros = 8000;

  @visibleForTesting
  int giftWrapSliceMicros = _kGiftWrapSliceMicros;

  static final Object _replayZoneKey = Object();

  static bool get _replayed => Zone.current[_replayZoneKey] == true;

  bool _giftWrapDraining = false;
  int _giftWrapEpoch = 0;
  Future<void>? _giftWrapDrain;

  void _onGiftWrap(GiftWrapUnwrapped u) {
    _giftWrapInbound.add(u);
    if (_giftWrapDraining) return;
    if (_giftWrapInbound.length >= _kGiftWrapFlushCap) {
      _flushGiftWrapInbound();
    } else {
      _giftWrapFlushTimer ??= Timer(Duration.zero, _flushGiftWrapInbound);
    }
  }

  void _flushGiftWrapInbound() {
    _giftWrapFlushTimer?.cancel();
    _giftWrapFlushTimer = null;
    if (_giftWrapDraining || _giftWrapInbound.isEmpty) return;
    _giftWrapDraining = true;
    _giftWrapDrain = _drainGiftWrapInbound(_giftWrapEpoch);
  }

  Future<void> _drainGiftWrapInbound(int epoch) async {
    try {
      var pending = <GiftWrapUnwrapped>[];
      var next = 0;
      while (true) {
        if (next >= pending.length) {
          if (_giftWrapInbound.isEmpty) return;
          pending = List<GiftWrapUnwrapped>.of(_giftWrapInbound);
          _giftWrapInbound.clear();
          next = 0;
        }
        next = _runGiftWrapSlice(pending, next);
        await Future<void>.delayed(Duration.zero);
        if (epoch != _giftWrapEpoch) return;
      }
    } finally {
      if (epoch == _giftWrapEpoch) _giftWrapDraining = false;
    }
  }

  int _runGiftWrapSlice(List<GiftWrapUnwrapped> batch, int start) {
    final watch = Stopwatch()..start();
    var i = start;
    _ref.read(appStateProvider.notifier).runBatched(() {
      while (i < batch.length) {
        final u = batch[i];
        try {
          runZoned(() => _processGiftWrap(u),
              zoneValues: {_replayZoneKey: u.fromArchive});
        } catch (_) {}
        i++;
        if (watch.elapsedMicroseconds >= giftWrapSliceMicros) break;
      }
    });
    return i;
  }

  void _cancelGiftWrapInbound() {
    _giftWrapFlushTimer?.cancel();
    _giftWrapFlushTimer = null;
    _giftWrapInbound.clear();
    _giftWrapEpoch++;
    _giftWrapDraining = false;
    _giftWrapDrain = null;
  }

  void _processGiftWrap(GiftWrapUnwrapped u,
      {({bool stale, int? cutoffMs})? gapOverride,
      bool profileChecked = false}) {
    final carried = u.rumor['content'];
    if (!u.isBitchat && carried is String && bitchat.isBitchatPacket(carried)) {
      final next = bitchat.bitchatRumorAsNym(u.rumor);
      if (next == null) return;
      _processGiftWrap(
          GiftWrapUnwrapped(
            wrapId: u.wrapId,
            wrapCreatedAt: u.wrapCreatedAt,
            rumor: next,
            senderVerified: u.senderVerified,
            isBitchat: true,
            isPq: u.isPq,
            rawWrap: u.rawWrap,
            fromArchive: u.fromArchive,
            sealKind: u.sealKind,
            sealBindsSender: u.sealBindsSender,
            seal: u.seal,
          ),
          gapOverride: gapOverride,
          profileChecked: profileChecked);
      return;
    }
    if (carried is String &&
        u.rumorKind == EventKind.dmRumor &&
        bitchat.isBitchatMediaMarker(carried)) {
      _processGiftWrap(
          GiftWrapUnwrapped(
            wrapId: u.wrapId,
            wrapCreatedAt: u.wrapCreatedAt,
            rumor: {
              ...u.rumor,
              'content': bitchatMediaNoteFromMarker(carried) ??
                  tr("[Bitchat photo or voice note. Nymchat can't open it.]"),
            },
            senderVerified: u.senderVerified,
            isBitchat: u.isBitchat,
            isPq: u.isPq,
            rawWrap: u.rawWrap,
            fromArchive: u.fromArchive,
            sealKind: u.sealKind,
            sealBindsSender: u.sealBindsSender,
            seal: u.seal,
          ),
          gapOverride: gapOverride,
          profileChecked: profileChecked);
      return;
    }
    final appState = _ref.read(appStateProvider.notifier);
    final rumor = u.rumor;
    final kind = u.rumorKind;
    final self = _service?.selfPubkey ?? '';
    final gap = gapOverride ?? _gapWrapVerdict(u);

    // Track the peer's PM format so replies go out in one they can decrypt.
    final sender = rumor['pubkey'] as String?;
    if (!u.senderVerified &&
        (!PmLogic.unverifiedWrapAllowed(rumor, selfPubkey: self) ||
            _isAnonBotPubkey(sender) ||
            isVerifiedBot(sender ?? ''))) {
      return;
    }
    _standaloneCheckedWrap(u.wrapId);
    if (_standaloneNymbotWrap(u, self)) {
      _dropStandaloneNymbotThread(sender!);
      return;
    }
    _settleStandaloneSender(u, self);
    if (_pmBlocked(rumor, self, verified: u.senderVerified)) return;
    if (sender != null && sender.isNotEmpty && sender != self) {
      if (u.isBitchat) {
        // With its timestamp, so older evidence can't win against the peer's announcement.
        if (u.senderVerified) {
          final nowSec = _nowSecForBitchat();
          _noteBitchatFormatSeen(
              sender, min((rumor['created_at'] as int?) ?? nowSec, nowSec));
        }
      } else if (_tags(rumor).any((t) => t.length > 1 && t[0] == 'x')) {
        _nymUsers.add(sender);
      }
    }

    if (kind == EventKind.dmRumor &&
        bitchat.isBitchatFavoriteControl('${rumor['content'] ?? ''}')) {
      return;
    }
    final senderBlocked = sender != null &&
        sender != self &&
        _ref.read(appStateProvider).blockedUsers.contains(sender);
    switch (kind) {
      case EventKind.dmRumor: // 14 — PM or group message
        if (!_groupInviteGate(u, self, senderBlocked, gap, profileChecked)) {
          return;
        }
        // Archive durable DM wraps to D1; receipts, typing, signaling, presence and settings wraps are not archived.
        if (senderBlocked && !_keepsBlockedGroupRumor(rumor)) {
          _recordBlockedMemberKey(u, appState, self);
          if (!_keepsBlockedChatRumor(rumor)) return;
        }
        if (!senderBlocked) _archiveGiftWrap(u);
        _onRumorMessage(u, appState, self, gap: gap);
      case EventKind.nymReceiptRumor: // 69420 — receipt or typing
        if (u.senderVerified) _onReceiptOrTyping(rumor, appState);
      case EventKind.reaction: // 7 — gift-wrapped reaction
        // Reactions are durable content and archived too, or they vanish on relaunch.
        if (!u.senderVerified || senderBlocked) return;
        if (!_groupInviteGate(u, self, senderBlocked, gap, true)) return;
        _archiveGiftWrap(u);
        _onPrivateReaction(rumor, appState, u.wrapId);
      case EventKind.zapReceipt: // 9735 — gift-wrapped private zap announcement
        if (!u.senderVerified || senderBlocked) return;
        if (!_groupInviteGate(u, self, senderBlocked, gap, true)) return;
        _archiveGiftWrap(u);
        _onPrivateZap(rumor, appState, u.wrapId);
      case EventKind.callSignaling: // 25053 — call signaling transport
        if (u.senderVerified && !_isAnonBotPubkey(u.recipient)) {
          _callSignalHandler?.call(rumor);
        }
      case EventKind.p2pSignaling: // 25051 — sealed file transfer signaling
      case EventKind.p2pFileStatus: // 25052
        if (u.senderVerified &&
            !senderBlocked &&
            sender != null &&
            sender != self &&
            !_isAnonBotPubkey(u.recipient)) {
          _onSealedP2P(sender, kind!, rumor);
        }
      case EventKind.friendPresence: // 25054 — friends-only private presence
        if (u.senderVerified && !senderBlocked) {
          _onFriendPresence(rumor, appState);
        }
      case EventKind.appData: // 30078 — settings transfer / own settings sync
        if (u.senderVerified) _onSettingsRumor(rumor, u);
      default:
        break;
    }
  }

  final Map<String, ({int ts, int n})> _syncPingSeen = {};
  Timer? _syncPingTimer;

  /// Treats a sync ping as a doorbell: ignore our own and non-newer pings, and pull from D1 debounced.
  void _onSettingsChangedPing(Map<String, dynamic> ping, int rumorTs) {
    final sync = _storageSync;
    final src = ping['src'];
    final own = sync?.syncInstanceId;
    if (src is String && own != null && src == own) return;

    final rawTs = ping['ts'];
    final ts = rawTs is num ? rawTs.toInt() : rumorTs;
    final source = src is String ? src : '?';
    final sameDevice = sync != null &&
        src is String &&
        src.split('.').first == sync.syncDeviceId;
    if (sameDevice &&
        ts != 0 &&
        sync.settingsFullOk &&
        sync.settingsFullAt > 0 &&
        ts * 1000 < sync.settingsFullAt - StorageSync.settingsDeltaOverlapMs) {
      return;
    }
    final rawSeq = ping['n'];
    final seq = rawSeq is int && rawSeq > 0 ? rawSeq : 0;
    final last = _syncPingSeen[source];
    if (ts != 0 &&
        last != null &&
        (seq > 0 && last.n > 0 ? seq <= last.n : ts <= last.ts)) {
      return;
    }
    _syncPingSeen.remove(source);
    _syncPingSeen[source] = last == null
        ? (ts: ts, n: seq)
        : (ts: max(ts, last.ts), n: max(seq, last.n));
    while (_syncPingSeen.length > 200) {
      _syncPingSeen.remove(_syncPingSeen.keys.first);
    }

    _syncPingTimer?.cancel();
    _syncPingTimer = Timer(const Duration(milliseconds: 1200), () {
      _syncPingTimer = null;
      unawaited(_pullSettingsAfterPing());
    });
  }

  Future<void> _pullSettingsAfterPing() async {
    try {
      final sync = _storageSync;
      if (sync == null) return;
      await _mergeRemoteSettings(sync, mode: SettingsReadMode.delta);
    } catch (_) {
      // A failed pull leaves the next scheduled read to catch up.
    }
  }

  void onSettingsChangedPingForTest(Map<String, dynamic> ping, int ts) =>
      _onSettingsChangedPing(ping, ts);

  @visibleForTesting
  Future<void> mergeRemoteSettingsForTest(
      {SettingsReadMode mode = SettingsReadMode.full}) async {
    final sync = _storageSync;
    if (sync != null) await _mergeRemoteSettings(sync, mode: mode);
  }

  String _syncDeviceId() {
    final kv = _ref.read(keyValueStoreProvider);
    final saved = kv.getString('nym_sync_device');
    if (saved != null && RegExp(r'^[a-z0-9]{8,40}$').hasMatch(saved)) {
      return saved;
    }
    final id = '${Random().nextInt(1 << 32).toRadixString(36)}'
        '${DateTime.now().millisecondsSinceEpoch.toRadixString(36)}';
    unawaited(kv.setString('nym_sync_device', id));
    return id;
  }

  void _onSettingsRumor(Map<String, dynamic> rumor, GiftWrapUnwrapped u) {
    final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
    final tags = _tags(rumor);
    final dTag = _tagValue(tags, 'd') ?? '';
    final senderPubkey = rumor['pubkey'] as String? ?? '';

    if (dTag.startsWith('nym-settings-transfer-') && senderPubkey != self) {
      _handleSettingsTransferRumor(rumor, tags, u, self);
      return;
    }

    final isOwn = self.isNotEmpty && senderPubkey == self;
    if (!isOwn) return;

    if (dTag == RemotePanic.dTag) {
      unawaited(_onRemotePanicMarker(RemotePanic.markerFromRumor(rumor)));
      return;
    }

    // Another of our devices saved settings; pull the authoritative values from D1.
    if (dTag == 'nymchat-sync-ping') {
      try {
        final raw = jsonDecode(rumor['content'] as String? ?? '');
        if (raw is Map) {
          _onSettingsChangedPing(Map<String, dynamic>.from(raw),
              (rumor['created_at'] as num?)?.toInt() ?? 0);
        }
      } catch (_) {
        // Malformed ping — ignore.
      }
      return;
    }

    Map<String, dynamic> decoded;
    try {
      final raw = jsonDecode(rumor['content'] as String? ?? '');
      if (raw is! Map) return;
      decoded = Map<String, dynamic>.from(raw);
    } catch (_) {
      // Malformed settings blob — ignore.
      return;
    }

    // Additive merge for every own wrap, even when the ts gate below rejects the replace-style apply.
    try {
      _applySyncedSettingsAdditive(decoded);
    } catch (_) {
      // Best-effort; the replace-style apply below still runs.
    }

    // Replace-style apply only when strictly newer than both the applied and stored sync ts.
    final isCoreSettings =
        dTag == 'nymchat-settings' || dTag.startsWith('nymchat-settings-');
    if (isCoreSettings && dTag != 'nymchat-settings') {
      final rumorTs = (rumor['created_at'] as num?)?.toInt() ?? 0;
      final kv = _ref.read(keyValueStoreProvider);
      final lastTs =
          int.tryParse(kv.getString(StorageKeys.lastSettingsSyncTs) ?? '0') ??
              0;
      if (rumorTs > (_appliedSectionTs[dTag] ?? 0) && rumorTs >= lastTs) {
        _appliedSectionTs[dTag] = rumorTs;
        if (rumorTs > lastTs) {
          kv.setString(StorageKeys.lastSettingsSyncTs, '$rumorTs');
        }
        _applySyncedSettings(setRowStamp(
            prefRowStamp(decoded, rumorTs * 1000), rumorTs * 1000));
      }
    }
  }

  /// Per-section applied ts for live settings wraps.
  final Map<String, int> _appliedSectionTs = <String, int>{};

  /// Surfaces a settings-transfer rumor addressed to us as a pending offer, dropping invalid, dismissed or duplicate ones.
  void _handleSettingsTransferRumor(
    Map<String, dynamic> rumor,
    List<List<String>> tags,
    GiftWrapUnwrapped u,
    String self,
  ) {
    final transferTo = _tagValue(tags, 'settings-transfer-to');
    if (transferTo == null || transferTo != self) return;

    Map<String, dynamic> data;
    try {
      final decoded = jsonDecode(rumor['content'] as String? ?? '');
      if (decoded is! Map) return;
      data = Map<String, dynamic>.from(decoded);
    } catch (_) {
      return;
    }
    final fromPubkey = data['fromPubkey'] as String? ?? '';
    final settings = data['settings'];
    if (fromPubkey.isEmpty || settings is! Map) return;
    if ((rumor['pubkey'] as String? ?? '') != fromPubkey) return;
    final st = _ref.read(appStateProvider);
    if (st.isPersonHidden(fromPubkey) ||
        st.isPersonHidden(fromPubkey, data['fromNym'] as String? ?? '')) {
      return;
    }

    final eventId = u.wrapId;
    if (_dismissedTransferEvents().contains(eventId)) return;
    final notifier = _ref.read(pendingUserSettingsTransfersProvider.notifier);
    if (notifier.containsEventId(eventId)) return;

    final short8 =
        fromPubkey.length >= 8 ? fromPubkey.substring(0, 8) : fromPubkey;
    final fromNym = data['fromNym'] as String? ?? '$short8...';
    notifier.add(UserSettingsTransfer(
      eventId: eventId,
      fromPubkey: fromPubkey,
      fromNym: fromNym,
      nickname: data['nickname'] as String?,
      avatarUrl: data['avatarUrl'] as String?,
      settings: Map<String, dynamic>.from(settings)..remove(kColWire),
      transferredAt: (data['transferredAt'] as num?)?.toInt() ??
          ((rumor['created_at'] as num?)?.toInt() ?? 0),
    ));

    _emitSystemMessage(tr(
        'Settings received from {short8}...! Approve from settings modal.',
        {'short8': short8}));
  }

  Set<String> _dismissedTransferEvents() {
    final kv = _ref.read(keyValueStoreProvider);
    final raw = kv.getString(StorageKeys.dismissedTransfers);
    if (raw == null || raw.isEmpty) return <String>{};
    try {
      final decoded = jsonDecode(raw);
      if (decoded is List) return decoded.whereType<String>().toSet();
    } catch (_) {}
    return <String>{};
  }

  void _dismissTransferEvent(String eventId) {
    final set = _dismissedTransferEvents()..add(eventId);
    _ref
        .read(keyValueStoreProvider)
        .setString(StorageKeys.dismissedTransfers, jsonEncode(set.toList()));
  }

  /// Accepts a settings transfer (nickname, avatar, settings), republishes our sync, and persists the dismissal.
  Future<bool> acceptUserSettingsTransfer(String eventId) async {
    final notifier = _ref.read(pendingUserSettingsTransfersProvider.notifier);
    final transfer = notifier.removeByEventId(eventId);
    if (transfer == null) return false;
    final identity = _identity;

    final nickname = transfer.nickname;
    final avatarUrl = transfer.avatarUrl;
    if (identity != null && avatarUrl != null && avatarUrl.isNotEmpty) {
      _ref
          .read(keyValueStoreProvider)
          .setString(StorageKeys.avatarUrl, avatarUrl);
      _ref.read(appStateProvider.notifier).setUserPresence(
            pubkey: identity.pubkey,
            status:
                _ref.read(appStateProvider).users[identity.pubkey]?.status ??
                    UserStatus.online,
            avatarUrl: avatarUrl,
            hasAvatarTag: true,
            stampLastSeen: false,
          );
    }
    if (identity != null && nickname != null && nickname.isNotEmpty) {
      // The nickname republishes our kind-0, carrying the avatar too.
      await saveProfile(
        name: nickname,
        picture: (avatarUrl != null && avatarUrl.isNotEmpty) ? avatarUrl : null,
      );
    }

    // Apply through the sync path, then republish our own sync.
    _applySyncedSettings(transfer.settings, userAcceptedTransfer: true);
    final lightning = transfer.settings['lightningAddress'];
    if (lightning is String && lightning.isNotEmpty && identity != null) {
      _ref.read(keyValueStoreProvider).setString(
          StorageKeys.lightningAddressFor(identity.pubkey), lightning);
    }
    syncSettings();

    _dismissTransferEvent(eventId);
    _emitSystemMessage(tr('Settings from {nym} applied successfully!',
        {'nym': isolateNymLabel(transfer.fromNym)}));
    return true;
  }

  Map<String, dynamic> backupSource() {
    final kv = _ref.read(keyValueStoreProvider);
    final app = _ref.read(appStateProvider);
    final me = _identity;
    final pk = me?.pubkey ?? '';
    final profile = app.users[pk]?.profile;
    final flat = <String, dynamic>{};
    StorageSync.buildSectionPayloads(
      _ref.read(settingsProvider),
      pinnedLandingChannelJson:
          _ref.read(settingsProvider.notifier).pinnedLandingChannelJson,
      kv: kv,
      selfPubkey: pk.isEmpty ? null : pk,
    ).forEach((_, fields) => flat.addAll(fields));
    return {
      'profile': {
        'name': me == null ? '' : splitNymSuffix(_wireNym(me)).base,
        'about': profile?.about ?? '',
        'picture': profile?.picture ?? '',
        'banner': profile?.banner ?? '',
        'lud16': ownLightningAddress ?? '',
      },
      'settings': flat,
      'folders': foldersPublishable(_ref.read(sidebarFoldersProvider).state)
          .toJson(),
      'saved': _ref.read(chatToolsProvider).savedState(),
      'pins': _ref.read(chatNavProvider).pinState(),
    };
  }

  Future<String> exportBackup(String password) => sealBackup(
      packBackup(backupSource(), DateTime.now().millisecondsSinceEpoch),
      password);

  Future<void> importBackup(
      Map<String, dynamic> payload, Iterable<String> parts) async {
    final me = _identity;
    if (me == null) throw StateError('no identity');
    final kv = _ref.read(keyValueStoreProvider);
    final plan = backupPlan(
      payload,
      DateTime.now().millisecondsSinceEpoch,
      parts: parts,
      self: me.pubkey,
      current: StorageSync.syncedSetLists(kv),
      groups: [for (final g in _ref.read(appStateProvider).groups) g.id],
    );
    final settings = plan['settings'] as Map<String, dynamic>;
    if (settings.isNotEmpty) {
      _applySyncedSettings(settings, userAcceptedTransfer: true);
    }
    if (plan['folders'] != null) {
      _ref.read(sidebarFoldersProvider).applyRemote(plan['folders']);
    }
    if (plan['saved'] != null) {
      _ref.read(chatToolsProvider).applyRemoteSaved(plan['saved']);
    }
    if (plan['pins'] != null) {
      _ref.read(chatNavProvider).applyRemotePinned(plan['pins']);
    }
    syncSettings();
    final p = plan['profile'] as Map<String, dynamic>;
    if (p.isEmpty) return;
    final held = _ref.read(appStateProvider).users[me.pubkey]?.profile;
    final name = p['name'] as String?;
    final ok = await saveProfile(
      name: name == null || isReservedNick(name, pubkey: me.pubkey)
          ? null
          : name,
      about: p['about'] as String? ?? held?.about,
      picture: p['picture'] as String? ?? held?.picture,
      banner: p['banner'] as String? ?? held?.banner,
      lud16: p['lud16'] as String? ?? ownLightningAddress,
    );
    if (!ok) throw StateError('profile not saved');
  }

  /// Rejects a settings transfer and persists the dismissal.
  bool rejectUserSettingsTransfer(String eventId) {
    final notifier = _ref.read(pendingUserSettingsTransfersProvider.notifier);
    final transfer = notifier.removeByEventId(eventId);
    _dismissTransferEvent(eventId);
    if (transfer != null) {
      _emitSystemMessage(tr(
          'Settings transfer from {nym} rejected.', {'nym': transfer.fromNym}));
      return true;
    }
    return false;
  }

  /// Ingests a friend's private presence; only from verified senders we know, so strangers can't appear online.
  void _onFriendPresence(
      Map<String, dynamic> rumor, AppStateNotifier appState) {
    final pubkey = rumor['pubkey'] as String? ?? '';
    final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
    if (pubkey.isEmpty || pubkey == self) return;

    final state = _ref.read(appStateProvider);
    if (state.blockedUsers.contains(pubkey)) return;
    if (!state.isFriend(pubkey) && !state.users.containsKey(pubkey)) return;

    final tags = _tags(rumor);
    final status = _tagValue(tags, 'status');
    if (status == null || status == 'hidden') return;

    final nym = _tagValue(tags, 'n');
    final away = _tagValue(tags, 'away');
    final activeMs = presenceActivityMs(
        status, ((rumor['created_at'] as num?)?.toInt() ?? 0) * 1000);
    appState.setUserPresence(
      pubkey: pubkey,
      status: userStatusFromString(status),
      nym: nym,
      awayMessage: status == 'away' ? away : null,
      lastSeenMs: activeMs,
      stampLastSeen: activeMs > 0,
      nameTs: (rumor['created_at'] as num?)?.toInt() ?? 0,
      statusAtMs: ((rumor['created_at'] as num?)?.toInt() ?? 0) * 1000,
    );
    // Resolve the friend's profile so their avatar loads.
    _maybeBackfillProfiles(pubkey);
  }

  bool _keepsBlockedChatRumor(Map<String, dynamic> rumor) {
    final kind = (rumor['kind'] as num?)?.toInt() ?? 0;
    return ContentFilter.keepsBlockedChat(
        kind, _tagValue(_tags(rumor), 'type') ?? '');
  }

  bool _keepsBlockedGroupRumor(Map<String, dynamic> rumor) {
    final tags = _tags(rumor);
    if (_tagValue(tags, 'g') == null) return false;
    return ContentFilter.keepsBlockedGroupControl(_tagValue(tags, 'type') ?? '');
  }

  void _recordBlockedMemberKey(
      GiftWrapUnwrapped u, AppStateNotifier appState, String self) {
    if (!u.senderVerified) return;
    final tags = _tags(u.rumor);
    final groupId = _tagValue(tags, 'g');
    final ephPk = _tagValue(tags, 'ephemeral_pk');
    final sender = u.rumor['pubkey'] as String? ?? '';
    if (groupId == null || ephPk == null || sender.isEmpty || sender == self) {
      return;
    }
    final group = appState.groupById(groupId);
    if (group == null || !GroupLogic.isMember(group, sender)) return;
    final ts = (u.rumor['created_at'] as num?)?.toInt() ?? 0;
    _groups?.recordMemberKey(groupId, sender, ephPk, ts);
    _invitedSeen(groupId);
  }

  void _invitedSeen(String groupId) {
    if (!_ref.read(appStateProvider.notifier).groupInvitedSeen(groupId)) return;
    _persistGroupStore();
    syncSettings();
  }

  Future<void> _onStrangerGroupMessage(
      GiftWrapUnwrapped u,
      AppStateNotifier appState,
      String self,
      String senderPubkey,
      ({bool stale, int? cutoffMs}) gap) async {
    try {
      await resolveProfiles([senderPubkey])
          .timeout(const Duration(milliseconds: 2500), onTimeout: () {});
    } catch (_) {}
    _onRumorMessage(u, appState, self, gap: gap, profileChecked: true);
  }

  void _onRumorMessage(
      GiftWrapUnwrapped u, AppStateNotifier appState, String self,
      {({bool stale, int? cutoffMs}) gap = (stale: false, cutoffMs: null),
      bool profileChecked = false}) {
    final rumor = u.rumor;
    if (_pmBlocked(rumor, self, verified: u.senderVerified)) return;
    final tags = _tags(rumor);
    final groupId = _tagValue(tags, 'g');
    final type = _tagValue(tags, 'type');
    final senderPubkey = rumor['pubkey'] as String? ?? '';

    if (!profileChecked &&
        groupId != null &&
        (type == null || type == GroupControlType.message) &&
        senderPubkey != self &&
        appState.groupById(groupId) == null &&
        !_ref.read(appStateProvider).blockedUsers.contains(senderPubkey) &&
        !_ref.read(groupToolsProvider).isPendingJoinFrom(groupId, senderPubkey)) {
      final st = _ref.read(appStateProvider);
      if (st.nymFiltersActive &&
          isPlaceholderNym(st.users[senderPubkey]?.nym)) {
        unawaited(
            _onStrangerGroupMessage(u, appState, self, senderPubkey, gap));
        return;
      }
    }

    final rumorFromBlocked = senderPubkey != self &&
        _ref.read(appStateProvider).blockedUsers.contains(senderPubkey);
    final rumorContent = rumor['content'];
    final rumorHidden = rumorFromBlocked ||
        (senderPubkey != self &&
            _ref.read(appStateProvider).emojiSourceHidden(senderPubkey, '',
                rumorContent is String ? rumorContent : '',
                pm: true,
                id: rumor['id'] is String ? rumor['id'] as String : '',
                quoted: Message.quotedFromTags(tags)));
    if (tags.isNotEmpty && !rumorHidden) {
      _ref.read(liveCustomEmojiProvider.notifier).ingestEmojiTags(tags);
      _ref.read(mediaFallbacksProvider).ingestImetaTags(tags);
    }

    final knownGroup = groupId == null ? null : appState.groupById(groupId);
    final nonMember = knownGroup != null &&
        senderPubkey != self &&
        !GroupLogic.isMember(knownGroup, senderPubkey);

    final blockedSender = senderPubkey != self &&
        _ref.read(appStateProvider).blockedUsers.contains(senderPubkey);
    if (blockedSender &&
        groupId != null &&
        knownGroup == null &&
        !_ref.read(groupToolsProvider).isPendingJoinFrom(groupId, senderPubkey)) {
      return;
    }
    if (senderPubkey != self) {
      final st = _ref.read(appStateProvider);
      if (blockedSender &&
          (groupId == null ||
              !ContentFilter.keepsBlockedGroupControl(type ?? '')) &&
          !_keepsBlockedChatRumor(rumor)) {
        return;
      }
      if (groupId != null &&
          knownGroup == null &&
          !_ref.read(groupToolsProvider).isPendingJoinFrom(groupId, senderPubkey)) {
        final scope = _ref.read(settingsProvider).acceptPMs;
        if (scope == 'disabled') return;
        if (scope == 'friends' && !st.isFriend(senderPubkey)) return;
      }
    }

    if (groupId != null && u.senderVerified && !nonMember) {
      final ephPk = _tagValue(tags, 'ephemeral_pk');
      final ts = (rumor['created_at'] as num?)?.toInt() ?? 0;
      if (ephPk != null && senderPubkey != self) {
        _groups?.recordMemberKey(groupId, senderPubkey, ephPk, ts);
        _invitedSeen(groupId);
      }
    }

    if (type != null &&
        _ref
            .read(dmPollsProvider)
            .handleControl(rumor, senderPubkey, groupId, u.senderVerified)) {
      return;
    }

    if (groupId != null && type != null && type != GroupControlType.message) {
      if (!u.senderVerified) return;
      if (nonMember &&
          !GroupLogic.acceptsFromNonMember(type) &&
          !(type == GroupControlType.addMember &&
              GroupLogic.isBareShell(knownGroup, self) &&
              _ref
                  .read(groupToolsProvider)
                  .isPendingJoinFrom(groupId, senderPubkey))) {
        return;
      }
      _onGroupControl(groupId, type, tags, senderPubkey, rumor, u, appState);
      return;
    }

    // An edit rumor rewrites the original in place instead of being ingested as a new message.
    final editId = _tagValue(tags, 'edit');
    if (editId != null && editId.isNotEmpty) {
      if (!u.senderVerified || nonMember) return;
      final content = rumor['content'] as String? ?? '';
      final rumorId = rumor['id'] is String ? rumor['id'] as String : '';
      appState.applyEditOrDefer(editId, content,
          editorPubkey: senderPubkey,
          verified: u.senderVerified,
          editAt: (rumor['created_at'] as num?)?.toInt() ?? 0,
          editId: rumorId);
      if (appState.editHeld(editId, senderPubkey, rumorId)) {
        _noteHeldEditWrap(u.wrapId, editId, senderPubkey, rumorId);
      }
      return;
    }

    final gapStale = gap.stale;
    final gapCutoffMs = gap.cutoffMs;

    if (groupId != null) {
      if (!u.senderVerified || nonMember) return;
      final m = _mapGroupMessage(rumor, u, self, groupId,
          resolvePq: !blockedSender);
      if (m == null) return;
      if (rumorHidden) _holdTags(m, tags);
      if (blockedSender &&
          m.pqEncrypted &&
          !m.isOwn &&
          pqSealRootVerdict(senderPubkey) == null) {
        m.pqPending = true;
      }
      if (gapStale) m.isHistorical = true;
      final landed = appState.ingestGroupMessage(m, countUnread: !gapStale);
      final groupHidden =
          !m.isOwn && _ref.read(appStateProvider).isMessageFiltered(m);
      if (landed &&
          !blockedSender &&
          !(groupHidden && appState.groupById(groupId) == null)) {
        // Every group message re-asserts name and roster so renames reach members who missed the control event.
        appState.mergeGroupFromMessage(
          groupId: groupId,
          name: _tagValue(tags, 'subject'),
          timestampMs: m.createdAt * 1000,
          senderPubkey: senderPubkey,
          hidden: groupHidden,
        );
        final advertised = _tagValue(tags, 'rh');
        if (advertised != null && advertised.isNotEmpty) {
          unawaited(_maybeRepairRoster(groupId, advertised, senderPubkey));
        }
        // `meta_ts` piggybacks the owner's recent metadata change; same owner-only, monotonic guards as control events.
        final metaTs = int.tryParse(_tagValue(tags, 'meta_ts') ?? '');
        if (metaTs != null && metaTs > 0) {
          appState.applyGroupControl(
            groupId: groupId,
            type: GroupControlType.metadata,
            tags: tags,
            senderPubkey: senderPubkey,
            ts: metaTs,
            eventId: u.wrapId,
            piggyback: true,
          );
        }
      }
      if (!gapStale) {
        _maybeNotifyMessage(m, isGroup: true, alertCutoffMs: gapCutoffMs);
      }
      if (blockedSender) return;
      _maybeBackfillProfiles(m.pubkey);
      // Best-effort delivery receipt to the sender.
      if (!m.isOwn && !groupHidden && m.nymMessageId != null) {
        final ek = _groups?.keysFor(groupId);
        _service?.publishReceipt(
          messageId: m.nymMessageId!,
          receiptType: 'delivered',
          recipientPubkey: senderPubkey,
          encryptToPubkey: ek?.encryptionPubkeyFor(senderPubkey, self),
        );
        // Active group view also sends a read receipt; scope-gated and deduped.
        if (_isActiveView(GroupLogic.groupStorageKey(groupId))) {
          unawaited(
              sendGroupReadReceipt(m.nymMessageId!, senderPubkey, groupId));
        }
      }
      return;
    }

    if (groupId == null &&
        _takeBitchatDmReaction(u, appState, self, senderPubkey, blockedSender)) {
      return;
    }
    final anonAuthor = _isAnonBotPubkey(rumor['pubkey']);
    if (u.senderVerified &&
        !anonAuthor &&
        senderPubkey.isNotEmpty &&
        !_ref.read(appStateProvider).blockedUsers.contains(senderPubkey)) {
      _notePmSupportToken(senderPubkey, rumor);
    }
    final me = self.isNotEmpty ? self : (identity?.pubkey ?? '');
    final m = PmLogic.mapPmRumor(
      rumor: rumor,
      wrapId: u.wrapId,
      selfPubkey: anonAuthor ? (rumor['pubkey'] as String) : self,
      senderVerified: u.senderVerified,
      pqEncrypted: u.isPq,
      pqRootFor: (peer) => pqSealRootVerdict(peer) == true,
      joinLong: anonAuthor ||
          (me.isNotEmpty && senderPubkey == me) ||
          (u.senderVerified && isVerifiedBot(senderPubkey)),
    );
    if (m == null) return;
    if (!m.isOwn &&
        _pmBlockedText(m.pubkey, m.content, verified: u.senderVerified)) {
      return;
    }
    if (rumorHidden) _holdTags(m, tags);
    if (u.isBitchat) {
      m.bitchatMessageId = m.nymMessageId;
      m.nymMessageId = null;
    }
    m.expiresAt = u.expiration;
    if (anonAuthor || _isAnonBotPubkey(u.recipient)) m.anonLane = true;
    if (anonAuthor) m.pubkey = self;
    // Our own archived copy says nothing about the recipient's encryption, so ask the recipient's verdict instead.
    if (m.isOwn) {
      final peer = m.conversationPubkey ?? m.pubkey;
      final layered = _pqRegistry.acceptsLayered(peer,
          nowSec: DateTime.now().millisecondsSinceEpoch ~/ 1000,
          enabled:
              PqPolicy.enabled(privkey: _identity?.privkey, mode: _pqMode));
      m.pqEncrypted = layered;
      m.pqRoot = layered && pqSealRootVerdict(peer) == true;
      final ownId = m.nymMessageId;
      if (!layered && ownId != null && isVerifiedBot(peer)) _pqOwnLater(peer, ownId);
    }
    // The announcement may still be in flight; fill the verdict in later.
    if (m.pqEncrypted && !blockedSender && !m.anonLane) {
      _resolvePqRootVerdict(m.conversationPubkey ?? m.pubkey, m.nymMessageId);
    } else if (m.pqEncrypted &&
        !m.isOwn &&
        !m.anonLane &&
        pqSealRootVerdict(m.conversationPubkey ?? m.pubkey) == null) {
      m.pqPending = true;
    }
    final invited = ContentFilter.inviteChannel(m.content);
    if (invited.isNotEmpty &&
        _ref.read(appStateProvider).isChannelBlockedKey(invited)) {
      return;
    }
    // Enforce "Who can PM you"; our own self-copy is always kept.
    if (!m.isOwn) {
      final scope = _ref.read(settingsProvider).acceptPMs;
      if (scope == 'disabled') return;
      if (scope == 'friends' &&
          !_ref.read(appStateProvider).isFriend(m.pubkey)) {
        return;
      }
    }
    // A known nym wins over the pure mapper's `nym#xxxx` fallback.
    if (m.isOwn) {
      final selfNym = _ref.read(appStateProvider).selfNym;
      if (selfNym.isNotEmpty) m.author = selfNym;
    } else {
      final sentName = _tagValue(tags, 'n');
      if (sentName != null &&
          m.pubkey == senderPubkey &&
          senderPubkey != self &&
          (u.senderVerified || u.sealBindsSender)) {
        appState.noteTaggedName(senderPubkey, sentName,
            (rumor['created_at'] as num?)?.toInt() ?? 0);
      }
      appState.noteStoredChannelName(m.pubkey);
      m.author = _nymDisplayFor(m.pubkey);
    }
    // Split a verified bot's `<think>` block at ingest so every arrival path renders it the same.
    if (!m.isOwn && isVerifiedBot(m.pubkey)) {
      final tm =
          RegExp(r'^\s*<think>([\s\S]*?)<\/think>\s*', caseSensitive: false)
              .firstMatch(m.content);
      if (tm != null && m.content.substring(tm.end).trim().isNotEmpty) {
        m.thinking = tm.group(1)?.trim();
        m.content = m.content.substring(tm.end);
      }
      m.content = iosBotBuyRewrite(m.content);
      m.isBot = true;
      final gifter = _tagValue(tags, 'gifter')?.toLowerCase() ?? '';
      if (RegExp(r'^[0-9a-f]{64}$').hasMatch(gifter)) m.people = [gifter];
    }
    if (appState.holdForeignBotThread(m)) return;
    if (gapStale) m.isHistorical = true;
    final hold = !gapStale && _holdsPmPiece(m);
    final landed =
        appState.ingestPMMessage(m, countUnread: !gapStale && !hold);
    if (landed && !gapStale) {
      if (hold) {
        _holdPmPiece(m, gapCutoffMs);
      } else {
        _maybeNotifyMessage(m, isGroup: false, alertCutoffMs: gapCutoffMs);
      }
    }
    if (blockedSender) return;
    _maybeBackfillProfiles(m.pubkey);
    final pmHidden =
        !m.isOwn && _ref.read(appStateProvider).isMessageFiltered(m);
    // Delivery receipt back to the sender (not for our own self-copy).
    if (!m.isOwn &&
        !m.anonLane &&
        !pmHidden &&
        m.nymMessageId != null &&
        !anonSuppressSendTo(m.pubkey)) {
      _service?.publishReceipt(
        messageId: m.nymMessageId!,
        receiptType: 'delivered',
        recipientPubkey: m.pubkey,
      );
      // Active PM view also sends a read receipt; scope-gated and deduped.
      final key = m.conversationKey ?? PmLogic.pmStorageKey(m.pubkey);
      if (_isActiveView(key)) {
        unawaited(sendReadReceipt(m.nymMessageId!, m.pubkey));
      }
    }
    final bid = m.bitchatMessageId;
    if (landed &&
        !gapStale &&
        !m.isOwn &&
        !m.anonLane &&
        !pmHidden &&
        !_replayed &&
        m.nymMessageId == null &&
        bid != null &&
        bid.isNotEmpty) {
      unawaited(
          _sendBitchatReceipt(bitchat.BitchatPacket.delivered, bid, m.pubkey));
      if (_isActiveView(m.conversationKey ?? PmLogic.pmStorageKey(m.pubkey))) {
        unawaited(_sendBitchatReceipt(
            bitchat.BitchatPacket.readReceipt, bid, m.pubkey));
      }
    }
  }

  final Set<String> _sentBitchatReceipts = <String>{};

  Future<void> _sendBitchatReceipt(
      int type, String messageId, String peerPubkey) async {
    final service = _service;
    final identity = _identity;
    final sk = identity?.privkey;
    if (service == null || identity == null || sk == null) return;
    if (messageId.isEmpty || peerPubkey.isEmpty || peerPubkey == identity.pubkey) {
      return;
    }
    if (anonSuppressSendTo(peerPubkey) || _isAnonBotPubkey(peerPubkey)) return;
    if (type == bitchat.BitchatPacket.readReceipt &&
        !_indicatorScopeAllows(
            _ref.read(settingsProvider).readReceiptsScope, 'pm')) {
      return;
    }
    if (!_sentBitchatReceipts.add('$type:$messageId')) return;
    if (_sentBitchatReceipts.length > 2000) {
      final keep = _sentBitchatReceipts
          .toList()
          .sublist(_sentBitchatReceipts.length - 1500);
      _sentBitchatReceipts
        ..clear()
        ..addAll(keep);
    }
    final wrap = await giftwrap.bitchatWrap(
      rumor: UnsignedEvent(
        pubkey: identity.pubkey,
        createdAt: DateTime.now().millisecondsSinceEpoch ~/ 1000,
        kind: EventKind.dmRumor,
        tags: const [],
        content: bitchat.encodeBitchatReceipt(
            type, messageId, identity.pubkey, peerPubkey),
      ),
      senderPrivkey: sk,
      recipientPubkey: peerPubkey,
    );
    if (!identical(_service, service)) return;
    service.publishDmQueued(wrap);
  }

  Message? _mapGroupMessage(
    Map<String, dynamic> rumor,
    GiftWrapUnwrapped u,
    String self,
    String groupId, {
    bool resolvePq = true,
  }) {
    final content = rumor['content'];
    final senderPubkey = rumor['pubkey'] as String?;
    if (content is! String || senderPubkey == null) return null;
    final tags = _tags(rumor);
    final nymMessageId = _tagValue(tags, 'x');
    final ms = int.tryParse(_tagValue(tags, 'ms') ?? '') ?? 0;
    // Thread reply marker: the root's shared nymMessageId.
    final threadRoot = _tagValue(tags, 'nymthread');
    final createdAtRaw = (rumor['created_at'] as num?)?.toInt() ?? 0;
    final times = EventMapper.rumorTimes(
      key: nymMessageId ?? u.wrapId,
      createdAtRaw: createdAtRaw,
      ms: ms,
    );
    final isOwn = senderPubkey == self;
    if (u.isPq && resolvePq) _resolvePqRootVerdict(senderPubkey, nymMessageId);
    return Message(
      id: u.wrapId.isNotEmpty ? u.wrapId : (nymMessageId ?? ''),
      author: _nymFor(senderPubkey),
      pubkey: senderPubkey,
      content: content,
      createdAt: times.createdAt,
      originalCreatedAt: createdAtRaw,
      ms: ms,
      timestamp: times.timestampMs,
      isOwn: isOwn,
      isGroup: true,
      groupId: groupId,
      conversationKey: GroupLogic.groupStorageKey(groupId),
      eventKind: EventKind.giftWrap,
      nymMessageId: nymMessageId,
      threadRoot: threadRoot,
      senderVerified: u.senderVerified,
      pqEncrypted: u.isPq,
      pqRoot: u.isPq && pqSealRootVerdict(senderPubkey) == true,
      deliveryStatus: isOwn ? DeliveryStatus.sent : DeliveryStatus.delivered,
      expiresAt: u.expiration,
      quoted: Message.quotedFromTags(tags),
    );
  }

  Future<void> _onStrangerGroupControl(
    String groupId,
    String type,
    List<List<String>> tags,
    String senderPubkey,
    Map<String, dynamic> rumor,
    GiftWrapUnwrapped u,
    AppStateNotifier appState,
  ) async {
    try {
      await resolveProfiles([senderPubkey])
          .timeout(const Duration(milliseconds: 2500), onTimeout: () {});
    } catch (_) {}
    _onGroupControl(groupId, type, tags, senderPubkey, rumor, u, appState,
        profileChecked: true);
  }

  void _onGroupControl(
    String groupId,
    String type,
    List<List<String>> tags,
    String senderPubkey,
    Map<String, dynamic> rumor,
    GiftWrapUnwrapped u,
    AppStateNotifier appState, {
    bool profileChecked = false,
  }) {
    final blockedControl =
        senderPubkey != (_service?.selfPubkey ?? _identity?.pubkey ?? '') &&
            _ref.read(appStateProvider).blockedUsers.contains(senderPubkey);
    // Backfill profiles for everyone the control event names so non-posting members get avatars.
    if (!blockedControl) {
      _maybeBackfillProfiles(senderPubkey);
      for (final t in tags) {
        if (t.length > 1 && t[0] == 'p') _maybeBackfillProfiles(t[1]);
      }
    }
    if (GroupToolsTypes.all.contains(type)) {
      unawaited(_ref.read(groupToolsProvider).handleControl(type, tags,
          groupId, senderPubkey, (rumor['created_at'] as num?)?.toInt() ?? 0));
      return;
    }
    // The sender's key was already recorded; a resync request gets a rate-limited reply, never a bubble.
    if (type == GroupControlType.keyResync) {
      final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
      if (senderPubkey != self &&
          _tagValue(tags, 'resync_req') == '1' &&
          !_ref.read(appStateProvider).blockedUsers.contains(senderPubkey)) {
        unawaited(_maybeReplyKeyResync(groupId, senderPubkey,
            ts: (rumor['created_at'] as num?)?.toInt() ?? 0,
            x: _tagValue(tags, 'x'),
            announced: _tagValue(tags, 'ephemeral_pk')));
      }
      return;
    }

    // Shared history after we were added; never displayed as a bubble.
    if (type == GroupControlType.history) {
      final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
      if (senderPubkey != self) {
        _handleGroupHistoryShare(groupId, senderPubkey, rumor);
      }
      return;
    }

    final inviteTs = (rumor['created_at'] as num?)?.toInt() ?? 0;
    final joiningViaInvite =
        _ref.read(groupToolsProvider).isPendingJoinFrom(groupId, senderPubkey);
    if (type == GroupControlType.invite ||
        type == GroupControlType.addMember) {
      final controlSelf = _service?.selfPubkey ?? _identity?.pubkey ?? '';
      if (appState.groupById(groupId) == null &&
          senderPubkey != controlSelf &&
          !joiningViaInvite) {
        final st = _ref.read(appStateProvider);
        if (st.isPersonHidden(senderPubkey)) return;
        if (!profileChecked &&
            st.nymFiltersActive &&
            isPlaceholderNym(st.users[senderPubkey]?.nym)) {
          unawaited(_onStrangerGroupControl(
              groupId, type, tags, senderPubkey, rumor, u, appState));
          return;
        }
      }
    }
    if (type == GroupControlType.invite) {
      // Clear the left mark first, only if this invite is newer than our leave.
      if (!appState.clearLeftGroup(groupId, createdAtSec: inviteTs)) return;
      final members = GroupLogic.pkTags(tags, 'p');
      final owner = senderPubkey;
      final name = GroupLogic.guardName(_tagValue(tags, 'subject')) ?? '';
      // Restore the invite's bootstrap metadata so a re-created group isn't a bare shell.
      final avatar = GroupLogic.guardUrl(_tagValue(tags, 'avatar'));
      final banner = GroupLogic.guardUrl(_tagValue(tags, 'banner'));
      final description =
          GroupLogic.guardDescription(_tagValue(tags, 'description'));
      final mods = GroupLogic.pkTags(tags, 'mod');
      final admins = GroupLogic.pkTags(tags, 'admin');
      final genesisOwner = _tagValue(tags, 'gowner');
      final genesisNonce = _tagValue(tags, 'gnonce');
      final genesis =
          GroupLogic.verifyGenesis(groupId, genesisOwner, genesisNonce);
      if (genesis == false) return;
      if (genesis == true && senderPubkey != genesisOwner) return;
      // Backfill an existing bare shell from the invite instead of dropping it; creating stays gated below.
      final existingGroup = appState.groupById(groupId);
      if (existingGroup != null) {
        final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
        final trusted = GroupLogic.mayRewriteInviteIdentity(
                existingGroup, senderPubkey,
                claimedOwner: owner,
                genesis: genesis,
                genesisOwner: genesisOwner) ||
            (genesis == null &&
                GroupLogic.isPlaceholder(existingGroup, self) &&
                (senderPubkey == self ||
                    joiningViaInvite ||
                    !_ref.read(groupToolsProvider).isPendingJoin(groupId)));
        final metaFresh = inviteTs >= existingGroup.metaUpdatedAt;
        if (trusted) {
          _ref.read(groupToolsProvider).clearPendingJoin(groupId);
          appState.enrichGroupIdentity(groupId,
              createdBy: owner,
              name: metaFresh ? name : null,
              avatar: metaFresh ? avatar : null,
              banner: metaFresh ? banner : null,
              description: metaFresh ? description : null,
              members: members,
              admins: admins,
              mods: mods,
              membersAt: _joinAt(inviteTs),
              by: senderPubkey);
        } else if (senderPubkey == self ||
            GroupLogic.canAddMembers(existingGroup, senderPubkey)) {
          _ref.read(groupToolsProvider).clearPendingJoin(groupId);
          appState.enrichGroupIdentity(groupId,
              members: members, membersAt: _joinAt(inviteTs));
        }
        _processPendingGroupHistory(groupId);
        if (!(senderPubkey == self &&
            (_groups?.isOwnEphemeralPk(
                    groupId, _tagValue(tags, 'ephemeral_pk')) ??
                false))) {
          unawaited(announceGroupEphemeralKey(groupId,
              ts: inviteTs, x: _tagValue(tags, 'x')));
        }
        return;
      }
      final invited = Group(
        id: groupId,
        name: name,
        createdBy: owner,
        genesisOwner: genesis == true ? genesisOwner : null,
        genesisNonce: genesis == true ? genesisNonce : null,
        avatar: (avatar != null && avatar.isNotEmpty) ? avatar : null,
        banner: (banner != null && banner.isNotEmpty) ? banner : null,
        description: (description != null && description.isNotEmpty)
            ? description
            : null,
        allowMemberInvites: _tagValue(tags, 'allow_invites') != '0',
        inviteEnabled: _tagValue(tags, 'invite_enabled') == '1',
        inviteEpoch: int.tryParse(_tagValue(tags, 'invite_epoch') ?? '') ?? 0,
        shareHistory: _tagValue(tags, 'share_history') == '1',
        lastMessageTime: DateTime.now().millisecondsSinceEpoch,
      );
      invited.joinedVia = senderPubkey;
      if (!_admitBootstrapRoster(
          invited, {for (final pk in members) pk: _joinAt(inviteTs)},
          sender: senderPubkey)) {
        return;
      }
      final invitedRoles =
          GroupLogic.guardRoles(owner, invited.members, admins, mods);
      invited.admins.addAll(invitedRoles.admins);
      invited.mods.addAll(invitedRoles.mods);
      GroupLogic.noteMetaSetters(
          invited, GroupLogic.metaSnapshot(null), senderPubkey);
      appState.upsertGroup(invited);
      _ref.read(groupToolsProvider).clearPendingJoin(groupId);
      final createdGroup = appState.groupById(groupId);
      if (createdGroup != null &&
          GroupLogic.applyGroupToolsMeta(createdGroup, tags, inviteTs)) {
        appState.upsertGroup(createdGroup);
      }
      _processPendingGroupHistory(groupId);
      unawaited(announceGroupEphemeralKey(groupId,
          ts: inviteTs, x: _tagValue(tags, 'x')));
      if (_notificationsEnabled &&
          !_giAccepting.contains(groupId) &&
          !_ref.read(appStateProvider).blockedUsers.contains(senderPubkey)) {
        final shownGroup = appState.groupById(groupId);
        final shownName = shownGroup == null
            ? name
            : _ref.read(appStateProvider).groupLabel(shownGroup, '');
        final body = tr('You\'ve been added to group "{name}"',
            {'name': shownName.isNotEmpty ? shownName : tr('group')});
        // Fresh invites alert loudly; replays record silently, same rule as other notifications.
        final isHistorical = inviteTs <= 0 ||
            _silentForAlert(inviteTs * 1000, liveWindowMs: 30000);
        _dispatchNotification(
          title: tr('Group invite: {name}',
              {'name': shownName.isNotEmpty ? shownName : tr('group')}),
          body: body,
          senderPubkey: senderPubkey,
          isFriend: _ref.read(appStateProvider).isFriend(senderPubkey),
          isMention: false,
          isGroup: true,
          historyType: 'group',
          route: groupId,
          eventId: u.wrapId,
          subject: name,
          tsMs: inviteTs > 0 ? inviteTs * 1000 : null,
          contextLabel: tr('in {name}',
              {'name': shownName.isNotEmpty ? shownName : tr('a group')}),
          silent: isHistorical,
          toastKind: 'invite',
        );
      }
      // Show the invite's content as the new group's first bubble; content-less invites stay empty.
      final inviteMsg =
          _mapGroupMessage(rumor, u, _identity?.pubkey ?? '', groupId);
      if (inviteMsg != null && inviteMsg.content.isNotEmpty) {
        appState.ingestGroupMessage(inviteMsg);
      }
      return;
    }

    // As link sharer, auto-admit valid join requests (invites on, epoch matches); must precede `applyGroupControl`.
    if (type == GroupControlType.rosterReq) {
      final group = appState.groupById(groupId);
      final identity = _identity;
      final groups = _groups;
      if (group == null || identity == null || groups == null) return;
      if (senderPubkey == identity.pubkey) return;
      if (!GroupLogic.canModerate(group, identity.pubkey)) return;
      if (!group.members.contains(senderPubkey)) return;
      if (_ref.read(appStateProvider).blockedUsers.contains(senderPubkey)) {
        return;
      }
      final key = '$groupId:$senderPubkey';
      final nowMs = DateTime.now().millisecondsSinceEpoch;
      if ((_rosterReplyTs[key] ?? 0) > nowMs - kGroupRosterRepairCooldownMs) {
        return;
      }
      _rosterReplyTs[key] = nowMs;
      final replyTags = GroupLogic.buildRosterReplyTags(group, senderPubkey);
      unawaited(groups.sendControl(
        group: group,
        selfPubkey: identity.pubkey,
        type: GroupControlType.roster,
        extraTags: replyTags
            .where((t) => t[0] != 'g' && t[0] != 'subject' && t[0] != 'type')
            .toList(),
        recipients: [senderPubkey],
      ));
      return;
    }

    if (type == GroupControlType.roster) {
      final group = appState.groupById(groupId);
      final identity = _identity;
      if (group == null || identity == null) return;
      if (senderPubkey == identity.pubkey) return;
      if (!GroupLogic.rosterSolicited(_rosterAsked[groupId], senderPubkey,
          DateTime.now().millisecondsSinceEpoch)) {
        return;
      }
      _rosterAsked.remove(groupId);
      final wasBare = GroupLogic.isBareShell(group, identity.pubkey);
      if (GroupLogic.applyRoster(group, tags, senderPubkey, identity.pubkey,
          ts: (rumor['created_at'] as num?)?.toInt() ?? 0)) {
        if (wasBare && group.members.contains(identity.pubkey)) {
          _ref.read(groupToolsProvider).clearPendingJoin(groupId);
        }
        appState.notifyGroupsChanged();
      }
      return;
    }

    if (type == GroupControlType.joinRequest) {
      final group = appState.groupById(groupId);
      if (group == null) return;
      if (!group.inviteEnabled) return;
      final identity = _identity;
      if (identity == null) return;
      // Never act on our own request echoing back.
      if (senderPubkey == identity.pubkey) return;
      final reqEpoch = int.tryParse(_tagValue(tags, 'invite_epoch') ?? '') ?? 0;
      if (group.joinApproval) {
        unawaited(_ref.read(groupToolsProvider).handleJoinRequest(
            group,
            senderPubkey,
            reqEpoch,
            (rumor['created_at'] as num?)?.toInt() ?? 0,
            GroupLogic.canAddMembers(group, identity.pubkey)));
        return;
      }
      if (!GroupLogic.canAddMembers(group, identity.pubkey)) return;
      if (reqEpoch != group.inviteEpoch) return;
      if (group.members.contains(senderPubkey)) return;
      if (group.banned.contains(senderPubkey)) return;
      if (_ref.read(appStateProvider).blockedUsers.contains(senderPubkey)) {
        return;
      }
      final reqTs = (rumor['created_at'] as num?)?.toInt() ?? 0;
      if (!ControlAnswers.fresh(
          'join', DateTime.now().millisecondsSinceEpoch ~/ 1000, reqTs)) {
        return;
      }
      final rank =
          GroupLogic.joinAdmitRank(group, identity.pubkey, senderPubkey);
      unawaited(_answerJoinRequest(
          groupId, senderPubkey, rank, reqTs, _tagValue(tags, 'x'), reqEpoch));
      return;
    }

    // An add-member that re-adds us clears the left mark before `applyGroupControl`.
    var addAdmitted = false;
    List<String>? addSeedMods;
    if (type == GroupControlType.addMember) {
      final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
      final members = GroupLogic.pkTags(tags, 'p');
      final addsSelf = self.isNotEmpty && members.contains(self);
      if (addsSelf) {
        // Only if newer than our leave.
        if (!appState.clearLeftGroup(groupId, createdAtSec: inviteTs)) return;
        // Re-create a fully removed group from the add-member bootstrap, but only when the sender is the claimed owner.
        final claimedOwner = GroupLogic.guardPk(_tagValue(tags, 'owner'));
        final name = GroupLogic.guardName(_tagValue(tags, 'subject'));
        final avatar = GroupLogic.guardUrl(_tagValue(tags, 'avatar'));
        final banner = GroupLogic.guardUrl(_tagValue(tags, 'banner'));
        final description =
            GroupLogic.guardDescription(_tagValue(tags, 'description'));
        final mods = GroupLogic.pkTags(tags, 'mod');
        final admins = GroupLogic.pkTags(tags, 'admin');
        final genesisOwner = _tagValue(tags, 'gowner');
        final genesisNonce = _tagValue(tags, 'gnonce');
        final genesis =
            GroupLogic.verifyGenesis(groupId, genesisOwner, genesisNonce);
        if (genesis == false) return;
        final existing = appState.groupById(groupId);
        if (existing?.genesisOwner != null &&
            genesis == true &&
            genesisOwner != existing!.genesisOwner) {
          return;
        }
        final genesisOk = genesis != true || claimedOwner == genesisOwner;
        final ownerVouched = claimedOwner != null &&
            genesisOk &&
            (claimedOwner == senderPubkey || joiningViaInvite);
        if (existing == null) {
          if (ownerVouched) {
            final allowInv = _tagValue(tags, 'allow_invites');
            final inviteEnabledTag = _tagValue(tags, 'invite_enabled');
            final inviteEpochTag = _tagValue(tags, 'invite_epoch');
            final joined = Group(
              id: groupId,
              name: name ?? '',
              createdBy: claimedOwner,
              genesisOwner: genesis == true ? genesisOwner : null,
              genesisNonce: genesis == true ? genesisNonce : null,
              avatar: (avatar != null && avatar.isNotEmpty) ? avatar : null,
              banner: (banner != null && banner.isNotEmpty) ? banner : null,
              description: (description != null && description.isNotEmpty)
                  ? description
                  : null,
              allowMemberInvites: allowInv != null ? allowInv != '0' : true,
              inviteEnabled: inviteEnabledTag == '1',
              inviteEpoch: int.tryParse(inviteEpochTag ?? '') ?? 0,
              shareHistory: _tagValue(tags, 'share_history') == '1',
              lastMessageTime: inviteTs > 0
                  ? inviteTs * 1000
                  : DateTime.now().millisecondsSinceEpoch,
            );
            joined.joinedVia = senderPubkey;
            GroupLogic.noteMetaSetters(
                joined, GroupLogic.metaSnapshot(null), senderPubkey);
            if (!_admitBootstrapRoster(
                joined,
                {
                  for (final pk in members)
                    pk: pk == self ? _joinAt(inviteTs) : 0,
                },
                sender: senderPubkey)) {
              return;
            }
            final joinedRoles =
                GroupLogic.guardRoles(claimedOwner, joined.members, admins, mods);
            joined.admins.addAll(joinedRoles.admins);
            joined.mods.addAll(joinedRoles.mods);
            appState.upsertGroup(joined);
            addAdmitted = true;
            _ref.read(groupToolsProvider).clearPendingJoin(groupId);
            final created = appState.groupById(groupId);
            if (created != null &&
                GroupLogic.applyGroupToolsMeta(created, tags, inviteTs)) {
              appState.upsertGroup(created);
            }
          }
        } else {
          final bare = GroupLogic.isPlaceholder(existing, self);
          final pendingAny =
              _ref.read(groupToolsProvider).isPendingJoin(groupId);
          final allowed = bare
              ? joiningViaInvite ||
                  (ownerVouched && (!pendingAny || genesis == true))
              : GroupLogic.canAddMembers(existing, senderPubkey);
          if (!allowed) return;
          _ref.read(groupToolsProvider).clearPendingJoin(groupId);
          final knownOwner = existing.createdBy;
          final trustBootstrap = (knownOwner != null && knownOwner.isNotEmpty)
              ? senderPubkey == knownOwner
              : bare && ownerVouched;
          if (trustBootstrap) {
            final metaFresh = inviteTs >= existing.metaUpdatedAt;
            appState.enrichGroupIdentity(groupId,
                createdBy: claimedOwner,
                name: metaFresh ? name : null,
                avatar: metaFresh ? avatar : null,
                banner: metaFresh ? banner : null,
                description: metaFresh ? description : null,
                by: senderPubkey);
            addSeedMods = mods;
          }
          if (bare &&
              appState.enrichGroupIdentity(groupId,
                  members: members, membersAt: _joinAt(inviteTs))) {
            addAdmitted = true;
          }
        }
      }
    }

    final ts = (rumor['created_at'] as num?)?.toInt() ?? 0;
    // Resolve the name first: a self-kick drops the group, but the notification still needs it.
    final groupBefore = appState.groupById(groupId);
    final groupNameForNotif = groupBefore == null
        ? null
        : _ref.read(appStateProvider).groupLabel(groupBefore);
    final result = appState.applyGroupControl(
      groupId: groupId,
      type: type,
      tags: tags,
      senderPubkey: senderPubkey,
      ts: ts,
      eventId: u.wrapId,
    );
    if (addSeedMods != null) {
      appState.enrichGroupIdentity(groupId, mods: addSeedMods);
    }
    if (result == GroupControlResult.applied) {
      if (groupBefore != null &&
          type == 'group-remove-member' &&
          appState.leftGroups.contains(groupId)) {
        unawaited(_ref.read(groupInvitesProvider).noteLeft(
            groupId,
            groupBefore.createdBy,
            List<String>.of(groupBefore.mods),
            appState.leftGroups));
      }
      _emitGroupControlSystemLine(groupId, type, tags, senderPubkey,
          ts: ts, key: _tagValue(tags, 'x') ?? rumor['id'] as String?);
      _maybeNotifyGroupControl(
        groupId: groupId,
        groupName: groupNameForNotif,
        type: type,
        tags: tags,
        senderPubkey: senderPubkey,
        ts: ts,
        eventId: u.wrapId,
      );
    }
    // A shared-history blob can arrive before the group exists; apply any stashed one now.
    if (type == GroupControlType.addMember) {
      _processPendingGroupHistory(groupId);
      final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
      if (!blockedControl &&
          (addAdmitted || result == GroupControlResult.applied) &&
          !(senderPubkey == self &&
          (_groups?.isOwnEphemeralPk(
                  groupId, _tagValue(tags, 'ephemeral_pk')) ??
              false))) {
        unawaited(announceGroupEphemeralKey(groupId,
            ts: ts, x: _tagValue(tags, 'x')));
      }
    }
  }

  /// Notifies when an inbound control targets us (not our own or blocked senders'); historical ones are silent.
  void _maybeNotifyGroupControl({
    required String groupId,
    required String? groupName,
    required String type,
    required List<List<String>> tags,
    required String senderPubkey,
    required int ts,
    String? eventId,
  }) {
    final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
    if (self.isEmpty) return;
    if (senderPubkey == self) return;
    if (_giAccepting.contains(groupId)) return;
    if (!_notificationsEnabled) return;
    final appState = _ref.read(appStateProvider);
    final mask = appState.personMaskLabel(senderPubkey);

    // Fallback chain `grp.name || groupName`, where groupName defaults to 'Group'.
    final rawName = (groupName != null && groupName.isNotEmpty)
        ? groupName
        : (mask.isNotEmpty
            ? tr('Group')
            : (_tagValue(tags, 'subject') ?? tr('Group')));
    final name = appState.hasBlockedKeyword(rawName) ? tr('Group') : rawName;
    final actor =
        isolateNymLabel(mask.isNotEmpty ? mask : _nymDisplayFor(senderPubkey));

    String? title;
    String? body;
    switch (type) {
      case GroupControlType.removeMember:
        // Self-kick/ban only; the `kick` tag is the removed member.
        if (_tagValue(tags, 'kick') != self) return;
        final banned =
            tags.any((t) => t.length > 1 && t[0] == 'ban' && t[1] == '1');
        title = banned
            ? tr('Banned from {name}', {'name': name})
            : tr('Removed from {name}', {'name': name});
        body = banned
            ? tr(
                '{actor} banned you. You can be re-invited only by the group owner.',
                {'actor': actor})
            : tr('{actor} removed you from the group.', {'actor': actor});
      case GroupControlType.promoteMod:
        if (_tagValue(tags, 'mod') != self) return;
        title = tr('Promoted in {name}', {'name': name});
        body = tr('{actor} made you a moderator.', {'actor': actor});
      case GroupControlType.revokeMod:
        if (_tagValue(tags, 'mod') != self) return;
        title = tr('Moderator removed in {name}', {'name': name});
        body = tr('{actor} revoked your moderator role.', {'actor': actor});
      case GroupControlType.transferOwner:
        if (_tagValue(tags, 'owner') != self) return;
        title = tr('Owner of {name}', {'name': name});
        body =
            tr('{actor} transferred group ownership to you.', {'actor': actor});
      case GroupControlType.unban:
        if (_tagValue(tags, 'unban') != self) return;
        title = tr('Unbanned from {name}', {'name': name});
        body = tr('{actor} unbanned you from "{name}". You may be re-invited.',
            {'actor': actor, 'name': name});
      default:
        return;
    }

    final quiet = mask.isNotEmpty ||
        (_notifyFriendsOnly && !appState.isFriend(senderPubkey));
    // Historical (>10s) or catch-up events record to history only.
    final silent = quiet || _silentForAlert(ts * 1000);

    _dispatchNotification(
      title: title,
      body: body,
      senderPubkey: quiet ? '' : senderPubkey,
      isFriend: appState.isFriend(senderPubkey),
      isMention: false,
      isGroup: true,
      historyType: 'group',
      route: groupId,
      eventId: eventId,
      tsMs: ts > 0 ? ts * 1000 : null,
      silent: silent,
      banner: !quiet,
    );
  }

  /// Emits the in-chat system line for an applied group control; skipped when we were removed.
  void _emitGroupControlSystemLine(
    String groupId,
    String type,
    List<List<String>> tags,
    String senderPubkey, {
    int ts = 0,
    String? key,
  }) {
    final appState = _ref.read(appStateProvider.notifier);
    // We may have just been kicked; don't recreate an orphan message list.
    if (appState.groupById(groupId) == null) return;
    final actor = isolateNymLabel(_nymDisplayFor(senderPubkey));
    final people = <String>[senderPubkey];
    final names = <String>[actor];
    String named(String pk) {
      final name = isolateNymLabel(_nymDisplayFor(pk));
      people.add(pk);
      names.add(name);
      return name;
    }

    String? line;
    switch (type) {
      case GroupControlType.leave:
        line = tr('{actor} left the group.', {'actor': actor});
      case GroupControlType.removeMember:
        final target = _tagValue(tags, 'kick');
        if (target == null) break;
        final banned =
            tags.any((t) => t.length > 1 && t[0] == 'ban' && t[1] == '1');
        final who = named(target);
        line = banned
            ? tr('{target} was banned by {actor}.',
                {'target': who, 'actor': actor})
            : tr('{target} was removed by {actor}.',
                {'target': who, 'actor': actor});
      case GroupControlType.addMember:
        final added = [
          for (final t in tags)
            if (t.length > 1 && t[0] == 'p') named(t[1]),
        ];
        if (added.isEmpty) break;
        line = tr('{names} was added by {actor}.',
            {'names': added.join(', '), 'actor': actor});
      case GroupControlType.promoteMod:
        final target = _tagValue(tags, 'mod');
        if (target != null) {
          line = tr('{actor} made {target} a moderator.',
              {'actor': actor, 'target': named(target)});
        }
      case GroupControlType.revokeMod:
        final target = _tagValue(tags, 'mod');
        if (target != null) {
          line = tr('{actor} removed {target} as a moderator.',
              {'actor': actor, 'target': named(target)});
        }
      case GroupControlType.transferOwner:
        final target = _tagValue(tags, 'owner');
        if (target != null) {
          line = tr('{actor} transferred ownership to {target}.',
              {'actor': actor, 'target': named(target)});
        }
      case GroupControlType.unban:
        final target = _tagValue(tags, 'unban');
        if (target != null) {
          line = tr('{target} was unbanned by {actor}.',
              {'target': named(target), 'actor': actor});
        }
      case GroupControlType.deleteMessage:
        final author = _tagValue(tags, 'target_pubkey');
        line = author != null
            ? tr('{actor} deleted a message from {target}.',
                {'actor': actor, 'target': named(author)})
            : tr('{actor} deleted a message.', {'actor': actor});
    }
    if (line == null || line.isEmpty) return;
    appState.addSystemMessage(line,
        storageKey: GroupLogic.groupStorageKey(groupId),
        people: people,
        names: names,
        createdAtMs: ts > 0 ? ts * 1000 : null,
        id: key == null || key.isEmpty ? null : 'sys-ctl-$key');
  }

  void _onReceiptOrTyping(
      Map<String, dynamic> rumor, AppStateNotifier appState) {
    final from = rumor['pubkey'] as String? ?? '';
    if (from.isNotEmpty &&
        _ref.read(appStateProvider).blockedUsers.contains(from)) {
      return;
    }
    if (_onOnceOpenedReceipt(rumor)) return;
    if (_ref
        .read(chatToolsProvider)
        .handleKeepRumor(rumor, rumor['pubkey'] as String? ?? '')) {
      return;
    }
    if (PmLogic.isTyping(rumor)) {
      final info = PmLogic.parseTyping(rumor);
      if (info == null || info.pubkey == null) return;
      final age = DateTime.now().millisecondsSinceEpoch ~/ 1000 -
          ((rumor['created_at'] as num?)?.toInt() ?? 0);
      if (UploadActivity.isStale(age, info.ttlSec)) return;
      final typingGroup = info.groupId;
      if (typingGroup != null) {
        final group = appState.groupById(typingGroup);
        if (group == null || !GroupLogic.isMember(group, info.pubkey!)) return;
      } else if (!_typingPeerKnown(info.pubkey!)) {
        return;
      }
      final storageKey = info.groupId != null
          ? GroupLogic.groupStorageKey(info.groupId!)
          : PmLogic.pmStorageKey(info.pubkey!);
      appState.setTyping(
        storageKey: storageKey,
        pubkey: info.pubkey!,
        typing: info.isStart,
        expiresAtMs: DateTime.now().millisecondsSinceEpoch +
            UploadActivity.expiryMs(info.ttlSec),
        activity: info.activity,
        threadRoot: info.threadRoot,
      );
      appState.notePeerActivity(
          info.pubkey!, ((rumor['created_at'] as num?)?.toInt() ?? 0) * 1000);
      return;
    }
    if (PmLogic.isReceipt(rumor)) {
      final info = PmLogic.parseReceipt(rumor);
      if (info != null) {
        appState.applyReceipt(info);
        if (info.receiptType == 'read') {
          appState.notePeerActivity(rumor['pubkey'] as String? ?? '',
              ((rumor['created_at'] as num?)?.toInt() ?? 0) * 1000);
        }
        // A receipt acks the PM, so drop it from the retry queue.
        _pendingDms.remove(info.messageId);
      }
    }
  }

  void _onPrivateReaction(
      Map<String, dynamic> rumor, AppStateNotifier appState,
      [String wrapId = '']) {
    final tags = _tags(rumor);
    final reactor = rumor['pubkey'] as String? ?? '';
    // Register NIP-30 emoji before routing so private custom reactions resolve.
    if (tags.isNotEmpty &&
        !_ref.read(appStateProvider).emojiSourceHidden(reactor, '',
            rumor['content'] is String ? rumor['content'] as String : '',
            pm: true)) {
      _ref.read(liveCustomEmojiProvider.notifier).ingestEmojiTags(tags);
    }
    final target = _tagValue(tags, 'e');
    if (target == null) return;
    final pubkey = rumor['pubkey'] as String? ?? '';
    final content = rumor['content'] as String? ?? '';
    final ts = (rumor['created_at'] as num?)?.toInt() ?? 0;
    final action =
        tags.any((t) => t.length > 1 && t[0] == 'action' && t[1] == 'remove');
    final batchTag = _tagValue(tags, 'batch');
    if (batchTag != null && batchTag.isNotEmpty) {
      List<dynamic>? extra;
      try {
        final decoded = jsonDecode(batchTag);
        if (decoded is List) extra = decoded;
      } catch (_) {}
      if (extra != null) {
        final hexRe = RegExp(r'^[0-9a-f]{64}$', caseSensitive: false);
        for (final raw in extra.take(64)) {
          if (raw is! Map) continue;
          final e = raw['e'];
          final c = raw['c'];
          if (e is! String || !hexRe.hasMatch(e)) continue;
          if (c is! String || c.isEmpty) continue;
          final rest = Map<String, dynamic>.from(rumor);
          rest['content'] = c;
          rest['tags'] = [
            for (final t in tags)
              if (t.isNotEmpty &&
                  t[0] != 'e' &&
                  t[0] != 'action' &&
                  t[0] != 'batch')
                t,
            ['e', e],
            if (raw['a'] == 'remove') ['action', 'remove'],
          ];
          _onPrivateReaction(rest, appState, wrapId);
        }
      }
    }
    // The reacted message's author; group reactions also carry `g` for routing.
    final targetAuthor = _tagValue(tags, 'p') ?? '';
    final groupId = _tagValue(tags, 'g');
    final kindTag = _tagValue(tags, 'k');
    if (groupId == null) appState.notePeerActivity(pubkey, ts * 1000);
    if (groupId != null) {
      final group = appState.groupById(groupId);
      if (group == null || !GroupLogic.isMember(group, pubkey)) return;
    }
    final synthetic = NostrEvent(
      pubkey: pubkey,
      createdAt: ts,
      kind: EventKind.reaction,
      tags: [
        ['e', target],
        ['p', targetAuthor.isNotEmpty ? targetAuthor : pubkey],
        if (kindTag != null) ['k', kindTag],
        if (groupId != null) ['g', groupId],
        if (action) ['action', 'remove'],
        // Keep the rumor's NIP-30 emoji tags on the synthetic event.
        for (final t in tags)
          if (t.length >= 3 && t[0] == 'emoji') ['emoji', t[1], t[2]],
      ],
      content: content,
    );
    appState.ingestEvent(synthetic);

    // Notify when someone reacts to our PM/group message; skip removals.
    if (!action) {
      final alert = NotifyView.reactionId(wrapId, target);
      _maybeNotifyReaction(
        messageId: target,
        reactorPubkey: pubkey,
        targetAuthorPubkey: targetAuthor,
        emoji: content,
        tsSec: ts,
        eventId: alert.eventId.isEmpty ? null : alert.eventId,
        stableId: alert.stable,
        route: groupId ?? pubkey,
        sourceKey: groupId != null
            ? GroupLogic.groupStorageKey(groupId)
            : PmLogic.pmStorageKey(pubkey),
      );
    }
  }

  /// Accrues a gift-wrapped private zap (`e`, `p`, `bolt11` tags) to the zapped message.
  void _onPrivateZap(
      Map<String, dynamic> rumor, AppStateNotifier appState, String wrapId) {
    final tags = _tags(rumor);
    final messageId = _tagValue(tags, 'e');
    final bolt11 = _tagValue(tags, 'bolt11');
    if (_tagValue(tags, 'scruple') != null) {
      _onPrivateScrupleZap(rumor, tags, appState, wrapId);
      return;
    }
    if (_tagValue(tags, 'ecash') != null) {
      _onPrivateEcashZap(rumor, tags, appState, wrapId);
      return;
    }
    if (messageId == null) {
      _onPrivateProfileZap(rumor, wrapId);
      return;
    }
    if (bolt11 == null) return;
    final amount = ZapLogic.parseAmountFromBolt11(bolt11);
    if (amount == null) return;
    final zapper = rumor['pubkey'] as String? ?? '';
    final zapGroup = _tagValue(tags, 'g');
    if (zapGroup != null) {
      final group = appState.groupById(zapGroup);
      if (group == null || !GroupLogic.isMember(group, zapper)) return;
    }
    // Zapper-signed, so unverified; bolt11 dedup lets a verified self-record upgrade it without double-counting.
    final counted = appState.recordMessageZap(
      messageId: messageId,
      zapperPubkey: zapper,
      amountSats: amount,
      dedupKey: ZapLogic.dedupKey(bolt11: bolt11, eventId: ''),
      verified: false,
    );
    // Resolve the zapper's avatar.
    if (zapper.isNotEmpty) _maybeBackfillProfiles(zapper);
    // Notify only on a freshly counted zap to us from someone else.
    if (counted && zapper.isNotEmpty) {
      final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
      final pTag = _tagValue(tags, 'p');
      if (self.isNotEmpty && pTag == self && zapper != self) {
        final alert = NotifyView.reactionId(wrapId, messageId);
        _maybeNotifyZapToMessage(
          messageId: messageId,
          amountSats: amount,
          zapperPubkey: zapper,
          tsSec: (rumor['created_at'] as num?)?.toInt() ?? 0,
          eventId: alert.eventId.isEmpty ? null : alert.eventId,
          stableId: alert.stable,
        );
      }
    }
  }

  void _onPrivateScrupleZap(Map<String, dynamic> rumor, List<List<String>> tags,
      AppStateNotifier appState, String wrapId) {
    final zapper = rumor['pubkey'] as String? ?? '';
    final groupId = _tagValue(tags, 'g');
    if (groupId != null) {
      final group = appState.groupById(groupId);
      if (group == null || !GroupLogic.isMember(group, zapper)) return;
    }
    scrupleZaps.onPrivate(rumor, wrapId);
    if (zapper.isNotEmpty) _maybeBackfillProfiles(zapper);
  }

  void _onPrivateEcashZap(Map<String, dynamic> rumor, List<List<String>> tags,
      AppStateNotifier appState, String wrapId) {
    final zap = readEcashZap(tags);
    final zapper = rumor['pubkey'] as String? ?? '';
    if (zap == null || zapper.isEmpty) return;
    final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
    final groupId = _tagValue(tags, 'g');
    if (groupId != null) {
      final group = appState.groupById(groupId);
      if (group == null || !GroupLogic.isMember(group, zapper)) return;
    } else if (zapper != self && !_sharesPrivateChat(zapper)) {
      return;
    }
    if (_ref.read(appStateProvider).blockedUsers.contains(zapper)) return;
    final counted = appState.recordMessageZap(
      messageId: zap.messageId,
      zapperPubkey: zapper,
      amountSats: zap.sats,
      dedupKey: zap.key,
    );
    _maybeBackfillProfiles(zapper);
    if (!counted || zapper == self || zap.recipient != self) return;
    final alert = NotifyView.reactionId(wrapId, zap.messageId);
    _maybeNotifyZapToMessage(
      messageId: zap.messageId,
      amountSats: zap.sats,
      zapperPubkey: zapper,
      tsSec: (rumor['created_at'] as num?)?.toInt() ?? 0,
      eventId: alert.eventId.isEmpty ? null : alert.eventId,
      stableId: alert.stable,
    );
  }

  bool _sharesPrivateChat(String pubkey) {
    final s = _ref.read(appStateProvider);
    return s.pmConversations.any((c) => c.pubkey == pubkey) ||
        s.groups.any((g) => GroupLogic.isMember(g, pubkey));
  }

  void privateEcashZap({
    required ScrupleZapPlace place,
    required String messageId,
    required String recipient,
    required int sats,
  }) {
    final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
    if (self.isEmpty ||
        messageId.isEmpty ||
        (place.group.isEmpty && place.peer.isEmpty)) {
      return;
    }
    final zap = EcashZapNote(messageId, recipient, sats, newEcashZapKey());
    _ref.read(appStateProvider.notifier).recordMessageZap(
          messageId: messageId,
          zapperPubkey: self,
          amountSats: sats,
          dedupKey: zap.key,
        );
    unawaited(
      wrapPrivateZap(
        ecashZapTags(place, zap),
        group: place.group,
        to: [if (place.group.isEmpty) ...[self, place.peer]],
      ).then((_) {}, onError: (_) {}),
    );
  }

  late final ScrupleZaps scrupleZaps = ScrupleZaps(_ScrupleHost(this));

  ScrupleZapPlace scrupleZapPlace(String messageId) {
    final app = _ref.read(appStateProvider);
    final view = app.view;
    if (view.kind == ViewKind.group) return ScrupleZapPlace(group: view.id);
    if (view.kind == ViewKind.pm) return ScrupleZapPlace(peer: view.id);
    final sent =
        _ref.read(appStateProvider.notifier).messageById(messageId)?.eventKind;
    final geo = app.channels
        .any((c) => c.key == view.id.toLowerCase() && c.isGeohash);
    final kind = sent == EventKind.geoChannel || sent == EventKind.namedChannel
        ? sent!
        : geo
            ? EventKind.geoChannel
            : EventKind.namedChannel;
    return ScrupleZapPlace(
      public: RegExp(r'^[0-9a-f]{64}$').hasMatch(messageId) &&
          !isBluetoothMeshChannel(view.id.toLowerCase()),
      kind: '$kind',
      geohash: geo ? view.id : '',
      channel: geo ? '' : view.id,
    );
  }

  Future<void> wrapPrivateZap(
    List<List<String>> tags, {
    String group = '',
    List<String> to = const [],
  }) async {
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null) return;
    final chat = group.isEmpty
        ? null
        : _ref.read(appStateProvider.notifier).groupById(group);
    if (group.isNotEmpty && chat == null) return;
    final keys = chat == null ? null : _groups?.keysFor(chat.id);
    final recipients = [
      for (final pk in chat?.members ?? to)
        if (!_isAnonBotPubkey(pk)) pk,
    ];
    if (recipients.isEmpty) return;
    await service.publishGiftWrappedRumor(
      rumor: UnsignedEvent(
        pubkey: identity.pubkey,
        createdAt: DateTime.now().millisecondsSinceEpoch ~/ 1000,
        kind: EventKind.zapReceipt,
        tags: [
          if (chat != null) ['g', chat.id],
          ...tags,
        ],
        content: '',
      ),
      recipients: recipients,
      encryptTo: keys == null
          ? null
          : (pk) => keys.encryptionPubkeyFor(pk, identity.pubkey),
      onWrap: _archiveSentWrap,
    );
  }

  void _notifyScrupleZap({
    required String messageId,
    required String from,
    required int grains,
    required int at,
    required String eventId,
  }) {
    final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
    final state = _ref.read(appStateProvider);
    if (self.isEmpty || from.isEmpty || from == self) return;
    if (!_notificationsEnabled || state.isPersonHidden(from)) return;
    if (_notifyFriendsOnly && !state.isFriend(from)) return;
    final amount = xsl(grains);
    final zapped = _zappedMessage(messageId);
    final text = zapped.preview;
    final alert = messageId.isEmpty
        ? (eventId: eventId, stable: true)
        : NotifyView.reactionId(eventId, messageId);
    _dispatchNotification(
      title: _nymDisplayFor(from),
      body: messageId.isEmpty
          ? tr('zapped you {amount}', {'amount': amount})
          : text.isEmpty
              ? tr('zapped {amount} to your message', {'amount': amount})
              : tr('zapped {amount} to: "{text}"',
                  {'amount': amount, 'text': text}),
      senderPubkey: from,
      isFriend: state.isFriend(from),
      isMention: false,
      historyType: 'reaction',
      route: from,
      eventId: alert.eventId.isEmpty ? null : alert.eventId,
      stableId: alert.stable,
      tsMs: at * 1000,
      contextLabel: 'Zap',
      silent: _silentForAlert(at * 1000),
      toastKind: 'zap',
      source: messageId.isEmpty ? PmLogic.pmStorageKey(from) : zapped.source,
    );
  }

  void _onPrivateProfileZap(Map<String, dynamic> rumor, String wrapId) {
    final tags = _tags(rumor);
    final bolt11 = _tagValue(tags, 'bolt11');
    final zapper = rumor['pubkey'] as String? ?? '';
    final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
    if (bolt11 == null || self.isEmpty || zapper.isEmpty || zapper == self) {
      return;
    }
    if (_tagValue(tags, 'k') != '0' || _tagValue(tags, 'p') != self) return;
    final state = _ref.read(appStateProvider);
    final known = state.pmConversations.any((c) => c.pubkey == zapper) ||
        state.groups.any((g) => GroupLogic.isMember(g, zapper));
    if (!known || state.isPersonHidden(zapper)) return;
    final amount = ZapLogic.parseAmountFromBolt11(bolt11);
    if (amount == null || amount <= 0) return;
    if (!_profileZapReceipts.add(ZapLogic.dedupKey(bolt11: bolt11, eventId: ''))) {
      return;
    }
    if (!_notificationsEnabled) return;
    if (_notifyFriendsOnly && !state.isFriend(zapper)) return;
    final tsMs = ((rumor['created_at'] as num?)?.toInt() ?? 0) * 1000;
    _dispatchNotification(
      title: _nymDisplayFor(zapper),
      body: tr('⚡ zapped {sats} sats to your profile',
          {'sats': _abbreviateSats(amount)}),
      senderPubkey: zapper,
      isFriend: state.isFriend(zapper),
      isMention: false,
      historyType: 'reaction',
      route: zapper,
      eventId: wrapId,
      stableId: true,
      tsMs: tsMs,
      silent: _silentForAlert(tsMs),
      toastKind: 'zap',
      source: PmLogic.pmStorageKey(zapper),
    );
  }

  /// Ids of zap receipts we published, so their echo is ignored; capped.
  final Set<String> _ownPublishedZapIds = <String>{};

  /// Accrues a public zap receipt to our message, verified when authored by the LNURL provider; deduped by bolt11.
  void _onPublicZapReceipt(NostrEvent event, AppStateNotifier appState) {
    if (event.kind == EventKind.scrupleTip) {
      if (kScrupleOn) unawaited(scrupleZaps.onTip(event));
      return;
    }
    // Ignore the receipt we just published ourselves echoing back.
    if (_ownPublishedZapIds.contains(event.id)) return;
    if (_ref.read(appStateProvider).blockedUsers.contains(event.pubkey)) return;

    // Archive to D1 for `zap-get` backfill; scope gating lives in [ZapArchive.archive].
    final claimedZapper = ZapArchive.claimedZapper(event);
    final zapperBlocked = claimedZapper.isNotEmpty &&
        claimedZapper != (_service?.selfPubkey ?? _identity?.pubkey ?? '') &&
        _ref.read(appStateProvider).blockedUsers.contains(claimedZapper);
    if (event.tagValue('bolt11') != null && !zapperBlocked) {
      _zapArchive?.archive(event);
    }

    final info = ZapLogic.parseReceipt(event);
    if (info == null) {
      // No `e` tag: a profile zap to us still notifies; everything else is dropped.
      final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
      if (event.tagValue('e') == null &&
          self.isNotEmpty &&
          event.tagValue('p') == self) {
        _maybeNotifyProfileZap(event);
      }
      return;
    }
    final messageId = info.messageId;
    final amount = info.amountSats;
    final recipientPubkey = info.recipientPubkey;
    final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';

    // Verified when the receipt author is the recipient's LNURL provider.
    _getZapProviderPubkey(recipientPubkey).then((providerPubkey) {
      final verified = providerPubkey != null &&
          event.pubkey.toLowerCase() == providerPubkey;
      final zapper =
          ContentFilter.zapper(info.zapperPubkey, event.pubkey, verified);
      if (_ref.read(appStateProvider).blockedUsers.contains(zapper)) return;
      final counted = appState.recordMessageZap(
        messageId: messageId,
        zapperPubkey: zapper,
        amountSats: amount,
        dedupKey: info.dedupKey, // 'b:'+bolt11.toLowerCase()
        verified: verified,
      );
      if (zapper.isNotEmpty) _maybeBackfillProfiles(zapper);
      // Notify on a fresh zap to us from someone else when verified or the recipient has no provider.
      if (counted &&
          self.isNotEmpty &&
          recipientPubkey == self &&
          zapper != self &&
          (verified || providerPubkey == null)) {
        _maybeNotifyZapToMessage(
          messageId: messageId,
          amountSats: amount,
          zapperPubkey: zapper,
          tsSec: event.createdAt,
          eventId: event.id,
          stableId: true,
          channelHint: _eventChannelTag(event),
        );
      }
    }).catchError((_) {});
  }

  /// recipient → lowercased LNURL provider pubkey, or null.
  final Map<String, String?> _zapProviderPubkeys = {};
  final Map<String, Future<String?>> _zapProviderLookups = {};

  /// Resolves [recipientPubkey]'s LNURL provider pubkey (cached, deduped); null when unavailable.
  Future<String?> _getZapProviderPubkey(String? recipientPubkey) async {
    if (recipientPubkey == null || recipientPubkey.isEmpty) return null;
    if (_zapProviderPubkeys.containsKey(recipientPubkey)) {
      return _zapProviderPubkeys[recipientPubkey];
    }
    final inflight = _zapProviderLookups[recipientPubkey];
    if (inflight != null) return inflight;
    final lookup = () async {
      try {
        final lnAddress = _ref
            .read(appStateProvider)
            .users[recipientPubkey]
            ?.profile
            ?.lightningAddress;
        if (lnAddress == null || lnAddress.isEmpty) return null;
        final params = await Lnurl.fetchPayParams(lnAddress);
        final pk = params.nostrPubkey;
        if (params.allowsNostr &&
            pk != null &&
            RegExp(r'^[0-9a-f]{64}$', caseSensitive: false).hasMatch(pk)) {
          return pk.toLowerCase();
        }
        return null;
      } catch (_) {
        return null;
      }
    }();
    _zapProviderLookups[recipientPubkey] = lookup;
    final pk = await lookup;
    _zapProviderLookups.remove(recipientPubkey);
    _zapProviderPubkeys[recipientPubkey] = pk;
    return pk;
  }

  // Call signaling (kind 25053); transport only.

  void Function(Map<String, dynamic> rumor)? _callSignalHandler;

  /// Registers the handler that receives decoded call-signaling rumors.
  void setCallSignalHandler(void Function(Map<String, dynamic> rumor)? fn) {
    _callSignalHandler = fn;
  }

  void deliverCallSignal(Map<String, dynamic> rumor) =>
      _callSignalHandler?.call(rumor);

  Future<Map<String, dynamic>?> callIceRelays(String callTag) async =>
      _storageSync?.callIce(callTag);

  void Function()? _callNetworkHandler;

  void setCallNetworkHandler(void Function()? fn) => _callNetworkHandler = fn;

  /// Gift-wraps a call-signaling rumor to [to] (no self-copy); [groupId] wraps to the group ephemeral key when known.
  Future<bool> sendCallSignal({
    required String to,
    required Map<String, dynamic> payload,
    String? groupId,
  }) async {
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null) return false;
    if (to != identity.pubkey &&
        _ref.read(appStateProvider).blockedUsers.contains(to)) {
      return false;
    }
    final content = <String, dynamic>{...payload, 'nym': identity.nym};
    // Group signals ride the group ephemeral key, falling back to the durable key.
    String Function(String)? encryptTo;
    if (groupId != null && groupId.isNotEmpty && _groups != null) {
      final group = _ref.read(appStateProvider.notifier).groupById(groupId);
      if (group != null) {
        final ek = _groups!.keysFor(group.id);
        encryptTo = (pk) => ek.encryptionPubkeyFor(pk, identity.pubkey);
      }
    }
    return service.publishCallSignal(
      to: to,
      content: content,
      encryptTo: encryptTo,
    );
  }

  // Outbound: composer send and entry points.

  /// Sends [text] to the current view: optimistic echo, then publish.
  Future<void> sendCurrent(String text, {String? quoteSource}) async {
    final trimmed = _stripHiddenEmoji(text).trim();
    if (trimmed.isEmpty) return;

    // Route slash commands to the command handler.
    if (isCommandLine(trimmed)) {
      _dispatcher.handle(trimmed);
      return;
    }

    // `?` commands and @Nymbot mentions in a channel route to the bot.
    if (shouldRouteToBot(trimmed)) {
      await routeToBot(trimmed);
      return;
    }

    await _sendMessageContent(trimmed, quoteSource: quoteSource);
  }

  final Set<AnonLane> _anonLanes = <AnonLane>{};

  AnonLane _openAnonLane() {
    final direct =
        _ref.read(keyValueStoreProvider).getBool(StorageKeys.relayDirectMode);
    final blocked = List<String>.of(_ref.read(blockedRelaysProvider));
    final poolFactory = debugPoolFactory;
    final lane = AnonLane(() => PoolSendAsTransport(
          direct: direct,
          blocked: blocked,
          pool: poolFactory == null ? null : (_, _, _) => poolFactory(),
        ));
    _anonLanes.add(lane);
    return lane;
  }

  void _closeAnonLane(AnonLane lane) {
    _anonLanes.remove(lane);
    unawaited(lane.close());
  }

  AnonLane? _anonDmLane;
  int _anonDmHolds = 0;
  Timer? _anonDmIdle;

  bool publishAnonLaneEvent(NostrEvent event) {
    if (_identity == null) return false;
    _anonDmIdle?.cancel();
    _anonDmIdle = null;
    var lane = _anonDmLane;
    if (lane == null || lane.closed || !_anonLanes.contains(lane)) {
      lane = _anonDmLane = _openAnonLane();
      _anonDmHolds = 0;
    }
    final held = lane;
    _anonDmHolds++;
    unawaited(held
        .publish(event)
        .then<void>((_) {}, onError: (Object _) {})
        .whenComplete(() => _releaseAnonDmLane(held)));
    return true;
  }

  void _releaseAnonDmLane(AnonLane lane) {
    if (!identical(_anonDmLane, lane)) return;
    if (_anonDmHolds > 0) _anonDmHolds--;
    if (_anonDmHolds > 0) return;
    _anonDmIdle?.cancel();
    _anonDmIdle = Timer(const Duration(seconds: 10), () {
      _anonDmIdle = null;
      if (!identical(_anonDmLane, lane) || _anonDmHolds > 0) return;
      _anonDmLane = null;
      _closeAnonLane(lane);
    });
  }

  void _closeAnonLanes() {
    _anonDmIdle?.cancel();
    _anonDmIdle = null;
    _anonDmLane = null;
    _anonDmHolds = 0;
    final lanes = _anonLanes.toList();
    _anonLanes.clear();
    for (final lane in lanes) {
      unawaited(lane.close());
    }
  }

  SendAsService? _sendAsSvc;
  final Set<String> _sendAsIds = <String>{};
  final Map<String, _SendAsRetry> _sendAsRetries = {};
  final Map<String, _SendAsRetry> _sendAsInFlight = {};

  @visibleForTesting
  SendAsService Function()? sendAsServiceFactory;

  SendAsService get sendAsService => _sendAsSvc ??= sendAsServiceFactory?.call() ??
      SendAsService(
        accounts: () => _ref.read(accountsProvider),
        prefs: () => _ref.read(sharedPrefsProvider.future),
        direct: () => _ref
            .read(keyValueStoreProvider)
            .getBool(StorageKeys.relayDirectMode),
      );

  bool isSendAsEvent(String id) => _sendAsIds.contains(id);

  bool get sendAsOnline => _ref.read(appStateProvider).connectedRelays > 0;

  Future<List<SendAsRow>> sendAsMenuRows(String content,
      {bool quotePending = false}) async {
    final index = _ref.read(accountsProvider)?.changes.value;
    if (index == null || index.accounts.length < 2) return const [];
    final accounts = await sendAsService.probe();
    return sendAsRows(
      activeId: index.active,
      accounts: accounts,
      online: sendAsOnline,
      needsNymbot: needsAiConsent(content),
      quotePending: quotePending,
    );
  }

  Future<SendAsResult> sendChannelAs(String accountId, String content,
      {String? draft}) async {
    final trimmed = content.trim();
    final state = _ref.read(appStateProvider);
    final view = state.view;
    if (trimmed.isEmpty ||
        view.kind != ViewKind.channel ||
        isCommandLine(trimmed) ||
        PanicWipe.inProgress ||
        _identity == null) {
      return const SendAsResult.refused();
    }
    final mesh = isBluetoothMeshView(view) ||
        (_ref
                .read(meshControllerProvider.notifier)
                .bridge
                ?.shouldSendOverMesh(view) ??
            false);
    if (mesh) return const SendAsResult.refused();
    _lapseTyping(view);
    final svc = sendAsService;
    final sender = await svc.resolve(accountId);
    if (sender == null) {
      return const SendAsResult.refused(SendAsStrings.removed);
    }
    var keep = false;
    var placeholder = '';
    final appState = _ref.read(appStateProvider.notifier);
    try {
      if (!sendAsOnline) {
        return SendAsResult.refused(SendAsStrings.offline, sender.label);
      }
      final needsBot = needsAiConsent(trimmed);
      if (needsBot && sender.stash.aiConsent != 'allowed') {
        return SendAsResult.refused(SendAsStrings.nymbot, sender.label);
      }
      String? threadRoot;
      final at = _ref.read(activeThreadProvider);
      if (at != null && at.view == view && appThreadsEnabled) {
        threadRoot = at.rootId;
      }
      final botTarget = needsBot ? _threadBotTarget(trimmed) : null;
      final echo = appState.sendLocal(
        _isGeoView(view) ? lineQuote(trimmed) : trimmed,
        pubkeyOverride: sender.pubkey,
        authorOverride: sender.nym,
        threadRoot: threadRoot,
        viewOverride: view,
        own: false,
      );
      placeholder = echo?.id ?? '';
      if (placeholder.isNotEmpty) {
        _sendAsInFlight[placeholder] = _SendAsRetry(
          accountId: accountId,
          view: view,
          content: trimmed,
          threadRoot: threadRoot,
          request: null,
          event: null,
          builtAtMs: 0,
          draft: draft ?? trimmed,
        );
      }
      final request = needsBot
          ? await _botChannelRequest(trimmed, botTarget,
              sendAsSelf: _identity?.pubkey ?? state.selfPubkey)
          : null;
      final panic = await _sendAsPanicCheck(svc, sender);
      if (panic.wipe != null) {
        appState.dropSendAsPlaceholder(placeholder);
        return SendAsResult.refused(SendAsStrings.removed, sender.label);
      }
      if (panic.timedOut) {
        appState.markOptimisticFailed(placeholder);
        if (placeholder.isNotEmpty) {
          _sendAsRetries[placeholder] = _SendAsRetry(
            accountId: accountId,
            view: view,
            content: trimmed,
            threadRoot: threadRoot,
            request: request,
            event: null,
            builtAtMs: 0,
            checked: false,
            draft: draft ?? trimmed,
          );
        }
        return SendAsResult.failed(sender.label, placeholder, 'timeout');
      }
      final badge = await svc.badgeFor(sender);
      if (PanicWipe.inProgress || !svc.stillListed(sender)) {
        appState.dropSendAsPlaceholder(placeholder);
        return SendAsResult.refused(SendAsStrings.removed, sender.label);
      }
      final event = await _buildSendAs(sender, view, trimmed, threadRoot, badge);
      final job = _SendAsRetry(
        accountId: accountId,
        view: view,
        content: trimmed,
        threadRoot: threadRoot,
        request: request,
        event: event,
        builtAtMs: DateTime.now().millisecondsSinceEpoch,
        draft: draft ?? trimmed,
      );
      if (_sendAsInFlight.containsKey(placeholder)) {
        _sendAsInFlight[placeholder] = job;
      }
      final result = await _publishSendAs(sender, job, placeholder);
      keep = result.ok;
      return result;
    } finally {
      _sendAsInFlight.remove(placeholder);
      if (!keep) sender.wipe();
      if (!keep &&
          placeholder.isNotEmpty &&
          !_sendAsRetries.containsKey(placeholder)) {
        appState.dropSendAsPlaceholder(placeholder);
      }
    }
  }

  @visibleForTesting
  Duration sendAsPanicWait = const Duration(seconds: 8);

  Future<({bool timedOut, String? wipe})> _sendAsPanicCheck(
      SendAsService svc, SendAsSender sender) async {
    try {
      final wipe = await svc.panicVerdict(sender).timeout(sendAsPanicWait);
      return (timedOut: false, wipe: wipe);
    } on TimeoutException {
      return (timedOut: true, wipe: null);
    }
  }

  bool _isGeoView(ChatView view) =>
      view.kind == ViewKind.channel &&
      _ref
          .read(appStateProvider)
          .channels
          .any((c) => c.key == view.id.toLowerCase() && c.isGeohash);

  Future<NostrEvent> _buildSendAs(SendAsSender sender, ChatView view,
      String content, String? threadRoot, String? badge) {
    final isGeo = _isGeoView(view);
    return NostrService.buildChannelMessage(
      signer: sender.signer,
      channelKey: view.id,
      content: content,
      nym: sender.nym,
      geohash: isGeo ? view.id : null,
      badge: badge,
      emojiTags: [
        ...sender.stash.emojiTagsFor(content),
        ...media_notes.imetaTagsForContent(
            content, _ref.read(mediaFallbacksProvider).fallbacksFor),
        ...quoteTagsForContent(content),
      ],
      powDifficulty: sender.powDifficulty,
      threadRoot: threadRoot,
    );
  }

  List<String> _sendAsGeoRelays(NostrEvent event) {
    final g = event.tagValue('g');
    if (g == null || g.isEmpty) return const [];
    try {
      return [
        for (final r in _service?.closestGeoRelays(g) ?? const <GeoRelay>[])
          r.url,
      ];
    } catch (_) {
      return const [];
    }
  }

  Future<SendAsResult> _publishSendAs(
      SendAsSender sender, _SendAsRetry job, String placeholder) async {
    final svc = sendAsService;
    final appState = _ref.read(appStateProvider.notifier);
    if (PanicWipe.inProgress || !svc.stillListed(sender)) {
      appState.dropSendAsPlaceholder(placeholder);
      return SendAsResult.refused(SendAsStrings.removed, sender.label);
    }
    final event = job.event!;
    _sendAsIds.add(event.id);
    if (_sendAsIds.length > 500) _sendAsIds.remove(_sendAsIds.first);
    final ok = await svc.publish(sender, event,
        geoRelays: _sendAsGeoRelays(event));
    if (!ok.accepted) {
      appState.markOptimisticFailed(placeholder);
      if (placeholder.isNotEmpty) _sendAsRetries[placeholder] = job;
      return SendAsResult.failed(sender.label, placeholder, ok.message);
    }
    _sendAsRetries.remove(placeholder);
    appState.awaitSendAsEcho(placeholder, event.id);
    unawaited(_afterSendAs(sender, job));
    return SendAsResult.sent(sender.label, event.id);
  }

  Future<void> _afterSendAs(SendAsSender sender, _SendAsRetry job) async {
    final svc = sendAsService;
    sender.wipe();
    final request = job.request;
    if (request == null) return;
    final storageKey = job.view.storageKey;
    final geo = _sendAsGeoRelays(job.event!);
    final run = _botChannelRunBegin(storageKey);
    final outcome = await _botChannelExchange(
      {...request, 'senderNym': sender.label, 'askerPubkey': sender.pubkey},
      storageKey,
      run,
      open: svc.botChannelLines,
      publish: (e) => svc.publishPlain(sender, e,
          geoRelays: e.kind == EventKind.geoChannel ? geo : const []),
    );
    _botChannelRunEnd(run);
    if (!outcome.answered) _botChannelFailureNotice(outcome);
  }

  Future<SendAsResult> retrySendAs(String placeholder) async {
    final job = _sendAsRetries.remove(placeholder);
    if (job == null || PanicWipe.inProgress) {
      return const SendAsResult.refused();
    }
    final appState = _ref.read(appStateProvider.notifier);
    final svc = sendAsService;
    final sender = await svc.resolve(job.accountId);
    if (sender == null) {
      appState.dropSendAsPlaceholder(placeholder);
      return const SendAsResult.refused(SendAsStrings.removed);
    }
    var keep = false;
    try {
      appState.markSendAsPending(placeholder);
      var next = job;
      if (!job.checked) {
        final panic = await _sendAsPanicCheck(svc, sender);
        if (panic.wipe != null) {
          appState.dropSendAsPlaceholder(placeholder);
          return SendAsResult.refused(SendAsStrings.removed, sender.label);
        }
        if (panic.timedOut) {
          appState.markOptimisticFailed(placeholder);
          _sendAsRetries[placeholder] = job;
          return SendAsResult.failed(sender.label, placeholder, 'timeout');
        }
      }
      final age = DateTime.now().millisecondsSinceEpoch - job.builtAtMs;
      if (job.event == null ||
          age >= const Duration(minutes: 10).inMilliseconds) {
        final badge = await svc.badgeFor(sender);
        next = job.rebuilt(await _buildSendAs(
            sender, job.view, job.content, job.threadRoot, badge));
      }
      final result = await _publishSendAs(sender, next, placeholder);
      keep = result.ok;
      return result;
    } finally {
      if (!keep) sender.wipe();
    }
  }

  void dropSendAsRetry(String placeholder) {
    _sendAsRetries.remove(placeholder);
  }

  Future<void> _closeSendAs({Duration? settle, String? targetId}) async {
    final svc = _sendAsSvc;
    _sendAsSvc = null;
    if (svc != null && settle != null) {
      try {
        await svc.settle(settle);
      } catch (_) {}
    }
    final open = [..._sendAsInFlight.values];
    final failed = [..._sendAsRetries.values];
    _sendAsInFlight.clear();
    _sendAsRetries.clear();
    if (svc != null) await svc.closeAll();
    if (targetId == null) return;
    try {
      await _carrySendAs(open, failed, targetId);
    } catch (_) {}
  }

  Future<void> _carrySendAs(List<_SendAsRetry> open, List<_SendAsRetry> failed,
      String targetId) async {
    final index = _ref.read(accountsProvider)?.changes.value;
    final owner = index?.active ?? '';
    final target = index?.byId(targetId);
    final carry = <_SendAsRetry>[];
    for (final j in open) {
      final ev = j.event;
      if (ev != null &&
          target != null &&
          targetId != owner &&
          j.accountId == targetId &&
          ev.pubkey == target.pubkey) {
        carry.add(j);
      } else {
        ComposerDrafts.keep(
            ComposerDrafts.keyFor(j.view, owner: owner), j.draft);
      }
    }
    for (final j in failed) {
      ComposerDrafts.keep(ComposerDrafts.keyFor(j.view, owner: owner), j.draft);
    }
    if (carry.isEmpty || target == null) return;
    final handed = await _handOutbox(targetId, target.pubkey, {
      'e': [
        for (final j in carry)
          {'ev': j.event!.toJson(), 't': WrapTier.critical, 'dm': false},
      ],
      'r': const <Object>[],
    });
    if (handed) return;
    for (final j in carry) {
      ComposerDrafts.keep(ComposerDrafts.keyFor(j.view, owner: owner), j.draft);
    }
  }

  Future<bool> _handOutbox(
      String accountId, String pubkey, Map<dynamic, dynamic> entry) async {
    if (PanicWipe.inProgress) return false;
    try {
      final prefs = await _ref.read(sharedPrefsProvider.future);
      if (PanicWipe.inProgress) return false;
      return await SwitchOutboxStash(prefs, accountId).add(pubkey, entry);
    } catch (_) {
      return false;
    }
  }

  Future<void> _handForeignOutbox(NostrService service,
      List<(String, String, Map<dynamic, dynamic>)> moves) async {
    var moved = false;
    for (final (id, pubkey, entry) in moves) {
      if (!await _handOutbox(id, pubkey, entry)) continue;
      _foreignOutbox?.remove(pubkey);
      moved = true;
    }
    if (moved && identical(_service, service)) {
      unawaited(_syncSwitchOutbox());
    }
  }

  @visibleForTesting
  Future<Map<String, dynamic>?> debugSwitchOutbox() => _readSwitchOutbox();

  // PM auto-retry: re-publish unacked PMs every 5s up to 3 times; a missing receipt means offline, not failure.

  /// Re-send cadence and cap.
  static const int _kDmRetryCheckMs = 5000;
  static const int _kDmRetryMaxAttempts = 3;

  /// Sent-but-unacked PMs keyed by `nymMessageId`.
  final Map<String, _PendingDm> _pendingDms = <String, _PendingDm>{};

  static const int _kSwitchOutboxCap = 2000;
  static const int _kForeignOutboxCap = 8;
  static const int _kForeignOutboxTtlMs = 7 * 24 * 60 * 60 * 1000;

  final List<UnsentEvent> _carried = <UnsentEvent>[];
  Map<String, dynamic>? _foreignOutbox;
  Timer? _switchOutboxTimer;
  SealedKeyValue? _switchOutboxSealed;

  SealedKeyValue _switchOutboxStore() =>
      _switchOutboxSealed ??= SealedKeyValue(_ref.read(keyValueStoreProvider),
          blocked: () => PanicWipe.inProgress);

  static Map<String, dynamic> _encodeOwnerOutbox(
      Iterable<UnsentEvent> events,
      Iterable<MapEntry<String, _PendingDm>> rumors) {
    return {
      'e': [
        for (final u in events)
          {
            'ev': u.event.toJson(),
            't': u.tier,
            'dm': u.dm,
          },
      ],
      'r': [
        for (final r in rumors)
          {
            'id': r.key,
            'to': r.value.recipientPubkey,
            'r': r.value.rumor.toJson(),
            if (r.value.bitchatIds.isNotEmpty) 'b': r.value.bitchatIds,
          },
      ],
    };
  }

  @visibleForTesting
  static Map<String, dynamic> encodeOwnerOutboxForTest(
          Iterable<UnsentEvent> events) =>
      _encodeOwnerOutbox(events, const []);

  @visibleForTesting
  static List<UnsentEvent> decodeOutboxEventsForTest(Object? raw) =>
      _decodeOutboxEvents(raw);

  @visibleForTesting
  static List<List<String>> outboxBitchatIdsRoundTripForTest(
      List<(String, String, UnsignedEvent, List<String>)> pending) {
    final encoded = _encodeOwnerOutbox(const [], [
      for (final (id, to, rumor, ids) in pending)
        MapEntry(
            id,
            _PendingDm(
                rumor: rumor,
                recipientPubkey: to,
                lastAttemptMs: 0,
                bitchatIds: ids)),
    ]);
    return [
      for (final r in _decodeOutboxRumors(jsonDecode(jsonEncode(encoded['r']))))
        r.$4
    ];
  }

  static List<UnsentEvent> _decodeOutboxEvents(Object? raw) {
    final out = <UnsentEvent>[];
    if (raw is! List) return out;
    for (final x in raw) {
      if (x is! Map || x['ev'] is! Map) continue;
      try {
        final ev = NostrEvent.fromJson(Map<String, dynamic>.from(x['ev'] as Map));
        if (ev.id.isEmpty || ev.sig.isEmpty) continue;
        final t = x['t'];
        out.add(UnsentEvent(ev,
            tier: t is int ? t : WrapTier.critical, dm: x['dm'] == true));
      } catch (_) {}
    }
    return out;
  }

  static List<(String, String, UnsignedEvent, List<String>)> _decodeOutboxRumors(
      Object? raw) {
    final out = <(String, String, UnsignedEvent, List<String>)>[];
    if (raw is! List) return out;
    for (final x in raw) {
      if (x is! Map || x['r'] is! Map) continue;
      final id = x['id'], to = x['to'];
      if (id is! String || to is! String || id.isEmpty || to.isEmpty) continue;
      final r = x['r'] as Map;
      final pubkey = r['pubkey'], kind = r['kind'], at = r['created_at'];
      if (pubkey is! String || kind is! int || at is! int) continue;
      final tags = <List<String>>[];
      final rawTags = r['tags'];
      if (rawTags is List) {
        for (final t in rawTags) {
          if (t is List) tags.add([for (final v in t) '$v']);
        }
      }
      final content = r['content'];
      final ids = x['b'];
      out.add((
        id,
        to,
        UnsignedEvent(
          pubkey: pubkey,
          createdAt: at,
          kind: kind,
          tags: tags,
          content: content is String ? content : '',
        ),
        [
          if (ids is List)
            for (final b in ids)
              if (b is String && b.isNotEmpty) b
        ],
      ));
    }
    return out;
  }

  Future<Map<String, dynamic>?> _readSwitchOutbox() async {
    final read =
        await _switchOutboxStore().readDetailed(StorageKeys.switchOutbox);
    if (read.status == SealedReadStatus.absent) return <String, dynamic>{};
    final raw = read.value;
    if (raw == null) return null;
    try {
      final j = jsonDecode(raw);
      return j is Map ? Map<String, dynamic>.from(j) : <String, dynamic>{};
    } catch (_) {
      return <String, dynamic>{};
    }
  }

  List<UnsentEvent> _currentUnsent() {
    final seen = <String>{};
    final out = <UnsentEvent>[];
    for (final u in [...?_service?.unsentEvents(), ..._carried]) {
      if (seen.add(u.event.id)) out.add(u);
    }
    return out.length > _kSwitchOutboxCap
        ? out.sublist(out.length - _kSwitchOutboxCap)
        : out;
  }

  List<MapEntry<String, _PendingDm>> _currentUnackedRumors() => [
        for (final e in _pendingDms.entries)
          if (!_isDmAcked(e.key)) e,
      ];

  Future<void> _syncSwitchOutbox() async {
    final owner = _identity?.pubkey ?? '';
    if (owner.isEmpty) return;
    final events = _currentUnsent();
    final rumors = _currentUnackedRumors();
    var all = _foreignOutbox;
    if (all == null) {
      all = await _readSwitchOutbox();
      if (all == null) return;
      final mine = all[owner];
      if (mine is Map) {
        final keep = <String>{for (final u in events) u.event.id};
        final stored = _decodeOutboxEvents(mine['e']);
        events.addAll(stored.where((u) => keep.add(u.event.id)));
        final ids = <String>{for (final r in rumors) r.key};
        for (final (id, to, rumor, bitchatIds) in _decodeOutboxRumors(mine['r'])) {
          if (!ids.add(id) || rumor.pubkey != owner) continue;
          rumors.add(MapEntry(
              id,
              _PendingDm(
                  rumor: rumor,
                  recipientPubkey: to,
                  lastAttemptMs: 0,
                  bitchatIds: bitchatIds)));
        }
      }
    }
    final next = <String, dynamic>{
      for (final e in all.entries)
        if (e.key != owner) e.key: e.value,
    };
    if (events.isNotEmpty || rumors.isNotEmpty) {
      next[owner] = _encodeOwnerOutbox(events, rumors);
    }
    final store = _switchOutboxStore();
    if (next.isEmpty) {
      store.remove(StorageKeys.switchOutbox);
    } else {
      store.write(StorageKeys.switchOutbox, jsonEncode(next));
    }
    await store.idle;
  }

  Future<void> _replaySwitchOutbox() async {
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null) return;
    final all = await _readSwitchOutbox();
    if (all == null || !identical(_service, service)) return;
    final owner = identity.pubkey;
    final index = _ref.read(accountsProvider)?.changes.value;
    final homes = <String, String>{
      if (index != null)
        for (final a in index.accounts)
          if (a.id != index.active && a.pubkey.isNotEmpty && a.pubkey != owner)
            a.pubkey: a.id,
    };
    final orphans = <String, dynamic>{};
    final unsendable = <String>[];
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    final away = <String, Map<String, List<Object?>>>{};
    void handAway(String pubkey, Object? e, Object? r) {
      final slot = away[pubkey] ??= {'e': <Object?>[], 'r': <Object?>[]};
      if (e is List) slot['e']!.addAll(e);
      if (r is List) slot['r']!.addAll(r);
    }

    var replayed = false;
    for (final entry in all.entries) {
      final v = entry.value;
      if (v is! Map) continue;
      if (entry.key != owner) {
        if (homes.containsKey(entry.key)) {
          handAway(entry.key, v['e'], v['r']);
        } else {
          for (final u in _decodeOutboxEvents(v['e'])) {
            unsendable.add(u.event.id);
          }
          final at = v['at'];
          final stamp = at is int && at <= nowMs ? at : nowMs;
          if (nowMs - stamp < _kForeignOutboxTtlMs) {
            orphans[entry.key] = <String, dynamic>{
              ...Map<String, dynamic>.from(v),
              'at': stamp,
            };
          }
        }
        continue;
      }
      for (final u in _decodeOutboxEvents(v['e'])) {
        if (!u.dm && homes.containsKey(u.event.pubkey)) {
          handAway(u.event.pubkey, [
            {'ev': u.event.toJson(), 't': u.tier, 'dm': false},
          ], null);
          continue;
        }
        if (!u.dm &&
            u.event.pubkey != owner &&
            (u.event.kind == EventKind.geoChannel ||
                u.event.kind == EventKind.namedChannel)) {
          continue;
        }
        replayed = true;
        if (u.dm) {
          service.publishDmQueued(u.event, tier: u.tier);
        } else if (!_carried.any((c) => c.event.id == u.event.id)) {
          _carried.add(u);
        }
      }
      for (final (id, to, rumor, bitchatIds) in _decodeOutboxRumors(v['r'])) {
        if (rumor.pubkey != owner || _pendingDms.containsKey(id)) continue;
        replayed = true;
        _pendingDms[id] = _PendingDm(
            rumor: rumor,
            recipientPubkey: to,
            lastAttemptMs: 0,
            bitchatIds: bitchatIds);
      }
    }
    final moves = <(String, String, Map<dynamic, dynamic>)>[
      for (final e in away.entries) (homes[e.key]!, e.key, e.value),
    ];
    final kept = orphans.entries.toList();
    final from =
        kept.length > _kForeignOutboxCap ? kept.length - _kForeignOutboxCap : 0;
    _foreignOutbox = {
      for (final e in kept.skip(from)) e.key: e.value,
      for (final e in away.entries) e.key: e.value,
    };
    if (moves.isNotEmpty) unawaited(_handForeignOutbox(service, moves));
    if (unsendable.isNotEmpty) {
      final appState = _ref.read(appStateProvider.notifier);
      for (final id in unsendable) {
        appState.markOptimisticFailed(id);
      }
    }
    if (!replayed) {
      if (all.isNotEmpty) unawaited(_syncSwitchOutbox());
      return;
    }
    if (_pendingDms.isNotEmpty) {
      _dmRetryTimer ??= Timer.periodic(
        const Duration(milliseconds: _kDmRetryCheckMs),
        (_) => _retryPendingDms(),
      );
      _retryPendingDms();
    }
    if (_carried.isNotEmpty) unawaited(_publishCarried(service));
    unawaited(_syncSwitchOutbox());
    _switchOutboxTimer?.cancel();
    _switchOutboxTimer = Timer.periodic(const Duration(seconds: 5), (_) {
      if (!identical(_service, service)) return;
      final done = _currentUnsent().isEmpty && _currentUnackedRumors().isEmpty;
      unawaited(_syncSwitchOutbox());
      if (done) {
        _switchOutboxTimer?.cancel();
        _switchOutboxTimer = null;
      }
    });
  }

  Future<void> _publishCarried(NostrService service) async {
    for (final u in List<UnsentEvent>.of(_carried)) {
      var n = 0;
      try {
        n = await service.pool.publish(u.event);
      } catch (_) {}
      if (!identical(_service, service)) return;
      if (n > 0) _carried.removeWhere((c) => c.event.id == u.event.id);
    }
  }

  // Mesh sender outbox.

  /// Sends the mesh carried while offline, published to Nostr once relays return; drops fail the bubble.
  late final MeshOutbox _meshOutbox = MeshOutbox(onDropped: (localId) {
    try {
      _ref.read(appStateProvider.notifier).markOptimisticFailed(localId);
    } catch (_) {}
    _persistMeshOutbox();
  });

  bool _meshOutboxLoaded = false;
  bool _flushingMeshOutbox = false;
  bool _meshOutboxFlushAgain = false;
  final Map<String, Future<NostrEvent?>> _meshOutboxSigning = {};

  /// Loads the persisted outbox so sends queued before a kill survive the restart.
  void _loadMeshOutbox() {
    if (_meshOutboxLoaded) return;
    _meshOutboxLoaded = true;
    try {
      _meshOutbox.decode(
          _ref.read(keyValueStoreProvider).getString(StorageKeys.meshOutbox));
    } catch (_) {}
  }

  void _persistMeshOutbox() {
    try {
      unawaited(_ref
          .read(keyValueStoreProvider)
          .setString(StorageKeys.meshOutbox, _meshOutbox.encode()));
    } catch (_) {}
  }

  /// Retains a mesh-carried send for republishing; the caller excludes ghost-pinned and mesh-only peers.
  void enqueueMeshOutbox(MeshOutboxEntry entry) {
    if (entry.kind == MeshOutboxKind.channel &&
        isBluetoothMeshChannel(entry.target)) {
      return;
    }
    _loadMeshOutbox();
    final owner = _identity?.pubkey;
    _meshOutbox.add(entry.owner == null && owner != null && owner.isNotEmpty
        ? entry.ownedBy(owner)
        : entry);
    _persistMeshOutbox();
  }

  /// Attaches the send-time signed event to a queued entry; ignored if the entry is gone.
  void attachMeshOutboxSignedEvent(String localId, Map<String, dynamic> event) {
    _loadMeshOutbox();
    if (_meshOutbox.attachSignedEvent(localId, event)) _persistMeshOutbox();
  }

  Future<void> flushMeshOutbox() => _flushMeshOutbox(<String>{});

  Future<void> _flushMeshOutbox(Set<String> attempted) async {
    _loadMeshOutbox();
    if (_flushingMeshOutbox) {
      _meshOutboxFlushAgain = true;
      return;
    }
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null) return;
    if (_ref.read(appStateProvider).connectedRelays == 0) return;
    final held = _meshOutbox.due(DateTime.now().millisecondsSinceEpoch);
    for (final e in held) {
      if (!e.ownerless) continue;
      _meshOutbox.remove(e.localId);
      try {
        _ref.read(appStateProvider.notifier).markOptimisticFailed(e.localId);
      } catch (_) {}
    }
    final due = [
      for (final e in held)
        if (!attempted.contains(e.localId) && e.belongsTo(identity.pubkey))
          e,
    ];
    if (due.isEmpty) {
      _persistMeshOutbox(); // A prune may have emptied it.
      return;
    }
    _flushingMeshOutbox = true;
    try {
      for (final entry in due) {
        attempted.add(entry.localId);
        final sent = await _publishMeshOutboxEntry(entry, service, identity);
        if (sent) {
          _meshOutbox.remove(entry.localId);
        } else {
          // `noteAttempt` drops and fails the bubble at the ceiling.
          _meshOutbox.noteAttempt(entry.localId);
        }
      }
    } finally {
      _flushingMeshOutbox = false;
      _persistMeshOutbox();
    }
    if (_meshOutboxFlushAgain) {
      _meshOutboxFlushAgain = false;
      await _flushMeshOutbox(attempted);
    }
  }

  Future<bool> _meshOnlyChannel(ChatView view) async {
    if (view.kind != ViewKind.channel) return false;
    final key = view.id.toLowerCase();
    if (isBluetoothMeshChannel(key)) return false;
    try {
      final groups = await readMeshGroups(_meshGroupStore());
      return groups.contains(key);
    } catch (_) {
      return false;
    }
  }

  void dropMeshOutboxEntry(String localId) {
    _loadMeshOutbox();
    if (_meshOutbox.remove(localId)) _persistMeshOutbox();
  }

  Future<bool> failoverMeshPm(MeshOutboxEntry entry) async {
    final service = _service;
    final identity = _identity;
    if (service == null ||
        identity == null ||
        !entry.belongsTo(identity.pubkey) ||
        _ref.read(appStateProvider).connectedRelays == 0) {
      enqueueMeshOutbox(entry);
      return false;
    }
    var sent = false;
    if (_bitchatUsers.contains(entry.target) && meshPmFits(entry.content)) {
      sent = await _failoverBitchatPm(entry, service, identity);
    } else {
      sent = await _publishMeshOutboxEntry(entry, service, identity);
    }
    if (!sent) {
      enqueueMeshOutbox(entry);
      return false;
    }
    _ref
        .read(appStateProvider.notifier)
        .markOwnMessageRoute(entry.nymMessageId ?? entry.localId, viaMesh: false);
    return true;
  }

  Future<bool> _failoverBitchatPm(
      MeshOutboxEntry entry, NostrService service, Identity identity) async {
    try {
      final id = entry.nymMessageId ?? entry.meshMessageId ?? entry.localId;
      final encoded = bitchat.encodeBitchatMessage(
        lineQuote(entry.content, short: true),
        identity.pubkey,
        recipientPubkey: entry.target,
        messageId: id,
      );
      final own = PmLogic.buildPmRumor(
        selfPubkey: identity.pubkey,
        recipientPubkey: entry.target,
        content: entry.content,
        nymMessageId: id,
        nowSec: entry.createdAtSec,
        nowMs: entry.createdAtSec * 1000,
        extraTags: [
          if ((entry.threadRoot ?? '').isNotEmpty)
            ['nymthread', entry.threadRoot!],
        ],
      );
      return await service.publishPM(
        rumor: own,
        recipientPubkey: entry.target,
        settings: _msgSettings,
        bitchatRumors: [
          UnsignedEvent(
            pubkey: identity.pubkey,
            createdAt: entry.createdAtSec,
            kind: EventKind.dmRumor,
            tags: const [],
            content: encoded.content,
          ),
        ],
        sendNymWrap: false,
      );
    } catch (_) {
      return false;
    }
  }

  void noteBitchatPeerForTest(String pubkey) =>
      _noteBitchatFormatSeen(pubkey, 0);

  /// The one place a mesh-carried channel send becomes a Nostr event, shared by replay and gateway mode.
  Future<NostrEvent?> _channelEventForOutbox({
    required NostrService service,
    required Identity identity,
    required String channelKey,
    required String content,
    required int createdAtSec,
    required bool buildOnly,
    String? threadRoot,
    String? meshMessageId,
  }) {
    if (isBluetoothMeshChannel(channelKey)) {
      return Future<NostrEvent?>.value(null);
    }
    final isGeo = _ref
        .read(appStateProvider)
        .channels
        .any((c) => c.key == channelKey.toLowerCase() && c.isGeohash);
    return service.publishChannelMessage(
      buildOnly: buildOnly,
      channelKey: channelKey,
      content: content,
      nym: _wireNym(identity),
      geohash: isGeo ? channelKey : null,
      emojiTags: [
        ..._ref
            .read(liveCustomEmojiProvider.notifier)
            .emojiTagsForContent(content),
        ...quoteTagsForContent(content),
      ],
      powDifficulty: _ref.read(settingsProvider.notifier).powDifficulty,
      threadRoot: threadRoot,
      createdAtSec: createdAtSec,
      extraTags: [
        if ((meshMessageId ?? '').isNotEmpty) ['nymmesh', meshMessageId!],
      ],
    );
  }

  /// Signs the event a mesh-carried channel send would publish, for a gateway peer to relay; null without a signer.
  Future<NostrEvent?> buildMeshOutboxEvent({
    required String channelKey,
    required String content,
    required int createdAtSec,
    String? threadRoot,
    String? meshMessageId,
    String? localId,
  }) {
    final built = _buildMeshOutboxEvent(
      channelKey: channelKey,
      content: content,
      createdAtSec: createdAtSec,
      threadRoot: threadRoot,
      meshMessageId: meshMessageId,
    );
    if (localId == null || localId.isEmpty) return built;
    late final Future<NostrEvent?> signing;
    signing = () async {
      try {
        final signed = await built;
        if (signed != null) {
          attachMeshOutboxSignedEvent(localId, signed.toJson());
        }
        return signed;
      } finally {
        if (identical(_meshOutboxSigning[localId], signing)) {
          _meshOutboxSigning.remove(localId);
        }
      }
    }();
    _meshOutboxSigning[localId] = signing;
    return signing;
  }

  Future<NostrEvent?> _buildMeshOutboxEvent({
    required String channelKey,
    required String content,
    required int createdAtSec,
    String? threadRoot,
    String? meshMessageId,
  }) async {
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null) return null;
    try {
      final built = await _channelEventForOutbox(
        service: service,
        identity: identity,
        channelKey: channelKey,
        content: content,
        createdAtSec: createdAtSec,
        threadRoot: threadRoot,
        meshMessageId: meshMessageId,
        buildOnly: true,
      );
      final live = _identity;
      if (!identical(_service, service) ||
          live == null ||
          !_sendKeyHolds(identity, live, service)) {
        return null;
      }
      return built;
    } catch (_) {
      return null;
    }
  }

  /// Publishes a self-signed event as-is; null when unparseable so the caller rebuilds.
  Future<NostrEvent?> _republishSignedEvent(
    Map<String, dynamic> raw,
    NostrService service,
  ) async {
    try {
      final event = NostrEvent.fromJson(raw);
      var geo = '';
      for (final t in event.tags) {
        if (t.length >= 2 && t[0] == 'g') {
          geo = t[1];
          break;
        }
      }
      if (event.kind == EventKind.geoChannel && geo.isNotEmpty) {
        final closest = service
            .closestGeoRelays(geo)
            .map((r) => r.url)
            .toList(growable: false);
        await service.pool.publishGeo(event, closest);
      } else {
        await service.pool.publish(event);
      }
      return event;
    } catch (_) {
      return null;
    }
  }

  Map<String, dynamic>? _meshOutboxSignedEvent(MeshOutboxEntry entry) {
    for (final e in _meshOutbox.entries) {
      if (e.localId == entry.localId && e.signedEvent != null) {
        return e.signedEvent;
      }
    }
    return entry.signedEvent;
  }

  Future<bool> _replayMeshOutboxEvent(
    MeshOutboxEntry entry,
    Map<String, dynamic> raw,
    NostrService service,
  ) async {
    final replayed = await _republishSignedEvent(raw, service);
    if (replayed == null) return false;
    _ref.read(appStateProvider.notifier).replaceOptimistic(
          entry.localId,
          replayed.id,
          realCreatedAt: replayed.createdAt,
          powTarget: EventMapper.powTargetOf(replayed),
        );
    return true;
  }

  /// Publishes one retained send; returns whether it went out.
  Future<bool> _publishMeshOutboxEntry(
    MeshOutboxEntry entry,
    NostrService service,
    Identity identity,
  ) async {
    try {
      switch (entry.kind) {
        case MeshOutboxKind.channel:
          if (isBluetoothMeshChannel(entry.target)) return true;
          final pending = _meshOutboxSigning[entry.localId];
          final copy = pending == null ? null : await pending;
          // Prefer the send-time event so a gateway's earlier copy dedups on the same id.
          final stashed = copy?.toJson() ?? _meshOutboxSignedEvent(entry);
          if (stashed != null) {
            if (await _replayMeshOutboxEvent(entry, stashed, service)) {
              return true;
            }
            // Fall through and rebuild rather than lose the message.
          }
          final live = _identity ?? identity;
          final signed = await _channelEventForOutbox(
            service: service,
            identity: live,
            channelKey: entry.target,
            content: entry.content,
            createdAtSec: entry.createdAtSec,
            threadRoot: entry.threadRoot,
            meshMessageId: entry.meshMessageId,
            buildOnly: false,
          );
          if (signed == null) return false;
          // Give the mesh placeholder the real id so our relay echo reconciles onto it.
          _ref.read(appStateProvider.notifier).replaceOptimistic(
                entry.localId,
                signed.id,
                realCreatedAt: signed.createdAt,
                powTarget: EventMapper.powTargetOf(signed),
              );
          return true;
        case MeshOutboxKind.pm:
          final nymMessageId =
              entry.nymMessageId ?? entry.meshMessageId ?? entry.localId;
          final rumor = PmLogic.buildPmRumor(
            selfPubkey: identity.pubkey,
            recipientPubkey: entry.target,
            content: entry.content,
            nymMessageId: nymMessageId,
            // Keep the original send time.
            nowSec: entry.createdAtSec,
            nowMs: entry.createdAtSec * 1000,
            extraTags: [
              if ((entry.threadRoot ?? '').isNotEmpty)
                ['nymthread', entry.threadRoot!],
            ],
          );
          // `onWrap` archives to D1; replays must archive like live sends or offline recipients never get them.
          await _publishDualPm(
            rumor: rumor,
            recipientPubkey: entry.target,
            onWrap: _archiveSentWrap,
          );
          return true;
      }
    } catch (_) {
      return false;
    }
  }

  Timer? _dmRetryTimer;

  /// Peers who sent us a Bitchat-format PM; they also get a `bitchat1:` wrap.
  final Set<String> _bitchatUsers = <String>{};

  /// When each peer's last Bitchat-format wrap opened (0 when unknown), weighed against their announcement.
  final Map<String, int> _bitchatSeenAt = <String, int>{};

  int _nowSecForBitchat() => DateTime.now().millisecondsSinceEpoch ~/ 1000;

  /// Live PQ values as copyable diagnostics text.
  String pqDiagnosticsText() {
    final identity = _identity;
    if (identity == null) return 'not signed in';
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    // ML-KEM is compiled in, so support is constant here.
    const supported = true;
    final modeOff = _pqMode == PqMode.off;
    final capable = PqPolicy.capable(privkey: identity.privkey, root: _pqRoot);
    final out = <String>[
      'supported=$supported capable=$capable '
          'enabled=${PqPolicy.enabled(privkey: identity.privkey, mode: _pqMode)}',
      'mode=$_pqMode epoch=$_pqEpoch devices=${_pqDevices.length}',
      'root: held=${_pqRoot != null} settled=$_pqRootSettled '
          'locked=$_pqRootLocked',
      'announced: ${_pqLastPublishMs == 0 ? 'never this session' : '${(DateTime.now().millisecondsSinceEpoch - _pqLastPublishMs) ~/ 1000}s ago'}'
          ' withKey=${_pqSelfSignedAnnouncement != null}',
      '',
    ];
    final peers = _appPmPeers();
    out.add('${peers.length} PM contact${peers.length == 1 ? '' : 's'}:');
    for (final pk in peers) {
      final key = _pqRegistry.keyFor(pk, nowSec: nowSec, enabled: true);
      final layered =
          _pqRegistry.acceptsLayered(pk, nowSec: nowSec, enabled: true);
      final announcedAt = _pqRegistry.announcedAtFor(pk, nowSec: nowSec);
      final bitchatAt = _bitchatSeenAt[pk] ?? 0;
      final miss = _pqLookupLimiter.missedAt(pk);
      final why = pqPeerDiagnosis(
        supported: supported,
        modeOff: modeOff,
        haveEntry: _pqRegistry.isKnownNymchatClient(pk, nowSec: nowSec),
        haveKey: key != null,
        acceptsLayered: layered,
        lookupAgeSec: miss == null
            ? null
            : (DateTime.now().millisecondsSinceEpoch - miss) ~/ 1000,
      );
      out
        ..add('  ${pk.substring(0, 8)}… -> '
            '${why == 'post-quantum' ? 'POST-QUANTUM' : 'classical'}')
        ..add('    $why')
        ..add('    key=${key != null} layered=$layered '
            'announced=${announcedAt == 0 ? '-' : '${nowSec - announcedAt}s ago'} '
            'bitchatSeen=${bitchatAt == 0 ? 'never' : '${nowSec - bitchatAt}s ago'}');
    }
    return out.join('\n');
  }

  /// The PM peers the diagnostics reports on.
  List<String> _appPmPeers() {
    final seen = <String>{};
    for (final key in _ref.read(appStateProvider).messages.keys) {
      if (!key.startsWith('pm-')) continue;
      final pk = key.substring(3);
      if (pk.length == 64 && pk != _identity?.pubkey) seen.add(pk);
    }
    return seen.toList();
  }

  @visibleForTesting
  int debugBitchatSeenAt(String pubkey) => _bitchatSeenAt[pubkey] ?? 0;

  void _noteBitchatFormatSeen(String pubkey, int atSec) {
    if (pubkey.isEmpty) return;
    _bitchatUsers.add(pubkey);
    if (atSec > (_bitchatSeenAt[pubkey] ?? 0)) _bitchatSeenAt[pubkey] = atSec;
    while (_bitchatSeenAt.length > 5000) {
      _bitchatSeenAt.remove(_bitchatSeenAt.keys.first);
    }
  }

  /// Peers who sent Nymchat-format PMs/receipts get NIP-17; unknown peers get both formats.
  final Set<String> _nymUsers = <String>{};

  /// Announced ML-KEM keys by pubkey.
  final PqRegistry _pqRegistry = PqRegistry();

  /// First-seen clamps for future-dated events, shared with [EventMapper].
  final EventTimeCeilings _eventTimeCeilings = EventTimeCeilings();

  Timer? _eventTimeCeilingsPersistTimer;
  void _schedulePersistEventTimeCeilings() {
    if (_eventTimeCeilingsPersistTimer != null) return;
    if (PanicWipe.inProgress) return;
    _eventTimeCeilingsPersistTimer = Timer(const Duration(seconds: 5), () {
      _eventTimeCeilingsPersistTimer = null;
      final cache = _cache;
      if (cache == null || !cache.isOpen) return;
      unawaited(cache
          .saveMetaMap(
              CacheStore.metaEventTimeCeilings, _eventTimeCeilings.toJson())
          .catchError((_) {}));
    });
  }

  /// In-flight and recently failed announcement lookups, so racing sends share one and keyless peers aren't re-queried.
  final Map<String, Future<void>> _pqLookups = {};
  final PqLookupLimiter _pqLookupLimiter = PqLookupLimiter();

  /// Max time a send waits on a peer's announcement; a classical first message beats one that never leaves.
  static const int _pqSendLookupBudgetMs = 1500;

  /// Cap on one prefetch sweep.
  static const int _pqPrefetchMax = 60;

  /// Ensures [pubkey]'s announcement has been looked up once; resolves either way.
  Future<void> ensurePqAnnouncement(String pubkey) {
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null) return Future<void>.value();
    if (!PqPolicy.enabled(privkey: identity.privkey, mode: _pqMode)) {
      return Future<void>.value();
    }
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    final nowSec = nowMs ~/ 1000;
    // Only a fresh, usable layered entry ends the search; keyless or stale entries look again.
    final announcedAt = _pqRegistry.announcedAtFor(pubkey, nowSec: nowSec);
    final staleVsBitchat =
        announcedAt > 0 && (_bitchatSeenAt[pubkey] ?? 0) > announcedAt;
    final staleDay = fsPeerStale(pubkey);
    if (!staleVsBitchat &&
        !staleDay &&
        _pqRegistry.acceptsLayered(pubkey, nowSec: nowSec, enabled: true)) {
      return Future<void>.value();
    }
    final existing = _pqLookups[pubkey];
    if (existing != null) return existing;
    if (staleDay && !_pqLookupLimiter.freshDue(pubkey, nowMs: nowMs)) {
      return Future<void>.value();
    }
    // Rate-limited so keyless peers aren't re-queried on every send.
    if (!_pqLookupLimiter.due(pubkey,
        nowMs: nowMs,
        announcedAtSec: announcedAt,
        keyless: _pqRegistry.keyFor(pubkey, nowSec: nowSec, enabled: true) ==
            null)) {
      return Future<void>.value();
    }
    var answered = false;
    final f = _pqAnnouncementSource()
        .resolve(
      pubkey,
      ingest: (event) => _ingestPqAnnouncementForKey(event, pubkey),
      workerOnly: isVerifiedBot(pubkey),
      relays: () => service.fetchPqAnnouncement(
        pubkey,
        found: () =>
            _pqRegistry.keyFor(
              pubkey,
              nowSec: DateTime.now().millisecondsSinceEpoch ~/ 1000,
              enabled: true,
            ) !=
                null &&
            !fsPeerStale(pubkey),
      ),
    )
        .then((v) {
      answered = v;
    }).whenComplete(() {
      _pqLookups.remove(pubkey);
      final ms = DateTime.now().millisecondsSinceEpoch;
      if (staleDay) {
        _pqLookupLimiter.recordFresh(pubkey, answered: answered, nowMs: ms);
      }
      // A keyless result counts as a miss for the rate limit.
      _pqLookupLimiter.record(
        pubkey,
        found: _pqRegistry.keyFor(pubkey, nowSec: ms ~/ 1000, enabled: true) !=
            null,
        answered: answered,
        nowMs: ms,
      );
    });
    // Bounded and error-swallowing because the send path awaits it; later callers share the bounded future.
    final bounded = f
        .timeout(
          const Duration(milliseconds: _pqSendLookupBudgetMs),
          onTimeout: () {},
        )
        .catchError((_) {});
    _pqLookups[pubkey] = bounded;
    return bounded;
  }

  /// Contacts we hold a live PQ key for, shown in settings.
  int get pqKnownPeerCount => _pqRegistry
      .knownPeers(nowSec: DateTime.now().millisecondsSinceEpoch ~/ 1000)
      .length;

  PqAnnouncementSource _pqAnnouncementSource() {
    final sync = _storageSync;
    final service = _service;
    return PqAnnouncementSource(
      pqKey: sync == null ? null : (_ref.read(pqKeyFetchProvider) ?? sync.pqKey),
      archive: sync == null
          ? null
          : (pk) => sync.channelGetByAuthor(AppDataTopic.postQuantum, pk),
      verify: service == null
          ? (_) async => false
          : service.verifyEvent,
    );
  }

  bool _ingestPqAnnouncementForKey(NostrEvent event, String pubkey) {
    _ingestPqAnnouncement(event);
    return _pqRegistry.keyFor(
          pubkey,
          nowSec: DateTime.now().millisecondsSinceEpoch ~/ 1000,
          enabled: true,
        ) !=
        null;
  }

  /// Warms announcements for a conversation's members before the first send.
  void prefetchPqAnnouncements(Iterable<String> pubkeys) {
    var n = 0;
    for (final pk in pubkeys) {
      if (!TrustGraph.isHex64(pk)) continue;
      if (++n > _pqPrefetchMax) break;
      unawaited(ensurePqAnnouncement(pk));
    }
  }

  /// Whether we send PQ and advertise receiving it; an upgrade defaults off (see [PqPolicy.initialMode]).
  PqMode _pqMode = PqMode.off;

  /// Wall clock of our last announcement publish, for the daily republish.
  int _pqLastPublishMs = 0;

  /// Our last signed announcement, handed to the Nymbot worker so replies can seal PQ without a lookup.
  NostrEvent? _pqSelfSignedAnnouncement;

  /// Wire form of the last announcement, or null before this session's first publish.
  Map<String, dynamic>? get pqSelfAnnouncementJson =>
      _pqSelfSignedAnnouncement?.toJson();

  /// Our announcement's device roster, merged on republish.
  List<PqDevice> _pqDevicesOpen = const [];
  String? _pqDevicesSealed;
  ({String sealed, int secrets, List<PqDevice>? list})? _pqDevicesRead;

  List<Uint8List> _pqDeviceSecrets() => [?_pqRoot, ?_identity?.privkey];

  List<PqDevice>? _pqDevicesUnsealed() {
    final sealed = _pqDevicesSealed;
    if (sealed == null) return null;
    final secrets = _pqDeviceSecrets();
    var read = _pqDevicesRead;
    if (read == null ||
        read.sealed != sealed ||
        read.secrets != secrets.length) {
      read = _pqDevicesRead = (
        sealed: sealed,
        secrets: secrets.length,
        list: PqRoster.open(secrets, sealed)
      );
    }
    return read.list;
  }

  List<PqDevice> get _pqDevices {
    final own = _pqDevicesUnsealed();
    return own == null ? _pqDevicesOpen : PqRoster.merge(own, _pqDevicesOpen);
  }

  void _setPqDevices(List<PqDevice> open, String? sealed) {
    _pqDevicesOpen = open;
    _pqDevicesSealed = sealed;
  }

  PqMode get pqMode => _pqMode;

  /// True when this install was upgraded into PQ and the user hasn't been told.
  bool get pqUpgradeNoticePending =>
      !_pqNoticeQuiet &&
      _ref.read(keyValueStoreProvider).getString(StorageKeys.pqUpgradeNotice) ==
          'pending';

  bool get _pqNoticeQuiet =>
      _ref.read(keyValueStoreProvider).getString(StorageKeys.pqNoticeQuiet) ==
      '1';

  Future<void> dismissPqUpgradeNotice() async =>
      _ref.read(keyValueStoreProvider).remove(StorageKeys.pqUpgradeNotice);

  /// Whether this device still needs the link prompt, e.g. a fresh install on an account with a root; shown once.
  bool get pqRootLinkPromptPending {
    if (!pqRootLinkNeeded) return false;
    final self = _identity?.pubkey ?? '';
    return _ref
            .read(keyValueStoreProvider)
            .getString('nym_pq_link_prompt_$self') !=
        'shown';
  }

  Future<void> dismissPqRootLinkPrompt() async {
    final self = _identity?.pubkey ?? '';
    await _ref
        .read(keyValueStoreProvider)
        .setString('nym_pq_link_prompt_$self', 'shown');
  }

  bool get pqEnabled =>
      PqPolicy.enabled(privkey: _identity?.privkey, mode: _pqMode);

  /// Whether we can receive PQ: true once this device holds the root, including signer logins.
  bool get pqCapable =>
      PqPolicy.capable(privkey: _identity?.privkey, root: _pqRoot);

  bool get pqSelfEnabled => PqPolicy.selfEnabled(
      privkey: _identity?.privkey, root: _pqRoot, mode: _pqMode);

  Uint8List? pqLayeredWrapKeyCached(String pubkey) {
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final pqOn = PqPolicy.enabled(privkey: _identity?.privkey, mode: _pqMode);
    if (!pqOn) return null;
    final key = _pqRegistry.keyFor(pubkey, nowSec: nowSec, enabled: pqOn);
    if (key == null) return null;
    return _pqRegistry.acceptsLayered(pubkey, nowSec: nowSec, enabled: pqOn)
        ? key
        : null;
  }

  /// Layered (`pq2`) key to seal a DM to [pubkey] after one lookup, or null for classical; used by the Nymbot engine.
  Future<Uint8List?> pqLayeredWrapKeyFor(String pubkey) async {
    try {
      await ensurePqAnnouncement(pubkey);
    } catch (_) {}
    try {
      final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
      final pqOn = PqPolicy.enabled(privkey: _identity?.privkey, mode: _pqMode);
      if (!pqOn) return null;
      final key = _pqRegistry.keyFor(pubkey, nowSec: nowSec, enabled: pqOn);
      if (key == null) return null;
      return _pqRegistry.acceptsLayered(pubkey, nowSec: nowSec, enabled: pqOn)
          ? key
          : null;
    } catch (_) {
      return null;
    }
  }

  /// Decrypt candidates for our identity key: every ML-KEM keypair we can decapsulate with, then classical.
  List<giftwrap.UnwrapCandidate> selfUnwrapCandidates() {
    final sk = _identity?.privkey;
    if (sk == null) return const [];
    return [
      if (pqCapable)
        for (final k in pqSelfCandidateKeys())
          (sk: sk, bitchat: false, kemSk: k.kemSk, kemPk: k.kemPk),
      giftwrap.classicalCandidate(sk),
    ];
  }

  Uint8List? pqSelfKey() {
    if (!pqSelfEnabled) return null;
    // Derived, not from the registry, so our own blobs are never sealed to a key this device can't open.
    return _pqSelfKeys()?.publicKey;
  }

  Uint8List? _pqLayeredPeerKey(String pubkey) {
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final key = _pqRegistry.keyFor(pubkey, nowSec: nowSec, enabled: pqEnabled);
    if (key == null) return null;
    return _pqRegistry.acceptsLayered(pubkey, nowSec: nowSec, enabled: pqEnabled)
        ? key
        : null;
  }

  bool _pqGroupLayeredFor(String memberPubkey) => _pqRegistry.acceptsLayered(
        memberPubkey,
        nowSec: DateTime.now().millisecondsSinceEpoch ~/ 1000,
        enabled: pqEnabled,
      );

  /// Keyed by the member's real pubkey, not the rotating ephemeral key.
  Uint8List? _pqGroupKeyFor(String memberPubkey) => _pqRegistry.keyFor(
        memberPubkey,
        nowSec: DateTime.now().millisecondsSinceEpoch ~/ 1000,
        enabled: pqEnabled,
      );

  bool pqSelfAllDevicesCapable() => PqPolicy.allDevicesCapable(
        _pqDevices,
        _pqDeviceIdCached ?? '',
        nowSec: DateTime.now().millisecondsSinceEpoch ~/ 1000,
      );

  /// False as soon as one live device on the account only opens the combined format.
  bool pqSelfUsesLayered() => PqPolicy.allDevicesLayered(
        _pqDevices,
        _pqDeviceIdCached ?? '',
        nowSec: DateTime.now().millisecondsSinceEpoch ~/ 1000,
      );

  /// Whether a peer's announced key is root-seeded (spec §3).
  bool pqPeerIsRootSeeded(String pubkey) => _pqRegistry.isRootSeeded(
        pubkey,
        nowSec: DateTime.now().millisecondsSinceEpoch ~/ 1000,
        enabled: pqEnabled,
      );

  /// Fully PQ only when both ends' keys are root-seeded.
  bool pqSealIsRootSeeded(String peerPubkey) =>
      _pqRoot != null && pqPeerIsRootSeeded(peerPubkey);

  /// Like [pqSealIsRootSeeded] but null while unknown; unknown is not legacy.
  bool? pqSealRootVerdict(String peerPubkey) {
    // Unknown until §6 settles, or the boot burst gets stamped legacy.
    if (!_pqRootSettled) return null;
    if (_pqRoot == null) return false;
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    if (!_pqRegistry.isKnownNymchatClient(peerPubkey, nowSec: nowSec)) {
      return null;
    }
    return pqPeerIsRootSeeded(peerPubkey);
  }

  /// Fills a pending verdict once the announcement lands and repaints the row.
  void _resolvePqRootVerdict(String peerPubkey, String? nymMessageId) {
    if (nymMessageId == null) return;
    if (pqSealRootVerdict(peerPubkey) != null) return;
    unawaited(ensurePqAnnouncement(peerPubkey).then((_) {
      final verdict = pqSealRootVerdict(peerPubkey);
      if (verdict == true) {
        _ref.read(appStateProvider.notifier).markMessagePqRoot(nymMessageId);
        return;
      }
      // Our root hasn't settled; wait for it.
      if (verdict == null) _pqWhenRootSettles(peerPubkey, nymMessageId);
    }));
  }

  final Map<String, Set<String>> _pqOwnOwed = {};

  void _pqOwnLater(String peerPubkey, String nymMessageId) {
    final owed = _pqOwnOwed[peerPubkey];
    if (owed != null) {
      owed.add(nymMessageId);
      return;
    }
    _pqOwnOwed[peerPubkey] = {nymMessageId};
    unawaited(Future<void>(() async {
      try {
        await ensurePqAnnouncement(peerPubkey);
      } catch (_) {}
      final ids = _pqOwnOwed.remove(peerPubkey);
      if (ids == null || ids.isEmpty) return;
      final pqOn = PqPolicy.enabled(privkey: _identity?.privkey, mode: _pqMode);
      if (!_pqRegistry.acceptsLayered(peerPubkey,
          nowSec: DateTime.now().millisecondsSinceEpoch ~/ 1000,
          enabled: pqOn)) {
        return;
      }
      _ref.read(appStateProvider.notifier).upgradeOwnPq(
          PmLogic.pmStorageKey(peerPubkey), ids,
          root: pqSealRootVerdict(peerPubkey) == true);
    }));
  }

  void resolvePqRootVerdictLater(String peerPubkey, String? nymMessageId) =>
      _resolvePqRootVerdict(peerPubkey, nymMessageId);

  void _restorePqVerdicts(String pubkey) {
    final notifier = _ref.read(appStateProvider.notifier);
    final owed = notifier.pqPendingIds(pubkey);
    if (owed.isEmpty) return;
    final verdict = pqSealRootVerdict(pubkey);
    for (final id in owed) {
      if (verdict != null) {
        notifier.settlePqPending(id, verdict);
      } else {
        _resolveOwedPqVerdict(pubkey, id);
      }
    }
  }

  void _resolveOwedPqVerdict(String peerPubkey, String nymMessageId) {
    unawaited(ensurePqAnnouncement(peerPubkey).then((_) {
      final verdict = pqSealRootVerdict(peerPubkey);
      if (verdict != null) {
        _ref
            .read(appStateProvider.notifier)
            .settlePqPending(nymMessageId, verdict);
        return;
      }
      _pqWhenRootSettles(peerPubkey, nymMessageId);
    }).catchError((_) {}));
  }

  void _resumeOwedPqVerdicts() {
    for (final pk
        in _ref.read(appStateProvider.notifier).owedPqSenders()) {
      _restorePqVerdicts(pk);
    }
  }

  /// Polls until §6 settles, since settling has no event.
  void _pqWhenRootSettles(String peerPubkey, String nymMessageId) {
    if (_pqRootWaiters.length >= 500) return;
    _pqRootWaiters.add((peerPubkey, nymMessageId));
    if (_pqRootWaitTimer != null) return;
    var tries = 0;
    void tick(Timer _) {
      if (!_pqRootSettled) {
        if (++tries <= 60) return;
        _pqRootWaitTimer?.cancel();
        _pqRootWaitTimer = null;
        _pqRootWaiters.clear();
        return;
      }
      _pqRootWaitTimer?.cancel();
      _pqRootWaitTimer = null;
      final waiting = List.of(_pqRootWaiters);
      _pqRootWaiters.clear();
      final notifier = _ref.read(appStateProvider.notifier);
      for (final (peer, id) in waiting) {
        final verdict = pqSealRootVerdict(peer);
        if (verdict == true) notifier.markMessagePqRoot(id);
        if (verdict != null) notifier.settlePqPending(id, verdict);
      }
    }

    _pqRootWaitTimer = Timer.periodic(const Duration(seconds: 1), tick);
  }

  final List<(String, String)> _pqRootWaiters = [];
  Timer? _pqRootWaitTimer;

  /// Announcement authors to watch: conversation partners, group members and ourselves.
  List<String> _pqAuthorList() {
    if (!pqEnabled) return const [];
    final out = <String>{};
    final self = _identity?.pubkey;
    if (self != null) out.add(self);
    final state = _ref.read(appStateProvider);
    for (final c in state.pmConversations) {
      out.add(c.pubkey);
    }
    for (final g in _ref.read(groupsProvider)) {
      out.addAll(g.members);
    }
    return out.toList();
  }

  /// Ingests a verified `nym-pq` announcement.
  void _ingestPqAnnouncement(NostrEvent event) {
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    _pqRegistry.ingest(event.pubkey, event.content,
        nowSec: nowSec, createdAt: event.createdAt);
    if (event.pubkey == _identity?.pubkey) {
      final ann = PqAnnouncement.parse(event.content);
      if (ann != null && !ann.retracted) {
        // A new device on the account changes the seal policy immediately.
        _setPqDevices(ann.devices, ann.sealedDevices);
        _fsAnnounced = ann.fs;
        _refreshPqSealPolicy();
        _fs?.announceIfStale();
      }
      // A linked device learns the account's epoch from the announcement.
      unawaited(_adoptAnnouncedPqEpoch());
    }
    _schedulePersistPqKeys();
  }

  @visibleForTesting
  static Duration verifiedCheckpointEvery = const Duration(minutes: 3);
  @visibleForTesting
  static Duration verifiedBackgroundCheckpointEvery =
      const Duration(minutes: 10);
  @visibleForTesting
  static int verifiedCheckpointBurst = 2000;
  @visibleForTesting
  static Duration verifiedInactiveGap = const Duration(seconds: 30);
  static const int _verifiedSnapshotMax = 20000;

  bool _verifiedIdsChanged = false;
  Timer? _verifiedCheckpointTimer;
  int _verifiedDeltaCount = 0;
  DateTime _verifiedWrittenAt = DateTime.fromMillisecondsSinceEpoch(0);

  void _noteVerifiedIdsChanged() {
    if (PanicWipe.inProgress) return;
    _verifiedIdsChanged = true;
    if (NostrService.freshVerifiedIdCount >= verifiedCheckpointBurst) {
      unawaited(_checkpointVerifiedIds());
      return;
    }
    _verifiedCheckpointTimer ??= Timer(
        _appInForeground
            ? verifiedCheckpointEvery
            : verifiedBackgroundCheckpointEvery, () {
      _verifiedCheckpointTimer = null;
      unawaited(_checkpointVerifiedIds());
    });
  }

  Future<void> _checkpointVerifiedIds() async {
    _verifiedCheckpointTimer?.cancel();
    _verifiedCheckpointTimer = null;
    final cache = _cache;
    if (cache == null || !cache.isOpen || PanicWipe.inProgress) return;
    final pending = NostrService.freshVerifiedIdCount;
    if (pending == 0) return;
    if (_verifiedDeltaCount + pending > _verifiedSnapshotMax) {
      await _saveVerifiedIdsIfChanged();
      return;
    }
    final fresh = NostrService.takeFreshVerifiedIds();
    if (fresh.isEmpty) return;
    _verifiedDeltaCount += fresh.length;
    _verifiedWrittenAt = DateTime.now();
    try {
      await cache.appendMetaSetDelta(CacheStore.metaVerifiedEventIds, fresh);
    } catch (_) {}
  }

  Future<void> _saveVerifiedIdsIfChanged() async {
    _verifiedCheckpointTimer?.cancel();
    _verifiedCheckpointTimer = null;
    if (!_verifiedIdsChanged) return;
    final cache = _cache;
    if (cache == null || !cache.isOpen) return;
    if (PanicWipe.inProgress) return;
    _verifiedIdsChanged = false;
    NostrService.takeFreshVerifiedIds();
    _verifiedDeltaCount = 0;
    _verifiedWrittenAt = DateTime.now();
    try {
      await cache.saveMetaSet(CacheStore.metaVerifiedEventIds,
          NostrService.snapshotVerifiedIds(max: _verifiedSnapshotMax).toSet());
      await cache.clearMetaSetDeltas(CacheStore.metaVerifiedEventIds);
    } catch (_) {}
  }

  Timer? _pqKeysPersistTimer;
  void _schedulePersistPqKeys() {
    if (_pqKeysPersistTimer != null) return;
    if (PanicWipe.inProgress) return;
    _pqKeysPersistTimer = Timer(const Duration(seconds: 5), () {
      _pqKeysPersistTimer = null;
      final cache = _cache;
      if (cache == null || !cache.isOpen) return;
      if (PanicWipe.inProgress) return;
      final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
      unawaited(cache
          .saveMetaMap(
              CacheStore.metaPqKeys, _pqRegistry.toJson(nowSec: nowSec))
          .catchError((_) {}));
    });
  }

  /// Our ML-KEM keypair for the current epoch: root-seeded with a root, else nsec-seeded.
  MlKemKeyPair? _pqSelfKeys() {
    // The root alone derives the key; the nsec fallback keeps legacy keys v1 peers may still use.
    final root = _pqRoot;
    if (root != null) return pq.pqKeypairFromRoot(root, _pqEpoch);
    final privkey = _identity?.privkey;
    if (privkey == null) return null;
    return pq.pqKeypairFromPrivkey(privkey, _pqEpoch);
  }

  int _pqEpoch = 0;

  /// How far back to look for the epoch our own announcement names.
  static const int _pqEpochScan = 12;

  /// Adopts the epoch our own announcement names so a restored device doesn't sit at 0.
  Future<bool> _adoptAnnouncedPqEpoch() async {
    final self = _identity?.pubkey;
    if (self == null) return false;
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final announced = _pqRegistry.keyFor(self, nowSec: nowSec, enabled: true);
    if (announced == null) return false;

    final root = _pqRoot;
    final privkey = _identity?.privkey;
    Uint8List? derive(int epoch) {
      try {
        if (root != null) return pq.pqKeypairFromRoot(root, epoch).publicKey;
        if (privkey != null) {
          return pq.pqKeypairFromPrivkey(privkey, epoch).publicKey;
        }
      } catch (_) {}
      return null;
    }

    bool same(Uint8List a, Uint8List b) {
      if (a.length != b.length) return false;
      for (var i = 0; i < a.length; i++) {
        if (a[i] != b[i]) return false;
      }
      return true;
    }

    final here = derive(_pqEpoch);
    if (here != null && same(here, announced)) return false;

    final order = <int>[];
    final claimed = _pqRegistry.epochFor(self);
    if (claimed != null && claimed >= 0) order.add(claimed);
    for (var e = 0; e <= _pqEpochScan; e++) {
      order.add(e);
    }
    final tried = <int>{_pqEpoch};
    for (final epoch in order) {
      if (!tried.add(epoch)) continue;
      final keys = derive(epoch);
      if (keys == null || !same(keys, announced)) continue;
      _pqEpoch = epoch;
      _pushPqKeysToPeers();
      await _ref
          .read(keyValueStoreProvider)
          .setString(StorageKeys.pqEpoch, '$epoch');
      return true;
    }
    return false;
  }

  /// Loads PQ settings; first boot defaults via [PqPolicy.initialMode]: on for fresh installs, off for upgrades.
  void _loadPqSettings() {
    final kv = _ref.read(keyValueStoreProvider);
    // Only the undocumented escape hatch reads this key.
    _pqMode =
        kv.getString(StorageKeys.pqMode) == 'off' ? PqMode.off : PqMode.on;
    // `nym_last_online_ts` marks an upgrade, which is what can strand an older device.
    if (kv.getString(StorageKeys.pqUpgradeSeen) == null) {
      unawaited(kv.setString(StorageKeys.pqUpgradeSeen, '1'));
      if (PqPolicy.upgradeNoticeNeeded(
          seenBefore: kv.getString('nym_last_online_ts') != null)) {
        unawaited(kv.setString(StorageKeys.pqUpgradeNotice, 'pending'));
      }
    }
    _pqEpoch = int.tryParse(kv.getString(StorageKeys.pqEpoch) ?? '') ?? 0;
  }

  /// Random per-device id for the announcement roster.
  Future<String> _pqDeviceId() async {
    final kv = _ref.read(keyValueStoreProvider);
    final existing = kv.getString(StorageKeys.pqDeviceId);
    if (existing != null && existing.isNotEmpty) {
      return _pqDeviceIdCached = existing;
    }
    final bytes = keys.randomBytes(4);
    final id = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
    await kv.setString(StorageKeys.pqDeviceId, id);
    return _pqDeviceIdCached = id;
  }

  /// Cached for the synchronous seal-policy check.
  String? _pqDeviceIdCached;

  /// Publishes our capability announcement (every client does); the ML-KEM key only when PQ is possible and on.
  Future<void> publishPqAnnouncement({bool force = false}) async {
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null) return;
    // Spec §7: a device that can't open the root publishes nothing, or it would clobber the v2 announcement.
    if (_pqRootLocked) return;
    // The epoch isn't in the backup; catch up before publishing.
    await _adoptAnnouncedPqEpoch();
    if (!force &&
        _pqLastPublishMs != 0 &&
        DateTime.now().millisecondsSinceEpoch - _pqLastPublishMs <
            pqRepublishInterval.inMilliseconds) {
      return;
    }
    // Announce a KEM key only after §6 settles, or peers cache an nsec-derived key; `nym: 1` still goes out.
    final keys = (pqEnabled && _pqRootSettled) ? _pqSelfKeys() : null;
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final selfDeviceId = await _pqDeviceId();
    final devices = PqPolicy.mergeDeviceRoster(
        _pqDevices, selfDeviceId, ApiConfig.appVersion,
        nowSec: nowSec,
        capable: PqPolicy.capable(privkey: _identity?.privkey, root: _pqRoot),
        layered: PqPolicy.capable(privkey: _identity?.privkey, root: _pqRoot),
        fs: true);
    final secrets = _pqDeviceSecrets();
    final sealed = secrets.isNotEmpty &&
            (_pqDevicesSealed == null || _pqDevicesUnsealed() != null)
        ? PqRoster.seal(secrets.first, devices)
        : _pqDevicesSealed;
    final open = PqRoster.inTheOpen(devices);
    final fs = keys != null && _pqRoot != null ? _fs?.selfPublic : null;
    final signed = await service.publishPqAnnouncement(
      kemPublicKey: keys?.publicKey,
      // `pk` is only honored by a login holding the nsec.
      legacyCapable: PqPolicy.legacyCapable(privkey: identity.privkey),
      epoch: _pqEpoch,
      devices: open,
      sealedDevices: sealed,
      // Only a genuinely root-seeded key may claim `src:"root"`.
      rootSeeded: keys != null && _pqRoot != null,
      fs: fs,
    );
    if (signed == null) return;
    _fsAnnounced = fs;
    // Kept for the Nymbot worker to seal replies to our key.
    _pqSelfSignedAnnouncement = signed;
    _setPqDevices(open, sealed);
    _refreshPqSealPolicy();
    _pqLastPublishMs = DateTime.now().millisecondsSinceEpoch;
    // Record our own entry so self-addressed wraps resolve like everyone else's.
    _pqRegistry.record(
        identity.pubkey, keys?.publicKey, nowSec + pqTtl.inSeconds, _pqEpoch);
    _schedulePersistPqKeys();
  }

  /// Seals new self-addressed blobs classical while a signer-login device is on the account; existing blobs still open.
  void _refreshPqSealPolicy() {
    final capable = _identity?.privkey != null &&
        PqPolicy.allDevicesCapable(
          _pqDevices,
          _pqDeviceIdCached ?? '',
          nowSec: DateTime.now().millisecondsSinceEpoch ~/ 1000,
        );
    _storageSync?.setPqSealToSelf(capable);
  }

  /// Our decrypt candidates: current epoch first, then a few previous ones.
  List<({Uint8List kemSk, Uint8List kemPk})> pqSelfCandidateKeys() {
    final privkey = _identity?.privkey;
    final root = _pqRoot;
    if (privkey == null) {
      return root == null ? const [] : pqRootCandidates(root, _pqEpoch);
    }
    // Root-derived first; the nsec-derived half is permanent (spec §4).
    return pqSelfCandidates(privkey, _pqEpoch, root: root);
  }

  // The post-quantum root secret (docs/PQ-ROOT-SPEC.md).

  Uint8List? _pqRoot;

  /// The account has a root this device can't open (§7).
  bool _pqRootLocked = false;

  bool get pqRootHeld => _pqRoot != null;

  bool get pqRootLinkNeeded => _pqRootLocked;

  /// Whether §6 has run; until then any announced key is nsec-derived by default.
  bool _pqRootSettled = false;

  /// Asks the worker to delete this account's rows during a wipe, signed while the key is still here.
  Future<bool> purgeServerRecords({String? pubkey}) async {
    final sync = _storageSync;
    final signer = _signer;
    if (sync == null || signer == null) return false;
    if (pubkey != null &&
        (signer.pubkey != pubkey || _identity?.pubkey != pubkey)) {
      return false;
    }
    if (signer is Nip46SignerAdapter && !signer.connected) return false;
    try {
      return await sync.purgeAccount();
    } catch (_) {
      return false;
    }
  }

  Timer? _remotePanicTimer;
  bool _remotePanicBusy = false;
  bool _remotePanicWiping = false;

  @visibleForTesting
  Future<void> Function()? remotePanicWipeForTest;

  Uint8List? remotePanicActiveKey() {
    final s = _signer;
    if (s is! LocalSigner) return null;
    if (_identity?.pubkey != s.pubkey) return null;
    return s.privkey;
  }

  EventSigner? remotePanicActiveSigner() {
    final s = _signer;
    if (s is! Nip46SignerAdapter || !s.connected) return null;
    if (_identity?.pubkey != s.pubkey) return null;
    return s;
  }

  bool publishRemotePanicWrap(NostrEvent wrap) {
    final svc = _service;
    if (svc == null) return false;
    svc.publishDmQueued(wrap);
    return true;
  }

  void _startRemotePanic() {
    _remotePanicWiping = false;
    _remotePanicTimer?.cancel();
    _remotePanicTimer = Timer.periodic(
        RemotePanic.checkEvery, (_) => unawaited(checkRemotePanic()));
    unawaited(checkRemotePanic());
  }

  Future<bool>? _remotePanicRefusing;

  Future<bool> _deletionRefused(StorageSync sync) =>
      _remotePanicRefusing ??= _answerDeletionRefusal(sync)
          .catchError((_) => false)
          .whenComplete(() => _remotePanicRefusing = null);

  Future<bool> _answerDeletionRefusal(StorageSync sync) async {
    bool stopped() =>
        !identical(sync, _storageSync) ||
        _suspended ||
        _remotePanicWiping ||
        DeleteAccountRun.inProgress ||
        PanicWipe.inProgress;
    if (stopped()) return false;
    final kv = _ref.read(keyValueStoreProvider);
    if (!kv.getBool(StorageKeys.panicClearPending)) {
      final pubkey = _identity?.pubkey ?? '';
      if (pubkey.isEmpty) return false;
      await RemotePanicPrefs.ensureLoginAt(kv);
      final marker = RemotePanic.fromRow(pubkey, await sync.panicCheck());
      if (marker == null || stopped() || _identity?.pubkey != pubkey) {
        return false;
      }
      if (await _onRemotePanicMarker(marker) || stopped()) return false;
    }
    if (!await sync.panicClear()) return false;
    await kv.remove(StorageKeys.panicClearPending);
    return true;
  }

  Future<bool> checkRemotePanic() async {
    final wiped = await _checkRemotePanic();
    if (!wiped && !_suspended && _storageSync != null) {
      unawaited(_ref.read(deadSwitchProvider).checkIn());
      _ref.read(ecashProvider).start();
      _ref.read(scrupleProvider)
        ..onTurn = scrupleZaps.turn
        ..onZapsDue = () {
          unawaited(scrupleZaps.openZaps());
        }
        ..start();
    }
    return wiped;
  }

  Future<bool> _checkRemotePanic() async {
    final sync = _storageSync;
    if (_suspended ||
        sync == null ||
        _remotePanicBusy ||
        _remotePanicWiping ||
        PanicWipe.inProgress) {
      return false;
    }
    _remotePanicBusy = true;
    try {
      final kv = _ref.read(keyValueStoreProvider);
      await RemotePanicPrefs.ensureLoginAt(kv);
      if (kv.getBool(StorageKeys.panicClearPending)) {
        if (await sync.panicClear()) {
          await kv.remove(StorageKeys.panicClearPending);
        }
      }
      final pubkey = _identity?.pubkey ?? '';
      if (pubkey.isEmpty) return false;
      final row = await sync.panicCheck();
      if (_identity?.pubkey != pubkey) return false;
      return await _onRemotePanicMarker(RemotePanic.fromRow(pubkey, row));
    } catch (_) {
      return false;
    } finally {
      _remotePanicBusy = false;
    }
  }

  Future<bool> _onRemotePanicMarker(Map<String, dynamic>? marker) async {
    if (marker == null || _remotePanicWiping || PanicWipe.inProgress) {
      return false;
    }
    final pubkey = _identity?.pubkey ?? '';
    if (pubkey.isEmpty) return false;
    final kv = _ref.read(keyValueStoreProvider);
    final verdict = RemotePanic.decide(
      enabled: kv.getBool(StorageKeys.remotePanic),
      loginAt: RemotePanicPrefs.loginAt(kv),
      now: RemotePanicSignals.nowSec(),
      pubkey: pubkey,
      marker: marker,
      verify: RemotePanicSignals.verify,
    );
    if (!verdict.wipe) return false;
    _remotePanicWiping = true;
    _remotePanicTimer?.cancel();
    try {
      await _remotePanicWipeHere(deleted: verdict.reason == 'deleted');
    } catch (_) {}
    return true;
  }

  Future<void> _remotePanicWipeHere({required bool deleted}) async {
    final id = _identity;
    final notice = deleted && id != null
        ? DeletedNotice(nym: id.nym, pubkey: id.pubkey)
        : null;
    final accounts = _ref.read(accountsProvider);
    final index = accounts?.changes.value;
    if (accounts != null &&
        index != null &&
        index.activeAccount != null &&
        index.accounts.where((a) => a.pubkey.isNotEmpty).length > 1) {
      if (await accounts.logout()) {
        if (notice != null) showToast(notice.text, kind: ToastKind.info);
        return;
      }
    }
    if (notice != null) DeletedNotice.pending.value = notice;
    final run = remotePanicWipeForTest ?? _remotePanicWipeLocal;
    await run();
  }

  Future<void> _remotePanicWipeLocal() async {
    await PanicWipe.production().wipe();
    _ref.read(accountsProvider)?.forgetAll();
    await resetAfterPanic();
  }

  /// The root as its `nympq1…` code.
  String? get pqRootCode {
    final root = _pqRoot;
    return root == null ? null : pqRootToCode(root);
  }

  /// A root generated here whose code the user hasn't seen (§6.4).
  bool get pqRootBackupPending =>
      !_pqNoticeQuiet &&
      _ref
          .read(keyValueStoreProvider)
          .getString(StorageKeys.pqRootBackupNotice) ==
      'pending';

  Future<void> dismissPqRootBackupNotice() async =>
      _ref.read(keyValueStoreProvider).remove(StorageKeys.pqRootBackupNotice);

  /// Reads the locally held root (§5.3); with the vault on it arrives in [unlockedSecrets]; unreadable means no root.
  Future<Uint8List?> _loadPqRoot({Map<String, String>? unlockedSecrets}) async {
    final cached = _pqRoot;
    if (cached != null) return cached;
    final pubkey = _identity?.pubkey;
    if (pubkey == null) return null;
    final fsRaw = unlockedSecrets?[SecretKeys.fsChain];
    if (fsRaw != null && fsRaw.isNotEmpty) _fsRaw = fsRaw;
    String? raw = unlockedSecrets?[SecretKeys.pqRoot];
    if (raw == null || raw.isEmpty) {
      try {
        raw = await SecureStore().get(SecretKeys.pqRoot);
      } catch (_) {
        return null;
      }
    }
    final store = PqRootStore.parse(raw);
    _pqRootStore = store;
    _pqRootStoreUnreadable = store.unreadable;
    final code = store.codeFor(pubkey);
    if (code == null) return null;
    final root = pqRootFromCode(code);
    if (root == null) {
      _pqRootStoreUnreadable = true;
      return null;
    }
    return _pqRoot = root;
  }

  PqRootStore _pqRootStore = const PqRootStore();
  bool _pqRootStoreUnreadable = false;

  Uint8List? get _pqRootLegacy {
    final code = _pqRootStore.legacy;
    return code == null ? null : pqRootFromCode(code);
  }

  Future<bool> _writePqRootStore(PqRootStore store) async {
    if (_retired) return false;
    try {
      final vault = _ref.read(identityVaultProvider);
      final encoded = store.encode();
      if (encoded == null) {
        await SecureStore().remove(SecretKeys.pqRoot);
      } else {
        await vault.secretSet(SecretKeys.pqRoot, encoded);
      }
      _pqRootStore = store;
      _pqRootStoreUnreadable = false;
      return true;
    } catch (_) {
      return false;
    }
  }

  void _resetPqRootState() {
    _pqRootRetryTimer?.cancel();
    _pqRootRetryTimer = null;
    _pqRootRetryCount = 0;
    _pqRoot = null;
    _pqRootLocked = false;
    _pqRootSettled = false;
    _pqRootRecordPending = false;
    _pqRootInFlight = false;
    _pqRootStore = const PqRootStore();
    _pqRootStoreUnreadable = false;
    _pqLastPublishMs = 0;
    _pqSelfSignedAnnouncement = null;
    _setPqDevices(const [], null);
    _fs?.dispose();
    _fs = null;
    _fsAnnounced = null;
    _fsRaw = null;
    _pqRootWaitTimer?.cancel();
    _pqRootWaitTimer = null;
    _pqRootWaiters.clear();
    _pqRootCandidate = null;
  }

  /// Persists the root through the vault; false on failure, which must not count as adopted.
  Future<bool> _persistPqRoot(Uint8List root, {bool dropLegacy = false}) async {
    final pubkey = _identity?.pubkey;
    if (pubkey == null) return false;
    final ok = await _writePqRootStore(
        _pqRootStore.withCode(pubkey, pqRootToCode(root), dropLegacy: dropLegacy));
    if (!ok) return false;
    _pqRoot = root;
    _pqRootLocked = false;
    return true;
  }

  /// Generation and adoption (spec §6), once the boot settings read settles.
  Future<void> _ensurePqRoot() async {
    final sync = _storageSync;
    if (sync == null || _identity == null) return;
    if (PanicWipe.inProgress) return;
    // Re-ask until settled; an offline launch must not leave the session rootless.
    if (_pqRootSettled &&
        !_pqRootRecordPending &&
        (_pqRoot != null || _pqRootLocked)) {
      return;
    }
    // One run at a time, or overlapping runs could mint rival roots.
    if (_pqRootInFlight) return;
    _pqRootInFlight = true;
    try {
      await _ensurePqRootLocked(sync);
    } finally {
      _pqRootInFlight = false;
    }
    unawaited(_retryHeldArchive());
    unawaited(_fsStart());
  }

  ForwardSecrecy? _fs;
  FsPublic? _fsAnnounced;

  @visibleForTesting
  ForwardSecrecy? get fsForTest => _fs;

  bool get strictForwardSecrecy => _ref
      .read(keyValueStoreProvider)
      .getBool(StorageKeys.strictForwardSecrecy);

  bool get _serverHistoryChoice => _ref
      .read(keyValueStoreProvider)
      .getBool(StorageKeys.keepServerHistory, defaultValue: true);

  bool get keepsServerHistory => !strictForwardSecrecy && _serverHistoryChoice;

  bool get fsActive => _fs?.active ?? false;

  bool get fsWaitingForDevices =>
      (_fs?.synced ?? false) && !_fsDevicesOk();

  bool _fsDevicesOk() => PqPolicy.allDevicesFs(
        _pqDevices,
        _pqDeviceIdCached ?? '',
        nowSec: DateTime.now().millisecondsSinceEpoch ~/ 1000,
      );

  FsPublic? _fsPublicFor(String pubkey) {
    final fs = _fs;
    if (fs == null) {
      return null;
    }
    if (pubkey == _identity?.pubkey) return fs.selfPublic;
    return fs.usable(_pqRegistry.fsFor(
      pubkey,
      nowSec: DateTime.now().millisecondsSinceEpoch ~/ 1000,
      enabled: pqEnabled,
    ));
  }

  bool fsPeerStale(String pubkey) {
    final fs = _fs;
    if (fs == null || pubkey == _identity?.pubkey) return false;
    return fs.stale(_pqRegistry.fsFor(
      pubkey,
      nowSec: DateTime.now().millisecondsSinceEpoch ~/ 1000,
      enabled: true,
    ));
  }

  Future<void>? _fsFreshen(List<String> pubkeys) {
    final stale = pubkeys.where(fsPeerStale).take(_pqPrefetchMax).toList();
    if (stale.isEmpty) return null;
    return Future.wait([for (final pk in stale) ensurePqAnnouncement(pk)]);
  }

  bool _fsWaiting(String content) {
    final fs = _fs;
    return fs != null && (!fs.synced || fs.missing(content));
  }

  void _fsBump() {
    try {
      _ref.read(keepServerHistoryRevisionProvider.notifier).state++;
    } catch (_) {}
  }

  ForwardSecrecy _fsCreate(StorageSync sync, Identity identity) {
    final pubkey = identity.pubkey;
    bool live() => identical(_storageSync, sync) && _identity?.pubkey == pubkey;
    final fs = ForwardSecrecy(
      pubkey: pubkey,
      can: () =>
          live() &&
          sync.durableIdentity &&
          _pqRoot != null &&
          _pqRootSettled &&
          !_pqRootLocked,
      devicesOk: _fsDevicesOk,
      selfKem: pqSelfKey,
      request: sync.fsRequest,
      seal: sync.fsSeal,
      open: sync.fsOpen,
      persist: (chains) => _fsPersist(pubkey, chains),
      keepsHistory: () => keepsServerHistory,
      strict: () => strictForwardSecrecy,
      messagesRead: () => live() && sync.pmRestoreReached,
      replaceUnreadable: () => identity.privkey != null,
      keepSave: (state) async {
        final cache = _cache;
        if (cache == null || !cache.isOpen || !live()) return;
        await cache.saveMetaMap('fsKeepQueue', state);
      },
      keepLoad: () async {
        final cache = _cache;
        if (cache == null || !cache.isOpen) return const {};
        return cache.loadMetaMap('fsKeepQueue');
      },
      historyRows: sync.forgetHistoryRows,
      onReady: () {
        _fsBump();
        unawaited(_retryHeldArchive());
        unawaited(_service?.retryFsHeld());
      },
      onKeys: () => _service?.fsKeysChanged(),
      announced: () => _fsAnnounced,
      announce: () => unawaited(publishPqAnnouncement(force: true)),
      openSeal: (wrap) async {
        final sk = identity.privkey;
        if (sk == null) return null;
        final res = await CryptoWorker.instance.unwrap(wrap, [
          for (final k in pqSelfCandidateKeys())
            (sk: sk, bitchat: false, kemSk: k.kemSk, kemPk: k.kemPk),
        ], days: _fs?.keysFor(wrap.content) ?? const []);
        return res?.seal;
      },
    );
    sync.rowPlan = fs.rowPlan;
    return fs;
  }

  Future<void> _fsStart() async {
    final sync = _storageSync;
    final identity = _identity;
    if (sync == null || identity == null || !sync.durableIdentity) return;
    if (PanicWipe.inProgress || _retired) return;
    if (_pqRoot == null || !_pqRootSettled || _pqRootLocked) return;
    var fs = _fs;
    if (fs == null || fs.pubkey != identity.pubkey) {
      fs?.dispose();
      fs = _fs = _fsCreate(sync, identity);
      try {
        final raw = _fsRaw ?? await SecureStore().get(SecretKeys.fsChain);
        if (!identical(_fs, fs)) return;
        fs.restore(fsReadStore(raw)[identity.pubkey] ?? const []);
      } catch (_) {}
    }
    if (!fs.synced && _pqDevices.isEmpty) {
      try {
        await ensurePqAnnouncement(identity.pubkey);
      } catch (_) {}
    }
    if (!identical(_fs, fs)) return;
    await _pqDeviceId();
    await fs.sync();
    _fsBump();
  }

  String? _fsRaw;

  Future<void> _fsWrite(void Function(Map<String, List<FsChain>> m) edit) async {
    if (_retired) return;
    try {
      final store =
          fsReadStore(_fsRaw ?? await SecureStore().get(SecretKeys.fsChain));
      edit(store);
      if (store.isEmpty) {
        _fsRaw = null;
        await SecureStore().remove(SecretKeys.fsChain);
        return;
      }
      final raw = jsonEncode({
        for (final e in store.entries)
          e.key: {
            'chains': [for (final c in e.value) c.toJson()]
          }
      });
      _fsRaw = raw;
      await _ref
          .read(identityVaultProvider)
          .secretSet(SecretKeys.fsChain, raw);
    } catch (_) {}
  }

  Future<void> _fsPersist(String pubkey, List<FsChain> chains) =>
      _fsWrite((m) => m[pubkey] = chains);

  Future<void> _fsForget(String pubkey) => _fsWrite((m) => m.remove(pubkey));

  Future<void> setKeepServerHistory(bool on, {bool fromSync = false}) async {
    if (on == _serverHistoryChoice) return;
    final kept = keepsServerHistory;
    await _ref
        .read(keyValueStoreProvider)
        .setBool(StorageKeys.keepServerHistory, on);
    _fsBump();
    if (!fromSync) {
      _ref.read(settingsProvider.notifier).notePrefChanged('keepServerHistory');
    }
    _fsHistoryChanged(kept);
  }

  void _fsHistoryChanged(bool kept) {
    final sync = _storageSync;
    final identity = _identity;
    if (!kept || keepsServerHistory) return;
    if (sync == null || identity == null || !sync.durableIdentity) return;
    final fs = _fs ??= _fsCreate(sync, identity);
    unawaited(fs.forgetServer(now: true));
  }

  Future<void> setStrictForwardSecrecy(bool on, {bool fromSync = false}) async {
    if (on == strictForwardSecrecy) return;
    final kept = keepsServerHistory;
    await _ref
        .read(keyValueStoreProvider)
        .setBool(StorageKeys.strictForwardSecrecy, on);
    _fsBump();
    _fsHistoryChanged(kept);
    final fs = _fs;
    if (fs != null) unawaited(fs.applyKeepDays());
    if (fromSync) return;
    _ref
        .read(settingsProvider.notifier)
        .notePrefChanged('strictForwardSecrecy');
    if (on) await setKeepServerHistory(false);
  }

  bool _pqRootInFlight = false;
  bool _pqRootRecordPending = false;

  Future<void> _ensurePqRootLocked(StorageSync sync) async {
    // The decision lives in the pure, tested [pqRootDecide]; a visible row proves a root exists even if unparseable.
    _pqRootRetryTimer?.cancel();
    _pqRootRetryTimer = null;
    final record = sync.pqRootRecord;
    final recordReadable = record != null && record.isValid;
    final rowPresent = sync.pqRootRowPresent;
    var held = _pqRoot;
    if (held == null && sync.pqRootLoadSucceeded) {
      final legacy = _pqRootLegacy;
      if (legacy != null) {
        if (recordReadable && record.matches(legacy)) {
          if (await _persistPqRoot(legacy, dropLegacy: true)) held = legacy;
        } else if (!rowPresent) {
          if (await _persistPqRoot(legacy, dropLegacy: true)) held = legacy;
        }
      }
    }
    final matches = recordReadable && held != null && record.matches(held);
    if (held == null && !recordReadable && _pqRootStoreUnreadable) {
      _pqRootSettled = true;
      _pqRootLocked = true;
      sync.pqRootLocked = true;
      return;
    }

    final action = pqRootDecide(
      recordLoadSucceeded: sync.pqRootLoadSucceeded,
      recordPresent: rowPresent,
      recordReadable: recordReadable,
      holdRoot: held != null,
      recordMatchesHeldRoot: matches,
    );

    if (action != PqRootAction.wait) {
      _pqRootSettled = true;
      _pqRootRecordPending = false;
    }
    // Anything but awaitLink means we hold or will hold the root.
    if (action != PqRootAction.awaitLink && action != PqRootAction.wait) {
      sync.pqRootLocked = false;
    }

    switch (action) {
      case PqRootAction.wait:
        return;
      case PqRootAction.ready:
        // The boot announcement had no key; publish the real one.
        _pushPqKeysToPeers();
        if (sync.pqRootRowHybrid && held != null) {
          await sync.pqRootRecordSet(PqRootRecord.forRoot(held));
        }
        await publishPqAnnouncement(force: true);
        return;

      case PqRootAction.publishRecord:
        // A previous launch couldn't publish the record; publish it now or another device mints a rival root.
        final held = _pqRoot;
        if (held == null) return;
        await _createPqRoot(sync, existing: held);
        return;

      case PqRootAction.awaitLink:
        // Lets decode tell "can't read yet" from "can't read ever".
        sync.pqRootLocked = true;
        // §6.3: a root that doesn't open this account's record is dropped; prompt to link.
        if (recordReadable && !matches) _pqRoot = null;
        _pqRootLocked = true;
        if (!recordReadable && _signer is! LocalSigner) {
          _pqRootSettled = false;
          _schedulePqRootRetry(sync);
        }
        return;

      case PqRootAction.generate:
        // §6.4: persist first, publish second; an unpublished root is retried by publishRecord.
        final candidate = _pqRootCandidate;
        _pqRootCandidate = null;
        await _createPqRoot(sync, existing: candidate);
        return;
    }
  }

  Future<void> _createPqRoot(StorageSync sync, {Uint8List? existing}) async {
    final root = existing ?? pq.pqGenerateRoot();
    final held = _pqRoot;
    if (held == null || !_sameBytes(held, root)) {
      if (!await _persistPqRoot(root)) return;
    }
    if (existing == null) await _armPqRootBackupNotice();
    // Best-effort; publishRecord recovers a failure.
    await sync.pqRootRecordSet(PqRootRecord.forRoot(root));
    _pushPqKeysToPeers();
    await publishPqAnnouncement(force: true);
  }

  Future<void> _armPqRootBackupNotice() async {
    try {
      await _ref
          .read(keyValueStoreProvider)
          .setString(StorageKeys.pqRootBackupNotice, 'pending');
    } catch (_) {}
  }

  static bool _sameBytes(Uint8List a, Uint8List b) {
    if (a.length != b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (a[i] != b[i]) return false;
    }
    return true;
  }

  Uint8List? _pqRootCandidate;
  ({String pubkey, Uint8List root})? _pqRootForNewKey;

  Future<void> _seedNewKeyPqRoot(Identity identity,
      {required bool freshKey}) async {
    final pending = _pqRootForNewKey;
    _pqRootForNewKey = null;
    final seed = pqRootSeedForKey(
      holdRoot: _pqRoot != null,
      localKey: identity.privkey != null,
      pendingForThisKey: pending != null && pending.pubkey == identity.pubkey,
      freshKey: freshKey,
    );
    final Uint8List root;
    switch (seed) {
      case PqRootSeed.none:
        return;
      case PqRootSeed.pending:
        root = pending!.root;
      case PqRootSeed.generate:
        root = pq.pqGenerateRoot();
    }
    if (!await _persistPqRoot(root)) return;
    _pqRootSettled = true;
    _pqRootRecordPending = true;
    await _armPqRootBackupNotice();
  }

  static const List<Duration> _pqRootRetryDelays = [
    Duration(seconds: 15),
    Duration(seconds: 30),
    Duration(seconds: 60),
    Duration(seconds: 120),
  ];
  Timer? _pqRootRetryTimer;
  int _pqRootRetryCount = 0;

  void _schedulePqRootRetry(StorageSync sync) {
    if (_pqRootRetryTimer != null) return;
    final n = _pqRootRetryCount;
    if (n >= _pqRootRetryDelays.length) return;
    _pqRootRetryCount = n + 1;
    _pqRootRetryTimer = Timer(_pqRootRetryDelays[n], () async {
      _pqRootRetryTimer = null;
      if (_pqRootSettled || _storageSync != sync) return;
      try {
        await _mergeRemoteSettings(sync, mode: SettingsReadMode.root);
      } catch (_) {}
      await _ensurePqRoot();
      if (_pqRootSettled &&
          _storageSync == sync &&
          (!sync.settingsFullOk || _settingsGetFailed)) {
        try {
          await _mergeRemoteSettings(sync);
        } catch (_) {}
      }
    });
  }

  bool get pqRootRowUnreadable => _storageSync?.pqRootRowUnreadable ?? false;

  String pqRootLinkVerdict(String code) {
    final root = pqRootFromCode(code.trim());
    if (root == null) return 'invalid';
    final record = _storageSync?.pqRootRecord;
    if (record != null && record.isValid && !record.matches(root)) {
      return 'mismatch';
    }
    return 'ok';
  }

  Future<bool> linkPqRootFromCode(String code) async {
    final root = pqRootFromCode(code.trim());
    if (root == null) return false;

    // Check against the record's fingerprint, which is epoch-free; our epoch counter may have drifted from the announcer's.
    final record = _storageSync?.pqRootRecord;
    if (record != null && record.isValid) {
      if (!record.matches(root)) return false;
    } else {
      // No record: fall back to the announced key at the announcement's own epoch.
      final self = _identity?.pubkey;
      final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
      final announced = self == null
          ? null
          : _pqRegistry.keyFor(self, nowSec: nowSec, enabled: true);
      if (announced != null) {
        final epoch = _pqRegistry.epochFor(self!) ?? _pqEpoch;
        if (!pqRootMatchesAnnouncedKey(root, announced, epoch)) return false;
      }
    }

    if (!await _persistPqRoot(root)) return false;
    _pqRootRetryTimer?.cancel();
    _pqRootRetryTimer = null;
    _pqRootLocked = false;
    _pqRootSettled = true;
    final sync = _storageSync;
    if (sync != null && (record == null || !record.isValid) && sync.pqRootRowPresent) {
      sync.pqRootLocked = false;
      await sync.pqRootRecordSet(PqRootRecord.forRoot(root));
    }
    _pushPqKeysToPeers();
    await publishPqAnnouncement(force: true);
    // Re-read settings sealed to the root-derived key, or they stay on defaults.
    await _reloadSettingsAfterLink();
    unawaited(_fsStart());
    return true;
  }

  Future<bool> replacePqRootWithCode(String code) async {
    final root = pqRootFromCode(code.trim());
    if (root == null) return false;
    final sync = _storageSync;
    if (sync == null || _identity == null) return false;
    if (!await _persistPqRoot(root)) return false;
    _pqRootRetryTimer?.cancel();
    _pqRootRetryTimer = null;
    _pqRootLocked = false;
    _pqRootSettled = true;
    sync.pqRootLocked = false;
    sync.clearSettingsHashes();
    if (!await sync.pqRootRecordSet(PqRootRecord.forRoot(root))) return false;
    _pushPqKeysToPeers();
    await publishPqAnnouncement(force: true);
    await _reloadSettingsAfterLink();
    unawaited(_fsStart());
    return true;
  }

  /// Re-runs the settings restore after a link so previously unreadable rows apply now.
  Future<void> _reloadSettingsAfterLink() async {
    final sync = _storageSync;
    if (sync == null) return;
    try {
      sync.pqRootLocked = false;
      sync.clearSettingsHashes();
      await _mergeRemoteSettings(sync);
    } catch (_) {
      // A failed re-read leaves the next scheduled pull to catch up.
    }
    sync.resetD1Cursors();
    unawaited(_restorePmArchive(sync, force: true));
    unawaited(_backfillGroupArchive());
  }

  /// Re-pushes our ML-KEM keys so a mid-session link doesn't leave paths on the nsec-derived key.
  void _pushPqKeysToPeers() {
    final candidates = pqCapable
        ? pqSelfCandidateKeys()
        : const <({Uint8List kemSk, Uint8List kemPk})>[];
    _service?.setPqSelfKeys(candidates);
    _storageSync?.setPqSelfKeys(candidates);
  }

  PqPmPlan _pmPlanFor(Identity identity, String recipientPubkey) {
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final pqOn = PqPolicy.enabled(privkey: identity.privkey, mode: _pqMode);
    PqPmPlan plan;
    try {
      plan = PqPmPlan.decide(
        recipientKemKey:
            _pqRegistry.keyFor(recipientPubkey, nowSec: nowSec, enabled: pqOn),
        knownBitchat: _bitchatUsers.contains(recipientPubkey),
        knownNym: _nymUsers.contains(recipientPubkey) ||
            _ref.read(appStateProvider).nymchatPubkeys.contains(recipientPubkey),
        provenNymchat:
            _pqRegistry.isKnownNymchatClient(recipientPubkey, nowSec: nowSec),
        recipientAcceptsLayered: _pqRegistry.acceptsLayered(recipientPubkey,
            nowSec: nowSec, enabled: pqOn),
        bitchatSeenAtSec: _bitchatSeenAt[recipientPubkey] ?? 0,
        announcedAtSec:
            _pqRegistry.announcedAtFor(recipientPubkey, nowSec: nowSec),
      );
    } catch (e) {
      debugPrint('[PQ] send plan failed, falling back to dual-send: $e');
      plan = const PqPmPlan(kemPublicKey: null, bitchat: true, nym: true);
    }
    return plan;
  }

  /// Publishes a PM in the formats the peer understands: Bitchat, NIP-17, or both when unknown; self-copy is NIP-17.
  Future<List<String>> _publishDualPm({
    required UnsignedEvent rumor,
    required String recipientPubkey,
    void Function(NostrEvent wrap)? onWrap,
    String? queuedKey,
    Identity? sender,
    List<String>? bitchatIds,
  }) async {
    final service = _service;
    final identity = sender ?? _identity;
    if (service == null || identity == null) return const [];

    // Look up the announcement once before deciding; a lookup failure must never abort the send.
    try {
      await ensurePqAnnouncement(recipientPubkey);
    } catch (_) {}
    if (sender != null) {
      final live = _identity;
      if (!identical(_service, service) ||
          live == null ||
          !_sendKeyHolds(identity, live, service)) {
        throw StateError('identity changed');
      }
    }

    final plan = _pmPlanFor(identity, recipientPubkey);

    final signerSend = service.signer?.isRemote ?? false;
    final noteBitchat =
        plan.bitchat && signerSend && recipientPubkey != identity.pubkey;

    final signerCopy = noteBitchat && _peerHasBitchatEvidence(recipientPubkey);
    final keptIds = bitchatIds ?? const <String>[];
    final usedIds = <String>[];
    // One rumor per chunk: Bitchat drops TLV values over 255 bytes.
    final bitchatRumors = <UnsignedEvent>[];
    if (plan.bitchat && (!signerSend || signerCopy)) {
      final chunks = bitchat.chunkBitchatContent(rumor.content);
      for (var i = 0; i < chunks.length; i++) {
        final encoded = bitchat.encodeBitchatMessage(
          chunks[i],
          identity.pubkey,
          recipientPubkey: recipientPubkey,
          messageId: i < keptIds.length ? keptIds[i] : null,
        );
        usedIds.add(encoded.messageId);
        // No tags: Bitchat 1.7.1+ drops any inner rumor whose tags aren't empty or exactly [["p", recipient]].
        bitchatRumors.add(UnsignedEvent(
          pubkey: identity.pubkey,
          createdAt: rumor.createdAt,
          kind: EventKind.dmRumor,
          tags: const [],
          content: encoded.content,
        ));
      }
    }

    // Update the on-screen echo with the encryption that actually went out.
    for (final t in rumor.tags) {
      if (t.length > 1 && t[0] == 'x') {
        _ref.read(appStateProvider.notifier).markOwnMessagePq(t[1],
            pqEncrypted: plan.pq,
            pqRoot: plan.pq && pqSealIsRootSeeded(recipientPubkey));
        if (usedIds.isNotEmpty && keptIds.isEmpty) {
          _ref
              .read(appStateProvider.notifier)
              .setOwnBitchatMessageId(t[1], usedIds.first);
        }
        break;
      }
    }

    var copySent = false;
    final remote = service.signer;
    final copyFirst = signerCopy && !plan.nym && remote != null;
    if (copyFirst) {
      copySent = await _publishSignerBitchatCopy(
          service, remote, bitchatRumors, recipientPubkey);
    }
    final sendNym = plan.nym || (signerSend ? !copySent : bitchatRumors.isEmpty);

    final supportToken = pmSupportTokenFor(recipientPubkey);
    final sentRumor = PmLogic.withSupportToken(rumor, supportToken);
    final ownNymId = _tagValue(rumor.tags, 'x');
    if (ownNymId != null && ownNymId.isNotEmpty && bitchatRumors.isNotEmpty) {
      _noteSentBitchat(ownNymId, recipientPubkey, bitchatRumors);
    }
    if (sendNym && ownNymId != null && ownNymId.isNotEmpty) {
      _ref
          .read(appStateProvider.notifier)
          .markOwnRumorId(ownNymId, sentRumor.computeId());
    }
    final sent = await service.publishPM(
      rumor: sentRumor,
      recipientPubkey: recipientPubkey,
      settings: _msgSettings,
      onWrap: onWrap,
      bitchatRumors: signerSend ? const [] : bitchatRumors,
      sendNymWrap: sendNym,
      recipientKemPublicKey: plan.kemPublicKey,
      selfKemPublicKey: pqSelfKey(),
      recipientLayered: plan.layered,
      // Our own copy: layered unless a live device on this account only opens the combined format.
      selfLayered: pqSelfUsesLayered(),
      wrapTags: PmLogic.supportWrapTags(supportToken),
      queuedKey: queuedKey,
    );
    if (sent && signerCopy && remote != null && !copyFirst) {
      copySent = await _publishSignerBitchatCopy(
          service, remote, bitchatRumors, recipientPubkey);
    }
    if (sent && noteBitchat) {
      _noteSignerCannotReachBitchat(identity.pubkey, recipientPubkey,
          bitchatCopySent: copySent);
    }
    return usedIds;
  }

  Future<bool> _publishSignerBitchatCopy(NostrService service,
      EventSigner remote, List<UnsignedEvent> rumors, String recipientPubkey) async {
    var sent = false;
    try {
      for (final r in rumors) {
        final w = await giftwrap.nip59WrapAsync(
          rumor: r,
          senderSigner: remote,
          recipientPubkey: recipientPubkey,
          extraTags: const [],
          bitchatTime: true,
        );
        service.publishDmQueued(w);
        sent = true;
      }
    } catch (_) {}
    return sent;
  }

  final Map<String, ({String to, List<UnsignedEvent> rumors})> _sentPmBitchat =
      <String, ({String to, List<UnsignedEvent> rumors})>{};

  void _noteSentBitchat(
      String nymMessageId, String to, List<UnsignedEvent> rumors) {
    _sentPmBitchat.remove(nymMessageId);
    _sentPmBitchat[nymMessageId] = (to: to, rumors: List.unmodifiable(rumors));
    while (_sentPmBitchat.length > 200) {
      _sentPmBitchat.remove(_sentPmBitchat.keys.first);
    }
  }

  Future<void> _republishBitchatCopies(NostrService service, String to,
      List<UnsignedEvent> rumors) async {
    final sig = service.signer;
    if (sig == null || rumors.any((r) => r.pubkey != sig.pubkey)) return;
    if (sig is LocalSigner) {
      for (final r in rumors) {
        try {
          service.publishDmQueued(
              await giftwrap.bitchatWrap(
                  rumor: r, senderPrivkey: sig.privkey, recipientPubkey: to),
              tier: NostrService.rumorTier(r, 1));
        } catch (_) {}
      }
    } else {
      await _publishSignerBitchatCopy(service, sig, rumors, to);
    }
  }

  bool _peerHasBitchatEvidence(String pubkey) {
    if (_bitchatUsers.contains(pubkey) || (_bitchatSeenAt[pubkey] ?? 0) > 0) {
      return true;
    }
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    if (_nymUsers.contains(pubkey) ||
        _pqRegistry.isKnownNymchatClient(pubkey, nowSec: nowSec)) {
      return false;
    }
    final user = _ref.read(appStateProvider).users[pubkey];
    if (user == null) return false;
    return user.postedIn.any(GeoPresence.isGeohash);
  }

  PmSupportTokens? _pmSupportTokens;
  String? _pmSupportOwner;

  PmSupportTokens _pmSupportStore() {
    final owner = _service?.selfPubkey ??
        _identity?.pubkey ??
        _ref.read(appStateProvider).selfPubkey;
    final cached = _pmSupportTokens;
    if (cached != null && _pmSupportOwner == owner) return cached;
    final loaded = PmSupportTokens.decode(_ref
        .read(keyValueStoreProvider)
        .getString(StorageKeys.pmSupportTokensFor(owner)));
    _pmSupportTokens = loaded;
    _pmSupportOwner = owner;
    _publishPmSupportPeers(loaded);
    return loaded;
  }

  void _publishPmSupportPeers(PmSupportTokens store) {
    final notifier = _ref.read(pmSupportPeersProvider.notifier);
    final peers = store.peers;
    if (!setEquals(notifier.state, peers)) notifier.state = peers;
  }

  String? pmSupportTokenFor(String pubkey) =>
      _pmSupportStore().newestFor(pubkey);

  static String? _supportReplyRecipient(List<List<String>> tags, String? self) {
    for (final t in tags) {
      if (t.length > 1 && t[0] == 'p' && t[1] != self) return t[1];
    }
    return null;
  }

  void _notePmSupportToken(String sender, Map<String, dynamic> rumor) {
    final token = PmLogic.supportTokenOf(rumor);
    if (token == null) return;
    final store = _pmSupportStore();
    final owner = _pmSupportOwner;
    final peer = sender == owner
        ? _supportReplyRecipient(_tags(rumor), owner)
        : sender;
    if (peer == null || peer == owner) return;
    final ts = (rumor['created_at'] as num?)?.toInt() ?? 0;
    if (!store.record(peer, token, ts)) return;
    unawaited(_ref.read(keyValueStoreProvider).setString(
        StorageKeys.pmSupportTokensFor(_pmSupportOwner ?? ''),
        store.encode()));
    _publishPmSupportPeers(store);
  }

  static Duration debugPmSendOkTimeout = const Duration(seconds: 15);
  final Map<String, String> _sendingWraps = <String, String>{};
  final Map<String, List<NostrEvent>> _sentPmWraps = <String, List<NostrEvent>>{};
  final Map<String, Timer> _sendOkTimers = <String, Timer>{};

  void _noteSendingWrap(String nymMessageId, NostrEvent wrap) {
    _sendingWraps[wrap.id] = nymMessageId;
    (_sentPmWraps[nymMessageId] ??= <NostrEvent>[]).add(wrap);
    while (_sendingWraps.length > 600) {
      _sendingWraps.remove(_sendingWraps.keys.first);
    }
    while (_sentPmWraps.length > 200) {
      _sentPmWraps.remove(_sentPmWraps.keys.first);
    }
  }

  void _onDmAccepted(String eventId) {
    if (_retired) return;
    final nym = _sendingWraps.remove(eventId);
    if (nym == null) return;
    _sendingWraps.removeWhere((_, v) => v == nym);
    _sendOkTimers.remove(nym)?.cancel();
    try {
      _ref
          .read(appStateProvider.notifier)
          .markOwnSendState(nym, DeliveryStatus.sent);
    } catch (_) {}
  }

  void _armSendOk(String nymMessageId) {
    _sendOkTimers.remove(nymMessageId)?.cancel();
    _sendOkTimers[nymMessageId] =
        Timer(debugPmSendOkTimeout, () => _onSendOkTimeout(nymMessageId));
  }

  void _onSendOkTimeout(String nymMessageId) {
    _sendOkTimers.remove(nymMessageId);
    if (_retired) return;
    if (_suspended) {
      _armSendOk(nymMessageId);
      return;
    }
    final app = _ref.read(appStateProvider.notifier);
    if (app.ownSendStatus(nymMessageId) != DeliveryStatus.sending) return;
    final service = _service;
    if (service == null || !service.relayLinked) {
      _armSendOk(nymMessageId);
      return;
    }
    app.markOwnSendState(nymMessageId, DeliveryStatus.failed);
  }

  bool retryPmWraps(String? nymMessageId) {
    if (nymMessageId == null) return false;
    final wraps = _sentPmWraps[nymMessageId];
    final service = _service;
    if (wraps == null || wraps.isEmpty || service == null) return false;
    _ref
        .read(appStateProvider.notifier)
        .markOwnSendState(nymMessageId, DeliveryStatus.sending);
    for (final w in wraps) {
      _sendingWraps[w.id] = nymMessageId;
      service.publishDmQueued(w);
    }
    final copies = _sentPmBitchat[nymMessageId];
    if (copies != null) {
      unawaited(_republishBitchatCopies(service, copies.to, copies.rumors));
    }
    _armSendOk(nymMessageId);
    return true;
  }

  /// Queues a sent PM for receipt-driven auto-retry and starts the checker if idle.
  void _trackPendingDm({
    required String nymMessageId,
    required UnsignedEvent rumor,
    required String recipientPubkey,
    List<String> bitchatIds = const [],
  }) {
    _pendingDms[nymMessageId] = _PendingDm(
      rumor: rumor,
      recipientPubkey: recipientPubkey,
      lastAttemptMs: DateTime.now().millisecondsSinceEpoch,
      bitchatIds: bitchatIds,
    );
    _dmRetryTimer ??= Timer.periodic(
      const Duration(milliseconds: _kDmRetryCheckMs),
      (_) => _retryPendingDms(),
    );
  }

  /// True once the PM has a delivery status past `sent`.
  bool _isDmAcked(String nymMessageId) {
    final lists = _ref.read(appStateProvider).messages.values;
    for (final list in lists) {
      for (final m in list) {
        if (m.isOwn && m.nymMessageId == nymMessageId) {
          return m.deliveryStatus != DeliveryStatus.sent &&
              m.deliveryStatus != DeliveryStatus.sending &&
              m.deliveryStatus != DeliveryStatus.failed;
        }
      }
    }
    return false;
  }

  /// Retry tick: drop acked or maxed entries, re-publish the rest past cooldown, stop when empty.
  void _retryPendingDms() {
    if (_pendingDms.isEmpty) {
      _dmRetryTimer?.cancel();
      _dmRetryTimer = null;
      return;
    }
    final service = _service;
    final now = DateTime.now().millisecondsSinceEpoch;
    final done = <String>[];
    _pendingDms.forEach((id, pending) {
      if (_isDmAcked(id)) {
        done.add(id);
        return;
      }
      if (now - pending.lastAttemptMs < _kDmRetryCheckMs) return;
      // Cap reached: leave the bubble '✓ sent' (recipient offline, not a failure).
      if (pending.attempts >= _kDmRetryMaxAttempts) {
        done.add(id);
        return;
      }
      pending.attempts++;
      pending.lastAttemptMs = now;
      if (service != null) _resendPendingDm(service, pending);
    });
    for (final id in done) {
      _pendingDms.remove(id);
    }
    if (_pendingDms.isEmpty) {
      _dmRetryTimer?.cancel();
      _dmRetryTimer = null;
    }
  }

  @visibleForTesting
  void debugRetryPendingDmsNow() => _retryPendingDmsOnReconnect();

  void _resendPendingDm(NostrService service, _PendingDm pending) {
    unawaited(_publishDualPm(
      rumor: pending.rumor,
      recipientPubkey: pending.recipientPubkey,
      bitchatIds: pending.bitchatIds,
    ).then((ids) {
      if (pending.bitchatIds.isEmpty && ids.isNotEmpty) {
        pending.bitchatIds = ids;
      }
    }));
  }

  /// On reconnect, re-send every unacked PM, bypassing cooldown and cap.
  void _retryPendingDmsOnReconnect() {
    if (_pendingDms.isEmpty) return;
    final service = _service;
    if (service == null) return;
    final now = DateTime.now().millisecondsSinceEpoch;
    final done = <String>[];
    _pendingDms.forEach((id, pending) {
      if (_isDmAcked(id)) {
        done.add(id);
        return;
      }
      pending.lastAttemptMs = now;
      _resendPendingDm(service, pending);
    });
    for (final id in done) {
      _pendingDms.remove(id);
    }
  }

  List<List<String>> _contentTags(String content) => [
        ..._ref
            .read(liveCustomEmojiProvider.notifier)
            .emojiTagsForContent(content),
        ...media_notes.imetaTagsForContent(
            content, _ref.read(mediaFallbacksProvider).fallbacksFor),
        ...quoteTagsForContent(content),
      ];

  final Map<String, String> _quoteSources = <String, String>{};

  void noteQuoteSource(String author, String? messageId) {
    final a = author.trim().toLowerCase();
    if (a.isEmpty || messageId == null || messageId.isEmpty) return;
    final st = _ref.read(appStateProvider);
    final src = _ref.read(appStateProvider.notifier).messageById(messageId);
    final pk = (src?.pubkey ?? '').toLowerCase();
    if (src == null || src.isOwn || pk == st.selfPubkey.toLowerCase()) return;
    if (!RegExp(r'^[0-9a-f]{64}$').hasMatch(pk)) return;
    final sfx = ContentFilter.nymSuffix(a);
    if (sfx.isEmpty || !pk.endsWith(sfx)) return;
    _quoteSources.remove(a);
    _quoteSources[a] = pk;
    while (_quoteSources.length > 50) {
      _quoteSources.remove(_quoteSources.keys.first);
    }
  }

  List<List<String>> quoteTagsForContent(String content) {
    if (_quoteSources.isEmpty || !content.contains('>')) return const [];
    final out = <List<String>>[];
    for (final author in ContentFilter.quoteAuthors(content)) {
      final pk = _quoteSources[author.trim().toLowerCase()];
      if (pk != null && !out.any((t) => t[1] == pk)) out.add(['quote_pk', pk]);
      if (out.length >= 4) break;
    }
    return out;
  }

  Future<void> sendViewOnceOpened({
    required String onceId,
    required String senderPubkey,
    String? groupId,
  }) async {
    final identity = _identity;
    final service = _service;
    if (identity == null || service == null || senderPubkey.isEmpty) return;
    final ek = groupId == null ? null : _groups?.keysFor(groupId);
    await service.publishReceipt(
      messageIds: [onceId],
      receiptType: media_notes.MediaNoteKeys.receiptOpened,
      recipientPubkey: senderPubkey,
      encryptToPubkey: ek?.encryptionPubkeyFor(senderPubkey, identity.pubkey),
    );
    if (senderPubkey != identity.pubkey) {
      await service.publishReceipt(
        messageIds: [onceId],
        receiptType: media_notes.MediaNoteKeys.receiptOpened,
        recipientPubkey: identity.pubkey,
      );
    }
  }

  bool _onOnceOpenedReceipt(Map<String, dynamic> rumor) {
    final tags = _tags(rumor);
    if (_tagValue(tags, 'receipt') != media_notes.MediaNoteKeys.receiptOpened) {
      return false;
    }
    final from = rumor['pubkey'] as String? ?? '';
    if (from.isEmpty) return true;
    final self = _identity?.pubkey;
    final store = _ref.read(onceStoreProvider);
    var changed = false;
    for (final t in tags) {
      if (t.length < 2 || t[0] != 'x') continue;
      if (!RegExp(r'^[0-9a-f]{16}$').hasMatch(t[1])) continue;
      final hit = from == self
          ? store.markOpened(t[1])
          : store.markRemoteOpened(t[1], from);
      changed = changed || hit;
    }
    if (changed) _ref.read(onceRevisionProvider.notifier).state++;
    return true;
  }

  /// Publishes [content] to the active conversation without command interception (e.g. `/me` output).
  Future<void> sendMediaNoteContent(ChatView view, String content,
          {String? threadRoot}) =>
      _sendMessageContent(content, threadRoot: threadRoot, viewOverride: view);

  Future<bool> _sendMessageContent(String content,
      {String? threadRoot,
      ChatView? viewOverride,
      bool noThread = false,
      String? quoteSource}) async {
    var trimmed = content.trim();
    if (trimmed.isEmpty) return false;
    final appState = _ref.read(appStateProvider.notifier);
    final state = _ref.read(appStateProvider);
    final service = _service;
    final identity = _identity;
    final view = viewOverride ?? state.view;
    if (_isGeoView(view)) trimmed = lineQuote(trimmed);

    // In a thread view, reply into the thread only if its root belongs to this conversation.
    if (threadRoot == null && !noThread) {
      final at = _ref.read(activeThreadProvider);
      if (at != null && at.view == view && appThreadsEnabled) {
        threadRoot = at.rootId;
      }
    }
    final laneSend = view.kind == ViewKind.pm &&
        isVerifiedBot(view.id) &&
        (_botQuietRef(threadRoot) || _botQuietRef(quoteSource));
    if (!laneSend) recordOwnActivity();
    _markDirty(view.storageKey);

    final meshBridge = _ref.read(meshControllerProvider.notifier).bridge;
    final route = meshBridge?.routeFor(view) ?? MeshRoute.nostr;
    if (meshBridge != null && !laneSend && meshBridge.groupNeedsRadio(view)) {
      _emitSystemMessage(tr(kMeshNotRunning));
      return false;
    }
    if (meshBridge != null && meshBridge.groupLocked(view)) return false;
    if (meshBridge != null &&
        !laneSend &&
        (route == MeshRoute.meshOnly ||
            (route == MeshRoute.meshFirst && meshPmFits(trimmed)))) {
      await meshBridge.sendFromComposer(view, trimmed, threadRoot: threadRoot);
      return true;
    }
    if (view.kind == ViewKind.channel && isBluetoothMeshChannel(view.id)) {
      _emitSystemMessage(tr(kMeshNotRunning));
      return false;
    }
    if (meshBridge == null && await _meshOnlyChannel(view)) {
      _emitSystemMessage(tr(kMeshNotRunning));
      return false;
    }

    if (view.kind == ViewKind.channel) {
      // Optimistic local echo with a temp `_optim_*` id.
      final echo = appState.sendLocal(trimmed,
          threadRoot: threadRoot, viewOverride: view);
      if (service == null || identity == null) return false;
      final meshCopy = meshBridge != null &&
              !laneSend &&
              meshBridge.wantsChannelMeshCopy(view)
          ? await meshBridge.sendChannelCopy(view.id, trimmed)
          : null;
      final isGeo = state.channels
          .any((c) => c.key == view.id.toLowerCase() && c.isGeohash);
      final typed = _takeTypingForSend(view);
      final ahead = _channelSendTail;
      final turn = Completer<void>();
      _channelSendTail = turn.future;
      final heldKey = echo?.id;
      var held = false;
      try {
        final waiting = _awaitAttestBadge();
        if (heldKey != null && _attestPendingFor(service)) {
          held = true;
          QueuedSends.instance.register(heldKey, heldKey);
          QueuedSends.instance.markHeld(heldKey);
        }
        await waiting;
        if (held) {
          held = false;
          QueuedSends.instance.release(heldKey!);
        }
        await ahead;
        final live = _identity;
        if (!identical(_service, service) ||
            live == null ||
            !_sendKeyHolds(identity, live, service)) {
          throw StateError('identity changed');
        }
        final signed = await service.publishChannelMessage(
          channelKey: view.id,
          content: trimmed,
          nym: _wireNym(live),
          geohash: isGeo ? view.id : null,
          emojiTags: _contentTags(trimmed),
          // Clamped up to the Nymchat floor by the service.
          powDifficulty: _ref.read(settingsProvider.notifier).powDifficulty,
          threadRoot: threadRoot,
          queuedKey: echo?.id,
          extraTags: [
            if (meshCopy != null) ['nymmesh', meshCopy],
          ],
        );
        // Swap in the real id and register it so the relay echo dedups; without a signer the echo just stays.
        if (signed != null && echo != null) {
          appState.replaceOptimistic(
            echo.id,
            signed.id,
            realCreatedAt: signed.createdAt,
            realMs: int.tryParse(signed.tagValue('ms') ?? ''),
            powTarget: EventMapper.powTargetOf(signed),
          );
        }
      } catch (_) {
        if (held) QueuedSends.instance.release(heldKey!);
        if (echo != null) appState.markOptimisticFailed(echo.id);
      } finally {
        if (!turn.isCompleted) turn.complete();
        if (identical(_channelSendTail, turn.future)) _channelSendTail = null;
        if (typed) _stopTypingAfterSend(view, identity);
      }
      return true;
    }

    if (view.kind == ViewKind.pm) {
      // Bot `?` control commands are handled on-device and never encrypted, published, shown or stored.
      if (isVerifiedBot(view.id)) {
        if (botPMCommandRe.hasMatch(canonicalizeCommandInput(trimmed))) {
          unawaited(_ref
              .read(botChatControllerProvider.notifier)
              .handleBotPMCommand(trimmed,
                  threadRoot: threadRoot, quoteSource: quoteSource));
          return true;
        }
        // Route through the engine so exactly one bot-addressed wrap is published and its id rides the paid request.
        unawaited(_ref
            .read(botChatControllerProvider.notifier)
            .sendUserBotPM(trimmed, quoteSource: quoteSource));
        return true;
      }
      if (appState.ownSendingWith(view.storageKey, trimmed,
          threadRoot: threadRoot)) {
        return true;
      }
      final nymMessageId = PmLogic.generateSharedEventId();
      final echo = appState.sendLocal(trimmed,
          nymMessageId: nymMessageId,
          threadRoot: threadRoot,
          viewOverride: view,
          sending: true);
      echo?.expiresAt = _msgSettings
          .expirationFor(DateTime.now().millisecondsSinceEpoch ~/ 1000);
      if (service == null || identity == null) {
        appState.markOwnSendState(nymMessageId, DeliveryStatus.failed);
        return false;
      }
      final base = PmLogic.buildPmRumor(
        selfPubkey: identity.pubkey,
        recipientPubkey: view.id,
        content: trimmed,
        nymMessageId: nymMessageId,
        // Thread reply marker rides inside the encrypted rumor.
        extraTags: [
          if (threadRoot != null && threadRoot.isNotEmpty)
            ['nymthread', threadRoot],
        ],
      );
      // Append NIP-30 declarations for known custom shortcodes in the body.
      final emojiTags = _contentTags(trimmed);
      final rumor = emojiTags.isEmpty
          ? base
          : UnsignedEvent(
              pubkey: base.pubkey,
              createdAt: base.createdAt,
              kind: base.kind,
              tags: [...base.tags, ...emojiTags],
              content: base.content,
            );
      try {
        final bitchatIds = await _publishDualPm(
          rumor: rumor,
          recipientPubkey: view.id,
          onWrap: (w) {
            _archiveSentWrap(w);
            _noteSendingWrap(nymMessageId, w);
            final to = w.tagValue('p');
            if (view.id == identity.pubkey ? to == view.id : to != view.id) {
              appState.adoptOwnSendId(nymMessageId, w.id);
            }
          },
          queuedKey: nymMessageId,
          sender: identity,
        );
        _armSendOk(nymMessageId);
        // Queue for auto-retry until a receipt acks it; the verified bot never sends receipts, so its PMs aren't queued.
        if (!isVerifiedBot(view.id)) {
          _trackPendingDm(
            nymMessageId: nymMessageId,
            rumor: rumor,
            recipientPubkey: view.id,
            bitchatIds: bitchatIds,
          );
        }
      } catch (_) {
        // Publish failed: flip the bubble to failed.
        if (echo != null) appState.markOptimisticFailed(echo.id);
      }
      return true;
    }

    if (view.kind == ViewKind.group) {
      final group = appState.groupById(view.id);
      if (service == null || identity == null || group == null) {
        appState.sendLocal(trimmed, viewOverride: view);
        return false;
      }
      final blocked =
          _ref.read(groupToolsProvider).sendBlockedReason(group.id, trimmed);
      if (blocked != null) {
        _emitSystemMessage(blocked);
        return false;
      }
      final groupSigner = _signer;
      if (groupSigner is Nip46SignerAdapter && !groupSigner.connected) {
        _emitSystemMessage(tr(
            "Your remote signer isn't connected, so this group message can't "
            'be signed. Reconnect it and try again.'));
        return false;
      }
      // Build and send first so we know the shared id, then echo with it.
      final ek = _groups!.keysFor(group.id);
      final next = ek.rotateSelf();
      _applyEphemeralKeys();
      // After a self-key rotation: persist, re-REQ the ephemeral sub, and sync so other devices can decrypt.
      _afterSelfKeyRotation();
      final nymMessageId = GroupLogic.generateGroupId();
      final groupEcho = appState.sendLocal(trimmed,
          nymMessageId: nymMessageId,
          threadRoot: threadRoot,
          viewOverride: view);
      groupEcho?.expiresAt = _msgSettings
          .expirationFor(DateTime.now().millisecondsSinceEpoch ~/ 1000);
      final rumor = GroupLogic.buildGroupMessageRumor(
        group: group,
        selfPubkey: identity.pubkey,
        content: trimmed,
        nymMessageId: nymMessageId,
        ephemeralPk: next.pk,
        // NIP-30 declarations, the owner's metadata piggyback, and the thread marker.
        extraTags: [
          if (threadRoot != null && threadRoot.isNotEmpty)
            ['nymthread', threadRoot],
          ..._contentTags(trimmed),
          ...GroupLogic.groupMetaPiggybackTags(group, identity.pubkey),
        ],
      );
      String? selfTarget;
      final reached = await service.publishGroupMessage(
        rumor: rumor,
        recipients: group.members,
        encryptTo: (pk) {
          final target = ek.encryptionPubkeyFor(pk, identity.pubkey);
          if (pk == identity.pubkey) selfTarget = target;
          return target;
        },
        settings: _msgSettings,
        onWrap: (w) {
          _archiveSentWrap(w);
          if (selfTarget != null && w.tagValue('p') == selfTarget) {
            appState.adoptOwnSendId(nymMessageId, w.id);
          }
        },
        kemKeyFor: _pqGroupKeyFor,
        layeredFor: _pqGroupLayeredFor,
        // Partial PQ coverage must not read as protected, so the badge carries the count.
        rootSeededFor: pqPeerIsRootSeeded,
        queuedKey: nymMessageId,
        onCoverage: (pq, total, root) => appState.markOwnMessagePq(nymMessageId,
            coverage: (pq: pq, total: total),
            // Our root matters too: the self-archive copy is sealed to it.
            pqRoot:
                total > 0 && pq == total && root == total && _pqRoot != null),
      );
      if (!reached && groupEcho != null) {
        appState.markOptimisticFailed(groupEcho.id);
      }
      return reached;
    }
    return false;
  }

  void _forgetLastKeyNotifications() {
    notificationTaps.drop();
    NotificationService().takeInitialPayload();
    unawaited(NotificationService.cancelEverything());
  }

  String _wireNym(Identity identity) {
    if (identity.loginMethod == null || !isPlaceholderNym(identity.nym)) {
      return identity.nym;
    }
    return _ref.read(appStateProvider).kind0Name(identity.pubkey) != null
        ? identity.nym
        : '';
  }

  bool _sendKeyHolds(Identity identity, Identity live, NostrService service) =>
      service.signer?.pubkey == live.pubkey && live.pubkey == identity.pubkey;

  bool _takeTypingForSend(ChatView view) {
    final key = view.storageKey;
    _typingStopTimers.remove(key)?.cancel();
    _typingStartTimers.remove(key)?.cancel();
    _typingThrottle.remove(key);
    return _typingStartedFor.remove(key);
  }

  void _stopTypingAfterSend(ChatView view, Identity identity) {
    if (_identity?.pubkey != identity.pubkey) return;
    unawaited(_sendTypingStop(view));
  }

  void _lapseTyping(ChatView view) {
    final key = view.storageKey;
    _typingStopTimers.remove(key)?.cancel();
    _typingStartTimers.remove(key)?.cancel();
    _typingStartedFor.remove(key);
  }

  // Command effects.

  /// `/join`: sanitize, block-check, add and switch; geohash channels register their geohash.
  void cmdJoin(String rawChannel) {
    var channel = rawChannel.trim();
    if (channel.startsWith('#')) channel = channel.substring(1);
    channel = sanitizeChannelName(channel);
    if (channel.isEmpty) {
      _emitSystemMessage(
          tr('Invalid channel name. Only letters and numbers are allowed.'));
      return;
    }
    final blocked = _ref.read(appStateProvider).blockedChannels;
    if (blocked.contains(channel)) {
      _emitSystemMessage(tr(
          'Channel #{channel} is blocked. Use /unblock #{channel} to unblock it first.',
          {'channel': channel}));
      return;
    }
    final geohash = isChannelGeohash(channel) ? channel : '';
    addChannel(channel, geohash: geohash);
    switchChannel(channel, geohash: geohash);
  }

  /// `/leave` for channels; PM/group leave is wired via [setCommandHooks].
  void cmdLeave() {
    final state = _ref.read(appStateProvider);
    if (state.view.kind != ViewKind.channel) return;
    final key = state.view.id.toLowerCase();
    if (key == 'nymchat') {
      _emitSystemMessage(tr('Cannot leave the default #nymchat channel'));
      return;
    }
    ChannelEntry? entry;
    for (final c in state.channels) {
      if (c.key == key) entry = c;
    }
    final forgot = _removeChannel(key);
    if (forgot == null) return;
    final channel = entry?.channel ?? key;
    final geohash = entry?.isGeohash == true ? entry!.geohashKey : '';
    showUndoToast(tr('Left channel #{key}', {'key': key}), () {
      if (_ref.read(appStateProvider).blockedChannels.contains(key)) return;
      unawaited(forgot.then((was) async {
        if (was) await _rememberMeshGroup(key);
      }));
      addChannel(channel, geohash: geohash);
      switchChannel(channel, geohash: geohash);
    });
  }

  /// `/who`: current-channel users active within 300s.
  void cmdWho() {
    final state = _ref.read(appStateProvider);
    final key = state.view.id.toLowerCase();
    final now = DateTime.now().millisecondsSinceEpoch;
    final me = _ref
        .read(appStateProvider.notifier)
        .selfCountedIn(key, nowMs: now);
    final names = [
      ?me,
      ...state.users.values.where((u) =>
          u.pubkey != state.selfPubkey &&
          u.onlineIn(key, now) &&
          !state.isPersonHidden(u.pubkey, u.nym)),
    ]
        .map((u) => '${stripPubkeySuffix(u.nym)}#${getPubkeySuffix(u.pubkey)}')
        .toList()
      ..sort();
    _emitFeedMessage(tr('Online nyms in this channel: {names}',
        {'names': names.isEmpty ? tr('none') : names.join(', ')}));
  }

  Future<void> cmdNick(String newNym) async {
    final next = normalizeNym(newNym, pubkey: _identity?.pubkey);
    if (next.isEmpty) {
      _emitSystemMessage(tr('Usage: /nick newnym'));
      return;
    }
    if (stripPubkeySuffix(_identity?.nym ?? '') == next) {
      _emitSystemMessage(tr('That is already your current nym'));
      return;
    }
    if (isReservedNick(next, pubkey: _identity?.pubkey)) {
      final challenge = _dispatcher.hooks.openDevNsecChallenge;
      if (challenge != null) {
        challenge();
        return;
      }
      _emitSystemMessage(tr('Nickname change canceled.'));
      return;
    }
    await saveProfile(name: next);
    _emitSystemMessage(tr(
        "Your nym's new nick is now {nick}", {'nick': _identity?.nym ?? next}));
  }

  Future<void> cmdSetAway(String message) async {
    await _away.enable(message);
    _emitSystemMessage(
        tr('Away message set: "{message}"', {'message': message}));
    _emitSystemMessage(
        tr('You will auto-reply to mentions in ALL channels while away'));
  }

  Future<void> cmdBack() async {
    if (!await _away.disable()) {
      _emitSystemMessage(tr('You were not away'));
      return;
    }
    _emitSystemMessage(tr('Away message cleared - you are back!'));
  }

  /// TODO(verify): a real clear needs an app_state clear API.
  void cmdClear() => _emitSystemMessage(tr('Chat cleared'));

  void cmdShare() {
    final state = _ref.read(appStateProvider);
    if (state.view.kind != ViewKind.channel) return;
    _emitFeedMessage('https://app.nym.bar/#${state.view.id}');
  }

  /// `/quit`: stops the service and clears the saved dev nsec and pubkey-scoped lightning address.
  void cmdQuit() {
    _emitSystemMessage(tr('Disconnecting from Nymchat...'));
    final pubkey = _identity?.pubkey;
    if (pubkey != null && pubkey.isNotEmpty) {
      unawaited(_ref
          .read(keyValueStoreProvider)
          .remove(StorageKeys.lightningAddressFor(pubkey)));
    }
    unawaited(SecureStore().remove(SecretKeys.devNsec));
    unawaited(_service?.stop());
  }

  /// `/block`: block a #channel or a user.
  void cmdBlock(String arg) {
    final state = _ref.read(appStateProvider);
    final target = arg.trim();
    if (target.isEmpty) {
      if (state.view.kind != ViewKind.channel) {
        _emitSystemMessage(tr(
            'Usage: /block nym, /block nym#xxxx, /block [pubkey], or /block #channel'));
        return;
      }
      final key = state.view.id.toLowerCase();
      if (key == 'nymchat') {
        _emitSystemMessage(tr('Cannot block the default #nymchat channel'));
        return;
      }
      if (blockChannel(key)) {
        _emitSystemMessage(isChannelGeohash(key)
            ? tr('Blocked geohash channel #{key}', {'key': key})
            : tr('Blocked channel #{key}', {'key': key}));
        switchChannel('nymchat');
      }
      return;
    }
    final hit = blockTargetIn(target, nickUsersOf(state.users));
    if (hit != null && hit.isChannel) {
      final name = hit.name;
      if (name == 'nymchat') {
        _emitSystemMessage(tr('Cannot block the default #nymchat channel'));
        return;
      }
      if (blockChannel(name)) {
        _emitSystemMessage(isChannelGeohash(name)
            ? tr('Blocked geohash channel #{name}', {'name': name})
            : tr('Blocked channel #{name}', {'name': name}));
      }
      return;
    }
    if (hit != null && hit.isAmbiguous) {
      _emitAmbiguousNym(hit);
      return;
    }
    final pk = hit?.pubkey;
    if (pk == null) {
      _emitSystemMessage(tr('User {target} not found', {'target': target}));
      return;
    }
    blockUser(pk);
  }

  /// `/unblock`: unblock a #channel or a user.
  void cmdUnblock(String arg) {
    final state = _ref.read(appStateProvider);
    final target = arg.trim();
    final users = nickUsersOf(state.users);
    if (target.startsWith('#') &&
        (state.blockedChannels.contains(target.substring(1).toLowerCase()) ||
            (resolveTargetIn(target, users) == null &&
                channelTargetOf(target).isNotEmpty))) {
      final name = state.blockedChannels.contains(target.substring(1).toLowerCase())
          ? target.substring(1).toLowerCase()
          : channelTargetOf(target);
      if (state.blockedChannels.contains(name)) {
        unblockChannelEffect(name);
        _emitSystemMessage(isChannelGeohash(name)
            ? tr('Unblocked geohash channel #{name}', {'name': name})
            : tr('Unblocked channel #{name}', {'name': name}));
      } else {
        _emitSystemMessage(
            tr('Channel #{name} is not blocked', {'name': name}));
      }
      return;
    }
    final hit = resolveTargetIn(target, users);
    if (hit != null && hit.isAmbiguous) {
      _emitAmbiguousNym(hit);
      return;
    }
    final pk = hit?.pubkey;
    if (pk == null || !state.blockedUsers.contains(pk)) {
      _emitSystemMessage(
          tr('User {target} not found or is not blocked', {'target': target}));
      return;
    }
    unblockUser(pk);
  }

  /// Unblocks [key] and persists.
  void unblockChannelEffect(String key) {
    _ref.read(appStateProvider.notifier).unblockChannel(key);
    _persistSet(StorageKeys.blockedChannels,
        _ref.read(appStateProvider).blockedChannels);
  }

  /// Whether [key] is a geohash channel (valid geohash, non-default).
  bool isChannelGeohash(String key) => isValidGeohash(key) && key != 'nymchat';

  /// Opens or creates a PM with [peerPubkey], canonicalized to lowercase hex so every entry point hits the same thread.
  void startPM(String peerPubkey, {String? nym}) {
    var peer = peerPubkey.trim();
    // Accept hex, npub or nprofile.
    final normalized = normalizePubkeyInput(peer);
    if (normalized != null) {
      peer = normalized;
    } else if (RegExp(r'^(npub|nprofile)1', caseSensitive: false)
        .hasMatch(peer)) {
      return; // malformed bech32 key — nothing to open
    }
    if (peer.isEmpty) return;
    final appState = _ref.read(appStateProvider.notifier);
    appState.ensurePMConversation(peer, nym: nym);
    appState.switchView(ChatView.pm(peer));
    // Resolve the peer's kind-0 so a brand-new PM shows their avatar and nym.
    ensureProfiles([peer]);
  }

  /// Creates a group, registers it and switches; optional extras flow into the bootstrap invite.
  Future<Group?> createGroup(
    String name,
    List<String> memberPubkeys, {
    String? avatar,
    String? banner,
    String? description,
    bool allowMemberInvites = true,
  }) async {
    final service = _service;
    final identity = _identity;
    final groups = _groups;
    if (service == null || identity == null || groups == null) return null;
    // Each message costs one gift wrap per member, so bound fan-out.
    if ({...memberPubkeys, identity.pubkey}.length > kMaxGroupMembers) {
      _emitSystemMessage(tr(
          'Groups are limited to {n} members (every message is encrypted separately for each member).',
          {'n': '$kMaxGroupMembers'}));
      return null;
    }
    final group = await groups.createGroup(
      selfPubkey: identity.pubkey,
      name: name,
      memberPubkeys: memberPubkeys,
      avatar: avatar,
      banner: banner,
      description: description,
      allowMemberInvites: allowMemberInvites,
      settings: _msgSettings,
    );
    if (group == null) return null;
    final appState = _ref.read(appStateProvider.notifier);
    appState.upsertGroup(group);
    appState.switchView(ChatView.group(group.id));
    return group;
  }

  /// Joiner side of an invite link: gift-wraps a `group-join-request` to the sharer; opens the group if already known.
  Future<void> joinGroupViaInvite(GroupInviteToken token) async {
    final appState = _ref.read(appStateProvider.notifier);
    // Already a member: just open it.
    if (appState.groupById(token.groupId) != null) {
      appState.switchView(ChatView.group(token.groupId));
      return;
    }
    final identity = _identity;
    final service = _service;
    // Our own invite link.
    if (identity != null && token.approver == identity.pubkey) {
      _emitSystemMessage(tr('That is your own invite link.'));
      return;
    }
    final sanitized = _sanitizeGroupName(token.name);
    final name = sanitized.isEmpty ? tr('this group') : sanitized;
    if (identity == null || service == null || !service.canSign) {
      _emitSystemMessage(tr(
          'Pick a nym or log in to join "{name}", then you\'ll be added.',
          {'name': name}));
      return;
    }
    recordOwnActivity();
    final subject = token.name.isEmpty
        ? 'Group'
        : (token.name.length > 80 ? token.name.substring(0, 80) : token.name);
    final rumor = UnsignedEvent(
      pubkey: identity.pubkey,
      createdAt: DateTime.now().millisecondsSinceEpoch ~/ 1000,
      kind: EventKind.dmRumor, // 14
      tags: [
        ['p', token.approver],
        ['g', token.groupId],
        ['subject', subject],
        ['type', GroupControlType.joinRequest],
        ['invite_epoch', '${token.epoch}'],
        ['x', PmLogic.generateSharedEventId()],
      ],
      content: 'requested to join via invite link',
    );
    final pending =
        _ref.read(groupToolsProvider).rememberPendingJoin(token.toPayload());
    try {
      await service.publishGiftWrappedRumor(
        rumor: rumor,
        recipients: [token.approver],
      );
      if (pending.approval) {
        _emitSystemMessage(tr(
            'Join request sent for "{name}". Waiting for approval from an admin.',
            {'name': name}));
        return;
      }
      _emitSystemMessage(tr(
          'Join request sent for "{name}". You\'ll be added once a member is online.',
          {'name': name}));
    } catch (_) {
      _emitSystemMessage(tr('Failed to send join request. Please try again.'));
    }
  }

  /// Sends [body] as a gift-wrapped PM (plus self-copy) to the verified developer; false when empty or unable to send.
  Future<bool> sendContactMessage(String body) async {
    final trimmed = body.trim();
    if (trimmed.isEmpty) return false;
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null || !service.canSign) return false;

    recordOwnActivity();

    final nymMessageId = PmLogic.generateSharedEventId();
    final rumor = PmLogic.buildPmRumor(
      selfPubkey: identity.pubkey,
      recipientPubkey: verifiedDeveloperPubkey,
      content: trimmed,
      nymMessageId: nymMessageId,
    );
    try {
      final peerKem = _pqLayeredPeerKey(verifiedDeveloperPubkey);
      return await service.publishPM(
        rumor: rumor,
        recipientPubkey: verifiedDeveloperPubkey,
        settings: _msgSettings,
        recipientKemPublicKey: peerKem,
        recipientLayered: peerKem != null,
        selfKemPublicKey: pqSelfKey(),
        selfLayered: pqSelfUsesLayered(),
      );
    } catch (_) {
      return false;
    }
  }

  /// Gift-wraps our nickname, avatar and transferable settings to [recipientPubkey]; true if published.
  Future<bool> sendSettingsTransfer(String recipientPubkey) async {
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null || !service.canSign) return false;

    recordOwnActivity();

    // Flatten section payloads and drop per-section `v` markers to match the PWA's flat shape.
    final settings = _ref.read(settingsProvider);
    final transferSettings = <String, dynamic>{};
    StorageSync.buildSectionPayloads(settings).forEach((_, fields) {
      fields.forEach((k, v) {
        if (k == 'v') return;
        transferSettings[k] = v;
      });
    });
    // Strip the device-local keys the PWA deletes before sending.
    for (final k in const [
      'closedPMs',
      'leftGroups',
      'notificationLastReadTime',
      'userJoinedChannels',
      'pinnedChannels',
    ]) {
      transferSettings.remove(k);
    }

    final avatar =
        _ref.read(appStateProvider).users[identity.pubkey]?.profile?.picture ??
            '';
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final payload = <String, dynamic>{
      'fromPubkey': identity.pubkey,
      'fromNym': identity.nym,
      'toPubkey': recipientPubkey,
      'transferredAt': nowSec,
      'nickname': identity.nym,
      'avatarUrl': avatar,
      'settings': transferSettings,
    };

    final rumor = UnsignedEvent(
      pubkey: identity.pubkey,
      createdAt: nowSec,
      kind: EventKind.appData, // 30078
      tags: [
        ['d', 'nym-settings-transfer-${identity.pubkey}-$recipientPubkey'],
        ['title', 'Nymchat Settings Transfer'],
        ['p', recipientPubkey],
        ['settings-transfer-to', recipientPubkey],
      ],
      content: jsonEncode(payload),
    );
    try {
      return await service.publishGiftWrappedRumor(
        rumor: rumor,
        recipients: [recipientPubkey],
      );
    } catch (_) {
      return false;
    }
  }

  // Cache size / clear; both no-op before [init].

  /// On-disk cache size in bytes; 0 before the cache opens.
  Future<int> cacheSizeBytes() async {
    final cache = _cache;
    if (cache == null || !cache.isOpen) return 0;
    return cache.totalBytes();
  }

  /// Clears the on-disk cache and mirrors the wipe in the open session.
  Future<void> clearCache() async {
    final cache = _cache;
    if (cache == null || !cache.isOpen) return;
    // Cancel the pending flush so we don't re-write what we're dropping.
    _flushTimer?.cancel();
    _flushScheduled = false;
    _dirtyChannelKeys.clear();
    _dirtyPmKeys.clear();
    _storageSync?.resetD1Cursors();
    _storageSync?.resetChannelCovered();
    _pendingCursorRecs.clear();
    await cache.wipe();
    final appState = _ref.read(appStateProvider);
    appState.messages.clear();
    appState.reactions.clear();
    for (final u in appState.users.values) {
      u.profile?.about = null;
    }
    // Clear session dedup sets so relay backlog can re-ingest the wiped conversations.
    _ref.read(appStateProvider.notifier).clearSessionDedup();
    // An empty hydrate republishes state so open conversations re-render empty.
    _ref.read(appStateProvider.notifier).hydrateReactions(const {});
  }

  /// Wipes the on-device PM/group cache when "Cache PMs & Group Chats" is turned off.
  Future<void> clearPmGroupCache() async {
    final cache = _cache;
    if (cache == null || !cache.isOpen) return;
    _dirtyPmKeys.clear();
    _storageSync?.resetD1Cursors();
    _pendingCursorRecs.clear();
    final privateReactions =
        _ref.read(appStateProvider.notifier).reactionKeysOutsideChannels();
    privateReactions.forEach(_lastPersistedReactionJson.remove);
    await cache.deleteReactionsFor(privateReactions);
    await cache.clearPms();
  }

  // Moderation entry points (role-checked).

  Future<bool> kickFromGroup(String groupId, String targetPubkey,
      {bool ban = false}) async {
    final identity = _identity;
    final groups = _groups;
    final appState = _ref.read(appStateProvider.notifier);
    final group = appState.groupById(groupId);
    if (identity == null || groups == null || group == null) return false;
    if (!GroupLogic.canModerate(group, identity.pubkey)) return false;
    final tags = [
      ['kick', targetPubkey],
      if (ban) ['ban', '1'],
    ];
    final x = GroupLogic.generateGroupId();
    final ts = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final ok = await groups.sendControl(
      group: group,
      selfPubkey: identity.pubkey,
      type: GroupControlType.removeMember,
      extraTags: tags,
      nymMessageId: x,
      nowSec: ts,
    );
    if (ok) {
      final sentTags = [
        ...tags,
        ['x', x],
      ];
      final result = appState.applyGroupControl(
        groupId: groupId,
        type: GroupControlType.removeMember,
        tags: sentTags,
        senderPubkey: identity.pubkey,
        ts: ts,
        eventId: x,
      );
      if (result == GroupControlResult.applied) {
        _emitGroupControlSystemLine(
            groupId, GroupControlType.removeMember, sentTags, identity.pubkey,
            ts: ts, key: x);
      }
    }
    return ok;
  }

  Future<bool> banFromGroup(String groupId, String targetPubkey) =>
      kickFromGroup(groupId, targetPubkey, ban: true);

  /// Promotes [targetPubkey] to moderator (owner-only); the role rides the `mod` tag.
  Future<bool> promoteModerator(String groupId, String targetPubkey) =>
      _sendModRoleControl(groupId, targetPubkey, GroupControlType.promoteMod,
          ['mod', targetPubkey]);

  /// Revokes [targetPubkey]'s moderator role (owner-only); uses the `mod` tag.
  Future<bool> revokeModerator(String groupId, String targetPubkey) =>
      _sendModRoleControl(groupId, targetPubkey, GroupControlType.revokeMod,
          ['mod', targetPubkey]);

  /// Transfers ownership to [targetPubkey] (owner-only); the new owner rides the `owner` tag.
  Future<bool> transferOwner(String groupId, String targetPubkey) =>
      _sendModRoleControl(groupId, targetPubkey, GroupControlType.transferOwner,
          ['owner', targetPubkey]);

  Future<bool> promoteAdmin(String groupId, String targetPubkey) =>
      _sendModRoleControl(groupId, targetPubkey, GroupControlType.promoteAdmin,
          ['admin', targetPubkey]);

  Future<bool> revokeAdmin(String groupId, String targetPubkey) =>
      _sendModRoleControl(groupId, targetPubkey, GroupControlType.revokeAdmin,
          ['admin', targetPubkey]);

  Future<bool> _sendModRoleControl(
    String groupId,
    String targetPubkey,
    String type,
    List<String> tag, {
    int? nowSec,
  }) async {
    final identity = _identity;
    final groups = _groups;
    final appState = _ref.read(appStateProvider.notifier);
    final group = appState.groupById(groupId);
    if (identity == null || groups == null || group == null) return false;
    final spec = groupRoleEvents[type];
    if (spec != null) {
      if (!GroupLogic.roleEventAuthorized(
          group, spec, identity.pubkey, targetPubkey)) {
        return false;
      }
    } else if (!GroupLogic.isOwner(group, identity.pubkey)) {
      return false; // transfer stays owner-only
    }
    final extraTags = [tag];
    final ok = await groups.sendControl(
      group: group,
      selfPubkey: identity.pubkey,
      type: type,
      extraTags: extraTags,
      nowSec: nowSec,
    );
    if (ok) {
      appState.applyGroupControl(
        groupId: groupId,
        type: type,
        tags: extraTags,
        senderPubkey: identity.pubkey,
        ts: nowSec ?? DateTime.now().millisecondsSinceEpoch ~/ 1000,
        eventId: GroupLogic.generateGroupId(),
      );
    }
    return ok;
  }

  final Map<String, int> _rosterReplyTs = {};
  final Map<String, int> _rosterRepairTs = {};
  final Map<String, ({String to, int atMs})> _rosterAsked = {};

  @visibleForTesting
  void noteRosterAskForTest(String groupId, String to, int atMs) =>
      _rosterAsked[groupId] = (to: to, atMs: atMs);

  Future<void> _maybeRepairRoster(
      String groupId, String advertised, String senderPubkey) async {
    final appState = _ref.read(appStateProvider.notifier);
    final group = appState.groupById(groupId);
    final identity = _identity;
    final groups = _groups;
    if (group == null || identity == null || groups == null) return;
    if (GroupLogic.rosterHash(groupId, group.members) == advertised) return;
    final bare = GroupLogic.isPlaceholder(group, identity.pubkey);
    if (!bare && !group.members.contains(senderPubkey)) return;
    final tools = _ref.read(groupToolsProvider);
    if (bare &&
        tools.isPendingJoin(groupId) &&
        !tools.isPendingJoinFrom(groupId, senderPubkey)) {
      return;
    }
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    if ((_rosterRepairTs[groupId] ?? 0) >
        nowMs - kGroupRosterRepairCooldownMs) {
      return;
    }
    _rosterRepairTs[groupId] = nowMs;
    _rosterAsked[groupId] = (to: senderPubkey, atMs: nowMs);
    await groups.sendControl(
      group: group,
      selfPubkey: identity.pubkey,
      type: GroupControlType.rosterReq,
      extraTags: const [],
      recipients: [senderPubkey],
    );
  }

  final Map<String, int> _ephAnnounceMs = {};

  Future<void> announceGroupEphemeralKey(String groupId,
      {int ts = 0, String? x}) async {
    final identity = _identity;
    final groups = _groups;
    var group = _ref.read(appStateProvider.notifier).groupById(groupId);
    if (identity == null || groups == null || group == null) return;
    if (group.members.where((pk) => pk != identity.pubkey).isEmpty) return;
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    if ((_ephAnnounceMs[groupId] ?? 0) >
        nowMs - kGroupResyncCooldownSec * 1000) {
      return;
    }
    bool wanted() => ControlAnswers.wanted(
        'invite', DateTime.now().millisecondsSinceEpoch ~/ 1000, ts,
        held: _holdsGroupKey(groupId));
    if (x != null && (groups.wasAnswered(groupId, x) || !wanted())) return;
    _ephAnnounceMs[groupId] = nowMs;
    if (x != null) {
      await _settleBeforeAnswer(groupId);
      if (_answersClosed || _identity != identity || _groups != groups) return;
      if (groups.wasAnswered(groupId, x) || !wanted()) return;
      group = _ref.read(appStateProvider.notifier).groupById(groupId);
      if (group == null ||
          _ref.read(appStateProvider.notifier).isLeftGroup(groupId)) {
        return;
      }
    }
    final held = _holdsGroupKey(groupId);
    await groups.sendKeyResyncRequest(
      group: group,
      selfPubkey: identity.pubkey,
      settings: _msgSettings,
    );
    _afterSelfKeyRotation();
    if (x != null || !held) {
      _noteControlAnswered(groups, groupId, x, ts, minted: !held);
    }
  }

  bool _holdsGroupKey(String groupId) =>
      _groups?.ephemeralKeysForSync()[groupId]?['self'] != null;

  void _adoptStorageSync(StorageSync sync) {
    _storageSync = sync;
    sync.onRowOversize = _onSyncRowOversize;
    sync.onDeletedRefusal = () => _deletionRefused(sync);
    sync.loginAt =
        () => RemotePanicPrefs.loginAt(_ref.read(keyValueStoreProvider));
  }

  final Set<String> _oversizeNoticed = <String>{};

  void _onSyncRowOversize(String dTag) {
    final text = switch (dTag) {
      FoldersKeys.dTag => FoldersStrings.capSize,
      ChatLockKeys.lockedDTag => ChatLockStrings.lockFull,
      _ => null,
    };
    if (text == null || !_oversizeNoticed.add(dTag)) return;
    _emitSystemMessage(tr(text));
  }

  bool _rowUploadAllowed() {
    if (!_settingsHydrated) {
      _settingsSavePending = true;
      return false;
    }
    return true;
  }

  Timer? _replayReadStateTimer;

  void _syncReadState() {
    syncSettings();
    if (_inRemoteApply || _replayReadStateTimer != null) return;
    if (_storageSync == null) return;
    _replayReadStateTimer =
        Timer(const Duration(seconds: 5), () => _flushReplayReadState());
  }

  Future<void> _flushReplayReadState() async {
    _replayReadStateTimer?.cancel();
    _replayReadStateTimer = null;
    final sync = _storageSync;
    if (sync == null) return;
    if (!_rowUploadAllowed()) {
      if (!_settingsHydrated) sync.markReadStateUnsent();
      return;
    }
    try {
      await _publishReadState(sync);
    } catch (_) {}
  }

  static final RegExp _hex64 = RegExp(r'[0-9a-f]{64}');

  bool _anonBotChatOn() {
    try {
      return _ref.read(botChatControllerProvider.notifier).anon.enabled;
    } catch (_) {
      return false;
    }
  }

  bool _readMarkQuiet(String key) {
    final self = _identity?.pubkey ?? '';
    final head = key.split('|').first.toLowerCase();
    final bots = [
      for (final m in _hex64.allMatches(head))
        if (m.group(0) != self && isVerifiedBot(m.group(0)!)) m.group(0)!
    ];
    if (bots.isEmpty) return false;
    if (bots.any(_anonLaneNewest)) return true;
    return _anonBotChatOn();
  }

  bool _anonLaneNewest(String peer) {
    final list = _ref.read(appStateProvider).messages[PmLogic.pmStorageKey(peer)];
    if (list == null) return false;
    for (var i = list.length - 1; i >= 0; i--) {
      final m = list[i];
      if (m.isSystemRow && !m.anonLane) continue;
      return m.anonLane;
    }
    return false;
  }

  Future<bool> _publishReadState(StorageSync sync) {
    final self = _identity?.pubkey ?? '';
    final open = _readMarkOpen();
    return sync.readStateSet(
      PmLogic.readMarksToWire(
          _ref.read(appStateProvider.notifier).channelLastRead, self),
      threadLastRead: PmLogic.threadReadsToWire(
          _ref.read(notificationHistoryProvider.notifier).threadReadsForSync(),
          self),
      seenMarks: PmLogic.seenMarksToWire(
          _ref.read(chatNavProvider).marksForSync(), self),
      seenNotifications: _ref
          .read(notificationHistoryProvider.notifier)
          .seenNotificationsForSync(),
      keep: (k) => open(PmLogic.readMarkFromWire(k, self)),
      quiet: _anonBotChatOn() ? _readMarkQuiet : null,
      quietSeen:
          _ref.read(notificationHistoryProvider.notifier).seenKeyQuiet,
    );
  }

  @visibleForTesting
  Future<bool> publishReadStateForTest() async {
    final sync = _storageSync;
    return sync == null ? false : _publishReadState(sync);
  }

  void _syncMintedGroupKey(String groupId) {
    final sync = _storageSync;
    final entry = _groups?.ephemeralKeysForSync()[groupId];
    if (sync == null || entry == null || entry['self'] == null) return;
    if (_ref.read(appStateProvider.notifier).isLeftGroup(groupId)) return;
    if (!_rowUploadAllowed()) {
      if (!_settingsHydrated) sync.markKeysRowUnsent(groupId);
      return;
    }
    final groups = _groups;
    unawaited(sync.groupKeysRowSet(groupId, entry).then((wrote) {
      groups?.noteD1Self(groupId, entry);
      if (wrote) {
        unawaited(sync.publishSettingsChangedPing(const ['groupKeys']));
      }
    }).catchError((Object _) {}));
  }

  final Set<String> _mintRepairs = {};

  void _repairMintedRowSoon(String groupId) {
    if (!_mintRepairs.add(groupId)) return;
    Timer.run(() {
      _mintRepairs.remove(groupId);
      if (_answersClosed) return;
      _syncMintedGroupKey(groupId);
    });
  }

  Future<bool> unbanFromGroup(String groupId, String pubkey) async {
    final identity = _identity;
    final groups = _groups;
    final appState = _ref.read(appStateProvider.notifier);
    final group = appState.groupById(groupId);
    if (identity == null || groups == null || group == null) return false;
    if (!GroupLogic.canModerate(group, identity.pubkey)) return false;
    if (!group.banned.contains(pubkey)) return false;
    final extraTags = [
      ['unban', pubkey]
    ];
    final recipients = <String>{...group.members, pubkey}
        .where((pk) => pk != identity.pubkey)
        .toList();
    final ok = recipients.isEmpty ||
        await groups.sendControl(
          group: group,
          selfPubkey: identity.pubkey,
          type: GroupControlType.unban,
          extraTags: extraTags,
          recipients: recipients,
        );
    appState.applyGroupControl(
      groupId: groupId,
      type: GroupControlType.unban,
      tags: extraTags,
      senderPubkey: identity.pubkey,
      ts: DateTime.now().millisecondsSinceEpoch ~/ 1000,
      eventId: GroupLogic.generateGroupId(),
    );
    return ok;
  }

  /// Publishes a mod/owner `group-delete-message` and removes the message locally.
  Future<bool> modDeleteGroupMessage(
      String groupId, String messageId, String authorPubkey) async {
    final identity = _identity;
    final groups = _groups;
    final appState = _ref.read(appStateProvider.notifier);
    final group = appState.groupById(groupId);
    if (identity == null || groups == null || group == null) return false;
    final ownerSelf = GroupLogic.isOwner(group, identity.pubkey);
    final modSelf = GroupLogic.isMod(group, identity.pubkey);
    final targetIsOwner = GroupLogic.isOwner(group, authorPubkey);
    if (!(ownerSelf || (modSelf && !targetIsOwner))) return false;
    // Inbound handlers read `['e', targetId]` and `['target_pubkey', author]`.
    final extraTags = [
      ['e', messageId],
      ['target_pubkey', authorPubkey],
    ];
    final ok = await groups.sendControl(
      group: group,
      selfPubkey: identity.pubkey,
      type: GroupControlType.deleteMessage,
      extraTags: extraTags,
    );
    appState.removeMessage(messageId,
        author: authorPubkey, storageKey: GroupLogic.groupStorageKey(group.id));
    if (ok) _emitSystemMessage(tr('Message deleted'));
    return ok;
  }

  // Group owner / membership controls.

  /// Leaves [groupId]: notifies members, then drops the group locally and switches away if open.
  Future<bool> leaveGroup(String groupId,
      {bool quiet = false, String? newOwner}) async {
    final identity = _identity;
    final groups = _groups;
    final appState = _ref.read(appStateProvider.notifier);
    final group = appState.groupById(groupId);
    if (identity == null || group == null) return false;
    if (groups == null && !quiet) return false;

    var leaveAt = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    if (!quiet && GroupLogic.mustHandOverToLeave(group, identity.pubkey)) {
      if (newOwner == null) return false;
      if (newOwner == identity.pubkey || !group.members.contains(newOwner)) {
        _emitSystemMessage(
            tr("Couldn't transfer ownership, so you're still in the group."));
        return false;
      }
      final transferAt = leaveAt;
      final handed = await _sendModRoleControl(groupId, newOwner,
          GroupControlType.transferOwner, ['owner', newOwner],
          nowSec: transferAt);
      if (!handed) {
        _emitSystemMessage(
            tr("Couldn't transfer ownership, so you're still in the group."));
        return false;
      }
      leaveAt = transferAt + 1;
    }

    // Notify the other members (best-effort; needs a signer).
    final suffix = getPubkeySuffix(identity.pubkey);
    final leaveContent =
        '${stripPubkeySuffix(identity.nym)}#$suffix left the group.';
    if (!quiet) {
      await groups!.sendLeave(
        group: group,
        selfPubkey: identity.pubkey,
        content: leaveContent,
        settings: _msgSettings,
        nowSec: leaveAt,
      );
    }

    // Remove the group's ephemeral keys after the leave wrap (which uses them) and before the persist below.
    groups?.removeGroup(groupId);
    unawaited(_ref.read(viewedChatsProvider).remove('group-$groupId'));
    unawaited(_ref.read(groupInvitesProvider).noteLeft(groupId,
        group.createdBy, List<String>.of(group.mods), {...appState.leftGroups, groupId}));
    final selfModTs = group.modTsByTarget[identity.pubkey] ?? 0;

    // Drop locally via the always-authorized self-removal path, which persists and syncs the leave.
    appState.applyGroupControl(
      groupId: groupId,
      type: GroupControlType.removeMember,
      tags: [
        ['kick', identity.pubkey],
      ],
      senderPubkey: identity.pubkey,
      ts: selfModTs > leaveAt ? selfModTs : leaveAt,
      eventId: GroupLogic.generateGroupId(),
    );

    // Security: tombstone the group's D1 key blob so its ephemeral secrets aren't recoverable; history shards are kept.
    final sync = _storageSync;
    if (sync != null) {
      unawaited(sync.groupSyncSet(
        groupConversations: const {},
        ephemeralKeysByGroup: {groupId: const <String, dynamic>{}},
        historyByConvKey: const {},
      ));
    }

    // Stamp the read watermark and drop the badge so a re-invite can't resurrect a stale count.
    appState.clearUnread(GroupLogic.groupStorageKey(groupId));

    _markDirty(GroupLogic.groupStorageKey(groupId));

    // Fall back to the default channel if the group was open.
    if (!appState.columnsShown &&
        _ref.read(appStateProvider).view.kind == ViewKind.group &&
        _ref.read(appStateProvider).view.id == groupId) {
      appState.switchView(ChatView.channel('nymchat'));
    }
    if (appState.groupById(groupId) == null) {
      _dropFolderRef(pinKey('group', groupId));
    }
    return true;
  }

  /// Owner-only metadata update and broadcast; null leaves a field unchanged, empty clears avatar/banner.
  Future<bool> updateGroupMetadata(
    String groupId, {
    String? name,
    String? description,
    String? avatar,
    String? banner,
  }) async {
    final identity = _identity;
    final groups = _groups;
    final testSend = metadataSenderForTest;
    final appState = _ref.read(appStateProvider.notifier);
    final group = appState.groupById(groupId);
    if (identity == null || group == null) return false;
    if (groups == null && testSend == null) return false;
    if (!GroupLogic.isOwner(group, identity.pubkey)) return false;

    final metaBefore = GroupLogic.metaSnapshot(group);
    var changed = false;
    if (name != null) {
      final trimmed = _sanitizeGroupName(name);
      if (trimmed.isNotEmpty && trimmed != group.name) {
        group.name = trimmed;
        changed = true;
      }
    }
    if (description != null) {
      final trimmed = _sanitizeGroupDescription(description);
      final next = trimmed.isEmpty ? null : trimmed;
      if (next != group.description) {
        group.description = next;
        changed = true;
      }
    }
    if (avatar != null) {
      final next = avatar.isEmpty ? null : avatar;
      if (next != group.avatar) {
        group.avatar = next;
        changed = true;
      }
    }
    if (banner != null) {
      final next = banner.isEmpty ? null : banner;
      if (next != group.banner) {
        group.banner = next;
        changed = true;
      }
    }
    if (!changed) return false;

    GroupLogic.stampMeta(group, identity.pubkey,
        GroupLogic.nextMetaTs(
            group, DateTime.now().millisecondsSinceEpoch ~/ 1000), metaBefore);
    appState.upsertGroup(group);
    if (testSend != null) {
      await testSend(group);
    } else {
      await groups!.sendMetadata(
        group: group,
        selfPubkey: identity.pubkey,
        settings: _msgSettings,
      );
    }
    return true;
  }

  /// Owner-only toggle for member invites; broadcasts `group-metadata`; true if changed.
  Future<bool> setGroupAllowInvites(String groupId, bool allow) async {
    final identity = _identity;
    final groups = _groups;
    final appState = _ref.read(appStateProvider.notifier);
    final group = appState.groupById(groupId);
    if (identity == null || groups == null || group == null) return false;
    if (!GroupLogic.isOwner(group, identity.pubkey)) return false;
    if (allow == group.allowMemberInvites) return false;

    group.allowMemberInvites = allow;
    GroupLogic.stampMeta(group, identity.pubkey,
        GroupLogic.nextMetaTs(
            group, DateTime.now().millisecondsSinceEpoch ~/ 1000));
    appState.upsertGroup(group);
    await groups.sendMetadata(
      group: group,
      selfPubkey: identity.pubkey,
      settings: _msgSettings,
    );
    _emitSystemMessage(allow
        ? tr('Group members can now add new users.')
        : tr('Only the group owner can add new users now.'));
    return true;
  }

  /// Owner-only toggle for sharing history with new members; every member needs the policy; true if changed.
  Future<bool> setGroupShareHistory(String groupId, bool enabled) async {
    final identity = _identity;
    final groups = _groups;
    final appState = _ref.read(appStateProvider.notifier);
    final group = appState.groupById(groupId);
    if (identity == null || groups == null || group == null) return false;
    if (!GroupLogic.isOwner(group, identity.pubkey)) {
      _emitSystemMessage(tr('Only the group owner can change this setting.'));
      return false;
    }
    if (enabled == group.shareHistory) return false;

    group.shareHistory = enabled;
    GroupLogic.stampMeta(group, identity.pubkey,
        GroupLogic.nextMetaTs(
            group, DateTime.now().millisecondsSinceEpoch ~/ 1000));
    appState.upsertGroup(group);
    await groups.sendMetadata(
      group: group,
      selfPubkey: identity.pubkey,
      settings: _msgSettings,
    );
    _emitSystemMessage(enabled
        ? tr('New members will now receive recent chat history when they join.')
        : tr('New members will no longer receive chat history.'));
    return true;
  }

  /// Sends recent plain chat history to a new member as one blob; the receiver marks it unverified.
  Future<void> _sendGroupHistoryTo(Group group, String memberPubkey) async {
    final identity = _identity;
    final groups = _groups;
    if (identity == null || groups == null || !group.shareHistory) return;
    final key = GroupLogic.groupStorageKey(group.id);
    final list = _ref.read(appStateProvider).messages[key] ?? const <Message>[];
    const maxMsgs = 50;
    const maxJson = 32000; // stay well under the NIP-44 plaintext cap
    final picked = <Map<String, dynamic>>[];
    for (var i = list.length - 1; i >= 0 && picked.length < maxMsgs; i--) {
      final m = list[i];
      if (m.kind != MessageKind.normal) continue;
      if (m.content.isEmpty || m.isFileOffer) continue;
      if (_ref.read(appStateProvider).isMessageFiltered(m)) continue;
      final x = m.nymMessageId;
      if (m.pubkey.isEmpty || x == null || x.isEmpty) continue;
      picked.add({
        'p': m.pubkey,
        'c': m.content.length > 2000 ? m.content.substring(0, 2000) : m.content,
        't': m.createdAt,
        'x': x,
      });
    }
    if (picked.isEmpty) return;
    var payload = picked.reversed.toList(); // oldest first
    while (payload.length > 1 && jsonEncode(payload).length > maxJson) {
      payload = payload.sublist((payload.length / 4).ceil());
    }
    try {
      await groups.sendControl(
        group: group,
        selfPubkey: identity.pubkey,
        type: GroupControlType.history,
        extraTags: const [],
        recipients: [memberPubkey],
        content: jsonEncode(payload),
      );
    } catch (_) {}
  }

  /// Shared-history blobs waiting for their group to exist.
  final Map<String, _PendingGroupHistory> _pendingGroupHistory = {};

  /// Folds in a shared history blob: sharing on, sender a member, first blob, and our copy still empty.
  void _handleGroupHistoryShare(
      String groupId, String senderPubkey, Map<String, dynamic> rumor) {
    final appState = _ref.read(appStateProvider.notifier);
    final group = appState.groupById(groupId);
    if (group == null) {
      final nowMs = DateTime.now().millisecondsSinceEpoch;
      _pendingGroupHistory
          .removeWhere((_, e) => nowMs - e.stashedAtMs > 600000);
      if (_pendingGroupHistory.length < 8 &&
          !_pendingGroupHistory.containsKey(groupId)) {
        _pendingGroupHistory[groupId] = _PendingGroupHistory(
            senderPubkey: senderPubkey, rumor: rumor, stashedAtMs: nowMs);
      }
      return;
    }
    if (!group.shareHistory || group.historyReceived) return;
    final isMemberSender =
        group.createdBy == senderPubkey || group.members.contains(senderPubkey);
    if (!isMemberSender) return;
    final key = GroupLogic.groupStorageKey(groupId);
    // Only fresh joiners: if we already hold history, this blob isn't for us.
    final existing = _ref.read(appStateProvider).messages[key];
    if (existing != null && existing.length > 3) return;

    final content = rumor['content'];
    if (content is! String || content.isEmpty) return;
    List<dynamic> entries;
    try {
      final decoded = jsonDecode(content);
      if (decoded is! List) return;
      entries = decoded;
    } catch (_) {
      return;
    }
    if (entries.length > 100) entries = entries.sublist(0, 100);

    final hexRe = RegExp(r'^[0-9a-f]{64}$', caseSensitive: false);
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final self = _identity?.pubkey ?? '';
    var added = 0;
    var shown = 0;
    for (final e in entries) {
      if (e is! Map) continue;
      final p = e['p'];
      final c = e['c'];
      final x = e['x'];
      if (p is! String || !hexRe.hasMatch(p)) continue;
      if (c is! String || c.isEmpty) continue;
      if (x is! String || !hexRe.hasMatch(x)) continue;
      if (PmBlock.textHit(PmBlockStore.state, c)) continue;
      if (_pmBlockedAuthor(p.toLowerCase())) continue;
      var t = (e['t'] as num?)?.toInt() ?? 0;
      if (t <= 0) continue;
      if (t > nowSec) t = nowSec;
      final pk = p.toLowerCase();
      final entry = Message(
        id: x,
        author: _nymDisplayFor(pk),
        pubkey: pk,
        content: c.length > 4000 ? c.substring(0, 4000) : c,
        createdAt: t,
        isOwn: pk == self,
        isGroup: true,
        groupId: groupId,
        conversationKey: key,
        eventKind: EventKind.giftWrap,
        isHistorical: true,
        // Forwarded by another member; the original seal isn't verifiable.
        senderVerified: false,
        nymMessageId: x,
        deliveryStatus: DeliveryStatus.delivered,
      );
      final landed = appState.ingestGroupMessage(entry);
      if (landed) {
        added++;
        if (entry.isOwn ||
            !_ref.read(appStateProvider).isMessageFiltered(entry)) {
          shown++;
        }
        _maybeBackfillProfiles(pk);
      }
    }
    if (added == 0) return;
    group.historyReceived = true;
    appState.upsertGroup(group);
    if (shown == 0) return;
    final sharer = _nymDisplayFor(senderPubkey);
    appState.addSystemMessage(
      tr('{count} earlier messages shared by {name}.',
          {'count': '$shown', 'name': sharer}),
      storageKey: key,
      people: [senderPubkey],
      names: [sharer],
    );
  }

  void _processPendingGroupHistory(String groupId) {
    final pending = _pendingGroupHistory.remove(groupId);
    if (pending == null) return;
    _handleGroupHistoryShare(groupId, pending.senderPubkey, pending.rumor);
  }

  // Key-resync heartbeat: after a long offline gap, re-exchange current keys since expired rotations leave stale ones.

  int _offlineGapSec = 0;
  bool _lastOnlineTrackingStarted = false;
  Timer? _lastOnlineTimer;
  final Map<String, int> _keyResyncReplyMs = {};

  /// Tracks last-online time (refreshed every 2 minutes) and returns the offline gap at boot.
  int _initLastOnlineTracking() {
    if (_lastOnlineTrackingStarted) return _offlineGapSec;
    _lastOnlineTrackingStarted = true;
    final kv = _ref.read(keyValueStoreProvider);
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final stored = int.tryParse(kv.getString('nym_last_online_ts') ?? '') ?? 0;
    final gap = stored > 0 ? nowSec - stored : 0;
    _offlineGapSec = gap > 0 ? gap : 0;
    void write() => kv.setString('nym_last_online_ts',
        '${DateTime.now().millisecondsSinceEpoch ~/ 1000}');
    write();
    _lastOnlineTimer =
        Timer.periodic(const Duration(minutes: 2), (_) => write());
    return _offlineGapSec;
  }

  /// After catch-up, if offline longer than [kGroupResyncOfflineGapSec], request a key resync per group, rate-limited.
  Future<void> _maybeSendGroupKeyResyncs() async {
    try {
      final gap = _initLastOnlineTracking();
      final identity = _identity;
      final groups = _groups;
      final service = _service;
      if (identity == null ||
          groups == null ||
          service == null ||
          !service.canSign) {
        return;
      }
      if (gap < kGroupResyncOfflineGapSec) return;
      final st = _ref.read(appStateProvider);
      if (st.groups.isEmpty) return;
      final kv = _ref.read(keyValueStoreProvider);
      Map<String, dynamic> cooldowns = {};
      try {
        final raw = kv.getString('nym_group_resync_ts');
        if (raw != null && raw.isNotEmpty) {
          final decoded = jsonDecode(raw);
          if (decoded is Map) cooldowns = decoded.cast<String, dynamic>();
        }
      } catch (_) {}
      final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
      var sentAny = false;
      final minted = <String>[];
      for (final group in List<Group>.from(st.groups)) {
        final others =
            group.members.where((pk) => pk != identity.pubkey).toList();
        if (others.isEmpty) continue;
        final last = (cooldowns[group.id] as num?)?.toInt() ?? 0;
        if (last > nowSec - kGroupResyncCooldownSec) continue;
        cooldowns[group.id] = nowSec;
        final held = _holdsGroupKey(group.id);
        await groups.sendKeyResyncRequest(
          group: group,
          selfPubkey: identity.pubkey,
          settings: _msgSettings,
        );
        if (!held) minted.add(group.id);
        sentAny = true;
      }
      try {
        kv.setString('nym_group_resync_ts', jsonEncode(cooldowns));
      } catch (_) {}
      // ensureSelf may have minted keys — persist and re-arm the ephemeral REQ.
      if (sentAny) _afterSelfKeyRotation();
      minted.forEach(_syncMintedGroupKey);
    } catch (_) {}
  }

  /// Replies to a key-resync request with our current key, rate-limited to 1h per group and requester.
  Future<void> _maybeReplyKeyResync(String groupId, String requester,
      {int ts = 0, String? x, String? announced}) async {
    try {
      final identity = _identity;
      final groups = _groups;
      if (identity == null || groups == null) return;
      final nowMs = DateTime.now().millisecondsSinceEpoch;
      if (!ControlAnswers.fresh('resync', nowMs ~/ 1000, ts)) return;
      if (x != null && groups.wasAnswered(groupId, x)) return;
      bool answerable() {
        final group = _ref.read(appStateProvider.notifier).groupById(groupId);
        if (group == null) return false;
        if (_ref.read(appStateProvider.notifier).isLeftGroup(groupId)) {
          return false;
        }
        final isMemberSender =
            group.createdBy == requester || group.members.contains(requester);
        return isMemberSender && group.members.contains(identity.pubkey);
      }

      if (!answerable()) return;
      final rlKey = '$groupId:$requester';
      if ((_keyResyncReplyMs[rlKey] ?? 0) > nowMs - 3600000) return;
      _keyResyncReplyMs[rlKey] = nowMs;
      await _settleBeforeAnswer(groupId);
      if (_answersClosed || _identity != identity || _groups != groups) return;
      if (x != null && groups.wasAnswered(groupId, x)) return;
      if (groups.keyAlreadyGiven(groupId, requester, announced: announced)) {
        _keyResyncReplyMs.remove(rlKey);
        return;
      }
      if (!answerable()) return;
      final group = _ref.read(appStateProvider.notifier).groupById(groupId)!;
      final held = _holdsGroupKey(groupId);
      await groups.sendKeyResyncReply(
        group: group,
        selfPubkey: identity.pubkey,
        requesterPubkey: requester,
        settings: _msgSettings,
      );
      _noteControlAnswered(groups, groupId, x, ts, minted: !held);
    } catch (_) {}
  }

  Future<void> _answerJoinRequest(
      String groupId, String joiner, int rank, int ts, String? x,
      int reqEpoch) async {
    try {
      final identity = _identity;
      final groups = _groups;
      if (identity == null) return;
      if (x != null && (groups?.wasAnswered(groupId, x) ?? false)) return;
      if (rank > 0) {
        await Future<void>.delayed(Duration(
            milliseconds: (rank > 6 ? 6 : rank) * kGroupAdmitBackoffMs));
      }
      await _settleBeforeAnswer(groupId);
      if (_answersClosed || _identity != identity || _groups != groups) return;
      if (x != null && (groups?.wasAnswered(groupId, x) ?? false)) return;
      final appState = _ref.read(appStateProvider.notifier);
      final now = appState.groupById(groupId);
      if (now == null || appState.isLeftGroup(groupId)) return;
      if (now.members.contains(joiner)) return;
      if (now.banned.contains(joiner)) return;
      final verdict = GroupLogic.joinAnswerVerdict(now, reqEpoch);
      if (verdict == 'drop') return;
      if (verdict == 'queue') {
        unawaited(_ref.read(groupToolsProvider).handleJoinRequest(now, joiner,
            reqEpoch, ts, GroupLogic.canAddMembers(now, identity.pubkey)));
        return;
      }
      if (!GroupLogic.canAddMembers(now, identity.pubkey)) return;
      final nowSec = _nowSecForAnswers();
      if (x != null) {
        groups?.noteAnswered(groupId, x, ts > 0 ? ts : nowSec, nowSec);
      }
      final held = _holdsGroupKey(groupId);
      final ok = await addGroupMembers(groupId, [joiner],
          viaJoin: true,
          nymMessageId:
              x == null ? null : ControlAnswers.admitId(groupId, joiner, x));
      if (!ok || _answersClosed || groups == null || _groups != groups) return;
      final pk = groups.keysFor(groupId).selfCurrent?.pk;
      if (!held && pk != null) {
        groups.noteMinted(groupId, pk);
        _persistGroupStore();
        unawaited(_settleMintedKey(groups, groupId));
      } else if (x != null) {
        _persistGroupStore();
        _syncMintedGroupKey(groupId);
      }
    } catch (_) {}
  }

  @visibleForTesting
  int answerDelayMs() => _answerRng.nextInt(kAnswerJitterMs);

  final Random _answerRng = Random();
  bool _answersClosed = false;
  Future<void>? _answerRead;
  int _answerReadAt = 0;

  bool _answerSyncAllowed() => _storageSync != null;

  Future<void> _settleBeforeAnswer(String groupId) async {
    if (!_answerSyncAllowed() || !_settingsHydrated) return;
    final sync = _storageSync;
    final wait = answerDelayMs();
    if (wait > 0) await Future<void>.delayed(Duration(milliseconds: wait));
    if (_storageSync != sync) return;
    await _readBeforeAnswer();
  }

  Future<void> _readBeforeAnswer() async {
    final sync = _storageSync;
    if (_answersClosed || sync == null || !_answerSyncAllowed()) return;
    if (!_settingsHydrated) return;
    final running = _answerRead;
    if (running != null) {
      await running;
      return;
    }
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    if (nowMs - _answerReadAt < 1000) return;
    _answerReadAt = nowMs;
    final run = _mergeRemoteSettings(sync, mode: SettingsReadMode.delta)
        .catchError((Object _) {});
    _answerRead = run;
    try {
      await run;
    } finally {
      if (identical(_answerRead, run)) _answerRead = null;
    }
  }

  void _noteControlAnswered(
      GroupManager groups, String groupId, String? x, int ts,
      {required bool minted}) {
    if (_groups != groups || _answersClosed) return;
    final pk = groups.keysFor(groupId).selfCurrent?.pk;
    if (minted && pk != null) groups.noteMinted(groupId, pk);
    if (x != null) {
      groups.noteAnswered(groupId, x, ts > 0 ? ts : _nowSecForAnswers(),
          _nowSecForAnswers());
    }
    _persistGroupStore();
    if (minted || x != null) _syncMintedGroupKey(groupId);
    if (minted) unawaited(_settleMintedKey(groups, groupId));
  }

  int _nowSecForAnswers() => DateTime.now().millisecondsSinceEpoch ~/ 1000;

  int settleDelayMs() =>
      kAnswerSettleMs + _answerRng.nextInt(kAnswerSettleJitterMs);

  Future<void> _settleMintedKey(GroupManager groups, String groupId) async {
    final sync = _storageSync;
    var wrote = true;
    for (var i = 0; i < kAnswerSettleRounds; i++) {
      await Future<void>.delayed(Duration(milliseconds: settleDelayMs()));
      if (_answersClosed || sync == null || !_settingsHydrated) return;
      if (_storageSync != sync || _groups != groups) return;
      if (!_answerSyncAllowed()) return;
      final before = groups.heldSelfKeys(groupId);
      try {
        await _mergeRemoteSettings(sync, mode: SettingsReadMode.delta);
      } catch (_) {}
      if (_answersClosed || _groups != groups) return;
      final held = groups.heldSelfKeys(groupId);
      final d1 = groups.d1Self[groupId];
      final settled = before.containsAll(held) &&
          d1 != null &&
          d1.current == groups.keysFor(groupId).selfCurrent?.pk &&
          d1.pks.containsAll(held);
      if (settled && !wrote) return;
      wrote = !settled;
      if (!settled) _syncMintedGroupKey(groupId);
    }
  }

  /// Owner-only toggle for invite-link joins; broadcasts `group-metadata`; true if changed.
  Future<bool> setGroupInviteEnabled(String groupId, bool enabled) async {
    final identity = _identity;
    final groups = _groups;
    final appState = _ref.read(appStateProvider.notifier);
    final group = appState.groupById(groupId);
    if (identity == null || groups == null || group == null) return false;
    if (!GroupLogic.isOwner(group, identity.pubkey)) {
      _emitSystemMessage(tr('Only the group owner can change this setting.'));
      return false;
    }
    if (enabled == group.inviteEnabled) return false;

    group.inviteEnabled = enabled;
    GroupLogic.stampMeta(group, identity.pubkey,
        GroupLogic.nextMetaTs(
            group, DateTime.now().millisecondsSinceEpoch ~/ 1000));
    appState.upsertGroup(group);
    await groups.sendMetadata(
      group: group,
      selfPubkey: identity.pubkey,
      settings: _msgSettings,
    );
    _emitSystemMessage(enabled
        ? tr('Joining via invite link is now enabled.')
        : tr('Joining via invite link is now disabled.'));
    return true;
  }

  /// Owner-only: rotates the invite epoch, revoking all invite links.
  Future<bool> rotateGroupInviteEpoch(String groupId) async {
    final identity = _identity;
    final groups = _groups;
    final appState = _ref.read(appStateProvider.notifier);
    final group = appState.groupById(groupId);
    if (identity == null || groups == null || group == null) return false;
    if (!GroupLogic.isOwner(group, identity.pubkey)) {
      _emitSystemMessage(tr('Only the group owner can reset the invite link.'));
      return false;
    }

    group.inviteEpoch = group.inviteEpoch + 1;
    GroupLogic.stampMeta(group, identity.pubkey,
        GroupLogic.nextMetaTs(
            group, DateTime.now().millisecondsSinceEpoch ~/ 1000));
    appState.upsertGroup(group);
    await groups.sendMetadata(
      group: group,
      selfPubkey: identity.pubkey,
      settings: _msgSettings,
    );
    _emitSystemMessage(
        tr('Previous invite links revoked. A new link is now active.'));
    return true;
  }

  /// Adds members and broadcasts one `group-add-member`; banned users need a moderator; true if any added.
  Future<bool> addGroupMembers(String groupId, List<String> pubkeys,
      {bool viaJoin = false, String? nymMessageId}) async {
    final identity = _identity;
    final groups = _groups;
    final testSend = addMembersSenderForTest;
    final appState = _ref.read(appStateProvider.notifier);
    final group = appState.groupById(groupId);
    if (identity == null || group == null) return false;
    if (groups == null && testSend == null) return false;
    if (!GroupLogic.canAddMembers(group, identity.pubkey)) {
      _emitSystemMessage(tr(
          'Only the group owner or an admin can add new members to this group.'));
      return false;
    }

    final canMod = GroupLogic.canModerate(group, identity.pubkey);
    final wanted = <String>[];
    var bannedRefused = false;
    for (final pk in pubkeys) {
      if (pk.isEmpty || pk == identity.pubkey) continue;
      if (group.members.contains(pk) || wanted.contains(pk)) continue;
      if (group.banned.contains(pk) && !canMod) {
        bannedRefused = true;
        continue;
      }
      wanted.add(pk);
    }
    if (bannedRefused) {
      _emitSystemMessage(tr(
          'That user was removed from this group and can only be re-invited by the group owner or a moderator.'));
    }
    final room = kMaxGroupMembers - group.members.length;
    final fit = wanted.take(room > 0 ? room : 0).toList();
    final skipped = wanted.skip(fit.length).toList();
    if (skipped.isNotEmpty) {
      final st = _ref.read(appStateProvider);
      final groupName = st.groupLabel(group);
      String shown(String pk) {
        final mask = st.personMaskLabel(pk);
        return mask.isNotEmpty ? mask : _nymDisplayFor(pk);
      }
      if (viaJoin) {
        for (final pk in skipped) {
          if (!st.isPersonHidden(pk)) {
            _emitSystemMessage(tr('{group} is full, so {nym} couldn\'t join.',
                {'group': groupName, 'nym': isolateNymLabel(_nymDisplayFor(pk))}));
          }
          unawaited(_sendJoinDeclinedFull(group, pk));
        }
      } else {
        _emitSystemMessage(tr(
            '{group} is full, so these weren\'t added: {names}.', {
          'group': groupName,
          'names': skipped.map((pk) => isolateNymLabel(shown(pk))).join(', '),
        }));
      }
    }
    if (fit.isEmpty) return false;
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    for (final pk in fit) {
      group.banned.remove(pk);
    }
    final admit =
        GroupLogic.admitMembers(group, {for (final pk in fit) pk: nowSec});
    final added = admit.added;
    if (added.isEmpty) return false;
    appState.markGroupInvited(group, added, nowSec);
    appState.upsertGroup(group);

    final inviter = '${stripPubkeySuffix(identity.nym)}#'
        '${getPubkeySuffix(identity.pubkey)}';
    final addedNames = [for (final pk in added) _nymDisplayFor(pk)];
    final names = addedNames.join(', ');
    final content = added.length == 1
        ? '$names was added by $inviter.'
        : '$names were added by $inviter.';
    final held = _holdsGroupKey(groupId);
    if (testSend != null) {
      await testSend(group, content, nowSec);
    } else {
      await groups!.addMembers(
        group: group,
        selfPubkey: identity.pubkey,
        content: content,
        settings: _msgSettings,
        nowSec: nowSec,
        newMembers: added,
        nymMessageId: nymMessageId,
      );
    }
    if (!held) _syncMintedGroupKey(groupId);
    if (group.shareHistory && groups != null) {
      for (final pk in added) {
        unawaited(_sendGroupHistoryTo(group, pk));
      }
    }
    appState.addSystemMessage(localizeCommandTokensIn(content),
        people: added, names: addedNames);
    return true;
  }

  int _joinAt(int createdAt) {
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    return createdAt < nowSec ? createdAt : nowSec;
  }

  bool _admitBootstrapRoster(Group group, Map<String, int> members,
      {String? sender}) {
    final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
    final order = GroupLogic.groupBootstrap(
      candidates: members.keys.toList(),
      self: self,
      owner: group.createdBy,
      sender: sender,
    ).members;
    GroupLogic.admitMembers(group, {for (final pk in order) pk: members[pk]!},
        respectRemovals: false, keepClaimAt: true);
    return self.isEmpty || group.members.contains(self);
  }

  Future<bool> _sendJoinDeclinedFull(Group group, String joiner) {
    final tags = GroupLogic.joinDeclinedFullTags(
      joiner: joiner,
      groupId: group.id,
      groupName: group.name,
      sharedEventId: PmLogic.generateSharedEventId(),
    );
    return gtSendDirect(
        joiner, tags.sublist(1), GroupLogic.joinDeclinedFullContent);
  }

  /// Strips control chars, collapses whitespace, caps at 40.
  static String _sanitizeGroupName(String name) =>
      GroupLogic.guardName(name) ?? '';

  /// Keeps newlines, strips other control chars, collapses 3+ newlines, caps at 150.
  static String _sanitizeGroupDescription(String description) =>
      GroupLogic.guardDescription(description) ?? '';

  // Social / moderation.

  bool _privacyFitsWith(String field, String value) {
    final st = _ref.read(appStateProvider);
    final lists = <String, Iterable<String>>{
      'blockedUsers': st.blockedUsers,
      'friends': st.friends,
      'blockedKeywords': st.blockedKeywords,
      'blockedChannels': st.blockedChannels,
      'hiddenChannels': st.hiddenChannels,
    };
    final cur = lists[field] ?? const <String>[];
    if (cur.contains(value)) return true;
    lists[field] = [...cur, value];
    if (PrivacyRow.listsFit(lists)) return true;
    _emitSystemMessage(tr(PrivacyRow.full));
    return false;
  }

  bool toggleFriend(String pubkey) {
    if (pubkey.isEmpty) return false;
    if (!_ref.read(appStateProvider).friends.contains(pubkey) &&
        !_privacyFitsWith('friends', pubkey)) {
      return false;
    }
    final appState = _ref.read(appStateProvider.notifier);
    final nowFriend = appState.toggleFriend(pubkey);
    _persistSet(StorageKeys.friends, _ref.read(appStateProvider).friends);
    final nymHtml = isolateNymLabel(_nymDisplayFor(pubkey));
    _emitSystemMessage(nowFriend
        ? tr('Added {nym} as a friend', {'nym': nymHtml})
        : tr('Removed {nym} from friends', {'nym': nymHtml}));
    return nowFriend;
  }

  bool blockUser(String pubkey) {
    if (pubkey.isEmpty) return false;
    if (!_privacyFitsWith('blockedUsers', pubkey)) return false;
    final appState = _ref.read(appStateProvider.notifier);
    final added = appState.blockUser(pubkey);
    if (added) {
      _persistSet(
          StorageKeys.blocked, _ref.read(appStateProvider).blockedUsers);
      // The bell badge stops counting a blocked sender immediately.
      _ref
          .read(notificationHistoryProvider.notifier)
          .setBlocked(_ref.read(appStateProvider).blockedUsers);
      _emitSystemMessage(
          tr('Blocked {nym}', {'nym': isolateNymLabel(_nymDisplayFor(pubkey))}));
      unawaited(_clearOsNotificationsFor(ChatView.pm(pubkey)));
      // Blocking mid-call ends a 1:1 call or drops the peer from a group call.
      _ref.read(callServiceProvider).onUserBlocked(pubkey);
    }
    return added;
  }

  bool unblockUser(String pubkey) {
    final appState = _ref.read(appStateProvider.notifier);
    final removed = appState.unblockUser(pubkey);
    if (removed) {
      _restorePqVerdicts(pubkey);
      _persistSet(
          StorageKeys.blocked, _ref.read(appStateProvider).blockedUsers);
      // Unblocked senders' notifications count again.
      _ref
          .read(notificationHistoryProvider.notifier)
          .setBlocked(_ref.read(appStateProvider).blockedUsers);
      _emitSystemMessage(
          tr('Unblocked {nym}',
              {'nym': isolateNymLabel(_nymDisplayFor(pubkey))}));
    }
    return removed;
  }

  bool toggleBlockUser(String pubkey) {
    final blocked = _ref.read(appStateProvider).blockedUsers.contains(pubkey);
    return blocked ? !unblockUser(pubkey) : blockUser(pubkey);
  }

  bool addBlockedKeyword(String keyword) {
    final normalized = keyword.trim().toLowerCase();
    if (normalized.isNotEmpty &&
        !_privacyFitsWith('blockedKeywords', normalized)) {
      return false;
    }
    final appState = _ref.read(appStateProvider.notifier);
    final kw = appState.addBlockedKeyword(keyword);
    if (kw == null) return false;
    _persistSet(StorageKeys.blockedKeywords,
        _ref.read(appStateProvider).blockedKeywords);
    _emitSystemMessage(tr('Blocked keyword: "{keyword}"', {'keyword': kw}));
    return true;
  }

  bool removeBlockedKeyword(String keyword) {
    final appState = _ref.read(appStateProvider.notifier);
    final removed = appState.removeBlockedKeyword(keyword);
    if (removed) {
      _persistSet(StorageKeys.blockedKeywords,
          _ref.read(appStateProvider).blockedKeywords);
      _emitSystemMessage(tr('Unblocked keyword: "{keyword}"',
          {'keyword': keyword.toLowerCase()}));
    }
    return removed;
  }

  // Message edit / delete.

  void _onEditStored(String storageKey, Message m) {
    _markDirty(storageKey);
    final st = _ref.read(appStateProvider);
    final body = NymFormat.stripForPreview(st.stripBlockedQuotes(
        _stripHiddenEmoji(notificationBodyFor(m.content)), m.quoted));
    _ref
        .read(notificationHistoryProvider.notifier)
        .retext([m.id, m.nymMessageId ?? ''], body);
  }

  /// Re-publishes [messageId] with an `['edit', originalId]` tag and rewrites it locally; true if attempted.
  Future<bool> editMessage(String messageId, String newContent) async {
    final trimmed = _stripHiddenEmoji(newContent).trim();
    if (messageId.isEmpty || trimmed.isEmpty) return false;
    final appState = _ref.read(appStateProvider.notifier);
    final state = _ref.read(appStateProvider);
    final service = _service;
    final identity = _identity;
    final view = state.view;

    if (anonLaneEditRefused(messageId)) return false;
    if (view.kind == ViewKind.channel && isBluetoothMeshChannel(view.id)) {
      return false;
    }

    if (view.kind == ViewKind.pm && anonSuppressSendTo(view.id)) {
      _emitSystemMessage(tr(
          'Editing is off in the anonymous Nymbot chat — an edit would be signed by your real key. Send a new message instead.'));
      return false;
    }

    // Local rewrite first (optimistic).
    appState.applyLocalEdit(messageId, trimmed);
    _markDirty(view.storageKey);

    if (service == null || identity == null || !service.canSign) return false;

    if (view.kind == ViewKind.channel) {
      final isGeo = state.channels
          .any((c) => c.key == view.id.toLowerCase() && c.isGeohash);
      final tags = buildChannelEditTags(
        nym: _wireNym(identity),
        channelKey: view.id,
        isGeohash: isGeo,
        originalId: messageId,
      );
      final unsigned = UnsignedEvent(
        pubkey: identity.pubkey,
        createdAt: DateTime.now().millisecondsSinceEpoch ~/ 1000,
        kind: isGeo ? EventKind.geoChannel : EventKind.namedChannel,
        tags: tags,
        content: trimmed,
      );
      final signed = await _signer!.sign(unsigned);
      QueuedSends.instance.register(signed.id, messageId);
      try {
        await service.pool.publish(signed);
      } finally {
        QueuedSends.instance.release(signed.id);
      }
      return true;
    }

    if (view.kind == ViewKind.pm) {
      final base = PmLogic.buildPmRumor(
        selfPubkey: identity.pubkey,
        recipientPubkey: view.id,
        content: trimmed,
        nymMessageId: PmLogic.generateSharedEventId(),
      );
      final peerKem = _pqLayeredPeerKey(view.id);
      final plan = _pmPlanFor(identity, view.id);
      await service.publishPM(
        rumor: _withEditTag(base, messageId),
        recipientPubkey: view.id,
        settings: _msgSettings,
        sendNymWrap: plan.nym,
        recipientKemPublicKey: peerKem,
        recipientLayered: peerKem != null,
        selfKemPublicKey: pqSelfKey(),
        selfLayered: pqSelfUsesLayered(),
      );
      return true;
    }

    if (view.kind == ViewKind.group) {
      final group = appState.groupById(view.id);
      if (group == null) return false;
      final ek = _groups!.keysFor(group.id);
      final next = ek.rotateSelf();
      _applyEphemeralKeys();
      // After a self-key rotation: persist, re-REQ the ephemeral sub, and sync so other devices can decrypt.
      _afterSelfKeyRotation();
      final base = GroupLogic.buildGroupMessageRumor(
        group: group,
        selfPubkey: identity.pubkey,
        content: trimmed,
        nymMessageId: GroupLogic.generateGroupId(),
        ephemeralPk: next.pk,
        // Owner metadata piggyback, same as a fresh send.
        extraTags: GroupLogic.groupMetaPiggybackTags(group, identity.pubkey),
      );
      await service.publishGroupMessage(
        rumor: _withEditTag(base, messageId),
        recipients: group.members,
        encryptTo: (pk) => ek.encryptionPubkeyFor(pk, identity.pubkey),
        settings: _msgSettings,
        onWrap: _archiveSentWrap,
        kemKeyFor: _pqGroupKeyFor,
        layeredFor: _pqGroupLayeredFor,
      );
      return true;
    }
    return false;
  }

  UnsignedEvent _withEditTag(UnsignedEvent rumor, String originalId) {
    return UnsignedEvent(
      pubkey: rumor.pubkey,
      createdAt: rumor.createdAt,
      kind: rumor.kind,
      tags: [
        ...rumor.tags,
        ['edit', originalId],
      ],
      content: rumor.content,
    );
  }

  /// Publishes a kind-5 deletion (`e`, `k` tags) and removes the message locally; [originalKind] defaults from the view.
  Future<bool> deleteMessage(String messageId, {String? originalKind}) async {
    if (messageId.isEmpty) return false;
    final appState = _ref.read(appStateProvider.notifier);
    final state = _ref.read(appStateProvider);
    final service = _service;
    final identity = _identity;
    final view = state.view;

    if (_anonLaneRef(messageId)) {
      _emitSystemMessage(tr(
          'Deleting is off on anonymous Nymbot messages: a deletion would be signed by your real key and would link the chat to you.'));
      return false;
    }

    final poll = state.polls[messageId];
    final kind = poll != null
        ? '${channelWire(poll.geohash).kind}'
        : originalKind ?? _viewDeletionKind(state);
    // Find the message's channel before removal so the D1 purge can name it.
    String? channelName = poll?.geohash.toLowerCase();
    for (final entry in state.messages.entries) {
      if (poll != null || !entry.key.startsWith('#')) continue;
      if (entry.value.any((m) => m.id == messageId)) {
        channelName = entry.key.substring(1);
        break;
      }
    }

    if (poll != null) {
      appState.retractMessage(messageId);
      _persistDeletedIds();
    } else {
      appState.removeMessage(messageId);
    }
    _markDirty(view.storageKey);

    if (service == null || identity == null || !service.canSign) return false;
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final unsigned = UnsignedEvent(
      pubkey: identity.pubkey,
      createdAt: nowSec,
      kind: EventKind.deletion,
      tags: buildDeletionTags(messageId, kind,
          createdAt: nowSec, poll: poll != null),
      content: '',
    );
    final signed = await _signer!.sign(unsigned);
    await service.pool.publish(signed);

    // Mirror the deletion into D1 or the message resurrects on rehydration.
    final sync = _storageSync;
    if (sync != null) {
      if (channelName != null) {
        unawaited(sync.channelDelete(channelName, signed.toJson()));
      }
      // Gate on the same archive-allowed check used when archiving.
      if (kind == '${EventKind.giftWrap}' && sync.durableIdentity) {
        unawaited(sync.pmDelete([messageId]));
      }
    }
    _emitSystemMessage(tr('Deletion request sent to relays'));
    return true;
  }

  /// 1059 for PM/group, else the channel wire kind.
  String _viewDeletionKind(AppState state) {
    final view = state.view;
    if (view.kind != ViewKind.channel) return '${EventKind.giftWrap}';
    final isGeo = state.channels
        .any((c) => c.key == view.id.toLowerCase() && c.isGeohash);
    return '${isGeo ? EventKind.geoChannel : EventKind.namedChannel}';
  }

  String _nymDisplayFor(String pubkey) {
    // The PWA never renders 'anon'.
    final shown = _ref.read(appStateProvider).pmNymFor(pubkey);
    final base = stripPubkeySuffix(shown ?? 'nym');
    return '$base#${getPubkeySuffix(pubkey)}';
  }

  // Presence / typing / receipts.

  late final PresenceActivityGate _presenceGate = PresenceActivityGate(
    clock: () => DateTime.now().millisecondsSinceEpoch,
    foreground: _presenceForeground,
    mode: () => _statusMode.name,
    away: () => _away.isAway,
    hasIdentity: () => _identity != null,
    connected: () =>
        _service != null &&
        _ref.read(appStateProvider).connectedRelays > 0,
    publish: () => unawaited(publishPresence('online')),
    publishFriends: () => unawaited(_sendFriendPresence('online')),
  );

  bool _presenceForeground() {
    try {
      final s = WidgetsBinding.instance.lifecycleState;
      if (s != null) return s == AppLifecycleState.resumed;
    } catch (_) {}
    return _appInForeground;
  }

  @visibleForTesting
  PresenceActivityGate get presenceGateForTest => _presenceGate;

  bool _presenceQuietView() {
    final v = _ref.read(appStateProvider).view;
    return v.kind == ViewKind.pm && (_readMarkQuiet(v.id) || _anonLaneTypingQuiet(v));
  }

  void notePresenceActivity(String kind) {
    if (kind != 'connect' && _presenceQuietView()) return;
    _presenceGate.note(kind);
    _syncGeoPresenceSend();
  }

  final Random _geoPresenceRng = Random.secure();
  Timer? _geoPresenceTimer;
  String? _geoPresenceSending;
  ProviderSubscription<ChatView>? _geoPresenceViewSub;

  ProviderSubscription<String>? _presenceSettingsSub;

  ({String type, String id})? _presenceChannelOf(
      ChatView view, AppState state) {
    if (view.kind != ViewKind.channel) return null;
    final key = view.id.toLowerCase();
    for (final c in state.channels) {
      if (c.key != key) continue;
      if (GeoPresence.isGeohash(key)) return (type: 'geohash', id: key);
      if (!c.isGeohash && GeoPresence.isChannelName(key)) {
        return (type: 'named', id: key);
      }
      return null;
    }
    return null;
  }

  ({String type, String id})? _presenceChannel(AppState state) =>
      _presenceChannelOf(state.view, state);

  int _channelPresenceCount(AppState state, ({String type, String id})? ch) {
    if (ch == null || ch.type != 'named') return 0;
    return channelOnlineNymsCount(state.users.values, ch.id,
        nowMs: DateTime.now().millisecondsSinceEpoch,
        selfPubkey: state.selfPubkey,
        isPersonHidden: (u) => state.isPersonHidden(u.pubkey, u.nym));
  }

  @visibleForTesting
  GeoPresenceSendPlan geoPresencePlanForTest() =>
      GeoPresence.sendPlan(_geoPresenceInput(_ref.read(appStateProvider)));

  GeoPresenceSendInput _geoPresenceInput(AppState state,
      [({String type, String id})? target]) {
    final cur = _presenceChannel(state);
    final ch = target ?? cur;
    final now = DateTime.now().millisecondsSinceEpoch;
    final fg = _presenceForeground();
    final last = _presenceGate.lastInputMs;
    final since = now - last;
    final mode = _statusMode;
    final status = _away.isAway
        ? 'away'
        : mode == PresenceStatusMode.enabled
            ? 'online'
            : mode == PresenceStatusMode.friends
                ? 'friends'
                : 'hidden';
    bool mesh = false;
    try {
      if (ch != null && _ref.exists(meshControllerProvider)) {
        mesh = _ref
                .read(meshControllerProvider.notifier)
                .bridge
                ?.shouldSendOverMesh(ChatView.channel(ch.id)) ??
            false;
      }
    } catch (_) {}
    return GeoPresenceSendInput(
      type: ch?.type ?? 'none',
      geohash: ch != null && ch.type == 'geohash' ? ch.id : null,
      name: ch != null && ch.type == 'named' ? ch.id : null,
      onScreen: ch != null && cur == ch,
      foreground: fg,
      focused: fg,
      idle: last <= 0 || since < 0 || since >= PresenceActivity.idleMs,
      presence: _identity != null && mode != PresenceStatusMode.disabled,
      status: status,
      connected: _service != null && state.connectedRelays > 0,
      meshOnly: mesh,
      locked: false,
      showInCounts: _ref.read(settingsProvider).channelCounts,
    );
  }

  String? _geoPresenceSendKey(AppState state) {
    final ch = _presenceChannel(state);
    final pk = _service?.selfPubkey ?? _identity?.pubkey;
    if (ch == null || pk == null || pk.isEmpty) return null;
    return '${ch.type}:${ch.id}|$pk';
  }

  void _syncGeoPresence() => _syncGeoPresenceSend();

  void _syncGeoPresenceSend() {
    final state = _ref.read(appStateProvider);
    final plan = GeoPresence.sendPlan(_geoPresenceInput(state));
    final key = _geoPresenceSendKey(state);
    if (!plan.send || key == null) {
      _stopGeoPresenceSend();
      return;
    }
    if (_geoPresenceTimer != null && _geoPresenceSending == key) return;
    _stopGeoPresenceSend();
    _geoPresenceSending = key;
    _scheduleGeoPresence('first');
  }

  void _scheduleGeoPresence(String phase, [int atMs = 0]) {
    final now = DateTime.now().millisecondsSinceEpoch;
    final state = _ref.read(appStateProvider);
    final ch = _presenceChannel(state);
    final ms = atMs > 0
        ? (atMs > now ? atMs - now : 0)
        : phase == 'loop'
            ? GeoPresence.loopMs(ch?.type ?? 'geohash',
                _channelPresenceCount(state, ch), _geoPresenceRng.nextDouble())
            : GeoPresence.delayMs(phase, _geoPresenceRng.nextDouble());
    _geoPresenceTimer = Timer(Duration(milliseconds: ms), () {
      unawaited(_fireGeoPresence());
    });
  }

  Future<void> _fireGeoPresence() async {
    _geoPresenceTimer = null;
    final state = _ref.read(appStateProvider);
    final plan = GeoPresence.sendPlan(_geoPresenceInput(state));
    final key = _geoPresenceSendKey(state);
    final ch = _presenceChannel(state);
    if (!plan.send || key == null || ch == null || key != _geoPresenceSending) {
      _stopGeoPresenceSend();
      return;
    }
    _scheduleGeoPresence('loop');
    try {
      await _service?.publishChannelPresence(ch.type, ch.id,
          beforeSend: () async =>
              _geoPresenceSendKey(_ref.read(appStateProvider)) == key);
    } catch (_) {}
  }

  void _stopGeoPresenceSend() {
    _geoPresenceTimer?.cancel();
    _geoPresenceTimer = null;
    _geoPresenceSending = null;
  }

  List<String> _geoPresenceOwnKeys() {
    final own = <String>{};
    final a = _service?.selfPubkey;
    final b = _identity?.pubkey;
    if (a != null) own.add(a);
    if (b != null) own.add(b);
    return own.toList(growable: false);
  }

  final GeoPresenceTracker _geoPresenceTracker = GeoPresenceTracker();

  @visibleForTesting
  int channelPresenceCountForTest(String key) {
    final state = _ref.read(appStateProvider);
    return channelOnlineNymsCount(state.users.values, key,
        nowMs: DateTime.now().millisecondsSinceEpoch,
        selfPubkey: state.selfPubkey,
        isPersonHidden: (u) => state.isPersonHidden(u.pubkey, u.nym));
  }

  void _onGeoPresence(NostrEvent e) {
    final state = _ref.read(appStateProvider);
    final now = DateTime.now().millisecondsSinceEpoch;
    final excluded = state.blockedUsers.contains(e.pubkey) ||
        state.isPersonHidden(e.pubkey);
    final verdict = _geoPresenceTracker.ingest(e.toJson(), {
      'nowMs': now,
      'verified': true,
      'own': _geoPresenceOwnKeys(),
      'excluded': excluded ? [e.pubkey] : const <String>[],
    });
    if (!verdict.ok) return;
    final act = GeoPresence.activity(
      geoAtMs: verdict.atMs,
      nowMs: now,
      prevSeenMs: state.users[e.pubkey]?.lastSeen ?? 0,
      status: _presenceStatuses[e.pubkey],
      statusAtMs: (_presenceTimestamps[e.pubkey] ?? 0) * 1000,
    );
    if (!act.counts) return;
    _ref.read(appStateProvider.notifier).noteGeoPresence(
          pubkey: e.pubkey,
          geohash: verdict.channel!,
          seenMs: act.seenMs,
          channelAtMs: verdict.atMs,
          open: _presenceChannel(state)?.id.toLowerCase() == verdict.channel,
          nowMs: now,
        );
  }

  PresenceStatusMode get _statusMode =>
      presenceStatusModeFrom(_ref.read(settingsProvider).showStatus);

  /// Publishes our presence, always with the avatar tag; [shopUpdate] adds the one-off shop cache-bust flag.
  Future<void> publishPresence(String status,
      {String awayMessage = '', bool shopUpdate = false}) async {
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null) return;
    final avatar =
        _ref.read(appStateProvider).users[identity.pubkey]?.profile?.picture;
    await service.publishPresence(
      status: status,
      nym: _wireNym(identity),
      awayMessage: awayMessage,
      mode: _statusMode,
      avatarUrl: (avatar != null && avatar.isNotEmpty) ? avatar : null,
      shopUpdate: shopUpdate,
    );
    _presenceGate.lastBroadcastMs = DateTime.now().millisecondsSinceEpoch;

    // Friends-only: the public event went out as hidden; deliver the real status privately to friends.
    if (_statusMode == PresenceStatusMode.friends) {
      unawaited(_sendFriendPresence(status, awayMessage: awayMessage));
    }
  }

  /// Gift-wraps our real presence to each friend; best-effort.
  Future<void> _sendFriendPresence(String status,
      {String awayMessage = ''}) async {
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null || !service.canSign) return;
    final friends = _ref.read(appStateProvider).friends;
    if (friends.isEmpty) return;
    final recipients =
        friends.where((pk) => pk.isNotEmpty && pk != identity.pubkey).toList();
    if (recipients.isEmpty) return;
    await service.sendFriendPresence(
      status: status,
      nym: _wireNym(identity),
      recipients: recipients,
      awayMessage: awayMessage,
    );
  }

  void recordOwnActivity([String kind = 'send']) {
    final identity = _identity;
    if (identity == null) return;
    final appState = _ref.read(appStateProvider.notifier);
    final now = DateTime.now().millisecondsSinceEpoch;

    final away = _away.isAway;
    // Mark ourselves recently seen.
    appState.setUserPresence(
      pubkey: identity.pubkey,
      status: away ? UserStatus.away : UserStatus.online,
      nym: identity.nym,
      awayMessage: away ? _away.message : null,
      lastSeenMs: now,
    );

    if (kind != 'connect' && _presenceQuietView()) return;
    _presenceGate.note(kind);
  }

  String? _typingThreadRoot(ChatView view) {
    if (!appThreadsEnabled) return null;
    final at = _ref.read(activeThreadProvider);
    return at != null && at.view == view ? at.rootId : null;
  }

  void _armTypingStop(String key, ChatView view) {
    _typingStopTimers.remove(key)?.cancel();
    _typingStopTimers[key] =
        Timer(const Duration(milliseconds: _typingStopDelayMs), () {
      _typingStopTimers.remove(key);
      _typingStartTimers.remove(key)?.cancel();
      if (!_typingStartedFor.remove(key)) return;
      unawaited(_sendTypingStop(view));
    });
  }

  Future<void> _sendTypingStop(ChatView view) async {
    if (chatActivityFor(view.storageKey) != null) return;
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null) return;
    if (view.kind == ViewKind.channel) {
      if (isMeshOnlyChannel(view.id)) return;
      final entry = _ref
          .read(appStateProvider)
          .channels
          .where((c) => c.key == view.id.toLowerCase());
      if (entry.isEmpty) return;
      await service.publishChannelTyping(
        status: 'stop',
        channelKey: entry.first.key,
        isGeohash: entry.first.isGeohash,
        nym: _wireNym(identity),
      );
      return;
    }
    if (view.kind == ViewKind.pm) {
      if (_anonLaneTypingQuiet(view)) return;
      await service.publishTyping(status: 'stop', recipients: [view.id]);
      return;
    }
    if (view.kind != ViewKind.group) return;
    final group = _ref.read(appStateProvider.notifier).groupById(view.id);
    if (group == null) return;
    final ek = _groups!.keysFor(group.id);
    final others = _ref
        .read(appStateProvider.notifier)
        .groupAccepted(group)
        .where((p) => p != identity.pubkey)
        .toList();
    if (others.isEmpty) return;
    await service.publishTyping(
      status: 'stop',
      recipients: others,
      groupId: group.id,
      encryptTo: (pk) => ek.encryptionPubkeyFor(pk, identity.pubkey),
    );
  }

  Future<void> sendTypingStart() async {
    notePresenceActivity('type');
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null) return;
    final state = _ref.read(appStateProvider);
    final view = state.view;
    // Typing scope: 'pms' / 'groups' / 'pms-groups' limit surfaces, 'disabled' suppresses; channels need 'everywhere'.
    final scope = _ref.read(settingsProvider).typingIndicatorsScope;
    final ctx = view.kind == ViewKind.pm
        ? 'pm'
        : view.kind == ViewKind.group
            ? 'group'
            : 'channel';
    if (!_indicatorScopeAllows(scope, ctx)) return;

    final key = view.storageKey;
    if (_anonLaneTypingQuiet(view)) return;
    final typist = identity.pubkey;
    final now = DateTime.now().millisecondsSinceEpoch;
    _armTypingStop(key, view);
    if (_typingStartedFor.contains(key)) {
      if (now - (_typingThrottle[key] ?? 0) < _typingSendIntervalMs) return;
      _typingThrottle[key] = now;
    } else {
      if (_typingStartTimers.containsKey(key)) return;
      _typingStartTimers[key] =
          Timer(const Duration(milliseconds: _typingStartDebounceMs), () {
        _typingStartTimers.remove(key);
        final current = _ref.read(appStateProvider).view;
        if (current.storageKey != key) return;
        if (_identity?.pubkey != typist) return;
        if (_anonLaneTypingQuiet(current)) return;
        _typingStartedFor.add(key);
        _typingThrottle[key] = DateTime.now().millisecondsSinceEpoch;
        unawaited(_publishTypingSignal(current, 'start', chatActivityFor(key),
            threadRoot: _typingThreadRoot(current)));
      });
      return;
    }

    await _publishTypingSignal(view, 'start', chatActivityFor(key),
        threadRoot: _typingThreadRoot(view));
  }

  Future<void> _publishTypingSignal(
      ChatView view, String status, String? activity,
      {String? threadRoot}) async {
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null) return;
    if (view.kind == ViewKind.channel) {
      if (isMeshOnlyChannel(view.id)) return;
      final entry = _ref
          .read(appStateProvider)
          .channels
          .where((c) => c.key == view.id.toLowerCase());
      if (entry.isEmpty) return;
      await service.publishChannelTyping(
        status: status,
        channelKey: entry.first.key,
        isGeohash: entry.first.isGeohash,
        nym: _wireNym(identity),
        activity: activity,
        threadRoot: threadRoot,
      );
      return;
    }

    if (view.kind == ViewKind.pm) {
      if (_anonLaneTypingQuiet(view)) return;
      await service.publishTyping(
          status: status,
          recipients: [view.id],
          ttlSec: _typingTtlSec,
          activity: activity,
          threadRoot: threadRoot);
    } else {
      final group = _ref.read(appStateProvider.notifier).groupById(view.id);
      if (group == null) return;
      final ek = _groups!.keysFor(group.id);
      final others = _ref
          .read(appStateProvider.notifier)
          .groupAccepted(group)
          .where((p) => p != identity.pubkey)
          .toList();
      if (others.isEmpty) return;
      await service.publishTyping(
        status: status,
        recipients: others,
        groupId: group.id,
        ttlSec: _typingTtlSec,
        activity: activity,
        encryptTo: (pk) => ek.encryptionPubkeyFor(pk, identity.pubkey),
        threadRoot: threadRoot,
      );
    }
  }

  final Map<int,
          ({String kind, ChatView view, String? threadRoot, String pubkey})>
      _chatActivities = {};
  final Map<String, Timer> _chatActivityTimers = {};
  int _chatActivitySeq = 0;

  String? chatActivityFor(String storageKey) =>
      _chatActivityOf(storageKey)?.kind;

  ({String kind, ChatView view, String? threadRoot, String pubkey})?
      _chatActivityOf(String storageKey) {
    final live = identity?.pubkey;
    ({String kind, ChatView view, String? threadRoot, String pubkey})? found;
    for (final a in _chatActivities.values) {
      if (a.view.storageKey == storageKey && a.pubkey == live) found = a;
    }
    return found;
  }

  void _dropChatActivitiesOfOtherKeys() {
    final live = identity?.pubkey;
    _chatActivities.removeWhere((_, a) => a.pubkey != live);
    final idle = [
      for (final key in _chatActivityTimers.keys)
        if (_chatActivityOf(key) == null) key,
    ];
    for (final key in idle) {
      _chatActivityTimers.remove(key)?.cancel();
    }
  }

  bool _chatActivityAllowed(ChatView view) {
    if (identity == null) return false;
    final ctx = switch (view.kind) {
      ViewKind.pm => 'pm',
      ViewKind.group => 'group',
      _ => 'channel',
    };
    if (!_indicatorScopeAllows(
        _ref.read(settingsProvider).typingIndicatorsScope, ctx)) {
      return false;
    }
    if (_anonLaneTypingQuiet(view)) return false;
    return true;
  }

  int? beginChatActivity(String kind, [ChatView? target]) {
    if (!UploadActivity.isKind(kind)) return null;
    final view = target ?? _ref.read(appStateProvider).view;
    if (!_chatActivityAllowed(view)) return null;
    final typist = identity;
    if (typist == null) return null;
    final token = ++_chatActivitySeq;
    _chatActivities[token] = (
      kind: kind,
      view: view,
      threadRoot: _typingThreadRoot(view),
      pubkey: typist.pubkey,
    );
    _publishChatActivity(view);
    _chatActivityTimers[view.storageKey] ??= Timer.periodic(
        const Duration(milliseconds: UploadActivity.refreshMs),
        (_) => _publishChatActivity(view));
    return token;
  }

  void endChatActivity(int? token) {
    if (token == null) return;
    final entry = _chatActivities.remove(token);
    if (entry == null) return;
    if (entry.pubkey != identity?.pubkey) {
      _dropChatActivitiesOfOtherKeys();
      return;
    }
    final key = entry.view.storageKey;
    if (chatActivityFor(key) != null) {
      _publishChatActivity(entry.view);
      return;
    }
    _chatActivityTimers.remove(key)?.cancel();
    _typingStartedFor.remove(key);
    _typingThrottle.remove(key);
    _typingStartTimers.remove(key)?.cancel();
    _typingStopTimers.remove(key)?.cancel();
    unawaited(publishActivitySignal(entry.view, 'stop', null));
  }

  void _clearChatActivities() {
    for (final t in _chatActivityTimers.values) {
      t.cancel();
    }
    _chatActivityTimers.clear();
    _chatActivities.clear();
  }

  void _publishChatActivity(ChatView view) {
    _dropChatActivitiesOfOtherKeys();
    final activity = _chatActivityOf(view.storageKey);
    if (activity == null || !_chatActivityAllowed(view)) return;
    unawaited(publishActivitySignal(view, 'start', activity.kind,
        threadRoot: activity.threadRoot));
  }

  @visibleForTesting
  Future<void> publishActivitySignal(
          ChatView view, String status, String? activity,
          {String? threadRoot}) =>
      _publishTypingSignal(view, status, activity, threadRoot: threadRoot);

  /// 'pms', 'groups' or 'pms-groups' limit contexts, 'disabled' suppresses, anything else allows all.
  bool _indicatorScopeAllows(String scope, String context) {
    switch (scope) {
      case 'disabled':
        return false;
      case 'pms':
        return context == 'pm';
      case 'groups':
        return context == 'group';
      case 'pms-groups':
        return context == 'pm' || context == 'group';
      default:
        return true;
    }
  }

  /// PM nymMessageIds already read-receipted; capped at 2000, trimmed to 1500.
  final Set<String> _sentPmReadReceipts = <String>{};

  /// Sends a PM read receipt once per message, gated by the read-receipt scope.
  Future<void> sendReadReceipt(String messageId, String peerPubkey) async {
    if (!_indicatorScopeAllows(
        _ref.read(settingsProvider).readReceiptsScope, 'pm')) {
      return;
    }
    if (messageId.isEmpty || peerPubkey.isEmpty) return;
    final service = _service;
    if (service == null) return;
    if (anonSuppressSendTo(peerPubkey)) return;
    if (!_sentPmReadReceipts.add(messageId)) return;
    if (_sentPmReadReceipts.length > 2000) {
      final keep = _sentPmReadReceipts
          .toList()
          .sublist(_sentPmReadReceipts.length - 1500);
      _sentPmReadReceipts
        ..clear()
        ..addAll(keep);
    }
    await service.publishReceipt(
      messageId: messageId,
      receiptType: 'read',
      recipientPubkey: peerPubkey,
    );
  }

  /// Read-receipts every loaded non-own message in the open PM.
  void markVisiblePmMessagesRead(String peerPubkey) {
    if (peerPubkey.isEmpty) return;
    final st = _ref.read(appStateProvider);
    final messages = st.messages[PmLogic.pmStorageKey(peerPubkey)];
    if (messages == null || messages.isEmpty) return;
    for (final m in messages) {
      if (m.isOwn || m.anonLane || m.spamGated || st.isMessageFiltered(m)) continue;
      final id = m.nymMessageId;
      if (id == null || id.isEmpty) {
        final bid = m.bitchatMessageId;
        if (bid != null && bid.isNotEmpty) {
          unawaited(_sendBitchatReceipt(
              bitchat.BitchatPacket.readReceipt, bid, peerPubkey));
        }
        continue;
      }
      unawaited(sendReadReceipt(id, peerPubkey));
    }
  }

  // Public channel read receipts (kind 24421).

  /// Channel message ids already read-receipted; capped at 2000, trimmed to 1500.
  final Set<String> _sentChannelReadReceipts = <String>{};

  bool _channelReceiptAllowed() => _indicatorScopeAllows(
      _ref.read(settingsProvider).readReceiptsScope, 'channel');

  /// Publishes a channel read receipt once per message, never for our own; [isGeohash] picks `g` vs `d`.
  Future<void> sendChannelReadReceipt(
      String messageId, String authorPubkey, String channelKey,
      {bool isGeohash = true}) async {
    if (!_channelReceiptAllowed()) return;
    if (messageId.isEmpty || authorPubkey.isEmpty || channelKey.isEmpty) return;
    final identity = _identity;
    final service = _service;
    if (identity == null || service == null) return;
    if (authorPubkey == identity.pubkey) return;
    if (_isOwnOtherKey(authorPubkey)) return;
    if (_sentChannelReadReceipts.contains(messageId)) return;
    _sentChannelReadReceipts.add(messageId);
    if (_sentChannelReadReceipts.length > 2000) {
      final keep = _sentChannelReadReceipts
          .toList()
          .sublist(_sentChannelReadReceipts.length - 1500);
      _sentChannelReadReceipts
        ..clear()
        ..addAll(keep);
    }
    await service.publishChannelReceipt(
      messageId: messageId,
      authorPubkey: authorPubkey,
      channelKey: channelKey,
      isGeohash: isGeohash,
      nym: _wireNym(identity),
    );
  }

  bool _channelReceiptVisible(String key, String id) {
    final st = _ref.read(appStateProvider);
    final stored = _storedMessage(st, key, id);
    return stored != null &&
        !stored.spamGated &&
        !st.isMessageFiltered(stored) &&
        !_receiptThreadHidden(st, key, stored);
  }

  bool _receiptThreadHidden(AppState st, String key, Message m) =>
      threadReplyHidden(
        state: st,
        openThread: _ref.read(activeThreadProvider),
        storageKey: key,
        threadRoot: m.threadRoot,
      );

  int _channelReceiptPass = 0;

  /// Catch-up read receipts for visible, fresh, non-own messages in the open channel.
  void markVisibleChannelMessagesRead() {
    final state = _ref.read(appStateProvider);
    final view = state.view;
    final pass = ++_channelReceiptPass;
    final queue = _channelReceiptTargets(view, (messages) {
      final tail = messages.length > 100
          ? messages.sublist(messages.length - 100)
          : messages;
      return tail
          .where((m) => !_receiptThreadHidden(state, view.storageKey, m));
    });
    if (queue.isEmpty) return;
    void run() {
      if (_answersClosed || pass != _channelReceiptPass) return;
      if (_ref.read(appStateProvider).view != view) return;
      if (!_channelReceiptAllowed()) return;
      final batch = queue.take(20).toList();
      queue.removeRange(0, batch.length);
      _sendReceiptTargets(batch);
      if (queue.isNotEmpty) Timer.run(run);
    }

    try {
      final binding = WidgetsBinding.instance;
      if (binding.hasScheduledFrame) {
        binding.addPostFrameCallback((_) => Timer.run(run));
        return;
      }
    } catch (_) {}
    Timer.run(run);
  }

  void _markOpenThreadRead(ActiveThread at) {
    _sendReceiptTargets(_channelReceiptTargets(at.view, (messages) {
      final replies = [
        for (final m in messages)
          if (m.threadRoot == at.rootId && !m.isOwn && !m.isHistorical) m
      ];
      return replies.length > 100
          ? replies.sublist(replies.length - 100)
          : replies;
    }));
  }

  void _sendReceiptTargets(
      Iterable<({String id, String pubkey, String key, bool isGeohash})>
          targets) {
    for (final t in targets) {
      unawaited(sendChannelReadReceipt(t.id, t.pubkey, t.key,
          isGeohash: t.isGeohash));
    }
  }

  List<({String id, String pubkey, String key, bool isGeohash})>
      _channelReceiptTargets(
          ChatView view, Iterable<Message> Function(List<Message>) pick) {
    final out = <({String id, String pubkey, String key, bool isGeohash})>[];
    if (!_channelReceiptAllowed()) return out;
    final identity = _identity;
    if (identity == null) return out;
    final state = _ref.read(appStateProvider);
    if (view.kind != ViewKind.channel) return out;
    if (isMeshOnlyChannel(view.id)) return out;
    final entry = state.channels.where((c) => c.key == view.id.toLowerCase());
    if (entry.isEmpty) return out;
    final channelKey = entry.first.key;
    final isGeohash = entry.first.isGeohash;
    final messages = state.messages[view.storageKey];
    if (messages == null || messages.isEmpty) return out;
    for (final m in pick(messages)) {
      if (m.isOwn || m.isHistorical) continue;
      if (!_isChannelMessageId(m.id)) continue;
      if (_sentChannelReadReceipts.contains(m.id)) continue;
      if (m.spamGated || state.isMessageFiltered(m)) continue;
      // Named channels always use the channel key as the `d` value.
      final key = isGeohash
          ? ((m.geohash ?? '').isNotEmpty ? m.geohash! : channelKey)
          : channelKey;
      out.add((id: m.id, pubkey: m.pubkey, key: key, isGeohash: isGeohash));
    }
    return out;
  }

  /// 64-hex channel-message id.
  static final RegExp _channelMessageIdRe =
      RegExp(r'^[0-9a-f]{64}$', caseSensitive: false);
  bool _isChannelMessageId(String id) => _channelMessageIdRe.hasMatch(id);

  // Group read receipts show as reader avatars, so only 'read' is sent, to the sender's ephemeral key.

  /// nymMessageIds already read-receipted in groups.
  final Set<String> _sentGroupReadReceipts = <String>{};

  /// Publishes a group read receipt to the author's ephemeral key once per message, never for our own.
  Future<void> sendGroupReadReceipt(
      dynamic messageId, String authorPubkey, String groupId) async {
    if (!_indicatorScopeAllows(
        _ref.read(settingsProvider).readReceiptsScope, 'group')) {
      return;
    }
    final wanted = messageId is List<String>
        ? messageId
        : (messageId is String && messageId.isNotEmpty
            ? [messageId]
            : const <String>[]);
    if (wanted.isEmpty || authorPubkey.isEmpty) return;
    final identity = _identity;
    final service = _service;
    if (identity == null || service == null) return;
    if (authorPubkey == identity.pubkey) return;
    final ids = [
      for (final id in wanted)
        if (_sentGroupReadReceipts.add(id)) id
    ];
    if (ids.isEmpty) return;
    if (_sentGroupReadReceipts.length > 2000) {
      final keep = _sentGroupReadReceipts
          .toList()
          .sublist(_sentGroupReadReceipts.length - 1500);
      _sentGroupReadReceipts
        ..clear()
        ..addAll(keep);
    }
    final ek = _groups?.keysFor(groupId);
    await service.publishReceipt(
      messageIds: ids,
      receiptType: 'read',
      recipientPubkey: authorPubkey,
      encryptToPubkey: ek?.encryptionPubkeyFor(authorPubkey, identity.pubkey),
    );
  }

  /// Catch-up read receipts for loaded non-own messages in the open group.
  void markVisibleGroupMessagesRead(String groupId) {
    if (groupId.isEmpty) return;
    if (!_indicatorScopeAllows(
        _ref.read(settingsProvider).readReceiptsScope, 'group')) {
      return;
    }
    final st = _ref.read(appStateProvider);
    final messages = st.messages[GroupLogic.groupStorageKey(groupId)];
    if (messages == null || messages.isEmpty) return;
    final byAuthor = <String, List<String>>{};
    for (final m in messages) {
      if (m.isOwn || m.isHistorical) continue;
      if (m.spamGated || m.slowHeld || st.isMessageFiltered(m)) continue;
      final id = m.nymMessageId;
      if (id == null || id.isEmpty) continue;
      (byAuthor[m.pubkey] ??= <String>[]).add(id);
    }
    byAuthor.forEach((author, ids) {
      unawaited(sendGroupReadReceipt(ids, author, groupId));
    });
  }

  /// Routes an inbound channel typing indicator, skipping own, disallowed, stale (>5s) and blocked signals.
  void _onChannelTypingEvent(NostrEvent event, AppStateNotifier appState) {
    final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
    if (event.pubkey == self) return;
    // Channel typing only shows with the 'everywhere' scope.
    final scope = _ref.read(settingsProvider).typingIndicatorsScope;
    if (!_indicatorScopeAllows(scope, 'channel')) return;
    final ageMs =
        DateTime.now().millisecondsSinceEpoch - event.createdAt * 1000;
    if (UploadActivity.isStale(ageMs / 1000, 0)) return;
    if (_ref.read(appStateProvider).blockedUsers.contains(event.pubkey)) return;

    final status = event.tagValue('typing');
    final geohash = event.tagValue('g') ?? event.tagValue('d');
    if (status == null || geohash == null || !isValidChannelTag(geohash)) {
      return;
    }
    final channelKey = geohash.toLowerCase();
    if (!_typingChannelShown(channelKey)) return;
    final storageKey = '#$channelKey';
    final signal = UploadActivity.decode(event.tags);
    if (isVerifiedBot(event.pubkey)) {
      final askers = botAskerOf(event);
      if (status != 'stop') {
        final st = _ref.read(appStateProvider);
        if (askers.any(st.isPersonHidden)) return;
      }
      _botTypingSignal(storageKey, status, _botRunIdOf(event.tagValue('run')),
          UploadActivity.expiryMs(signal?.ttl ?? 0), askers);
      return;
    }

    // `typing: false` clears the entry; the `n` tag names senders we've never seen.
    appState.setTyping(
      storageKey: storageKey,
      pubkey: event.pubkey,
      typing: status == 'start',
      nym: event.tagValue('n'),
      expiresAtMs: DateTime.now().millisecondsSinceEpoch +
          UploadActivity.expiryMs(signal?.ttl ?? 0),
      activity: signal?.activity,
      threadRoot: TypingThread.rootOf(event.tags, channel: true),
    );
  }

  bool _typingChannelShown(String key) {
    final view = _ref.read(appStateProvider).view;
    if (view.kind == ViewKind.channel && view.id.toLowerCase() == key) {
      return true;
    }
    final appState = _ref.read(appStateProvider.notifier);
    return appState.hasChannel(key) && !appState.isDiscoveredChannel(key);
  }

  /// Routes an inbound channel read receipt, skipping own and stale (>5 min) ones.
  void _onChannelReadReceipt(NostrEvent event) {
    final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
    if (event.pubkey == self) return;
    final ageMs =
        DateTime.now().millisecondsSinceEpoch - event.createdAt * 1000;
    if (ageMs > 5 * 60 * 1000) return;

    final messageId = event.tagValue('e');
    final geohash = event.tagValue('g') ?? event.tagValue('d');
    if (messageId == null ||
        messageId.isEmpty ||
        geohash == null ||
        !isValidChannelTag(geohash)) {
      return;
    }

    final appState = _ref.read(appStateProvider);
    if (appState.blockedUsers.contains(event.pubkey)) return;

    // A read receipt attests the reader runs Nymchat.
    _observeNymchatPubkey(event.pubkey);

    // Reader name: the receipt's `n` tag, else the known nym, with the pubkey suffix.
    final rawNym = event.tagValue('n');
    final base = !isPlaceholderNym(rawNym)
        ? receivedNymBase(rawNym, event.pubkey)
        : pickDisplayNym(appState.users[event.pubkey]?.nym, 'nym');
    final readerNym = '$base#${getPubkeySuffix(event.pubkey)}';

    _ref.read(appStateProvider.notifier).applyChannelReader(
          messageId: messageId,
          readerPubkey: event.pubkey,
          readerNym: readerNym,
        );
  }

  // Reactions (kind 7 public / gift-wrapped private).

  /// Toggles our [emoji] reaction optimistically, rate-limited to 3 per 30s; false when limited or unable to sign.
  Future<bool> toggleReaction(
    String messageId,
    String emoji, {
    required String target,
    required String kind,
  }) async {
    if (messageId.isEmpty || emoji.isEmpty) return false;
    if (_hiddenEmojiToken(emoji)) return false;
    if (!_checkReactionRateLimit(messageId, emoji)) return false;

    final appState = _ref.read(appStateProvider.notifier);
    final laneMsg = appState.messageById(messageId);
    if (laneMsg != null && laneMsg.anonLane) {
      return _anonLaneReaction(laneMsg, emoji);
    }
    final state = _ref.read(appStateProvider);
    final self = state.selfPubkey;

    final existing = state.reactions[messageId] ?? const [];
    final remove = existing.any((r) => r.emoji == emoji && r.userReacted);

    final meshBridge = _ref.read(meshControllerProvider.notifier).bridge;
    final meshStable = meshBridge?.bitchatMeshStableId(laneMsg);
    final meshChannel = isBluetoothMeshView(state.view);
    final mesh = meshStable == null &&
            !meshChannel &&
            meshBridge != null &&
            meshBridge.shouldSendOverMesh(state.view)
        ? meshBridge
        : null;

    appState.applyReaction(
      messageId: messageId,
      emoji: emoji,
      reactor: self,
      removed: remove,
      reactorNym: state.selfNym,
    );

    if (meshStable != null) {
      meshBridge!.sendBitchatChannelReaction(messageId, meshStable, emoji,
          remove: remove);
      return true;
    }

    // Reactions in mesh conversations go out over BLE.
    if (mesh != null) {
      final wireId = (kind == '1059' || kind == '14')
          ? (appState.messageById(messageId)?.nymMessageId ?? messageId)
          : messageId;
      mesh.sendReaction(state.view, wireId, emoji,
          remove: remove, row: laneMsg);
      return true;
    }

    if (state.view.kind == ViewKind.channel &&
        isBluetoothMeshChannel(state.view.id)) {
      appState.applyReaction(
        messageId: messageId,
        emoji: emoji,
        reactor: self,
        removed: !remove,
        reactorNym: state.selfNym,
      );
      return false;
    }

    final service = _service;
    if (service == null || !service.canSign) return false;

    // Private reactions reference the shared `nymMessageId`; the local update stays keyed on the wrap id.
    if (kind == '1059' || kind == '14') {
      final shareId =
          appState.messageById(messageId)?.nymMessageId ?? messageId;
      return _sendPrivateReaction(shareId, emoji, target, remove, row: laneMsg);
    }

    // Resolve the channel context from the active view.
    String? geohash;
    String? channel;
    if (state.view.kind == ViewKind.channel) {
      final entry =
          state.channels.where((c) => c.key == state.view.id.toLowerCase());
      if (entry.isNotEmpty && entry.first.isGeohash) {
        geohash = entry.first.geohashKey;
      } else {
        channel = state.view.id;
      }
    }
    await service.publishReaction(
      messageId: messageId,
      targetPubkey: target,
      emoji: emoji,
      originalKind: kind,
      geohash: geohash,
      channel: channel,
      remove: remove,
    );
    if (kind == '20000') _queueBitchatMirror(messageId, emoji, remove);
    return true;
  }

  Future<void> _bitchatMirrorTail = Future<void>.value();
  final Map<String, List<int>> _bitchatMirrorPerKey = {};
  final List<int> _bitchatMirrorRecent = [];
  String _bitchatMirrorPk = '';

  @visibleForTesting
  Future<void> get bitchatMirrorIdleForTest => _bitchatMirrorTail;

  void _queueBitchatMirror(String messageId, String emoji, bool remove) {
    _bitchatMirrorTail = _bitchatMirrorTail.then((_) async {
      try {
        await _bitchatMirror(messageId, emoji, remove);
      } catch (_) {}
    });
  }

  Map<String, int> _bitchatSentLoad(String key) {
    final out = <String, int>{};
    final raw = _ref.read(keyValueStoreProvider).getString(key);
    if (raw == null || raw.isEmpty) return out;
    try {
      final rows = jsonDecode(raw);
      final floor = DateTime.now().millisecondsSinceEpoch ~/ 1000 - 86400;
      if (rows is List) {
        for (final r in rows) {
          if (r is List && r.length > 1 && r[0] is String && r[1] is int && (r[1] as int) >= floor) {
            out[r[0] as String] = r[1] as int;
          }
        }
      }
    } catch (_) {}
    return out;
  }

  Future<void> _bitchatSentSave(String key, Map<String, int> sent) async {
    final kv = _ref.read(keyValueStoreProvider);
    final rows = [for (final e in sent.entries) [e.key, e.value]];
    final kept = rows.length > 500 ? rows.sublist(rows.length - 500) : rows;
    if (kept.isEmpty) {
      await kv.remove(key);
    } else {
      await kv.setString(key, jsonEncode(kept));
    }
  }

  bool _bitchatMirrorAllowed(String pk, String entry, int nowMs) {
    if (_bitchatMirrorPk != pk) {
      _bitchatMirrorPk = pk;
      _bitchatMirrorPerKey.clear();
      _bitchatMirrorRecent.clear();
    }
    _bitchatMirrorRecent.removeWhere((at) => nowMs - at >= 60000);
    final mine = (_bitchatMirrorPerKey[entry] ?? const <int>[])
        .where((at) => nowMs - at < 600000)
        .toList();
    if (mine.isEmpty) {
      _bitchatMirrorPerKey.remove(entry);
    } else {
      _bitchatMirrorPerKey[entry] = mine;
    }
    return _bitchatMirrorRecent.length < 4 && mine.length < 2;
  }

  void _bitchatMirrorNote(String entry, int nowMs) {
    _bitchatMirrorRecent.add(nowMs);
    (_bitchatMirrorPerKey[entry] ??= <int>[]).add(nowMs);
    if (_bitchatMirrorPerKey.length > 500) {
      _bitchatMirrorPerKey.remove(_bitchatMirrorPerKey.keys.first);
    }
  }

  Future<bool> _bitchatMirror(String messageId, String emoji, bool remove) async {
    final e = emoji == '+' ? '\u2764\uFE0F' : emoji;
    if (!BitchatReact.isStrictReactionEmoji(e)) return false;
    final gh = _ref.read(appStateProvider.notifier).bitchatMirrorChannel(messageId);
    if (gh == null) return false;
    final service = _service;
    final identity = _identity;
    if (service == null || !service.canSign || identity == null) return false;
    final pk = identity.pubkey;
    final storeKey = StorageKeys.bitchatReactSentFor(pk);
    final entry = '$messageId|$e';
    final sent = _bitchatSentLoad(storeKey);
    if (remove != sent.containsKey(entry)) return false;
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    if (!_bitchatMirrorAllowed(pk, entry, nowMs)) return false;
    final nowSec = nowMs ~/ 1000;
    final createdAt = remove ? max(nowSec, (sent[entry] ?? 0) + 1) : nowSec;
    await _awaitAttestBadge();
    if (!identical(_service, service) || _identity?.pubkey != pk) return false;
    final ev = await service.publishChannelMessage(
      channelKey: gh,
      content: BitchatReact.encode(messageId, e),
      nym: _wireNym(identity),
      geohash: gh,
      powDifficulty: _ref.read(settingsProvider.notifier).powDifficulty,
      createdAtSec: createdAt,
      extraTags: [
        ['expiration', '${createdAt + 86400}'],
      ],
    );
    if (ev == null) return false;
    _bitchatMirrorNote(entry, nowMs);
    _noteLocalEcho(ev.id);
    final fresh = _bitchatSentLoad(storeKey);
    if (remove) {
      fresh.remove(entry);
    } else {
      fresh[entry] = createdAt;
    }
    await _bitchatSentSave(storeKey, fresh);
    return true;
  }

  final Map<String, List<Map<String, String>>> _groupReactionQueue = {};
  final Map<String, Timer> _groupReactionTimers = {};

  void queueGroupReaction(
      String groupId, String messageId, String emoji, bool remove) {
    final q = _groupReactionQueue[groupId] ??= <Map<String, String>>[];
    q.removeWhere((e) => e['e'] == messageId && e['c'] == emoji);
    q.add({'e': messageId, 'c': emoji, 'a': remove ? 'remove' : 'add'});
    if (q.length > 64) q.removeAt(0);
    if (_groupReactionTimers.containsKey(groupId)) return;
    _groupReactionTimers[groupId] =
        Timer(const Duration(milliseconds: kGroupReactionBatchMs), () {
      _groupReactionTimers.remove(groupId);
      unawaited(flushGroupReactions(groupId));
    });
  }

  void flushPendingGroupReactions() {
    if (_suspended) return;
    _flushQueuedGroupReactions();
  }

  void _flushQueuedGroupReactions() {
    for (final groupId in _groupReactionQueue.keys.toList()) {
      _groupReactionTimers.remove(groupId)?.cancel();
      unawaited(flushGroupReactions(groupId));
    }
  }

  void flushPendingDeposits() {
    if (_suspended) return;
    final sync = _storageSync;
    if (sync == null || !sync.durableIdentity) return;
    unawaited(sync.flushDeposits());
  }

  Future<bool> flushGroupReactions(String groupId) async {
    final q = _groupReactionQueue[groupId];
    if (q == null || q.isEmpty) return false;
    _groupReactionQueue[groupId] = <Map<String, String>>[];
    final service = _service;
    final identity = _identity;
    final appState = _ref.read(appStateProvider.notifier);
    final group = appState.groupById(groupId);
    if (service == null || identity == null || group == null) return false;
    final ek = _groups!.keysFor(group.id);
    final primary = q.last;
    final rest = q.sublist(0, q.length - 1);
    final emojiNotifier = _ref.read(liveCustomEmojiProvider.notifier);
    final emojiTags = <List<String>>[
      for (final it in q) ...emojiNotifier.emojiTagsForContent(it['c']!)
    ];
    final rumor = UnsignedEvent(
      pubkey: identity.pubkey,
      createdAt: DateTime.now().millisecondsSinceEpoch ~/ 1000,
      kind: EventKind.reaction,
      tags: [
        ['g', group.id],
        ['e', primary['e']!],
        ['k', '14'],
        if (primary['a'] == 'remove') ['action', 'remove'],
        ...emojiTags,
        if (rest.isNotEmpty) ['batch', jsonEncode(rest)],
      ],
      content: primary['c']!,
    );
    return service.publishGiftWrappedRumor(
      rumor: rumor,
      recipients: group.members,
      encryptTo: (pk) => ek.encryptionPubkeyFor(pk, identity.pubkey),
      onWrap: _archiveSentWrap,
    );
  }

  Future<bool> _anonLaneReaction(Message m, String emoji) async {
    final bot = _ref.read(botChatControllerProvider.notifier);
    if (bot.anon.identity == null) {
      showToast(tr(
          'Reactions are off on this anonymous Nymbot message: its anonymous key is gone, and a reaction from your nym would link the two.'));
      return false;
    }
    final appState = _ref.read(appStateProvider.notifier);
    final state = _ref.read(appStateProvider);
    final remove = (state.reactions[m.id] ?? const [])
        .any((r) => r.emoji == emoji && r.userReacted);
    appState.applyReaction(
      messageId: m.id,
      emoji: emoji,
      reactor: state.selfPubkey,
      removed: remove,
      reactorNym: state.selfNym,
    );
    return bot.publishAnonReaction(
      messageId: m.nymMessageId ?? m.id,
      emoji: emoji,
      remove: remove,
      own: m.isOwn,
      emojiTags: _ref
          .read(liveCustomEmojiProvider.notifier)
          .emojiTagsForContent(emoji, anon: true),
    );
  }

  bool anonLaneRecentsQuiet({String? messageId, ChatView? view}) {
    if (messageId != null && messageId.isNotEmpty) {
      final m = _ref.read(appStateProvider.notifier).messageById(messageId);
      if (m != null && m.anonLane) return true;
    }
    return view != null && _anonLaneTypingQuiet(view);
  }

  bool _anonLaneRef(String? messageId) =>
      messageId != null &&
      messageId.isNotEmpty &&
      (_ref.read(appStateProvider.notifier).messageById(messageId)?.anonLane ?? false);

  final Map<String, String> _composerQuotes = <String, String>{};

  bool anonLaneMessage(String? messageId) => _anonLaneRef(messageId);

  bool _botQuietRef(String? messageId) =>
      messageId != null &&
      messageId.isNotEmpty &&
      (_ref.read(appStateProvider.notifier).messageById(messageId)?.anonLane ?? true);

  String? scheduleLaneRefusal(
      String key, String? threadRoot, String? quoteSource,
      {bool composer = false}) {
    if (!key.startsWith('pm-') || !isVerifiedBot(key.substring(3))) return null;
    final bot = _ref.read(botChatControllerProvider.notifier);
    final noted =
        composer ? _composerQuotes[chatViewForKey(key)?.storageKey] : null;
    final quotes = <String?>{quoteSource, ?noted};
    return quotes.every((q) => bot.laneFor(threadRoot, q) == false)
        ? null
        : tr(kBotLaneLinkRefusal);
  }

  Future<String?> scheduledSendRefusal(String key, String text,
      {String? threadRoot, String? quoteSource, bool quiet = false}) async {
    final view = chatViewForKey(key);
    if (view == null || text.trim().isEmpty) {
      return tr(ChatNavStrings.noText);
    }
    if (view.kind == ViewKind.pm && isVerifiedBot(view.id)) {
      final lane = scheduleLaneRefusal(key, threadRoot, quoteSource);
      if (lane != null) return lane;
      final consent = quiet
          ? await AiConsent.instance.allowed()
          : await AiConsent.instance.ensure();
      if (!consent) return quiet ? '' : AiConsentStrings.offNotice;
    }
    if (view.kind == ViewKind.group) {
      final group = _ref.read(appStateProvider.notifier).groupById(view.id);
      if (group == null) return tr(ChatNavStrings.groupGone);
      final blocked =
          _ref.read(groupToolsProvider).sendBlockedReason(group.id, text.trim());
      if (blocked != null) return blocked;
    }
    return null;
  }


  void noteComposerQuote(ChatView view, String? messageId) {
    if (messageId == null || messageId.isEmpty) {
      _composerQuotes.remove(view.storageKey);
    } else {
      _composerQuotes[view.storageKey] = messageId;
    }
  }

  bool anonLaneEditRefused(String? messageId) {
    if (!_anonLaneRef(messageId)) return false;
    _emitSystemMessage(tr(
        'Editing is off in the anonymous Nymbot chat — an edit would be signed by your real key. Send a new message instead.'));
    return true;
  }

  bool anonLaneZapRefused(String? messageId) {
    if (!_anonLaneRef(messageId)) return false;
    showToast(tr(
        'Zaps are off on anonymous Nymbot messages: a zap is paid from your own wallet and would link the chat to you.'));
    return true;
  }

  bool _anonLaneTypingQuiet(ChatView view) {
    if (view.kind != ViewKind.pm) return false;
    if (anonSuppressSendTo(view.id)) return true;
    if (!isVerifiedBot(view.id)) return false;
    try {
      final at = _ref.read(activeThreadProvider);
      if (at != null && at.view == view && _anonLaneRef(at.rootId)) return true;
      if (_anonLaneRef(_composerQuotes[view.storageKey])) return true;
      final list = _ref.read(appStateProvider).messages[view.storageKey];
      if (list == null) return false;
      for (final m in list.reversed) {
        if (m.isSystemRow) continue;
        return m.anonLane;
      }
      return false;
    } catch (_) {
      return true;
    }
  }

  Future<bool> _sendPrivateReaction(
      String messageId, String emoji, String target, bool remove,
      {Message? row}) async {
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null) return false;
    if (anonSuppressSendTo(target)) return true;
    final appState = _ref.read(appStateProvider.notifier);
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    // NIP-30 declarations for a custom `:shortcode:` reaction, add and remove alike.
    final emojiTags =
        _ref.read(liveCustomEmojiProvider.notifier).emojiTagsForContent(emoji);

    // Group reaction: gift-wrap to all members with ['g', groupId].
    final view = _ref.read(appStateProvider).view;
    final rowGroup = row?.groupId;
    final groupId = rowGroup != null && rowGroup.isNotEmpty
        ? rowGroup
        : (row == null || row.isGroup) && view.kind == ViewKind.group
            ? view.id
            : null;
    if (groupId != null) {
      final group = appState.groupById(groupId);
      if (group == null) return false;
      queueGroupReaction(group.id, messageId, emoji, remove);
      return true;
    }

    // 1:1 reaction: gift-wrap to self and peer with ['p', target], ['k', '1059'].
    final rowPeer = row != null && row.isPM && !row.isGroup ? row.conversationPubkey : null;
    final peer = rowPeer != null && rowPeer.isNotEmpty
        ? rowPeer
        : view.kind == ViewKind.pm
            ? view.id
            : target;
    final rumor = UnsignedEvent(
      pubkey: identity.pubkey,
      createdAt: nowSec,
      kind: EventKind.reaction,
      tags: [
        ['e', messageId],
        ['p', target],
        ['k', '1059'],
        if (remove) ['action', 'remove'],
        ...emojiTags,
      ],
      content: emoji,
    );
    final sent = await service.publishGiftWrappedRumor(
      rumor: rumor,
      recipients: [identity.pubkey, peer],
      // Archive our copy and deposit the peer's so PM reactions restore from D1 on both sides.
      onWrap: _archiveSentWrap,
    );
    try {
      await _sendBitchatDmReaction(row ?? appState.messageById(messageId),
          peer, emoji, remove, service, identity);
    } catch (_) {}
    return sent;
  }

  bool _knownBitchatPeer(String peer, Message row) {
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    if (_pqRegistry.keyFor(peer, nowSec: nowSec, enabled: true) != null) {
      return false;
    }
    if (_bitchatUsers.contains(peer)) return true;
    if (row.isOwn || row.viaMesh) return false;
    if (_pqRegistry.isKnownNymchatClient(peer, nowSec: nowSec)) return false;
    return (row.bitchatMessageId?.isNotEmpty ?? false) ||
        (row.bitchatMid?.isNotEmpty ?? false);
  }

  Future<void> _sendBitchatDmReaction(Message? row, String peer, String emoji,
      bool remove, NostrService service, Identity identity) async {
    if (row == null) return;
    if (!identical(_service, service) || _identity?.pubkey != identity.pubkey) {
      return;
    }
    if (peer.isEmpty || peer == identity.pubkey) return;
    final tx = BitchatReactTx(_ref.read(keyValueStoreProvider), identity.pubkey);
    final entry = 'dm|${row.id}|$emoji';
    final has = tx.has(entry);
    if (remove != has ||
        !BitchatReact.isStrictReactionEmoji(emoji) ||
        !_knownBitchatPeer(peer, row)) {
      if (remove && has) await tx.note(entry, false);
      return;
    }
    final content = BitchatReact.encode(PmLogic.bitchatTargetId(row), emoji);
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final privkey = identity.privkey;
    if (privkey != null && !(service.signer?.isRemote ?? false)) {
      final encoded = bitchat.encodeBitchatMessage(content, identity.pubkey,
          recipientPubkey: peer);
      final rumor = UnsignedEvent(
        pubkey: identity.pubkey,
        createdAt: nowSec,
        kind: EventKind.dmRumor,
        tags: const [],
        content: encoded.content,
      );
      final wrap = await giftwrap.bitchatWrap(
          rumor: rumor, senderPrivkey: privkey, recipientPubkey: peer);
      if (!identical(_service, service) || _identity?.pubkey != identity.pubkey) {
        return;
      }
      service.publishDmQueued(wrap, tier: NostrService.rumorTier(rumor, 1));
    } else {
      final ok = await service.publishGiftWrappedRumor(
        rumor: UnsignedEvent(
          pubkey: identity.pubkey,
          createdAt: nowSec,
          kind: EventKind.dmRumor,
          tags: [
            ['p', peer],
          ],
          content: content,
        ),
        recipients: [peer],
      );
      if (!ok) return;
    }
    await tx.note(entry, !remove);
  }

  bool _takeBitchatDmReaction(GiftWrapUnwrapped u, AppStateNotifier appState,
      String self, String senderPubkey, bool blockedSender) {
    final rumor = u.rumor;
    if ((rumor['kind'] as num?)?.toInt() != EventKind.dmRumor) return false;
    final content = rumor['content'];
    if (content is! String) return false;
    final rx = BitchatReact.parse(content);
    if (rx == null) return false;
    if (senderPubkey.isEmpty || senderPubkey == self || blockedSender) {
      return true;
    }
    final scope = _ref.read(settingsProvider).acceptPMs;
    if (scope == 'disabled') return true;
    if (scope == 'friends' &&
        !_ref.read(appStateProvider).isFriend(senderPubkey)) {
      return true;
    }
    appState.takeBitchatReaction(
      id: 'dm:${u.wrapId.toUpperCase()}',
      pubkey: senderPubkey,
      createdAt: (rumor['created_at'] as num?)?.toInt() ?? 0,
      shortId: rx.shortId,
      emoji: rx.emoji,
      key: PmLogic.pmStorageKey(senderPubkey),
    );
    return true;
  }

  void _notifyBitchatReaction(String eventId, String reactor, Message target,
      String emoji, int createdAt, String key) {
    final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
    final pm = key.startsWith('pm-');
    _maybeNotifyReaction(
      messageId: target.id,
      reactorPubkey: reactor,
      targetAuthorPubkey: target.isOwn && self.isNotEmpty ? self : target.pubkey,
      emoji: emoji,
      tsSec: createdAt,
      eventId: eventId,
      stableId: true,
      route: pm ? key.substring(3) : reactor,
      sourceKey: key,
    );
  }

  bool _checkReactionRateLimit(String messageId, String emoji) {
    final key = '$messageId:$emoji';
    final now = DateTime.now().millisecondsSinceEpoch;
    const windowMs = 30000;
    const maxToggles = 3;
    final tracker =
        _reactionToggleTracker.putIfAbsent(key, _ReactionRateTracker.new);
    if (now < tracker.cooldownUntil) return false;
    tracker.timestamps.removeWhere((ts) => now - ts >= windowMs);
    if (tracker.timestamps.length >= maxToggles) {
      tracker.cooldownUntil = now + 60000; // 60s cooldown on breach
      return false;
    }
    tracker.timestamps.add(now);
    return true;
  }

  // Polls (kind 30078), channel-only.

  /// Creates a poll in the current geohash channel; null when not in a channel or unable to sign.
  Future<Poll?> publishPoll(String question, List<String> options,
      {ChatView? view}) async {
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null) return null;
    final target = view ?? _ref.read(appStateProvider).view;
    if (target.kind != ViewKind.channel) return null;
    if (isBluetoothMeshChannel(target.id)) {
      _emitSystemMessage(tr(ComposerStrings.pollMesh));
      return null;
    }
    final geohash = target.id;
    if (!await _pollBadgeReady(service, identity)) return null;

    final id8 = PollLogic.generatePollId8();
    final rumor = PollLogic.buildPollEvent(
      pubkey: identity.pubkey,
      nym: _wireNym(identity),
      geohash: geohash,
      question: question,
      options: options,
      pollId8: id8,
    );
    final signed = await _signPoll(service, rumor);
    if (signed == null) return null;

    final poll = Poll(
      id: signed.id,
      question: question,
      options: [
        for (var i = 0; i < options.length; i++)
          PollOption(index: i, text: options[i]),
      ],
      pubkey: identity.pubkey,
      nym: identity.nym,
      geohash: geohash,
      createdAt: signed.createdAt,
    );
    _ref.read(appStateProvider.notifier).upsertPoll(poll);
    return poll;
  }

  Future<bool> _pollBadgeReady(NostrService service, Identity identity) async {
    try {
      await _awaitAttestBadge().timeout(const Duration(seconds: 6));
    } catch (_) {}
    final live = _identity;
    return identical(_service, service) &&
        live != null &&
        _sendKeyHolds(identity, live, service);
  }

  Future<NostrEvent?> _signPoll(
      NostrService service, UnsignedEvent rumor) async {
    try {
      final signed = await service.publishPollEvent(rumor);
      return identical(_service, service) ? signed : null;
    } catch (_) {
      return null;
    }
  }

  final Set<String> _votesInFlight = <String>{};

  /// Casts our vote once; true if sent.
  Future<bool> votePoll(String pollId, int optionIndex) async {
    if (!_votesInFlight.add(pollId)) return false;
    try {
      return await _votePoll(pollId, optionIndex);
    } finally {
      _votesInFlight.remove(pollId);
    }
  }

  Future<bool> _votePoll(String pollId, int optionIndex) async {
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null) return false;
    final appState = _ref.read(appStateProvider.notifier);
    final poll = _ref.read(appStateProvider).polls[pollId];
    if (poll == null) return false;
    if (isBluetoothMeshChannel(poll.geohash)) return false;
    if (poll.votes.containsKey(identity.pubkey)) return false;
    if (!poll.options.any((o) => o.index == optionIndex)) return false;
    if (PollLogic.openForVotes(poll.createdAt) &&
        !await _pollBadgeReady(service, identity)) {
      return false;
    }

    final rumor = PollLogic.buildVoteEvent(
      pubkey: identity.pubkey,
      nym: _wireNym(identity),
      geohash: poll.geohash,
      pollId: pollId,
      pollCreatedAt: poll.createdAt,
      optionIndex: optionIndex,
    );
    if (rumor == null) {
      appState.markPollClosed(pollId);
      _emitSystemMessage(tr('This poll is closed.'));
      return false;
    }
    final signed = await _signPoll(service, rumor);
    if (signed == null) {
      _emitSystemMessage(tr('Not sent'));
      return false;
    }
    appState.applyLocalVote(pollId, optionIndex);
    return true;
  }

  // Profile save (kind 0).

  /// Publishes a kind-0; durable logins merge into the cached profile so unmanaged fields survive.
  Future<bool> saveProfile({
    String? name,
    String? about,
    String? picture,
    String? banner,
    String? lud16,
  }) async {
    final chosen =
        name == null ? null : normalizeNym(name, pubkey: _identity?.pubkey);
    final lookup = _ownProfileLookup;
    final pending = _identity;
    final unnamed = pending != null &&
        pending.loginMethod != null &&
        (chosen == null || chosen.isEmpty);
    if (unnamed && _wireNym(pending).isEmpty) {
      if (lookup != null) {
        await lookup
            .then((_) {}, onError: (_) {})
            .timeout(const Duration(seconds: 8), onTimeout: () {});
        if (!identical(_identity, pending)) return false;
      }
      if (_wireNym(pending).isEmpty && !_ownProfileKnown(pending.pubkey)) {
        _holdProfileSave(pending.pubkey, about, picture, banner, lud16);
        return true;
      }
    }
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null) return false;

    final ownsRealProfile =
        identity.loginMethod != null || isVerifiedDeveloper(identity.pubkey);
    final Map<String, dynamic> profile;
    if (ownsRealProfile) {
      // A null param leaves a field untouched; an empty string clears it.
      profile = Map<String, dynamic>.of(_cachedKind0Profile ?? const {});
      if (chosen != null && chosen.isNotEmpty) {
        profile['name'] = chosen;
        profile['display_name'] = chosen;
      } else {
        final tail = '#${identity.pubkey.substring(60).toLowerCase()}';
        for (final key in const ['name', 'display_name', 'username']) {
          final value = profile[key];
          if (value is String && value.toLowerCase().endsWith(tail)) {
            profile[key] = value.substring(0, value.length - tail.length);
          }
        }
      }
      if (about != null) profile['about'] = about;
      if (picture != null) {
        picture.isNotEmpty
            ? profile['picture'] = picture
            : profile.remove('picture');
      }
      if (banner != null) {
        banner.isNotEmpty
            ? profile['banner'] = banner
            : profile.remove('banner');
      }
      if (lud16 != null) {
        lud16.isNotEmpty ? profile['lud16'] = lud16 : profile.remove('lud16');
      }
      // Later saves merge against the latest state.
      _cachedKind0Profile = Map<String, dynamic>.of(profile);
    } else {
      // Ephemeral mode publishes only the passed fields.
      profile = <String, dynamic>{};
      if (chosen != null && chosen.isNotEmpty) {
        profile['name'] = chosen;
        profile['display_name'] = chosen;
      }
      if (about != null) profile['about'] = about;
      if (picture != null && picture.isNotEmpty) profile['picture'] = picture;
      if (banner != null && banner.isNotEmpty) profile['banner'] = banner;
      if (lud16 != null && lud16.isNotEmpty) profile['lud16'] = lud16;
    }

    final signed = await service.publishProfile(jsonEncode(profile));
    if (signed == null) return false;
    if (lud16 != null) setOwnLightningAddress(lud16);
    // Keep the kind-0 cache in step with what was published.
    _adoptSelfKind0(signed);

    if (chosen != null && chosen.isNotEmpty) {
      identity.nym = getNymFromPubkey(chosen, identity.pubkey);
      // Persist the chosen nick: `nym_custom_nick` enables the D1 mirror, the auto-ephemeral nick survives relaunch.
      final kv = _ref.read(keyValueStoreProvider);
      kv.setString(StorageKeys.customNick, chosen);
      if (identity.loginMethod == null) {
        kv.setString(StorageKeys.autoEphemeralNick, chosen);
      }
    }
    final appState = _ref.read(appStateProvider.notifier);
    appState.setIdentity(identity.pubkey, identity.nym);
    appState.ingestEvent(signed); // routes kind-0 → _ingestProfile
    // Refresh the instant-restore cache with the new name/avatar.
    _syncSelfNymFromProfile();

    // Mirror to D1; the recorded id makes the relay echo a no-op.
    _mirrorOwnProfileToD1(signed);
    return true;
  }

  /// Resolves [pubkeys] D1-first, then falls back to relays for any D1 lacked; best-effort.
  Future<void> resolveProfiles(List<String> pubkeys) async {
    if (pubkeys.isEmpty) return;
    final service = _service;
    final appState = _ref.read(appStateProvider.notifier);
    final sync = _storageSync;
    final refetch = <String, int>{
      for (final pk in pubkeys)
        if (_kind0Refetch.containsKey(pk)) pk: _kind0Refetch.remove(pk)!,
    };
    var missing = pubkeys;
    if (sync != null) {
      try {
        final found = await sync.profileGet(pubkeys);
        assert(() {
          final withPics = found.values
              .where((ev) =>
                  ev.isNotEmpty &&
                  (ev['content']?.toString() ?? '').contains('"picture"'))
              .length;
          debugPrint('[avatar-pop] resolve req=${pubkeys.length} '
              'd1Found=${found.length} d1WithPicture=$withPics');
          return true;
        }());
        if (found.isNotEmpty) {
          final profiles = await verifiedRows(
              found.values.where((ev) => ev.isNotEmpty), _verifyArchived);
          // One emit for the whole D1 batch.
          appState.runBatched(() {
            for (final parsed in profiles) {
              try {
                appState.ingestEvent(parsed);
                // Cache the full self kind-0 here too, or the next save drops unmanaged fields.
                if (parsed.kind == EventKind.profile &&
                    parsed.pubkey == _identity?.pubkey) {
                  _adoptSelfKind0(parsed);
                }
              } catch (_) {}
            }
          });
          // Relay-fallback for anyone without a resolved avatar, not just D1 misses; re-read after the batched ingest.
          final users = _ref.read(appStateProvider).users;
          missing = pubkeys.where((pk) {
            final low = pk.toLowerCase();
            if (!found.containsKey(low)) return true; // D1 miss
            final u = users[low] ?? users[pk];
            final asked = refetch[pk];
            if (asked != null && (u?.profile?.kind0Ts ?? 0) <= asked) {
              return true;
            }
            final pic = u?.profile?.picture;
            // D1/cache had no avatar, or no display name.
            if (pic == null || pic.isEmpty) return true;
            return isPlaceholderNym(u?.nym) &&
                !_ref.read(appStateProvider).hasKind0(low);
          }).toList();
        }
      } catch (_) {
        // Fall through to relays.
      }
    }
    if (missing.isEmpty) return;
    final own = _identity?.pubkey;
    final asksOwn = own != null && missing.contains(own);
    final fetched = service?.fetchProfiles(missing,
        everyRelay: asksOwn ? const Duration(seconds: 4) : null);
    if (fetched == null || !asksOwn) return;
    unawaited(fetched.then((seen) {
      if (seen != null &&
          !seen.contains(own) &&
          _identity?.pubkey == own &&
          _cachedKind0Profile == null) {
        _ownProfileMiss = own;
      }
      _releaseProfileSave();
    }));
  }

  // Channel management; persists to KV list sets.

  /// Switches to [channel] (adding it if unknown), persists joined channels, and subscribes its typing feed.
  void switchChannel(String channel, {String geohash = ''}) {
    final appState = _ref.read(appStateProvider.notifier);
    appState.switchChannel(channel, geohash: geohash);
    _persistJoinedChannels();
    _subscribeActiveChannelTyping();
    // Connect the closest geo relays for a geohash channel.
    final gh = geohash.isNotEmpty ? geohash : channel;
    final previous = _mainGeohash;
    _mainGeohash = isChannelGeohash(gh) ? gh : '';
    _syncGeoChannels();
    final released =
        previous.isNotEmpty && previous != _mainGeohash && _pruneGeoRelays();
    if (isChannelGeohash(gh)) {
      unawaited(_service?.connectGeoRelaysForGeohash(gh) ?? Future.value());
    } else if (released && (_service?.lowDataMode ?? false)) {
      _service?.applyGeoRelays();
    }
  }

  String _mainGeohash = '';
  final Set<String> _columnGeohashes = <String>{};

  void _syncGeoChannels() {
    final svc = _service;
    if (svc == null) return;
    final appState = _ref.read(appStateProvider.notifier);
    final state = _ref.read(appStateProvider);
    final view = state.view;
    svc.setGeoChannels(<String>{
      if (view.kind == ViewKind.channel && isChannelGeohash(view.id))
        view.id.toLowerCase(),
      if (_mainGeohash.isNotEmpty) _mainGeohash.toLowerCase(),
      for (final g in _columnGeohashes) g.toLowerCase(),
      for (final c in state.channels)
        if (c.isGeohash &&
            isChannelGeohash(c.key) &&
            !appState.isDiscoveredChannel(c.key))
          c.key,
    });
    _syncChannelScope();
    _syncSidebarTyping();
  }

  void _syncChannelScope() {
    final svc = _service;
    if (svc == null) return;
    final appState = _ref.read(appStateProvider.notifier);
    final state = _ref.read(appStateProvider);
    final view = state.view;
    bool scoped(String key) =>
        key.isNotEmpty &&
        !isBluetoothMeshChannel(key) &&
        !state.blockedChannels.contains(key.toLowerCase());
    svc.setScopedChannels(<String>{
      kDefaultChannel,
      if (view.kind == ViewKind.channel && scoped(view.id)) view.id,
      if (_mainGeohash.isNotEmpty) _mainGeohash,
      for (final g in _columnGeohashes) g,
      for (final c in state.channels)
        if (scoped(c.key) && !appState.isDiscoveredChannel(c.key)) c.key,
      for (final k in state.pinnedChannels)
        if (scoped(k)) k,
    });
  }

  ProviderSubscription<bool>? _sidebarTypingScopeSub;

  void _syncSidebarTyping() {
    _sidebarTypingScopeSub ??= _ref.listen<bool>(
      settingsProvider.select((s) =>
          _indicatorScopeAllows(s.typingIndicatorsScope, 'channel') &&
          !s.groupChatPMOnlyMode &&
          !s.lowDataMode),
      (_, _) => _syncSidebarTyping(),
    );
    final settings = _ref.read(settingsProvider);
    _service?.subscribeSidebarTyping(
        _indicatorScopeAllows(settings.typingIndicatorsScope, 'channel') &&
            !settings.groupChatPMOnlyMode &&
            !settings.lowDataMode);
  }

  bool _pruneGeoRelays() {
    final svc = _service;
    if (svc == null) return false;
    final view = _ref.read(appStateProvider).view;
    final open = <String>{
      if (_mainGeohash.isNotEmpty) _mainGeohash,
      if (view.kind == ViewKind.channel && isChannelGeohash(view.id)) view.id,
      ..._columnGeohashes,
    };
    final keep = <String>{
      for (final g in open)
        for (final r in svc.closestGeoRelays(g)) r.url,
    };
    final before = svc.currentGeoRelays.length;
    svc.currentGeoRelays.removeWhere((u) => !keep.contains(u));
    return svc.currentGeoRelays.length != before;
  }

  void _onLowDataModeChanged(bool enabled) {
    final svc = _service;
    if (svc == null) return;
    if (enabled) _pruneGeoRelays();
    unawaited(svc.setLowDataMode(enabled));
    if (enabled) _onConnectionChanged(svc.pool.connectedCount);
  }

  ChannelEntry addChannel(String channel, {String geohash = ''}) {
    final app = _ref.read(appStateProvider.notifier);
    final entry = app.addChannel(channel, geohash: geohash);
    app.noteChannelJoined(entry.key);
    _persistJoinedChannels();
    return entry;
  }

  void _dropHiddenDiscoveredChannels() {
    final dropped =
        _ref.read(appStateProvider.notifier).dropHiddenDiscoveredChannels();
    if (dropped.isNotEmpty) _persistJoinedChannels();
  }

  /// Opens a column without switching views: register, restore history, connect geo relays; typing only if focused.
  void subscribeChannelColumn(String channel, {String geohash = ''}) {
    addChannel(channel, geohash: geohash);
    final key = geohash.isNotEmpty ? geohash : channel;
    // D1 archive restore; throttled, idempotent, no-op pre-boot.
    unawaited(_backfillChannelArchive(key));
    if (isChannelGeohash(key)) {
      _columnGeohashes.add(key);
      _syncGeoChannels();
      unawaited(_service?.connectGeoRelaysForGeohash(key) ?? Future.value());
    }
    final view = _ref.read(appStateProvider).view;
    if (view.kind == ViewKind.channel &&
        view.id.toLowerCase() == key.toLowerCase()) {
      _subscribeActiveChannelTyping();
    }
  }

  /// Removes [key] (not `#nymchat`) and persists.
  bool removeChannel(String key) => _removeChannel(key) != null;

  Future<bool>? _removeChannel(String key) {
    final ok = _ref.read(appStateProvider.notifier).removeChannel(key);
    if (!ok) return null;
    _persistJoinedChannels();
    return _forgetMeshGroup(key);
  }

  MeshBridge? get _liveMeshBridge => _ref.exists(meshControllerProvider)
      ? _ref.read(meshControllerProvider.notifier).bridge
      : null;

  SealedKeyValue _meshGroupStore() => SealedKeyValue(
      _ref.read(keyValueStoreProvider),
      blocked: () => PanicWipe.inProgress);

  Future<bool> _forgetMeshGroup(String key) async {
    final name = key.toLowerCase();
    if (isBluetoothMeshChannel(name)) return false;
    try {
      final bridge = _liveMeshBridge;
      if (bridge != null) return bridge.forgetGroup(name);
      return await editStoredMeshGroups(_meshGroupStore(), name, add: false);
    } catch (_) {
      return false;
    }
  }

  Future<void> _rememberMeshGroup(String key) async {
    final name = key.toLowerCase();
    try {
      final bridge = _liveMeshBridge;
      if (bridge != null) {
        bridge.registerChannel('#$name');
        return;
      }
      await editStoredMeshGroups(_meshGroupStore(), name, add: true);
    } catch (_) {}
  }

  bool unfavoriteChannel(String key) {
    final nav = _ref.read(chatNavProvider);
    final pk = pinKey('channel', key);
    if (pk.isEmpty || !nav.isChatPinned(pk)) return false;
    nav.togglePin(pk);
    return true;
  }

  bool togglePin(String key) {
    final nav = _ref.read(chatNavProvider);
    final pk = pinKey('channel', key);
    if (pk.isEmpty) return false;
    nav.togglePin(pk);
    _syncChannelScope();
    return nav.isChatPinned(pk);
  }

  void applyPinnedChannels(List<String> channels, bool persist) {
    final appState = _ref.read(appStateProvider);
    final before = appState.pinnedChannels.toList().join('\n');
    _ref.read(appStateProvider.notifier).hydrateChannelState(
          pinned: channels.toSet(),
          replace: true,
        );
    if (before == channels.join('\n')) return;
    _persistSet(StorageKeys.pinnedChannels, channels.toSet(), save: false);
    if (persist) syncSettings();
  }

  bool hideChannel(String key) {
    if (!_privacyFitsWith('hiddenChannels', key)) return false;
    final ok = _ref.read(appStateProvider.notifier).hideChannel(key);
    _persistSet(
        StorageKeys.hiddenChannels, _ref.read(appStateProvider).hiddenChannels);
    return ok;
  }

  /// Un-hides [key] and persists; use this rather than [AppStateNotifier.unhideChannel] so it survives relaunch.
  void unhideChannel(String key) {
    _ref.read(appStateProvider.notifier).unhideChannel(key);
    _persistSet(
        StorageKeys.hiddenChannels, _ref.read(appStateProvider).hiddenChannels);
  }

  /// Blocks [key] (not `#nymchat`) and persists.
  bool blockChannel(String key) {
    if (!_privacyFitsWith('blockedChannels', key)) return false;
    final ok = _ref.read(appStateProvider.notifier).blockChannel(key);
    if (ok) {
      _persistSet(StorageKeys.blockedChannels,
          _ref.read(appStateProvider).blockedChannels);
      _persistJoinedChannels();
      _dropFolderRef(pinKey('channel', key));
    }
    return ok;
  }

  void deletePm(String pubkey) {
    final app = _ref.read(appStateProvider.notifier);
    final me = _ref.read(appStateProvider).selfPubkey;
    final view = _ref.read(appStateProvider).view;
    final wasOpen = !app.columnsShown &&
        view.kind == ViewKind.pm &&
        view.id == pubkey;
    final ref = pinKey('dm', pubkey);
    final folders = _ref.read(sidebarFoldersProvider);
    final folder = folders.ready ? folderOfState(folders.state, ref) : '';
    final was = app.closePM(pubkey);
    _dropFolderRef(ref);
    if (wasOpen) switchChannel(kDefaultChannel);
    if (was == null) {
      showToast(tr('PM conversation deleted'));
      return;
    }
    showUndoToast(tr('PM conversation deleted'), () {
      if (_ref.read(appStateProvider).selfPubkey != me) return;
      app.undeletePM(was);
      _markDirty(PmLogic.pmStorageKey(pubkey));
      if (folder.isNotEmpty && folders.state.folders.containsKey(folder)) {
        folders.commit(
            folderAdd(folders.state, folder, [ref], folders.nowMs).state);
      }
      if (wasOpen && !app.columnsShown) app.switchView(ChatView.pm(pubkey));
    });
  }

  void _dropFolderRef(String ref) {
    if (ref.isEmpty) return;
    try {
      _ref.read(sidebarFoldersProvider).dropRef(ref);
    } catch (_) {}
  }

  void dropFolderRefForChat(String kind, String id) =>
      _dropFolderRef(pinKey(kind, id));

  void _persistJoinedChannels() {
    _syncGeoChannels();
    final kv = _ref.read(keyValueStoreProvider);
    final channels = [
      for (final c in _ref.read(appStateProvider).channels)
        if (!isBluetoothMeshChannel(c.key)) c,
    ];
    if (kv.getBool(StorageKeys.meshSplitSkipGeo) &&
        channels.any((c) => c.key == kLegacyMeshChannel)) {
      unawaited(kv.remove(StorageKeys.meshSplitSkipGeo));
    }
    final keys = jsonEncode(channels.map((c) => c.key).toList());
    final changed = kv.getString(StorageKeys.userJoinedChannels) != keys;
    kv.setString(StorageKeys.userJoinedChannels, keys);
    final snapshot = channels.map((c) => c.toJson()).toList();
    kv.setString(StorageKeys.userChannels, jsonEncode(snapshot));
    if (changed) _syncedListChanged();
  }

  void _persistSet(String key, Set<String> values, {bool save = true}) {
    final kv = _ref.read(keyValueStoreProvider);
    final next = jsonEncode(values.toList());
    final changed = kv.getString(key) != next;
    kv.setString(key, next);
    if (changed && save) _syncedListChanged();
  }

  void _syncedListChanged() => syncSettings(delay: prefSyncDebounce);

  bool _privacyOversizeNoticed = false;

  /// Applies a synced `channelLastRead` map with a monotonic max per key.
  void _applyChannelLastRead(dynamic raw) {
    if (raw is! Map) return;
    final appState = _ref.read(appStateProvider.notifier);
    final self = _identity?.pubkey ?? '';
    raw.forEach((k, v) {
      final ts = v is num ? v.toInt() : int.tryParse('$v');
      if (ts != null && ts > 0) {
        try {
          appState.markChannelRead(PmLogic.readMarkFromWire('$k', self), ts);
        } catch (_) {}
      }
    });
  }

  /// Merges synced favorite GIFs: dedup by url, local first, capped at 100; entries must be `{url, title}`.
  void _replaceFavoriteGifs(KeyValueStore kv, List<dynamic> remote) {
    try {
      final out = <Map<String, dynamic>>[];
      final seen = <String>{};
      for (final g in remote) {
        if (g is! Map || g['url'] is! String) continue;
        final url = g['url'] as String;
        if (url.isEmpty || !seen.add(url)) continue;
        out.add({'url': url, 'title': g['title'] is String ? g['title'] : ''});
        if (out.length >= 100) break;
      }
      kv.setString(StorageKeys.favoriteGifs, jsonEncode(out));
    } catch (_) {}
  }

  void _mergeFavoriteGifs(KeyValueStore kv, List<dynamic> remote) {
    try {
      final out = <Map<String, dynamic>>[];
      final seen = <String>{};
      void add(dynamic g) {
        if (g is! Map || g['url'] is! String) return;
        final url = g['url'] as String;
        if (url.isEmpty || !seen.add(url)) return;
        out.add({'url': url, 'title': g['title'] is String ? g['title'] : ''});
      }

      final localRaw = kv.getString(StorageKeys.favoriteGifs);
      if (localRaw != null && localRaw.isNotEmpty) {
        final decoded = jsonDecode(localRaw);
        if (decoded is List) {
          for (final g in decoded) {
            add(g);
          }
        }
      }
      for (final g in remote) {
        add(g);
      }
      final capped = out.length > 100 ? out.sublist(0, 100) : out;
      kv.setString(StorageKeys.favoriteGifs, jsonEncode(capped));
    } catch (_) {}
  }

  /// Merges synced recent emojis: remote first, deduped, capped at 24.
  void _mergeRecentEmojis(KeyValueStore kv, List<dynamic> remote,
      {bool older = false}) {
    try {
      final out = <String>[];
      final seen = <String>{};
      void addRemote() {
        for (final e in remote) {
          if (e is String && e.isNotEmpty && seen.add(e)) out.add(e);
        }
      }

      if (!older) addRemote();
      final localRaw = kv.getString(StorageKeys.recentEmojis);
      if (localRaw != null && localRaw.isNotEmpty) {
        final decoded = jsonDecode(localRaw);
        if (decoded is List) {
          for (final e in decoded) {
            if (e is String && e.isNotEmpty && seen.add(e)) out.add(e);
          }
        }
      }
      if (older) addRemote();
      final capped = out.length > 24 ? out.sublist(0, 24) : out;
      kv.setString(StorageKeys.recentEmojis, jsonEncode(capped));
      _ref.read(recentEmojisProvider.notifier).replaceAll(capped);
    } catch (_) {}
  }

  /// Reads a persisted JSON string-array set; empty if missing or malformed.
  Set<String> _readSet(String key) {
    final raw = _ref.read(keyValueStoreProvider).getString(key);
    if (raw == null || raw.isEmpty) return <String>{};
    try {
      final decoded = jsonDecode(raw);
      if (decoded is List) {
        return decoded.map((e) => e.toString()).toSet();
      }
    } catch (_) {}
    return <String>{};
  }

  void _wireAutoMute(AppStateNotifier appState) {
    appState.hydrateAutoMuted(_readAutoMuted());
    appState.onAutoMuted = (_, _) {
      _persistAutoMuted();
      _botThinkingRefreshForFilters();
    };
  }

  @visibleForTesting
  void wireAutoMuteForTest() =>
      _wireAutoMute(_ref.read(appStateProvider.notifier));

  Map<String, int> _readAutoMuted() {
    final raw =
        _ref.read(keyValueStoreProvider).getString(StorageKeys.autoMuted);
    if (raw == null || raw.isEmpty) return <String, int>{};
    try {
      final decoded = jsonDecode(raw);
      if (decoded is Map) {
        final out = <String, int>{};
        decoded.forEach((k, v) {
          if (k is String && v is num) out[k] = v.toInt();
        });
        return out;
      }
    } catch (_) {}
    return <String, int>{};
  }

  void _persistAutoMuted() {
    final now = DateTime.now().millisecondsSinceEpoch;
    final live = <String, int>{};
    _ref.read(appStateProvider).autoMutedUsers.forEach((k, v) {
      if (v > now) live[k] = v;
    });
    _ref
        .read(keyValueStoreProvider)
        .setString(StorageKeys.autoMuted, jsonEncode(live));
  }

  /// Hydrates friends, blocked users and blocked keywords from KV at boot.
  void _hydrateSocialState(AppStateNotifier appState) {
    appState.hydrateSocialState(
      friends: _readSet(StorageKeys.friends),
      blockedUsers: _readSet(StorageKeys.blocked),
      blockedKeywords: _readSet(StorageKeys.blockedKeywords),
      // Restore channel preferences too, or they revert on relaunch.
      pinnedChannels: _readSet(StorageKeys.pinnedChannels),
      hiddenChannels: _readSet(StorageKeys.hiddenChannels),
      blockedChannels: _readSet(StorageKeys.blockedChannels),
    );
    try {
      _ref.read(blockedEmojiPacksProvider.notifier).reload();
    } catch (_) {}
  }

  /// Persists closed PMs and close times so stale backlog can't re-open them after relaunch.
  void _persistClosedPMs() {
    final appState = _ref.read(appStateProvider.notifier);
    final was = _readSet(StorageKeys.closedPms);
    final opened = was.difference(appState.closedPMs);
    for (final pk in appState.closedPMs.difference(was)) {
      unawaited(_ref.read(viewedChatsProvider).remove('pm-$pk'));
      _markDirty(PmLogic.pmStorageKey(pk));
    }
    final quiet = opened.isNotEmpty &&
        appState.closedPMs.difference(was).isEmpty &&
        opened.every(appState.quietReopened);
    _persistSet(StorageKeys.closedPms, appState.closedPMs, save: !quiet);
    final kv = _ref.read(keyValueStoreProvider);
    kv.setString(StorageKeys.closedPmTimes, jsonEncode(appState.closedPmTimes));
    kv.setString(
        StorageKeys.pmQuietReopens, jsonEncode(appState.pmQuietReopens));
  }

  /// Hydrates closed PMs and close times from KV at boot.
  void _hydrateClosedPMs(AppStateNotifier appState) {
    final closed = _readSet(StorageKeys.closedPms);
    final times = <String, int>{};
    final raw =
        _ref.read(keyValueStoreProvider).getString(StorageKeys.closedPmTimes);
    if (raw != null && raw.isNotEmpty) {
      try {
        final decoded = jsonDecode(raw);
        if (decoded is Map) {
          decoded.forEach((k, v) {
            final t = v is num ? v.toInt() : int.tryParse('$v');
            if (t != null) times['$k'] = t;
          });
        }
      } catch (_) {}
    }
    final stamps = _decodeTimes(
        _ref.read(keyValueStoreProvider).getString(StorageKeys.pmQuietReopens));
    if (stamps.isNotEmpty) appState.hydratePmQuietReopens(stamps);
    appState.hydrateClosedPMs(closed, times);
  }

  /// Merges KV left groups and leave times into the live store (boot and post-sync).
  void _hydrateLeftGroups(AppStateNotifier appState) {
    final ids = _decodeIdSet(_leftGroupCache[StorageKeys.leftGroups]);
    final times = _decodeTimes(_leftGroupCache[StorageKeys.leftGroupTimes]);
    if (ids.isNotEmpty || times.isNotEmpty) {
      appState.mergeLeftGroups(ids, times);
    }
  }

  final Map<String, String> _leftGroupCache = <String, String>{};
  bool _leftGroupsLoaded = false;
  bool _leftGroupsLocked = false;
  bool _leftGroupsRetrying = false;

  static Set<String> _decodeIdSet(String? raw) {
    if (raw == null || raw.isEmpty) return <String>{};
    try {
      final decoded = jsonDecode(raw);
      if (decoded is List) return decoded.map((e) => e.toString()).toSet();
    } catch (_) {}
    return <String>{};
  }

  static Map<String, int> _decodeTimes(String? raw) {
    final times = <String, int>{};
    if (raw == null || raw.isEmpty) return times;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is Map) {
        decoded.forEach((k, v) {
          final t = v is num ? v.toInt() : int.tryParse('$v');
          if (t != null) times['$k'] = t;
        });
      }
    } catch (_) {}
    return times;
  }

  Future<bool> _readLeftGroupStore() async {
    final store = _groupStoreFor(_ref.read(keyValueStoreProvider));
    final ids = await store.readDetailed(StorageKeys.leftGroups);
    final times = await store.readDetailed(StorageKeys.leftGroupTimes);
    if (ids.locked || times.locked) return false;
    _leftGroupCache.remove(StorageKeys.leftGroups);
    _leftGroupCache.remove(StorageKeys.leftGroupTimes);
    final idsValue = ids.value;
    final timesValue = times.value;
    if (idsValue != null && idsValue.isNotEmpty) {
      _leftGroupCache[StorageKeys.leftGroups] = idsValue;
    }
    if (timesValue != null && timesValue.isNotEmpty) {
      _leftGroupCache[StorageKeys.leftGroupTimes] = timesValue;
    }
    return true;
  }

  Future<void> _loadLeftGroupStore() async {
    _leftGroupCache.clear();
    try {
      _leftGroupsLocked = !await _readLeftGroupStore();
    } catch (_) {
      _leftGroupsLocked = true;
    }
    _leftGroupsLoaded = true;
  }

  Future<void> _retryLockedLeftGroups() async {
    if (_leftGroupsRetrying || !_leftGroupsLocked) return;
    _leftGroupsRetrying = true;
    try {
      final live = Map<String, String>.of(_leftGroupCache);
      if (!await _readLeftGroupStore()) return;
      final appState = _ref.read(appStateProvider.notifier);
      _hydrateLeftGroups(appState);
      final liveIds = _decodeIdSet(live[StorageKeys.leftGroups]);
      final liveTimes = _decodeTimes(live[StorageKeys.leftGroupTimes]);
      if (liveIds.isNotEmpty || liveTimes.isNotEmpty) {
        appState.mergeLeftGroups(liveIds, liveTimes);
      }
      _leftGroupsLocked = false;
      _persistLeftGroups();
    } catch (_) {
    } finally {
      _leftGroupsRetrying = false;
    }
  }

  void _writeLeftGroupValue(String key, String value) {
    _leftGroupCache[key] = value;
    if (!_leftGroupsLoaded) return;
    if (_leftGroupsLocked) {
      unawaited(_retryLockedLeftGroups());
      return;
    }
    _groupStoreFor(_ref.read(keyValueStoreProvider)).write(key, value);
  }

  /// Persists left-group state, which feeds the outbound settings payload and the boot resurrection guard.
  void _persistLeftGroups() {
    final appState = _ref.read(appStateProvider.notifier);
    _writeLeftGroupValue(
        StorageKeys.leftGroups, jsonEncode(appState.leftGroups.toList()));
    _writeLeftGroupValue(
        StorageKeys.leftGroupTimes, jsonEncode(appState.leftGroupTimes));
  }

  /// Persists the group store (with device-local extras) and ephemeral keys so an offline launch still works.
  void _persistGroupStore() {
    final identity = _identity;
    if (identity == null || _retired) return;
    final kv = _ref.read(keyValueStoreProvider);
    try {
      final st = _ref.read(appStateProvider);
      final data = <String, dynamic>{};
      for (final g in st.groups) {
        data[g.id] = _serializeGroupForLocal(g, st);
      }
      _groupStoreFor(kv).write(
          StorageKeys.groupStoreFor(identity.pubkey), jsonEncode(data));
    } catch (_) {}
    try {
      final groups = _groups;
      if (groups != null) {
        // Ephemeral secret keys go in the platform keystore, not plaintext SharedPreferences.
        unawaited(SecureStore().set('nym_ephemeral_keys_${identity.pubkey}',
            jsonEncode(groups.ephemeralKeysForStore())));
        // Drop the legacy plaintext copy.
        if (kv.getString('nym_ephemeral_keys_${identity.pubkey}') != null) {
          kv.remove('nym_ephemeral_keys_${identity.pubkey}');
        }
      }
    } catch (_) {}
  }

  SealedKeyValue? _sealedGroupStore;

  SealedKeyValue _groupStoreFor(KeyValueStore kv) {
    final existing = _sealedGroupStore;
    if (existing != null && identical(existing.kv, kv)) return existing;
    return _sealedGroupStore =
        SealedKeyValue(kv, blocked: () => PanicWipe.inProgress);
  }

  /// Restores the group store and ephemeral keys at boot through the same additive apply as the D1 restore.
  Future<void> _hydrateGroupStore() async {
    if (_identity == null) return;
    try {
      await _hydrateGroupStoreRun();
    } finally {
      _noteConvRestore('groups');
    }
  }

  Future<void> _hydrateGroupStoreRun() async {
    final identity = _identity;
    if (identity == null) return;
    final kv = _ref.read(keyValueStoreProvider);
    final appState = _ref.read(appStateProvider.notifier);
    var held = false;
    try {
      final raw = await _groupStoreFor(kv)
          .read(StorageKeys.groupStoreFor(identity.pubkey));
      if (raw != null && raw.isNotEmpty) {
        final decoded = jsonDecode(raw);
        if (decoded is Map) {
          decoded.forEach((gid, data) {
            if (data is Map) {
              if (data.containsKey('syncHold')) held = true;
              try {
                appState.applyGroupConversationSync(
                    '$gid', data.cast<String, dynamic>());
              } catch (_) {
                // Skip a malformed group entry.
              }
            }
          });
        }
      }
    } catch (_) {}
    if (held) {
      _persistGroupStore();
      if (_settingsHydrated && _storageSync != null) {
        syncSettings();
      } else {
        unawaited(kv.setString(_groupUploadOwedKey(identity.pubkey), '1'));
      }
    }
    try {
      final groups = _groups;
      if (groups == null) return;
      // Keystore first, then the legacy plaintext blob, which migrates on the next persist.
      String? raw;
      try {
        raw = await SecureStore().get('nym_ephemeral_keys_${identity.pubkey}');
      } catch (_) {}
      raw ??= kv.getString('nym_ephemeral_keys_${identity.pubkey}');
      if (raw != null && raw.isNotEmpty) {
        final decoded = jsonDecode(raw);
        if (decoded is Map) {
          decoded.forEach((gid, entry) {
            if (entry is Map) {
              try {
                final e = Map<String, dynamic>.of(entry.cast<String, dynamic>());
                groups.restoreSettle('$gid', e.remove('settle'));
                groups.mergeEphemeralKeys('$gid', e);
                _invitedSeen('$gid');
              } catch (_) {
                // Skip a malformed key entry.
              }
            }
          });
          _applyEphemeralKeys();
        }
      }
    } catch (_) {}
  }

  /// After a group key rotation: persist, re-REQ the ephemeral sub, and schedule the cross-device key sync.
  void _afterSelfKeyRotation() {
    _persistGroupStore();
    _refreshEphemeralSubscriptions();
    syncSettings();
  }

  /// Persists the read watermark so a relaunch backfill isn't counted as unread.
  void _persistChannelLastRead() {
    _ref.read(keyValueStoreProvider).setString(
          StorageKeys.channelLastRead,
          jsonEncode(StorageGuard.bounded(
            _ref.read(appStateProvider.notifier).channelLastRead,
            _readMarkOpen(),
            nowMs: DateTime.now().millisecondsSinceEpoch,
          )),
        );
  }

  bool Function(String key) _readMarkOpen() {
    final st = _ref.read(appStateProvider);
    final open = <String>{
      for (final c in st.channels) ...[c.channel, c.geohash],
      for (final p in st.pmConversations) p.pubkey,
      for (final g in st.groups) g.id,
    }..remove('');
    final prefix = RegExp(r'^(#|pm[-:]|group[-:]|g:)');
    final restoring = _convRestore != null;
    return (k) =>
        open.contains(k) ||
        open.contains(k.replaceFirst(prefix, '')) ||
        (restoring && (k.startsWith('pm-') || k.startsWith('group-')));
  }

  Set<String>? _convRestore;

  void _awaitConvRestore() => _convRestore = <String>{};

  void _noteConvRestore(String part) {
    final parts = _convRestore;
    if (parts == null) return;
    parts.add(part);
    final archive =
        _storageSync?.durableIdentity ?? (_identity?.loginMethod != null);
    if (parts.contains('cache') &&
        parts.contains('groups') &&
        (parts.contains('d1') || !archive)) {
      _convRestore = null;
    }
  }

  @visibleForTesting
  void awaitConvRestoreForTest() => _awaitConvRestore();

  @visibleForTesting
  Future<void> hydrateFromCacheForTest() =>
      _hydrateFromCache(_ref.read(appStateProvider.notifier));

  @visibleForTesting
  void markDirtyForTest(String storageKey) => _markDirty(storageKey);

  @visibleForTesting
  Future<void> flushCacheForTest() => _flush();

  /// Debounced local persist of the group store; the cross-device publish is debounced separately.
  void _scheduleGroupStorePersist() {
    _groupStorePersistTimer?.cancel();
    _groupStorePersistTimer = Timer(const Duration(seconds: 2), () {
      _groupStorePersistTimer = null;
      _persistGroupStore();
      _persistLeftGroups();
    });
  }

  /// Debounced local persist of the read watermark.
  void _scheduleChannelLastReadPersist() {
    _channelLastReadPersistTimer?.cancel();
    _channelLastReadPersistTimer = Timer(const Duration(seconds: 2), () {
      _channelLastReadPersistTimer = null;
      _persistChannelLastRead();
    });
  }

  /// Flushes pending local writes so teardown never drops the latest group or read state.
  void _flushDebouncedPersists() {
    if (_groupStorePersistTimer != null) {
      _groupStorePersistTimer!.cancel();
      _groupStorePersistTimer = null;
      _persistGroupStore();
      _persistLeftGroups();
    }
    if (_channelLastReadPersistTimer != null) {
      _channelLastReadPersistTimer!.cancel();
      _channelLastReadPersistTimer = null;
      _persistChannelLastRead();
    }
  }

  void _hydrateChannelLastRead(AppStateNotifier appState) {
    final raw =
        _ref.read(keyValueStoreProvider).getString(StorageKeys.channelLastRead);
    if (raw == null || raw.isEmpty) return;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return;
      final m = <String, int>{};
      decoded.forEach((k, v) {
        final t = v is num ? v.toInt() : int.tryParse('$v');
        if (t != null) m['$k'] = t;
      });
      appState.hydrateChannelLastRead(m);
    } catch (_) {}
  }

  void _subscribeActiveChannelTyping() {
    _geoPresenceViewSub ??= _ref.listen<ChatView>(
      appStateProvider.select((s) => s.view),
      (_, _) => _syncGeoPresence(),
    );
    _presenceSettingsSub ??= _ref.listen<String>(
      settingsProvider.select((s) => '${s.channelCounts}|${s.showStatus}'),
      (_, _) => _syncGeoPresenceSend(),
    );
    _syncGeoPresence();
    final state = _ref.read(appStateProvider);
    if (state.view.kind != ViewKind.channel) return;
    if (isMeshOnlyChannel(state.view.id)) return;
    final entry =
        state.channels.where((c) => c.key == state.view.id.toLowerCase());
    if (entry.isEmpty) return;
    _service?.subscribeChannelTyping(entry.first.key,
        isGeohash: entry.first.isGeohash);
    // Read-receipt messages that piled up while away.
    markVisibleChannelMessagesRead();
  }

  // Zaps (Nostr side only; the LNURL flow is the UI's job).

  static List<String> get zapReceiptRelays => RelayConfig.defaultRelays
      .where((r) => !RelayConfig.writeOnlyRelays.contains(r))
      .toList();

  ZapChat? currentZapChat() => switch (_ref.read(appStateProvider).view) {
        ChatView(kind: ViewKind.group, :final id) => (groupId: id, peer: null),
        ChatView(kind: ViewKind.pm, :final id) => (groupId: null, peer: id),
        _ => null,
      };

  void Function() watchZapReceipt({
    required String bolt11,
    required String receiptFor,
    required String? providerPubkey,
    required void Function() onPaid,
  }) {
    final service = _service;
    if (service == null) return () {};
    final want = bolt11.toLowerCase();
    final sub = service.pool.subscribe([
      NostrFilter(
        kinds: const [EventKind.zapReceipt],
        since: DateTime.now().millisecondsSinceEpoch ~/ 1000 - 60,
        limit: 25,
        tags: {
          'p': [receiptFor],
        },
      ),
    ]);
    service.markLiveSubscription(sub);
    var open = true;
    Timer? limit;
    void stop() {
      if (!open) return;
      open = false;
      limit?.cancel();
      service.pool.closeSubscription(sub);
    }

    limit = Timer(const Duration(minutes: 3), stop);
    sub.events.listen((event) {
      if (!open || event.tagValue('bolt11')?.toLowerCase() != want) return;
      if (providerPubkey != null &&
          event.pubkey.toLowerCase() != providerPubkey.toLowerCase()) {
        return;
      }
      stop();
      onPaid();
    }, onError: (_) {});
    return stop;
  }

  Future<void> announcePrivateProfileZap({
    required String recipientPubkey,
    required String bolt11,
  }) async {
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null) return;
    if (recipientPubkey.isEmpty || bolt11.isEmpty) return;
    await service.publishGiftWrappedRumor(
      rumor: UnsignedEvent(
        pubkey: identity.pubkey,
        createdAt: DateTime.now().millisecondsSinceEpoch ~/ 1000,
        kind: EventKind.zapReceipt,
        tags: [
          ['p', recipientPubkey],
          ['k', '0'],
          ['bolt11', bolt11],
        ],
        content: '',
      ),
      recipients: [recipientPubkey],
      onWrap: _archiveSentWrap,
    );
  }

  /// Builds, signs and publishes a NIP-57 zap request for the LNURL callback; [originalKind] is null for profile zaps.
  Future<NostrEvent?> buildZapRequest({
    required String recipientPubkey,
    required int amountSats,
    String? messageId,
    String? originalKind,
    String comment = '',
  }) async {
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null) return null;
    final rumor = ZapLogic.buildZapRequest(
      pubkey: identity.pubkey,
      recipientPubkey: recipientPubkey,
      amountSats: amountSats,
      relays: zapReceiptRelays,
      messageId: messageId,
      originalKind: originalKind,
      comment: comment,
    );
    return service.publishZapRequest(rumor);
  }

  /// Announces a paid message zap: gift-wrapped for PM/group, a signed public receipt for channels; deduped by bolt11.
  Future<void> announceMessageZap({
    required String messageId,
    required String recipientPubkey,
    required String bolt11,
    String? originalKind,
    ZapChat? chat,
  }) async {
    if (messageId.isEmpty || recipientPubkey.isEmpty || bolt11.isEmpty) return;
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null) return;
    final view = _ref.read(appStateProvider).view;
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;

    if (chat?.groupId != null) {
      // Group rumor tags: g/e/k('14')/p/bolt11 → group members.
      final group =
          _ref.read(appStateProvider.notifier).groupById(chat!.groupId!);
      if (group == null) return;
      final ek = _groups?.keysFor(group.id);
      final rumor = UnsignedEvent(
        pubkey: identity.pubkey,
        createdAt: nowSec,
        kind: EventKind.zapReceipt,
        tags: [
          ['g', group.id],
          ['e', messageId],
          ['k', '${EventKind.dmRumor}'], // '14'
          ['p', recipientPubkey],
          ['bolt11', bolt11],
        ],
        content: '',
      );
      await service.publishGiftWrappedRumor(
        rumor: rumor,
        recipients: group.members,
        encryptTo: ek != null
            ? (pk) => ek.encryptionPubkeyFor(pk, identity.pubkey)
            : null,
        onWrap: _archiveSentWrap,
      );
      return;
    }

    if (chat?.peer != null) {
      // PM rumor tags: e/p/k('1059')/bolt11 → [self, peer].
      final peer = chat!.peer!;
      final rumor = UnsignedEvent(
        pubkey: identity.pubkey,
        createdAt: nowSec,
        kind: EventKind.zapReceipt,
        tags: [
          ['e', messageId],
          ['p', recipientPubkey],
          ['k', '${EventKind.giftWrap}'], // '1059'
          ['bolt11', bolt11],
        ],
        content: '',
      );
      await service.publishGiftWrappedRumor(
        rumor: rumor,
        recipients: [identity.pubkey, peer],
        onWrap: _archiveSentWrap,
      );
      return;
    }
    if (view.kind != ViewKind.channel) return;

    // Only geohash/named channel kinds are publishable; infer the kind from the view if absent.
    final isGeo = _ref
        .read(appStateProvider)
        .channels
        .any((c) => c.key == view.id.toLowerCase() && c.isGeohash);
    final kind = originalKind ??
        (isGeo ? '${EventKind.geoChannel}' : '${EventKind.namedChannel}');
    if (kind != '${EventKind.geoChannel}' &&
        kind != '${EventKind.namedChannel}') {
      return;
    }
    final signed = await service.publishMessageZapReceipt(
      messageId: messageId,
      recipientPubkey: recipientPubkey,
      bolt11: bolt11,
      originalKind: kind,
      geohash: isGeo ? view.id : null,
      channel: isGeo ? null : view.id,
    );
    if (signed != null) {
      // Ignore our own receipt's echo; the self-record already counted it.
      _ownPublishedZapIds.add(signed.id);
      if (_ownPublishedZapIds.length > 500) {
        _ownPublishedZapIds.remove(_ownPublishedZapIds.first);
      }
      // Archive our published receipt so other clients' backfill sees it.
      _zapArchive?.archive(signed);
    }
  }

  /// Resolves [pubkey]'s lightning address, fetching the profile if needed and waiting up to [timeout]; null if none.
  Future<String?> resolveLightningAddressForZap(
    String pubkey, {
    Duration timeout = const Duration(seconds: 4),
  }) async {
    String? cached() =>
        _ref.read(appStateProvider).users[pubkey]?.profile?.lightningAddress;
    final existing = cached();
    if (existing != null && existing.isNotEmpty) return existing;

    // Trigger a D1-first profile fetch and poll the store for the address.
    unawaited(resolveProfiles([pubkey]));
    final deadline = DateTime.now().add(timeout);
    while (DateTime.now().isBefore(deadline)) {
      await Future<void>.delayed(const Duration(milliseconds: 150));
      final addr = cached();
      if (addr != null && addr.isNotEmpty) return addr;
    }
    return cached();
  }

  // Persistence hydration / flush.

  @visibleForTesting
  Future<void> migrateMeshSplitForTest() => _migrateMeshSplit();

  Future<void> _migrateMeshSplit() async {
    final kv = _ref.read(keyValueStoreProvider);
    if (kv.getBool(StorageKeys.meshSplitDone)) return;
    final state = _ref.read(appStateProvider);
    final legacyStore = '#$kLegacyMeshChannel';
    final radioSeen =
        (state.messages[legacyStore] ?? const <Message>[]).any((m) => m.viaMesh);
    final bluetooth = radioSeen || _ref.read(settingsProvider).meshEnabled;
    List<String> joined = const [];
    try {
      final raw = jsonDecode(kv.getString(StorageKeys.userJoinedChannels) ?? '[]');
      if (raw is List) joined = raw.whereType<String>().toList();
    } catch (_) {}
    final hadGeoRow = state.channels.any((c) => c.key == kLegacyMeshChannel) ||
        joined.contains(kLegacyMeshChannel);
    final touched = _ref.read(appStateProvider.notifier).splitLegacyMeshChannel(
          legacyKey: kLegacyMeshChannel,
          bluetoothKey: kMeshNearbyChannel,
          bluetooth: bluetooth,
        );
    for (final key in touched) {
      _markDirty(key);
    }
    if (touched.isNotEmpty) await _flush();
    if (bluetooth) {
      if (hadGeoRow) await kv.setBool(StorageKeys.meshSplitSkipGeo, true);
      if (kv.getString(StorageKeys.lastView) == legacyStore) {
        await kv.setString(StorageKeys.lastView, '#$kMeshNearbyChannel');
      }
      try {
        final cols = jsonDecode(kv.getString(StorageKeys.columnsLayout) ?? '[]');
        if (cols is List &&
            cols.any((c) =>
                c is Map &&
                c['type'] == 'channel' &&
                (c['geohash'] == kLegacyMeshChannel ||
                    (c['geohash'] ?? '') == '' &&
                        c['channel'] == kLegacyMeshChannel))) {
          await kv.setString(
              StorageKeys.columnsLayout,
              jsonEncode([
                for (final c in cols)
                  if (c is Map &&
                      c['type'] == 'channel' &&
                      (c['geohash'] == kLegacyMeshChannel ||
                          (c['geohash'] ?? '') == '' &&
                              c['channel'] == kLegacyMeshChannel))
                    {...c, 'channel': kMeshNearbyChannel, 'geohash': ''}
                  else
                    c,
              ]));
        }
      } catch (_) {}
      _persistSet(StorageKeys.pinnedChannels,
          _ref.read(appStateProvider).pinnedChannels,
          save: false);
      _persistJoinedChannels();
    }
    try {
      _loadMeshOutbox();
      var dropped = false;
      for (final e in _meshOutbox.due(DateTime.now().millisecondsSinceEpoch)) {
        if (e.kind == MeshOutboxKind.channel &&
            e.target.toLowerCase() == kLegacyMeshChannel) {
          dropped = _meshOutbox.remove(e.localId) || dropped;
        }
      }
      if (dropped) _persistMeshOutbox();
    } catch (_) {}
    await kv.setBool(StorageKeys.meshSplitDone, true);
  }

  Future<List<dynamic>> _cachedPolls(CacheStore cache) async {
    try {
      final rec = await cache.loadMetaMap(StorageSync.channelCoveredKey);
      final pk = rec['pk'];
      final own =
          _identity?.pubkey ?? _ref.read(appStateProvider).selfPubkey;
      if (pk is String && pk.isNotEmpty && pk != own) return const [];
      final polls = rec['polls'];
      return polls is List ? polls : const [];
    } catch (_) {
      return const [];
    }
  }

  Future<void> _hydrateFromCache(AppStateNotifier appState) async {
    final gen = _sessionGen;
    bool gone() => gen != _sessionGen;
    appState.setReactionDeltaTracking(false);
    try {
      final cache = debugCacheFactory?.call() ?? CacheStore();
      await cache.open();
      if (gone()) return;
      _cache = cache;
      appState.setReactionDeltaTracking(true);
      appState.onPollsChanged = () {
        _pollsDirty = true;
        _scheduleFlush();
      };
      _eventTimeCeilings.onChanged = _schedulePersistEventTimeCeilings;
      EventMapper.ceilings = _eventTimeCeilings;
      // PMs hydrate only when caching is enabled; otherwise wipe the store.
      final cachePms = _ref.read(settingsProvider).cachePMs;
      final results = await Future.wait([
        cache.loadAllProfiles(),
        cache.loadAllReactions(),
        cache.loadAllChannelMessages(
            onBlob: appState.noteDroppedBlobId,
            ownPubkeys: {
              ?_identity?.pubkey,
              _ref.read(appStateProvider).selfPubkey,
            }),
        cachePms
            ? cache.loadAllPmMessages()
            : Future.value(<String, List<Message>>{}),
        _cachedPolls(cache),
        cache.loadMetaSet(CacheStore.metaDeletedEventIds),
      ]);
      if (gone()) return;
      final cachedPolls = results[4] as List<dynamic>;
      // NIP-09 deleted ids survive relaunch so replays can't resurrect deleted messages.
      appState.hydrateDeletedIds(results[5] as Set<String>);
      appState.restorePolls(cachedPolls);
      final profiles = results[0] as Map<String, UserProfile>;
      final reactions = results[1] as Map<String, List<dynamic>>;
      final channelMsgs = results[2] as Map<String, List<Message>>;
      final pmMsgs = results[3] as Map<String, List<Message>>;
      _pmCacheHydrated = cachePms;
      _cacheHydrated = true;
      if (profiles.isNotEmpty) appState.hydrateProfiles(profiles);
      // Hydrate cached history before the D1/relay backfills so the view paints instantly and replays dedup.
      if (!PmBlockStore.state.none) {
        for (final e in pmMsgs.entries) {
          final before = e.value.length;
          e.value.removeWhere(_pmBlockedMessage);
          if (e.value.length != before) _markDirty(e.key);
        }
      }
      if (channelMsgs.isNotEmpty || pmMsgs.isNotEmpty) {
        appState.hydrateAllMessages({...channelMsgs, ...pmMsgs});
      }
      if (pmMsgs.isNotEmpty) _resumeOwedPqVerdicts();
      // Seed the unwrap and verify skip-caches from restored plaintext so replays don't redo the crypto.
      if (pmMsgs.isNotEmpty) {
        NostrService.seedProcessedWraps([
          for (final list in pmMsgs.values)
            for (final m in list)
              if (m.id.isNotEmpty) m.id,
        ]);
      }
      if (channelMsgs.isNotEmpty) {
        NostrService.seedVerifiedIds([
          for (final list in channelMsgs.values)
            for (final m in list)
              if (m.id.isNotEmpty) m.id,
        ]);
      }
      // Channel history is a rolling 24-hour window, and a long-running session crosses it, so also sweep on a timer.
      _startChannelWindowPrune();

      final verifiedIds =
          await cache.loadMetaSet(CacheStore.metaVerifiedEventIds);
      if (gone()) return;
      if (verifiedIds.isNotEmpty) NostrService.seedVerifiedIds(verifiedIds);
      final verifiedDeltas =
          await cache.loadMetaSetDeltas(CacheStore.metaVerifiedEventIds);
      if (gone()) return;
      if (verifiedDeltas.isNotEmpty) {
        NostrService.seedVerifiedIds(verifiedDeltas);
        _verifiedDeltaCount = verifiedDeltas.length;
        _verifiedIdsChanged = true;
      }
      NostrService.onVerifiedIdsChanged = _noteVerifiedIdsChanged;
      if (!cachePms) unawaited(cache.clearPms());
      // Reactions hydrate after messages; rows whose target is gone (e.g. aged out) are deleted.
      if (reactions.isNotEmpty) {
        final held = <String>{};
        for (final list in [...channelMsgs.values, ...pmMsgs.values]) {
          for (final m in list) {
            if (m.id.isNotEmpty) held.add(m.id);
            final shared = m.nymMessageId;
            if (shared != null && shared.isNotEmpty) held.add(shared);
          }
        }
        for (final p in cachedPolls) {
          if (p is Map && p['id'] is String) held.add(p['id'] as String);
        }
        final orphans =
            reactions.keys.where((id) => !held.contains(id)).toList();
        if (orphans.isNotEmpty) {
          reactions.removeWhere((id, _) => !held.contains(id));
          unawaited(cache.deleteReactionsFor(orphans).catchError((_) {}));
        }
        if (reactions.isNotEmpty) appState.hydrateReactions(reactions);
      }
      // Restore the web-of-trust sets so the spam gate isn't cold on launch.
      final trust = await Future.wait([
        cache.loadMetaSet(CacheStore.metaNymchatPubkeys),
        cache.loadMetaSet(CacheStore.metaNymchatVouches),
        cache.loadMetaSet(CacheStore.metaTrustedPubkeys),
      ]);
      if (gone()) return;
      appState.hydrateTrustSets(trust[0], trust[1], trust[2]);
      final firstMsgSaved =
          await cache.loadMetaMap(CacheStore.metaFirstMsgGate);
      appState.hydrateFirstMsg(
          firstMsgSaved.isEmpty ? null : firstMsgSaved, channelMsgs,
          trusted: trust[2]);
      unawaited(_persistFirstMsg());
      appState.onFirstMsgChanged = _scheduleFirstMsgPersist;
      appState.onDeletedIdsChanged = _schedulePersistDeletedIds;
      // Restore peers' ML-KEM keys so the first message after relaunch is PQ; bounded by announcement expiry.
      final pqKeys = await cache.loadMetaMap(CacheStore.metaPqKeys);
      if (gone()) return;
      if (pqKeys.isNotEmpty) {
        _pqRegistry.hydrate(pqKeys,
            nowSec: DateTime.now().millisecondsSinceEpoch ~/ 1000);
      }
      // Restore before the relay layer starts so the replay reuses last session's correction.
      final ceilings =
          await cache.loadMetaMap(CacheStore.metaEventTimeCeilings);
      if (gone()) return;
      if (ceilings.isNotEmpty) _eventTimeCeilings.hydrate(ceilings);
    } catch (e) {
      if (!gone()) debugPrint('hydrateFromCache failed: $e');
    } finally {
      if (!gone()) _noteConvRestore('cache');
    }
  }

  /// Debounced (5s) persist of the NIP-09 deleted-id set; best-effort.
  Timer? _deletedIdsPersistTimer;
  void _schedulePersistDeletedIds() {
    if (_deletedIdsPersistTimer != null) return;
    if (PanicWipe.inProgress) return;
    _deletedIdsPersistTimer = Timer(const Duration(seconds: 5), () {
      _persistDeletedIds();
    });
  }

  void _persistDeletedIds() {
    _deletedIdsPersistTimer?.cancel();
    _deletedIdsPersistTimer = null;
    final cache = _cache;
    if (cache == null || !cache.isOpen || PanicWipe.inProgress) return;
    unawaited(cache
        .saveMetaSet(CacheStore.metaDeletedEventIds,
            _ref.read(appStateProvider.notifier).deletedEventIds)
        .catchError((_) {}));
  }

  void _holdTags(Message m, List<List<String>> tags, [String? storageKey]) {
    final held = Message.heldTagsOf([...m.heldTags, ...tags]);
    if (held.isEmpty || held.length == m.heldTags.length) return;
    m.heldTags = held;
    if (storageKey != null && storageKey.isNotEmpty) _markDirty(storageKey);
  }

  void _releaseHeldTags() {
    final st = _ref.read(appStateProvider);
    final emoji = _ref.read(liveCustomEmojiProvider.notifier);
    final media = _ref.read(mediaFallbacksProvider);
    for (final entry in st.messages.entries) {
      var released = false;
      for (final m in entry.value) {
        if (m.heldTags.isEmpty) continue;
        final pm = m.isPM || m.isGroup;
        if (st.emojiSourceHidden(m.pubkey, pm ? '' : m.author, m.content,
            pm: pm, msg: m)) {
          continue;
        }
        emoji.ingestEmojiTags(m.heldTags);
        media.ingestImetaTags(m.heldTags);
        m.heldTags = const [];
        released = true;
      }
      if (released) _markDirty(entry.key);
    }
  }

  /// Marks [storageKey] dirty and schedules a debounced flush.
  @visibleForTesting
  void seedDecoyChats(AppStateNotifier appState, {int? nowMs, Random? random}) {
    final self = _identity?.pubkey;
    if (self == null || !_ref.read(settingsProvider).cachePMs) return;
    final kv = _ref.read(keyValueStoreProvider);
    final covered = _ref.read(duressProvider)?.duress.state.covered ?? false;
    Map<String, dynamic>? state;
    try {
      final raw = jsonDecode(kv.getString(DecoyChats.key) ?? 'null');
      if (raw is Map) state = raw.cast<String, dynamic>();
    } catch (_) {}
    if (state == null && !covered) return;
    final st = _ref.read(appStateProvider);
    if (state == null) {
      if (st.groups.isNotEmpty ||
          st.messages.keys.any((k) =>
              (k.startsWith('pm-') || k.startsWith('group-')) &&
              k != PmLogic.pmStorageKey(nymbotPubkey))) {
        return;
      }
      state = const {};
    }
    final now = nowMs ?? DateTime.now().millisecondsSinceEpoch;
    final rnd = random ?? Random.secure();
    final me = (pk: self, nym: _identity?.nym ?? 'nym');
    ({String pk, String nym}) someone() {
      final pk = keys.getPublicKeyHex(keys.generatePrivateKey());
      final nym = NymGenerator().generate(pk);
      appState.upsertUserNym(pk, nym);
      return (pk: pk, nym: nym);
    }

    final added = <String, List<Message>>{};
    void say(String key, List<DecoyLine> lines,
        ({String pk, String nym}) Function(int who) from,
        {String? peer, String? groupId}) {
      final list = added[key] = [
        for (final l in lines)
          () {
            final p = l.who == 0 ? me : from(l.who);
            final id = GroupLogic.generateGroupId();
            return Message(
              id: id,
              nymMessageId: id,
              author: p.nym,
              pubkey: p.pk,
              content: tr(l.text),
              createdAt: l.at ~/ 1000,
              ms: l.at,
              timestamp: l.at,
              isOwn: l.who == 0,
              isPM: true,
              isGroup: groupId != null,
              groupId: groupId,
              conversationKey: key,
              conversationPubkey: peer,
              eventKind: 1059,
              isHistorical: true,
              senderVerified: true,
              deliveryStatus: l.who == 0 && groupId == null
                  ? DeliveryStatus.read
                  : DeliveryStatus.sent,
            );
          }(),
      ];
      if (list.isNotEmpty) {
        appState.markChannelRead(key, list.last.createdAt, quiet: true);
      }
    }

    Map<String, dynamic> after;
    if (state['v'] == null) {
      final plan = DecoyChats.first(now, rnd);
      for (final lines in plan.people) {
        final p = someone();
        say(PmLogic.pmStorageKey(p.pk), lines, (_) => p, peer: p.pk);
      }
      for (final r in plan.rooms) {
        final others = [for (var i = 0; i < r.others; i++) someone()];
        final nonce = GroupLogic.generateGroupId();
        final owner = others.first.pk;
        final id = GroupLogic.genesisId(owner, nonce);
        final members = [for (final p in others) p.pk, self];
        final since = r.lines.first.at ~/ 1000;
        appState.upsertGroup(Group(
          id: id,
          genesisOwner: owner,
          genesisNonce: nonce,
          name: tr(r.title),
          members: members,
          createdBy: owner,
          lastMessageTime: r.lines.last.at,
          memberAt: {for (final pk in members) pk: since},
        ));
        say(GroupLogic.groupStorageKey(id), r.lines, (n) => others[n - 1],
            groupId: id);
      }
      after = plan.state;
    } else {
      final known = <({String pk, String nym})>[
        for (final e in st.messages.entries)
          if (e.key.startsWith('pm-'))
            for (final m in e.value
                .where((m) =>
                    !m.isOwn && !m.isGroup && m.conversationPubkey == m.pubkey)
                .take(1))
              (pk: m.pubkey, nym: m.author),
      ];
      final more = DecoyChats.next(state, now, rnd, known.length);
      if (more == null) return;
      final p = known[more.to];
      say(PmLogic.pmStorageKey(p.pk), more.lines, (_) => p, peer: p.pk);
      after = more.state;
    }
    appState.hydrateAllMessages(added);
    added.keys.forEach(_markDirty);
    _persistGroupStore();
    if (covered) {
      kv.setString(DecoyChats.key, jsonEncode(after));
    } else {
      kv.remove(DecoyChats.key);
    }
  }

  void _markDirty(String storageKey) {
    if (_cache == null) return;
    if (storageKey.startsWith('pm-') || storageKey.startsWith('group-')) {
      _dirtyPmKeys.add(storageKey);
    } else {
      _dirtyChannelKeys.add(storageKey);
    }
    _scheduleFlush();
  }

  void _scheduleFlush() {
    // Never re-arm persistence during a panic wipe.
    if (PanicWipe.inProgress) return;
    if (_flushScheduled) return;
    _flushScheduled = true;
    _flushTimer?.cancel();
    _flushTimer = Timer(const Duration(seconds: 6), () {
      _flushScheduled = false;
      unawaited(_flush());
    });
  }

  /// Profiles as of their last persist (by identity), so a flush writes only changed ones.
  final Map<String, UserProfile> _lastPersistedProfile = {};

  /// Encoded reaction rows as of their last persist, so unchanged ones are skipped.
  final Map<String, String> _lastPersistedReactionJson = {};

  Future<void> _flush() async {
    // A flush scheduled before the panic must not re-persist into the shredded cache.
    if (PanicWipe.inProgress) return;
    final cache = _cache;
    if (cache == null) return;
    if (_deletedIdsPersistTimer != null) _persistDeletedIds();
    final state = _ref.read(appStateProvider);
    final cachePms = _ref.read(settingsProvider).cachePMs;
    final channelKeys = _dirtyChannelKeys.toList();
    final pmKeys = _dirtyPmKeys.toList();
    final cursorRecs = Map<String, Map<String, dynamic>>.of(_pendingCursorRecs);
    _dirtyChannelKeys.clear();
    _dirtyPmKeys.clear();
    _pendingCursorRecs.clear();
    final covered = cursorRecs[StorageSync.channelCoveredKey] ??
        (_pollsDirty ? _storageSync?.channelCoveredRecord() : null);
    if (covered != null) {
      _pollsDirty = false;
      cursorRecs[StorageSync.channelCoveredKey] = {
        ...covered,
        'polls': PollCache.rows(state.polls.values),
      };
    }
    final appState = _ref.read(appStateProvider.notifier);
    final reactionDelta = appState.takeReactionDelta();
    try {
      final reactionEntries = cachePms
          ? reactionDelta.entries
          : {
              for (final e in reactionDelta.entries.entries)
                if (appState.isChannelReactionKey(e.key)) e.key: e.value,
            };

      // Assemble here, encode in a worker isolate, then write, keeping serialization off the main thread.
      final channelPayload = <String, List<Message>>{};
      for (final key in channelKeys) {
        final msgs = state.messages[key];
        if (msgs == null) continue;
        // Never persist unreconciled `_optim_*` rows; they'd re-hydrate as stale placeholders.
        channelPayload[key] = _capChannel(msgs
            .where((m) =>
                !m.optimistic &&
                !m.id.startsWith('_optim_'))
            .toList());
      }
      final pmPayload = <String, List<Message>>{};
      if (cachePms) {
        for (final key in pmKeys) {
          final msgs = state.messages[key];
          if (msgs == null) {
            if (appState.chatGone(key)) pmPayload[key] = const [];
            continue;
          }
          // Transient Nymbot info bubbles and unreconciled rows never persist.
          pmPayload[key] = _capPm(msgs
              .where((m) =>
                  !m.optimistic &&
                  !m.id.startsWith('_optim_') &&
                  !m.id.startsWith('nymbot-info-') &&
                  !m.id.startsWith('nymbot-help-') &&
                  m.id != 'nymbot-welcome')
              .toList());
        }
      }
      // Only profiles that changed since their last persist.
      final profilePayload = <String, UserProfile>{};
      for (final entry in state.users.entries) {
        final p = entry.value.profile;
        if (p == null) continue;
        if (identical(_lastPersistedProfile[entry.key], p)) continue;
        profilePayload[entry.key] = p;
      }

      final encoded = await gatedCompute(
          encodeCacheFlush,
          CacheFlushPayload(
            channels: channelPayload,
            pms: pmPayload,
            profiles: profilePayload,
            reactions: reactionEntries,
          ));

      final changedReactions = <String, String>{};
      encoded.reactions.forEach((id, json) {
        if (_lastPersistedReactionJson[id] != json) {
          changedReactions[id] = json;
        }
      });

      // One transaction per flush; dirty sets are cleared only after it succeeds.
      var pmOk = cachePms;
      await cache.runInTransaction((txn) async {
        pmOk = cachePms && _ref.read(settingsProvider).cachePMs;
        for (final e in encoded.channels.entries) {
          await cache.saveChannelMessagesJson(e.key, e.value, txn);
        }
        if (pmOk) {
          for (final e in encoded.pms.entries) {
            await cache.savePmMessagesJson(e.key, e.value, txn,
                CacheStore.pmLastActivityMs(pmPayload[e.key] ?? const []));
          }
        }
        for (final e in encoded.profiles.entries) {
          await cache.saveProfileJson(
              e.key, e.value, encoded.profileKind0Ts[e.key] ?? 0, txn);
        }
        for (final e in changedReactions.entries) {
          if (!pmOk && !appState.isChannelReactionKey(e.key)) continue;
          await cache.saveReactionsJson(e.key, e.value, txn);
        }
        for (final id in reactionDelta.dropped) {
          await cache.saveReactionsJson(id, '', txn);
        }
        for (final e in cursorRecs.entries) {
          if (!pmOk && e.key != StorageSync.channelCoveredKey) continue;
          await cache.saveCursorMeta(e.key, e.value, executor: txn);
        }
      });
      profilePayload.forEach((pk, p) => _lastPersistedProfile[pk] = p);
      changedReactions.forEach((id, j) {
        if (pmOk || appState.isChannelReactionKey(id)) {
          _lastPersistedReactionJson[id] = j;
        }
      });
      reactionDelta.dropped.forEach(_lastPersistedReactionJson.remove);
      final evictedPm = await cache.enforceLruLimits();
      if (evictedPm > 0) _storageSync?.notePmEvicted(evictedPm);
    } catch (e) {
      appState.restoreReactionDelta(reactionDelta);
      _dirtyChannelKeys.addAll(channelKeys);
      _dirtyPmKeys.addAll(pmKeys);
      cursorRecs.forEach((k, v) => _pendingCursorRecs.putIfAbsent(k, () => v));
      debugPrint('cache flush failed: $e');
    }
  }

  Timer? _channelWindowPruneTimer;

  /// Debounce for an out-of-band sweep so a backfill batch is swept once.
  Timer? _channelWindowPruneSoonTimer;

  void _scheduleChannelWindowPrune() {
    if (_channelWindowPruneSoonTimer != null) return;
    _channelWindowPruneSoonTimer = Timer(const Duration(milliseconds: 600), () {
      _channelWindowPruneSoonTimer = null;
      _runChannelWindowPrune();
    });
  }

  Future<void> _runChannelWindowPrune() async {
    if (PanicWipe.inProgress) return;
    final notifier = _ref.read(appStateProvider.notifier);
    Set<String> dropped;
    try {
      dropped = notifier.pruneChannelHistoryWindow();
    } catch (e) {
      debugPrint('channel window prune failed: $e');
      return;
    }
    if (dropped.isEmpty) return;
    try {
      await _cache?.deleteReactionsFor(dropped);
    } catch (e) {
      debugPrint('channel window reaction prune failed: $e');
    }
    // Rewrite the pruned conversations on disk too.
    for (final key in _ref.read(appStateProvider).messages.keys) {
      if (key.startsWith('pm-') || key.startsWith('group-')) continue;
      _dirtyChannelKeys.add(key);
    }
    _scheduleFlush();
  }

  void _startChannelWindowPrune() {
    _channelWindowPruneTimer?.cancel();
    _ref.read(appStateProvider.notifier).onAgedChannelMessage =
        _scheduleChannelWindowPrune;
    Future<void> run() async {
      await _runChannelWindowPrune();
    }

    run();
    _channelWindowPruneTimer =
        Timer.periodic(const Duration(minutes: 15), (_) => run());
  }

  // Cross-device storage sync (`/api/storage`); every call is lazy and failure-tolerant.

  /// Builds [StorageSync] and wires NIP-98 auth; only durable identities use the PM archive.
  void _initStorageSync(Identity identity, EventSigner? signer) {
    _closeSettingsGate();
    if (signer == null) return;
    final api = _api ??= ApiClient();
    final durable = identity.loginMethod != null;
    final sync = StorageSync(
      api: api,
      signer: signer,
      pubkey: identity.pubkey,
      durableIdentity: durable,
      kv: _ref.read(keyValueStoreProvider),
    )..setSyncDeviceId(_syncDeviceId());
    // NIP-98 auth via the active signer (local or NIP-46); non-sensitive auth is cached 90s.
    sync.setAuthBuilder((action) => Nip98Auth.buildSigned(
          action: action,
          url: StorageSync.storageUrl(),
          signer: signer,
        ));
    sync.setWriteAuthBuilder((action, payload) => Nip98Auth.buildWrite(
          action: action,
          url: StorageSync.storageUrl(),
          signer: signer,
          payload: payload,
        ));
    // Pulled rather than handed over so the root reaches the launch's first settings read.
    sync.setPqRootProvider(_loadPqRoot);
    sync.setPqEpochProvider(() => _pqEpoch);

    // WS-first storage transport with HTTP fallback on any socket failure; unauthenticated if signing fails.
    api.setApiSocketAuthBuilder(() => Nip98Auth.buildSigned(
          action: 'api-ws',
          url: _apiWsAuthUrl(),
          signer: signer,
          sensitive: true,
        ));
    api.activateApiSocket();
    // The bot ledger shares the same authed `/api` socket.
    _ref.read(nymbotServiceProvider).setApiSocketRequest(api.botSocketRequest);
    sync.setCursorStore(
      load: _loadCursorMeta,
      commit: (key, rec) {
        _pendingCursorRecs[key] = Map<String, dynamic>.of(rec);
        _scheduleFlush();
      },
      cacheShape: _pmCacheShape,
    );
    sync.setChannelCoverGate((name) {
      final msgs = _ref.read(appStateProvider).messages['#$name'];
      return msgs != null &&
          msgs.isNotEmpty &&
          msgs.length < CacheStore.channelMessageLimit;
    });
    sync.setInboxLiveKeys(() {
      final groups = _groups;
      if (groups == null) return null;
      return [...groups.allEphemeralPubkeys(), ..._anonBotPubkeys()];
    });
    sync.setDepositStore(
      save: (state) async {
        final cache = _cache;
        if (cache == null || !cache.isOpen) return;
        await cache.saveMetaMap(kPmDepositStoreKey, state);
      },
      load: () async {
        final cache = _cache;
        if (cache == null || !cache.isOpen) return <String, dynamic>{};
        return cache.loadMetaMap(kPmDepositStoreKey);
      },
    );
    _adoptStorageSync(sync);
    sync.onJoinSettingsPing = () async {
      try {
        return await _ref.read(sidebarFoldersProvider).joinSettingsPing();
      } catch (_) {
        return false;
      }
    };
    _startRemotePanic();
    // Every synced category is written to D1 and also pushed live to our other devices as a gift wrap.
    final wrapService = _service;
    sync.setSyncWrapPublisher((payload, dTag) async {
      if (wrapService == null || !identical(_service, wrapService)) return;
      await wrapService.publishNymSyncWrap(payload: payload, dTag: dTag);
    });
    _zapArchive?.dispose();
    final zapKv = _ref.read(keyValueStoreProvider);
    _zapArchive = ZapArchive(
      sync,
      verify: _verifyArchived,
      owner: identity.pubkey,
      readKnown: () => zapKv.getString(ZapArchive.knownKey),
      writeKnown: (v) => unawaited(zapKv.setString(ZapArchive.knownKey, v)),
    );

    // The other-users shop fetcher must never query our own pubkey.
    _ref.read(otherUsersShopProvider.notifier)
      ..selfPubkey = identity.pubkey.toLowerCase()
      ..ownOtherKey = _shopLookupBarred;

    // Broadcast `shop-update` presence after our shop items change so peers re-fetch.
    final shop = _ref.read(shopControllerProvider.notifier);
    shop.onActiveItemsPublished =
        () => unawaited(publishPresence(_away.isAway ? 'away' : 'online',
            awayMessage: _away.message, shopUpdate: true));

    // Publish the server's pre-signed gift DM so the recipient learns immediately.
    final giftService = _service;
    shop.giftEventPublisher = (giftEvent) {
      if (giftService == null || !identical(_service, giftService)) return;
      try {
        final ev = NostrEvent.fromJson(giftEvent);
        giftService.publishDmQueued(ev);
      } catch (_) {
        // Malformed gift event — dropped.
      }
    };

    // Surface shop reconciliation results as system lines.
    shop.onSystemMessage = _emitSystemMessage;

    // Debounced encrypted-settings publish on every synced change.
    _rememberSyncedBaseline();
    _ref.read(settingsProvider.notifier).onSyncedChange = syncSettings;
    _ref.read(settingsProvider.notifier).onPrefChanged =
        () => syncSettings(delay: prefSyncDebounce);

    // Backfill D1 history on open; best-effort, idempotent.
    _ref.read(appStateProvider.notifier).onViewOpened = _onViewOpened;

    // Persist inbound and engine-injected PM/group messages on insert, including the Nymbot thread.
    _ref.read(appStateProvider.notifier).onPmMessageIngested = _markDirty;

    _startChatTools();
    _startGroupTools();
    _startChatNav();
    _wireSyncHooks();
  }

  @visibleForTesting
  void wireSyncHooksForTest() => _wireSyncHooks();

  String? get ownLightningAddress {
    final kv = _ref.read(keyValueStoreProvider);
    final pk = _identity?.pubkey ?? '';
    final stored = (pk.isEmpty
            ? null
            : kv.getString(StorageKeys.lightningAddressFor(pk))) ??
        kv.getString(StorageKeys.lightningAddressGlobal);
    if (stored != null) return stored;
    return PrefStamps.get(kv, 'lightningAddress') > 0 ? '' : null;
  }

  static final _storedLightningKey =
      RegExp(r'^nym_lightning_address_(global|[0-9a-f]{64})$');

  static final _sessionScopedKey = RegExp(
      r'^(nym_ephemeral_keys_|nym_groups_|nym_left_groups_|nym_group_upload_owed_|nym_botpm_inflight_|nym_locked_chats:|nym_locked_pending:|nym_pinned_chats:|nym_pinned_pending:|nym_seen_first:|nym_seen_marks:|nym_unread_mentions:|nym_scheduled_cache:|nym_viewed_chats:|nym_forward_recents:|nym_search_history:)([0-9a-f]{64})$');

  void _dropOtherInflight(String selfPk) {
    final kv = _ref.read(keyValueStoreProvider);
    for (final k in kv.keys.toList()) {
      if (k.startsWith('nym_botpm_inflight_') && k != 'nym_botpm_inflight_$selfPk') {
        unawaited(kv.remove(k));
      }
    }
  }

  void _dropThrowawayLeftovers(String selfPk) {
    final kv = _ref.read(keyValueStoreProvider);
    for (final k in kv.keys.toList()) {
      final m = _sessionScopedKey.firstMatch(k);
      if (m != null && m.group(2) != selfPk) unawaited(kv.remove(k));
    }
  }

  static final _groupKeysEntry = RegExp(r'^nym_ephemeral_keys_[0-9a-f]{64}$');

  Future<void> _dropThrowawayGroupKeys(String selfPk) async {
    final secure = SecureStore();
    try {
      final all = await secure.readAll();
      for (final k in all.keys.where(_groupKeysEntry.hasMatch).toList()) {
        if (k == 'nym_ephemeral_keys_$selfPk') continue;
        await secure.remove(k);
      }
    } catch (_) {}
  }

  void _dropStoredLightningKeys() {
    final kv = _ref.read(keyValueStoreProvider);
    for (final k in kv.keys.where(_storedLightningKey.hasMatch).toList()) {
      unawaited(kv.remove(k));
    }
  }

  bool _lnKind0MayFill(int createdAt) {
    final ts =
        PrefStamps.get(_ref.read(keyValueStoreProvider), 'lightningAddress');
    return ts <= 0 || (createdAt > 0 && createdAt * 1000 > ts);
  }

  void _adoptSyncedLightning(String? ln) {
    final cached = _cachedKind0Profile;
    if (cached != null) {
      cached.remove('lud06');
      if (ln == null) {
        cached.remove('lud16');
      } else {
        cached['lud16'] = ln;
      }
    }
    final pk = _identity?.pubkey;
    final profile =
        pk == null ? null : _ref.read(appStateProvider).users[pk]?.profile;
    if (profile != null) {
      profile.lud16 = ln;
      profile.lud06 = null;
    }
  }

  void setOwnLightningAddress(String value) {
    final kv = _ref.read(keyValueStoreProvider);
    final pk = _identity?.pubkey ?? '';
    final ln = value.trim();
    final cur = (pk.isEmpty
            ? null
            : kv.getString(StorageKeys.lightningAddressFor(pk))) ??
        kv.getString(StorageKeys.lightningAddressGlobal) ??
        '';
    if (ln == cur) return;
    if (ln.isEmpty) {
      unawaited(kv.remove(StorageKeys.lightningAddressGlobal));
      if (pk.isNotEmpty) {
        unawaited(kv.remove(StorageKeys.lightningAddressFor(pk)));
      }
    } else {
      unawaited(kv.setString(StorageKeys.lightningAddressGlobal, ln));
      if (pk.isNotEmpty) {
        unawaited(kv.setString(StorageKeys.lightningAddressFor(pk), ln));
      }
    }
    _ref.read(settingsProvider.notifier).notePrefChanged('lightningAddress');
  }

  void _wireSyncHooks() {
    // Persist closed PMs so deletions survive relaunch.
    _ref.read(appStateProvider.notifier).onClosedPmsChanged = _persistClosedPMs;
    // Persist the watermark and schedule the read-state sync so reads clear badges on other devices.
    _ref.read(appStateProvider.notifier).onChannelReadChanged = () {
      _scheduleChannelLastReadPersist();
      _syncReadState();
    };
    _ref.read(appStateProvider.notifier).readMarkQuiet = _readMarkQuiet;
    _ref.read(appStateProvider.notifier).onQuietChannelRead =
        _scheduleChannelLastReadPersist;
    final bell = _ref.read(notificationHistoryProvider.notifier);
    bell.onSeenChanged = _syncReadState;
    bell.readMarkQuiet = _readMarkQuiet;
    bell.onHistoryRepaired = syncSettings;
    bell.onThreadReadChanged = _syncReadState;
    // Reading a conversation marks its bell entries viewed; routes use the bare id, so strip the prefix.
    _ref.read(appStateProvider.notifier).onChannelReadMarked = (key, tsSec) {
      var route = key;
      if (route.startsWith('#')) {
        route = route.substring(1);
      } else if (route.startsWith('pm-')) {
        route = route.substring(3);
      } else if (route.startsWith('group-')) {
        route = route.substring(6);
      }
      try {
        _ref
            .read(notificationHistoryProvider.notifier)
            .markConversationSeen(route,
                tsSec: tsSec, synced: _inRemoteApply);
      } catch (_) {
        // History store may be unavailable in teardown.
      }
    };

    // Persist and sync the group store on every mutation; unchanged groups dedup by content hash.
    _ref.read(appStateProvider.notifier).onGroupStoreChanged = () {
      _scheduleGroupStorePersist();
      syncSettings();
    };
    _ref.read(appStateProvider.notifier).onGroupStorePersist =
        _scheduleGroupStorePersist;
  }

  /// NIP-98 `u` URL for the `/api` socket's `api-ws` auth: `https://<host>/api/WS`.
  static String _apiWsAuthUrl() {
    final u = Uri.parse(StorageSync.storageUrl()); // …/api/storage
    final segs = List<String>.from(u.pathSegments);
    if (segs.isNotEmpty) {
      segs[segs.length - 1] = 'WS';
    } else {
      segs.add('WS');
    }
    return Uri(
      scheme: u.scheme,
      host: u.host,
      port: u.hasPort ? u.port : null,
      pathSegments: segs,
    ).toString();
  }

  /// Fetches the opened conversation's D1 archive (channels and groups; PMs restore at boot); best-effort.
  void _onViewOpened(ChatView view) {
    rememberLastView(_ref.read(keyValueStoreProvider), view);
    // Reading a conversation clears its bell entries without opening the modal.
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    _ref
        .read(notificationHistoryProvider.notifier)
        .markConversationSeen(view.id, tsSec: nowSec);
    // Also dismiss its OS notifications.
    unawaited(_clearOsNotificationsFor(view));
    _syncGeoChannels();
    // The geo-relay keep-alive runs only while a geohash channel is the active view.
    if (view.kind == ViewKind.channel && isChannelGeohash(view.id)) {
      _service?.startGeoRelayKeepAlive(view.id);
    } else {
      _service?.stopGeoRelayKeepAlive();
    }
    switch (view.kind) {
      case ViewKind.channel:
        unawaited(_backfillChannelArchive(view.id));
        // Catch up read receipts for loaded messages; new ones are receipted on ingest.
        markVisibleChannelMessagesRead();
      case ViewKind.group:
        unawaited(_backfillGroupArchive());
        // Catch up group read receipts so senders see our avatar.
        markVisibleGroupMessagesRead(view.id);
        // PM-scope zap badges for the loaded group backlog.
        _backfillZapReceiptsFor(view.storageKey, scope: 'pm');
      case ViewKind.pm:
        // Read-receipt the peer's loaded messages; scope-gated and deduped.
        markVisiblePmMessagesRead(view.id);
        // PM-scope zap badges for the loaded conversation.
        _backfillZapReceiptsFor(view.storageKey, scope: 'pm');
    }
  }

  /// Dismisses OS notifications for an opened conversation, keyed `<historyType>:<route>`.
  Future<void> _clearOsNotificationsFor(ChatView view) async {
    final service = NotificationService();
    Future<void> clear(String type) => service.cancelConversation(
          notificationConversationKey(historyType: type, route: view.id),
        );
    switch (view.kind) {
      case ViewKind.channel:
        await clear('channel');
      case ViewKind.group:
        await clear('group');
      case ViewKind.pm:
        for (final type in const ['pm', 'reaction', 'mention']) {
          await clear(type);
        }
    }
  }

  /// Backfills zap receipts for loaded messages; [scope] is 'pm' or 'channel'; PMs also query the nymMessageId.
  void _backfillZapReceiptsFor(String storageKey, {required String scope}) {
    final archive = _zapArchive;
    if (archive == null) return;
    final msgs = _ref.read(appStateProvider).messages[storageKey];
    if (msgs == null || msgs.isEmpty) return;
    final appState = _ref.read(appStateProvider.notifier);
    unawaited(archive.backfillMessages(
      List<Message>.of(msgs),
      scope,
      (m) => zapLookupSkip(m,
          anonBotKey: _isAnonBotPubkey, localEchoes: _localEchoIds),
      (receipt) => _onPublicZapReceipt(receipt, appState),
    ));
  }

  /// On foreground: top up the open view from D1, re-check shop purchases, and clear the focused column's unread.
  void onAppResumed({bool fromBackground = true}) {
    if (_suspended) return;
    unawaited(checkRemotePanic());
    _service?.probePool(wake: fromBackground);
    _appInForeground = true;
    _clearCatchUpAlerts();
    _service?.resumePresence();
    notePresenceActivity('visible');
    _onViewOpened(_ref.read(appStateProvider).view);
    _markOpenThreadSeen();
    // Re-pull the full D1 backlog on every resume, even if the socket never dropped; throttled and idempotent.
    unawaited(_afterPoolLive(() {
      if (_liveGap.pending) {
        unawaited(_catchUpLiveGap());
      } else {
        unawaited(_backfillFromD1OnReconnect());
      }
    }));
    _ref.read(appStateProvider.notifier).markVisibleColumnsRead();
    unawaited(pullReadState());
    unawaited(_reconcileShopPurchases());
    unawaited(_reconcilePendingZaps());
  }

  void onAppLeftForeground() {
    if (_suspended) return;
    _service?.pausePresence();
  }

  void onNetworkChanged() {
    _ref.read(networkDownProvider.notifier).state = false;
    _callNetworkHandler?.call();
    if (_suspended) return;
    _service?.networkChanged();
  }

  void onNetworkLost() {
    _ref.read(networkDownProvider.notifier).state = true;
    if (_suspended) return;
    _service?.networkLost();
  }

  /// Pauses the geo-relay keep-alive unless [keepConnectionsAlive], and flushes a pending settings publish.
  void onAppPaused({bool keepConnectionsAlive = false, bool backgrounded = true}) {
    if (_suspended) return;
    _appInForeground = false;
    if (backgrounded) _service?.appBackgrounded();
    _stopGeoPresenceSend();
    if (_botChannelRuns.isNotEmpty) _botChannelRunsSave();
    if (backgrounded) {
      _lossAtMs = DateTime.now().millisecondsSinceEpoch;
      _liveGap.note();
    }
    if (!keepConnectionsAlive) {
      _service?.stopGeoRelayKeepAlive();
    }
    // Only when queued, since this also runs on transient `inactive` states.
    if (_settingsSyncTimer != null) flushSettingsSyncNow();
    if (_replayReadStateTimer != null) unawaited(_flushReplayReadState());
    if (backgrounded && _cache != null && !PanicWipe.inProgress) {
      _flushTimer?.cancel();
      _flushScheduled = false;
      unawaited(_flush());
      unawaited(_saveVerifiedIdsIfChanged());
    } else if (!backgrounded &&
        !PanicWipe.inProgress &&
        DateTime.now().difference(_verifiedWrittenAt) >= verifiedInactiveGap) {
      unawaited(_checkpointVerifiedIds());
    }
  }

  /// During a background catch-up, the timestamp a message must beat to notify; null otherwise.
  int? _catchUpAlertCutoffMs;

  final Set<Object> _catchUpAlertHolds = <Object>{};

  void _endCatchUpAlerts(Object hold) {
    if (_catchUpAlertHolds.remove(hold) && _catchUpAlertHolds.isEmpty) {
      _catchUpAlertCutoffMs = null;
    }
  }

  void _clearCatchUpAlerts() {
    _catchUpAlertHolds.clear();
    _catchUpAlertCutoffMs = null;
  }

  Future<void> _endCatchUpAlertsAfter(
      Object hold, List<Future<void>> work, Duration limit) async {
    final until = DateTime.now().add(limit);
    try {
      await Future.wait([for (final f in work) f.catchError((Object _) {})])
          .timeout(limit);
      final left = until.difference(DateTime.now());
      if (_pmPieceHolds.isNotEmpty && left > Duration.zero) {
        await Future<void>.delayed(pmPieceHold < left ? pmPieceHold : left);
      }
    } catch (_) {}
    _endCatchUpAlerts(hold);
  }

  static Future<T?> awaitBootValue<T>(
    T? Function() read, {
    required bool Function() booting,
    required Duration limit,
    Duration poll = const Duration(milliseconds: 100),
  }) async {
    var value = read();
    final polls = limit.inMilliseconds ~/ poll.inMilliseconds;
    for (var i = 0; value == null && booting() && i < polls; i++) {
      await Future<void>.delayed(poll);
      value = read();
    }
    return value;
  }

  Future<bool> runBackgroundCatchUp({
    Duration budget = const Duration(seconds: 20),
  }) async {
    final deadline = DateTime.now().add(budget);
    if (!hasChosenIdentity(_ref.read(keyValueStoreProvider))) return false;
    final sync = await awaitBootValue<StorageSync>(
      () => _storageSync,
      booting: () => _started,
      limit: budget * 0.6,
    );
    // Not booted: nothing to pull; the next window retries.
    if (sync == null) return false;
    if (!_ref.read(settingsProvider).notificationsEnabled) return false;

    final kv = _ref.read(keyValueStoreProvider);
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    final background = !_lifecycleActive();
    final hold = Object();
    if (background) {
      final storedSec =
          kv.getInt(StorageKeys.backgroundCatchUpTs, defaultValue: 0);
      _catchUpAlertCutoffMs = catchUpCutoffMs(
        storedWatermarkMs: storedSec > 0 ? storedSec * 1000 : 0,
        nowMs: nowMs,
      );
      _catchUpAlertHolds.add(hold);
      _appInForeground = false;
    }
    var finished = true;
    final lateWork = <Future<void>>[];

    /// Runs a stage only if [needs] remains; [cap] bounds its share so a slow stage can't starve later ones.
    Future<void> stage(
      Future<void> Function() work, {
      required Duration needs,
      Duration? cap,
    }) async {
      final left = deadline.difference(DateTime.now());
      if (left < needs) {
        finished = false;
        return;
      }
      final slice = (cap != null && cap < left) ? cap : left;
      final running = work();
      try {
        await running.timeout(slice);
      } on TimeoutException {
        finished = false;
        lateWork.add(running);
      } catch (_) {
        finished = false;
      }
    }

    try {
      await stage(
        () async {
          await Future.wait([
            _restorePmArchive(sync),
            _backfillGroupArchive(),
          ]);
          if (sync.durableIdentity && !sync.pmRestoreReached) {
            throw StateError('pm restore incomplete');
          }
        },
        needs: const Duration(seconds: 2),
        cap: budget * 0.6,
      );
      await stage(
        _catchUpChannelMentions,
        needs: const Duration(seconds: 4),
        cap: budget * 0.3,
      );
      await stage(
        _catchUpProfileZaps,
        needs: const Duration(seconds: 2),
      );
    } finally {
      if (background) {
        if (lateWork.isEmpty && _pmPieceHolds.isEmpty) {
          _endCatchUpAlerts(hold);
        } else {
          unawaited(_endCatchUpAlertsAfter(hold, lateWork, budget));
        }
        if (finished) {
          await kv.setInt(StorageKeys.backgroundCatchUpTs, nowMs ~/ 1000);
        }
      }
    }
    return true;
  }

  bool _lifecycleActive() {
    try {
      return WidgetsBinding.instance.lifecycleState ==
          AppLifecycleState.resumed;
    } catch (_) {
      return false;
    }
  }

  /// Restores joined channels and routes each restored event to [_maybeNotifyChannel] via [onRestored].
  Future<void> _catchUpChannelMentions() async {
    final joined = <String>{
      for (final c in _ref.read(appStateProvider).channels)
        if (c.key.isNotEmpty) c.key,
    };
    if (joined.isEmpty) return;
    final lastSec = _ref
        .read(keyValueStoreProvider)
        .getInt(StorageKeys.backgroundCatchUpTs, defaultValue: 0);
    final started = DateTime.now().millisecondsSinceEpoch;
    final nowSec = started ~/ 1000;
    final sinceSec =
        lastSec > 600 ? max(lastSec - 600, nowSec - 2 * 3600) : 0;
    final quiet = await _channelsQuietSince(joined, sinceSec);
    joined.removeWhere((k) => quiet.contains(k.toLowerCase()));
    if (joined.isEmpty) return;
    await _backfillChannelArchivesFor(
      joined,
      // Forced, or the 60s freshness window could skip the fetch entirely.
      force: true,
      sinceSec: sinceSec,
      onRestored: (ev) {
        if (ev.kind != EventKind.geoChannel &&
            ev.kind != EventKind.namedChannel) {
          return;
        }
        _maybeNotifyChannel(ev);
      },
    );
    if (joined.every(
        (k) => (_archiveRestoredAt[k.toLowerCase()] ?? 0) < started)) {
      throw StateError('channel catch-up incomplete');
    }
  }

  Future<Set<String>> _channelsQuietSince(
      Iterable<String> keys, int sinceSec) async {
    final sync = _storageSync;
    if (sync == null) return const {};
    try {
      final marks = await sync
          .channelLatest(keys.where((k) => !isMeshOnlyChannel(k)))
          .timeout(const Duration(seconds: 10));
      return {
        for (final e in marks.entries)
          if (e.value.atSec == 0 ||
              (e.value.atSec < sinceSec &&
                  e.value.storedMs < sinceSec * 1000))
            e.key,
      };
    } catch (_) {
      return const {};
    }
  }

  /// Profile zap receipts, cheapest and least urgent, so last.
  Future<void> _catchUpProfileZaps() async {
    final selfPk = _identity?.pubkey;
    final zapArchive = _zapArchive;
    if (selfPk == null || zapArchive == null) return;
    final appState = _ref.read(appStateProvider.notifier);
    await zapArchive.backfill(
      [selfPk],
      'profile',
      (receipt) => _onPublicZapReceipt(receipt, appState),
    );
  }

  /// In-flight backfill per channel, so concurrent triggers share it; empty results let a waiter re-run.
  final Map<String, Future<bool>> _channelBackfillInFlight =
      <String, Future<bool>>{};

  // D1 profile backfill.

  /// Pubkeys queued for a batched `profile-get`, deduped per flush window.
  final List<String> _profileBackfillQueue = <String>[];
  final Set<String> _profileBackfillQueued = <String>{};
  Timer? _profileBackfillTimer;

  /// Resolves D1 profiles for a list of pubkeys so each row shows its avatar.
  void ensureProfiles(Iterable<String> pubkeys) {
    for (final pk in pubkeys) {
      _maybeBackfillProfiles(pk);
    }
  }

  /// Queues [pubkey] for a debounced (~400ms) batched D1 profile fetch; no-op when unneeded.
  void _maybeBackfillProfiles(String? pubkey) {
    if (pubkey == null || pubkey.length != 64) return;
    if (_storageSync == null) return;
    final self = _service?.selfPubkey ?? _identity?.pubkey;
    if (pubkey == self) return;
    if (_ref.read(appStateProvider).blockedUsers.contains(pubkey)) return;
    if (_isOwnOtherKey(pubkey)) return;
    // Key on the avatar, not profile existence, so picture-less stubs don't block backfill.
    final known = _ref.read(appStateProvider).users[pubkey];
    final pic = known?.profile?.picture;
    if (pic != null &&
        pic.isNotEmpty &&
        (!isPlaceholderNym(known?.nym) ||
            _ref.read(appStateProvider).hasKind0(pubkey))) {
      return;
    }
    // Re-attempt avatar-less users at most every 5 minutes.
    final now = DateTime.now().millisecondsSinceEpoch;
    final last = _profileBackfillAttemptedAt[pubkey];
    if (last != null && now - last < 5 * 60 * 1000) return;
    _profileBackfillAttemptedAt[pubkey] = now;
    if (_profileBackfillAttemptedAt.length > 5000) {
      _profileBackfillAttemptedAt
          .remove(_profileBackfillAttemptedAt.keys.first);
    }
    if (!_profileBackfillQueued.add(pubkey)) return;
    _profileBackfillQueue.add(pubkey);
    _profileBackfillTimer ??= Timer(
      const Duration(milliseconds: 400),
      _flushProfileBackfill,
    );
  }

  /// Per-pubkey last backfill attempt (ms).
  final Map<String, int> _profileBackfillAttemptedAt = {};

  final Map<String, int> _kind0RefetchAt = {};
  final Map<String, int> _kind0Refetch = {};

  void _refetchKind0(String pubkey) {
    if (pubkey.length != 64) return;
    final self = _service?.selfPubkey ?? _identity?.pubkey;
    if (pubkey == self) return;
    final state = _ref.read(appStateProvider);
    if (state.blockedUsers.contains(pubkey)) return;
    if (_isOwnOtherKey(pubkey)) return;
    final now = DateTime.now().millisecondsSinceEpoch;
    final last = _kind0RefetchAt[pubkey];
    if (last != null && now - last < 60 * 60 * 1000) return;
    _kind0RefetchAt.remove(pubkey);
    _kind0RefetchAt[pubkey] = now;
    if (_kind0RefetchAt.length > 5000) {
      _kind0RefetchAt.remove(_kind0RefetchAt.keys.first);
    }
    _kind0Refetch[pubkey] = state.users[pubkey]?.profile?.kind0Ts ?? 0;
    if (!_profileBackfillQueued.add(pubkey)) return;
    _profileBackfillQueue.add(pubkey);
    _profileBackfillTimer ??= Timer(
      const Duration(milliseconds: 400),
      _flushProfileBackfill,
    );
  }

  /// Drains the queue through [resolveProfiles]; best-effort.
  void _flushProfileBackfill() {
    _profileBackfillTimer = null;
    if (_profileBackfillQueue.isEmpty) return;
    final batch = List<String>.from(_profileBackfillQueue);
    _profileBackfillQueue.clear();
    _profileBackfillQueued.clear();
    unawaited(resolveProfiles(batch));
  }

  /// Replays a channel's D1 archive through live ingest; [force] skips the 60s window; [onRestored] sees each event.
  Future<void> _backfillChannelArchive(String channelKey,
      {bool force = true,
      int sinceSec = 0,
      void Function(NostrEvent event)? onRestored}) async {
    final sync = _storageSync;
    if (sync == null || channelKey.isEmpty) return;
    if (isMeshOnlyChannel(channelKey)) return;
    final name = channelKey.toLowerCase();
    final inFlight = _channelBackfillInFlight[name];
    if (inFlight != null) {
      // Await the running fetch; on empty/failed results re-run unless another waiter already did.
      final produced = await inFlight;
      if (produced || _channelBackfillInFlight.containsKey(name)) return;
    }
    final run = _runChannelBackfill(name, channelKey, sync,
        force: force, sinceSec: sinceSec, onRestored: onRestored);
    _channelBackfillInFlight[name] = run;
    try {
      await run;
    } finally {
      // Clear only our own entry; a re-running waiter may have replaced it.
      if (identical(_channelBackfillInFlight[name], run)) {
        _channelBackfillInFlight.remove(name);
      }
    }
  }

  final Map<String, int> _pollFetchedAt = {};

  Future<bool> fetchChannelPolls(String channel) async {
    final name = channel.toLowerCase();
    final sync = _storageSync;
    if (sync == null || name.isEmpty || isMeshOnlyChannel(name)) return false;
    final now = DateTime.now().millisecondsSinceEpoch;
    if ((_pollFetchedAt[name] ?? 0) > now - 60000) return false;
    _pollFetchedAt[name] = now;
    final ok = await _runChannelBackfill(name, channel, sync,
        force: true, whole: true, sinceSec: 1);
    if (!ok) _pollFetchedAt.remove(name);
    return ok;
  }

  /// One `channel-get` attempt; returns whether it produced events; never throws.
  Future<bool> _runChannelBackfill(
      String name, String channelKey, StorageSync sync,
      {required bool force,
      bool whole = false,
      int sinceSec = 0,
      void Function(NostrEvent event)? onRestored}) async {
    try {
      // Time-bound the fetch (10s → empty) so an orphaned request can't pin the slot; empty tells waiters to retry.
      final startedAt = DateTime.now().millisecondsSinceEpoch;
      var answered = false;
      final events = await sync
          .channelGet([name],
              force: force,
              sinceSec: sinceSec,
              cover: !whole, onResult: (ok) {
        answered = ok;
        _ref.read(appStateProvider.notifier).setChannelArchiveAvailable([name], ok);
      })
          .timeout(
        const Duration(seconds: 10),
        onTimeout: () => const <Map<String, dynamic>>[],
      );
      if (answered) {
        _archiveRestoredAt[name] = startedAt;
        _archiveFailedAt.remove(name);
      } else {
        _archiveFailedAt[name] = DateTime.now().millisecondsSinceEpoch;
      }
      final selfPk = _identity?.pubkey;
      final appState = _ref.read(appStateProvider.notifier);
      final restored = (await verifiedRows(events, _verifyArchived,
              onBlob: appState.noteDroppedBlobId))
          .where((ev) =>
              !appState.dropsEncryptedBlob(ev) &&
              !archivedSpam(ev, selfPk,
                  enabled: appSpamFilterEnabled,
                  aggressive: appSpamFilterAggressive))
          .toList();
      // One emit for the whole archive page.
      appState.runBatched(() {
        for (final ev in restored) {
          try {
            eventProvenance.recordLocal(ev, 'NYMCHAT ARCHIVE');
            // Historical by provenance.
            appState.ingestEvent(ev, historical: true);
            final blockedAuthor = ev.pubkey != selfPk &&
                _ref.read(appStateProvider).blockedUsers.contains(ev.pubkey);
            if (!blockedAuthor &&
                (ev.kind == EventKind.geoChannel ||
                    ev.kind == EventKind.namedChannel)) {
              _observeMessageTrust(ev);
              _maybeBackfillProfiles(ev.pubkey);
            }
            if (onRestored != null) {
              try {
                onRestored(ev);
              } catch (_) {
                // A hook failure must not abort the archive replay.
              }
            }
          } catch (_) {
            // Skip a malformed archived event.
          }
        }
      });
      // Zap badges for restored history, including older cached messages.
      _backfillZapReceiptsFor('#$channelKey', scope: 'channel');
      return answered || events.isNotEmpty;
    } catch (_) {
      // Best-effort: live subscription continues regardless.
      return false;
    }
  }

  Future<GeoPeekSummary?> peekGeohash(String geohash,
      {bool Function()? isCancelled}) async {
    final sync = _storageSync;
    final gh = geohash.toLowerCase();
    if (sync == null || !isGeoGeohash(gh)) return null;
    bool stop() => isCancelled?.call() ?? false;
    List<Map<String, dynamic>>? read;
    try {
      read = await sync.channelPeek(gh).timeout(const Duration(seconds: 10));
    } on TimeoutException {
      read = null;
    }
    if (stop()) return null;
    final rows = read ?? const <Map<String, dynamic>>[];
    final selfPk = _identity?.pubkey;
    final verified = (await verifiedRows(rows, _verifyArchived))
        .where((ev) => !archivedSpam(ev, selfPk,
            enabled: appSpamFilterEnabled,
            aggressive: appSpamFilterAggressive))
        .toList();
    if (stop()) return null;
    final state = _ref.read(appStateProvider);
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    final roomBlocked = state.isChannelBlockedKey(gh);
    final posts = <String, Set<String>>{};
    for (final ev in verified) {
      posts.putIfAbsent(ev.pubkey, () => <String>{}).add(ev.id);
      appAttestRegistry.ingest(ev, appAttestAuthority);
    }
    bool held(NostrEvent ev) =>
        ev.pubkey != selfPk &&
        state.firstMsgHeldEvent(ev, posts: posts[ev.pubkey]?.length ?? 0);
    return summarizeGeoPeek(
      [
        for (final ev in verified)
          if (!roomBlocked &&
              !held(ev) &&
              !state.isRefHidden(
                  pubkey: ev.pubkey,
                  author: receivedNymBase(ev.tagValue('n'), ev.pubkey),
                  body: ev.content,
                  quoted: Message.quotedFromTags(ev.tags),
                  people: botAskerOf(ev)))
            {
              ...ev.toJson(),
              'content': state.stripBlockedQuotes(
                  ev.content, Message.quotedFromTags(ev.tags)),
            },
        if (!roomBlocked) ..._peekHeldEvents(state, gh, nowMs ~/ 1000),
      ],
      geohash: gh,
      nowSec: nowMs ~/ 1000,
      blocked: state.blockedUsers,
      localOnline: [
        for (final u in state.users.values)
          if (u.onlineIn(gh, nowMs) && !state.isPersonHidden(u.pubkey, u.nym))
            u.pubkey,
      ],
      capped: geoPeekCapped(rows),
      partial: read == null,
      verifyLabel: tr(kBitchatVerifyLabel),
    );
  }

  static final RegExp _peekEventId = RegExp(r'^[0-9a-f]{64}$');

  List<Map<String, dynamic>> _peekHeldEvents(
      AppState state, String gh, int nowSec) {
    final list = state.messages['#$gh'];
    if (list == null || list.isEmpty) return const [];
    final canFilter = channelFilterActive(state);
    final floor = channelWindowFloorSec();
    return [
      for (final m in list)
        if (!m.isPM &&
            !m.isGroup &&
            !m.optimistic &&
            m.deliveryStatus != DeliveryStatus.failed &&
            m.createdAt >= floor &&
            _peekEventId.hasMatch(m.id) &&
            (m.geohash ?? '').toLowerCase() == gh &&
            channelMessageShown(state, m, list,
                canFilter: canFilter, nowSec: nowSec))
          {
            'id': m.id,
            'pubkey': m.pubkey,
            'created_at': m.createdAt,
            'kind': 20000,
            'tags': [
              ['g', gh],
              ['n', m.author],
            ],
            'content':
                state.stripBlockedQuotes(m.content, m.quoted),
          },
    ];
  }

  /// Restores other members' group messages from the ephemeral-key D1 inbox; one pass at a time, idempotent.
  Future<void> _backfillGroupArchive({bool force = false}) async {
    final sync = _storageSync;
    final groups = _groups;
    final service = _service;
    if (sync == null || groups == null || service == null) return;
    final anon = _anonBotPubkeys().toSet();
    final groupKeys = [
      for (final k in groups.allEphemeralPubkeys())
        if (!anon.contains(k)) k,
    ];
    await Future.wait([
      if (groupKeys.isNotEmpty)
        sync
            .pmInboxRestore(groupKeys,
                replay: _replayArchiveAwait, force: force)
            .catchError((Object _) {}),
      sync
          .pmAnonInboxRestore(_anonBotIdentities(),
              replay: _replayArchiveAwait, force: force)
          .catchError((Object _) {}),
    ]);
  }

  List<({String pk, Uint8List sk})> _anonBotIdentities() {
    try {
      final st = _ref.read(botChatControllerProvider.notifier).anon.state;
      if (st == null) return const [];
      return [
        for (final id in [if (st.current != null) st.current!, ...st.prev])
          (pk: id.pk, sk: id.sk),
      ];
    } catch (_) {
      return const [];
    }
  }

  /// Completes once the boot settings restore settles, so onboarding sees synced flags before deciding.
  Future<void> get settingsHydrated => _settingsHydratedC.future;

  /// Starts completed so tests never block; [init] re-arms it synchronously before any await.
  Completer<void> _settingsHydratedC = Completer<void>()..complete();
  Timer? _settingsHydratedFallback;

  /// Merges cross-device settings, then restores the PM backlog for durable identities; best-effort.
  Future<void> _bootStorageSync() async {
    final sync = _storageSync;
    if (sync == null) {
      // No durable login means no remote settings; onboarding may proceed.
      _markSettingsHydrated();
      return;
    }
    // 10s fallback releases only the onboarding gate, never the save gate, so defaults can't clobber D1.
    _settingsHydratedFallback ??=
        Timer(const Duration(seconds: 10), _releaseOnboardingGate);
    // `_mergeRemoteSettings` marks hydration in its own `finally`.
    await _mergeRemoteSettingsWithRetry(sync);
    // Needs a settled settings read to tell "no record" from "could not look".
    await _ensurePqRoot();
    await _restorePmArchive(sync);
    unawaited(sync.restoreDeposits());
    // Profile zap receipts are keyed on the recipient pubkey.
    final selfPk = _identity?.pubkey;
    if (selfPk != null && _zapArchive != null) {
      final appState = _ref.read(appStateProvider.notifier);
      unawaited(_zapArchive!.backfill(
        [selfPk],
        'profile',
        (receipt) => _onPublicZapReceipt(receipt, appState),
      ));
    }
    // Restore D1-archived emoji packs that are no longer on relays.
    unawaited(_restoreEmojiFromD1(sync));
    // Load our own shop record so cosmetics apply on a fresh device; any signable identity qualifies.
    final id = _identity;
    final signer = _signer;
    if (id != null && (signer != null || id.privkey != null)) {
      unawaited(_ref.read(shopControllerProvider.notifier).loadFromServer(
          ShopIdentity(
              pubkey: id.pubkey, privkey: id.privkey, signer: signer)));
      // Finalize shop purchases that settled while closed.
      unawaited(_reconcileShopPurchases());
      unawaited(_reconcilePendingZaps());
    }
  }

  // Shop NIP-57 receipt fallback.

  Subscription? _shopReceiptSub;
  Timer? _shopReceiptTimer;
  Completer<Object>? _shopReceiptCompleter;

  /// Waits for a zap receipt matching [bolt11] for shop buys without a verify URL; the receipt JSON, or false after 180s.
  Future<Object> listenForShopReceipt(String bolt11) {
    clearShopReceiptWait();
    final completer = Completer<Object>();
    _shopReceiptCompleter = completer;
    final service = _service;
    if (service == null || bolt11.isEmpty) {
      completer.complete(false);
      _shopReceiptCompleter = null;
      return completer.future;
    }
    final want = bolt11.toLowerCase();
    final sub = service.pool.subscribe([
      NostrFilter(
        kinds: const [EventKind.zapReceipt],
        since: DateTime.now().millisecondsSinceEpoch ~/ 1000 - 60,
        limit: 25,
        tags: {
          'p': const [nymbotPubkey],
        },
      ),
    ]);
    service.markLiveSubscription(sub);
    _shopReceiptSub = sub;
    sub.events.listen((event) {
      final bolt = event.tagValue('bolt11');
      if (bolt == null || bolt.toLowerCase() != want) return;
      if (_shopReceiptCompleter == completer && !completer.isCompleted) {
        clearShopReceiptWait(result: event.toJson());
      }
    }, onError: (_) {});
    // 180s timeout
    _shopReceiptTimer = Timer(const Duration(seconds: 180), () {
      if (_shopReceiptCompleter == completer && !completer.isCompleted) {
        clearShopReceiptWait(result: false);
      }
    });
    return completer.future;
  }

  /// Cancels the receipt wait; [result] resolves any in-flight [listenForShopReceipt].
  void clearShopReceiptWait({Object result = false}) {
    _shopReceiptSub?.close();
    _shopReceiptSub = null;
    _shopReceiptTimer?.cancel();
    _shopReceiptTimer = null;
    final completer = _shopReceiptCompleter;
    _shopReceiptCompleter = null;
    if (completer != null && !completer.isCompleted) {
      completer.complete(result);
    }
  }

  /// Re-verifies persisted pending zap invoices that may have settled while the process was evicted.
  Future<void> _reconcilePendingZaps() async {
    final identity = _identity;
    if (identity == null) return;
    List<Map<String, dynamic>> entries;
    try {
      entries = _ref
          .read(shopControllerProvider.notifier)
          .pendingPurchasesOfKind('zap');
    } catch (_) {
      return;
    }
    if (entries.isEmpty) return;
    final api = ApiClient();
    try {
      for (final entry in entries) {
        final pr = entry['pr']?.toString() ?? '';
        final messageId = entry['messageId']?.toString() ?? '';
        final invoiceId = entry['invoiceId']?.toString() ?? '';
        final groupId = entry['groupId']?.toString();
        final pmPeer = entry['pmPeer']?.toString();
        final chat = groupId == null && pmPeer == null
            ? null
            : (groupId: groupId, peer: pmPeer);
        if (pr.isEmpty || invoiceId.isEmpty) continue;
        if (messageId.isEmpty && chat == null) continue;
        bool paid;
        try {
          paid = await api.zapVerify(
            pr: pr,
            verifyUrl: entry['verify']?.toString(),
            providerPubkey: entry['providerPubkey']?.toString(),
          );
        } catch (_) {
          continue; // Leave it for the next foreground.
        }
        if (!paid) continue;
        try {
          _ref
              .read(shopControllerProvider.notifier)
              .removePendingPurchase(invoiceId);
        } catch (_) {}
        final amount = (entry['amount'] as num?)?.toInt() ?? 0;
        if (amount <= 0) continue;
        final recipient = entry['recipientPubkey']?.toString() ?? '';
        if (messageId.isEmpty) {
          unawaited(announcePrivateProfileZap(
              recipientPubkey: recipient, bolt11: pr));
          continue;
        }
        _ref.read(appStateProvider.notifier).recordMessageZap(
              messageId: messageId,
              zapperPubkey: identity.pubkey,
              amountSats: amount,
              dedupKey: ZapLogic.dedupKey(bolt11: pr, eventId: ''),
            );
        if (recipient.isEmpty) continue;
        unawaited(announceMessageZap(
          messageId: messageId,
          recipientPubkey: recipient,
          bolt11: pr,
          originalKind: entry['originalKind']?.toString(),
          chat: chat,
        ));
      }
    } finally {
      api.dispose();
    }
  }

  Future<void> _reconcileShopPurchases() async {
    final id = _identity;
    final signer = _signer;
    if (id == null || (signer == null && id.privkey == null)) return;
    try {
      await _ref
          .read(shopControllerProvider.notifier)
          .reconcilePendingPurchases(
            ShopIdentity(
                pubkey: id.pubkey, privkey: id.privkey, signer: signer),
            gifterNym: id.nym,
          );
    } catch (_) {
      // Left for the next foreground.
    }
  }

  /// True when the last `settings-get` failed or hasn't run; reconnect retries it, as groups and keys depend on it.
  bool _settingsGetFailed = true;

  /// Retries for a failed boot `settings-get`, backing off 2s, 4s, 8s, 16s.
  static const int _settingsLoadMaxRetries = 4;

  /// Boot settings restore with bounded retries, since the save gate stays shut (dropping edits) until a load succeeds.
  Future<void> _mergeRemoteSettingsWithRetry(StorageSync sync) async {
    for (var attempt = 0; attempt <= _settingsLoadMaxRetries; attempt++) {
      if (attempt > 0) {
        await Future<void>.delayed(
            Duration(milliseconds: 2000 << (attempt - 1)));
        // A logout or identity switch replaced the sync client; don't restore the old account over it.
        if (_storageSync != sync) return;
      }
      await _mergeRemoteSettings(sync);
      if (!_settingsGetFailed) return;
    }
  }

  Future<void> _mergeRemoteSettings(StorageSync sync,
      {SettingsReadMode mode = SettingsReadMode.full}) async {
    try {
      final result = await sync.settingsGet(mode: mode);
      if (result != null && result.rootOnly) return;
      if (result == null) {
        // Load failed: keep the save gate shut so defaults can't overwrite unread D1 rows; release only onboarding.
        _settingsGetFailed = true;
        _noteSettingsSync(loadFailed: true);
        _releaseOnboardingGate();
        return;
      }
      _settingsGetFailed = false;
      _noteSettingsSync(loadFailed: false, ok: true);
      // Every completed read re-asks §6; cheap once settled.
      unawaited(_ensurePqRoot());
      _remoteApplyDepth++;
      try {
        _applyRemoteSettingsResult(sync, result);
      } finally {
        _remoteApplyDepth--;
        _rememberSyncedBaseline();
      }
      final kv = _ref.read(keyValueStoreProvider);
      final lastTs =
          int.tryParse(kv.getString(StorageKeys.lastSettingsSyncTs) ?? '0') ??
              0;
      // Stored ts is seconds, newestTs is ms; only ever advance.
      final newestSec = result.newestTs ~/ 1000;
      if (newestSec > lastTs) {
        kv.setString(StorageKeys.lastSettingsSyncTs, '$newestSec');
      }
      // Load succeeded: only now open the outbound-save gate.
      _markSettingsHydrated();
      await _snapshotSettingsRows(sync);
      final soon = _settingsWriteBackSoon;
      _settingsWriteBackSoon = false;
      if (sync.needsReconcile) {
        _reconcileSettingsSync(
            soon ? prefSyncDebounce : const Duration(seconds: 5));
      }
    } catch (_) {
      // Best-effort; retried on reconnect with the save gate still closed.
      _settingsGetFailed = true;
      _releaseOnboardingGate();
    } finally {
      if (_backfillAfterApply) {
        _backfillAfterApply = false;
        unawaited(_backfillGroupArchive());
      }
    }
  }

  bool _backfillAfterApply = false;

  void _applyRemoteSettingsResult(
      StorageSync sync, SettingsLoadResult result) {
    final notif = result.notificationsPayload;
    if (notif != null) {
      _applyNotificationsSync(notif);
    }
    final readState = result.readStatePayload;
    if (readState != null) _applyReadStateRow(readState);
    _applySyncExtras({
      if (result.callHistory != null) 'callHistory': result.callHistory,
      if (result.groupTools != null) 'groupTools': result.groupTools,
    });
    _applyGroupSync(result);
    final saved = result.savedMessages;
    if (saved != null) {
      try {
        _ref.read(chatToolsProvider).applyRemoteSaved(saved);
      } catch (_) {}
    }
    final pinnedChats = result.pinnedChats;
    if (pinnedChats != null) {
      try {
        _ref.read(chatNavProvider).applyRemotePinned(pinnedChats);
      } catch (_) {}
    }
    final sidebarFolders = result.sidebarFolders;
    if (sidebarFolders != null) {
      try {
        _ref.read(sidebarFoldersProvider).applyRemote(sidebarFolders);
      } catch (_) {}
    }
    final groupInvites = result.groupInvites;
    if (groupInvites != null) _applyRemoteGroupInvites(groupInvites);
    final lockedChats = result.lockedChats;
    if (lockedChats != null) {
      try {
        _ref.read(chatLockProvider).applyRemote(lockedChats);
      } catch (_) {}
    }
    _applyAwaySync(result.awayStatus);
    final wallet = result.wallet;
    if (wallet != null) {
      try {
        unawaited(_ref.read(walletProvider).applySynced(wallet));
      } catch (_) {}
    }
    if (result.payload.isNotEmpty) {
      _applySyncedSettingsAdditive(result.payload);
      _applySyncedSettings(result.payload);
    }
    if (!result.delta || result.callHistory != null) {
      _reconcileCallsRow(sync, result.callHistory);
    }
  }

  void _reconcileCallsRow(StorageSync sync, Map<String, dynamic>? row) {
    try {
      final calls = _ref.read(callHistoryProvider.notifier);
      if (calls.reconcileRow(row) != 'delete') return;
      sync.callsDeletePending = true;
      unawaited(sync.callsSyncSet(calls.syncPayload()));
    } catch (_) {}
  }

  /// Applies per-group sync (conversations, ephemeral keys, history) from a settings-get; idempotent.
  void _applyGroupSync(SettingsLoadResult result) {
    _applyGroupSyncMaps(
      conversations: result.groupConversations,
      ephemeralKeys: result.groupEphemeralKeys,
      history: result.groupMessageHistory,
    );
    final anon = result.botAnon;
    if (anon != null) applyBotAnonSync(anon);
  }

  void applyBotAnonSync(Map<String, dynamic> payload) {
    try {
      _ref.read(botChatControllerProvider.notifier).anon.applySynced(payload);
    } catch (_) {}
  }

  /// Shared apply for the per-group maps, used by the boot merge and live sync wraps.
  void _applyGroupSyncMaps({
    Map<String, dynamic>? conversations,
    Map<String, dynamic>? ephemeralKeys,
    Map<String, List<dynamic>>? history,
  }) {
    final appState = _ref.read(appStateProvider.notifier);

    // 1) Group conversations → membership/metadata.
    var groupsChanged = false;
    if (conversations != null) {
      conversations.forEach((gid, data) {
        if (data is Map) {
          try {
            if (appState.applyGroupConversationSync(
                gid, data.cast<String, dynamic>())) {
              groupsChanged = true;
            }
          } catch (_) {
            // Skip a malformed group entry.
          }
        }
      });
    }

    // 2) Ephemeral keys → decryption; left groups are skipped so stale blobs can't resurrect deleted keys.
    final groups = _groups;
    var keysAdded = false;
    if (groups != null && ephemeralKeys != null && ephemeralKeys.isNotEmpty) {
      ephemeralKeys.forEach((gid, entry) {
        if (appState.isLeftGroup(gid)) return;
        if (entry is Map) {
          try {
            groups.noteD1Self(gid, entry.cast<String, dynamic>());
            if (groups.mergeEphemeralKeys(gid, entry.cast<String, dynamic>())) {
              keysAdded = true;
            }
            _invitedSeen(gid);
            if (groups.repairDue.remove(gid)) _repairMintedRowSoon(gid);
          } catch (_) {
            // Skip a malformed key entry.
          }
        }
      });
      _applyEphemeralKeys();
    }

    // 3) Group message history → message store.
    if (history != null && history.isNotEmpty) {
      try {
        for (final key in appState.applyGroupHistorySync(history)) {
          _markDirty(key);
        }
      } catch (_) {
        // Best-effort.
      }
    }

    // Persist restored groups and keys so a relaunch works offline.
    if (groupsChanged || keysAdded) _persistGroupStore();

    // New self keys: re-REQ the ephemeral sub and recover the backlog they unlock.
    if (keysAdded) {
      _refreshEphemeralSubscriptions();
      if (_remoteApplyDepth > 0) {
        _backfillAfterApply = true;
      } else {
        unawaited(_backfillGroupArchive());
      }
    }
  }

  /// Live 1059 REQ over our ephemeral pubkeys, since the main filter only has `#p:[self]`; reopened on key changes.
  late final OwnEphemeralSubscription _ownEph = OwnEphemeralSubscription(
    subscribe: _openOwnEphemeralSub,
    pubkeys: _ownEphemeralPubkeys,
  );

  /// Re-registers the ephemeral key set and reopens its REQ; used by Ghost Mode after rotation.
  void refreshEphemeralSubscriptions() => _refreshEphemeralSubscriptions();

  bool anonSuppressSendTo(String pubkey) {
    if (pubkey.isEmpty || !isVerifiedBot(pubkey)) return false;
    try {
      return _ref.read(botChatControllerProvider.notifier).anon.enabled;
    } catch (_) {
      return false;
    }
  }

  bool _isAnonBotPubkey(Object? pubkey) =>
      pubkey is String &&
      pubkey.isNotEmpty &&
      _anonBotPubkeys().contains(pubkey);

  Set<String> _anonBotLane() {
    try {
      return _ref.read(botChatControllerProvider.notifier).anon.laneIds;
    } catch (_) {
      return const <String>{};
    }
  }

  List<String> _anonBotPubkeys() {
    try {
      return _ref.read(botChatControllerProvider.notifier).anon.pubkeys;
    } catch (_) {
      return const <String>[];
    }
  }

  List<({Uint8List sk, Uint8List kemSk, Uint8List kemPk})> _anonBotKeys() {
    try {
      final anon = _ref.read(botChatControllerProvider.notifier).anon;
      final out = <({Uint8List sk, Uint8List kemSk, Uint8List kemPk})>[];
      final st = anon.state;
      if (st == null) return out;
      for (final id in [if (st.current != null) st.current!, ...st.prev]) {
        final kem = anon.kemFor(id);
        if (kem != null) {
          out.add((sk: id.sk, kemSk: kem.secretKey, kemPk: kem.publicKey));
        }
      }
      return out;
    } catch (_) {
      return const [];
    }
  }

  void _applyEphemeralKeys() {
    final service = _service;
    final groups = _groups;
    if (service == null || groups == null) return;
    service.setEphemeralKeys([
      ...groups.allEphemeralSecretKeys(),
      ..._ref.read(ghostModeProvider).secretKeys,
    ]);
    service.setAnonBotKeys(_anonBotKeys());
    // Refreshed alongside the ephemeral keys so rotations and login changes apply on the same tick.
    service.setPqSelfKeys(pqCapable ? pqSelfCandidateKeys() : const []);

    // The D1 settings blob mirrors the relay wrap, so it takes the same keys.
    _storageSync?.setPqSelfKeys(pqCapable ? pqSelfCandidateKeys() : const []);
    // Keyed by the member's real pubkey, not the rotating ephemeral key.
    groups.kemKeyFor = (memberPubkey) {
      final key = _pqRegistry.keyFor(
        memberPubkey,
        nowSec: DateTime.now().millisecondsSinceEpoch ~/ 1000,
        enabled: pqEnabled,
      );
      // Look up unknown members in the background; this message still goes classical to them and reports partial coverage.
      if (key == null) unawaited(ensurePqAnnouncement(memberPubkey));
      return key;
    };
    groups.rootSeededFor = pqPeerIsRootSeeded;
    groups.layeredFor = (memberPubkey) => _pqRegistry.acceptsLayered(
          memberPubkey,
          nowSec: DateTime.now().millisecondsSinceEpoch ~/ 1000,
          enabled: pqEnabled,
        );
  }

  void _refreshEphemeralSubscriptions() {
    if (_service == null || _groups == null) return;
    _applyEphemeralKeys();
    _ownEph.refresh();
  }

  void _rearmEphemeralSubscriptions() {
    if (_service == null || _groups == null) return;
    _applyEphemeralKeys();
    _ownEph.rearm();
  }

  void _ensureOwnEphemeralSub() {
    if (_service == null || _groups == null) return;
    _applyEphemeralKeys();
    _ownEph.ensure();
  }

  List<String> _ownEphemeralPubkeys() {
    final anon = _anonBotPubkeys().toSet();
    return [
      for (final k in [
        ...?_groups?.allEphemeralPubkeys(),
        ..._ref.read(ghostModeProvider).pubkeys,
      ])
        if (!anon.contains(k)) k,
    ];
  }

  Subscription _openOwnEphemeralSub(List<String> pks) {
    final service = _service!;
    final shape = service.ephemeralFilter(pks);
    final sub = service.subscribeEphemeral(
      pks,
      limit: shape.limit,
      since: shape.since,
    );
    sub.events.listen(service.unwrapLiveWrap, onError: (_) {});
    return sub;
  }

  /// The idempotent, additive half of the settings apply, shared by boot, live wraps and offer accepts.
  void _applySyncedSettingsAdditive(Map<String, dynamic> s) =>
      _quietSyncedApply(() => _applySyncedSettingsAdditiveNow(s));

  void _applySyncedSettingsAdditiveNow(Map<String, dynamic> s) {
    // Cross-device notification read state and bell history.
    _applyNotificationsSync(s);
    // Closed PMs: set union plus an independent per-key max time merge.
    final closedPMs = s['closedPMs'];
    final closedTimes = <String, int>{};
    final rawClosedTimes = s['closedPMTimes'];
    if (rawClosedTimes is Map) {
      rawClosedTimes.forEach((k, v) {
        final t = v is num ? v.toInt() : int.tryParse('$v');
        if (t != null && t > 0) closedTimes['$k'] = t;
      });
    }
    if (closedPMs is List || closedTimes.isNotEmpty) {
      try {
        _ref.read(appStateProvider.notifier).mergeClosedPmSync(
              closedPMs is List
                  ? closedPMs.whereType<String>()
                  : const <String>[],
              closedTimes,
            );
        // The outbound payload reads from KV, so persist or the next save republishes the pre-merge set.
        _persistClosedPMs();
      } catch (_) {}
    }
    // Left-group state: KV union plus live-store merge.
    _mergeLeftGroupsFromSync(s['leftGroups'], s['leftGroupTimes']);
    _mergeLeftRolesFromSync(s['leftGroupRoles']);
    // Per-conversation read watermarks.
    _applyChannelLastRead(s['channelLastRead']);
    _applySyncExtras(s);
    final saved = s['savedMessages'];
    if (saved is Map) {
      try {
        _ref.read(chatToolsProvider).applyRemoteSaved(saved);
      } catch (_) {}
    }
    final pinnedChats = s['pinnedChats'];
    if (pinnedChats is Map) {
      try {
        _ref.read(chatNavProvider).applyRemotePinned(pinnedChats);
      } catch (_) {}
    }
    final sidebarFolders = s['sidebarFolders'];
    if (sidebarFolders is Map) {
      try {
        _ref.read(sidebarFoldersProvider).applyRemote(sidebarFolders);
      } catch (_) {}
    }
    final groupInvites = s[GroupInvites.payloadKey];
    if (groupInvites is Map) _applyRemoteGroupInvites(groupInvites);
    final lockedChats = s['lockedChats'];
    if (lockedChats is Map) {
      try {
        _ref.read(chatLockProvider).applyRemote(lockedChats);
      } catch (_) {}
    }
    _applyAwaySync(s['awayStatus']);
    // Per-group categories.
    Map<String, List<dynamic>>? history;
    final rawHistory = s['groupMessageHistory'];
    if (rawHistory is Map) {
      final h = <String, List<dynamic>>{};
      rawHistory.forEach((k, v) {
        if (v is List) h['$k'] = v;
      });
      history = h;
    }
    final rawConversations = s['groupConversations'];
    final rawKeys = s['groupEphemeralKeys'];
    if (rawConversations is Map || rawKeys is Map || history != null) {
      _applyGroupSyncMaps(
        conversations: rawConversations is Map
            ? rawConversations.map((k, v) => MapEntry('$k', v))
            : null,
        ephemeralKeys:
            rawKeys is Map ? rawKeys.map((k, v) => MapEntry('$k', v)) : null,
        history: history,
      );
    }
  }

  /// Applies inbound notification read state (seen keys, last-read time, history); idempotent, never republishes.
  void _applyNotificationsSync(Map<String, dynamic> s) {
    try {
      final notifier = _ref.read(notificationHistoryProvider.notifier);
      final seen = s['seenNotifications'];
      if (seen is Map) {
        notifier.mergeSeenNotifications(seen);
      }
      final lastRead = s['notificationLastReadTime'];
      if (lastRead is num) {
        notifier.adoptNotificationLastReadTime(lastRead.toInt());
      }
      final history = s['notificationHistory'];
      if (history is List && history.isNotEmpty) {
        notifier.mergeHistory(
          history,
          // The answered status is the tombstone for a synced missed call.
          isCallAnswered: (callId) =>
              _ref.read(callServiceProvider).seenCallStatus(callId) ==
              'answered',
        );
      }
    } catch (_) {
      // History store may be unavailable in teardown.
    }
  }

  /// Merges synced left groups into KV and the live store: union ids, newest leave time, drop now-left groups.
  void _mergeLeftRolesFromSync(dynamic roles) {
    if (roles is! Map || roles.isEmpty) return;
    unawaited(_ref
        .read(groupInvitesProvider)
        .mergeLeftRoles(roles, Set<String>.of(_ref.read(appStateProvider.notifier).leftGroups))
        .catchError((_) {}));
  }

  void _mergeLeftGroupsFromSync(dynamic leftGroups, dynamic rawLeftTimes) {
    final appState = _ref.read(appStateProvider.notifier);
    if (leftGroups is List) {
      try {
        final merged = _decodeIdSet(_leftGroupCache[StorageKeys.leftGroups])
          ..addAll(leftGroups.whereType<String>().where((s) => s.isNotEmpty));
        _writeLeftGroupValue(
            StorageKeys.leftGroups, jsonEncode(merged.toList()));
      } catch (_) {}
    }
    if (rawLeftTimes is Map) {
      try {
        final merged =
            _decodeTimes(_leftGroupCache[StorageKeys.leftGroupTimes]);
        rawLeftTimes.forEach((k, v) {
          final t = v is num ? v.toInt() : int.tryParse('$v');
          if (t == null || t <= 0) return;
          if (t > (merged['$k'] ?? 0)) merged['$k'] = t;
        });
        _writeLeftGroupValue(StorageKeys.leftGroupTimes, jsonEncode(merged));
      } catch (_) {}
    }
    // Apply to the live store too, reading back the KV just written.
    if (leftGroups is List || rawLeftTimes is Map) {
      _hydrateLeftGroups(appState);
    }
  }

  Set<String>? _dirtySyncedKeysCache;

  Map<String, String>? _syncedBaseline;

  bool _applyingSynced = false;

  Set<String> get _dirtySyncedKeys {
    final held = _dirtySyncedKeysCache;
    if (held != null) return held;
    final out = <String>{};
    try {
      final raw = _ref
          .read(keyValueStoreProvider)
          .getString(StorageKeys.settingsDirtyKeys);
      final list = raw == null ? null : jsonDecode(raw);
      if (list is List) out.addAll(list.whereType<String>());
    } catch (_) {}
    return _dirtySyncedKeysCache = out;
  }

  void _saveDirtySyncedKeys() {
    try {
      final kv = _ref.read(keyValueStoreProvider);
      final keys = _dirtySyncedKeys;
      if (keys.isEmpty) {
        kv.remove(StorageKeys.settingsDirtyKeys);
      } else {
        kv.setString(
            StorageKeys.settingsDirtyKeys, jsonEncode(keys.toList()..sort()));
      }
    } catch (_) {}
  }

  Map<String, String>? _syncedFlat() {
    try {
      final out = <String, String>{};
      StorageSync.buildSectionPayloads(
        _ref.read(settingsProvider),
        kv: _ref.read(keyValueStoreProvider),
        selfPubkey: _identity?.pubkey,
      ).forEach((_, fields) {
        fields.forEach((k, v) {
          if (k != 'v') out[k] = jsonEncode(v);
        });
      });
      return out;
    } catch (_) {
      return null;
    }
  }

  void _rememberSyncedBaseline() {
    _syncedBaseline = _syncedFlat() ?? _syncedBaseline;
  }

  void _markSettingsDirty() {
    if (_applyingSynced) return;
    try {
      final kv = _ref.read(keyValueStoreProvider);
      SetStamps.observe(kv, StorageSync.syncedSetLists(kv),
          DateTime.now().millisecondsSinceEpoch);
    } catch (_) {}
    final dirty = _dirtySyncedKeys;
    final base = _syncedBaseline;
    final now = _syncedFlat();
    if (base == null || now == null) {
      for (final keys in StorageSync.syncedSectionKeys.values) {
        dirty.addAll(keys);
      }
    } else {
      for (final key in {...base.keys, ...now.keys}) {
        if (base[key] != now[key]) dirty.add(key);
      }
    }
    _saveDirtySyncedKeys();
  }

  @visibleForTesting
  void markSettingsDirtyForTest() => _markSettingsDirty();

  @visibleForTesting
  void loadPqSettingsForTest() => _loadPqSettings();

  @visibleForTesting
  void wireViewOpenedForTest() =>
      _ref.read(appStateProvider.notifier).onViewOpened = _onViewOpened;

  @visibleForTesting
  void pqIngestForTest(String pubkey, String content) => _pqRegistry.ingest(
      pubkey, content,
      nowSec: DateTime.now().millisecondsSinceEpoch ~/ 1000,
      createdAt: DateTime.now().millisecondsSinceEpoch ~/ 1000);

  @visibleForTesting
  void processGiftWrapForTest(GiftWrapUnwrapped u) => _processGiftWrap(u);

  @visibleForTesting
  int get profileZapsSeenForTest => _profileZapReceipts.length;

  void onRumorMessageForTest(GiftWrapUnwrapped u) => _onRumorMessage(
      u,
      _ref.read(appStateProvider.notifier),
      _service?.selfPubkey ?? identity?.pubkey ?? '',
      profileChecked: true);

  void Function()? _pmBlockOff;

  bool _pmBlockExempt(String pk) =>
      PmBlock.canonicalKey(pk) &&
      (_isAnonBotPubkey(pk) || isVerifiedBot(pk));

  bool _pmBlockKeepGroup(String groupId, String pk) {
    if (_ref.read(appStateProvider.notifier).groupById(groupId) != null) {
      return true;
    }
    try {
      return _ref.read(groupToolsProvider).isPendingJoinFrom(groupId, pk);
    } catch (_) {
      return false;
    }
  }

  bool _pmBlockedSender(Map<String, dynamic> rumor, String self,
      {bool verified = false}) {
    final st = PmBlockStore.state;
    if (st.keys.isEmpty) return false;
    return PmBlock.senderHit(st, rumor,
        self: self.isNotEmpty ? self : (identity?.pubkey ?? ''),
        exempt: _pmBlockExempt,
        verified: verified,
        keepGroup: _pmBlockKeepGroup);
  }

  bool _pmBlocked(Map<String, dynamic> rumor, String self,
      {bool verified = false}) {
    final st = PmBlockStore.state;
    if (st.none) return false;
    if (_pmBlockedSender(rumor, self, verified: verified)) return true;
    if (st.empty) return false;
    return PmBlock.rumorHit(st, rumor,
        self: self.isNotEmpty ? self : (identity?.pubkey ?? ''),
        exempt: _pmBlockExempt,
        verified: verified);
  }

  bool _pmBlockedText(String pubkey, String text, {bool verified = false}) {
    final st = PmBlockStore.state;
    if (st.empty) return false;
    if (verified && PmBlock.canonicalKey(pubkey)) {
      final self = _service?.selfPubkey ?? identity?.pubkey ?? '';
      if (pubkey == self || _pmBlockExempt(pubkey)) return false;
    }
    return PmBlock.textHit(st, text);
  }

  bool _pmBlockedMessage(Message m) {
    if (m.isOwn) return false;
    final st = PmBlockStore.state;
    if (st.none) return false;
    final verified = m.senderVerified != false;
    if (st.keys.isNotEmpty &&
        _pmBlockedSender({'pubkey': m.pubkey, 'tags': const <dynamic>[]}, '',
            verified: verified)) {
      return true;
    }
    return _pmBlockedText(m.pubkey, m.content, verified: verified);
  }

  bool _pmBlockedAuthor(String? pubkey) =>
      pubkey != null &&
      PmBlockStore.state.keys.isNotEmpty &&
      _pmBlockedSender({'pubkey': pubkey, 'tags': const <dynamic>[]}, '',
          verified: true);

  void _purgePmBlocked() {
    if (PmBlockStore.state.none) return;
    final appState = _ref.read(appStateProvider.notifier);
    final goneIds = <String>{};
    final changed = appState.purgePmBlocked((m) {
      if (!_pmBlockedMessage(m)) return false;
      goneIds.add(m.id);
      final x = m.nymMessageId;
      if (x != null) goneIds.add(x);
      return true;
    });
    for (final k in changed) {
      _markDirty(k);
    }
    _ref.read(notificationHistoryProvider.notifier).removeWhere((e) =>
        (e.type == 'pm' || e.type == 'group' || e.type == 'group-invite') &&
        ((e.eventId != null && goneIds.contains(e.eventId)) ||
            _pmBlockedAuthor(e.senderPubkey) ||
            _pmBlockedText(e.senderPubkey ?? '', e.body, verified: true) ||
            _pmBlockedText(e.senderPubkey ?? '', e.title, verified: true)));
    try {
      final svc = _ref.read(groupInvitesProvider);
      for (final i in svc.items) {
        final r = i['rumor'];
        final gid = i['gid'];
        if (r is! Map || gid is! String) continue;
        final self = _service?.selfPubkey ?? identity?.pubkey ?? '';
        final rumor = r.cast<String, dynamic>();
        if (_pmBlocked(rumor, self) ||
            _pmBlockedSender(rumor, self, verified: true)) {
          svc.remove(gid);
          _ref
              .read(notificationHistoryProvider.notifier)
              .removeByEventId(GroupInvites.notifyId(gid));
        }
      }
    } catch (_) {}
  }

  @visibleForTesting
  void startChatNavForTest() => _startChatNav();

  @visibleForTesting
  void hydrateClosedPMsForTest() =>
      _hydrateClosedPMs(_ref.read(appStateProvider.notifier));

  @visibleForTesting
  set anonKeysForTest(Set<String> Function() keys) => _anonKeysOverride = keys;

  Set<String> Function()? _anonKeysOverride;

  final Set<String> _giAccepting = <String>{};

  static const int _kHeldCutoffMs = 1 << 52;

  bool _wrapOnAnonKey(GiftWrapUnwrapped u, String self) {
    final to = u.recipient;
    if (to == null || to.isEmpty || to == self) return false;
    final o = _anonKeysOverride;
    if (o != null && o().contains(to)) return true;
    if (_isAnonBotPubkey(to)) return true;
    try {
      return _ref.read(ghostModeProvider).pubkeys.contains(to);
    } catch (_) {
      return false;
    }
  }

  void _regateGroupRumor(GiftWrapUnwrapped u,
      ({bool stale, int? cutoffMs}) gap, bool profileChecked) {
    try {
      runZoned(
          () => _processGiftWrap(u,
              gapOverride: gap, profileChecked: profileChecked),
          zoneValues: {_replayZoneKey: u.fromArchive});
    } catch (_) {}
  }

  Future<void> _groupInviteAfterProfile(GiftWrapUnwrapped u, String sender,
      ({bool stale, int? cutoffMs}) gap) async {
    try {
      await resolveProfiles([sender])
          .timeout(const Duration(milliseconds: 2500), onTimeout: () {});
    } catch (_) {}
    _regateGroupRumor(u, gap, true);
  }

  bool _groupInviteGate(GiftWrapUnwrapped u, String self, bool senderBlocked,
      ({bool stale, int? cutoffMs}) gap, bool profileChecked) {
    final rumor = u.rumor;
    final tags = _tags(rumor);
    final gid = _tagValue(tags, 'g');
    if (gid == null) return true;
    if (_wrapOnAnonKey(u, self)) return false;
    final sender = rumor['pubkey'] as String? ?? '';
    final appState = _ref.read(appStateProvider.notifier);
    final left = appState.isLeftGroup(gid);
    if (_giAccepting.contains(gid) ||
        sender == self ||
        (appState.groupById(gid) != null && !left) ||
        _ref.read(groupToolsProvider).isPendingJoinFrom(gid, sender)) {
      return true;
    }
    if (!u.senderVerified) return false;
    final svc = _ref.read(groupInvitesProvider);
    if (!svc.ready) {
      unawaited(svc.load().then((ok) {
        if (ok) _regateGroupRumor(u, gap, profileChecked);
      }));
      return false;
    }
    final st = _ref.read(appStateProvider);
    final type = _tagValue(tags, 'type');
    final me = self.isNotEmpty ? self : (_identity?.pubkey ?? '');
    if (type == GroupControlType.unban &&
        left &&
        me.isNotEmpty &&
        _tagValue(tags, 'unban') == me) {
      final now = DateTime.now().millisecondsSinceEpoch ~/ 1000;
      final known = appState.groupById(gid);
      final d = svc.unbanNotice({
        'gid': gid,
        'blocked': senderBlocked,
        'hidden': st.isPersonHidden(sender),
        'accept': _ref.read(settingsProvider).acceptPMs,
        'friend': st.isFriend(sender),
        'known': known != null,
        'role': known == null
            ? svc.leftRole(gid, sender)
            : (known.createdBy == sender || known.mods.contains(sender)),
        'it': GroupInvites.inviteTime(rumor['created_at'], now),
        'leftAt': appState.leftGroupTime(gid),
        'now': now,
      });
      if (d['archive'] == true && !senderBlocked) _archiveGiftWrap(u);
      if (d['notice'] == true) {
        _maybeNotifyGroupControl(
          groupId: gid,
          groupName: known == null ? tr('Group') : st.groupLabel(known),
          type: GroupControlType.unban,
          tags: tags,
          senderPubkey: sender,
          ts: (rumor['created_at'] as num?)?.toInt() ?? 0,
          eventId: u.wrapId,
        );
      }
      return false;
    }
    final inviteLike = type == GroupControlType.invite ||
        type == GroupControlType.addMember;
    if (inviteLike &&
        !senderBlocked &&
        !profileChecked &&
        st.nymFiltersActive &&
        isPlaceholderNym(st.users[sender]?.nym)) {
      unawaited(_groupInviteAfterProfile(u, sender, gap));
      return false;
    }
    final now = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final it = GroupInvites.inviteTime(rumor['created_at'], now);
    final gowner = _tagValue(tags, 'gowner');
    final verdict = GroupInvites.gate({
      'anon': false,
      'own': false,
      'joined': false,
      'started': false,
      'blocked': senderBlocked,
      'hidden': st.isPersonHidden(sender),
      'accept': _ref.read(settingsProvider).acceptPMs,
      'friend': st.isFriend(sender),
      'type': type,
      'genesis':
          GroupLogic.verifyGenesis(gid, gowner, _tagValue(tags, 'gnonce')),
      'sender': sender,
      'gowner': gowner,
      'owner': _tagValue(tags, 'owner'),
      'pending': svc.item(gid),
      'it': it,
      'now': now,
      'decision': svc.decision(gid),
      'left': left,
      'leftAt': left ? appState.leftGroupTime(gid) : 0,
      'bytes': GroupInvites.rumorBytes(rumor),
    });
    final v = verdict['v'];
    if (v == 'hold') {
      var bytes = 0;
      try {
        bytes = utf8.encode(jsonEncode(rumor)).length;
      } catch (_) {}
      svc.holdPut(gid, u.wrapId,
          (rumor['created_at'] as num?)?.toInt() ?? 0, bytes, u);
      return false;
    }
    if (v != 'pending-new' && v != 'pending-update') return false;
    final item = GroupInvites.itemFrom({
      'gid': gid,
      'it': it,
      'sender': sender,
      'type': type,
      'rumor': rumor,
      'now': now,
      'left': verdict['left'],
      'wrapId': u.wrapId,
    });
    final friends = [
      for (final i in svc.items)
        if (st.isFriend('${i['by']}')) i['by'],
    ];
    final r = svc.apply(verdict, item, friends);
    if (!r.changed) return false;
    if (!senderBlocked &&
        !u.fromArchive &&
        svc.archiveDecision({
          'verdict': v,
          'boot': verdict['boot'] == true,
          'kept': svc.item(gid) != null,
          'by': sender,
          'now': now,
        })) {
      _archiveGiftWrap(u);
    }
    final backlog = u.fromArchive || gap.stale || _replayed;
    final nd = svc.notifyDecision({
      'verdict': v,
      'now': now,
      'live': GroupInvites.isLive(it, now, backlog),
      'toast': true,
      'by': sender,
    });
    final kept = svc.item(gid);
    if (nd['bell'] == true && kept != null) {
      _notifyGroupInvite(kept, nd['banner'] == true);
    }
    return false;
  }

  void _notifyGroupInvite(Map<String, dynamic> item, bool banner) {
    if (!_notificationsEnabled) return;
    final gid = '${item['gid']}';
    final by = '${item['by']}';
    final it = GroupInvites.toInt(item['it']);
    final name = groupInviteName(item);
    final nym = groupInviteNym(item);
    final history = _ref.read(notificationHistoryProvider.notifier);
    history.removeByEventId(GroupInvites.notifyId(gid));
    _dispatchNotification(
      title: tr('Group invite: {name}', {'name': name}),
      body: item['via'] == 'add'
          ? tr('{nym} added you. Open Group invites to accept or decline.',
              {'nym': isolateNymLabel(nym)})
          : tr('{nym} invited you. Open Group invites to accept or decline.',
              {'nym': isolateNymLabel(nym)}),
      senderPubkey: by,
      isFriend: _ref.read(appStateProvider).isFriend(by),
      isMention: false,
      isGroup: true,
      historyType: 'group-invite',
      route: gid,
      eventId: GroupInvites.notifyId(gid),
      stableId: true,
      tsMs: it > 0 ? it * 1000 : null,
      silent: !banner,
      toastKind: 'invite',
    );
  }

  String groupInviteNym(Map<String, dynamic> item) {
    final by = '${item['by'] ?? ''}';
    if (by.isEmpty) return tr('Group');
    final mask = _ref.read(appStateProvider).personMaskLabel(by);
    return mask.isNotEmpty ? mask : _nymDisplayFor(by);
  }

  String groupInviteName(Map<String, dynamic> item) {
    final st = _ref.read(appStateProvider);
    final by = '${item['by'] ?? ''}';
    final masked = by.isNotEmpty &&
        (st.personMaskLabel(by).isNotEmpty || st.blockedUsers.contains(by));
    return st.groupNameLabel(masked ? '' : '${item['n'] ?? ''}', tr('Group'));
  }

  void _applyRemoteGroupInvites(Map remote) {
    try {
      final svc = _ref.read(groupInvitesProvider);
      unawaited(svc.load().then((ok) {
        if (ok) svc.applyRemote(remote);
      }));
    } catch (_) {}
  }

  Future<bool> publishGroupInvites(Map<String, dynamic> payload) async {
    final sync = _storageSync;
    if (sync == null) return false;
    return sync.groupInvitesSyncSet(payload);
  }

  Future<bool> acceptGroupInvite(String gid,
      {bool open = true, bool notice = true}) async {
    final svc = _ref.read(groupInvitesProvider);
    await svc.load();
    final item = svc.item(gid);
    final rumor = item?['rumor'];
    if (item == null || rumor is! Map) {
      if (notice) showToast(tr('This invite is no longer available.'));
      return false;
    }
    final appState = _ref.read(appStateProvider.notifier);
    final self = _service?.selfPubkey ?? _identity?.pubkey ?? '';
    appState.clearLeftGroup(gid);
    final it = GroupInvites.toInt(item['it']);
    svc.decide(gid, 'a', it);
    _ref
        .read(notificationHistoryProvider.notifier)
        .removeByEventId(GroupInvites.notifyId(gid));
    final held = svc.holdTake(gid);
    final wrapId = '${item['wrapId'] ?? ''}';
    final u = GiftWrapUnwrapped(
      wrapId: wrapId.isNotEmpty ? wrapId : '${rumor['id'] ?? gid}',
      wrapCreatedAt: it,
      rumor: Map<String, dynamic>.of(rumor.cast<String, dynamic>()),
      senderVerified: true,
      isBitchat: false,
    );
    _giAccepting.add(gid);
    try {
      runZoned(
          () => _onRumorMessage(u, appState, self, profileChecked: true),
          zoneValues: {_replayZoneKey: false});
      if (appState.groupById(gid) != null) {
        for (final h in held) {
          if (h is! GiftWrapUnwrapped) continue;
          try {
            runZoned(
                () => _processGiftWrap(h,
                    gapOverride: (stale: false, cutoffMs: _kHeldCutoffMs),
                    profileChecked: true),
                zoneValues: {_replayZoneKey: h.fromArchive});
          } catch (_) {}
        }
      }
    } finally {
      _giAccepting.remove(gid);
    }
    final group = appState.groupById(gid);
    final ok = group != null && !appState.isLeftGroup(gid);
    if (ok) {
      syncSettings(delay: const Duration(seconds: 1));
      if (open) appState.switchView(ChatView.group(gid));
      if (notice) {
        showToast(tr('Joined "{name}".',
            {'name': _ref.read(appStateProvider).groupLabel(group)}));
      }
    } else if (notice) {
      showToast(tr('This invite is no longer available.'));
    }
    return ok;
  }

  bool declineGroupInvite(String gid, {bool block = false}) {
    final svc = _ref.read(groupInvitesProvider);
    final item = svc.item(gid);
    if (item == null) {
      showToast(tr('This invite is no longer available.'));
      return false;
    }
    svc.decide(gid, 'd', GroupInvites.toInt(item['it']));
    svc.remove(gid);
    final by = '${item['by'] ?? ''}';
    if (block &&
        by.isNotEmpty &&
        !_ref.read(appStateProvider).blockedUsers.contains(by)) {
      final nym = groupInviteNym(item);
      blockUser(by);
      showToast(tr('Invite declined. {nym} is blocked.',
          {'nym': isolateNymLabel(nym)}));
    } else {
      showToast(tr('Invite declined.'));
    }
    return true;
  }

  @visibleForTesting
  void setIdentityForTest(Identity identity) => _identity = identity;

  @visibleForTesting
  set groupManagerForTest(GroupManager groups) => _groups = groups;

  Future<void> hydrateGroupStoreForTest() => _hydrateGroupStore();

  @visibleForTesting
  Future<bool> Function(Group group, String content, int nowSec)?
      addMembersSenderForTest;

  @visibleForTesting
  Future<void> Function(Group group)? metadataSenderForTest;

  @visibleForTesting
  Map<String, dynamic> groupLocalBlobForTest(Group g) =>
      _serializeGroupForLocal(g, _ref.read(appStateProvider));

  @visibleForTesting
  List<Message> trimForStoreForTest(List<Message> msgs, int limit) =>
      _trimForStore(msgs, limit);

  @visibleForTesting
  Future<void> Function(NostrEvent event)? botReplyPublishForTest;

  @visibleForTesting
  bool Function(NostrEvent event)? botReplyVerifyForTest;

  @visibleForTesting
  Future<void> Function(NostrEvent event)? botTypingPublishForTest;

  final Map<String, Set<_BotChannelRun>> _botChannelRuns = {};
  final Map<String, Map<String, ({int expires, List<String> askers})>>
      _botTypingRuns = {};
  final Set<String> _botRunsEnded = <String>{};
  bool _botChannelRunsRecovered = false;

  @visibleForTesting
  void botChannelRunsRecoverForTest() => _botChannelRunsRecover();

  @visibleForTesting
  set apiForTest(ApiClient api) => _api = api;

  @visibleForTesting
  Future<void> restoreAllChannelsForTest() => _restoreAllChannelArchives(
      force: true, sinceSec: 0, paced: true, skipCovered: false);

  @visibleForTesting
  set storageSyncForTest(StorageSync sync) => _adoptStorageSync(sync);

  @visibleForTesting
  StorageSync? get liveStorageSyncForTest => _storageSync;

  @visibleForTesting
  set zapArchiveForTest(ZapArchive archive) => _zapArchive = archive;

  @visibleForTesting
  set serviceForTest(NostrService service) {
    _service = service;
    _wireBlobDrops(service);
    _wireSignerHooks(service);
  }

  @visibleForTesting
  Future<void> restorePmArchiveForTest() async {
    final sync = _storageSync;
    if (sync != null) await _restorePmArchive(sync);
  }

  @visibleForTesting
  Future<void> backfillGroupArchiveForTest() => _backfillGroupArchive();

  @visibleForTesting
  void applySyncedForTest(Map<String, dynamic> p) =>
      _applySyncedSettingsNow(p);

  @visibleForTesting
  void applyGroupSyncForTest(
          {Map<String, dynamic>? conversations,
          Map<String, dynamic>? ephemeralKeys}) =>
      _applyGroupSyncMaps(
          conversations: conversations, ephemeralKeys: ephemeralKeys);

  @visibleForTesting
  Future<bool> Function(String to, List<List<String>> tags, String content)?
      sendDirectForTest;

  @visibleForTesting
  void onGiftWrapForTest(GiftWrapUnwrapped u) => _onGiftWrap(u);

  String standaloneBotPubkey = kNymbotPubkey;

  bool _standaloneNymbotWrap(GiftWrapUnwrapped u, String self) {
    final me = self.isNotEmpty ? self : _ref.read(appStateProvider).selfPubkey;
    if (!u.senderVerified || u.isBitchat || me.isEmpty) return false;
    final sender = u.rumor['pubkey'];
    if (sender is! String) return false;
    return isStandaloneNymbotRunWrap(
      sealPubkey: sender,
      sealKind: u.sealKind,
      rumor: u.rumor,
      me: me,
      botPubkey: standaloneBotPubkey,
    );
  }

  bool _dropStandaloneNymbotThread(String pk) {
    _standaloneSweepLeft?.remove(pk);
    final st = _ref.read(appStateProvider);
    final key = PmLogic.pmStorageKey(pk);
    final had = st.messages.containsKey(key) ||
        st.pmConversations.any((c) => c.pubkey == pk);
    if (!had) return false;
    _ref.read(appStateProvider.notifier).forgetPMThread(pk);
    final cache = _cache;
    if (cache != null && cache.isOpen) {
      unawaited(cache
          .savePmMessages(key, const <Message>[], enabled: true)
          .catchError((Object _) {}));
    }
    return true;
  }

  List<String> standaloneSweepCandidatesForTest() => _standaloneSweepCandidates();

  final Set<String> _standaloneCheckedWraps = <String>{};
  final Map<String, Set<String>> _standaloneSettled = <String, Set<String>>{};

  void _standaloneCheckedWrap(String id) {
    if (id.isEmpty) return;
    _standaloneCheckedWraps.add(id);
    while (_standaloneCheckedWraps.length > 100000) {
      _standaloneCheckedWraps.remove(_standaloneCheckedWraps.first);
    }
  }

  void _settleStandaloneSender(GiftWrapUnwrapped u, String self) {
    if (!u.senderVerified || (u.rumorKind != 14 && u.rumorKind != 15)) return;
    final sender = u.rumor['pubkey'];
    if (sender is! String || !RegExp(r'^[0-9a-f]{64}$').hasMatch(sender)) return;
    final me = self.isNotEmpty ? self : _ref.read(appStateProvider).selfPubkey;
    if (me.isEmpty) return;
    (_standaloneSettled[me] ??= <String>{}).add(sender);
    _standaloneSweepLeft?.remove(sender);
  }

  List<String> _standaloneSweepCandidates() {
    final st = _ref.read(appStateProvider);
    final self = _service?.selfPubkey ?? st.selfPubkey;
    final threads = <StandaloneSweepThread>[];
    st.messages.forEach((key, msgs) {
      if (!key.startsWith('pm-') || msgs.isEmpty) return;
      final peer = msgs.first.pubkey == self
          ? key.substring(3)
          : msgs.first.pubkey;
      if (PmLogic.pmStorageKey(peer) != key) return;
      threads.add(StandaloneSweepThread(peer, [
        for (final m in msgs) (own: m.isOwn, createdAt: m.createdAt),
      ]));
    });
    final settled = _standaloneSettled[self] ?? const <String>{};
    return standaloneSweepCandidates(threads,
            self: self, botPubkey: standaloneBotPubkey)
        .where((p) => !settled.contains(p))
        .toList();
  }

  bool _standaloneSweeping = false;
  Set<String>? _standaloneSweepLeft;

  String _standaloneSweepFlag(String pk) =>
      'nym_sn_sweep_${pk.length >= 16 ? pk.substring(0, 16) : pk}';

  Future<int> standaloneNymbotSweep({
    required Future<List<Map<String, dynamic>>> Function(int since) page,
    required Future<GiftWrapUnwrapped?> Function(Map<String, dynamic> wrap)
        probe,
  }) async {
    final st = _ref.read(appStateProvider);
    final pk = _service?.selfPubkey ?? st.selfPubkey;
    if (pk.isEmpty || _standaloneSweeping) return 0;
    final kv = _ref.read(keyValueStoreProvider);
    final flag = _standaloneSweepFlag(pk);
    if (kv.getString(flag) != null) return 0;
    final left = _standaloneSweepCandidates().toSet();
    if (left.isEmpty) {
      await kv.setString(flag, '1');
      return 0;
    }
    _standaloneSweeping = true;
    _standaloneSweepLeft = left;
    var dropped = 0;
    final seen = <String>{};
    try {
      var from = kStandaloneNymbotSince - 172800;
      for (var i = 0; i < kStandaloneSweepPages; i++) {
        final wraps = await page(from);
        if ((_service?.selfPubkey ?? _ref.read(appStateProvider).selfPubkey) != pk) {
          return dropped;
        }
        for (final w in wraps) {
          final id = w['id'];
          if (id is! String || !seen.add(id)) continue;
          if (_standaloneCheckedWraps.contains(id)) continue;
          GiftWrapUnwrapped? u;
          try {
            u = await probe(w);
          } catch (_) {
            u = null;
          }
          if (u != null && _standaloneNymbotWrap(u, pk)) {
            if (_dropStandaloneNymbotThread(u.rumor['pubkey'] as String)) {
              dropped++;
            }
          } else if (u != null) {
            _settleStandaloneSender(u, pk);
          }
          if (left.isEmpty) {
            await kv.setString(flag, '1');
            return dropped;
          }
        }
        final last = wraps.isEmpty ? 0 : ((wraps.last['created_at'] as num?)?.toInt() ?? 0);
        if (wraps.length < kStandaloneSweepPage || last <= from) break;
        from = last;
      }
      await kv.setString(flag, '1');
    } catch (_) {
    } finally {
      _standaloneSweeping = false;
      if (identical(_standaloneSweepLeft, left)) _standaloneSweepLeft = null;
    }
    return dropped;
  }

  Future<void> _standaloneNymbotArchiveSweep(StorageSync sync) async {
    final service = _service;
    if (service == null || !sync.durableIdentity || !_pmCacheHydrated) return;
    await standaloneNymbotSweep(
      page: (since) =>
          sync.pmScanForward(since: since, limit: kStandaloneSweepPage),
      probe: (w) => service.probeArchivedWrap(NostrEvent.fromJson(w)),
    );
  }

  @visibleForTesting
  Future<void> get giftWrapDrainForTest =>
      _giftWrapDrain ?? Future<void>.value();

  @visibleForTesting
  void onEventForTest(NostrEvent event) => _onEvent(event);

  @visibleForTesting
  void onFriendPresenceForTest(Map<String, dynamic> rumor) =>
      _onFriendPresence(rumor, _ref.read(appStateProvider.notifier));

  @visibleForTesting
  void deliverLiveForTest(List<NostrEvent> events) {
    for (final e in events) {
      _enqueueLiveEvent(e);
    }
    _flushLiveInbound();
  }

  @visibleForTesting
  void onShardLostForTest(int lastLiveAtMs) => _onShardLost(lastLiveAtMs);

  @visibleForTesting
  void onShardReconnectedForTest() => _onShardReconnected();

  @visibleForTesting
  void onConnectionChangedForTest(int count) => _onConnectionChanged(count);

  /// Test seam: applies an inbound payload like a real settings-get.
  @visibleForTesting
  void applySyncedSettingsForTest(Map<String, dynamic> p) {
    _applySyncedSettingsAdditive(p);
    _applySyncedSettings(p);
  }

  void _quietSyncedApply(void Function() body) {
    final was = _applyingSynced;
    _applyingSynced = true;
    try {
      body();
    } finally {
      _applyingSynced = was;
      if (!was) _rememberSyncedBaseline();
    }
  }

  void _applySyncedSettings(
    Map<String, dynamic> pRaw, {
    bool userAcceptedTransfer = false,
  }) {
    final kv = _ref.read(keyValueStoreProvider);
    final stores = [for (final k in SyncedStores.keys) kv.getString(k)];
    final layout = kv.getString(StorageKeys.columnsLayout);
    if (userAcceptedTransfer) {
      _applySyncedSettingsNow(pRaw, userAcceptedTransfer: true);
    } else {
      _quietSyncedApply(() => _applySyncedSettingsNow(pRaw));
    }
    if (!listEquals(
        stores, [for (final k in SyncedStores.keys) kv.getString(k)])) {
      _ref.read(syncedStoresRevisionProvider.notifier).state++;
    }
    if (layout != kv.getString(StorageKeys.columnsLayout)) {
      _ref.read(columnsLayoutRevisionProvider.notifier).state++;
    }
    if (_stampedPrefsSkipped) {
      _stampedPrefsSkipped = false;
      _settingsWriteBackSoon = true;
      if (_settingsSyncTimer == null) syncSettings();
    }
  }

  void _applySyncedSettingsNow(
    Map<String, dynamic> pRaw, {
    bool userAcceptedTransfer = false,
  }) {
    final c = _ref.read(settingsProvider.notifier);
    if (userAcceptedTransfer) {
      _applySyncedSettingsBody(pRaw, userAcceptedTransfer: true);
      return;
    }
    final kv = _ref.read(keyValueStoreProvider);
    final now = DateTime.now().millisecondsSinceEpoch;
    final cols = colGate(pRaw, ColStamps.read(kv), ColStamps.layout(kv),
        PrefStamps.read(kv)['columnsLayout'] ?? 0, 0, 0, now);
    final gate = prefGate(cols.payload, PrefStamps.read(kv));
    final held = prefApply(
        gate,
        _dirtySyncedKeys.where((k) =>
            !kSyncedSets.containsKey(k) &&
            !(cols.list != null && k == 'columnsLayout')));
    final sets = setGate(
        held, SetStamps.read(kv), StorageSync.syncedSetLists(kv), now);
    final p = sets.payload;
    _setsGated = sets.states.isNotEmpty;
    try {
      c.applyingRemote(() => _applySyncedSettingsBody(p));
    } finally {
      _setsGated = false;
    }
    final olderRecents = pRaw['recentEmojis'];
    if (olderRecents is List &&
        olderRecents.isNotEmpty &&
        !p.containsKey('recentEmojis')) {
      _mergeRecentEmojis(kv, olderRecents, older: true);
    }
    SetStamps.adopt(kv, sets.states, StorageSync.syncedSetLists(kv), now);
    final colState = cols.state;
    if (colState != null) ColStamps.write(kv, colState);
    if (cols.behind) {
      _storageSync?.forgetPublishedPrefs(const ['columnsLayout']);
      _stampedPrefsSkipped = true;
    }
    final lag = sets.behind
        ? [
            for (final n in sets.states.keys)
              if (!_sameSyncedSet(n, held[n], p[n])) n,
          ]
        : const <String>[];
    if (lag.isNotEmpty) {
      _storageSync?.forgetPublishedSets(lag);
      _stampedPrefsSkipped = true;
    }
    gate.take.forEach((name, ts) => PrefStamps.set(kv, name, ts));
    if (gate.skipped) {
      final kept = kStampedPrefs.keys.where((name) =>
          !gate.take.containsKey(name) &&
          kStampedPrefs[name]!.any(pRaw.containsKey));
      _storageSync?.forgetPublishedPrefs(kept);
      _stampedPrefsSkipped = true;
    }
  }

  void _applySyncedSettingsBody(
    Map<String, dynamic> p, {
    bool userAcceptedTransfer = false,
  }) {
    final c = _ref.read(settingsProvider.notifier);
    void str(String key, void Function(String) set) {
      final v = p[key];
      if (v is String && v.isNotEmpty) {
        try {
          set(v);
        } catch (_) {}
      }
    }

    void boolean(String key, void Function(bool) set) {
      final v = p[key];
      if (v is bool) {
        try {
          set(v);
        } catch (_) {}
      }
    }

    void integer(String key, void Function(int) set) {
      final v = p[key];
      if (v is num) {
        try {
          set(v.toInt());
        } catch (_) {}
      }
    }

    // Unknown theme ids fall back to bitchat.
    final theme = p['theme'];
    if (theme is String && theme.isNotEmpty) {
      try {
        c.setTheme(NymThemeKey.fromId(theme));
      } catch (_) {}
    }
    final cm = p['colorMode'];
    if (cm is String && cm.isNotEmpty) {
      try {
        c.setColorMode(cm == 'light'
            ? ColorMode.light
            : cm == 'dark'
                ? ColorMode.dark
                : ColorMode.auto);
      } catch (_) {}
    }
    str('sound', c.setSound);
    boolean('autoscroll', c.setAutoscroll);
    boolean('showTimestamps', c.setShowTimestamps);
    str('timeFormat', c.setTimeFormat);
    str('dateFormat', c.setDateFormat);
    str('chatLayout', c.setChatLayout);
    str('chatViewMode', c.setChatViewMode);
    boolean('columnsWallpaper', c.setColumnsWallpaper);
    boolean('threadsEnabled', c.setThreadsEnabled);
    boolean('channelCounts', c.setChannelCounts);
    str('nickStyle', c.setNickStyle);
    str('wallpaperType', c.setWallpaperType);
    // Out-of-range text sizes (outside 12–28) are ignored, not clamped.
    final textSize = p['textSize'];
    if (textSize is num && textSize >= 12 && textSize <= 28) {
      try {
        c.setTextSize(textSize.toInt());
      } catch (_) {}
    }
    boolean('transparencyEnabled', c.setTransparencyEnabled);
    boolean('dmForwardSecrecyEnabled', c.setDmForwardSecrecy);
    integer('dmTTLSeconds', c.setDmTtlSeconds);
    // Scopes are validated, with the legacy `*Enabled` boolean fallback.
    void scope(String scopeKey, String enabledKey, void Function(String) set) {
      final v = p[scopeKey];
      if (v is String && Settings.indicatorScopes.contains(v)) {
        try {
          set(v);
        } catch (_) {}
        return;
      }
      final enabled = p[enabledKey];
      if (enabled is bool) {
        try {
          set(enabled ? 'everywhere' : 'disabled');
        } catch (_) {}
      }
    }

    scope('readReceiptsScope', 'readReceiptsEnabled', c.setReadReceiptsScope);
    scope('typingIndicatorsScope', 'typingIndicatorsEnabled',
        c.setTypingIndicatorsScope);
    str('acceptPMs', c.setAcceptPMs);
    str('acceptCalls', c.setAcceptCalls);
    boolean('groupChatPMOnlyMode', c.setGroupChatPMOnlyMode);
    str('translateLanguage', c.setTranslateLanguage);
    // Synced as a `{type,geohash}` object; re-encode to the JSON the setter expects.
    final landing = p['pinnedLandingChannel'];
    if (landing is Map &&
        landing['geohash'] is String &&
        (landing['geohash'] as String).isNotEmpty) {
      try {
        // Migrate the legacy `{geohash:'nym'}` default to `nymchat`.
        final migrated = landing['geohash'] == 'nym'
            ? const {'type': 'geohash', 'geohash': 'nymchat'}
            : landing;
        c.setPinnedLandingChannel(jsonEncode(migrated));
      } catch (_) {}
    }
    boolean('gesturesEnabled', c.setGesturesEnabled);
    // Swipe settings apply only when valid (known action, threshold 30–120, emoji 1–8 chars).
    const validSwipeActions = [
      'quote',
      'translate',
      'copy',
      'react',
      'zap',
      'slap',
      'hug',
      'none',
    ];
    final hover = p['hoverActions'];
    if (hover is List) {
      try {
        c.setHoverActions(normalizeHoverActions(hover));
      } catch (_) {}
    }
    final swipeLeft = p['swipeLeftAction'];
    if (swipeLeft is String && validSwipeActions.contains(swipeLeft)) {
      try {
        c.setSwipeLeftAction(swipeLeft);
      } catch (_) {}
    }
    final swipeRight = p['swipeRightAction'];
    if (swipeRight is String && validSwipeActions.contains(swipeRight)) {
      try {
        c.setSwipeRightAction(swipeRight);
      } catch (_) {}
    }
    final swipeThreshold = p['swipeThreshold'];
    if (swipeThreshold is num &&
        swipeThreshold >= 30 &&
        swipeThreshold <= 120) {
      try {
        c.setSwipeThreshold(swipeThreshold.toInt());
      } catch (_) {}
    }
    // Quick React emoji is last-writer-wins by pick time; refuse older blobs and republish ours.
    final swipeEmoji = p['swipeReactEmoji'];
    if (swipeEmoji is String) {
      final rawEmojiTs = p['swipeReactEmojiTs'];
      final remoteEmojiTs = rawEmojiTs is num ? rawEmojiTs.toInt() : 0;
      // An accepted transfer applies as if picked here and now.
      if (userAcceptedTransfer
          ? isValidSwipeReactEmoji(swipeEmoji)
          : shouldApplySyncedSwipeReactEmoji(
              value: swipeEmoji,
              remoteTs: remoteEmojiTs,
              localTs: c.swipeReactEmojiTs,
            )) {
        try {
          c.setSwipeReactEmoji(
            swipeEmoji,
            remoteTs: userAcceptedTransfer ? null : remoteEmojiTs,
          );
        } catch (_) {}
      } else if (isValidSwipeReactEmoji(swipeEmoji) &&
          swipeEmoji != _ref.read(settingsProvider).swipeReactEmoji) {
        // Republish ours so the stale blob is healed.
        syncSettings();
      }
    }
    boolean('sortByProximity', c.setSortByProximity);
    boolean('lowDataMode', c.setLowDataMode);
    final hadCachePms = _ref.read(settingsProvider).cachePMs;
    boolean('cachePMs', c.setCachePMs);
    if (hadCachePms && !_ref.read(settingsProvider).cachePMs) {
      unawaited(clearPmGroupCache());
    }
    // Replace the favorite lists so an unfavorite propagates.
    final kvStore = _ref.read(keyValueStoreProvider);
    final packFavs = p['emojiPackFavorites'];
    if (packFavs is List) {
      try {
        kvStore.setString(StorageKeys.emojiPackFavorites,
            jsonEncode(packFavs.whereType<String>().toList()));
      } catch (_) {}
    }
    final catFavs = p['emojiCategoryFavorites'];
    if (catFavs is List) {
      try {
        kvStore.setString(StorageKeys.emojiCategoryFavorites,
            jsonEncode(catFavs.whereType<String>().toList()));
      } catch (_) {}
    }
    // showStatus arrives as bool|'friends'.
    final ss = p['showStatus'];
    if (ss is bool) {
      c.setShowStatus(ss ? 'true' : 'false');
    } else if (ss == 'friends') {
      c.setShowStatus('friends');
    }
    // A call answered elsewhere stops re-ringing and retracts our missed-call notification.
    final sc = p['seenCalls'];
    if (sc is Map) {
      try {
        _ref.read(callServiceProvider).mergeSeenCalls(
              sc,
              retract: _ref
                  .read(notificationHistoryProvider.notifier)
                  .removeByEventId,
            );
      } catch (_) {}
    }

    // KV-backed synced prefs, mirroring the PWA's field names, shapes and merge rules.
    final appState = _ref.read(appStateProvider.notifier);
    final selfPk = _ref.read(appStateProvider).selfPubkey;

    final columnsLayout = p['columnsLayout'];
    if (columnsLayout is List) {
      try {
        kvStore.setString(StorageKeys.columnsLayout, jsonEncode(columnsLayout));
      } catch (_) {}
    }
    // Paired with `wallpaperType` so a synced custom wallpaper keeps its URL.
    final wallpaperUrl = p['wallpaperCustomUrl'];
    if (wallpaperUrl is String && wallpaperUrl.isNotEmpty) {
      try {
        kvStore.setString(StorageKeys.wallpaperCustomUrl, wallpaperUrl);
      } catch (_) {}
    }
    // Global and per-pubkey lightning address, applied on every sync.
    final lightning = p['lightningAddress'];
    if (lightning is String && lightning.isNotEmpty) {
      try {
        kvStore.setString(StorageKeys.lightningAddressGlobal, lightning);
        if (selfPk.isNotEmpty) {
          kvStore.setString(StorageKeys.lightningAddressFor(selfPk), lightning);
        }
        _adoptSyncedLightning(lightning);
      } catch (_) {}
    } else if (p.containsKey('lightningAddress') &&
        p['lightningAddressFp'] is String &&
        p['lightningAddressTs'] is num &&
        (p['lightningAddressTs'] as num) >
            (PrefStamps.read(kvStore)['lightningAddress'] ?? 0)) {
      try {
        unawaited(kvStore.remove(StorageKeys.lightningAddressGlobal));
        if (selfPk.isNotEmpty) {
          unawaited(kvStore.remove(StorageKeys.lightningAddressFor(selfPk)));
        }
        _adoptSyncedLightning(null);
      } catch (_) {}
    }
    final pow = p['powDifficulty'];
    if (pow is num) {
      try {
        c.setPowDifficulty(pow.toInt());
      } catch (_) {}
    }
    boolean('hideNonPinned', c.setHideNonPinned);
    // true | false | 'friends'; writes global and per-pubkey keys.
    final blur = p['blurOthersImages'];
    if (blur is bool || blur == 'friends') {
      try {
        final v =
            blur == 'friends' ? 'friends' : (blur == true ? 'true' : 'false');
        c.setBlurImages(v, pubkey: selfPk.isEmpty ? null : selfPk);
      } catch (_) {}
    }
    final sidebar = p['sidebarSectionOrder'];
    if (sidebar is List) {
      try {
        _ref
            .read(sidebarSectionOrderProvider.notifier)
            .applyRemote(sidebar.whereType<String>().toList());
      } catch (_) {}
    }
    // Replace the favorite translation languages.
    final translateFavs = p['translateFavoriteLanguages'];
    if (translateFavs is List) {
      try {
        kvStore.setString(StorageKeys.translateFavorites,
            jsonEncode(translateFavs.whereType<String>().toList()));
      } catch (_) {}
    }
    // Typed state plus KV, like the notifications panel.
    final notif = p['notificationsEnabled'];
    if (notif is bool) {
      try {
        c.update((s) => s.copyWith(notificationsEnabled: notif));
        kvStore.setString(StorageKeys.notificationsEnabled, '$notif');
      } catch (_) {}
    }
    // KV booleans read as the strings 'true'/'false'.
    final groupMentions = p['groupNotifyMentionsOnly'];
    if (groupMentions is bool) {
      try {
        kvStore.setString(
            StorageKeys.groupNotifyMentionsOnly, '$groupMentions');
      } catch (_) {}
    }
    final threadMentions = p['threadNotifyMentionsOnly'];
    if (threadMentions is bool) {
      try {
        kvStore.setString(
            StorageKeys.threadNotifyMentionsOnly, '$threadMentions');
      } catch (_) {}
    }
    final friendsOnly = p['notifyFriendsOnly'];
    if (friendsOnly is bool) {
      try {
        kvStore.setString(StorageKeys.notifyFriendsOnly, '$friendsOnly');
      } catch (_) {}
    }
    final eventToasts = p['eventToasts'];
    if (eventToasts is Map) {
      try {
        writeEventToastSettings(
            kvStore, EventToastSettings.normalize(eventToasts));
      } catch (_) {}
    }
    final mls = p['syncMLSHistory'];
    if (mls is bool) {
      try {
        c.update((s) => s.copyWith(syncMLSHistory: mls));
        kvStore.setBool(StorageKeys.syncMlsHistory, mls);
      } catch (_) {}
    }
    // Merge favorite GIFs: dedupe by url, cap 100.
    final favGifs = p['favoriteGifs'];
    if (favGifs is List && _setsGated) {
      _replaceFavoriteGifs(kvStore, favGifs);
    } else if (favGifs is List && favGifs.isNotEmpty) {
      _mergeFavoriteGifs(kvStore, favGifs);
    }
    // Merge recent emojis: most recent first, dedupe, cap 24.
    final recent = p['recentEmojis'];
    if (recent is List && recent.isNotEmpty) {
      _mergeRecentEmojis(kvStore, recent);
    }

    // Friends / blocked users / keywords are replaced via add/remove diffs so removals propagate; KV is persisted.
    appState.beginFilterBatch();
    final friends = p['friends'];
    if (friends is List) {
      try {
        final incoming =
            friends.whereType<String>().where((s) => s.isNotEmpty).toSet();
        final current = {..._ref.read(appStateProvider).friends};
        for (final pk in incoming.difference(current)) {
          appState.addFriend(pk);
        }
        for (final pk in current.difference(incoming)) {
          appState.removeFriend(pk);
        }
        _persistSet(StorageKeys.friends, _ref.read(appStateProvider).friends);
      } catch (_) {}
    }
    final blockedUsers = p['blockedUsers'];
    if (blockedUsers is List) {
      try {
        final incoming =
            blockedUsers.whereType<String>().where((s) => s.isNotEmpty).toSet();
        final current = {..._ref.read(appStateProvider).blockedUsers};
        final added = incoming.difference(current);
        for (final pk in added) {
          appState.blockUser(pk);
        }
        for (final pk in current.difference(incoming)) {
          if (appState.unblockUser(pk)) _restorePqVerdicts(pk);
        }
        final blocked = _ref.read(appStateProvider).blockedUsers;
        _persistSet(StorageKeys.blocked, blocked);
        // Keep the bell badge's blocked-sender exclusion in sync.
        _ref.read(notificationHistoryProvider.notifier).setBlocked(blocked);
        for (final pk in added) {
          if (!blocked.contains(pk)) continue;
          try {
            _ref.read(callServiceProvider).onUserBlocked(pk);
          } catch (_) {}
          unawaited(_clearOsNotificationsFor(ChatView.pm(pk)));
        }
      } catch (_) {}
    }
    final blockedRelays = p['blockedRelays'];
    if (blockedRelays is Map) {
      try {
        if (_ref
            .read(blockedRelaysProvider.notifier)
            .applySynced(blockedRelays)) {
          Timer(const Duration(seconds: 3), syncSettings);
        }
      } catch (_) {}
    }
    final blockedKeywords = p['blockedKeywords'];
    if (blockedKeywords is List) {
      try {
        final incoming = blockedKeywords
            .whereType<String>()
            .map((k) => k.toLowerCase())
            .where((k) => k.isNotEmpty)
            .toSet();
        final current = {..._ref.read(appStateProvider).blockedKeywords};
        for (final kw in incoming.difference(current)) {
          appState.addBlockedKeyword(kw);
        }
        for (final kw in current.difference(incoming)) {
          appState.removeBlockedKeyword(kw);
        }
        _persistSet(StorageKeys.blockedKeywords,
            _ref.read(appStateProvider).blockedKeywords);
      } catch (_) {}
    }
    appState.endFilterBatch();

    // Pinned/blocked/hidden are replaced so removals propagate; joined stays additive; 'nym' migrates to 'nymchat'.
    final pinnedChannels = p['pinnedChannels'];
    final hiddenChannels = p['hiddenChannels'];
    final blockedChannels = p['blockedChannels'];
    Set<String>? pinnedSet;
    Set<String>? hiddenSet;
    Set<String>? blockedSet;
    List<ChannelEntry>? joinedEntries;
    if (pinnedChannels is List) {
      pinnedSet = pinnedChannels
          .whereType<String>()
          .map((k) => k == 'nym' ? 'nymchat' : k.toLowerCase())
          .where((k) => k.isNotEmpty)
          .toSet();
    }
    if (hiddenChannels is List) {
      hiddenSet =
          hiddenChannels.whereType<String>().where((k) => k.isNotEmpty).toSet();
    }
    if (blockedChannels is List) {
      blockedSet = blockedChannels
          .whereType<String>()
          .where((k) => k.isNotEmpty)
          .toSet();
    }
    final userJoined = p['userJoinedChannels'];
    if (userJoined is List) {
      final skipGeoMesh = _ref
          .read(keyValueStoreProvider)
          .getBool(StorageKeys.meshSplitSkipGeo);
      final keys = <String>{
        for (final raw in userJoined.whereType<String>())
          if (raw.isNotEmpty &&
              !isBluetoothMeshChannel(raw) &&
              !(skipGeoMesh && raw == kLegacyMeshChannel))
            (raw == 'nym' ? 'nymchat' : raw),
      };
      joinedEntries = [
        for (final k in keys)
          if (k != kDefaultChannel)
            ChannelEntry(channel: k, geohash: isChannelGeohash(k) ? k : ''),
      ];
    }
    if (pinnedSet != null ||
        hiddenSet != null ||
        blockedSet != null ||
        joinedEntries != null) {
      try {
        appState.hydrateChannelState(
          pinned: pinnedSet,
          hidden: hiddenSet,
          blocked: blockedSet,
          joinedChannels: joinedEntries,
          replace: true,
        );
        if (pinnedSet != null) {
          _persistSet(StorageKeys.pinnedChannels,
              _ref.read(appStateProvider).pinnedChannels);
          try {
            _ref.read(chatNavProvider).afterLegacyChange();
          } catch (_) {}
        }
        if (hiddenSet != null) {
          _persistSet(StorageKeys.hiddenChannels,
              _ref.read(appStateProvider).hiddenChannels);
        }
        if (blockedSet != null) {
          _persistSet(StorageKeys.blockedChannels,
              _ref.read(appStateProvider).blockedChannels);
        }
        if (joinedEntries != null && _setsGated) {
          final keep = {for (final e in joinedEntries) e.key};
          final st = _ref.read(appStateProvider);
          final open =
              st.view.kind == ViewKind.channel ? st.view.id.toLowerCase() : '';
          for (final ch in [...st.channels]) {
            if (keep.contains(ch.key) ||
                ch.key == kDefaultChannel ||
                isBluetoothMeshChannel(ch.key) ||
                ch.key == open) {
              continue;
            }
            if (appState.removeChannel(ch.key)) {
              unawaited(_forgetMeshGroup(ch.key));
            }
          }
        }
        if (joinedEntries != null) _persistJoinedChannels();
      } catch (_) {}
    }

    final blockedEmojiPacks = p[EmojiBlock.syncField];
    if (blockedEmojiPacks is List) {
      try {
        final packs = _ref.read(blockedEmojiPacksProvider.notifier);
        final before = packs.coords;
        if (packs.applySynced(blockedEmojiPacks)) {
          final live = _ref.read(liveCustomEmojiProvider.notifier);
          for (final c in before.difference(packs.coords)) {
            live.unblocked(c);
          }
          live.blocksChanged();
        }
      } catch (_) {}
    }

    // Closed PMs are a set union (no invented times); closed and leave times merge by per-key max.
    final closedTimes = <String, int>{};
    final rawClosedTimes = p['closedPMTimes'];
    if (rawClosedTimes is Map) {
      rawClosedTimes.forEach((k, v) {
        final t = v is num ? v.toInt() : int.tryParse('$v');
        if (t != null && t > 0) closedTimes['$k'] = t;
      });
    }
    final closedPMs = p['closedPMs'];
    if (closedPMs is List || closedTimes.isNotEmpty) {
      try {
        appState.mergeClosedPmSync(
          closedPMs is List ? closedPMs.whereType<String>() : const <String>[],
          closedTimes,
        );
        // As in the additive twin: persist, or the next save republishes the pre-merge set.
        _persistClosedPMs();
      } catch (_) {}
    }

    _mergeLeftGroupsFromSync(p['leftGroups'], p['leftGroupTimes']);
    _mergeLeftRolesFromSync(p['leftGroupRoles']);

    // Monotonic max per conversation so a new device doesn't re-surface read history.
    _applyChannelLastRead(p['channelLastRead']);

    _applyParityPrefs(p);
    _applyStampedPrefs(p);

    // `tutorialSeen` / `botPmWelcomed` only flip on; `botPmClearedAt` is monotonic.
    if (p['tutorialSeen'] == true) {
      try {
        kvStore.setString(StorageKeys.tutorialSeen, 'true');
      } catch (_) {}
    }
    final botCleared = p['botPmClearedAt'];
    try {
      _ref.read(botChatControllerProvider.notifier).applySyncedMarkers(
            welcomed: p['botPmWelcomed'] == true,
            clearedAtSec: botCleared is num ? botCleared.toInt() : 0,
          );
    } catch (_) {}
    final botMaxRuns = p['botMaxRuns'];
    if (botMaxRuns is num) {
      try {
        _ref
            .read(botChatControllerProvider.notifier)
            .setMaxRuns(botMaxRuns.toInt(), fromSync: true);
      } catch (_) {}
    }
    final botProModel = p['botProModel'];
    if (botProModel is String) {
      try {
        _ref
            .read(botChatControllerProvider.notifier)
            .applySyncedProModel(botProModel);
      } catch (_) {}
    }
    final streetDetail = p['streetDetail'];
    if (streetDetail is bool) {
      try {
        _ref
            .read(streetDetailProvider.notifier)
            .set(streetDetail, fromSync: true);
      } catch (_) {}
    }
    _applyConnectionPrefs(p, kvStore);
    // Monotonic, persisted on every inbound apply path.
    if (p['encryptAtRestPreferred'] == true) {
      try {
        kvStore.setBool(StorageKeys.encryptAtRestPref, true);
      } catch (_) {}
    }
    final remotePanic = p['remotePanic'];
    if (remotePanic is bool &&
        remotePanic != kvStore.getBool(StorageKeys.remotePanic)) {
      try {
        kvStore.setBool(StorageKeys.remotePanic, remotePanic);
        _ref.read(remotePanicRevisionProvider.notifier).state++;
      } catch (_) {}
    }
  }

  void _applyConnectionPrefs(Map<String, dynamic> p, KeyValueStore kv) {
    void take(String key, bool now, void Function(bool) set) {
      final v = p[key];
      if (v is! bool || v == now) return;
      try {
        set(v);
      } catch (_) {}
    }

    take('coverTraffic', kv.getBool(StorageKeys.coverTraffic),
        (v) => unawaited(setCoverTraffic(v, fromSync: true)));
    take(
        'strictForwardSecrecy',
        kv.getBool(StorageKeys.strictForwardSecrecy),
        (v) => unawaited(setStrictForwardSecrecy(v, fromSync: true)));
    take(
        'keepServerHistory',
        kv.getBool(StorageKeys.keepServerHistory, defaultValue: true),
        (v) => unawaited(setKeepServerHistory(v, fromSync: true)));
    take('meshPrefer', kv.getBool(StorageKeys.meshPrefer, defaultValue: true),
        _ref.read(settingsProvider.notifier).setMeshPrefer);
    MeshController mesh() => _ref.read(meshControllerProvider.notifier);
    take('meshGateway', !kv.getBool(StorageKeys.meshGatewayOff),
        (v) => unawaited(mesh().setGateway(v, fromSync: true)));
    take('meshCover', kv.getBool(StorageKeys.meshCover),
        (v) => unawaited(mesh().setCover(v, fromSync: true)));
    take('meshWifi', !kv.getBool(StorageKeys.meshWifiOff),
        (v) => unawaited(mesh().setWifi(v, fromSync: true)));
  }

  void _applyParityPrefs(Map<String, dynamic> p) {
    final c = _ref.read(settingsProvider.notifier);
    final kvStore = _ref.read(keyValueStoreProvider);
    final lang = p['uiLanguage'];
    if (lang is String && lang != _ref.read(settingsProvider).uiLanguage) {
      try {
        final translate = p['translateLanguage'];
        final keep = _ref.read(settingsProvider).translateLanguage;
        c.setUiLanguage(lang);
        c.setTranslateLanguage(translate is String ? translate : keep);
      } catch (_) {}
    }
    final verified = p['appVerifiedFilter'];
    if (verified is String) {
      try {
        c.setAppVerifiedFilter(verified);
        appVerifiedFilter = c.appVerifiedFilter;
      } catch (_) {}
    }
    final packs = p['filterPacks'];
    if (packs is List) {
      try {
        c.setFilterPacks(packs.whereType<String>().toList());
        unawaited(_ref
            .read(appStateProvider.notifier)
            .setActiveFilterPacks(c.filterPacks));
      } catch (_) {}
    }
    final anon = p['botAnonEnabled'];
    if (anon is bool &&
        anon != (kvStore.getString(StorageKeys.botAnonEnabled) == 'true')) {
      try {
        kvStore.setString(StorageKeys.botAnonEnabled, anon ? 'true' : 'false');
        _ref.read(botChatControllerProvider.notifier).applySyncedAnonEnabled(anon);
      } catch (_) {}
    }
  }

  void _applyReadStateRow(Map<String, dynamic> readState) {
    _applyChannelLastRead(readState['channelLastRead']);
    _applySyncExtras(readState);
    final seen = readState['seenNotifications'];
    if (seen is! Map) return;
    try {
      _ref
          .read(notificationHistoryProvider.notifier)
          .mergeSeenNotifications(seen);
    } catch (_) {}
  }

  void markAllChatsRead() {
    final lock = _ref.read(chatLockProvider);
    _ref.read(appStateProvider.notifier).markAllChatsRead(
        skip: (k) => !lock.unlocked && lock.isConversationLocked(k));
  }

  static const int _readStatePullGapMs = 15000;
  int _readStatePulledAt = 0;

  Future<void> pullReadState() async {
    final sync = _storageSync;
    if (sync == null || !sync.settingsAnswered) return;
    final now = DateTime.now().millisecondsSinceEpoch;
    final gap = sync.settingsFullOk ? _readStatePullGapMs : 60000;
    if (now - _readStatePulledAt < gap) return;
    _readStatePulledAt = now;
    await _pullSettingsAfterPing();
  }

  @visibleForTesting
  void applyReadStateRowForTest(Map<String, dynamic> row) =>
      _applyReadStateRow(row);

  void _applySyncExtras(Map<String, dynamic> s) {
    _applyReportedSync(s[ReportRecord.syncField]);
    final threads = s['threadLastRead'];
    if (threads is Map) {
      try {
        _ref.read(notificationHistoryProvider.notifier).applyRemoteThreadReads(
            PmLogic.threadReadsFromWire(threads, _identity?.pubkey ?? ''));
      } catch (_) {}
    }
    final marks = s['seenMarks'];
    if (marks is Map) {
      try {
        _ref.read(chatNavProvider).applyRemoteMarks(
            PmLogic.seenMarksFromWire(marks, _identity?.pubkey ?? ''));
      } catch (_) {}
    }
    final calls = s['callHistory'];
    if (calls is Map) {
      try {
        _ref.read(callHistoryProvider.notifier).applySynced(calls);
      } catch (_) {}
    }
    final tools = s['groupTools'];
    if (tools is Map) {
      try {
        _ref.read(groupToolsProvider).applySynced(tools);
      } catch (_) {}
    }
  }

  bool _stampedPrefsSkipped = false;
  bool _settingsWriteBackSoon = false;

  bool _setsGated = false;

  static bool _sameSyncedSet(String name, Object? remote, Object? merged) {
    Set<String> keys(Object? list) => {
          for (final k in setKeys(name, list))
            if (name != 'userJoinedChannels' ||
                (k != kDefaultChannel && k != 'nym'))
              k,
        };
    final a = keys(remote);
    final b = keys(merged);
    return a.length == b.length && a.containsAll(b);
  }

  void _applyStampedPrefs(Map<String, dynamic> p) {
    final kv = _ref.read(keyValueStoreProvider);
    final c = _ref.read(settingsProvider.notifier);
    var skipped = false;
    void stamped(String name, List<String> keys, bool Function() valid,
        void Function(int ts) set) {
      if (!keys.any(p.containsKey)) return;
      if (!valid()) return;
      final remote = p['${name}Ts'];
      if (!PrefStamps.take(kv, name, remote)) {
        skipped = true;
        return;
      }
      final ts = remote is num && remote.isFinite ? remote.floor() : 0;
      try {
        set(ts);
      } catch (_) {}
    }

    stamped(
        'spamFilter',
        const ['spamFilterEnabled', 'spamFilterAggressive', 'firstMsgFilter'],
        () =>
            p['spamFilterEnabled'] is bool ||
            p['spamFilterAggressive'] is bool ||
            p['firstMsgFilter'] is bool, (ts) {
      final en = p['spamFilterEnabled'];
      final ag = p['spamFilterAggressive'];
      final fm = p['firstMsgFilter'];
      if (en is bool) kv.setBool(StorageKeys.spamFilterEnabled, en);
      if (ag is bool) kv.setBool(StorageKeys.spamFilterAggressive, ag);
      if (fm is bool) {
        kv.setBool(StorageKeys.firstMsgFilter, fm);
        _ref.read(appStateProvider.notifier).setFirstMsgFilter(fm);
      }
      setAppSpamFilter(
          enabled: c.spamFilterEnabled, aggressive: c.spamFilterAggressive);
      PrefStamps.set(kv, 'spamFilter', ts);
    });
    stamped('hidePreviews', const ['hidePreviews'],
        () => p['hidePreviews'] is bool,
        (ts) => c.setHidePreviews(p['hidePreviews'] as bool, syncedTs: ts));
    stamped('colorfulMessages', const ['colorfulMessages'],
        () => p['colorfulMessages'] is bool,
        (ts) => c.setColorfulMessages(p['colorfulMessages'] as bool,
            syncedTs: ts));
    stamped('largeTargets', const ['largeTargets'],
        () => p['largeTargets'] is bool,
        (ts) => c.setLargeTargets(p['largeTargets'] as bool, syncedTs: ts));
    stamped('highContrast', const ['highContrast'],
        () => p['highContrast'] is bool,
        (ts) => c.setHighContrast(p['highContrast'] as bool, syncedTs: ts));
    stamped('sidebarChannelsMode', const ['sidebarChannelsMode'],
        () => psIsMode(p['sidebarChannelsMode']),
        (ts) => c.setSidebarChannelsMode(p['sidebarChannelsMode'] as String,
            syncedTs: ts));
    stamped('pubkeyFormat', const ['pubkeyFormat'],
        () => p['pubkeyFormat'] == 'hex' || p['pubkeyFormat'] == 'npub', (ts) {
      kv.setString(StorageKeys.pubkeyFormat, p['pubkeyFormat'] as String);
      PrefStamps.set(kv, 'pubkeyFormat', ts);
    });
    stamped('voiceSpeed', const ['voiceSpeed'], () {
      final v = double.tryParse('${p['voiceSpeed']}');
      return v != null && media_notes.kVoiceSpeeds.contains(v);
    }, (ts) {
      _ref
          .read(voiceSpeedProvider.notifier)
          .applySynced(double.parse('${p['voiceSpeed']}'));
      PrefStamps.set(kv, 'voiceSpeed', ts);
    });
    stamped('keepCallHistory', const ['keepCallHistory'],
        () => p['keepCallHistory'] is bool, (ts) {
      _ref
          .read(callHistoryProvider.notifier)
          .setKeep(p['keepCallHistory'] as bool, syncedTs: ts);
    });
    stamped(RelayAdd.syncKey, const [RelayAdd.syncKey],
        () => p[RelayAdd.syncKey] is List,
        (ts) => _ref
            .read(addedRelaysProvider.notifier)
            .applySynced(p[RelayAdd.syncKey], ts));
    if (skipped) _stampedPrefsSkipped = true;
  }

  // Cross-device settings sections are auto-applied, never offered; the pending list is for user-to-user transfers.

  /// Auto-applies D1 sections newer than our last sync ts, oldest first, and advances the ts; best-effort.
  Future<void> refreshPendingSettingsTransfers() async {
    final sync = _storageSync;
    if (sync == null) return;
    try {
      final sinceMs = _lastSettingsSyncMs();
      final sections = await sync.settingsTransfersSince(sinceMs);
      if (sections.isEmpty) return;
      // Oldest first so the newest values win.
      final ordered = [...sections]
        ..sort((a, b) => a.updatedAt.compareTo(b.updatedAt));
      var newestSec = 0;
      for (final s in ordered) {
        // Additive merge, then replace-style apply per section.
        _applySyncedSettingsAdditive(s.payload);
        _applySyncedSettings(
            setRowStamp(prefRowStamp(s.payload, s.updatedAt), s.updatedAt));
        final sec = s.updatedAt ~/ 1000;
        if (sec > newestSec) newestSec = sec;
      }
      final kv = _ref.read(keyValueStoreProvider);
      final lastSec =
          int.tryParse(kv.getString(StorageKeys.lastSettingsSyncTs) ?? '0') ??
              0;
      if (newestSec > lastSec) {
        kv.setString(StorageKeys.lastSettingsSyncTs, '$newestSec');
      }
      // The offer list stays empty for our own sections.
      _ref.read(pendingSettingsTransfersProvider.notifier).clear();
    } catch (_) {
      // Best-effort.
    }
  }

  /// Applies a pending transfer, advances the sync ts so it isn't re-offered, and removes it; true if applied.
  bool acceptSettingsTransfer(String id) {
    final notifier = _ref.read(pendingSettingsTransfersProvider.notifier);
    final offer = notifier.removeById(id);
    if (offer == null) return false;
    // Additive merge, then replace-style apply.
    _applySyncedSettingsAdditive(offer.payload);
    _applySyncedSettings(setRowStamp(
        prefRowStamp(offer.payload, offer.updatedAt), offer.updatedAt));
    // Advance the sync ts (seconds) so the section isn't re-surfaced.
    final kv = _ref.read(keyValueStoreProvider);
    final lastSec =
        int.tryParse(kv.getString(StorageKeys.lastSettingsSyncTs) ?? '0') ?? 0;
    final offerSec = offer.updatedAt ~/ 1000;
    if (offerSec > lastSec) {
      kv.setString(StorageKeys.lastSettingsSyncTs, '$offerSec');
    }
    return true;
  }

  /// Drops a pending transfer unapplied; true if present; a newer publish may resurface it.
  bool declineSettingsTransfer(String id) {
    return _ref
            .read(pendingSettingsTransfersProvider.notifier)
            .removeById(id) !=
        null;
  }

  int _lastSettingsSyncMs() {
    final kv = _ref.read(keyValueStoreProvider);
    final sec =
        int.tryParse(kv.getString(StorageKeys.lastSettingsSyncTs) ?? '0') ?? 0;
    return sec * 1000;
  }

  Timer? _chatToolsTimer;

  void _startGroupTools() {
    final gt = _ref.read(groupToolsProvider);
    final app = _ref.read(appStateProvider.notifier);
    app.absorbLiveHook = gt.absorbLive;
    app.slowmodeHook = (gid, list, sender) {
      gt.applySlowmode(gid, list, sender);
    };
    gt.armReminders();
    unawaited(gt.resumeLive());
  }

  String? groupSendBlockReason(String content) {
    final view = _ref.read(appStateProvider).view;
    if (view.kind != ViewKind.group) return null;
    if (isCommandLine(content.trim())) return null;
    return _ref.read(groupToolsProvider).sendBlockedReason(view.id, content);
  }

  Future<bool> gtSendGroupControl(Group g, String type,
      List<List<String>> extraTags, List<String> recipients,
      {String content = ''}) async {
    final identity = _identity;
    final groups = _groups;
    if (identity == null || groups == null || recipients.isEmpty) return false;
    return groups.sendControl(
      group: g,
      selfPubkey: identity.pubkey,
      type: type,
      extraTags: extraTags,
      recipients: recipients,
      content: content,
    );
  }

  Future<bool> gtSendDirect(
      String to, List<List<String>> tags, String content) async {
    final testSend = sendDirectForTest;
    if (testSend != null) return testSend(to, tags, content);
    final identity = _identity;
    final service = _service;
    if (identity == null || service == null || !service.canSign) return false;
    final rumor = UnsignedEvent(
      pubkey: identity.pubkey,
      createdAt: DateTime.now().millisecondsSinceEpoch ~/ 1000,
      kind: EventKind.dmRumor,
      tags: [
        ['p', to],
        ...tags,
      ],
      content: content,
    );
    try {
      return await service.publishGiftWrappedRumor(
          rumor: rumor, recipients: [to]);
    } catch (_) {
      return false;
    }
  }

  Future<bool> dpSendControl(
      UnsignedEvent rumor, List<String> recipients, String? groupId) async {
    final identity = _identity;
    final service = _service;
    if (identity == null || service == null || !service.canSign) return false;
    try {
      final groups = _groups;
      final g = groupId == null
          ? null
          : _ref.read(appStateProvider.notifier).groupById(groupId);
      if (groupId != null && (groups == null || g == null)) return false;
      if (g != null) {
        return await groups!.sendRumor(
          group: g,
          selfPubkey: identity.pubkey,
          rumor: rumor,
          recipients: recipients,
        );
      }
      return await service.publishGiftWrappedRumor(
          rumor: rumor, recipients: recipients);
    } catch (_) {
      return false;
    }
  }

  Future<bool> gtBroadcastMetadata(Group g) async {
    final identity = _identity;
    final groups = _groups;
    if (identity == null || groups == null) return false;
    return groups.sendMetadata(
        group: g, selfPubkey: identity.pubkey, settings: _msgSettings);
  }

  Future<bool> gtSendGroupContent(String groupId, String content) async {
    final reason =
        _ref.read(groupToolsProvider).sendBlockedReason(groupId, content);
    if (reason != null) {
      _emitSystemMessage(reason);
      return false;
    }
    return _sendContentTo(ChatView.group(groupId), content);
  }

  Future<bool> gtSendPmContent(String pubkey, String content) =>
      _sendContentTo(ChatView.pm(pubkey), content);

  Future<bool> _sendContentTo(ChatView view, String content) async {
    final since = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    if (await _sendMessageContent(content, viewOverride: view)) return true;
    final text = content.trim();
    return (_ref.read(appStateProvider).messages[view.storageKey] ??
            const <Message>[])
        .any((m) => m.isOwn && m.createdAt >= since && m.content == text);
  }

  String ecashNym(String pubkey) => getNymFromPubkey(_nymFor(pubkey), pubkey);

  Future<bool> sendEcash(ChatView view, String token) async {
    if (view.kind == ViewKind.group) {
      final reason =
          _ref.read(groupToolsProvider).sendBlockedReason(view.id, token);
      if (reason != null) {
        _emitSystemMessage(reason);
        return false;
      }
    }
    return _sendMessageContent(token, viewOverride: view);
  }

  Future<bool> gtSendMeshPm(String pubkey, String content) async {
    final bridge = _ref.read(meshControllerProvider.notifier).bridge;
    if (bridge == null) return false;
    await bridge.sendFromComposer(ChatView.pm(pubkey), content);
    return true;
  }

  void gtNotify(
      {required String title,
      required String body,
      required String route,
      required String type,
      String? eventId,
      String? subject,
      bool quiet = false}) {
    final id = eventId ?? 'gt-${DateTime.now().microsecondsSinceEpoch}';
    _dispatchNotification(
      subject: subject,
      title: title,
      body: body,
      senderPubkey: type == 'call' ? route : '',
      isFriend: false,
      isMention: false,
      isGroup: type == 'group',
      historyType: type,
      route: route,
      eventId: id,
      stableId: true,
      tsMs: DateTime.now().millisecondsSinceEpoch,
      toastKind: EventToasts.topicOf(id) == 'reminder' ? 'group' : 'invite',
      silent: quiet,
      banner: !quiet,
    );
  }

  String gtNym(String pubkey) {
    final raw = pubkey == _identity?.pubkey ? _identity!.nym : _nymFor(pubkey);
    return raw.replaceFirst(RegExp(r'(#[0-9a-fA-F]{4})+$'), '');
  }

  Future<Map<String, dynamic>?> gtSign(Map<String, dynamic> template) async {
    final signer = _signer;
    if (signer == null) return null;
    try {
      final ev = await signer.sign(UnsignedEvent(
        pubkey: template['pubkey'] as String,
        createdAt: template['created_at'] as int,
        kind: template['kind'] as int,
        tags: [
          for (final t in template['tags'] as List)
            [for (final x in t as List) x.toString()]
        ],
        content: template['content'] as String,
      ));
      return ev.toJson();
    } catch (_) {
      return null;
    }
  }

  Timer? _chatNavTimer;

  void _startChatNav() {
    final nav = _ref.read(chatNavProvider);
    final notifier = _ref.read(appStateProvider.notifier);
    notifier.onViewEntering = (from, to, columns) {
      if (!columns && from.isNotEmpty && from != to) {
        nav.release(from,
            quiet: _readMarkQuiet(to) || notifier.laneOnlyEntry(to));
      }
      nav.capture(to);
    };
    nav.quietAdvance = notifier.laneOnlyIds;
    notifier.onNavReadMarked = nav.pruneRemoteRead;
    nav.onMarksChanged = _syncReadState;
    nav.afterLegacyChange();
    _chatNavTimer?.cancel();
    _chatNavTimer = Timer.periodic(const Duration(seconds: 30), (_) {
      if (nav.pinPending) unawaited(nav.syncPins());
      _foldersRetry();
    });
    try {
      unawaited(_ref.read(sidebarFoldersProvider).load());
    } catch (_) {}
    try {
      unawaited(_ref.read(groupInvitesProvider).load());
    } catch (_) {}
    Timer(const Duration(seconds: 4), () {
      if (_started) unawaited(nav.refreshScheduled());
    });
  }

  void _chatNavReconnect() {
    try {
      final nav = _ref.read(chatNavProvider);
      if (nav.pinPending) unawaited(nav.syncPins());
      unawaited(nav.refreshScheduled());
    } catch (_) {}
    _foldersRetry();
  }

  void _foldersRetry() {
    try {
      _ref.read(sidebarFoldersProvider).retry();
    } catch (_) {}
  }

  void _startChatTools() {
    final tools = _ref.read(chatToolsProvider);
    _ref.read(appStateProvider.notifier).onBeforeEdit =
        (m, next, at) => tools.noteEdit(m, next, at);
    _ref.read(appStateProvider.notifier).onStaleEdit =
        (m, text, at) => tools.noteStaleEdit(m, text, at);
    _chatToolsTimer?.cancel();
    _chatToolsTimer = Timer.periodic(const Duration(seconds: 30), (_) {
      _ref
          .read(appStateProvider.notifier)
          .sweepExpiredMessages((m) => chatToolsHidden(m));
      _ref.read(appStateProvider.notifier).expireAutoMutes();
      if (tools.savedPending) unawaited(tools.syncSaved());
      unawaited(tools.flushKeepOutbox());
    });
  }

  bool get savesHydrated => _settingsHydrated;

  bool get selfWrapPq2 => _storageSync?.pqSealToSelf ?? true;

  Future<bool> publishSavedMessages(Map<String, dynamic> saved) async {
    final sync = _storageSync;
    if (sync == null) return false;
    return sync.savedSyncSet(saved);
  }

  Future<bool> publishPinnedChats(Map<String, dynamic> pinned) async {
    final sync = _storageSync;
    if (sync == null) return false;
    return sync.pinnedSyncSet(pinned);
  }

  Future<({bool ok, bool changed})> publishSidebarFolders(
      Map<String, dynamic> state,
      {bool ping = true}) async {
    final sync = _storageSync;
    if (sync == null) return (ok: false, changed: false);
    return sync.foldersSyncSet(state, ping: ping);
  }

  Future<bool> publishLockedChats(Map<String, dynamic> locked) async {
    final sync = _storageSync;
    if (sync == null) return false;
    return sync.lockedSyncSet(locked);
  }

  Future<Map<String, dynamic>> scheduleApi(
      String action, Map<String, dynamic> body) async {
    final sync = _storageSync;
    if (sync == null) {
      throw ScheduleApiError(tr(ChatNavStrings.serverBlocked));
    }
    try {
      return await sync.scheduleAction(action, body);
    } on ApiException catch (e) {
      throw ScheduleApiError(e.body, code: e.code, status: e.statusCode);
    }
  }

  ChatView? chatViewForKey(String key) {
    if (key.startsWith('pm-')) return ChatView.pm(key.substring(3));
    if (key.startsWith('group-')) return ChatView.group(key.substring(6));
    if (key.startsWith('#')) return ChatView.channel(key.substring(1));
    return key.isEmpty ? null : ChatView.channel(key);
  }

  ChatNavBlockContext scheduleBlockContext(String key) {
    final view = chatViewForKey(key);
    final bridge = _ref.read(meshControllerProvider.notifier).bridge;
    final meshOnly = view != null &&
        (isBluetoothMeshView(view) ||
            (bridge != null && bridge.meshOnly(view)));
    return ChatNavBlockContext(
      meshOnly: meshOnly,
      server: _storageSync != null && _identity != null,
      online: _ref.read(appStateProvider).connectedRelays > 0,
      localKey: _identity?.privkey != null,
    );
  }

  Future<String?> encryptScheduleNote(String json) async {
    final service = _service;
    final identity = _identity;
    final sig = service?.signer;
    if (sig == null || identity == null) return null;
    return sig.nip44Encrypt(identity.pubkey, json);
  }

  Future<String?> decryptScheduleNote(String blob) async {
    final service = _service;
    final identity = _identity;
    final sig = service?.signer;
    if (sig == null || identity == null) return null;
    return sig.nip44Decrypt(identity.pubkey, blob);
  }

  Future<Map<String, dynamic>?> signDeletionMark(int at) async {
    final sig = _service?.signer;
    if (sig == null || _identity == null) return null;
    return RemotePanicSignals.markerVia(sig, at: at, deleted: true);
  }

  bool get scheduleNoteKeyLocal => _identity?.privkey != null;

  Future<bool> sendScheduledText(String key, String text,
      {String? threadRoot, String? quoteSource}) async {
    final view = chatViewForKey(key);
    if (view == null) return false;
    final refused = await scheduledSendRefusal(key, text,
        threadRoot: threadRoot, quoteSource: quoteSource, quiet: true);
    if (refused != null) return false;
    return _sendMessageContent(text,
        viewOverride: view,
        threadRoot: threadRoot,
        noThread: threadRoot == null,
        quoteSource: quoteSource);
  }

  Future<NostrEvent> _scheduledWrap(
    UnsignedEvent rumor,
    Uint8List sk,
    String to,
    Uint8List? kem,
    bool layered,
    int? expiration,
    List<List<String>> extraTags,
    int at,
  ) async {
    final off = await CryptoWorker.instance.wrapOne(
      rumor: rumor,
      senderPrivkey: sk,
      recipientPubkey: to,
      expiration: expiration,
      recipientKemPk: kem,
      layered: layered,
      extraTags: extraTags,
      at: at,
    );
    if (off != null) return off;
    if (kem == null) {
      return giftwrap.nip59Wrap(
          rumor: rumor,
          senderPrivkey: sk,
          recipientPubkey: to,
          expiration: expiration,
          extraTags: extraTags,
          at: at);
    }
    if (layered) {
      return giftwrap.pq2Nip59Wrap(
          rumor: rumor,
          senderPrivkey: sk,
          recipientPubkey: to,
          recipientKemPublicKey: kem,
          expiration: expiration,
          extraTags: extraTags,
          at: at);
    }
    return giftwrap.pqNip59Wrap(
        rumor: rumor,
        senderPrivkey: sk,
        recipientPubkey: to,
        recipientKemPublicKey: kem,
        expiration: expiration,
        extraTags: extraTags,
        at: at);
  }

  Future<ScheduleBuild> buildScheduledEvents(
      String key, String text, int at, String? threadRoot,
      {bool noExpiry = false}) async {
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null) throw StateError('session');
    if (isBluetoothMeshChannel(key)) throw StateError('bluetooth');
    final atMs = at * 1000;
    final expiration = noExpiry ? null : _msgSettings.expirationFor(at);
    if (key.startsWith('pm-') || key.startsWith('group-')) {
      final sk = identity.privkey;
      if (sk == null) throw StateError('signer');
      final events = <Map<String, dynamic>>[];
      if (key.startsWith('pm-')) {
        final peer = key.substring(3).toLowerCase();
        try {
          await ensurePqAnnouncement(peer);
        } catch (_) {}
        final plan = _pmPlanFor(identity, peer);
        final base = PmLogic.buildPmRumor(
          selfPubkey: identity.pubkey,
          recipientPubkey: peer,
          content: text,
          nymMessageId: PmLogic.generateSharedEventId(),
          nowSec: at,
          nowMs: atMs,
          extraTags: [
            if (threadRoot != null && threadRoot.isNotEmpty)
              ['nymthread', threadRoot],
            ..._contentTags(text),
          ],
        );
        final support = pmSupportTokenFor(peer);
        final rumor = PmLogic.withSupportToken(base, support);
        final wrapTags = PmLogic.supportWrapTags(support);
        if (plan.bitchat) {
          for (final chunk in bitchat.chunkBitchatContent(text)) {
            final encoded = bitchat.encodeBitchatMessage(
                chunk, identity.pubkey,
                recipientPubkey: peer);
            final w = await giftwrap.bitchatWrap(
              rumor: UnsignedEvent(
                pubkey: identity.pubkey,
                createdAt: at,
                kind: EventKind.dmRumor,
                tags: const [],
                content: encoded.content,
              ),
              senderPrivkey: sk,
              recipientPubkey: peer,
              at: at,
            );
            events.add({'e': w.toJson(), 'r': 'pub'});
          }
        }
        if (plan.nym) {
          final w = await _scheduledWrap(rumor, sk, peer, plan.kemPublicKey,
              plan.layered, expiration, wrapTags, at);
          events.add({'e': w.toJson(), 'r': 'dep'});
        }
        final selfKem = pqSelfKey();
        final selfWrap = await _scheduledWrap(rumor, sk, identity.pubkey,
            selfKem, selfKem != null && pqSelfUsesLayered(), expiration,
            wrapTags, at);
        events.add({'e': selfWrap.toJson(), 'r': 'self'});
      } else {
        final gid = key.substring(6);
        final group = _ref.read(appStateProvider.notifier).groupById(gid);
        if (group == null) throw StateError('group');
        final rumor = UnsignedEvent(
          pubkey: identity.pubkey,
          createdAt: at,
          kind: EventKind.dmRumor,
          tags: [
            ['g', gid],
            ...groupSubjectTags(group.name),
            ['x', GroupLogic.generateGroupId()],
            ['ms', '$atMs'],
            ..._contentTags(text),
            if (threadRoot != null && threadRoot.isNotEmpty)
              ['nymthread', threadRoot],
          ],
          content: text,
        );
        final members = <String>{...group.members, identity.pubkey};
        final jobs = <Future<NostrEvent>>[];
        for (final pk in members) {
          final self = pk == identity.pubkey;
          final kem = self ? pqSelfKey() : _pqGroupKeyFor(pk);
          final layered = kem != null &&
              (self ? pqSelfUsesLayered() : _pqGroupLayeredFor(pk));
          jobs.add(_scheduledWrap(
              rumor, sk, pk, kem, layered, expiration, const [], at));
        }
        final wraps = await Future.wait(jobs);
        var i = 0;
        for (final pk in members) {
          final self = pk == identity.pubkey;
          events.add({'e': wraps[i++].toJson(), 'r': self ? 'self' : 'dep'});
        }
      }
      return (
        events: events,
        relays: scheduleRelays(RelayConfig.defaultRelays),
      );
    }
    final channelKey = key.startsWith('#') ? key.substring(1) : key;
    final isGeo = _ref
        .read(appStateProvider)
        .channels
        .any((c) => c.key == channelKey.toLowerCase() && c.isGeohash);
    await _awaitAttestBadge();
    if (!identical(_service, service)) throw StateError('identity changed');
    final signed = await service.publishChannelMessage(
      buildOnly: true,
      channelKey: channelKey,
      content: text,
      nym: _wireNym(identity),
      geohash: isGeo ? channelKey : null,
      emojiTags: _contentTags(text),
      powDifficulty: _ref.read(settingsProvider.notifier).powDifficulty,
      threadRoot: threadRoot,
      createdAtSec: at,
    );
    if (signed == null) throw StateError('sign');
    final relays = <String>[
      if (isGeo) ...service.closestGeoRelays(channelKey).map((r) => r.url),
      ...RelayConfig.defaultRelays,
    ];
    return (
      events: [
        {'e': signed.toJson(), 'r': 'pub'}
      ],
      relays: scheduleRelays(relays),
    );
  }

  Future<bool> publishKeepControl(
      String storageKey, String nid, bool kept, int at) async {
    final service = _service;
    final identity = _identity;
    final online = _ref.read(appStateProvider).connectedRelays > 0;
    if (storageKey.startsWith('group-')) {
      final groupId = storageKey.substring(6);
      final group = _ref.read(appStateProvider.notifier).groupById(groupId);
      if (!online || service == null || identity == null || group == null) {
        return false;
      }
      final ek = _groups?.keysFor(groupId);
      var any = false;
      for (final pk in group.members) {
        final ok = await service.publishControlRumor(
          tags: chat_tools.keepTags([nid], kept, null, groupId),
          recipientPubkey: pk,
          encryptToPubkey: ek?.encryptionPubkeyFor(pk, identity.pubkey),
          createdAt: at,
        );
        any = any || ok;
      }
      return any;
    }
    if (!storageKey.startsWith('pm-')) return false;
    final peer = storageKey.substring(3);
    final bridge = _ref.read(meshControllerProvider.notifier).bridge;
    if (bridge != null &&
        (bridge.isMeshOnlyPubkey(peer) || bridge.isGhostPinned(peer))) {
      return bridge.sendKeep(peer, nid, kept);
    }
    if (!online || service == null || identity == null) return false;
    var any = false;
    for (final to in {peer, identity.pubkey}) {
      final ok = await service.publishControlRumor(
        tags: chat_tools.keepTags([nid], kept, to, null),
        recipientPubkey: to,
        createdAt: at,
      );
      any = any || ok;
    }
    return any;
  }

  /// True once the boot restore settles; saves are deferred until then so defaults can't clobber whole D1 rows.
  bool _settingsHydrated = false;
  bool _settingsSavePending = false;

  String _groupUploadOwedKey(String pubkey) =>
      'nym_group_upload_owed_$pubkey';

  void _payOwedGroupUpload() {
    final identity = _identity;
    if (identity == null || _storageSync == null || !_settingsHydrated) return;
    final kv = _ref.read(keyValueStoreProvider);
    final key = _groupUploadOwedKey(identity.pubkey);
    if (kv.getString(key) == null) return;
    unawaited(kv.remove(key));
    syncSettings();
  }

  /// Opens the save gate (flushing one suppressed save) and releases the onboarding gate.
  void _markSettingsHydrated() {
    _releaseOnboardingGate();
    if (_settingsHydrated) return;
    _settingsHydrated = true;
    if (_settingsSavePending) {
      _settingsSavePending = false;
      _reconcileSettingsSync();
    }
    _payOwedGroupUpload();
    unawaited(_away.flushPending().catchError((_) {}));
  }

  void _awaitReadState(Completer<void> gate) {
    void settle(bool v) {
      try {
        _ref.read(readStateSettledProvider.notifier).state = v;
      } catch (_) {}
    }

    scheduleMicrotask(() {
      if (!gate.isCompleted) settle(false);
    });
    unawaited(gate.future.then((_) => settle(true)));
  }

  /// Releases only the onboarding gate, leaving saves closed until a load succeeds.
  void _releaseOnboardingGate() {
    _settingsHydratedFallback?.cancel();
    _settingsHydratedFallback = null;
    if (!_settingsHydratedC.isCompleted) _settingsHydratedC.complete();
  }

  static const Duration prefSyncDebounce = Duration(milliseconds: 1500);

  static const Duration settingsOpenHoldMax = Duration(seconds: 30);

  int _settingsScreens = 0;
  int _settingsSyncSince = 0;

  final ValueNotifier<SettingsSyncState> settingsSync =
      ValueNotifier<SettingsSyncState>(const SettingsSyncState());

  void _noteSettingsSync(
      {bool? busy, bool? saveFailed, bool? loadFailed, bool ok = false}) {
    try {
      final sync = _storageSync;
      final kv = _ref.read(keyValueStoreProvider);
      final now = DateTime.now().millisecondsSinceEpoch;
      if (ok) kv.setInt(StorageKeys.settingsSyncedAt, now);
      settingsSync.value = settingsSync.value.copyWith(
        durable: sync != null && sync.durableIdentity,
        locked: sync?.settingsRestoreUnreadable ?? false,
        busy: busy,
        saveFailed: saveFailed,
        loadFailed: loadFailed,
        dirty: _dirtySyncedKeys.isNotEmpty,
        at: ok ? now : kv.getInt(StorageKeys.settingsSyncedAt, defaultValue: 0),
      );
    } catch (_) {}
  }

  void settingsSyncOpened() {
    _noteSettingsSync();
    final s = settingsSync.value;
    final old = DateTime.now().millisecondsSinceEpoch - s.at > 60000;
    if (_settingsHydrated && (s.kind == 'error' || (s.kind == 'ok' && old))) {
      unawaited(settingsSyncNow());
    }
  }

  Future<void> settingsSyncNow() async {
    final sync = _storageSync;
    if (sync == null || settingsSync.value.busy) return;
    _noteSettingsSync(busy: true);
    try {
      await _mergeRemoteSettings(sync,
          mode: _settingsGetFailed || sync.settingsRestoreUnreadable
              ? SettingsReadMode.full
              : SettingsReadMode.delta);
      if (_storageSync != sync) return;
      if (_settingsHydrated &&
          (_dirtySyncedKeys.isNotEmpty || settingsSync.value.saveFailed)) {
        _settingsSyncTimer?.cancel();
        _settingsSyncTimer = null;
        await _flushSettingsSync(sync);
      }
    } catch (_) {
    } finally {
      _noteSettingsSync(busy: false);
    }
  }

  void settingsScreenOpened() => _settingsScreens++;

  void settingsScreenClosed() {
    if (_settingsScreens > 0) _settingsScreens--;
  }

  @visibleForTesting
  bool get settingsHoldForTest => _settingsScreens > 0;

  int _settingsSyncDue = 0;
  int _settingsSyncDelay = 0;

  /// Debounced (5s) settings publish; skipped without sync; deferred until hydrated.
  void syncSettings({Duration delay = const Duration(seconds: 5)}) {
    if (_inRemoteApply) return;
    // Mark dirty before any early return; the edit is already in KV.
    _markSettingsDirty();
    _noteSettingsSync();
    if (_replayed) return;
    final sync = _storageSync;
    if (sync == null) return;
    sync.markUnsent();
    if (!_settingsHydrated) {
      _settingsSavePending = true;
      return;
    }
    _queueSettingsFlush(sync, delay);
  }

  int _remoteApplyDepth = 0;

  bool get _inRemoteApply =>
      _remoteApplyDepth > 0 ||
      _applyingSynced ||
      _ref.read(settingsProvider.notifier).isApplyingRemote;

  void _reconcileSettingsSync(
      [Duration delay = const Duration(seconds: 5)]) {
    final sync = _storageSync;
    if (sync == null || !_settingsHydrated) return;
    _queueSettingsFlush(sync, delay);
  }

  void _queueSettingsFlush(StorageSync sync, Duration delay) {
    final now = DateTime.now().millisecondsSinceEpoch;
    final since = _settingsSyncTimer != null && _settingsSyncSince > 0
        ? _settingsSyncSince
        : now;
    final hold = _settingsScreens > 0;
    final ms = hold ? settingsOpenHoldMax.inMilliseconds : delay.inMilliseconds;
    final due = (hold ? since : now) + ms;
    if (_settingsSyncTimer != null) {
      if (hold && _settingsSyncDue == due) return;
      if (!hold && _settingsSyncDue < due && _settingsSyncDelay < ms) return;
    }
    _settingsSyncTimer?.cancel();
    _settingsSyncSince = since;
    _settingsSyncDue = due;
    _settingsSyncDelay = ms;
    _settingsSyncTimer = Timer(Duration(milliseconds: max(0, due - now)), () {
      _settingsSyncTimer = null;
      _settingsSyncSince = 0;
      unawaited(_flushSettingsSync(sync));
    });
  }

  void flushPendingSettingsSync() {
    if (_settingsSyncTimer != null) flushSettingsSyncNow();
  }

  @visibleForTesting
  bool get settingsSyncQueuedForTest => _settingsSyncTimer != null;

  @visibleForTesting
  void markSettingsHydratedForTest() => _settingsHydrated = true;

  void _closeSettingsGate() {
    _settingsHydrated = false;
    _settingsSavePending = false;
    _settingsGetFailed = true;
  }

  @visibleForTesting
  void closeSettingsGateForTest() => _closeSettingsGate();

  @visibleForTesting
  void openSettingsGateForTest() => _markSettingsHydrated();

  @visibleForTesting
  Future<void> flushSettingsSyncForTest() async {
    final sync = _storageSync;
    if (sync != null) await _publishSettingsRows(sync, snapshot: false);
  }

  /// Publishes pending settings now, under [syncSettings]'s gates, for changes made just before closing.
  void flushSettingsSyncNow() {
    final sync = _storageSync;
    if (sync == null) return;
    if (!_settingsHydrated) {
      _settingsSavePending = true;
      return;
    }
    _settingsSyncTimer?.cancel();
    _settingsSyncTimer = null;
    unawaited(_flushSettingsSync(sync));
  }

  Future<void> _flushSettingsSync(StorageSync sync) => sync.runRows(
      SyncRowMode.gated, () => _publishSettingsRows(sync, snapshot: false));

  Future<void> _snapshotSettingsRows(StorageSync sync) => sync.runRows(
      SyncRowMode.snapshot, () => _publishSettingsRows(sync, snapshot: true));

  Future<void> _publishSettingsRows(StorageSync sync,
      {required bool snapshot}) async {
    final gen = sync.unsentGen;
    var done = false;
    try {
      // Keep the inbound PoW filter in step with the saved setting.
      appPowFilterBits = pow.normalizePowDifficulty(
          _ref.read(settingsProvider.notifier).powDifficulty);
      appVerifiedFilter =
          _ref.read(settingsProvider.notifier).appVerifiedFilter;
      unawaited(FilterPacks.setActive(
          _ref.read(settingsProvider.notifier).filterPacks));
      // The landing channel is KV-only, so thread it into the `channels` section explicitly.
      final appState = _ref.read(appStateProvider.notifier);
      // Cleared before the write so an edit made in flight re-marks and survives.
      final taken = snapshot ? const <String>{} : Set.of(_dirtySyncedKeys);
      if (!snapshot) {
        _dirtySyncedKeys.clear();
        _saveDirtySyncedKeys();
        _rememberSyncedBaseline();
        _noteSettingsSync(busy: true);
      }
      final sentSections = await sync.settingsSet(
        _ref.read(settingsProvider),
        pinnedLandingChannelJson:
            _ref.read(settingsProvider.notifier).pinnedLandingChannelJson,
        // Seen calls ride the `messaging` section.
        seenCalls: _ref.read(callServiceProvider).seenCallsForSync(),
        // Use live left-group state; the KV fallback can lag the fire-and-forget persist.
        extras: {
          'leftGroups': appState.leftGroups.toList(),
          'leftGroupTimes': Map<String, dynamic>.from(appState.leftGroupTimes),
          'leftGroupRoles': _ref.read(groupInvitesProvider).leftRolesForSync(
              appState.leftGroups, Map<String, int>.from(appState.leftGroupTimes)),
        },
        // Lets the channels-section trimmer drop least-recently-active channels first when oversized.
        channelActivity: Map<String, int>.from(
            _ref.read(appStateProvider).channelLastActivity),
      );
      if (!snapshot &&
          sync.settingsOversize.contains('privacy') &&
          !_privacyOversizeNoticed) {
        _privacyOversizeNoticed = true;
        _emitSystemMessage(tr(PrivacyRow.tooLarge));
      }
      final failed = sync.settingsFailed;
      if (!snapshot && failed.isNotEmpty) {
        final back = taken.where(
            (k) => failed.contains(StorageSync.sectionLookup[k] ?? 'misc'));
        if (back.isNotEmpty) {
          _dirtySyncedKeys.addAll(back);
          _saveDirtySyncedKeys();
        }
      }
      if (!snapshot) {
        _noteSettingsSync(
            busy: false,
            saveFailed: failed.isNotEmpty,
            ok: failed.isEmpty && sentSections.isNotEmpty);
      }
      // Publish notification read state with the live history and watermark; no-op when unchanged.
      final notifHistory = _ref.read(notificationHistoryProvider.notifier);
      await sync.notificationsWrapSet(
        notifHistory.seenNotificationsForSync(),
        notificationHistory: notifHistory.historyForSync(),
        notificationLastReadTime: notifHistory.notificationLastReadTime,
      );
      // Publish read watermarks so other devices restore them; no-op when unchanged.
      await _publishReadState(sync);
      await sync.callsSyncSet(
          _ref.read(callHistoryProvider.notifier).syncPayload());
      final tools = _ref.read(groupToolsProvider);
      await sync.groupToolsSyncSet(tools.syncPayload(),
          hasData: tools.hasSyncData);
      // Per-group sync (conversations, keys, history); no-op per category when unchanged.
      await _flushGroupSync(sync);
      try {
        final anonBot = _ref.read(botChatControllerProvider.notifier).anon;
        final anonPayload = anonBot.syncPayload();
        if (anonPayload != null &&
            await sync.botAnonSyncSet(anonPayload) != null) {
          anonBot.markSynced((anonPayload['current'] as Map)['pk'] as String);
        }
      } catch (_) {}
      await _syncWallet(sync);
      done = true;
    } catch (_) {
      if (!snapshot && settingsSync.value.busy) {
        _noteSettingsSync(busy: false, saveFailed: true);
      }
    }
    if (done && !snapshot) sync.flushDone(gen);
  }

  Future<void> _syncWallet(StorageSync sync) async {
    try {
      final wallets = _ref.read(walletProvider);
      final pk = _identity?.pubkey;
      final inbound = sync.inboundWallet;
      if (inbound != null) await wallets.applySynced(inbound);
      final row = await wallets.syncPayload();
      if (row == null || pk != _identity?.pubkey || !identical(sync, _storageSync)) {
        return;
      }
      await sync.walletSyncSet(row);
    } catch (_) {}
  }

  Future<void> walletChanged() async {
    final sync = _storageSync;
    if (sync != null && _settingsHydrated) await _syncWallet(sync);
  }

  /// Builds and publishes the per-group sync payloads; optimistic echoes and system pills are excluded.
  Future<void> _flushGroupSync(StorageSync sync) async {
    final groups = _groups;
    if (groups == null) return;
    final appState = _ref.read(appStateProvider.notifier);
    final st = _ref.read(appStateProvider);

    // Sync shape only; device-local extras ride the local blob instead.
    final conversations = <String, Map<String, dynamic>>{};
    for (final g in st.groups) {
      conversations[g.id] = _serializeGroupForSync(g);
    }

    // Serialized per-group ephemeral keys.
    final ephemeralKeys = groups.ephemeralKeysForSync();

    final history = _groupHistoryForSync();

    await sync.groupSyncSet(
      groupConversations: conversations,
      ephemeralKeysByGroup: ephemeralKeys,
      historyByConvKey: history,
      leftGroups: appState.leftGroups,
    );
  }

  @visibleForTesting
  Map<String, List<Map<String, dynamic>>> groupHistoryForSyncForTest() =>
      _groupHistoryForSync();

  Map<String, List<Map<String, dynamic>>> _groupHistoryForSync() {
    final st = _ref.read(appStateProvider);
    final history = <String, List<Map<String, dynamic>>>{};
    st.messages.forEach((key, msgs) {
      if (!key.startsWith('group-') || msgs.isEmpty) return;
      final out = <Map<String, dynamic>>[];
      for (final m in msgs) {
        if (m.isSystemRow || m.optimistic || m.id.isEmpty) continue;
        if (m.id.startsWith('_optim_') || m.id.startsWith('sys-')) continue;
        if (!m.isOwn && st.blockedUsers.contains(m.pubkey)) continue;
        out.add({
          'id': m.id,
          'pubkey': m.pubkey,
          'content': m.content,
          'created_at': m.createdAt,
          'isOwn': m.isOwn,
          'groupId': m.groupId,
          'nymMessageId': m.nymMessageId,
        });
      }
      if (out.isNotEmpty) history[key] = out;
    });
    return history;
  }

  /// Serializes a [Group] for `nymchat-groups` without the local-only fields; modLog capped to 50.
  static Map<String, dynamic> _serializeGroupForSync(Group g) {
    final modLog = g.modLog.length > 50
        ? g.modLog.sublist(g.modLog.length - 50)
        : g.modLog;
    return {
      'name': g.name,
      'members': g.members,
      'lastMessageTime': g.lastMessageTime,
      'createdBy': g.createdBy,
      'admins': g.admins,
      'mods': g.mods,
      'banned': g.banned,
      'banner': g.banner,
      'avatar': g.avatar,
      'description': g.description,
      // The apply side stays absence-safe for older devices' blobs.
      'allowMemberInvites': g.allowMemberInvites,
      'inviteEnabled': g.inviteEnabled == true,
      'inviteEpoch': g.inviteEpoch,
      'shareHistory': g.shareHistory == true,
      'metaUpdatedAt': g.metaUpdatedAt,
      if (g.metaUpdatedBy != null) 'metaUpdatedBy': g.metaUpdatedBy,
      if (g.metaBy != null) 'metaBy': g.metaBy,
      if (g.metaAdmins.isNotEmpty) 'metaAdmins': GroupLogic.metaAdminList(g),
      'modLog': [for (final e in modLog) e.toJson()],
      if (g.memberAt.isNotEmpty) 'memberAt': g.memberAt,
      if (g.memberClaimAt.isNotEmpty) 'memberClaimAt': g.memberClaimAt,
      if (g.memberRemovedAt.isNotEmpty) 'memberRemovedAt': g.memberRemovedAt,
      if (g.invited.isNotEmpty) GroupInvited.field: Map<String, int>.of(g.invited),
    };
  }

  /// Serializes a [Group] for the local blob: sync fields plus device-local extras.
  static Map<String, dynamic> _serializeGroupForLocal(Group g, AppState st) {
    final data = _serializeGroupForSync(g);
    final memberProfiles = <String, Map<String, dynamic>>{};
    for (final pk in g.members) {
      final u = st.users[pk];
      final name = u?.nym;
      final pic = GroupLogic.guardPicture(u?.profile?.picture);
      final hasName = name != null && name.isNotEmpty;
      final hasPic = pic != null;
      if (!hasName && !hasPic) continue;
      memberProfiles[pk] = {
        if (hasName) 'name': name,
        if (hasPic) 'picture': pic,
      };
    }
    data['memberProfiles'] = memberProfiles;
    data['allowMemberInvites'] = g.allowMemberInvites;
    data['lastModTs'] = g.lastModTs;
    data['lastModEventId'] = g.lastModEventId;
    data['modTsByTarget'] = g.modTsByTarget;
    data['modSeenIds'] = g.modSeenIds.length > 100
        ? g.modSeenIds.sublist(g.modSeenIds.length - 100)
        : g.modSeenIds;
    data['historyReceived'] = g.historyReceived;
    if (g.joinedVia != null) data['joinedVia'] = g.joinedVia;
    return data;
  }

  /// Hydrates custom emoji from D1, verifying each event and routing through the live ingest handlers; best-effort.
  Future<void> _restoreEmojiFromD1(StorageSync sync) async {
    if (_ownerGone) return;
    final live = _ref.read(liveCustomEmojiProvider.notifier);
    live.onLookup = () => unawaited(_lookupEmoji(sync, live));
    live.onCoordsWanted = () => unawaited(_fetchEmojiCoords(sync));
    await _fetchEmojiCoords(sync);
    final pinned = live.pinnedKeys();
    await _applyArchivedEmoji(await sync.emojiGet(
        heldPacks: _ref
            .read(liveCustomEmojiProvider)
            .packs
            .any((p) => !pinned.contains(p.key))));
  }

  Future<void> _lookupEmoji(
      StorageSync sync, LiveCustomEmojiNotifier live) async {
    try {
      if (!_ownerGone) await _applyArchivedEmoji(await sync.emojiNextPage());
    } catch (_) {}
    live.lookupDone(more: sync.emojiCursor.isNotEmpty);
  }

  bool _emojiCoordsBusy = false;
  bool _emojiCoordsAgain = false;

  Future<void> _fetchEmojiCoords(StorageSync sync) async {
    if (_ownerGone) return;
    if (_emojiCoordsBusy) {
      _emojiCoordsAgain = true;
      return;
    }
    _emojiCoordsBusy = true;
    try {
      final live = _ref.read(liveCustomEmojiProvider.notifier);
      await _applyArchivedEmoji(await live.fetchWanted(sync.emojiCoords));
    } catch (_) {
    } finally {
      _emojiCoordsBusy = false;
    }
    if (_emojiCoordsAgain) {
      _emojiCoordsAgain = false;
      _ref.read(liveCustomEmojiProvider.notifier).scheduleCoordFetch();
    }
  }

  Future<void> _applyArchivedEmoji(List<Map<String, dynamic>> events) async {
    try {
      final parsed = <NostrEvent>[];
      for (final raw in events) {
        try {
          parsed.add(NostrEvent.fromJson(raw));
        } catch (_) {
          // Skip a malformed archived pack.
        }
      }
      if (parsed.isEmpty) return;
      // Verify the cohort off the main isolate in one batch; newest-wins dedup makes order irrelevant.
      final service = _service;
      final oks = service != null
          ? await Future.wait(
              [for (final ev in parsed) service.verifyEvent(ev)])
          : [for (final ev in parsed) schnorr.verifyEvent(ev)];
      for (var i = 0; i < parsed.length; i++) {
        if (!oks[i]) continue;
        final event = parsed[i];
        try {
          if (event.kind == EventKind.emojiPack) {
            _ingestEmojiPack(event);
          } else if (event.kind == EventKind.userEmojiList) {
            _ingestUserEmojiList(event);
          }
        } catch (_) {
          // Skip a malformed archived pack.
        }
      }
    } catch (_) {
      // Best-effort.
    }
  }

  final Set<String> _pmD1DownPks = <String>{};

  void _notePmD1Restore(String pk, bool ok) {
    if (ok) {
      _pmD1DownPks.remove(pk);
    } else {
      _pmD1DownPks.add(pk);
    }
    final service = _service;
    if (service == null || service.identity.pubkey != pk) return;
    final was = service.pmD1Down;
    service.pmD1Down = !ok;
    if (!ok && !was && service.d1Backed) service.pmRelayBackfill();
  }

  Future<void> _restorePmArchive(StorageSync sync, {bool force = false}) async {
    if (!sync.durableIdentity) {
      _noteConvRestore('d1');
      return;
    }
    final pk = _identity?.pubkey;
    var ok = false;
    try {
      await sync.pmRestore(replay: _replayArchiveAwait, force: force);
      ok = sync.pmRestoreReached;
      if (ok) _noteConvRestore('d1');
    } catch (_) {}
    if (pk != null &&
        _identity?.pubkey == pk &&
        identical(_storageSync, sync)) {
      _notePmD1Restore(pk, ok);
    }
    unawaited(_standaloneNymbotArchiveSweep(sync).catchError((Object _) {}));
  }

  Future<Map<String, dynamic>?> _loadCursorMeta(String key) async {
    final cache = _cache;
    if (cache == null || !cache.isOpen) return null;
    if (key == StorageSync.channelCoveredKey) {
      if (!_cacheHydrated) return null;
    } else {
      if (!_pmCacheHydrated) return null;
      if (!_ref.read(settingsProvider).cachePMs) return null;
    }
    try {
      final rec = await cache.loadMetaMap(key);
      if (key == StorageSync.channelCoveredKey && rec['polls'] is! List) {
        return null;
      }
      return rec.isEmpty ? null : rec;
    } catch (_) {
      return null;
    }
  }

  ({bool anyCapped, int cappedOldest}) _pmCacheShape() {
    var anyCapped = false;
    var cappedOldest = 0;
    _ref.read(appStateProvider).messages.forEach((key, msgs) {
      if (!key.startsWith('pm-') && !key.startsWith('group-')) return;
      if (msgs.length < _pmStorageLimit) return;
      anyCapped = true;
      var oldest = 0;
      for (final m in msgs) {
        if (m.createdAt > 0 && (oldest == 0 || m.createdAt < oldest)) {
          oldest = m.createdAt;
        }
      }
      if (oldest > cappedOldest) cappedOldest = oldest;
    });
    return (anyCapped: anyCapped, cappedOldest: cappedOldest);
  }

  Future<Map<String, String>> _replayArchiveAwait(
      List<Map<String, dynamic>> wraps) async {
    final service = _service;
    if (service == null || wraps.isEmpty) return const {};
    final events = <NostrEvent>[];
    for (final w in wraps) {
      try {
        events.add(NostrEvent.fromJson(w));
      } catch (_) {}
    }
    final gapFloor = _gapD1FloorSec;
    if (gapFloor > 0) {
      for (final ev in events) {
        _noteGapWrapFloor(ev.id, gapFloor);
      }
    }
    final opened = await Future.wait([
      for (final ev in events)
        service.replayArchivedWrap(ev).catchError((Object _) => false),
    ]);
    await _awaitGiftWrapIdle();
    final out = <String, String>{};
    for (var i = 0; i < events.length; i++) {
      if (opened[i]) {
        if (_editWrapStillHeld(events[i].id)) out[events[i].id] = 'hold';
        continue;
      }
      final kind = _archivedWrapHold(events[i]);
      if (kind != null) out[events[i].id] = kind;
    }
    return out;
  }

  final Map<String, (String, String, String)> _heldEditWraps =
      <String, (String, String, String)>{};

  void _noteHeldEditWrap(
      String wrapId, String originalId, String editor, String rumorId) {
    if (wrapId.isEmpty) return;
    _heldEditWraps.remove(wrapId);
    _heldEditWraps[wrapId] = (originalId, editor, rumorId);
    while (_heldEditWraps.length > 500) {
      _heldEditWraps.remove(_heldEditWraps.keys.first);
    }
  }

  bool _editWrapStillHeld(String wrapId) {
    final h = _heldEditWraps[wrapId];
    if (h == null) return false;
    if (_ref.read(appStateProvider.notifier).editHeld(h.$1, h.$2, h.$3)) {
      return true;
    }
    _heldEditWraps.remove(wrapId);
    return false;
  }

  @visibleForTesting
  bool editWrapStillHeldForTest(String wrapId) => _editWrapStillHeld(wrapId);

  String? _archivedWrapHold(NostrEvent wrap) {
    final c = wrap.content;
    final dayKeyed = isPq3Payload(c);
    if (dayKeyed || pq.isPqPayload(c) || pq.isPq2Payload(c)) {
      if (!_pqRootSettled) return 'hold';
      if (_pqRootLocked) return 'retry';
      final fs = dayKeyed ? _fs : null;
      if (dayKeyed && !(fs?.synced ?? false)) return 'hold';
      if (fs?.missing(c) ?? false) return 'retry';
    }
    return _signerMayOpenLater(wrap) ? 'hold' : null;
  }

  bool _signerMayOpenLater(NostrEvent wrap) {
    final id = _identity;
    if (id == null || id.privkey != null) return false;
    if (_signer?.isRemote != true) return false;
    if (wrap.content.startsWith('v2:')) return false;
    return wrap.tags
        .any((t) => t.length > 1 && t[0] == 'p' && t[1] == id.pubkey);
  }

  Future<void> _awaitGiftWrapIdle() async {
    for (var i = 0; i < 100; i++) {
      if (_giftWrapInbound.isNotEmpty && !_giftWrapDraining) {
        _flushGiftWrapInbound();
      }
      if (!_giftWrapDraining && _giftWrapInbound.isEmpty) return;
      final drain = _giftWrapDrain;
      if (drain != null) {
        await drain;
      } else {
        await Future<void>.delayed(Duration.zero);
      }
    }
  }

  Future<void> _retryHeldArchive() async {
    final sync = _storageSync;
    if (sync == null) return;
    try {
      await sync.pmRetryHeld(replay: _replayArchiveAwait);
    } catch (_) {}
  }

  bool canLoadOlderArchive(String storageKey) {
    if (!storageKey.startsWith('pm-') && !storageKey.startsWith('group-')) {
      return false;
    }
    final sync = _storageSync;
    return sync != null && sync.durableIdentity && sync.pmArchiveHasOlder;
  }

  Future<int> loadOlderArchive(String storageKey) => loadOlderPmArchive();

  /// Loads the next older page of archived PMs; returns the number of wraps replayed.
  Future<int> loadOlderPmArchive() async {
    final sync = _storageSync;
    if (sync == null || !sync.durableIdentity) return 0;
    try {
      final wraps = await sync.pmLoadOlderFromD1();
      for (final w in wraps) {
        _replayArchivedWrap(w);
      }
      return wraps.length;
    } catch (_) {
      return 0;
    }
  }

  /// Unwraps an archived wrap and routes it like a live one, minus re-archiving.
  void _replayArchivedWrap(Map<String, dynamic> wrap) {
    final service = _service;
    if (service == null) return;
    try {
      service.unwrapArchivedWrap(NostrEvent.fromJson(wrap));
    } catch (_) {
      // Skip a malformed or undecryptable archived wrap.
    }
  }

  void _archiveSentWrap(NostrEvent wrap) {
    final sync = _storageSync;
    if (sync == null) return;
    final raw = wrap.toJson();
    if (sync.durableIdentity) {
      final fs = _fs;
      if (fs != null && isPq3Payload(wrap.content) && keepsServerHistory) {
        unawaited(fs.keep(wrap));
      } else {
        unawaited(sync.pmPut([raw]));
      }
    }
    sync.enqueueDeposit(raw,
        tier: _service?.sentWrapTier(wrap.id) ?? WrapTier.critical);
  }

  /// The wrap's single `p` recipient, or null.
  static String? _wrapRecipient(Map<String, dynamic> raw) {
    final tags = raw['tags'];
    if (tags is! List) return null;
    for (final t in tags) {
      if (t is List && t.length >= 2 && t[0] == 'p') {
        return '${t[1]}'.toLowerCase();
      }
    }
    return null;
  }

  void _archiveGiftWrap(GiftWrapUnwrapped u) {
    final sync = _storageSync;
    if (sync == null || !sync.durableIdentity) return;
    final raw = u.rawWrap;
    if (raw == null) return;
    final fs = _fs;
    final content = raw['content'];
    if (fs != null &&
        content is String &&
        isPq3Payload(content) &&
        keepsServerHistory &&
        _wrapRecipient(raw) == _identity?.pubkey) {
      unawaited(fs.keep(NostrEvent.fromJson(raw), seal: u.seal));
      return;
    }
    // Never re-upload a wrap that came from the archive.
    if (u.fromArchive) return;
    // Never archive wraps to Ghost Mode keys; the authed upload would link the ghost key to this account.
    final to = _wrapRecipient(raw);
    if (to != null && _ref.read(ghostModeProvider).pubkeys.contains(to)) {
      return;
    }
    final self = _identity?.pubkey;
    if (self == null) return;
    // Addressed to us → our inbox; to someone else → deposit into theirs.
    unawaited(sync.pmPut([raw]));
    sync.enqueueDeposit(raw, tier: WrapTier.normal);
  }

  /// Caps a channel list to the runtime limit before saving.
  List<Message> _capChannel(List<Message> msgs) =>
      _trimForStore(msgs, _channelMessageLimit);

  List<Message> _capPm(List<Message> msgs) =>
      _trimForStore(msgs, _pmStorageLimit);

  List<Message> _trimForStore(List<Message> msgs, int limit) {
    if (msgs.length <= limit) return msgs;
    final gone =
        _ref.read(appStateProvider).storeOverflow(msgs, limit).toSet();
    if (gone.isEmpty) return msgs;
    final wanted = <String>{};
    for (var i = 0; i < msgs.length; i++) {
      if (gone.contains(i)) continue;
      final root = msgs[i].threadRoot;
      if (root != null && root.isNotEmpty) wanted.add(root);
    }
    for (var i = 0; i < msgs.length && wanted.isNotEmpty; i++) {
      if (!gone.contains(i)) wanted.remove(threadKeyForMessage(msgs[i]));
    }
    return [
      for (var i = 0; i < msgs.length; i++)
        if (!gone.contains(i) ||
            (wanted.isNotEmpty && wanted.remove(threadKeyForMessage(msgs[i]))))
          msgs[i],
    ];
  }

  String _nymFor(String pubkey) {
    final u = _ref.read(appStateProvider).users[pubkey];
    return u?.nym ?? getNymFor(pubkey);
  }

  static String getNymFor(String pubkey) {
    // `nym#xxxx` fallback, never 'anon'.
    final suffix =
        pubkey.length >= 4 ? pubkey.substring(pubkey.length - 4) : '????';
    return 'nym#$suffix';
  }

  List<List<String>> _tags(Map<String, dynamic> rumor) {
    final raw = rumor['tags'];
    if (raw is! List) return const [];
    return raw
        .whereType<List>()
        .map((t) => t.map((e) => e.toString()).toList())
        .toList();
  }

  String? _tagValue(List<List<String>> tags, String name) {
    for (final t in tags) {
      if (t.isNotEmpty && t[0] == name && t.length > 1) return t[1];
    }
    return null;
  }

  // Composer attachments: Blossom upload and P2P file share.

  static String blossomAuthHeader(String hashHex, int nowSec) {
    final sk = keys.generatePrivateKey();
    final signed = schnorr.finalizeEvent(
      UnsignedEvent(
        pubkey: keys.getPublicKeyHex(sk),
        createdAt: nowSec,
        kind: EventKind.blossomAuth,
        tags: [
          ['t', 'upload'],
          ['x', hashHex],
          ['expiration', '${nowSec + 600}'],
        ],
        content: 'Uploading blob with SHA-256 hash',
      ),
      sk,
    );
    return 'Nostr ${base64.encode(utf8.encode(jsonEncode(signed.toJson())))}';
  }

  Future<String?> uploadImage(
    Uint8List original, {
    required String contentType,
    void Function(double progress)? onProgress,
  }) async {
    final identity = _identity;
    final sig = _signer;
    if (identity == null || sig == null) return null;
    final refused = avifUploadRefusal(original, contentType);
    if (refused != null) {
      lastUploadFailure = refused;
      return null;
    }
    final bytes = contentType == 'application/octet-stream'
        ? original
        : await cleanMedia(original);

    onProgress?.call(0.15);
    // SHA-256 for the BUD-02 `x` tag.
    final hashHex = sha256Hex(bytes);
    onProgress?.call(0.55);

    final authHeader = blossomAuthHeader(
        hashHex, DateTime.now().millisecondsSinceEpoch ~/ 1000);

    final api = ApiClient();
    try {
      final done = await _blossomUploader.upload(kBlossomServers, contentType,
          (server, type) async {
        final data =
            await api.uploadBlob(bytes, server, authHeader, contentType: type);
        final url = data['url'];
        return url is String ? url : null;
      }, size: bytes.length);
      if (done == null) {
        lastUploadFailure = _blossomUploader.lastFailure;
        return null;
      }
      lastUploadFailure = '';
      onProgress?.call(1.0);
      _ref.read(lowDataOpenedProvider.notifier).open(done.url);
      final fallbacks = _ref.read(mediaFallbacksProvider);
      fallbacks.recordPredictedMirrors(done.url, [
        for (final s in kBlossomServers)
          if (s != done.server) predictMirrorUrl(s, hashHex, done.url),
      ]);
      unawaited(_mirrorBlobBackground(done.url, done.server, authHeader)
          .then((mirrors) => fallbacks.recordConfirmedMirrors(done.url, mirrors)));
      return done.url;
    } finally {
      api.dispose();
    }
  }

  final BlossomUploader _blossomUploader = BlossomUploader();
  String lastUploadFailure = '';

  /// Mirrors a blob to the other Blossom servers via the proxy with the same upload auth; best-effort.
  Future<List<String>> _mirrorBlobBackground(
    String primaryUrl,
    String excludeServer,
    String authHeader,
  ) async {
    final remaining = kBlossomServers.where((s) => s != excludeServer).toList();
    final mirrors = <String>[];
    if (remaining.isEmpty) return mirrors;
    final api = ApiClient();
    try {
      await Future.wait(remaining.map((server) async {
        try {
          final data = await api.mirrorBlob(primaryUrl, server, authHeader);
          final url = data['url'];
          if (url is String && url.isNotEmpty) mirrors.add(url);
        } catch (e) {
          debugPrint('Blossom mirror to $server failed: $e');
        }
      }));
    } finally {
      api.dispose();
    }
    return mirrors;
  }

  /// Shares [bytes] as a P2P file and announces the offer in the active conversation.
  Future<void> shareP2PFile({
    required Uint8List bytes,
    required String name,
    required String type,
  }) async {
    final identity = _identity;
    final service = _service;
    final here = _ref.read(appStateProvider).view;
    if (isBluetoothMeshView(here)) {
      _emitSystemMessage(tr(kMeshNotRunning));
      return;
    }
    final p2p = _ref.read(p2pServiceProvider);
    p2p.start();
    final clean = await cleanMedia(bytes);
    final appState = _ref.read(appStateProvider.notifier);
    final state = _ref.read(appStateProvider);
    final view = state.view;
    final offer = p2p.shareFile(
      bytes: clean,
      name: name,
      type: type,
      audience: switch (view.kind) {
        ViewKind.pm => () => [view.id],
        ViewKind.group => () =>
            appState.groupById(view.id)?.members ?? const <String>[],
        _ => null,
      },
    );
    final content =
        'Sharing file through Nymchat: ${offer.name} (${formatFileSize(offer.size)})';

    // PM/group offers gift-wrap a normal message with the `offer` tag; the echo carries the shared nymMessageId.
    if (view.kind == ViewKind.pm) {
      if (identity == null || service == null) {
        appState.sendLocal(content, fileOffer: offer.toJson());
        return;
      }
      final nymMessageId = PmLogic.generateSharedEventId();
      appState.sendLocal(
        content,
        fileOffer: offer.toJson(),
        nymMessageId: nymMessageId,
      );
      final base = PmLogic.buildPmRumor(
        selfPubkey: identity.pubkey,
        recipientPubkey: view.id,
        content: content,
        nymMessageId: nymMessageId,
      );
      // buildPmRumor has no extra-tag seam, so append the offer tag here.
      final rumor = UnsignedEvent(
        pubkey: base.pubkey,
        createdAt: base.createdAt,
        kind: base.kind,
        tags: [...base.tags, fileOfferTag(offer)],
        content: base.content,
      );
      try {
        final peerKem = _pqLayeredPeerKey(view.id);
        final supportToken = pmSupportTokenFor(view.id);
        await service.publishPM(
          rumor: PmLogic.withSupportToken(rumor, supportToken),
          recipientPubkey: view.id,
          settings: _msgSettings,
          onWrap: _archiveSentWrap,
          recipientKemPublicKey: peerKem,
          recipientLayered: peerKem != null,
          selfKemPublicKey: pqSelfKey(),
          selfLayered: pqSelfUsesLayered(),
          wrapTags: PmLogic.supportWrapTags(supportToken),
        );
      } catch (_) {
        // The echo id isn't exposed here; leave the bubble as sent.
      }
      return;
    }

    if (view.kind == ViewKind.group) {
      final group = appState.groupById(view.id);
      if (identity == null || service == null || group == null) {
        appState.sendLocal(content, fileOffer: offer.toJson());
        return;
      }
      final ek = _groups!.keysFor(group.id);
      final next = ek.rotateSelf();
      _applyEphemeralKeys();
      // After a self-key rotation: persist, re-REQ the ephemeral sub, and sync so other devices can decrypt.
      _afterSelfKeyRotation();
      final nymMessageId = GroupLogic.generateGroupId();
      appState.sendLocal(
        content,
        fileOffer: offer.toJson(),
        nymMessageId: nymMessageId,
      );
      final rumor = GroupLogic.buildGroupMessageRumor(
        group: group,
        selfPubkey: identity.pubkey,
        content: content,
        nymMessageId: nymMessageId,
        ephemeralPk: next.pk,
        extraTags: [fileOfferTag(offer)],
      );
      await service.publishGroupMessage(
        rumor: rumor,
        recipients: group.members,
        encryptTo: (pk) => ek.encryptionPubkeyFor(pk, identity.pubkey),
        settings: _msgSettings,
        onWrap: _archiveSentWrap,
        kemKeyFor: _pqGroupKeyFor,
        layeredFor: _pqGroupLayeredFor,
      );
      return;
    }

    // Channel: local echo, then publish with the offer tag.
    final echo = appState.sendLocal(content, fileOffer: offer.toJson());
    if (identity == null || service == null) return;
    final isGeo = state.channels
        .any((c) => c.key == view.id.toLowerCase() && c.isGeohash);
    // Hand-built so the offer tag can be appended to the base channel tags.
    final nowSec = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    final unsigned = UnsignedEvent(
      pubkey: identity.pubkey,
      createdAt: nowSec,
      kind: isGeo ? EventKind.geoChannel : EventKind.namedChannel,
      tags: [
        ...nymTags(_wireNym(identity)),
        fileOfferTag(offer),
        ['ms', '$nowMs'],
        [isGeo ? 'g' : 'd', view.id],
      ],
      content: content,
    );
    final sig = _signer;
    if (sig == null) return;
    final userPow = _ref.read(settingsProvider.notifier).powDifficulty;
    final mined = await pow.mineNonce(
      unsigned,
      userPow > pow.kNymchatPowFloor ? userPow : pow.kNymchatPowFloor,
    );
    final signed = await sig.sign(mined);
    await service.pool.publish(signed);
    // Reconcile the echo with the real id so the relay echo dedups.
    if (echo != null) {
      _ref.read(appStateProvider.notifier).replaceOptimistic(
            echo.id,
            signed.id,
            realCreatedAt: signed.createdAt,
            realMs: nowMs,
            powTarget: EventMapper.powTargetOf(signed),
          );
    }
  }

  // P2P signaling transport: kinds 25051/25052, gift-wrapped or plain.

  void Function(String senderPubkey, int kind, String content, {bool sealed})?
      _p2pHandler;

  void _onSealedP2P(String sender, int kind, Map<String, dynamic> rumor) {
    final content = rumor['content'];
    if (content is! String) return;
    if (kind == EventKind.p2pSignaling) {
      final at = (rumor['created_at'] as num?)?.toInt() ?? 0;
      final now = DateTime.now().millisecondsSinceEpoch ~/ 1000;
      if ((now - at).abs() > P2PConstants.signalTtlSec) return;
    }
    _p2pHandler?.call(sender, kind, content, sealed: true);
  }

  bool get canSealP2P => _service != null && _identity != null && _signer != null;

  Future<void> publishSealedP2P({
    required int kind,
    required List<String> to,
    required String content,
    required int ttlSec,
  }) async {
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null || to.isEmpty) return;
    final now = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final expiresAt = now + ttlSec;
    await service.publishGiftWrappedRumor(
      rumor: UnsignedEvent(
        pubkey: identity.pubkey,
        createdAt: now,
        kind: kind,
        tags: [
          if (to.length == 1) ['p', to.single],
          ['expiration', '$expiresAt'],
        ],
        content: content,
      ),
      recipients: to,
      expiration: expiresAt,
    );
  }

  Subscription? _p2pSub;

  /// Subscribes to P2P events addressed to us; returns an unsubscribe callback.
  void Function() subscribeP2P(
    void Function(String senderPubkey, int kind, String content,
            {bool sealed})
        onEvent,
  ) {
    _p2pHandler = onEvent;
    final service = _service;
    final identity = _identity;
    if (service == null || identity == null) {
      return () => _p2pHandler = null;
    }
    final sub = service.pool.subscribe([
      NostrFilter(
        kinds: [EventKind.p2pSignaling, EventKind.p2pFileStatus],
        tags: {
          'p': [identity.pubkey],
        },
      ),
    ]);
    service.markLiveSubscription(sub);
    _p2pSub = sub;
    final streamSub = sub.events.listen((e) {
      if (_acceptsNymOnly(e)) onEvent(e.pubkey, e.kind, e.content);
    });
    return () {
      _p2pHandler = null;
      unawaited(streamSub.cancel());
      service.pool.closeSubscription(sub);
      if (identical(_p2pSub, sub)) _p2pSub = null;
    };
  }

  /// Signs and publishes a plain (not gift-wrapped) P2P event.
  Future<void> publishP2P({
    required int kind,
    required List<List<String>> tags,
    required String content,
  }) async {
    final service = _service;
    final identity = _identity;
    final sig = _signer;
    if (service == null || identity == null || sig == null) return;
    final unsigned = UnsignedEvent(
      pubkey: identity.pubkey,
      createdAt: DateTime.now().millisecondsSinceEpoch ~/ 1000,
      kind: kind,
      tags: service.withAttest(tags),
      content: content,
    );
    final signed = await sig.sign(unsigned);
    await service.pool.publish(signed);
  }

  Map<String, int>? _reported;
  String? _reportedOwner;
  final Set<String> _reportSending = {};

  final ValueNotifier<int> reportedRevision = ValueNotifier<int>(0);

  @visibleForTesting
  Future<void> Function(NostrEvent event)? reportPublishForTest;

  @visibleForTesting
  set signerForTest(EventSigner s) => _signer = s;

  Map<String, int> _reportRecord() {
    final owner = 'id:${_identity?.pubkey ?? ''}';
    final cur = _reported;
    if (cur != null && _reportedOwner == owner) return cur;
    Object? raw;
    try {
      final s = _ref.read(keyValueStoreProvider).getString(ReportRecord.storeKey);
      if (s != null && s.isNotEmpty) raw = jsonDecode(s);
    } catch (_) {}
    _reportedOwner = owner;
    return _reported = ReportRecord.merge(raw, null);
  }

  bool isTargetReported(String key) =>
      key.isNotEmpty && _reportRecord().containsKey(key);

  static final RegExp _reportKeyShape = RegExp(r'^[0-9a-f]{64}$');

  bool reportTargetAllowed(String pubkey, {Message? message}) {
    if (!_reportKeyShape.hasMatch(pubkey)) return false;
    final s = _ref.read(appStateProvider);
    if (pubkey == s.selfPubkey || pubkey == _identity?.pubkey) return false;
    if (isOwnShareExcludedKey(pubkey)) return false;
    if (_ref.exists(ghostModeProvider) &&
        _ref.read(ghostModeProvider).pubkeys.contains(pubkey)) {
      return false;
    }
    final bridge = _ref.exists(meshControllerProvider)
        ? _ref.read(meshControllerProvider.notifier).bridge
        : null;
    if (bridge != null && bridge.isSyntheticPubkey(pubkey)) return false;
    var own = false, mesh = false, relay = bridge?.isLinkedPubkey(pubkey) ?? false;
    void see(Message m) {
      if (m.pubkey != pubkey) return;
      if (m.isOwn) {
        own = true;
      } else if (!m.viaMesh && _reportKeyShape.hasMatch(m.id)) {
        relay = true;
      } else if (m.viaMesh || m.isHistorical) {
        mesh = true;
      }
    }

    if (message != null) see(message);
    for (final list in s.messages.values) {
      for (final m in list) {
        see(m);
      }
    }
    return !own && (relay || !mesh);
  }

  String? reportMessageId(String? messageId) {
    if (messageId == null || messageId.isEmpty) return null;
    final s = _ref.read(appStateProvider);
    if (s.polls.containsKey(messageId)) return messageId;
    var public = false;
    for (final e in s.messages.entries) {
      for (final m in e.value) {
        if (m.id != messageId && m.nymMessageId != messageId) continue;
        if (e.key.startsWith('pm-') ||
            e.key.startsWith('group-') ||
            m.isPM ||
            m.isGroup ||
            m.anonLane ||
            m.viaMesh) {
          return null;
        }
        public = true;
      }
    }
    return public ? messageId : null;
  }

  String reportEntryKey(String pubkey, String? messageId) {
    final id = reportMessageId(messageId);
    return ReportRecord.keyFor(
        pubkey: pubkey, messageId: id, includeMessage: id != null);
  }

  String reportEntryBlocked(String pubkey, String? messageId) {
    final msg = reportEntryKey(pubkey, messageId);
    if (!isTargetReported(msg)) return '';
    final user = ReportRecord.keyFor(pubkey: pubkey);
    return msg == user || isTargetReported(user) ? msg : '';
  }

  String? reportMessageLockedNote(String pubkey, String? messageId) {
    final msg = reportEntryKey(pubkey, messageId);
    return msg.startsWith('e:') && isTargetReported(msg) ? reportRefusal(msg) : null;
  }

  String reportRefusal(String key) {
    switch (ReportRecord.refusal(key)) {
      case 'You already reported this message.':
        return tr('You already reported this message.');
      case 'You already reported this emoji pack.':
        return tr('You already reported this emoji pack.');
      default:
        return tr('You already reported this user.');
    }
  }

  void showReportRefusal(String key) => _emitSystemMessage(reportRefusal(key));

  void _noteReported(String key) {
    if (key.isEmpty) return;
    _reported = ReportRecord.add(
        _reportRecord(), key, DateTime.now().millisecondsSinceEpoch ~/ 1000);
    reportedRevision.value++;
    try {
      _ref
          .read(keyValueStoreProvider)
          .setString(ReportRecord.storeKey, jsonEncode(_reported));
    } catch (_) {}
    syncSettings(delay: prefSyncDebounce);
  }

  void _applyReportedSync(Object? raw) {
    if (raw is! Map) return;
    final cur = _reportRecord();
    final next = ReportRecord.merge(cur, raw);
    if (jsonEncode(next) == jsonEncode(cur)) return;
    _reported = next;
    try {
      _ref
          .read(keyValueStoreProvider)
          .setString(ReportRecord.storeKey, jsonEncode(next));
    } catch (_) {}
    reportedRevision.value++;
  }

  Future<bool> _publishReport(List<List<String>> tags, String? details) async {
    final key = ReportRecord.keyOfTags(tags);
    if (key.isNotEmpty &&
        (isTargetReported(key) || _reportSending.contains(key))) {
      showReportRefusal(key);
      return false;
    }
    final service = _service;
    final identity = _identity;
    final liveSigner = _signer;
    final hook = reportPublishForTest;
    if ((service == null && hook == null) ||
        identity == null ||
        liveSigner == null) {
      return false;
    }
    if (key.isNotEmpty) _reportSending.add(key);
    try {
      final unsigned = UnsignedEvent(
        pubkey: liveSigner.pubkey,
        createdAt: DateTime.now().millisecondsSinceEpoch ~/ 1000,
        kind: 1984,
        tags: tags,
        content: '',
      );
      final signed = await liveSigner.sign(unsigned);
      if (hook != null) {
        await hook(signed);
      } else {
        await service!.pool.publish(signed);
      }
      final typed = details ?? '';
      if (typed.trim().isNotEmpty) {
        unawaited(_sendReportDetails(signed, typed, liveSigner));
      }
      _noteReported(key);
      _emitSystemMessage(tr('Report submitted successfully'));
      return true;
    } catch (_) {
      _emitSystemMessage(tr('Failed to submit report'));
      return false;
    } finally {
      _reportSending.remove(key);
    }
  }

  static const int _reportDetailsMax = 4000;

  static String _clipReportDetails(String details) {
    if (details.length <= _reportDetailsMax) return details;
    final last = details.codeUnitAt(_reportDetailsMax - 1);
    final cut = last >= 0xD800 && last <= 0xDBFF
        ? _reportDetailsMax - 1
        : _reportDetailsMax;
    return details.substring(0, cut);
  }

  Future<bool> _sendReportDetails(
      NostrEvent report, String details, EventSigner signer) async {
    try {
      final api = _api ??= ApiClient();
      final body = <String, dynamic>{
        'action': 'report-details',
        'pubkey': report.pubkey,
        'report': report.toJson(),
        'details': _clipReportDetails(details),
      };
      final auth = await Nip98Auth.buildWrite(
        action: 'report-details',
        url: api.storageUrl,
        signer: signer,
        payload: Nip98Auth.payloadHashHex(body),
      );
      if (auth == null || auth['pubkey'] != report.pubkey) return false;
      await api.storageAction({...body, 'auth': auth}, socket: false);
      return true;
    } catch (_) {
      return false;
    }
  }

  Future<bool> submitReport({
    required String pubkey,
    String? messageId,
    required String type,
    String? details,
  }) {
    if (!reportTargetAllowed(pubkey)) return Future.value(false);
    final id = reportMessageId(messageId);
    return _publishReport([
      ['p', pubkey, type],
      if (id != null) ['e', id, type],
    ], details);
  }

  void _onGlobalEmojiBlocks(Object? ep, Object? epu) {
    try {
      _ref.read(liveCustomEmojiProvider.notifier).applyGlobalBlocks(ep, epu);
    } catch (_) {}
  }

  Future<bool> submitEmojiPackReport({
    required String coord,
    required String type,
    String? details,
  }) async {
    final tags = EmojiBlock.reportTags(coord, type);
    if (tags.isEmpty) return false;
    return _publishReport(tags, details);
  }

  String _stripHiddenEmoji(String text) {
    try {
      return _ref.read(hiddenEmojiProvider).strip(text);
    } catch (_) {
      return text;
    }
  }

  bool _hiddenEmojiToken(String emoji) {
    try {
      return _ref.read(hiddenEmojiProvider).token(emoji);
    } catch (_) {
      return false;
    }
  }

  // Nymbot interception (`?` / @Nymbot).

  static const String nymbotPubkey =
      'fb242a282d605f5f8141da8087a3ff0c16b255935306b324b578b43c6cf54bb2';

  /// Used for the "Nymchat Developer" verified badge.
  static const String verifiedDeveloperPubkey =
      'd49a9023a21dba1b3c8306ca369bf3243d8b44b8f0b6d1196607f7b0990fa8df';

  bool isVerifiedDeveloper(String pubkey) => pubkey == verifiedDeveloperPubkey;

  /// Case-insensitive, so legacy-encoded ids still count for every bot-routing gate.
  bool isVerifiedBot(String pubkey) =>
      pubkey == nymbotPubkey || pubkey.toLowerCase() == nymbotPubkey;

  bool needsAiConsent(String text) {
    final trimmed = text.trim();
    if (trimmed.isEmpty || isCommandLine(trimmed)) return false;
    final view = _ref.read(appStateProvider).view;
    if (view.kind == ViewKind.pm && isVerifiedBot(view.id)) {
      return !botPMCommandRe.hasMatch(canonicalizeCommandInput(trimmed));
    }
    return shouldRouteToBot(trimmed);
  }

  /// True when a channel message should route to Nymbot: `?` command, @Nymbot mention, or a reply to Nymbot.
  bool shouldRouteToBot(String text) {
    final state = _ref.read(appStateProvider);
    if (state.view.kind != ViewKind.channel) return false;
    final canonical = canonicalizeCommandInput(text);
    if (isBotCommand(canonical) || isNymbotMention(_quoteBody(text))) {
      return true;
    }
    final body = canonicalizeCommandInput(_quoteBody(text));
    if (body != text.trim() && (isBotCommand(body) || isNymbotMention(body))) {
      return true;
    }
    if (_quotedNymbotAuthor(text) != null && body.isNotEmpty) return true;
    // A plain reply in a thread rooted on a Nymbot message continues that conversation.
    return body.isNotEmpty && _threadBotTarget(text) != null;
  }

  /// The open thread's root when replying in the current channel, else null, so sends are never mis-threaded.
  String? _composerThreadRoot() {
    if (!appThreadsEnabled) return null;
    final view = _ref.read(appStateProvider).view;
    if (view.kind != ViewKind.channel) return null;
    final at = _ref.read(activeThreadProvider);
    return (at != null && at.view == view) ? at.rootId : null;
  }

  /// The Nymbot message the open thread's next plain reply answers, or null; read before publishing.
  Message? _threadBotTarget(String text) {
    if (_quotedAuthor(text) != null) return null;
    final rootId = _composerThreadRoot();
    if (rootId == null) return null;
    final state = _ref.read(appStateProvider);
    return threadBotReplyTarget(state, state.view.storageKey, rootId);
  }

  /// Every line not starting with `>`, joined and trimmed.
  static String _quoteBody(String text) =>
      text.split('\n').where((l) => !l.startsWith('>')).join('\n').trim();

  /// The quoted author when replying to a Nymbot message, else null.
  static String? _quotedNymbotAuthor(String text) {
    final head = text.startsWith('>') ? parseQuoteHead(text.split('\n').first) : null;
    if (head == null) return null;
    final author = head.label.trim();
    return RegExp(r'^nymbot(#[a-f0-9]{4})?$', caseSensitive: false)
            .hasMatch(author)
        ? author
        : null;
  }

  /// Parses leading `> @Author: text` quote lines into `[{author, text}]` context for `?ask` / `?guess`.
  static List<Map<String, String>> _extractQuoteChain(String text) {
    final conversation = <Map<String, String>>[];
    String? author;
    var buf = <String>[];
    for (final line in text.split('\n')) {
      final head = line.startsWith('>') ? parseQuoteHead(line) : null;
      if (head != null) {
        if (author != null) {
          conversation.add({'author': author, 'text': buf.join('\n').trim()});
        }
        author = head.label.trim();
        buf = [head.body];
      } else if (line.startsWith('>') && author != null) {
        buf.add(line.replaceFirst(RegExp(r'^>\s?'), ''));
      } else if (author != null) {
        conversation.add({'author': author, 'text': buf.join('\n').trim()});
        author = null;
        buf = [];
      }
    }
    if (author != null) {
      conversation.add({'author': author, 'text': buf.join('\n').trim()});
    }
    // Strip the wire envelope from Nymbot's own turns; the model writes it itself.
    final out = <Map<String, String>>[];
    for (final e in conversation) {
      final isBot = _rxNymbotAuthor.hasMatch((e['author'] ?? '').trim());
      final text = isBot
          ? threadEntryText(e['text'] ?? '', isBot: true)
          : (e['text'] ?? '');
      if (text.trim().isEmpty) continue;
      out.add({'author': e['author']!, 'text': text});
    }
    return out;
  }

  static final RegExp _rxNymbotAuthor =
      RegExp(r'^nymbot(?:#[0-9a-f]{4})?$', caseSensitive: false);

  /// Routes a channel message to Nymbot and publishes the worker-signed reply verbatim.
  Future<void> routeToBot(String rawText) async {
    final state = _ref.read(appStateProvider);
    final view = state.view;
    if (view.kind != ViewKind.channel) {
      await _sendMessageContent(rawText);
      return;
    }
    final request =
        await _botChannelRequest(rawText, _threadBotTarget(rawText));
    if (request != null && !await AiConsent.instance.ensure()) {
      _emitSystemMessage(AiConsentStrings.offNotice);
      return;
    }
    final identity = _identity;
    final sending = _sendMessageContent(rawText);
    if (request == null) {
      await sending;
      return;
    }

    final senderNym = identity != null
        ? '${stripPubkeySuffix(identity.nym)}#${getPubkeySuffix(identity.pubkey)}'
        : null;
    final storageKey = view.storageKey;
    Future<void> ask() async {
      final run = _botChannelRunBegin(storageKey);
      final outcome = await _botChannelExchange({
        ...request,
        'senderNym': ?senderNym,
        'askerPubkey': ?identity?.pubkey,
      }, storageKey, run);
      _botChannelRunEnd(run);
      if (!outcome.answered) _botChannelFailureNotice(outcome);
    }

    await Future.wait([sending, ask()]);
  }

  static String? _quotedAuthor(String text) {
    final head = text.startsWith('>') ? parseQuoteHead(text.split('\n').first) : null;
    return head?.label.trim();
  }

  Future<Map<String, dynamic>?> _botChannelRequest(
      String rawText, Message? threadTarget,
      {String? sendAsSelf}) async {
    final view = _ref.read(appStateProvider).view;
    final body = _quoteBody(rawText);
    var content =
        canonicalizeCommandInput(body.isNotEmpty ? body : rawText.trim());

    if (!isBotCommand(content) && isNymbotMention(content)) {
      final question = stripNymbotMention(content);
      if (question.isNotEmpty) {
        content = '?ask $question';
      } else {
        final chain = _extractQuoteChain(rawText);
        final quoted = chain.isNotEmpty ? (chain.first['text'] ?? '') : '';
        if (quoted.isNotEmpty) content = '?ask $quoted';
      }
    }

    final threadRoot = _composerThreadRoot();
    final gameTokenRe = RegExp(r'\[gc:[A-Za-z0-9+/=]+\]');
    if (_quotedNymbotAuthor(rawText) != null && !content.startsWith('?')) {
      content = (gameTokenRe.hasMatch(rawText) ? '?guess ' : '?ask ') + content;
    } else if (threadTarget != null && !content.startsWith('?')) {
      content =
          (gameTokenRe.hasMatch(threadTarget.content) ? '?guess ' : '?ask ') +
              content;
    }

    final parsed = parseBotCommand(content);
    if (parsed == null) return null;

    final channelKey = view.id.startsWith('#') ? view.id.substring(1) : view.id;
    final storageKey = view.storageKey;
    final cmd = parsed.name;

    var conversation = const <Map<String, String>>[];
    if (cmd == 'ask' || cmd == 'guess') {
      if (threadRoot != null) {
        conversation = threadBotConversation(
            _ref.read(appStateProvider), storageKey, threadRoot,
            exclude: rawText, publishedOnly: sendAsSelf != null);
      }
      if (conversation.isEmpty) {
        conversation = _extractQuoteChain(rawText);
        final own = sendAsSelf ?? _identity?.pubkey;
        if (own != null) {
          conversation = markOwnBotEntries(
              conversation, _ref.read(appStateProvider), storageKey, own);
        }
      }
    }

    var channelMessages = const <Map<String, dynamic>>[];
    var activeUsers = const <Map<String, dynamic>>[];
    const aiCommands = {'ask', 'summarize'};
    const memoryCommands = {'top', 'last', 'seen', 'who'};
    if (aiCommands.contains(cmd) || memoryCommands.contains(cmd)) {
      var contextKeys = {storageKey};
      final memory = memoryCommands.contains(cmd);
      final asOther = sendAsSelf != null;
      if (cmd == 'ask' && parsed.args.isNotEmpty) {
        final referenced = await _resolveReferencedChannels(parsed.args,
            fetch: !asOther, exactOnly: asOther);
        if (referenced.isNotEmpty) contextKeys = referenced;
      }
      final ctxState = _ref.read(appStateProvider);
      channelMessages = _botChannelMessages(ctxState, contextKeys,
          allChannels: memory && !asOther,
          unlimited: memory,
          markPending: asOther);
      activeUsers = _botActiveUsers(ctxState, contextKeys,
          allUsers: memory && !asOther, bare: memory);
      if (sendAsSelf != null) {
        final scrubbed = sendAsScrubContext(
          messages: channelMessages,
          users: activeUsers,
          activePubkey: sendAsSelf,
        );
        channelMessages = scrubbed.messages;
        activeUsers = [
          for (final u in scrubbed.users)
            u['pubkey'] == sendAsSelf && u.containsKey('flair')
                ? _sendAsViewerShop(u, sendAsSelf)
                : u,
        ];
      }
    }

    return {
      'command': cmd,
      'args': parsed.args,
      'geohash': channelKey,
      'conversation': conversation,
      'publishedContent': rawText,
      'channelMessages': channelMessages,
      'activeUsers': activeUsers,
      'threadRoot': ?threadRoot,
      'lang': LocalizationService.instance.language,
    };
  }

  Future<_BotChannelOutcome> _botChannelExchange(
    Map<String, dynamic> body,
    String storageKey,
    _BotChannelRun run, {
    Stream<Map<String, dynamic>> Function(Map<String, dynamic> body)? open,
    Future<void> Function(NostrEvent event)? publish,
  }) async {
    final service = _service;
    final reply = publish ?? (NostrEvent e) => _publishBotReply(e, service);
    final relay = publish ??
        (NostrEvent e) async {
          if (service != null && identical(_service, service)) {
            await service.pool.publish(e);
          }
        };
    final done = Completer<_BotChannelOutcome>();
    StreamSubscription<Map<String, dynamic>>? sub;
    void finish(_BotChannelOutcome o) {
      if (done.isCompleted) return;
      done.complete(o);
      unawaited(sub?.cancel());
    }

    run.onTimeout = () =>
        finish(const _BotChannelOutcome(status: 0, reason: 'timeout'));
    try {
      await AiConsent.instance.guard();
      final source = open ?? (_api ??= ApiClient()).botChannelLines;
      sub = source({...body, 'stream': true}).listen(
        (line) {
          final state = line['state'];
          final typing = line['typing'];
          if (typing is Map) {
            final tags = typing['tags'];
            if (tags is List) {
              for (final t in tags) {
                if (t is List && t.length > 1 && t[0] == 'run') {
                  final id = _botRunIdOf(t[1]?.toString());
                  if (id.isNotEmpty && run.remoteId != id) {
                    run.remoteId = id;
                    if (!run.ended) _botChannelRunsSave();
                  }
                }
              }
            }
          }
          if (state == 'done') {
            finish(_BotChannelOutcome(
                status: 200, event: line['event'], typing: line['typing']));
            return;
          }
          if (typing is Map) {
            unawaited(_relayBotTyping(
                Map<String, dynamic>.from(typing), storageKey, relay));
          }
          if (state == 'thinking') {
            final limit = line['limitMs'];
            if (limit is num && limit > 0 && limit <= 600000) {
              _botChannelRunExtend(run, limit.toInt());
            }
            if (!run.ended) _botChannelRunsSave();
            _paintBotThinking(storageKey);
          } else if (state == 'failed') {
            final status = line['status'];
            final reason = line['reason'];
            finish(_BotChannelOutcome(
              status: status is num ? status.toInt() : 0,
              reason: reason == 'rate' ||
                      reason == 'timeout' ||
                      reason == 'blocked'
                  ? reason as String
                  : 'error',
            ));
          }
        },
        onError: (Object e) => finish(_BotChannelOutcome(
          status: e is ApiException ? e.statusCode : 0,
          reason: e is ApiException
              ? (e.statusCode == 429 ? 'rate' : 'error')
              : (run.timedOut ? 'timeout' : 'lost'),
        )),
        onDone: () => finish(_BotChannelOutcome(
            status: 0, reason: run.timedOut ? 'timeout' : 'lost')),
        cancelOnError: true,
      );
    } catch (e) {
      debugPrint('Nymbot command failed: $e');
      finish(const _BotChannelOutcome(status: 0, reason: 'lost'));
    }
    final outcome = await done.future;
    if (run.landed && outcome.event is! Map) {
      return const _BotChannelOutcome(status: 200, answered: true);
    }
    if (publish == null && !identical(_service, service)) {
      return const _BotChannelOutcome(status: 0, reason: 'lost');
    }
    final raw = outcome.event;
    if (raw is! Map) return outcome;
    final botEvent = NostrEvent.fromJson(Map<String, dynamic>.from(raw));
    if (EventMapper.channelKeyOf(botEvent) == null) {
      return const _BotChannelOutcome(status: 200, reason: 'error');
    }
    if (!run.landed &&
        (botReplyVerifyForTest ?? schnorr.verifyEvent)(botEvent)) {
      try {
        _onEvent(botEvent);
      } catch (_) {}
    }
    unawaited(reply(botEvent).catchError((Object _) {}).then((_) {
      final typing = outcome.typing;
      if (typing is Map) {
        return _relayBotTyping(
            Map<String, dynamic>.from(typing), storageKey, relay);
      }
    }));
    return const _BotChannelOutcome(status: 200, answered: true);
  }

  Future<void> _publishBotReply(
      NostrEvent botEvent, NostrService? service) async {
    final hook = botReplyPublishForTest;
    if (hook != null) {
      await hook(botEvent);
    } else if (service != null && identical(_service, service)) {
      final geo = botEvent.kind == EventKind.geoChannel
          ? (botEvent.tagValue('g') ?? '')
          : '';
      if (geo.isEmpty) {
        await service.pool.publish(botEvent);
      } else {
        await service.pool.publishGeo(botEvent, [
          for (final r in service.closestGeoRelays(geo)) r.url,
        ]);
      }
    }
  }

  Future<void> _relayBotTyping(Map<String, dynamic> raw, String storageKey,
      Future<void> Function(NostrEvent event)? publish) async {
    final NostrEvent ev;
    try {
      ev = NostrEvent.fromJson(raw);
    } catch (_) {
      return;
    }
    if (ev.kind != EventKind.channelTyping || !isVerifiedBot(ev.pubkey)) return;
    final status = ev.tagValue('typing');
    final chan = ev.tagValue('g') ?? ev.tagValue('d');
    if ((status != 'start' && status != 'stop') ||
        chan == null ||
        '#${chan.toLowerCase()}' != storageKey.toLowerCase()) {
      return;
    }
    try {
      final hook = botTypingPublishForTest;
      if (hook != null) {
        await hook(ev);
      } else if (publish != null) {
        await publish(ev);
      } else {
        await _service?.pool.publish(ev);
      }
    } catch (_) {}
  }

  _BotChannelRun _botChannelRunBegin(String storageKey) {
    final now = DateTime.now().millisecondsSinceEpoch;
    final run = _BotChannelRun(storageKey, now, now + _kBotChannelRunMaxMs);
    _botChannelRuns.putIfAbsent(storageKey, () => <_BotChannelRun>{}).add(run);
    _botChannelRunArm(run);
    _botChannelRunsSave();
    _paintBotThinking(storageKey);
    return run;
  }

  void _botChannelRunArm(_BotChannelRun run) {
    if (run.ended) return;
    run.timer?.cancel();
    final wait = run.endAt - DateTime.now().millisecondsSinceEpoch;
    run.timer = Timer(Duration(milliseconds: wait < 0 ? 0 : wait), () {
      run.timedOut = true;
      run.onTimeout?.call();
    });
  }

  void _botChannelRunExtend(_BotChannelRun run, int limitMs) {
    final next = DateTime.now().millisecondsSinceEpoch + limitMs;
    if (next < run.deadline) {
      run.deadline = next;
      _botChannelRunArm(run);
    }
  }

  void _botChannelRunEnd(_BotChannelRun run) {
    if (run.ended) return;
    run.ended = true;
    run.timer?.cancel();
    final remote = run.remoteId;
    if (remote != null) _botRemoteRunEnd(run.key, remote);
    final set = _botChannelRuns[run.key];
    if (set != null) {
      set.remove(run);
      if (set.isEmpty) _botChannelRuns.remove(run.key);
    }
    _botChannelRunsSave();
    _paintBotThinking(run.key);
  }

  static final RegExp _rxBotRunId = RegExp(r'^[0-9a-f]{8,64}$');

  String _botRunIdOf(String? raw) {
    final id = (raw ?? '').toLowerCase();
    return _rxBotRunId.hasMatch(id) ? id : '';
  }

  void _botLocalRunLanded(String storageKey, String runId) {
    if (runId.isEmpty) return;
    final mine = _botChannelRuns[storageKey];
    if (mine == null) return;
    for (final r in List<_BotChannelRun>.of(mine)) {
      if (r.remoteId != runId) continue;
      r.landed = true;
      _botChannelRunEnd(r);
    }
  }

  void _botRemoteRunEnd(String storageKey, String runId) {
    if (runId.isNotEmpty) {
      _botRunsEnded.add(runId);
      while (_botRunsEnded.length > 200) {
        _botRunsEnded.remove(_botRunsEnded.first);
      }
    }
    final runs = _botTypingRuns[storageKey];
    if (runs == null) return;
    runs.remove(runId);
    if (runs.isEmpty) _botTypingRuns.remove(storageKey);
  }

  void _botTypingSignal(
      String storageKey, String status, String runId, int ttlMs,
      [List<String> askers = const <String>[]]) {
    if (status == 'stop') {
      _botRemoteRunEnd(storageKey, runId);
    } else if (runId.isEmpty || !_botRunsEnded.contains(runId)) {
      _botTypingRuns.putIfAbsent(storageKey,
          () => <String, ({int expires, List<String> askers})>{})[runId] = (
        expires: DateTime.now().millisecondsSinceEpoch + ttlMs,
        askers: askers.take(4).toList(),
      );
    }
    _paintBotThinking(storageKey);
  }

  bool _botRunAskerHidden(List<String> askers) {
    if (askers.isEmpty) return false;
    final st = _ref.read(appStateProvider);
    return askers.any(st.isPersonHidden);
  }

  void _botThinkingRefreshForFilters() {
    for (final key in _botTypingRuns.keys.toList()) {
      _paintBotThinking(key);
    }
  }

  void _paintBotThinking(String storageKey) {
    final now = DateTime.now().millisecondsSinceEpoch;
    var until = 0;
    for (final r in _botChannelRuns[storageKey] ?? const <_BotChannelRun>{}) {
      final end = r.endAt;
      if (end > until) until = end;
    }
    final remote = _botTypingRuns[storageKey];
    if (remote != null) {
      remote.removeWhere((_, run) => run.expires <= now);
      for (final run in remote.values) {
        if (_botRunAskerHidden(run.askers)) continue;
        if (run.expires > until) until = run.expires;
      }
      if (remote.isEmpty) _botTypingRuns.remove(storageKey);
    }
    try {
      if (until > now) {
        _ref.read(appStateProvider.notifier).setTyping(
              storageKey: storageKey,
              pubkey: nymbotPubkey,
              typing: true,
              expiresAtMs: until,
              everywhere: true,
            );
      } else {
        _clearBotThinking(storageKey);
      }
    } catch (_) {}
  }

  void _clearBotThinking(String storageKey) {
    try {
      _ref.read(appStateProvider.notifier).setTyping(
          storageKey: storageKey, pubkey: nymbotPubkey, typing: false);
    } catch (_) {}
  }

  void _botChannelRunsSave() {
    final now = DateTime.now().millisecondsSinceEpoch;
    final out = <Map<String, Object>>[];
    for (final set in _botChannelRuns.values) {
      for (final r in set) {
        out.add({
          'key': r.key,
          'startedAt': r.startedAt,
          'deadline': r.deadline,
          'seenAt': r.goneAt ?? now,
          'runId': ?r.remoteId,
        });
      }
    }
    try {
      final kv = _ref.read(keyValueStoreProvider);
      if (out.isEmpty) {
        unawaited(kv.remove(_kBotChannelRunsKey));
      } else {
        unawaited(kv.setString(_kBotChannelRunsKey, jsonEncode(out)));
      }
    } catch (_) {}
  }

  void _botChannelRunsRecover() {
    if (_botChannelRunsRecovered || _botChannelRuns.isNotEmpty) return;
    _botChannelRunsRecovered = true;
    Object? saved;
    try {
      final kv = _ref.read(keyValueStoreProvider);
      final raw = kv.getString(_kBotChannelRunsKey);
      unawaited(kv.remove(_kBotChannelRunsKey));
      saved = raw == null ? null : jsonDecode(raw);
    } catch (_) {
      saved = null;
    }
    if (saved is! List || saved.isEmpty) return;
    final now = DateTime.now().millisecondsSinceEpoch;
    final since = now - 30 * 60 * 1000;
    var lost = false;
    for (final r in saved) {
      if (r is! Map) continue;
      final key = r['key'];
      final startedAt = r['startedAt'];
      final deadline = r['deadline'];
      final runId = _botRunIdOf(r['runId']?.toString());
      final seen = r['seenAt'];
      final goneAt = seen is num && seen > 0 && seen <= now ? seen.toInt() : now;
      if (key is String &&
          key.isNotEmpty &&
          runId.isNotEmpty &&
          deadline is num &&
          _botChannelEndAt(deadline.toInt(), goneAt) > now &&
          deadline <= now + _kBotChannelRunMaxMs) {
        _botChannelRunRestore(key, startedAt is num ? startedAt.toInt() : now,
            deadline.toInt(), runId, goneAt);
      } else if (startedAt is num && startedAt > since) {
        lost = true;
      }
    }
    _botChannelRunsSave();
    if (lost) {
      _botChannelFailureNotice(const _BotChannelOutcome(status: 0, reason: 'lost'));
    }
  }

  void _botChannelRunRestore(
      String key, int startedAt, int deadline, String runId, int goneAt) {
    final run = _BotChannelRun(key, startedAt, deadline)
      ..remoteId = runId
      ..goneAt = goneAt;
    run.onTimeout = () {
      _botChannelRunEnd(run);
      _botChannelFailureNotice(
          const _BotChannelOutcome(status: 0, reason: 'timeout'));
    };
    _botChannelRuns.putIfAbsent(key, () => <_BotChannelRun>{}).add(run);
    _botChannelRunArm(run);
    _paintBotThinking(key);
  }

  void _botChannelFailureNotice(_BotChannelOutcome outcome) {
    String? text;
    if (outcome.reason == 'rate' || outcome.status == 429) {
      text = 'Too many requests to Nymbot right now. Try again in a minute.';
    } else if (outcome.reason == 'timeout' ||
        outcome.reason == 'lost' ||
        outcome.reason == 'blocked' ||
        outcome.status == 0 ||
        outcome.status >= 500 ||
        outcome.status == 200) {
      text = "Nymbot couldn't answer that one. Try again.";
    }
    if (text != null) showToast(tr(text));
  }

  /// Resolves `#channel` references in `?ask` args to storage keys, fetching unknown ones from D1 with a bounded wait.
  Future<Set<String>> _resolveReferencedChannels(String args,
      {bool fetch = true, bool exactOnly = false}) async {
    final names = <String>[];
    final refRx =
        RegExp(r'(?:^|[^a-z0-9])#([a-z0-9_-]+)', caseSensitive: false);
    for (final m in refRx.allMatches(args)) {
      final n = m.group(1)!.toLowerCase();
      if (!names.contains(n)) names.add(n);
    }
    if (names.isEmpty) return const {};
    final state = _ref.read(appStateProvider);
    final referenced = <String>{};
    final toFetch = <String>[];
    for (final name in names) {
      var found = false;
      if (state.messages.containsKey('#$name')) {
        referenced.add('#$name');
        found = true;
      }
      if (!found && !exactOnly) {
        for (final key in state.messages.keys) {
          if (!key.startsWith('#')) continue;
          final stored = key.substring(1).toLowerCase();
          if (stored == name ||
              stored.startsWith(name) ||
              name.startsWith(stored)) {
            referenced.add(key);
            found = true;
            break;
          }
        }
      }
      if (!found && !exactOnly) {
        // The sidebar may know a channel with no stored messages yet.
        for (final c in state.channels) {
          final k = c.key.toLowerCase();
          if (k == name || k.startsWith(name) || name.startsWith(k)) {
            referenced.add('#$k');
            found = true;
            break;
          }
        }
      }
      if (!found) {
        toFetch.add(name);
        referenced.add('#$name');
      }
    }
    if (toFetch.isNotEmpty && fetch) {
      // Brief bounded wait for the archive fetch.
      try {
        await Future.wait([
          for (final n in toFetch) _backfillChannelArchive(n),
        ]).timeout(const Duration(seconds: 2), onTimeout: () => const []);
      } catch (_) {
        // Best-effort: proceed with whatever ingested.
      }
    }
    return referenced;
  }

  /// Newest messages per referenced channel for AI commands; in-memory commands send all stored messages.
  static const int _kBotContextMsgLimit = 100;

  @visibleForTesting
  List<Map<String, dynamic>> debugBotChannelMessages(
          AppState state, Set<String> keys,
          {required bool allChannels}) =>
      _botChannelMessages(state, keys, allChannels: allChannels);

  @visibleForTesting
  List<Map<String, dynamic>> debugBotActiveUsers(
          AppState state, Set<String> keys,
          {required bool allUsers}) =>
      _botActiveUsers(state, keys, allUsers: allUsers);

  List<Map<String, dynamic>> _botChannelMessages(
      AppState state, Set<String> keys,
      {required bool allChannels,
      bool unlimited = false,
      bool markPending = false}) {
    final out = <Map<String, dynamic>>[];
    void mapList(String key, List<Message> msgs, {int? limit}) {
      final kept = msgs
          .where((m) =>
              !m.spamGated &&
              !(m.optimistic && !m.isOwn) &&
              !(m.isOwn && m.deliveryStatus == DeliveryStatus.failed) &&
              !state.isMessageFiltered(m))
          .toList();
      final start =
          (limit != null && kept.length > limit) ? kept.length - limit : 0;
      for (final m in kept.sublist(start)) {
        final text = state.stripBlockedQuotes(m.content, m.quoted);
        out.add({
          'nym': m.author,
          'pubkey': m.pubkey,
          'content': text.length > 300 ? text.substring(0, 300) : text,
          'timestamp': m.createdAt,
          'isBot': m.isBot,
          'channel': key,
          if (markPending &&
              (m.optimistic || m.deliveryStatus == DeliveryStatus.failed))
            'pending': true,
        });
      }
    }

    if (allChannels) {
      state.messages.forEach((key, msgs) {
        if (key.startsWith('pm-') || key.startsWith('group-')) return;
        if (state.isChannelHidden(key)) return;
        mapList(key, msgs);
      });
    } else {
      for (final key in keys) {
        if (key.startsWith('pm-') || key.startsWith('group-')) continue;
        if (key != state.view.storageKey && state.isChannelBlockedKey(key)) {
          continue;
        }
        final msgs = state.messages[key];
        if (msgs != null) {
          mapList(key, msgs, limit: unlimited ? null : _kBotContextMsgLimit);
        }
      }
    }
    out.sort(
        (a, b) => (a['timestamp'] as int).compareTo(b['timestamp'] as int));
    // Multi-channel merge keeps only the newest 100 overall.
    if (!allChannels && keys.length > 1 && out.length > _kBotContextMsgLimit) {
      return out.sublist(out.length - _kBotContextMsgLimit);
    }
    return out;
  }

  /// Active users for the bot context; AI commands include shop flair and style, in-memory commands bare entries.
  List<Map<String, dynamic>> _botActiveUsers(AppState state, Set<String> keys,
      {required bool allUsers, bool bare = false}) {
    final rawNames = [
      for (final k in keys) k.startsWith('#') ? k.substring(1) : k,
    ];
    final out = <Map<String, dynamic>>[];
    state.users.forEach((pubkey, user) {
      if (pubkey != state.selfPubkey &&
          state.isPersonHidden(pubkey, user.nym)) {
        return;
      }
      final inChannel = allUsers ||
          user.channels.any((c) => rawNames
              .any((r) => c == r || c.startsWith(r) || r.startsWith(c)));
      if (inChannel && user.nym.isNotEmpty) {
        final entry = <String, dynamic>{
          'nym': '${stripPubkeySuffix(user.nym)}#${getPubkeySuffix(pubkey)}',
          'pubkey': pubkey,
        };
        if (!bare) {
          final items = _shopItemsFor(pubkey);
          entry['flair'] = (items != null && items.flair.isNotEmpty)
              ? items.flair.map((f) => f.replaceFirst('flair-', '')).join(',')
              : null;
          entry['style'] =
              (items != null && items.style != null && items.style!.isNotEmpty)
                  ? items.style!.replaceFirst('style-', '')
                  : null;
        }
        out.add(entry);
      }
    });
    return out;
  }

  Map<String, dynamic> _sendAsViewerShop(
      Map<String, dynamic> entry, String pubkey) {
    final other = _ref.read(otherUsersShopProvider)[pubkey.toLowerCase()];
    return {
      ...entry,
      'flair': (other != null && other.flair.isNotEmpty)
          ? other.flair.map((f) => f.replaceFirst('flair-', '')).join(',')
          : null,
      'style': (other != null && other.style != null && other.style!.isNotEmpty)
          ? other.style!.replaceFirst('style-', '')
          : null,
    };
  }

  /// A user's active shop items for the bot context: self from live state, others from the shop-status cache.
  ({String? style, List<String> flair})? _shopItemsFor(String pubkey) {
    final self = _identity?.pubkey;
    if (self != null && pubkey == self) {
      final active = _ref.read(shopControllerProvider).active;
      return (style: active.style, flair: active.flair);
    }
    final other = _ref.read(otherUsersShopProvider)[pubkey.toLowerCase()];
    if (other == null) return null;
    return (style: other.style, flair: other.flair);
  }

  /// Binds the private Nymbot chat to the live identity; returns whether it bound.
  bool bindBotChat() {
    final identity = _identity;
    if (identity == null) return false;
    // The privkey enables per-action NIP-98 auth; delegated signers fall back to the pre-supplied blob.
    final bot = _ref.read(botChatControllerProvider.notifier);
    bot.bind(
      pubkey: identity.pubkey,
      privkey: identity.privkey,
    );
    // `?clear` also purges the D1 PM archive and syncs the cleared-at/welcomed markers.
    bot.pmArchivePurger = purgeBotPmArchive;
    bot.settingsSyncRequester = syncSettings;
    bot.prefChanged = _ref.read(settingsProvider.notifier).notePrefChanged;
    bot.anonKeysChanged = _applyEphemeralKeys;
    bot.anonEventPublisher = publishAnonLaneEvent;
    _applyEphemeralKeys();
    return true;
  }

  /// Best-effort purge of the Nymbot thread's wraps from the D1 archive so a clear can't be restored anywhere.
  Future<void> purgeBotPmArchive(List<String> wrapIds) async {
    final sync = _storageSync;
    if (sync == null || !sync.durableIdentity) return;
    await sync.pmDelete(wrapIds);
  }

  void _cancelTypingTimers() {
    _typingThrottle.clear();
    for (final t in _typingStartTimers.values) {
      t.cancel();
    }
    _typingStartTimers.clear();
    for (final t in _typingStopTimers.values) {
      t.cancel();
    }
    _typingStopTimers.clear();
    _typingStartedFor.clear();
  }

  Future<void> dispose() async {
    _answersClosed = true;
    _dmRetryTimer?.cancel();
    _dmRetryTimer = null;
    _pendingDms.clear();
    for (final t in _sendOkTimers.values) {
      t.cancel();
    }
    _sendOkTimers.clear();
    _pmBlockOff?.call();
    _pmBlockOff = null;
    _cancelTypingTimers();
    _stopGeoPresenceSend();
    _geoPresenceViewSub?.close();
    _geoPresenceViewSub = null;
    _presenceSettingsSub?.close();
    _presenceSettingsSub = null;
    _sidebarTypingScopeSub?.close();
    _sidebarTypingScopeSub = null;
    _flushTimer?.cancel();
    _chatNavTimer?.cancel();
    _chatNavTimer = null;
    _clearChatActivities();
    _liveInboundTimer?.cancel();
    _liveInboundTimer = null;
    _liveInboundBuffer.clear();
    // Drop buffered unwrapped gift-wraps; the session is tearing down.
    _cancelGiftWrapInbound();
    _settingsSyncTimer?.cancel();
    _replayReadStateTimer?.cancel();
    _profileBackfillTimer?.cancel();
    _dmRetryTimer?.cancel();
    _dmRetryTimer = null;
    _pqRootWaitTimer?.cancel();
    _pqRootWaitTimer = null;
    _pqRootWaiters.clear();
    clearShopReceiptWait();
    if (_p2pSub != null) {
      _service?.pool.closeSubscription(_p2pSub!);
      _p2pSub = null;
    }
    await _flush(); // final flush so unsaved messages/reactions persist
    await _cache?.close();
    await _service?.stop();
    _api?.dispose();
  }
}

/// Blossom upload servers in fallback order.
const List<String> kBlossomServers = [
  'https://blossom.band',
  'https://blossom.primal.net',
  'https://nostr.download',
];

final p2pServiceProvider = Provider<P2PService>((ref) {
  final controller = ref.read(nostrControllerProvider);
  final service = P2PService(_ControllerP2PTransport(controller));
  service.peerHidden = (pk) {
    final st = ref.read(appStateProvider);
    return st.blockedUsers.contains(pk) || st.isPersonHidden(pk);
  };
  // Route transfer status into the conversation and subscribe now so a pure receiver is listening.
  service.onSystemMessage = (m) {
    try {
      showToast(m);
    } catch (_) {}
  };
  service.start();
  ref.onDispose(service.dispose);
  return service;
});

class _ControllerP2PTransport implements P2PTransport {
  _ControllerP2PTransport(this._c);
  final NostrController _c;

  @override
  String get selfPubkey => _c.identity?.pubkey ?? '';

  @override
  Future<void> publishP2P({
    required int kind,
    required List<List<String>> tags,
    required String content,
  }) =>
      _c.publishP2P(kind: kind, tags: tags, content: content);

  @override
  bool get canSeal => _c.canSealP2P;

  @override
  Future<void> publishSealedP2P({
    required int kind,
    required List<String> to,
    required String content,
    required int ttlSec,
  }) =>
      _c.publishSealedP2P(
          kind: kind, to: to, content: content, ttlSec: ttlSec);

  @override
  void Function() subscribeP2P(
    void Function(String senderPubkey, int kind, String content,
            {bool sealed})
        onEvent,
  ) =>
      _c.subscribeP2P(onEvent);
}

/// Bridges the pure [CommandDispatcher] to the controller's engine methods.
class _CommandEngineAdapter implements CommandEngine {
  _CommandEngineAdapter(this._c);
  final NostrController _c;

  AppState get _state => _c._ref.read(appStateProvider);

  @override
  bool get inPM => _state.view.kind == ViewKind.pm;
  @override
  bool get inGroup => _state.view.kind == ViewKind.group;
  @override
  String get selfPubkey => _state.selfPubkey;
  @override
  Map<String, User> get users => _state.users;

  @override
  void sendToCurrentTarget(String content) =>
      unawaited(_c._sendMessageContent(content));
  @override
  void systemMessage(String text) => _c._emitSystemMessage(text);
  @override
  void feedMessage(String text) => _c._emitFeedMessage(text);

  @override
  void join(String channel) => _c.cmdJoin(channel);
  @override
  void clear() => _c.cmdClear();
  @override
  void leave() => _c.cmdLeave();
  @override
  void quit() => _c.cmdQuit();
  @override
  void setNick(String newNym) => unawaited(_c.cmdNick(newNym));
  @override
  void who() => _c.cmdWho();
  @override
  void setAway(String message) => unawaited(_c.cmdSetAway(message));
  @override
  void clearAway() => unawaited(_c.cmdBack());
  @override
  void share() => _c.cmdShare();
  @override
  void block(String arg) => _c.cmdBlock(arg);
  @override
  void unblock(String arg) => _c.cmdUnblock(arg);
}

/// Per-(messageId, emoji) timestamps within the window, plus cooldown-until ms.
class _ReactionRateTracker {
  final List<int> timestamps = [];
  int cooldownUntil = 0;
}

/// Edit re-publish tags: `['n', nym], [wire.tag, key], ['edit', id]`, where wire.tag is 'g' or 'd'.
List<List<String>> buildChannelEditTags({
  required String nym,
  required String channelKey,
  required bool isGeohash,
  required String originalId,
}) {
  return [
    ...nymTags(nym),
    [isGeohash ? 'g' : 'd', channelKey],
    ['edit', originalId],
  ];
}

/// Kind-5 deletion tags: `['e', id], ['k', origKind]`.
List<List<String>> buildDeletionTags(String messageId, String originalKind,
    {required int createdAt, bool poll = false}) {
  return [
    ['e', messageId],
    if (originalKind.isNotEmpty) ['k', originalKind],
    if (poll) ['k', '${EventKind.appData}'],
    if (isChannelWireKind(originalKind)) channelExpirationTag(createdAt),
  ];
}

final nostrControllerProvider = Provider<NostrController>((ref) {
  final c = NostrController(ref);
  ref.onDispose(c.dispose);
  return c;
});

/// Boot generation; bumping it remounts a fresh [BootGate], standing in for the PWA's page reload.
final bootEpochProvider = StateProvider<int>((ref) => 0);

/// Cross-device settings sections awaiting accept/decline in settings.
final pendingSettingsTransfersProvider = StateNotifierProvider<
    PendingSettingsTransfersNotifier, List<SettingsTransferOffer>>((ref) {
  return PendingSettingsTransfersNotifier();
});

/// Holds offers newest-first.
class PendingSettingsTransfersNotifier
    extends StateNotifier<List<SettingsTransferOffer>> {
  PendingSettingsTransfersNotifier() : super(const []);

  void setOffers(List<SettingsTransferOffer> offers) {
    state = List.unmodifiable(offers);
  }

  SettingsTransferOffer? removeById(String id) {
    SettingsTransferOffer? found;
    final next = <SettingsTransferOffer>[];
    for (final o in state) {
      if (found == null && o.id == id) {
        found = o;
      } else {
        next.add(o);
      }
    }
    if (found != null) state = List.unmodifiable(next);
    return found;
  }

  void clear() => state = const [];
}

/// An inbound user-to-user settings transfer awaiting accept/reject.
class UserSettingsTransfer {
  UserSettingsTransfer({
    required this.eventId,
    required this.fromPubkey,
    required this.fromNym,
    required this.settings,
    required this.transferredAt,
    String? nickname,
    this.avatarUrl,
  }) : nickname =
            nickname == null ? null : capNymBase(stripPubkeySuffix(nickname));

  /// The gift-wrap event id, the key for accept/reject/dismiss.
  final String eventId;

  /// Sender pubkey (64-hex), verified against the rumor author.
  final String fromPubkey;

  /// Falls back to `<first8>...` of the pubkey.
  final String fromNym;

  final String? nickname;

  final String? avatarUrl;

  /// Flat transferable settings, minus device-local keys.
  final Map<String, dynamic> settings;

  /// Sender wall clock (unix seconds).
  final int transferredAt;
}

/// User-to-user settings transfers awaiting Accept/Reject.
final pendingUserSettingsTransfersProvider = StateNotifierProvider<
    PendingUserSettingsTransfersNotifier, List<UserSettingsTransfer>>((ref) {
  return PendingUserSettingsTransfersNotifier();
});

final visibleSettingsTransfersProvider =
    Provider<List<UserSettingsTransfer>>((ref) {
  final pending = ref.watch(pendingUserSettingsTransfersProvider);
  ref.watch(appStateProvider.select((s) => Object.hash(
        s.contentFilterSignature,
        s.autoMutedUsers.length,
        Object.hashAll([for (final t in pending) s.users[t.fromPubkey]?.nym]),
      )));
  final s = ref.read(appStateProvider);
  return [
    for (final t in pending)
      if (!s.isPersonHidden(t.fromPubkey) &&
          !s.isPersonHidden(t.fromPubkey, t.fromNym))
        t,
  ];
});

class PendingUserSettingsTransfersNotifier
    extends StateNotifier<List<UserSettingsTransfer>> {
  PendingUserSettingsTransfersNotifier() : super(const []);

  bool containsEventId(String eventId) =>
      state.any((t) => t.eventId == eventId);

  /// Appends a pending transfer; dedup is the caller's job.
  void add(UserSettingsTransfer transfer) {
    state = List.unmodifiable([...state, transfer]);
  }

  UserSettingsTransfer? removeByEventId(String eventId) {
    UserSettingsTransfer? found;
    final next = <UserSettingsTransfer>[];
    for (final t in state) {
      if (found == null && t.eventId == eventId) {
        found = t;
      } else {
        next.add(t);
      }
    }
    if (found != null) state = List.unmodifiable(next);
    return found;
  }

  void clear() => state = const [];
}

/// Shared NIP-46 transport instance, reused so socket and pending-request state are shared.
final nip46ServiceProvider = Provider<Nip46Service>((ref) {
  final svc = Nip46Service(
    kv: _Nip46KvAdapter(ref.read(keyValueStoreProvider)),
    secure: _Nip46SecureAdapter(SecureStore()),
    // Lazily route NIP-46 through the shared relay pool when it covers the relay.
    poolProvider: () => ref.read(nostrControllerProvider).pool,
    directMode: () => ref.read(nostrControllerProvider).isUserDirectMode,
  );
  ref.onDispose(svc.dispose);
  return svc;
});

/// Dart abstract classes aren't structurally satisfied, hence the adapter.
class _Nip46KvAdapter implements Nip46KeyValueStore {
  _Nip46KvAdapter(this._kv);
  final KeyValueStore _kv;
  @override
  String? getString(String key) => _kv.getString(key);
  @override
  Future<void> setString(String key, String value) => _kv.setString(key, value);
}

class _Nip46SecureAdapter implements Nip46SecureStore {
  _Nip46SecureAdapter(this._secure);
  final SecureStore _secure;
  @override
  Future<String?> get(String key) => _secure.get(key);
  @override
  Future<void> set(String key, String value) => _secure.set(key, value);
  @override
  Future<void> remove(String key) => _secure.remove(key);
}

/// A shared-history blob waiting for its group's bootstrap.
class _PendingGroupHistory {
  _PendingGroupHistory({
    required this.senderPubkey,
    required this.rumor,
    required this.stashedAtMs,
  });
  final String senderPubkey;
  final Map<String, dynamic> rumor;
  final int stashedAtMs;
}

class _SendAsRetry {
  const _SendAsRetry({
    required this.accountId,
    required this.view,
    required this.content,
    required this.threadRoot,
    required this.request,
    required this.event,
    required this.builtAtMs,
    this.checked = true,
    this.draft = '',
  });

  final String accountId;
  final ChatView view;
  final String content;
  final String? threadRoot;
  final Map<String, dynamic>? request;
  final NostrEvent? event;
  final int builtAtMs;
  final bool checked;
  final String draft;

  _SendAsRetry rebuilt(NostrEvent next) => _SendAsRetry(
        accountId: accountId,
        view: view,
        content: content,
        threadRoot: threadRoot,
        request: request,
        event: next,
        builtAtMs: DateTime.now().millisecondsSinceEpoch,
        draft: draft,
      );
}

const int _kBotChannelRunMaxMs = 150000;
const int _kBotChannelRunGraceMs = 15000;
const int _kBotChannelDetachedMs = 35000;

int _botChannelEndAt(int deadline, int? goneAt) {
  final end = deadline + _kBotChannelRunGraceMs;
  if (goneAt == null) return end;
  final cut = goneAt + _kBotChannelDetachedMs;
  return cut < end ? cut : end;
}
const String _kBotChannelRunsKey = 'nym_bot_channel_runs';

class _BotChannelRun {
  _BotChannelRun(this.key, this.startedAt, this.deadline);
  final String key;
  final int startedAt;
  int deadline;
  Timer? timer;
  bool ended = false;
  bool timedOut = false;
  bool landed = false;
  String? remoteId;
  int? goneAt;
  void Function()? onTimeout;

  int get endAt => _botChannelEndAt(deadline, goneAt);
}

class _BotChannelOutcome {
  const _BotChannelOutcome({
    required this.status,
    this.reason,
    this.event,
    this.typing,
    this.answered = false,
  });
  final int status;
  final String? reason;
  final Object? event;
  final Object? typing;
  final bool answered;
}

class _TrayPost {
  const _TrayPost({
    required this.type,
    required this.route,
    required this.sender,
    required this.eventId,
    required this.ts,
  });

  final String type;
  final String route;
  final String sender;
  final String eventId;
  final int ts;

  Map<String, Object> toJson() => {
        't': type,
        'r': route,
        's': sender,
        'e': eventId,
        'ts': ts,
      };

  static _TrayPost? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final type = raw['t'];
    final route = raw['r'];
    final sender = raw['s'];
    final eventId = raw['e'];
    final ts = raw['ts'];
    if (type is! String ||
        route is! String ||
        sender is! String ||
        eventId is! String ||
        ts is! num) {
      return null;
    }
    return _TrayPost(
        type: type,
        route: route,
        sender: sender,
        eventId: eventId,
        ts: ts.toInt());
  }
}

class _ScrupleHost implements ScrupleZapHost {
  _ScrupleHost(this._ctl);

  final NostrController _ctl;

  Ref get _ref => _ctl._ref;

  @override
  String get self => _ctl._service?.selfPubkey ?? _ctl._identity?.pubkey ?? '';

  @override
  ScruplePocket? get pocket => _ref.read(scrupleProvider).pocket;

  @override
  bool get online => !_ctl._suspended && _ctl.sendAsOnline;

  @override
  Future<NostrEvent?> sign(
          int kind, List<List<String>> tags, String content,
          {int after = 0}) async =>
      _ctl._service?.signPublic(kind, tags, content, after: after);

  @override
  Future<void> publish(NostrEvent event, String geohash) async =>
      _ctl._service?.publishSigned(event, geohash: geohash);

  @override
  Future<List<NostrEvent>> ask({
    required int kind,
    String author = '',
    String to = '',
    int limit = 1,
  }) async {
    final service = _ctl._service;
    if (service == null) return const [];
    final sub = service.pool.subscribe([
      NostrFilter(
        kinds: [kind],
        authors: author.isEmpty ? null : [author],
        limit: limit,
        tags: {
          if (to.isNotEmpty) 'p': [to],
        },
      ),
    ]);
    final found = <NostrEvent>[];
    final listen = sub.events.listen(
      (e) {
        if (e.kind == kind) found.add(e);
      },
      onError: (_) {},
    );
    try {
      await sub.eose.timeout(const Duration(seconds: 5), onTimeout: () => null);
    } catch (_) {
    } finally {
      unawaited(listen.cancel());
      unawaited(sub.close());
    }
    return [
      for (final e in found)
        if (await _ctl._verifyArchived(e)) e,
    ];
  }

  @override
  Future<void> wrap(
    List<List<String>> tags, {
    String group = '',
    List<String> to = const [],
  }) =>
      _ctl.wrapPrivateZap(tags, group: group, to: to);

  @override
  bool record(
    String messageId,
    String from,
    int grains,
    String key, {
    required bool verified,
  }) {
    _ctl._maybeBackfillProfiles(from);
    return _ref.read(appStateProvider.notifier).recordScrupleZap(
          messageId: messageId,
          zapperPubkey: from,
          grains: grains,
          dedupKey: key,
          verified: verified,
        );
  }

  @override
  void tell({
    required String messageId,
    required String from,
    required int grains,
    required int at,
    required String eventId,
  }) =>
      _ctl._notifyScrupleZap(
        messageId: messageId,
        from: from,
        grains: grains,
        at: at,
        eventId: eventId,
      );

  @override
  void archive(NostrEvent event) => _ctl._zapArchive?.archive(event);

  @override
  bool knowsMessage(String id) =>
      _ref.read(appStateProvider.notifier).messageById(id) != null;

  @override
  bool sharesChat(String pubkey) => _ctl._sharesPrivateChat(pubkey);

  @override
  bool blocked(String pubkey) =>
      _ref.read(appStateProvider).blockedUsers.contains(pubkey);
}
