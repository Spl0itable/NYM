import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../accounts/account_host.dart' show duressProvider;
import '../calls/call_ip_notice.dart';
import '../calls/call_platform.dart' show callPlatformProvider;
import '../calls/proximity_setting.dart';
import '../calls/ring_setting.dart';
import '../calls/call_wake.dart' show ringRegistrationProvider;
import '../../services/attest/attest_badge.dart';
import 'package:flutter/services.dart';
import '../../widgets/common/nym_sheet.dart';
import '../../widgets/common/nym_label.dart';
import '../calls/call_history_providers.dart';
import '../search/search_history.dart';
import '../search/search_history_providers.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';
import 'package:path/path.dart' as p;
import 'package:permission_handler/permission_handler.dart';

import '../../core/constants/storage_keys.dart';
import '../../core/crypto/pow.dart';
import '../../core/theme/nym_a11y.dart';
import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../core/theme/nym_theme.dart';
import '../../core/theme/nym_theme_swap.dart';
import '../../core/utils/nym_utils.dart';
import '../../models/channel.dart';
import '../../models/settings.dart';
import '../backup/backup_ui.dart';
import '../identity/delete_account.dart';
import '../identity/panic_overlay.dart';
import '../notifications/notifications_service.dart';
import '../../services/location/geolocation.dart';
import '../../services/platform/background_connectivity.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../../state/settings_provider.dart';
import '../sync/synced_stores.dart';
import 'settings_sync_status.dart';
import '../layout/layout_model.dart';
import '../layout/pointer_input.dart';
import '../reactions/hover_actions.dart';
import '../reactions/message_actions.dart' show hoverActionLabel;
import '../../widgets/common/app_dialog.dart';
import '../../widgets/common/nym_avatar.dart' show proxiedAvatarUrl;
import '../../widgets/nym_icons.dart';
import '../../widgets/wallpaper/wallpaper_layer.dart';
import '../emoji/emoji_block.dart';
import '../emoji/emoji_block_ui.dart';
import '../emoji/picker_sheet.dart';
import '../emoji/emoji_picker.dart';
import '../ai_consent/ai_consent.dart';
import '../i18n/i18n.dart';
import '../relays/blocked_relays.dart';
import '../relays/relay_block.dart';
import '../i18n/language_select.dart';
import '../messages/avif_guard.dart'
    show avifUploadRefusal, noAvifNetworkImage;
import '../messages/format/message_content.dart' show InlineEmojiText;
import '../messages/inline_network_image.dart' show InlineNetworkImage;
import '../identity/modal_chrome.dart';
import '../ecash/ecash_service.dart';
import '../ecash/ecash_sheet.dart';
import '../identity/dead_switch_modal.dart';
import '../identity/duress_settings_modal.dart';
import '../identity/vault_settings_modal.dart';
import '../chat_lock/chat_lock.dart'
    show ChatLockStrings, incognitoSupport, screenSecurityHint;
import '../chat_lock/chat_lock_providers.dart';
import '../chat_lock/chat_lock_ui.dart' show ChatLockSettingsModal;
import '../chat_lock/screen_privacy.dart' show chatLockPlatform;
import '../identity/key_backup/key_backup_actions.dart';
import '../identity/key_backup/key_backup_store.dart';
import '../identity/nick_edit_modal.dart';
import '../identity/profile_autosave.dart';
import '../identity/remote_panic.dart';
import '../identity/remote_panic_logic.dart';
import '../../widgets/wallpaper/wallpaper_cache.dart';
import '../toasts/toast_center.dart';
import '../../state/fallback_notice.dart';
import 'settings_helpers.dart';
import '../channels/geohash_place_cache.dart' show geohashPlaceCacheProvider;
import 'tor_setting_row.dart';
import 'settings_widgets.dart';
import '../../widgets/common/nym_tooltip.dart';
import '../../widgets/common/dialog_button.dart';
import '../layout/slide_out_list.dart';
import '../mesh/mesh_channel.dart';
import '../mesh/mesh_controller.dart';

/// Post-quantum status line, named so a test can hold the translation catalog to it.
const String kCoverTrafficHint =
    'Sends fake private and group messages at random times, and some of them '
    'go to the relays. This makes it much harder for anyone watching your '
    'connection or the relays to tell when you are really writing. They never '
    'reach your contacts. Uses more data and battery.';

const String kPqStatusFull = 'Active for messages with other Nymchat users.';
const String kPqStatusSendOnly =
    'Active for messages you send to other Nymchat users. Messages you receive, '
    'and your own synced settings and history, stay on standard encryption '
    'until this device has your nympq1\u2026 recovery code.';
/// Capable but on the nsec-derived key because this device has no recovery code; plain "Active" would overstate it.
const String kPqStatusNoRoot =
    'Active, but on the older key: this device has no nympq1… recovery code '
    'yet. It is set up automatically the first time this account reaches the '
    'network — until then, messages use a key derived from your nsec.';
const String kPqStatusUnavailable =
    'Not available. Post-quantum encryption needs the ML-KEM implementation, '
    'which did not load.';

/// Capability and actual use differ: shown when no peer key has been fetched, so messages still go out classical.
const String kPqReachNone =
    'No contact has published a post-quantum key yet, so messages are still '
    'going out on standard encryption. This turns on by itself as soon as one '
    'does.';
const String kPqReachSome = 'Currently in use with {count} contacts.';
const String kPqReachOne = 'Currently in use with 1 contact.';

/// Every literal the post-quantum status line can show.
const List<String> kPqStatusStrings = [
  kPqStatusFull,
  kPqStatusNoRoot,
  kPqStatusSendOnly,
  kPqStatusUnavailable,
  kPqReachNone,
  kPqReachSome,
  kPqReachOne,
];

int settingsAppSignature(AppState s) => Object.hash(
      Object.hashAll(s.blockedUsers),
      Object.hashAll([for (final pk in s.blockedUsers) s.users[pk]?.nym]),
      Object.hashAll(s.friends),
      Object.hashAll([for (final pk in s.friends) s.users[pk]?.nym]),
      Object.hashAll(s.blockedKeywords),
      Object.hashAll(s.pinnedChannels),
      Object.hashAll(s.hiddenChannels),
      Object.hashAll(s.blockedChannels),
    );

int settingsChannelSignature(AppState s) =>
    Object.hashAllUnordered([for (final c in s.channels) c.channel]);

const String kForwardSecrecyOn =
    "Active with other Nymchat users. Messages are locked with a new key every day, and each key is deleted after two weeks. After that, a saved copy of a message can't be opened, even with your keys.";
const String kForwardSecrecyStrict =
    "Active with other Nymchat users. Messages are locked with a new key every day, and each key is deleted after two days. After that, a saved copy of a message can't be opened, even with your keys.";
const String kStrictHint =
    "Deletes each key after two days instead of two weeks, on every device you use, and keeps no message history on Nymchat's server. A message that takes more than two days to reach you may not open.";
const String kStrictBody =
    'Every device you use will delete each key after two days instead of two weeks. A message that takes more than two days to reach you may not open.';
const String kForwardSecrecyWaiting =
    'Waiting for your other devices. Update Nymchat on every device you use and it turns on by itself.';
const String kForwardSecrecyOff =
    'Turns on by itself once this device has your recovery code and has reached the server.';
const String kKeepHistoryHint =
    "Lets a new device load your old messages. Turn this off to keep them only on the devices that already have them, so someone who steals your keys can't read them from the server.";
const String kForgetHistoryBody =
    "Your old private messages and saved group history will be deleted from Nymchat's server. They stay on the devices that already have them, but a new device will start empty.";
const String kForgetHistoryNoCache =
    "This device isn't set to keep messages either, so they will be gone when you close Nymchat.";

class SettingsScreen extends ConsumerStatefulWidget {
  const SettingsScreen({
    super.key,
    this.initialSearch,
    this.focusLanding = false,
    this.initialSection,
  });

  /// Pre-fills the search so the dialog opens narrowed to one setting.
  final String? initialSearch;

  /// Focuses the Default Landing Channel field once shown.
  final bool focusLanding;

  final String? initialSection;

  /// Opens the settings dialog as a modal route.
  static Future<void> open(
    BuildContext context, {
    String? initialSearch,
    bool focusLanding = false,
    String? initialSection,
  }) {
    final container = ProviderScope.containerOf(context);
    final solidUi = container.read(settingsProvider).solidUi;
    container.read(slideOutListCloseProvider.notifier).state++;
    final isLight = context.nym.isLight;
    return showNymSheet<void>(
      context,
      (_) => SettingsScreen(
        initialSearch: initialSearch,
        focusLanding: focusLanding,
        initialSection: initialSection,
      ),
      barrierColor: !solidUi
          ? Colors.black.withValues(alpha: 0.7)
          : isLight
              ? const Color(0x73000000)
              : const Color(0xBF000000),
      fullHeight: true,
    );
  }

  @override
  ConsumerState<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends ConsumerState<SettingsScreen>
    with WidgetsBindingObserver {
  final _searchController = TextEditingController();
  final _keywordController = TextEditingController();
  final _transferPubkeyController = TextEditingController();
  final _landingController = TextEditingController();
  final _landingFocus = FocusNode();
  String _search = '';
  String _pane = 'appearance';
  String? _jumpTo;
  final GlobalKey _jumpKey = GlobalKey();
  int _profileFormRev = 0;

  /// Inline error under the transfer field.
  String? _transferError;

  /// Outbound transfer in flight; disables Send and shows "Sending…".
  bool _transferSending = false;

  /// Current landing-channel selection, seeded from the store.
  LandingChannel _landing = LandingChannel.defaultChannel;

  /// Whether the landing-channel suggestions overlay is open.
  bool _landingOpen = false;

  /// Cache readout; null while the first read is in flight ("Calculating…").
  String? _cacheReadout;

  // Section expanded state, all open by default; restored and persisted per toggle.
  final Map<String, bool> _open = {
    'profile': true,
    'appearance': true,
    'privacy': true,
    'pms': true,
    'safety': true,
    'messaging': true,
    'channels': true,
    'mesh': true,
    'mobile': true,
    'data': true,
  };

  /// Blocked users' profile fetch in flight; the list shows "Loading..." meanwhile.
  bool _blockedProfilesLoading = false;

  /// A custom wallpaper upload is in progress.
  bool _wallpaperUploading = false;

  // Live text-size preview; commits on change end.
  double? _textSizePreview;

  late final NostrController _nostr;
  late final ValueNotifier<int> _placeChanges;
  late final ProfileAutoSave _profileAuto;

  Settings _liveSettings(Settings raw) {
    final kv = ref.read(keyValueStoreProvider);
    return raw.copyWith(
      readReceiptsScope: normalizeIndicatorScope(
        raw.readReceiptsScope,
        fallback: kv.getString(StorageKeys.readReceiptsEnabled) == 'false'
            ? 'disabled'
            : 'everywhere',
      ),
      typingIndicatorsScope: normalizeIndicatorScope(
        raw.typingIndicatorsScope,
        fallback: kv.getString(StorageKeys.typingIndicatorsEnabled) == 'false'
            ? 'disabled'
            : 'everywhere',
      ),
    );
  }

  String _blurValue() {
    final kv = ref.read(keyValueStoreProvider);
    final selfPk = ref.read(appStateProvider).selfPubkey;
    final rawBlur = (selfPk.isNotEmpty
            ? kv.getString(StorageKeys.imageBlurFor(selfPk))
            : null) ??
        kv.getString(StorageKeys.imageBlur);
    return rawBlur == null
        ? 'true'
        : rawBlur == 'friends'
            ? 'friends'
            : (rawBlur == 'true' ? 'true' : 'false');
  }

  @override
  void initState() {
    super.initState();
    final kv = ref.read(keyValueStoreProvider);
    _nostr = ref.read(nostrControllerProvider);
    _nostr.settingsScreenOpened();
    _profileAuto =
        ProfileAutoSave.of(ProviderScope.containerOf(context, listen: false))
          ..opened();
    WidgetsBinding.instance.addObserver(this);
    _landing = readLandingChannel(kv);
    _landingController.text = _landingLabel;
    _placeChanges = ref.read(geohashPlaceCacheProvider).changes
      ..addListener(_onPlaceNamesChanged);
    // Restore the persisted section collapse layout (`{key: 1}` per collapsed section).
    try {
      final raw = kv.getString(_kSettingsSectionsCollapsedKey);
      if (raw != null && raw.isNotEmpty) {
        final map = jsonDecode(raw);
        if (map is Map) {
          if (kv.getString(_kSettingsSectionsSplitKey) == null) {
            final p = map['privacy'];
            if (p != null && p != 0 && p != false) {
              map['pms'] = 1;
              map['safety'] = 1;
            }
          }
          for (final key in _open.keys.toList()) {
            final v = map[key];
            if (v != null && v != 0 && v != false) _open[key] = false;
          }
        }
      }
    } catch (_) {}
    if (kv.getString(_kSettingsSectionsSplitKey) == null) {
      kv.setString(_kSettingsSectionsSplitKey, '1');
      final collapsed = <String, int>{
        for (final e in _open.entries)
          if (!e.value) e.key: 1,
      };
      kv.setString(_kSettingsSectionsCollapsedKey, jsonEncode(collapsed));
    }
    final section = settingsSectionForAnchor(
        widget.focusLanding ? 'pinnedLandingChannelSearch' : widget.initialSection);
    if (section != null && _open.containsKey(section)) {
      _pane = section;
      _open[section] = true;
      if (widget.initialSection == section) {
        _jumpTo = section;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          final at = _jumpKey.currentContext;
          if (mounted && at != null) Scrollable.ensureVisible(at);
        });
      }
    }
    final seed = widget.initialSearch;
    if (seed != null && seed.isNotEmpty) {
      _search = seed;
      _searchController.text = seed;
    }
    if (widget.focusLanding) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _landingFocus.requestFocus();
      });
    }
    _landingFocus.addListener(() {
      if (!_landingFocus.hasFocus && mounted) {
        setState(() {
          _landingOpen = false;
          _landingController.text = _landingLabel;
        });
      }
    });
    _loadCacheSize();
    ref.read(nostrControllerProvider).refreshPendingSettingsTransfers();
    // Resolve unknown blocked users' profiles so the list shows real nyms.
    _fetchBlockedProfiles();
  }

  /// Fetches unknown blocked users' profiles, showing "Loading..." meanwhile.
  Future<void> _fetchBlockedProfiles() async {
    final app = ref.read(appStateProvider);
    final unknown = app.blockedUsers.where((pk) {
      final user = app.users[pk];
      return user == null || user.nym.isEmpty;
    }).toList();
    if (unknown.isEmpty) return;
    setState(() => _blockedProfilesLoading = true);
    try {
      await ref.read(nostrControllerProvider).resolveProfiles(unknown);
    } catch (_) {
      // Best-effort; unresolved entries fall back to `anon#xxxx`.
    }
    if (!mounted) return;
    setState(() => _blockedProfilesLoading = false);
  }

  /// Formats the on-device cache size, an empty state, or an unavailable state.
  Future<void> _loadCacheSize() async {
    final controller = ref.read(nostrControllerProvider);
    try {
      final bytes = await controller.cacheSizeBytes();
      if (!mounted) return;
      setState(() {
        _cacheReadout =
            cacheReadoutFor(ref.read(appStateProvider), realBytes: bytes);
      });
    } catch (e) {
      if (!mounted) return;
      // Honest failure state when the store errors.
      setState(() => _cacheReadout = tr(
          'Cache unavailable ({error}) — cache disabled in this app',
          {'error': e}));
    }
  }

  void _onPlaceNamesChanged() {
    if (!mounted) return;
    setState(() {
      if (!_landingOpen) _landingController.text = _landingLabel;
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.hidden) {
      _profileAuto.leave();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _profileAuto.closed();
    _placeChanges.removeListener(_onPlaceNamesChanged);
    _nostr.settingsScreenClosed();
    _nostr.flushPendingSettingsSync();
    _searchController.dispose();
    _keywordController.dispose();
    _transferPubkeyController.dispose();
    _landingController.dispose();
    _landingFocus.dispose();
    super.dispose();
  }

  /// Toggles a section and persists the layout (collapsed keys map to 1).
  void _toggleSection(String key) {
    setState(() => _open[key] = !(_open[key] ?? true));
    final collapsed = <String, int>{
      for (final e in _open.entries)
        if (!e.value) e.key: 1,
    };
    ref
        .read(keyValueStoreProvider)
        .setString(_kSettingsSectionsCollapsedKey, jsonEncode(collapsed));
  }

  /// Option labels, included in each group's search text.
  static String _optText<T>(List<({T value, String label})> items) =>
      items.map((it) => it.label).join(' ');

  static int _proximityAsk = 0;

  bool _cachePMsPending = false;

  Future<void> _onProximityFlip(bool on) async {
    final ctrl = ref.read(settingsProvider.notifier);
    final ask = ++_proximityAsk;
    setState(() => _proximityPending = on);
    final granted = await _resolveProximity(on, ask);
    if (ask != _proximityAsk) return;
    if (mounted) setState(() => _proximityPending = null);
    ctrl.setSortByProximity(granted);
  }

  bool? _proximityPending;

  Future<void> _onCachePMsFlip(bool on) async {
    final ctrl = ref.read(settingsProvider.notifier);
    final nostr = ref.read(nostrControllerProvider);
    final wasOn = ref.read(settingsProvider).cachePMs;
    if (wasOn && !on) {
      setState(() => _cachePMsPending = true);
      final ok = await showAppConfirm(
        context,
        tr(kCachePMsOffBody),
        title: tr(kCachePMsOffTitle),
        okLabel: tr(kCachePMsOffOk),
        danger: true,
      );
      if (mounted) setState(() => _cachePMsPending = false);
      if (!ok) return;
    }
    ctrl.setCachePMs(on);
    if (wasOn && !on) unawaited(nostr.clearPmGroupCache());
  }

  _GroupSpec _forwardSecrecyStatus() {
    final nostr = ref.read(nostrControllerProvider);
    final on = nostr.fsActive;
    final status = tr(on
        ? (nostr.strictForwardSecrecy
            ? kForwardSecrecyStrict
            : kForwardSecrecyOn)
        : nostr.fsWaitingForDevices
            ? kForwardSecrecyWaiting
            : kForwardSecrecyOff);
    return _GroupSpec(
      text: '${tr('Forward Secrecy')} $status',
      child: FormGroup(
        label: tr('Forward Secrecy'),
        child: Text(
          status,
          key: const ValueKey('fsStatus'),
          style: TextStyle(
            color: on
                ? context.nym.primary
                : context.nym.text.withValues(alpha: 0.85),
            fontSize: 13,
          ),
        ),
      ),
    );
  }

  String _forgetHistoryText() {
    final gone = ref.read(settingsProvider).cachePMs
        ? ''
        : ' ${tr(kForgetHistoryNoCache)}';
    return '${tr(kForgetHistoryBody)}$gone';
  }

  Future<void> _setStrictForwardSecrecy(bool on) async {
    final nostr = ref.read(nostrControllerProvider);
    if (on) {
      final gone = nostr.keepsServerHistory ? ' ${_forgetHistoryText()}' : '';
      final ok = await showAppConfirm(
        context,
        '${tr(kStrictBody)}$gone',
        title: tr('Turn on strict forward secrecy?'),
        okLabel: tr('Turn on'),
        danger: true,
      );
      if (!ok || !mounted) return;
    }
    await nostr.setStrictForwardSecrecy(on);
    if (mounted) setState(() {});
  }

  Future<void> _setKeepServerHistory(bool on) async {
    if (!on) {
      final ok = await showAppConfirm(
        context,
        _forgetHistoryText(),
        title: tr('Remove history from the server?'),
        okLabel: tr('Remove history'),
        danger: true,
      );
      if (!ok || !mounted) return;
    }
    await ref.read(nostrControllerProvider).setKeepServerHistory(on);
    if (mounted) setState(() {});
  }

  void _onFilterPackFlip(String id, bool on) {
    final ctrl = ref.read(settingsProvider.notifier);
    final packs = ctrl.filterPacks.toSet();
    if (on) {
      packs.add(id);
    } else {
      packs.remove(id);
    }
    ctrl.setFilterPacks(packs.toList());
    unawaited(ref
        .read(appStateProvider.notifier)
        .setActiveFilterPacks(Set.of(packs)));
    setState(() {});
  }

  bool _remotePanicPending = false;

  void _markRemotePanicPending(bool pending) {
    if (mounted) setState(() => _remotePanicPending = pending);
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final settings = _liveSettings(ref.watch(settingsProvider));
    final ctrl = ref.read(settingsProvider.notifier);
    // Re-render moderation lists on add/remove.
    ref.watch(appStateProvider.select(settingsAppSignature));
    // Re-render the pending user-to-user transfers list.
    ref.watch(visibleSettingsTransfersProvider);
    ref.watch(coverTrafficRevisionProvider);
    ref.watch(keepServerHistoryRevisionProvider);

    // Mobile Gestures only at ≤768px width.
    final isMobileWidth = MediaQuery.of(context).size.width <= 768;

    final privacy = _privacy(settings, ctrl);
    final sections = <_SectionSpec>[
      _SectionSpec(
        key: 'profile',
        title: tr('Profile & Keys'),
        groups: _profileKeys(),
      ),
      _SectionSpec(
        key: 'appearance',
        title: tr('Appearance'),
        groups: _appearance(settings, ctrl),
      ),
      _SectionSpec(
        key: 'privacy',
        title: tr('Privacy & Security'),
        groups: privacy.privacy,
      ),
      _SectionSpec(
        key: 'pms',
        title: tr('Private Messages'),
        groups: privacy.pms,
      ),
      _SectionSpec(
        key: 'safety',
        title: tr('Safety & Filtering'),
        groups: privacy.safety,
      ),
      _SectionSpec(
        key: 'messaging',
        title: tr('Messaging & Display'),
        groups: _messaging(settings, ctrl),
      ),
      _SectionSpec(
        key: 'channels',
        title: tr('Channels'),
        groups: _channels(settings, ctrl),
      ),
      if (MeshController.isSupportedPlatform)
        _SectionSpec(
          key: 'mesh',
          title: tr('Mesh'),
          groups: _mesh(settings, ctrl),
        ),
      if (isMobileWidth)
        _SectionSpec(
          key: 'mobile',
          title: tr('Mobile Gestures'),
          groups: _mobile(settings, ctrl),
        ),
      _SectionSpec(
        key: 'data',
        title: tr('Data & Backup'),
        groups: _data(settings, ctrl),
      ),
    ];

    // Section-title matches show the whole section; otherwise groups match individually, and matching sections force-expand.
    final q = _search.trim().toLowerCase();
    final visibleSections = <({_SectionSpec spec, List<_GroupSpec> groups})>[];
    for (final s in sections) {
      final sectionMatches = q.isNotEmpty && s.title.toLowerCase().contains(q);
      final groups = q.isEmpty
          ? s.groups
          : [
              for (final g in s.groups)
                if (sectionMatches || g.text.toLowerCase().contains(q)) g,
            ];
      if (q.isNotEmpty && groups.isEmpty) continue;
      visibleSections.add((spec: s, groups: groups));
    }

    final size = MediaQuery.of(context).size;
    final mode = settingsMode(size.width);
    final twoPane = mode == 'two-pane';
    final inSheet = NymSheetScope.of(context);
    if (twoPane && !sections.any((x) => x.key == _pane)) {
      _pane = sections.first.key;
    }
    final shown = twoPane && q.isEmpty
        ? visibleSections.where((x) => x.spec.key == _pane).toList()
        : visibleSections;

    final body = CustomScrollView(
      shrinkWrap: !twoPane && !inSheet,
      slivers: [
        SliverToBoxAdapter(
          child: Stack(
            children: [
              Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  _header(c),
                  const SizedBox(height: 8),
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 32),
                    child: Align(
                      alignment: AlignmentDirectional.centerStart,
                      child: SettingsSyncStatus(onLocked: _showLinkDevice),
                    ),
                  ),
                  const SizedBox(height: 8),
                ],
              ),
              ModalChrome.closeChip(c, () => Navigator.of(context).pop()),
            ],
          ),
        ),
        PinnedHeaderSliver(child: _searchBar(c)),
        SliverToBoxAdapter(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (visibleSections.isEmpty)
                Padding(
                  padding: const EdgeInsets.fromLTRB(32, 18, 32, 6),
                  child: Text(
                    tr('No settings match your search.'),
                    textAlign: TextAlign.center,
                    style: TextStyle(color: c.textDim, fontSize: 13),
                  ),
                ),
              for (final s in shown) ...[
                if (s.spec.key == _jumpTo) SizedBox(key: _jumpKey, height: 0),
                SettingsSection(
                  key: ValueKey('settingsSection-${s.spec.key}'),
                  title: s.spec.title,
                  open: q.isNotEmpty || twoPane
                      ? true
                      : (_open[s.spec.key] ?? true),
                  onToggle: twoPane ? () {} : () => _toggleSection(s.spec.key),
                  children: [
                    for (final g in s.groups) g.child,
                  ],
                ),
              ],
              _actions(c),
            ],
          ),
        ),
      ],
    );

    if (inSheet) {
      return KeyedSubtree(
        key: const ValueKey('settingsPage'),
        child: body,
      );
    }

    if (twoPane) {
      return ModalChrome.shell(
        context,
        maxWidth: 960,
        child: ModalChrome.box(
          c,
          child: SizedBox(
            height: size.height * 0.85,
            child: Row(
              key: const ValueKey('settingsTwoPane'),
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                _nav(c, sections, q.isNotEmpty),
                Expanded(child: body),
              ],
            ),
          ),
        ),
      );
    }

    return ModalChrome.shell(
      context,
      maxWidth: 500,
      child: ModalChrome.box(
        c,
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxHeight: size.height * 0.9,
          ),
          child: body,
        ),
      ),
    );
  }

  Widget _nav(NymColors c, List<_SectionSpec> sections, bool searching) {
    return Container(
      key: const ValueKey('settingsNav'),
      width: 208,
      padding: const EdgeInsets.fromLTRB(
          NymSpace.s3, NymSpace.s8, NymSpace.s3, NymSpace.s4),
      decoration: BoxDecoration(
        border: Border(right: BorderSide(color: c.glassBorder)),
      ),
      child: ListView(
        primary: false,
        children: [
          for (final sec in sections)
            Padding(
              padding: const EdgeInsets.only(bottom: 2),
              child: Semantics(
                selected: !searching && sec.key == _pane,
                button: true,
                child: InkWell(
                  key: ValueKey('settingsNav-${sec.key}'),
                  borderRadius: NymRadius.rxs,
                  onTap: () {
                    if (_pane == 'profile' && sec.key != 'profile') {
                      _profileAuto.leave();
                    }
                    setState(() {
                      _pane = sec.key;
                      if (_search.isNotEmpty) {
                        _search = '';
                        _searchController.clear();
                      }
                    });
                  },
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                        horizontal: NymSpace.s3, vertical: 10),
                    decoration: BoxDecoration(
                      color: !searching && sec.key == _pane
                          ? c.primaryA(0.1)
                          : Colors.transparent,
                      borderRadius: NymRadius.rxs,
                    ),
                    child: Text(
                      sec.title,
                      style: TextStyle(
                        color: !searching && sec.key == _pane
                            ? c.primary
                            : c.text,
                        fontSize: NymType.md,
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }

  String _attestReadout() {
    final attest = ref.read(nostrControllerProvider).attest;
    final tier = attest?.tier;
    final lines = <String>[
      switch (tier) {
        AttestTier.attested => tr('Badge: attested (hardware proof)'),
        AttestTier.challenged => tr('Badge: challenged (proof of work)'),
        AttestTier.origin => tr('Badge: origin'),
        null => tr('Badge: none'),
      },
    ];
    final refused = attest?.lastPlatformRefusal;
    if (refused != null) {
      lines.add(tr('Platform proof refused: {reason}', {'reason': refused}));
    }
    final err = attest?.lastError;
    if (err != null) {
      lines.add(tr('Last enrollment failed: {reason}', {'reason': err}));
    } else if (attest?.lastAttemptAt == null && tier == null) {
      lines.add(tr('Enrollment has not run yet'));
    }
    return lines.join('\n');
  }

  Widget _header(NymColors c) {
    // Right padding keeps the title clear of the floating close chip.
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.fromLTRB(32, 32, 56, 14),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: c.glassBorder)),
      ),
      child: FitWordsText(
        tr('SETTINGS'),
        style: TextStyle(
          color: c.primary,
          fontSize: 22,
          fontWeight: FontWeight.w700,
          letterSpacing: 1.5,
        ),
      ),
    );
  }

  void _showLinkDevice() {
    setState(() {
      _search = '';
      _searchController.clear();
      _pane = 'profile';
      _open['profile'] = true;
      _jumpTo = 'profile';
    });
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final at = _jumpKey.currentContext;
      if (mounted && at != null) Scrollable.ensureVisible(at);
    });
  }

  Widget _searchBar(NymColors c) {
    return Container(
      color: c.glassBg,
      padding: const EdgeInsets.fromLTRB(32, 4, 32, 14),
      child: FormInput(
        controller: _searchController,
        hint: tr('Search settings...'),
        prefix: NymSvgIcon(NymIcons.search, size: 16, color: c.textDim),
        onChanged: (v) => setState(() => _search = v),
      ),
    );
  }

  Widget _actions(NymColors c) {
    return Container(
      padding: const EdgeInsets.fromLTRB(32, 20, 32, 32),
      child: DialogActions(
        children: [
          DialogButton(
            key: const ValueKey('settingsDone'),
            label: tr('Done'),
            onTap: () => Navigator.of(context).pop(),
          ),
        ],
      ),
    );
  }

  void _systemMessage(String text) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      showToast(text);
    });
  }

  void _onShowStatusChanged(String v) {
    final ctrl = ref.read(settingsProvider.notifier);
    final prev = ref.read(settingsProvider).showStatus;
    ctrl.setShowStatus(v);
    if (prev == v) return;
    final appState = ref.read(appStateProvider);
    final awayMsg = appState.users[appState.selfPubkey]?.awayMessage ?? '';
    unawaited(ref.read(nostrControllerProvider).publishPresence(
          awayMsg.isNotEmpty ? 'away' : 'online',
          awayMessage: awayMsg,
        ));
  }

  Future<void> _onWallpaperPicked(SettingsController ctrl, String next) async {
    final current = ref.read(settingsProvider).wallpaperType;
    final kv = ref.read(keyValueStoreProvider);
    final hasUpload =
        (kv.getString(StorageKeys.wallpaperCustomUrl) ?? '').isNotEmpty;
    if (current == 'custom' && next != 'custom' && hasUpload) {
      final ok = await showAppConfirm(
        context,
        tr(kWallpaperReplaceBody),
        title: tr(kWallpaperReplaceTitle),
        okLabel: tr(kWallpaperReplaceOk),
        danger: true,
      );
      if (!ok || !mounted) return;
    }
    ctrl.setWallpaperType(next);
  }

  Future<void> _onResetColumns(SettingsController ctrl) async {
    final ok = await showAppConfirm(
      context,
      tr(kResetColumnsBody),
      title: tr(kResetColumnsTitle),
      okLabel: tr(kResetColumnsOk),
      danger: true,
    );
    if (ok && mounted) ctrl.resetColumns();
  }

  bool _keepCallHistoryAsking = false;

  Future<void> _onKeepCallHistoryFlip(bool on) async {
    final calls = ref.read(callHistoryProvider.notifier);
    if (on || !calls.keep) {
      calls.setKeep(on);
      return;
    }
    setState(() => _keepCallHistoryAsking = true);
    final ok = await showAppConfirm(
      context,
      tr(kKeepCallHistoryOffBody),
      title: tr(kKeepCallHistoryOffTitle),
      okLabel: tr(kCachePMsOffOk),
      danger: true,
    );
    if (mounted) setState(() => _keepCallHistoryAsking = false);
    if (ok) calls.setKeep(false);
  }

  /// Picks an image, uploads it to Blossom and selects it; failures leave the selection unchanged.
  Future<void> _uploadCustomWallpaper(SettingsController ctrl) async {
    final picked = await ImagePicker().pickImage(source: ImageSource.gallery);
    if (picked == null) return;
    if (mounted) setState(() => _wallpaperUploading = true);
    try {
      // Reject anything under 1920x1080; a decode failure counts as invalid.
      const minWidth = 1920, minHeight = 1080;
      final bytes = await File(picked.path).readAsBytes();
      final refused = avifUploadRefusal(bytes, picked.mimeType ?? '',
          name: picked.path);
      if (refused != null) {
        _systemMessage(
            tr('Failed to upload wallpaper: {error}', {'error': refused}));
        return;
      }
      var validSize = false;
      try {
        final codec = await ui.instantiateImageCodec(bytes);
        final frame = await codec.getNextFrame();
        validSize =
            frame.image.width >= minWidth && frame.image.height >= minHeight;
        frame.image.dispose();
        codec.dispose();
      } catch (_) {
        validSize = false;
      }
      if (!validSize) {
        _systemMessage(tr(
            'Wallpaper image must be at least {width}x{height} pixels.',
            {'width': minWidth, 'height': minHeight}));
        return;
      }
      // Same Blossom upload path as chat images.
      String? url;
      try {
        url = await ref
            .read(nostrControllerProvider)
            .uploadImage(bytes, contentType: _imageContentType(picked.path));
      } catch (e) {
        // Strip Dart's `Exception: ` prefix.
        final msg = '$e'.replaceFirst(RegExp(r'^Exception:\s*'), '');
        _systemMessage(
            tr('Failed to upload wallpaper: {error}', {'error': msg}));
        return;
      }
      if (url == null || url.isEmpty) {
        // Every server failed: the tile reverts and the selection stays.
        _systemMessage(
            tr('Failed to upload wallpaper: All Blossom servers failed'));
        return;
      }
      // Cache our own bytes under the new URL so this device never re-fetches them.
      await WallpaperCache.store(url, bytes);
      unawaited(WallpaperCache.pruneExcept(url));
      await ref.read(keyValueStoreProvider).setString(
            StorageKeys.wallpaperCustomUrl,
            url,
          );
      ctrl.setWallpaperType('custom');
      if (!mounted) return;
      _systemMessage(tr('Wallpaper uploaded and applied.'));
    } finally {
      if (mounted) setState(() => _wallpaperUploading = false);
    }
  }

  /// MIME type from the file extension.
  static String _imageContentType(String path) {
    switch (p.extension(path).toLowerCase()) {
      case '.png':
        return 'image/png';
      case '.webp':
        return 'image/webp';
      case '.gif':
        return 'image/gif';
      case '.heic':
        return 'image/heic';
      default:
        return 'image/jpeg';
    }
  }

  /// Adds a keyword, confirms and syncs; duplicates still confirm, only empty input is skipped.
  void _addKeyword(SettingsController ctrl) {
    final kw = _keywordController.text.trim().toLowerCase();
    if (kw.isEmpty) return;
    ref.read(appStateProvider.notifier).addBlockedKeyword(kw);
    _persistBlockedKeywords();
    _keywordController.clear();
    _systemMessage(tr('Blocked keyword: "{keyword}"', {'keyword': kw}));
    ref.read(nostrControllerProvider).syncSettings();
    setState(() {});
  }

  /// Persists a moderation set as a JSON string array.
  void _persistStringSet(String key, Set<String> values) {
    ref.read(keyValueStoreProvider).setString(key, jsonEncode(values.toList()));
  }

  void _persistBlockedKeywords() {
    _persistStringSet(StorageKeys.blockedKeywords,
        ref.read(appStateProvider).blockedKeywords);
  }

  /// The pick commits immediately via the synced setter, outside the Save-gated draft, so a later boot can't revert it.
  void _openSwipeReactPicker(SettingsController ctrl) {
    final recents = ref.read(recentEmojisProvider);
    Widget picker(BuildContext ctx) => EmojiPicker(
          recents: recents,
          onSelect: (emoji) {
            Navigator.of(ctx).maybePop();
            ctrl.setSwipeReactEmoji(emoji);
            setState(() {});
            ref.read(recentEmojisProvider.notifier).record(emoji);
          },
        );
    unawaited(showPickerSheetOrCard(context, picker));
  }

  /// Switching to "react" opens the emoji picker if no swipe emoji was ever persisted (raw KV key, not the draft default).
  void _onSwipeActionChanged(
    SettingsController ctrl, {
    required String prev,
    required String next,
    required void Function() apply,
  }) {
    apply();
    final hasPersistedEmoji = (ref
                .read(keyValueStoreProvider)
                .getString(StorageKeys.swipeReactEmoji) ??
            '')
        .isNotEmpty;
    if (next == 'react' && prev != 'react' && !hasPersistedEmoji) {
      _openSwipeReactPicker(ctrl);
    }
  }

  void _onSoundChanged(SettingsController ctrl, String value) {
    ctrl.setSound(value);
    final svc = ref.read(notificationsServiceProvider);
    svc.resetSoundDedupe();
    svc.playSound(value);
  }

  /// Confirms, wipes the on-device cache (best-effort), then toasts and closes.
  Future<void> _clearCache() async {
    final ok = await showAppConfirm(
      context,
      tr('Clear cached channel history, PMs, group chats, profiles, and '
          'reactions? This will not log you out or change your settings.'),
      okLabel: tr('Clear'),
      danger: true,
    );
    if (!ok || !mounted) return;
    final controller = ref.read(nostrControllerProvider);
    // Reflect the in-flight wipe in the readout.
    setState(() => _cacheReadout = null);
    try {
      await controller.clearCache();
    } catch (_) {
      // Best-effort.
    }
    if (!mounted) return;
    setState(() => _cacheReadout = tr('No cached data on device yet'));
    _systemMessage(tr(
        'Local storage cache cleared. Settings, group memberships, and login '
        'preserved.'));
    Navigator.of(context).pop();
  }

  /// Confirms, wipes settings keys, resets moderation sets and reloads Settings so everything reverts live.
  Future<void> _resetSettings() async {
    final ok = await showAppConfirm(
      context,
      tr('Reset all settings and preferences to defaults? This will reset '
          'theme, layout, wallpaper, sound, favorited/hidden/blocked channels, '
          'blocked users, and blocked keywords. Your login, group memberships, '
          'and PMs will be preserved.'),
      okLabel: tr('Reset'),
      danger: true,
    );
    if (!ok) return;
    final kv = ref.read(keyValueStoreProvider);
    for (final key in kSettingsResetKeys) {
      kv.remove(key);
    }
    // The store can't enumerate keys, so clear this pubkey's blur key explicitly.
    final self = ref.read(appStateProvider).selfPubkey;
    if (self.isNotEmpty) kv.remove(StorageKeys.imageBlurFor(self));

    // Reset the in-memory moderation sets.
    final notifier = ref.read(appStateProvider.notifier);
    // Unpin every channel now; #nymchat is never in the set.
    for (final key in ref.read(appStateProvider).pinnedChannels.toList()) {
      ref.read(nostrControllerProvider).togglePin(key);
    }
    for (final pk in ref.read(appStateProvider).blockedUsers.toList()) {
      notifier.removeBlockedUser(pk);
    }
    for (final kw in ref.read(appStateProvider).blockedKeywords.toList()) {
      notifier.removeBlockedKeyword(kw);
    }
    for (final key in ref.read(appStateProvider).hiddenChannels.toList()) {
      notifier.removeHiddenChannel(key);
    }
    for (final key in ref.read(appStateProvider).blockedChannels.toList()) {
      notifier.removeBlockedChannel(key);
    }
    final blockedPacks = ref.read(blockedEmojiPacksProvider);
    ref.read(blockedEmojiPacksProvider.notifier).clear();
    for (final e in blockedPacks) {
      ref.read(liveCustomEmojiProvider.notifier).unblocked(e.coord);
    }

    // Rebuild Settings from the cleared store so visual defaults revert without a relaunch.
    ref.read(settingsProvider.notifier).reloadFromStore();

    if (!mounted) return;
    _systemMessage(
        tr('Settings reset to defaults. Cache, group memberships, and login '
            'preserved.'));
    Navigator.of(context).pop();
  }

  /// Validates the recipient, publishes the gift-wrapped settings transfer, and shows success or error.
  Future<void> _sendTransfer() async {
    if (_transferSending) return;
    final raw = _transferPubkeyController.text.trim().toLowerCase();
    final err = validateTransferPubkey(
      raw,
      selfPubkey: ref.read(appStateProvider).selfPubkey,
    );
    if (err != null) {
      setState(() => _transferError = err);
      return;
    }
    // Gift wraps need a signer-capable identity.
    if (ref.read(nostrControllerProvider).identity == null) {
      setState(() => _transferError =
          tr('Settings transfer requires a logged-in account.'));
      return;
    }
    setState(() {
      _transferError = null;
      _transferSending = true;
    });
    bool ok = false;
    try {
      ok = await ref.read(nostrControllerProvider).sendSettingsTransfer(raw);
    } catch (_) {
      ok = false;
    }
    if (!mounted) return;
    setState(() => _transferSending = false);
    if (ok) {
      _transferPubkeyController.clear();
      _systemMessage(tr('Settings transfer sent to {pubkey}...!',
          {'pubkey': raw.substring(0, 8)}));
    } else {
      setState(() => _transferError =
          tr('Failed to send settings transfer. Please try again.'));
    }
  }

  /// Enabling proximity without a cached location asks permission; a denial flips it off and clears the location.
  Future<bool> _resolveProximity(bool desired, int ask) async {
    final location = ref.read(userLocationProvider.notifier);
    if (!desired) {
      location.state = null;
      return false;
    }
    // Already located: keep proximity on silently.
    if (location.state != null) return true;
    try {
      var status = await Permission.locationWhenInUse.status;
      if (!status.isGranted) {
        status = await Permission.locationWhenInUse.request();
      }
      if (ask != _proximityAsk) return false;
      if (status.isGranted) {
        // Granted: fetch a fix; failure disables proximity.
        final loc = await fetchCurrentUserLocation();
        if (ask != _proximityAsk) return false;
        if (loc != null) {
          location.state = loc;
          _systemMessage(tr(
              'Location access granted. Geohash channels sorted by proximity.'));
          return true;
        }
        location.state = null;
        _systemMessage(tr('Location unavailable. Proximity sorting disabled.'));
        return false;
      }
      location.state = null;
      _systemMessage(tr('Location access denied. Proximity sorting disabled.'));
      return false;
    } catch (_) {
      location.state = null;
      _systemMessage(tr('Location access denied. Proximity sorting disabled.'));
      return false;
    }
  }

  List<_GroupSpec> _appearance(Settings s, SettingsController ctrl) {
    final transparencyItems = <({bool value, String label})>[
      (value: false, label: tr('Solid')),
      (value: true, label: tr('Glass')),
    ];
    final customWallpaperPath = s.wallpaperType == 'custom'
        ? ref
            .read(keyValueStoreProvider)
            .getString(StorageKeys.wallpaperCustomUrl)
        : null;
    final timeFormatItems = <({String value, String label})>[
      (value: '24hr', label: tr('24-hour (14:30)')),
      (value: '12hr', label: tr('12-hour (2:30 PM)')),
    ];
    final dateFormatItems = <({String value, String label})>[
      (value: 'default', label: tr('Default (May 28, 2026)')),
      (value: 'mdy', label: tr('MM/DD/YYYY (05/28/2026)')),
      (value: 'dmy', label: tr('DD/MM/YYYY (28/05/2026)')),
      (value: 'ymd', label: tr('YYYY-MM-DD (2026-05-28)')),
    ];
    return [
      // Live-applied: commit now and mirror into the draft.
      _GroupSpec(
        text: tr('Light Auto Dark Auto matches your system preference'),
        child: FormGroup(
          hint: tr('Auto matches your system preference'),
          child: SegmentGroup<ColorMode>(
            value: s.colorMode,
            segments: [
              (value: ColorMode.light, label: tr('Light')),
              (value: ColorMode.auto, label: tr('Auto')),
              (value: ColorMode.dark, label: tr('Dark')),
            ],
            onChanged: ctrl.setColorMode,
          ),
        ),
      ),
      // App UI language; the choice persists and syncs, separate from the translation target.
      _GroupSpec(
        text: tr('Language app language localization {lang}',
            {'lang': uiLanguageName(s.uiLanguage)}),
        child: FormGroup(
          label: tr('Language'),
          hint: tr('Show the app interface in your chosen language.'),
          child: _LanguageSelectRow(
            key: const ValueKey('setting-uiLanguage'),
            currentName: uiLanguageName(s.uiLanguage),
            onTap: () => showLanguagePickerDialog(context, ref),
          ),
        ),
      ),
      _GroupSpec(
        text: tr('Theme {options}', {'options': _optText(_themeOptions())}),
        child: FormGroup(
          label: tr('Theme'),
          child: FormSelect<NymThemeKey>(
            key: const ValueKey('setting-theme'),
            value: s.theme,
            items: _themeOptions(),
            onChanged: ctrl.setTheme,
          ),
        ),
      ),
      _toggleSpec(
        key: 'colorfulMessages',
        label: tr('Colorful Messages'),
        hint: tr(kColorfulHint),
        value: ref.watch(settingsProvider.select((x) => x.colorfulMessages)),
        onChanged: (v) =>
            ref.read(settingsProvider.notifier).setColorfulMessages(v),
      ),
      // Search text includes the mock preview lines.
      _GroupSpec(
        text: tr('Message Layout Bubbles (Default) IRC Style Choose between '
            "classic IRC-style or modern chat bubbles alice#e45f hey there! "
            "you#6si9 hello! bob#2t5g what's up?"),
        child: FormGroup(
          label: tr('Message Layout'),
          hint: tr('Choose between classic IRC-style or modern chat bubbles'),
          child: _LayoutPicker(
            value: s.chatLayout,
            onChanged: ctrl.setChatLayout,
          ),
        ),
      ),
      _toggleSpec(
        key: 'threadsEnabled',
        label: tr('Message Threads'),
        hint: tr('Group replies under their original message. Replies '
            'open in a thread view and the original shows a reply count. '
            'Disabling shows every message inline like before.'),
        value: s.threadsEnabled,
        onChanged: (v) {
          ctrl.setThreadsEnabled(v);
        },
      ),
      // The reset-columns button shows in single view too.
      _GroupSpec(
        text: tr('Chat View Single Chat (Default) Column View Single shows one '
            'conversation at a time. Column view shows channels, PMs, and '
            'group chats side by side in scrollable columns you can add, '
            'remove, and drag to reorder. Reset columns to defaults'),
        child: FormGroup(
          label: tr('Chat View'),
          hint: tr('Single shows one conversation at a time. Column view shows '
              'channels, PMs, and group chats side by side in scrollable '
              'columns you can add, remove, and drag to reorder.'),
          // Not uppercase.
          footer: Align(
            alignment: Alignment.centerLeft,
            child: NymOutlineButton(
              label: tr('Reset columns to defaults'),
              uppercase: false,
              onPressed: () => _onResetColumns(ctrl),
            ),
          ),
          child: _ViewPicker(
            value: s.useColumns ? 'columns' : 'single',
            onChanged: ctrl.setChatViewMode,
          ),
        ),
      ),
      if (s.useColumns)
        _toggleSpec(
          key: 'columnsWallpaper',
          label: tr('Column Message Wallpaper'),
          hint: tr('In column view, let your chat wallpaper show through the '
              'message area of each column instead of a solid background.'),
          value: s.columnsWallpaper,
          onChanged: (v) {
            ctrl.setColumnsWallpaper(v);
          },
        ),
      _GroupSpec(
        text: tr('Chat Wallpaper None Geometric Circuit Dots Waves Topography '
            'Hexagons Diamonds Upload Choose a background pattern or upload '
            'your own image (min 1920x1080)'),
        child: FormGroup(
          label: tr('Chat Wallpaper'),
          hint: tr('Choose a background pattern or upload your own image '
              '(min 1920x1080)'),
          child: _WallpaperPicker(
            value: s.wallpaperType,
            customThumbPath: customWallpaperPath,
            uploading: _wallpaperUploading,
            onChanged: (v) => _onWallpaperPicked(ctrl, v),
            onUploadCustom: () => _uploadCustomWallpaper(ctrl),
          ),
        ),
      ),
      _GroupSpec(
        text: tr(
            'Visual Transparency {options} Choose between Solid or Glass, '
            'where messages, modals, sidebars, and other surfaces are '
            'rendered with either solid backgrounds or a translucent "Glass" '
            'look.',
            {'options': _optText(transparencyItems)}),
        child: FormGroup(
          label: tr('Visual Transparency'),
          hint: tr('Choose between Solid or Glass, where messages, modals, '
              'sidebars, and other surfaces are rendered with either solid '
              'backgrounds or a translucent "Glass" look.'),
          child: FormSelect<bool>(
            key: const ValueKey('setting-transparencyEnabled'),
            value: s.transparencyEnabled,
            items: transparencyItems,
            onChanged: ctrl.setTransparencyEnabled,
          ),
        ),
      ),
      _GroupSpec(
        text: tr(
            'Text Size Adjust the size of all text across the app '
            '{size}px Reset',
            {'size': (_textSizePreview ?? s.textSize.toDouble()).round()}),
        child: FormGroup(
          label: tr('Text Size'),
          hint: tr('Adjust the size of all text across the app'),
          child: _TextSizeRow(
            value: (_textSizePreview ?? s.textSize.toDouble()),
            onChanged: (v) => setState(() => _textSizePreview = v),
            onChangeEnd: (v) {
              ctrl.setTextSize(v.round());
              setState(() => _textSizePreview = null);
            },
            onReset: () {
              ctrl.setTextSize(NymTextSize.defaultSize.round());
              setState(() => _textSizePreview = null);
            },
          ),
        ),
      ),
      _GroupSpec(
        text: '${tr('Accessibility')} ${tr('Larger touch targets')} '
            '${tr(kLargeTargetsHint)}',
        child: SettingsToggleRow(
          key: const ValueKey('setting-largeTargets'),
          switchKey: const Key('a11yTargetsSwitch'),
          label: tr('Larger touch targets'),
          hint: tr(kLargeTargetsHint),
          value: ref.watch(settingsProvider.select((x) => x.largeTargets)),
          onChanged: (v) =>
              ref.read(settingsProvider.notifier).setLargeTargets(v),
        ),
      ),
      _GroupSpec(
        text: '${tr('Accessibility')} ${tr('Higher contrast')} '
            '${tr(kHighContrastHint)}',
        child: SettingsToggleRow(
          key: const ValueKey('setting-highContrast'),
          switchKey: const Key('a11yContrastSwitch'),
          label: tr('Higher contrast'),
          hint: tr(kHighContrastHint),
          value: ref.watch(settingsProvider.select((x) => x.highContrast)),
          onChanged: (v) =>
              ref.read(settingsProvider.notifier).setHighContrast(v),
        ),
      ),
      _toggleSpec(
        key: 'showTimestamps',
        label: tr('Show Timestamps'),
        value: s.showTimestamps,
        onChanged: (v) {
          ctrl.setShowTimestamps(v);
        },
      ),
      // Time/date format hide when timestamps are hidden.
      if (s.showTimestamps) ...[
        _GroupSpec(
          text: tr(
              'Time Format {options}', {'options': _optText(timeFormatItems)}),
          child: FormGroup(
            label: tr('Time Format'),
            child: FormSelect<String>(
              key: const ValueKey('setting-timeFormat'),
              value: s.timeFormat,
              items: timeFormatItems,
              onChanged: ctrl.setTimeFormat,
            ),
          ),
        ),
        _GroupSpec(
          text: tr(
              'Date Format {options} Used in the full timestamp shown when '
              'tapping a message time',
              {'options': _optText(dateFormatItems)}),
          child: FormGroup(
            label: tr('Date Format'),
            hint: tr('Used in the full timestamp shown when tapping a message '
                'time'),
            child: FormSelect<String>(
              key: const ValueKey('setting-dateFormat'),
              value: s.dateFormat,
              items: dateFormatItems,
              onChanged: ctrl.setDateFormat,
            ),
          ),
        ),
      ],
    ];
  }

  ({List<_GroupSpec> privacy, List<_GroupSpec> pms, List<_GroupSpec> safety})
      _privacy(Settings s, SettingsController ctrl) {
    // Moderation sets live on AppState.
    final app = ref.read(appStateProvider);
    final blockedRelays = ref.watch(blockedRelaysProvider);
    // This filters inbound messages only; sends are floored at 16 bits, so above 16 hides other Nymchat users.
    final powItems = <({int value, String label})>[
      (value: 0, label: tr('Disabled')),
      (value: 16, label: tr('16 bits (Nymchat minimum)')),
      (value: 20, label: tr('20 bits — also hides Nymchat messages')),
      (value: 24, label: tr('24 bits — also hides Nymchat messages')),
    ];
    final acceptItems = <({String value, String label})>[
      (value: 'enabled', label: tr('Enabled')),
      (value: 'friends', label: tr('Friends only')),
      (value: 'disabled', label: tr('Disabled')),
    ];
    final callsWarning = tr(kCallIpNotice);
    // Sending post-quantum needs only the peer's key; receiving needs this device's root.
    final nostrCtrl = ref.read(nostrControllerProvider);
    final pqCapable = nostrCtrl.pqCapable;
    final pqSendOnly = !pqCapable && nostrCtrl.pqEnabled;
    final pqPeers = nostrCtrl.pqKnownPeerCount;
    final pqReach = pqPeers == 0
        ? tr(kPqReachNone)
        : pqPeers == 1
            ? tr(kPqReachOne)
            : tr(kPqReachSome, {'count': '$pqPeers'});
    // Only root-seeded gets the unqualified "Active".
    final pqRootHeld = nostrCtrl.pqRootHeld;
    final pqStatus = pqCapable && pqRootHeld
        ? '${tr(kPqStatusFull)} $pqReach'
        : pqCapable
            ? '${tr(kPqStatusNoRoot)} $pqReach'
            : pqSendOnly
                ? '${tr(kPqStatusSendOnly)} $pqReach'
                : tr(kPqStatusUnavailable);
    final dmTtlItems = <({int value, String label})>[
      (value: 3600, label: tr('1 hour')),
      (value: 21600, label: tr('6 hours')),
      (value: 86400, label: tr('1 day')),
      (value: 259200, label: tr('3 days')),
      (value: 604800, label: tr('7 days')),
    ];
    final scopeItems = <({String value, String label})>[
      (value: 'everywhere', label: tr('Enabled everywhere')),
      (value: 'pms-groups', label: tr('Both PMs and group chats')),
      (value: 'pms', label: tr('Only PMs')),
      (value: 'groups', label: tr('Only group chats')),
      (value: 'disabled', label: tr('Disabled completely')),
    ];
    final showStatusItems = <({String value, String label})>[
      (value: 'true', label: tr('Enabled')),
      (value: 'friends', label: tr('Friends only')),
      (value: 'false', label: tr('Disabled')),
    ];
    final blurItems = <({String value, String label})>[
      (value: 'true', label: tr('Enabled (blur by default)')),
      (value: 'friends', label: tr('Disabled (for friends only)')),
      (value: 'false', label: tr('Disabled (show all images)')),
    ];
    final canBackUpKey = canShowKeyBackup(ref);
    final backupHint = '${keyBackupHint(passkeyOnly: ref.watch(keyBackupStoresProvider).isEmpty)} '
        '${tr('The backup options are in View or Edit Nym\u2019s Details, '
            'beside your private key and recovery code.')}';
    final nickStyleItems = <({String value, String label})>[
      (value: 'fancy', label: tr('Fancy (adjective_noun)')),
      (value: 'simple', label: tr('Simple (nym1234)')),
    ];
    final chatLock = _chatLockGroups();
    return (
      privacy: <_GroupSpec>[
        _GroupSpec(
          text: tr('Identity Encryption Encrypt identity (nsec) key on this '
              "device… Optionally protect your saved identity's (nsec) private "
              'key with a password, PIN, passkey, or biometric (Face/Touch ID) '
              "so it can't be read from this device without unlocking. Passkeys "
              '(synced or hardware security keys) and biometrics use WebAuthn '
              'where supported, with password/PIN as the universal fallback. On '
              'the unlock screen, holding the Nymchat wordmark for 2 seconds '
              'engages Panic Mode and wipes this device without unlocking.'),
          child: FormGroup(
            label: tr('Identity Encryption'),
            hint: tr("Optionally protect your saved identity's (nsec) private "
                'key with a password, PIN, passkey, or biometric (Face/Touch '
                "ID) so it can't be read from this device without unlocking. "
                'Passkeys (synced or hardware security keys) and biometrics use '
                'WebAuthn where supported, with password/PIN as the universal '
                'fallback. On the unlock screen, holding the Nymchat wordmark '
                'for 2 seconds engages Panic Mode and wipes this device without '
                'unlocking.'),
            child: NymOutlineButton(
              label: tr('Encrypt identity (nsec) key on this device…'),
              onPressed: () => VaultSettingsModal.open(context),
            ),
          ),
        ),
        if (ref.watch(duressProvider) != null)
          _GroupSpec(
            text: '${tr('Duress PIN')} ${tr('Duress PIN settings…')} '
                '${tr(duressHint)}',
            child: FormGroup(
              label: tr('Duress PIN'),
              hint: tr(duressHint),
              child: NymOutlineButton(
                key: const ValueKey('duressSettingsBtn'),
                label: tr('Duress PIN settings…'),
                onPressed: () => DuressSettingsModal.open(context),
              ),
            ),
          ),
        _GroupSpec(
          text: "${tr("Dead man's switch")} "
              "${tr("Dead man's switch settings…")} ${tr(deadSwitchHint)}",
          child: FormGroup(
            label: tr("Dead man's switch"),
            hint: tr(deadSwitchHint),
            child: NymOutlineButton(
              key: const ValueKey('deadSwitchBtn'),
              label: tr("Dead man's switch settings…"),
              onPressed: () => DeadSwitchModal.open(context),
            ),
          ),
        ),
        _GroupSpec(
          text: "${tr('Wallet')} ${tr('Open wallet…')} "
              '${tr(walletSettingsHint)}',
          child: FormGroup(
            label: tr('Wallet'),
            hint: tr(walletSettingsHint),
            child: NymOutlineButton(
              key: const ValueKey('ecashBtn'),
              label: tr('Open wallet…'),
              onPressed: () => EcashSheet.openWallet(context),
            ),
          ),
        ),
        _GroupSpec(
          text: '${tr('Use Tor')} ${tr(kTorHint)} ${tr(kTorLimits)}',
          child: const TorSettingRow(),
        ),
        _GroupSpec(
          text: '${tr('Decoy Traffic')} ${tr(kCoverTrafficHint)}',
          child: SettingsToggleRow(
            key: const ValueKey('setting-coverTraffic'),
            switchKey: const Key('coverTrafficSwitch'),
            label: tr('Decoy Traffic'),
            hint: tr(kCoverTrafficHint),
            value: ref
                .read(keyValueStoreProvider)
                .getBool(StorageKeys.coverTraffic),
            onChanged: (v) async {
              await ref.read(nostrControllerProvider).setCoverTraffic(v);
              if (mounted) setState(() {});
            },
          ),
        ),
        _GroupSpec(
          text: '${AiConsentStrings.settingSearch} '
              '${AiConsentStrings.what} ${AiConsentStrings.who}',
          child: AiConsentSettingRow(consent: AiConsent.instance),
        ),
        _GroupSpec(
          text: '${TranslateConsentStrings.settingSearch} '
              '${TranslateConsentStrings.what} ${TranslateConsentStrings.who}',
          child: AiConsentSettingRow(consent: AiConsent.translation),
        ),
        chatLock.first,
        _remotePanicGroup(),
        ...chatLock.skip(1),
        if (canBackUpKey)
          _GroupSpec(
            text: '${tr('Cloud Key Backup')} $backupHint',
            child: FormGroup(
              label: tr('Cloud Key Backup'),
              hint: backupHint,
              child: Align(
                alignment: Alignment.centerLeft,
                child: NymOutlineButton(
                  key: const Key('keyBackupOpenDetails'),
                  label: tr("View or Edit Nym's Details"),
                  onPressed: _openNymDetails,
                ),
              ),
            ),
          ),
        _GroupSpec(
          text: tr(
              'Proof of Work Difficulty {options} Filters incoming messages by '
              'proof of work — it does not change what you send. Every message '
              'Nymchat sends is already mined to at least 16 bits, so 16 keeps '
              'Nymchat traffic and drops clients that do no work. Above 16 also '
              'hides messages from other Nymchat users.',
              {'options': _optText(powItems)}),
          child: FormGroup(
            label: tr('Proof of Work Difficulty'),
            hint: tr('Filters incoming messages by proof of work — it does not '
                'change what you send. Every message Nymchat sends is already '
                'mined to at least 16 bits, so 16 keeps Nymchat traffic and '
                'drops clients that do no work. Above 16 also hides messages '
                'from other Nymchat users.'),
            child: FormSelect<int>(
              key: const ValueKey('setting-powDifficulty'),
              value: normalizePowDifficulty(ctrl.powDifficulty),
              items: powItems,
              onChanged: (v) => setState(() => ctrl.setPowDifficulty(v)),
            ),
          ),
        ),
        _GroupSpec(
          text: tr(
              'Random Nickname Style {options} Style used when generating '
              'random nicknames',
              {'options': _optText(nickStyleItems)}),
          child: FormGroup(
            label: tr('Random Nickname Style'),
            hint: tr('Style used when generating random nicknames'),
            child: FormSelect<String>(
              key: const ValueKey('setting-nickStyle'),
              value: s.nickStyle,
              items: nickStyleItems,
              onChanged: ctrl.setNickStyle,
            ),
          ),
        ),
      ],
      pms: <_GroupSpec>[
        _GroupSpec(
          text: tr(
              'Accept Private Messages & Group Chat Requests {options} Control '
              'who can send you PMs and group chat invites. "Friends only" '
              'filters messages from non-friends. Group invites wait until '
              'you accept them.',
              {'options': _optText(acceptItems)}),
          child: FormGroup(
            label: tr('Accept Private Messages & Group Chat Requests'),
            hint: tr('Control who can send you PMs and group chat invites. '
                '"Friends only" filters messages from non-friends. Group '
                'invites wait until you accept them.'),
            child: FormSelect<String>(
              key: const ValueKey('setting-acceptPMs'),
              value: s.acceptPMs,
              items: acceptItems,
              onChanged: ctrl.setAcceptPMs,
            ),
          ),
        ),
        _GroupSpec(
          text: tr(
              'Accept Audio & Video Calls {options} Control who can ring you '
              'with an audio or video call. "Friends only" silently ignores '
              'calls from non-friends. {warning}',
              {'options': _optText(acceptItems), 'warning': callsWarning}),
          child: FormGroup(
            label: tr('Accept Audio & Video Calls'),
            hint: tr('Control who can ring you with an audio or video call. '
                '"Friends only" silently ignores calls from non-friends.'),
            warning: callsWarning,
            child: FormSelect<String>(
              key: const ValueKey('setting-acceptCalls'),
              value: s.acceptCalls,
              items: acceptItems,
              onChanged: ctrl.setAcceptCalls,
            ),
          ),
        ),
        if (ref.read(ringRegistrationProvider).supported)
          _GroupSpec(
            text: tr('Ring When Nymchat Is Closed {hint}',
                {'hint': tr(kRingWhenClosedHint)}),
            child: const RingWhenClosedSetting(),
          ),
        if (ref.read(callPlatformProvider).canRouteAudio)
          _GroupSpec(
            text: '${callProximityLabel()} ${callProximityHint()}',
            child: const CallProximitySetting(),
          ),
        // Read-only status so the security posture and any classical reason are visible.
        _GroupSpec(
          text: tr(
              'Quantum-resistant encryption {status} Private messages and group '
              'chats with other Nymchat users add ML-KEM-768 (a post-quantum key '
              'exchange) alongside the standard NIP‑44 secp256k1 ECDH.',
              {'status': pqStatus}),
          child: FormGroup(
            label: tr('Quantum-resistant encryption'),
            hint: tr('Private messages and group chats with other Nymchat users '
                'add ML-KEM-768 (a post-quantum key exchange) alongside the '
                'standard NIP‑44 secp256k1 ECDH, so both would have to be broken '
                'to read a message and traffic recorded today can\'t be decrypted '
                'by a future quantum computer. This is automatic and has no '
                'setting. Bitchat users and other Nostr clients keep receiving '
                'standard NIP‑17 exactly as before.'),
            // Green only when genuinely on end to end.
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  pqStatus,
                  style: TextStyle(
                    color: pqCapable && pqRootHeld
                        ? context.nym.primary
                        : context.nym.text.withValues(alpha: 0.85),
                    fontSize: 13,
                  ),
                ),
                // On-demand diagnostics of the terms behind each conversation's shield.
                const _PqDiagnostics(),
              ],
            ),
          ),
        ),
        _forwardSecrecyStatus(),
        _GroupSpec(
          text: '${tr('Strict Forward Secrecy')} ${tr(kStrictHint)}',
          child: SettingsToggleRow(
            key: const ValueKey('setting-strictForwardSecrecy'),
            switchKey: const Key('strictForwardSecrecySwitch'),
            label: tr('Strict Forward Secrecy'),
            hint: tr(kStrictHint),
            value: ref.read(nostrControllerProvider).strictForwardSecrecy,
            onChanged: _setStrictForwardSecrecy,
          ),
        ),
        _toggleSpec(
          key: 'dmForwardSecrecyEnabled',
          label: tr('Disappearing PMs'),
          hint: tr('When enabled, your private messages include an '
              '"expiration" tag (NIP‑40) so relays/clients can delete them '
              'after the period chosen when enabled.'),
          value: s.dmForwardSecrecyEnabled,
          onChanged: (v) {
            ctrl.setDmForwardSecrecy(v);
          },
        ),
        if (s.dmForwardSecrecyEnabled)
          _GroupSpec(
            text: tr(
                'Disappear After {options} This sets the "expiration" timestamp '
                'on each outgoing gift‑wrapped PM.',
                {'options': _optText(dmTtlItems)}),
            child: Container(
              key: const ValueKey('dmTtlGroup'),
              margin: const EdgeInsets.only(left: 12),
              padding: const EdgeInsets.only(left: 12),
              decoration: BoxDecoration(
                border: Border(
                  left: BorderSide(color: context.nym.glassBorder, width: 2),
                ),
              ),
              child: FormGroup(
                label: tr('Disappear After'),
                hint: tr('This sets the "expiration" timestamp on each outgoing '
                    'gift‑wrapped PM.'),
                child: FormSelect<int>(
                  key: const ValueKey('setting-dmTTLSeconds'),
                  value: s.dmTtlSeconds,
                  items: dmTtlItems,
                  onChanged: ctrl.setDmTtlSeconds,
                ),
              ),
            ),
          ),
        _GroupSpec(
          text: '${tr('Keep Message History On Server')} ${tr(kKeepHistoryHint)}',
          child: SettingsToggleRow(
            key: const ValueKey('setting-keepServerHistory'),
            switchKey: const Key('keepServerHistorySwitch'),
            label: tr('Keep Message History On Server'),
            hint: tr(kKeepHistoryHint),
            value: ref.read(nostrControllerProvider).keepsServerHistory,
            onChanged: ref.read(nostrControllerProvider).strictForwardSecrecy
                ? null
                : _setKeepServerHistory,
          ),
        ),
        _GroupSpec(
          text: tr(
              'Read Receipts {options} Choose where senders can see when '
              "you've read their messages (✓✓ in PMs, your avatar in group "
              'chats and public channels). "Enabled everywhere" includes PMs, '
              'group chats, and public channels.',
              {'options': _optText(scopeItems)}),
          child: FormGroup(
            label: tr('Read Receipts'),
            hint: tr("Choose where senders can see when you've read their "
                'messages (✓✓ in PMs, your avatar in group chats and public '
                'channels). "Enabled everywhere" includes PMs, group chats, '
                'and public channels.'),
            child: FormSelect<String>(
              key: const ValueKey('setting-readReceiptsScope'),
              value: s.readReceiptsScope,
              items: scopeItems,
              onChanged: ctrl.setReadReceiptsScope,
            ),
          ),
        ),
        _GroupSpec(
          text: tr(
              'Typing Indicators {options} Choose where others can see when '
              'you\'re typing. "Enabled everywhere" includes PMs, group chats, '
              'and public channels.',
              {'options': _optText(scopeItems)}),
          child: FormGroup(
            label: tr('Typing Indicators'),
            hint: tr("Choose where others can see when you're typing. "
                '"Enabled everywhere" includes PMs, group chats, and public '
                'channels.'),
            child: FormSelect<String>(
              key: const ValueKey('setting-typingIndicatorsScope'),
              value: s.typingIndicatorsScope,
              items: scopeItems,
              onChanged: ctrl.setTypingIndicatorsScope,
            ),
          ),
        ),
        _GroupSpec(
          text: tr(
              'Show Status Indicators {options} When enabled, '
              'online/away/offline status dots are shown on avatars and in user '
              'profiles. "Friends only" broadcasts a hidden status publicly '
              "while privately sharing your real status with people you've "
              'marked as friends, so only they can see it. When disabled, your '
              "status is hidden from everyone, but you can still see other "
              "people's status indicators.",
              {'options': _optText(showStatusItems)}),
          child: FormGroup(
            label: tr('Show Status Indicators'),
            hint: tr('When enabled, online/away/offline status dots are shown '
                'on avatars and in user profiles. "Friends only" broadcasts a '
                'hidden status publicly while privately sharing your real '
                "status with people you've marked as friends, so only they can "
                'see it. When disabled, your status is hidden from everyone, '
                "but you can still see other people's status indicators."),
            child: FormSelect<String>(
              key: const ValueKey('setting-showStatus'),
              value: s.showStatus,
              items: showStatusItems,
              onChanged: _onShowStatusChanged,
            ),
          ),
        ),
        _toggleSpec(
          key: 'channelCounts',
          label: tr('Show me in channel online counts'),
          hint: tr("While a public channel is open and you're active, Nymchat tells the relays you're there, so you count as online in that channel even when you don't post. Turn this off to stay out of channel online counts. You still see who else is online, and Show Status Indicators set to Disabled turns this off too."),
          value: s.channelCounts,
          onChanged: ctrl.setChannelCounts,
        ),
      ],
      safety: <_GroupSpec>[
        _toggleSpec(
          key: 'spamFilterEnabled',
          label: tr('Spam filter'),
          hint: tr(kSpamFilterHint),
          value: ctrl.spamFilterEnabled,
          onChanged: (v) => setState(() => ctrl.setSpamFilter(enabled: v)),
        ),
        _toggleSpec(
          key: 'spamFilterAggressive',
          label: tr('Aggressive filtering'),
          hint: tr(kSpamFilterAggressiveHint),
          value: ctrl.spamFilterAggressive,
          onChanged: ctrl.spamFilterEnabled
              ? (v) => setState(() => ctrl.setSpamFilter(aggressive: v))
              : null,
        ),
        _toggleSpec(
          key: 'firstMsgFilter',
          label: tr('Hide first messages'),
          hint: tr(kFirstMsgFilterHint),
          value: ctrl.firstMsgFilter,
          onChanged: (v) => setState(() => ctrl.setFirstMsgFilter(v)),
        ),
        _toggleSpec(
          key: 'appVerifiedFilter',
          label: tr('Verified Nymchat Users Only'),
          hint: tr(
              'Filters incoming channel messages to senders who proved they '
              'are running Nymchat, on the web app or the phone apps. '
              'Scripted senders cannot prove it and are dropped. Your own '
              'messages, friends and Nymbot are always shown.'),
          value: ctrl.appVerifiedFilter == 'on',
          onChanged: (v) =>
              setState(() => ctrl.setAppVerifiedFilter(v ? 'on' : 'off')),
        ),
        _GroupSpec(
          text: tr('This Device {status} What this install proved to the '
              'attestation service. Other people running the filter above see '
              'your messages only when a badge is here.',
              {'status': _attestReadout()}),
          child: FormGroup(
            label: tr('This Device'),
            hint: tr('What this install proved to the attestation service. '
                'Other people running the filter above see your messages only '
                'when a badge is here.'),
            child: Text(
              _attestReadout(),
              style: TextStyle(color: context.nym.textDim, fontSize: 12),
            ),
          ),
        ),
        _GroupSpec(
          text: tr(
              'Blur Images from Others {options} Blur images shared by others '
              'until clicked. Your own images are never blurred. "Friends only" '
              'shows images from friends unblurred.',
              {'options': _optText(blurItems)}),
          child: FormGroup(
            label: tr('Blur Images from Others'),
            hint: tr('Blur images shared by others until clicked. Your own '
                'images are never blurred. "Friends only" shows images from '
                'friends unblurred.'),
            child: FormSelect<String>(
              key: const ValueKey('setting-blurOthersImages'),
              value: _blurValue(),
              items: blurItems,
              onChanged: (v) => setState(() => ctrl.setBlurImages(v,
                  pubkey: ref.read(appStateProvider).selfPubkey)),
            ),
          ),
        ),
        _GroupSpec(
          text: tr(
              'Blocked Keywords/Phrases Add keyword or phrase to block '
              'Add Keyword Remove {list}',
              {
                'list': app.blockedKeywords.isEmpty
                    ? tr('No blocked keywords')
                    : app.blockedKeywords.join(' ')
              }),
          child: FormGroup(
            label: tr('Blocked Keywords/Phrases'),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                FormInput(
                  largeTarget: true,
                  controller: _keywordController,
                  hint: tr('Add keyword or phrase to block'),
                ),
                const SizedBox(height: 8),
                Align(
                  alignment: Alignment.centerLeft,
                  child: NymOutlineButton(
                    label: tr('Add Keyword'),
                    onPressed: () => _addKeyword(ctrl),
                  ),
                ),
                const SizedBox(height: 8),
                _removableList(
                  entries: app.blockedKeywords,
                  emptyText: tr('No blocked keywords'),
                  buttonLabel: tr('Remove'),
                  labelFor: (kw) => kw,
                  onRemove: (kw) {
                    ref.read(appStateProvider.notifier).removeBlockedKeyword(kw);
                    _persistBlockedKeywords();
                    _systemMessage(
                        tr('Unblocked keyword: "{keyword}"', {'keyword': kw}));
                    ref.read(nostrControllerProvider).syncSettings();
                  },
                ),
              ],
            ),
          ),
        ),
        _GroupSpec(
          text: tr('Filter Packs {packs} Ready-made keyword lists, applied like '
              'your own blocked keywords: a matching message is hidden, and so is '
              'one from a matching nym. Your friends and your own messages are '
              'never filtered.', {
            'packs': _filterPackSpecs.map((p) => '${p.label} ${p.desc}').join(' ')
          }),
          child: FormGroup(
            label: tr('Filter Packs'),
            hint: tr('Ready-made keyword lists, applied like your own blocked '
                'keywords: a matching message is hidden, and so is one from a '
                'matching nym. Your friends and your own messages are never '
                'filtered.'),
            child: _filterPackList(),
          ),
        ),
        _GroupSpec(
          text: tr('Blocked Users Unblock {list}', {
            'list': app.blockedUsers.isEmpty
                ? tr('No blocked users')
                : app.blockedUsers.map(_nymLabelFor).join(' ')
          }),
          child: FormGroup(
            label: tr('Blocked Users'),
            child: _blockedProfilesLoading
                ? _emptyListBox(tr('Loading...'))
                : _removableList(
                    entries: app.blockedUsers,
                    emptyText: tr('No blocked users'),
                    buttonLabel: tr('Unblock'),
                    labelFor: _nymLabelFor,
                    labelSpanFor: _nymSpanFor,
                    onRemove: (pk) {
                      final controller = ref.read(nostrControllerProvider);
                      controller.unblockUser(pk);
                      controller.syncSettings();
                    },
                  ),
          ),
        ),
        _GroupSpec(
          text: tr('Blocked Emoji Packs Unblock {list}', {
            'list': ref.read(blockedEmojiPacksProvider).isEmpty
                ? tr('No blocked emoji packs')
                : ref
                    .read(blockedEmojiPacksProvider)
                    .map((e) => e.name.isNotEmpty ? e.name : e.d)
                    .join(' ')
          }),
          child: FormGroup(
            key: const ValueKey('settings-blocked-emoji-packs'),
            label: tr('Blocked Emoji Packs'),
            child: BlockedEmojiPacksList(
              frame: (child) => _listBox(child: child),
              emptyFrame: _emptyListBox,
            ),
          ),
        ),
        _GroupSpec(
          text: tr('Blocked Relays Unblock {list} Block a relay from Network '
              'Stats.', {
            'list': blockedRelays.isEmpty
                ? tr('No blocked relays')
                : blockedRelays.map(RelayBlock.shown).join(' ')
          }),
          child: FormGroup(
            key: const ValueKey('settings-blocked-relays'),
            label: tr('Blocked Relays'),
            hint: tr("Block a relay from Network Stats. Blocking stops live "
                "traffic with that relay for this account on every device. "
                "History the app backend already stored can't be filtered by "
                "relay, because the backend doesn't record which relay a "
                "message came from, and blocking doesn't reduce app backend "
                'traffic.'),
            child: _removableList(
              entries: blockedRelays,
              emptyText: tr('No blocked relays'),
              buttonLabel: tr('Unblock'),
              labelFor: RelayBlock.shown,
              onRemove: (url) =>
                  ref.read(nostrControllerProvider).unblockRelay(url),
            ),
          ),
        ),
        _GroupSpec(
          text: tr(
              'Friends Remove Friends can have special privileges like '
              'bypassing image blur and message filters. Add friends from the '
              'context menu on any user. {list}',
              {
                'list': app.friends.isEmpty
                    ? tr('No friends added')
                    : app.friends.map(_nymLabelFor).join(' ')
              }),
          child: FormGroup(
            label: tr('Friends'),
            hint: tr('Friends can have special privileges like bypassing image '
                'blur and message filters. Add friends from the context menu on '
                'any user.'),
            child: _removableList(
              entries: app.friends,
              emptyText: tr('No friends added'),
              buttonLabel: tr('Remove'),
              labelFor: _nymLabelFor,
              labelSpanFor: _nymSpanFor,
              onRemove: (pk) {
                final controller = ref.read(nostrControllerProvider);
                controller.toggleFriend(pk);
                controller.syncSettings();
              },
            ),
          ),
        ),
      ],
    );
  }

  /// Each pack's description is shown, since what it does and doesn't catch is the basis for choosing it.
  static const List<({String id, String label, String desc})> _filterPackSpecs = [
    (
      id: 'profanity',
      label: 'Profanity',
      desc: 'Swearing and slurs, in 28 languages. Matched as whole words, so '
          'Scunthorpe, classic, cocktail and analysis are not caught.'
    ),
    (
      id: 'scams',
      label: 'Scams & spam',
      desc: 'Seed-phrase requests, non-Bitcoin chain addresses, doubling '
          'offers, Telegram handoffs, lookalike links. Recognizes shapes, so '
          'it works in every language.'
    ),
    (
      id: 'crypto',
      label: 'Crypto shilling',
      desc: 'Price hype, launch promotion and altcoin tickers — not crypto '
          'talk. Bitcoin, sats, zaps, nodes and wallets are explicitly allowed.'
    ),
    (
      id: 'politics',
      label: 'Politics',
      desc: 'Party labels, political figures and charged coinages. Ordinary '
          'words like state, party, vote, left and right are allowed.'
    ),
  ];

  Widget _filterPackList() {
    final c = context.nym;
    return Container(
      width: double.infinity,
      decoration: BoxDecoration(
        color: c.isLight ? c.bg : Colors.white.withValues(alpha: 0.03),
        borderRadius: NymRadius.rsm,
        border: Border.all(color: c.glassBorder),
      ),
      clipBehavior: Clip.antiAlias,
      padding: const EdgeInsets.all(6),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (var i = 0; i < _filterPackSpecs.length; i++)
            _filterPackRow(_filterPackSpecs[i], first: i == 0),
        ],
      ),
    );
  }

  Widget _filterPackRow(({String id, String label, String desc}) pack,
      {required bool first}) {
    final c = context.nym;
    return DecoratedBox(
      decoration: first
          ? const BoxDecoration()
          : BoxDecoration(border: Border(top: BorderSide(color: c.glassBorder))),
      child: SettingsToggleRow(
        key: ValueKey('setting-filterPacks.${pack.id}'),
        sub: true,
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 7),
        label: tr(pack.label),
        hint: tr(pack.desc),
        value: ref.read(settingsProvider.notifier).filterPacks.contains(pack.id),
        onChanged: (v) => _onFilterPackFlip(pack.id, v),
      ),
    );
  }

  /// Moderation row nym with a dim `#suffix`.
  TextSpan _nymSpanFor(String pubkey) {
    final c = context.nym;
    final style = TextStyle(color: c.text, fontSize: 13);
    final p = splitNymLabel(_nymLabelFor(pubkey));
    return TextSpan(
        style: style,
        children: nymLabelSpans(context, p.base, p.suffix, style));
  }

  List<_GroupSpec> _messaging(Settings s, SettingsController ctrl) {
    return [
      _GroupSpec(
        text: tr(
            'Translation Language {name} Choose your preferred language '
            'for translating messages via the context menu.',
            {'name': uiLanguageName(s.translateLanguage)}),
        child: FormGroup(
          label: tr('Translation Language'),
          hint: tr('Choose your preferred language for translating messages '
              'via the context menu.'),
          // Same language chooser as the app language.
          child: _LanguageSelectRow(
            key: const ValueKey('setting-translateLanguage'),
            currentName: uiLanguageName(s.translateLanguage),
            onTap: () => showLanguageListDialog(
              context,
              selectedCode: s.translateLanguage,
              title: tr('Translation Language'),
              onSelected: ctrl.setTranslateLanguage,
            ),
          ),
        ),
      ),
      _GroupSpec(
        text: tr('Notification Sound {options}',
            {'options': _optText(notificationSoundOptions())}),
        child: FormGroup(
          label: tr('Notification Sound'),
          child: FormSelect<String>(
            key: const ValueKey('setting-sound'),
            value: s.sound,
            items: notificationSoundOptions(),
            // Stage and preview the chosen tone.
            onChanged: (v) => _onSoundChanged(ctrl, v),
          ),
        ),
      ),
      _toggleSpec(
        key: 'autoscroll',
        label: tr('Auto-scroll Messages'),
        value: s.autoscroll,
        onChanged: (v) {
          ctrl.setAutoscroll(v);
        },
      ),
      if (PointerInput.mouseOf(context)) _hoverActionsSpec(s, ctrl),
    ];
  }

  _GroupSpec _hoverActionsSpec(Settings s, SettingsController ctrl) {
    final slots = normalizeHoverActions(s.hoverActions);
    final items = [
      for (final id in kHoverActionIds) (value: id, label: hoverActionLabel(id)),
    ];
    final names = [
      tr('First button'),
      tr('Second button'),
      tr('Third button'),
    ];
    final atDefaults = slots.join(' ') == kHoverActionDefaults.join(' ');
    final label = tr('Message hover actions');
    final hint = tr('The three buttons shown when you point at a message, '
        'from left to right. More always opens the full menu.');
    final reset = tr('Reset to defaults');
    final selects = [
      for (var i = 0; i < kHoverActionSlots; i++)
        Semantics(
          label: names[i],
          child: FormSelect<String>(
            key: ValueKey('setting-hoverActions.$i'),
            value: slots[i],
            items: items,
            onChanged: (v) => ctrl.pickHoverAction(i, v),
          ),
        ),
    ];
    return _GroupSpec(
      text: '$label $hint $reset',
      child: FormGroup(
        label: label,
        hint: hint,
        footer: Padding(
          padding: const EdgeInsets.only(top: 8),
          child: Align(
            alignment: Alignment.centerLeft,
            child: Semantics(
              enabled: !atDefaults,
              child: ExcludeFocus(
                excluding: atDefaults,
                child: IgnorePointer(
                  ignoring: atDefaults,
                  child: Opacity(
                    opacity: atDefaults ? 0.5 : 1,
                    child: NymOutlineButton(
                      key: const ValueKey('setting-resetHoverActions'),
                      label: reset,
                      uppercase: false,
                      onPressed: ctrl.resetHoverActions,
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
        child: LayoutBuilder(
          builder: (context, box) => box.maxWidth <= 480
              ? Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    for (var i = 0; i < selects.length; i++) ...[
                      if (i > 0) const SizedBox(height: 8),
                      selects[i],
                    ],
                  ],
                )
              : Row(
                  children: [
                    for (var i = 0; i < selects.length; i++) ...[
                      if (i > 0) const SizedBox(width: 8),
                      Expanded(child: selects[i]),
                    ],
                  ],
                ),
        ),
      ),
    );
  }

  List<_GroupSpec> _channels(Settings s, SettingsController ctrl) {
    final state = ref.read(appStateProvider);
    return [
      _toggleSpec(
        key: 'groupChatPMOnlyMode',
        label: tr('Group Chats & PMs Only Mode'),
        hint: tr('Hides all geohash channels and focuses the app on group '
            'chats and private messages only. Reduces bandwidth by skipping '
            'channel subscriptions.'),
        value: s.groupChatPMOnlyMode,
        onChanged: (v) {
          ctrl.setGroupChatPMOnlyMode(v);
        },
      ),
      // Geohash settings are hidden in group-chat/PM-only mode.
      if (!s.groupChatPMOnlyMode) ...[
        _toggleSpec(
          key: 'sortByProximity',
          label: tr('Sort Geohash Channels by Proximity'),
          hint: tr('Sort geohash channels by distance from your location'),
          value: _proximityPending ?? s.sortByProximity,
          onChanged: (v) => unawaited(_onProximityFlip(v)),
        ),
        _GroupSpec(
          text: tr('Default Landing Channel Type to search or select a '
              'channel... Channel to load when you first open or reload the '
              'app'),
          child: FormGroup(
            label: tr('Default Landing Channel'),
            hint: tr('Channel to load when you first open or reload the app'),
            child: Consumer(
              key: const ValueKey('settings-landing-channel'),
              builder: (context, ref, _) {
                ref.watch(appStateProvider.select(settingsChannelSignature));
                return _landingChannelField(
                    ref.read(appStateProvider).channels);
              },
            ),
          ),
        ),
        _toggleSpec(
          key: 'hideNonPinned',
          label: tr('Hide All Non-Favorited Channels'),
          hint: tr('When enabled, only your favorited channels will appear '
              'in the sidebar'),
          value: s.hideNonPinned,
          onChanged: ctrl.setHideNonPinned,
        ),
        _GroupSpec(
          text: tr('Favorite Channels Unfavorite {list}', {
            'list': _favoriteChannels(state.pinnedChannels)
                .map(channelHashLabel)
                .join(' ')
          }),
          child: FormGroup(
            label: tr('Favorite Channels'),
            child: KeyedSubtree(
              key: const ValueKey('favoriteChannelsList'),
              child: _removableList(
              entries: _favoriteChannels(state.pinnedChannels),
              emptyText: '',
              buttonLabel: tr('Unfavorite'),
              labelFor: channelHashLabel,
              fixed: (key) => key == 'nymchat',
              fixedLabel: tr('Always favorited'),
              onRemove: (key) =>
                  ref.read(nostrControllerProvider).unfavoriteChannel(key),
              ),
            ),
          ),
        ),
        _GroupSpec(
          text: tr('Hidden Channels Unhide {list}', {
            'list': state.hiddenChannels.isEmpty
                ? tr('No hidden channels')
                : state.hiddenChannels.map(_hiddenChannelLabel).join(' ')
          }),
          child: FormGroup(
            label: tr('Hidden Channels'),
            child: _removableList(
              entries: state.hiddenChannels,
              emptyText: tr('No hidden channels'),
              buttonLabel: tr('Unhide'),
              // `#key` plus the decoded geohash location.
              labelFor: _hiddenChannelLabel,
              onRemove: (key) {
                ref.read(appStateProvider.notifier).removeHiddenChannel(key);
                _persistStringSet(StorageKeys.hiddenChannels,
                    ref.read(appStateProvider).hiddenChannels);
                ref.read(nostrControllerProvider).syncSettings();
              },
            ),
          ),
        ),
        _GroupSpec(
          text: tr('Blocked Channels Unblock {list}', {
            'list': state.blockedChannels.isEmpty
                ? tr('No blocked channels')
                : state.blockedChannels.map(_blockedChannelLabel).join(' ')
          }),
          child: FormGroup(
            label: tr('Blocked Channels'),
            child: _removableList(
              entries: state.blockedChannels,
              emptyText: tr('No blocked channels'),
              buttonLabel: tr('Unblock'),
              // Geohash keys show `[GEO]`, ephemeral keys `[EPH]`.
              labelFor: _blockedChannelLabel,
              onRemove: (key) {
                final controller = ref.read(nostrControllerProvider);
                final isGeo = isValidGeohash(key);
                ref
                    .read(appStateProvider.notifier)
                    .unblockChannel(key, geohash: isGeo ? key : '');
                _persistStringSet(StorageKeys.blockedChannels,
                    ref.read(appStateProvider).blockedChannels);
                // Re-adding is idempotent and persists the channel list.
                controller.addChannel(key, geohash: isGeo ? key : '');
                controller.syncSettings();
              },
            ),
          ),
        ),
      ],
    ];
  }

  String get _landingLabel => _landing
      .labelWith(ref.read(geohashPlaceCacheProvider).nameFor(_landing.geohash));

  /// `#key (37.77°N, 122.41°W)` for a hidden geohash channel, else `#key`.
  String _hiddenChannelLabel(String key) {
    final loc = ref.read(geohashPlaceCacheProvider).nameFor(key) ??
        geohashLocationLabel(key);
    return loc.isEmpty ? channelHashLabel(key) : '#$key ($loc)';
  }

  /// `#key [GEO]` for a geohash channel, `#key [EPH]` otherwise.
  String _blockedChannelLabel(String key) =>
      isValidGeohash(key) ? '#$key [GEO]' : '#$key [EPH]';

  void _commitLanding(LandingChannelOption o) {
    setState(() {
      _landing = o.value;
      _landingController.text = o.label;
      _landingOpen = false;
    });
    _landingFocus.unfocus();
    final ctrl = ref.read(settingsProvider.notifier);
    if (ctrl.pinnedLandingChannelJson != o.value.toJsonString()) {
      ctrl.setPinnedLandingChannel(o.value.toJsonString());
    }
  }

  Widget _landingChannelField(List<ChannelEntry> channels) {
    final c = context.nym;
    final options = buildLandingChannelOptions(channels,
        placeName: ref.read(geohashPlaceCacheProvider).nameFor);
    final query = _landingController.text;
    final filterLower = query.toLowerCase().replaceFirst(RegExp(r'^#'), '');
    final filtered = (query.isEmpty || query == _landingLabel)
        ? options
        : options.where((o) => o.searchText.contains(filterLower)).toList();

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        FormInput(
          largeTarget: true,
          controller: _landingController,
          focusNode: _landingFocus,
          hint: tr('Type to search or select a channel...'),
          onChanged: (_) => setState(() => _landingOpen = true),
          onTap: () => setState(() => _landingOpen = true),
          onSubmitted: (_) {
            if (filtered.isNotEmpty) {
              _commitLanding(filtered.first);
            } else {
              setState(() {
                _landingController.text = _landingLabel;
                _landingOpen = false;
              });
            }
          },
        ),
        if (_landingOpen)
          Container(
            margin: const EdgeInsets.only(top: 4),
            constraints: const BoxConstraints(maxHeight: 220),
            decoration: BoxDecoration(
              color: c.bgTertiary,
              borderRadius: NymRadius.rsm,
              border: Border.all(color: c.glassBorder),
            ),
            clipBehavior: Clip.antiAlias,
            child: filtered.isEmpty
                ? Padding(
                    padding: const EdgeInsets.all(12),
                    child: Text(tr('No channels found'),
                        style: TextStyle(color: c.textDim, fontSize: 12)),
                  )
                : ListView(
                    shrinkWrap: true,
                    padding: EdgeInsets.zero,
                    children: _buildLandingRows(filtered, c),
                  ),
          ),
      ],
    );
  }

  List<Widget> _buildLandingRows(
      List<LandingChannelOption> options, NymColors c) {
    final rows = <Widget>[];
    String? lastGroup;
    for (final o in options) {
      if (o.group != lastGroup) {
        lastGroup = o.group;
        rows.add(Padding(
          padding: const EdgeInsets.fromLTRB(12, 10, 12, 4),
          child: Text(
            o.group,
            style: TextStyle(
              color: c.textDim,
              fontSize: 10,
              fontWeight: FontWeight.w600,
              letterSpacing: 0.8,
            ),
          ),
        ));
      }
      // Plain rows without a selected or hover tint.
      rows.add(InkWell(
        onTap: () => _commitLanding(o),
        child: Container(
          width: double.infinity,
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          child: Text(
            o.label,
            style: TextStyle(color: c.text, fontSize: 13),
          ),
        ),
      ));
    }
    return rows;
  }

  List<_GroupSpec> _mobile(Settings s, SettingsController ctrl) {
    final swipeActions = <({String value, String label})>[
      (value: 'quote', label: tr('Quote Reply')),
      (value: 'translate', label: tr('Translate')),
      (value: 'copy', label: tr('Copy Message')),
      (value: 'react', label: tr('Quick React')),
      (value: 'zap', label: tr('Zap Bitcoin')),
      (value: 'slap', label: tr('Slap with Trout')),
      (value: 'hug', label: tr('Give Warm Hug')),
      (value: 'none', label: tr('None')),
    ];
    // Swipe-right options lead with Translate.
    final swipeRightActions = <({String value, String label})>[
      (value: 'translate', label: tr('Translate')),
      (value: 'quote', label: tr('Quote Reply')),
      (value: 'copy', label: tr('Copy Message')),
      (value: 'react', label: tr('Quick React')),
      (value: 'zap', label: tr('Zap Bitcoin')),
      (value: 'slap', label: tr('Slap with Trout')),
      (value: 'hug', label: tr('Give Warm Hug')),
      (value: 'none', label: tr('None')),
    ];
    final thresholdItems = <({int value, String label})>[
      (value: 40, label: tr('High (40px)')),
      (value: 60, label: tr('Medium (60px)')),
      (value: 80, label: tr('Low (80px)')),
      (value: 100, label: tr('Very Low (100px)')),
    ];
    return [
      _toggleSpec(
        key: 'gesturesEnabled',
        label: tr('Swipe Gestures'),
        hint: tr('Swipe a message horizontally to trigger an action. '
            'Disable to turn off all swipe gestures on messages.'),
        value: s.gesturesEnabled,
        onChanged: (v) {
          ctrl.setGesturesEnabled(v);
        },
      ),
      // Swipe sub-settings hide when gestures are disabled.
      if (s.gesturesEnabled) ...[
        _GroupSpec(
          text: tr(
              'Swipe Left Action {options} Action triggered when swiping a '
              'message to the left.',
              {'options': _optText(swipeActions)}),
          child: FormGroup(
            label: tr('Swipe Left Action'),
            hint: tr('Action triggered when swiping a message to the left.'),
            child: FormSelect<String>(
              key: const ValueKey('setting-swipeLeftAction'),
              value: s.swipeLeftAction,
              items: swipeActions,
              onChanged: (v) => _onSwipeActionChanged(
                ctrl,
                prev: s.swipeLeftAction,
                next: v,
                apply: () => ctrl.setSwipeLeftAction(v),
              ),
            ),
          ),
        ),
        _GroupSpec(
          text: tr(
              'Swipe Right Action {options} Action triggered when swiping a '
              'message to the right.',
              {'options': _optText(swipeRightActions)}),
          child: FormGroup(
            label: tr('Swipe Right Action'),
            hint: tr('Action triggered when swiping a message to the right.'),
            child: FormSelect<String>(
              key: const ValueKey('setting-swipeRightAction'),
              value: s.swipeRightAction,
              items: swipeRightActions,
              onChanged: (v) => _onSwipeActionChanged(
                ctrl,
                prev: s.swipeRightAction,
                next: v,
                apply: () => ctrl.setSwipeRightAction(v),
              ),
            ),
          ),
        ),
        // Only when a swipe action is Quick React.
        if (s.swipeLeftAction == 'react' || s.swipeRightAction == 'react')
          _GroupSpec(
            text: tr(
                'Quick React Emoji {emoji} Change Emoji always used when a '
                'swipe gesture is set to "Quick React". Tap to choose from '
                'the full emoji picker.',
                {'emoji': s.swipeReactEmoji}),
            child: FormGroup(
              label: tr('Quick React Emoji'),
              hint: tr('Emoji always used when a swipe gesture is set to '
                  '"Quick React". Tap to choose from the full emoji picker.'),
              // A custom `:code:` preview renders as a 33x33 image; unicode uses the button's 22px font.
              child: Align(
                alignment: Alignment.centerLeft,
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    InlineEmojiText(
                      text: s.swipeReactEmoji,
                      style: const TextStyle(fontSize: 22, height: 1),
                      emojiSize: 33,
                      wholeStringOnly: true,
                      emojiAlignment: PlaceholderAlignment.middle,
                    ),
                    const SizedBox(width: 12),
                    NymOutlineButton(
                      label: tr('Change'),
                      uppercase: false,
                      onPressed: () => _openSwipeReactPicker(ctrl),
                    ),
                  ],
                ),
              ),
            ),
          ),
        _GroupSpec(
          text: tr(
              'Swipe Sensitivity {options} How far you need to swipe before '
              'the action fires. Higher sensitivity means a shorter swipe.',
              {'options': _optText(thresholdItems)}),
          child: FormGroup(
            label: tr('Swipe Sensitivity'),
            hint: tr('How far you need to swipe before the action fires. '
                'Higher sensitivity means a shorter swipe.'),
            child: FormSelect<int>(
              key: const ValueKey('setting-swipeThreshold'),
              value: s.swipeThreshold,
              items: thresholdItems,
              onChanged: ctrl.setSwipeThreshold,
            ),
          ),
        ),
      ],
    ];
  }

  void _openNymDetails() {
    _profileAuto.commitEditor();
    NickEditModal.open(context).then((_) {
      if (mounted) setState(() => _profileFormRev++);
    });
  }

  List<_GroupSpec> _profileKeys() => [
        _GroupSpec(
          text: [
            tr('Nickname'),
            tr('Avatar'),
            tr('Banner'),
            tr('Bio'),
            tr('Bitcoin Lightning Address'),
            tr('Full Public Key (npub)'),
            tr('nsec (Nostr Private Key)'),
            tr('Post-quantum recovery code'),
            tr('Randomize'),
          ].join(' '),
          child: Padding(
            padding: const EdgeInsets.only(bottom: 20),
            child: NickEditModal(
              key: ValueKey('profileKeysSettings-$_profileFormRev'),
              embedded: true,
            ),
          ),
        ),
      ];

  List<_GroupSpec> _data(Settings s, SettingsController ctrl) {
    final transfers = ref.watch(visibleSettingsTransfersProvider);
    final keyBackupText = '${tr('Cloud Key Backup')} '
        '${keyBackupHint(passkeyOnly: ref.watch(keyBackupStoresProvider).isEmpty)}';
    return [
      // Keep-alive first, offered only where the platform can honor it.
      if (BackgroundConnectivityService.isSupported)
        _toggleSpec(
          key: 'backgroundConnectivity',
          label: tr('Stay Connected in Background'),
          hint: tr('Keeps relay connections and the Bluetooth mesh running '
              'while the app is in the background, so messages arrive '
              'without reopening it. Uses more battery and data. Android shows a '
              'permanent notification while it is on; iOS limits how long '
              'connections can be held, wakes the app about every 20 '
              'minutes with an empty push every device gets alike, and, '
              'with identity encryption on, '
              'catches up only while the device has been unlocked at least '
              'once since it was powered on.'),
          value: s.backgroundConnectivity,
          onChanged: (v) {
            ctrl.setBackgroundConnectivity(v);
          },
        ),
      _toggleSpec(
        key: 'lowDataMode',
        label: tr('Low Data Mode'),
        hint: tr('Saves data by connecting only to the default relays, '
            'loading pictures, videos and link previews only when you tap '
            'them, showing typing only in the open chat, and counting '
            'people online by their recent messages. Without the proxy, '
            'it also follows only the channels you joined'),
        value: s.lowDataMode,
        onChanged: (v) {
          ctrl.setLowDataMode(v);
        },
      ),
      _toggleSpec(
        key: 'cachePMs',
        label: tr('Cache PMs & Group Chats On Device'),
        hint: tr('When enabled, decrypted private messages and group chats '
            'are stored on this device so they appear instantly on app '
            "launch. Disable if you'd rather not have decrypted message "
            'content kept at rest in app storage. Toggling off clears the '
            'existing cached PM/group data.'),
        value: s.cachePMs,
        onChanged:
            _cachePMsPending ? null : (v) => unawaited(_onCachePMsFlip(v)),
      ),
      if (canShowKeyBackup(ref))
        _GroupSpec(
          text: keyBackupText,
          child: const Padding(
            padding: EdgeInsets.only(bottom: 20),
            child: KeyBackupActions(key: ValueKey('dataKeyBackup')),
          ),
        ),
      _GroupSpec(
        text: tr('Transfer Settings to Another User Recipient npub or hex '
            'pubkey Send Transfers your nickname, avatar, and all '
            'preferences to the specified pubkey'),
        child: FormGroup(
          label: tr('Transfer Settings to Another User'),
          hint: tr('Transfers your nickname, avatar, and all preferences to '
              'the specified pubkey'),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(
                    child: FormInput(
                      controller: _transferPubkeyController,
                      hint: tr('Recipient npub or hex pubkey'),
                      onChanged: (_) {
                        if (_transferError != null) {
                          setState(() => _transferError = null);
                        }
                      },
                    ),
                  ),
                  const SizedBox(width: 8),
                  NymOutlineButton(
                    label: _transferSending ? tr('Sending…') : tr('Send'),
                    onPressed: _transferSending ? () {} : _sendTransfer,
                  ),
                ],
              ),
              if (_transferError != null) ...[
                const SizedBox(height: 6),
                Text(
                  _transferError!,
                  style: TextStyle(
                      color: context.nym.danger, fontSize: 11, height: 1.4),
                ),
              ],
            ],
          ),
        ),
      ),
      _GroupSpec(
        text: tr('Pending Settings Transfers Accept Reject {list}', {
          'list': transfers.isEmpty
              ? tr('No pending transfers')
              : transfers.map((t) => t.fromNym).join(' ')
        }),
        child: FormGroup(
          label: tr('Pending Settings Transfers'),
          child: _pendingTransfers(),
        ),
      ),
      _GroupSpec(
        text: [
          tr('Backup File'),
          tr('Export backup'),
          tr('Import backup'),
          backupHint(),
        ].join(' '),
        child: FormGroup(
          label: tr('Backup File'),
          hint: backupHint(),
          child: const BackupFileActions(key: ValueKey('dataBackupFile')),
        ),
      ),
      _GroupSpec(
        text: tr(
            'Clear Local Storage Cache {readout} Clears the on-device app '
            'cache (channel history, PMs, group chats, profiles, reactions). '
            'Preserves your login, settings, group memberships, and flair '
            'purchases.',
            {'readout': _cacheReadout ?? tr('Calculating…')}),
        child: FormGroup(
          hint: tr('Clears the on-device app cache (channel history, PMs, '
              'group chats, profiles, reactions). Preserves your login, '
              'settings, group memberships, and flair purchases.'),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // "Calculating…" until the async read resolves.
              Text(
                _cacheReadout ?? tr('Calculating…'),
                style: TextStyle(color: context.nym.textDim, fontSize: 12),
              ),
              const SizedBox(height: 8),
              Align(
                alignment: Alignment.centerLeft,
                child: NymOutlineButton(
                  label: tr('Clear Local Storage Cache'),
                  onPressed: _clearCache,
                ),
              ),
            ],
          ),
        ),
      ),
      _GroupSpec(
        text: tr('Reset Settings to Defaults Resets preferences (theme, '
            'layout, wallpaper, sound, favorited/hidden/blocked channels, '
            'blocked users, blocked keywords) to defaults. Preserves your '
            'login, group memberships, PM history, and flair purchases.'),
        child: FormGroup(
          hint: tr('Resets preferences (theme, layout, wallpaper, sound, '
              'favorited/hidden/blocked channels, blocked users, blocked '
              'keywords) to defaults. Preserves your login, group '
              'memberships, PM history, and flair purchases.'),
          child: Align(
            alignment: Alignment.centerLeft,
            child: NymOutlineButton(
              label: tr('Reset Settings to Defaults'),
              onPressed: _resetSettings,
            ),
          ),
        ),
      ),
      _GroupSpec(
        text: tr('Delete account data and wipe device Deletes your account: '
            'your keys, settings, messages and post-quantum recovery code on '
            'this device, and your account data on our servers, including '
            'your Nymbot credits and purchase records, for every identity '
            'saved here.'),
        child: FormGroup(
          hint: tr('Deletes your account: your keys, settings, messages and '
              'post-quantum recovery code on this device, and your account '
              'data on our servers, including your Nymbot credits and '
              'purchase records, for every identity saved here. Other '
              'devices signed in to them are wiped too. Posts already on '
              'public relays stay there. Any remaining Nymbot credits will be '
              'lost. This cannot be undone.'),
          child: Align(
            alignment: Alignment.centerLeft,
            child: NymOutlineButton(
              key: const ValueKey('deleteAccountBtn'),
              label: tr('Delete account data and wipe device'),
              danger: true,
              onPressed: _deleteAccount,
            ),
          ),
        ),
      ),
    ];
  }

  Future<void> _deleteAccount() async {
    final built = buildDeletePurge(ref);
    final purge = built.purge;
    final counts = await purge.plan();
    final pocket = await ref.read(ecashProvider).leaveLine();
    if (!mounted) return;
    final plan =
        DeleteAccountPlan(usable: counts.usable, blocked: counts.blocked);
    final ok = await showAppConfirm(
      context,
      deleteAccountConfirmText(plan,
          iOS: defaultTargetPlatform == TargetPlatform.iOS, pocket: pocket),
      title: tr('Delete account data and wipe device?'),
      okLabel: tr('Delete'),
      danger: true,
    );
    if (!ok || !mounted) return;
    startDeleteAccount(context, ref, purge: purge, signals: built.signals);
  }

  /// Shared list container: padded, bordered, max 200px tall, scrolling.
  Widget _listBox({required Widget child}) {
    final c = context.nym;
    return Container(
      width: double.infinity,
      constraints: const BoxConstraints(maxHeight: 200),
      decoration: BoxDecoration(
        color: c.isLight ? c.bg : Colors.white.withValues(alpha: 0.03),
        borderRadius: NymRadius.rsm,
        border: Border.all(color: c.glassBorder),
      ),
      clipBehavior: Clip.antiAlias,
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(10),
        child: child,
      ),
    );
  }

  Widget _emptyListBox(String text) {
    final c = context.nym;
    return _listBox(
      child: Text(
        text,
        style: TextStyle(color: c.textDim, fontSize: 12),
      ),
    );
  }

  /// Moderation list with a trailing remove button per row, or the empty placeholder.
  List<String> _favoriteChannels(Iterable<String> pinned) =>
      ['nymchat', ...pinned.where((k) => k != 'nymchat')];

  Widget _removableList({
    required Iterable<String> entries,
    required String emptyText,
    required String buttonLabel,
    required String Function(String entry) labelFor,
    TextSpan Function(String entry)? labelSpanFor,
    required void Function(String entry) onRemove,
    bool Function(String entry)? fixed,
    String fixedLabel = '',
  }) {
    final items = entries.toList();
    if (items.isEmpty) return _emptyListBox(emptyText);
    final c = context.nym;
    final large = MediaQuery.textScalerOf(context).scale(10) > 15;
    return _listBox(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          for (var i = 0; i < items.length; i++)
            Padding(
              padding: EdgeInsets.only(
                top: i == 0 ? 0 : 4,
                bottom: 4,
              ),
              child: _entryRow(
                large,
                labelSpanFor != null
                    ? Text.rich(
                        labelSpanFor(items[i]),
                        overflow: TextOverflow.ellipsis,
                      )
                    : Text(
                        labelFor(items[i]),
                        style: TextStyle(color: c.text, fontSize: 13),
                        overflow: TextOverflow.ellipsis,
                      ),
                fixed != null && fixed(items[i])
                    ? Text(
                        fixedLabel,
                        textAlign: TextAlign.end,
                        style: TextStyle(color: c.textDim, fontSize: 12),
                      )
                    : DangerButton(
                        label: buttonLabel,
                        onPressed: () => onRemove(items[i]),
                      ),
              ),
            ),
        ],
      ),
    );
  }

  Widget _entryRow(bool large, Widget label, Widget trailing) {
    if (large) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          label,
          const SizedBox(height: 4),
          Align(alignment: AlignmentDirectional.centerEnd, child: trailing),
        ],
      );
    }
    return Row(
      children: [
        Expanded(child: label),
        const SizedBox(width: 8),
        trailing,
      ],
    );
  }

  /// Inbound user-to-user transfers with sender, verified key, date and contents, plus Accept/Reject.
  Widget _pendingTransfers() {
    final transfers = ref.watch(visibleSettingsTransfersProvider);
    if (transfers.isEmpty) return _emptyListBox(tr('No pending transfers'));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final t in transfers) _transferRow(t),
      ],
    );
  }

  Widget _transferRow(UserSettingsTransfer t) {
    final c = context.nym;
    final controller = ref.read(nostrControllerProvider);
    // Keeps the PWA's leading-comma quirk when nickname is absent; preferences always render.
    final includes = StringBuffer(tr('Includes: '));
    if ((t.nickname ?? '').isNotEmpty) includes.write(tr('nickname'));
    if ((t.avatarUrl ?? '').isNotEmpty) includes.write(', ${tr('avatar')}');
    includes.write(', ${tr('preferences')}');
    final dimStyle = TextStyle(color: c.textDim, fontSize: 11);
    return Container(
      margin: const EdgeInsets.only(bottom: 6),
      padding: const EdgeInsets.all(8),
      decoration: BoxDecoration(
        color: c.isLight ? c.bg : Colors.white.withValues(alpha: 0.03),
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: c.glassBorder),
      ),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                NymLabel(
                  t.fromNym,
                  style: TextStyle(
                      color: c.text, fontSize: 13, fontWeight: FontWeight.w500),
                ),
                const SizedBox(height: 2),
                NymTooltip(
                  message: t.fromPubkey,
                  child: Text(
                    tr('Verified sender key: {key}',
                        {'key': abbreviateTransferKey(t.fromPubkey)}),
                    style: dimStyle,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                const SizedBox(height: 2),
                Text(formatTransferTimestamp(t.transferredAt), style: dimStyle),
                Text(includes.toString(), style: dimStyle),
              ],
            ),
          ),
          const SizedBox(width: 8),
          NymOutlineButton(
            label: tr('Accept'),
            onPressed: () =>
                unawaited(controller.acceptUserSettingsTransfer(t.eventId)),
          ),
          const SizedBox(width: 6),
          NymOutlineButton(
            label: tr('Reject'),
            danger: true,
            onPressed: () => controller.rejectUserSettingsTransfer(t.eventId),
          ),
        ],
      ),
    );
  }

  /// `base#suffix` for a pubkey, falling back to the abbreviated pubkey.
  String _nymLabelFor(String pubkey) {
    final user = ref.read(appStateProvider).users[pubkey];
    if (user != null && user.nym.isNotEmpty) return user.nym;
    return getNymFromPubkey('nym', pubkey);
  }
}

/// Section descriptor: a titled set of searchable form groups.
class _SectionSpec {
  _SectionSpec({
    required this.key,
    required this.title,
    required this.groups,
  });
  final String key;
  final String title;
  final List<_GroupSpec> groups;
}

/// One searchable form group; [text] is its full rendered text.
extension _MeshSettings on _SettingsScreenState {
  List<_GroupSpec> _mesh(Settings settings, SettingsController ctrl) {
    ref.watch(meshControllerProvider.select(
        (m) => (m.gatewayOn, m.coverOn, m.boxOn, m.wifiOn)));
    final mesh = ref.read(meshControllerProvider.notifier);
    _GroupSpec row(String id, String label, String? hint, bool value,
            ValueChanged<bool> onChanged) =>
        _GroupSpec(
          text: '$label ${hint ?? ''}',
          child: SettingsToggleRow(
            key: ValueKey('setting-$id'),
            switchKey: Key('${id}Switch'),
            label: label,
            hint: hint,
            value: value,
            onChanged: onChanged,
          ),
        );
    return [
      row(
          'meshEnabled',
          tr('Bluetooth mesh'),
          tr('Chat with people nearby, no internet needed'),
          settings.meshEnabled,
          ctrl.setMeshEnabled),
      row(
          'meshPrefer',
          tr('Send over Bluetooth first when the person is nearby'),
          null,
          settings.meshPrefer,
          ctrl.setMeshPrefer),
      row(
          'meshWifi',
          tr('Use Wi-Fi too'),
          tr('Links phones on the same Wi-Fi or hotspot by themselves. It reaches further and moves files faster.'),
          mesh.wifiOn,
          mesh.setWifi),
      row(
          'meshGateway',
          tr('Share my internet with the mesh'),
          tr('Delivers sealed messages for people nearby who are offline'),
          mesh.gatewayOn,
          mesh.setGateway),
      row(
          'meshCover',
          tr('Decoy traffic'),
          tr('Sends fake messages to Nymchat phones nearby and passes yours through them, so nobody listening can tell when you write. Uses more battery.'),
          mesh.coverOn,
          mesh.setCover),
      row(
          'meshBox',
          tr('Use this phone as a drop box'),
          tr('Leave an old phone plugged in where people pass by. It keeps sealed messages for up to 6 days instead of 3, and phones nearby see it as a drop box.'),
          mesh.boxOn,
          mesh.setBox),
    ];
  }
}

extension _ChatLockSettings on _SettingsScreenState {
  _GroupSpec _remotePanicGroup() {
    ref.watch(remotePanicRevisionProvider);
    final on = ref.read(keyValueStoreProvider).getBool(StorageKeys.remotePanic);
    return _toggleSpec(
      key: 'remotePanic',
      label: tr(RemotePanicStrings.label),
      hint: tr(RemotePanicStrings.hint),
      value: on,
      onChanged: _remotePanicPending ? null : (v) => _setRemotePanic(v),
    );
  }

  Future<void> _setRemotePanic(bool on) async {
    final kv = ref.read(keyValueStoreProvider);
    if (on == kv.getBool(StorageKeys.remotePanic)) return;
    if (on) {
      _markRemotePanicPending(true);
      bool ok;
      try {
        ok = await showAppConfirm(
          context,
          tr(RemotePanicStrings.confirm),
          title: tr(RemotePanicStrings.confirmTitle),
          okLabel: tr(RemotePanicStrings.confirmOk),
          cancelLabel: tr(RemotePanicStrings.confirmBackup),
          danger: true,
        );
      } finally {
        _markRemotePanicPending(false);
      }
      if (!mounted) return;
      if (!ok) {
        ref.read(remotePanicRevisionProvider.notifier).state++;
        _openNymDetails();
        return;
      }
    }
    await kv.setBool(StorageKeys.remotePanic, on);
    ref.read(settingsProvider.notifier).notePrefChanged('remotePanic');
    if (!mounted) return;
    ref.read(remotePanicRevisionProvider.notifier).state++;
  }

  List<_GroupSpec> _chatLockGroups() {
    ref.watch(chatLockRevisionProvider);
    final lock = ref.read(chatLockProvider);
    final platform = chatLockPlatform();
    final screenHint = tr(screenSecurityHint(platform));
    final incog = incognitoSupport(platform);
    final incogHint = tr(incog.hint);
    return [
      _GroupSpec(
        text: '${tr(ChatLockStrings.settingsTitle)} '
            '${tr(ChatLockStrings.settingsButton)} '
            '${tr(ChatLockStrings.settingsHint)}',
        child: FormGroup(
          label: tr(ChatLockStrings.settingsTitle),
          hint: tr(ChatLockStrings.settingsHint),
          child: NymOutlineButton(
            key: const Key('chatLockSettingsButton'),
            label: tr(ChatLockStrings.settingsButton),
            onPressed: () => ChatLockSettingsModal.open(context),
          ),
        ),
      ),
      _toggleSpec(
        key: 'hidePreviews',
        label: tr('Hide Previews'),
        hint: tr(kHidePreviewsHint),
        value: ref.watch(settingsProvider.select((s) => s.hidePreviews)),
        onChanged: (v) =>
            ref.read(settingsProvider.notifier).setHidePreviews(v),
      ),
      _toggleSpec(
        key: 'keepCallHistory',
        label: tr('Keep call history'),
        hint: tr(kKeepCallHistoryHint),
        value: () {
          ref.watch(callHistoryProvider);
          return ref.read(callHistoryProvider.notifier).keep;
        }(),
        onChanged: _keepCallHistoryAsking ? null : _onKeepCallHistoryFlip,
      ),
      _toggleSpec(
        key: 'rememberSearches',
        label: tr(kSearchHistoryStrings['settingLabel']!),
        hint: tr(kSearchHistoryStrings['settingHint']!),
        value: () {
          ref.watch(searchHistoryProvider);
          return ref.read(searchHistoryProvider.notifier).remember;
        }(),
        onChanged: (v) => unawaited(
            ref.read(searchHistoryProvider.notifier).setRemember(v)),
      ),
      _toggleSpec(
        key: 'screenSecurity',
        label: tr(ChatLockStrings.screenSecurity),
        hint: screenHint,
        value: lock.screenSecurity,
        onChanged: (v) => lock.screenSecurity = v,
      ),
      _toggleSpec(
        key: 'incognitoKeyboard',
        label: tr(ChatLockStrings.incognitoKeyboard),
        hint: incogHint,
        value: incog.available && lock.incognitoKeyboard,
        tooltip: incogHint,
        onChanged: incog.available ? (v) => lock.incognitoKeyboard = v : null,
      ),
      _toggleSpec(
        key: 'fallbackNotice',
        label: tr(kFallbackNoticeLabel),
        hint: tr(kFallbackNoticeHint),
        value: ref.watch(fallbackNoticeProvider),
        onChanged: (v) =>
            unawaited(ref.read(fallbackNoticeProvider.notifier).setEnabled(v)),
      ),
    ];
  }
}

const String kCachePMsOffTitle = 'Stop caching PMs & group chats?';
const String kCachePMsOffBody =
    'This clears the PMs and group chats cached on this device. They load '
    'from the network again instead of appearing instantly at launch.';
const String kCachePMsOffOk = 'Turn off';

const String kKeepCallHistoryOffTitle = 'Turn off call history?';
const String kKeepCallHistoryOffBody =
    'This deletes your list of recent calls on this device and on your other '
    "devices signed in with this identity, and new calls aren't kept. This "
    "can't be undone.";

const String kWallpaperReplaceTitle = 'Replace your uploaded wallpaper?';
const String kWallpaperReplaceBody =
    'Your uploaded image is removed from Nymchat on this device and on your '
    'other devices. To use it again, upload it again.';
const String kWallpaperReplaceOk = 'Replace';

const String kResetColumnsTitle = 'Reset columns to defaults?';
const String kResetColumnsBody =
    'The columns you added and their order are removed on this device and on '
    'your other devices.';
const String kResetColumnsOk = 'Reset';

const String kSpamFilterHint =
    'Hides incoming messages that look like spam, starting with posts from known spam clients. Your own messages are never filtered.';

const String kSpamFilterAggressiveHint =
    'Also hides messages that are one unbroken run of more than 100 letters and digits. Turn it off if real messages go missing. Needs the spam filter on.';

const String kFirstMsgFilterHint =
    'Hides the first public message from a new sender using another app, such as bitchat, until they send a second one, then shows both. Nymchat users, friends and people you PM show right away.';

class _GroupSpec {
  const _GroupSpec({required this.text, required this.child});
  final String text;
  final Widget child;
}

_GroupSpec _toggleSpec({
  required String key,
  required String label,
  String? hint,
  required bool value,
  required ValueChanged<bool>? onChanged,
  String? tooltip,
}) =>
    _GroupSpec(
      text: hint == null ? label : '$label $hint',
      child: SettingsToggleRow(
        key: ValueKey('setting-$key'),
        label: label,
        hint: hint,
        value: value,
        tooltip: tooltip,
        onChanged: onChanged,
      ),
    );

/// Persisted section collapse layout key.
const String _kSettingsSectionsCollapsedKey = 'nym_settings_sections_collapsed';
const String _kSettingsSectionsSplitKey = 'nym_settings_sections_split';

const Map<String, String> kSettingsAnchors = {
  'timestampSelect': 'appearance',
  'timeFormatGroup': 'appearance',
  'dateFormatGroup': 'appearance',
  'nickStyleSelect': 'privacy',
  'autoEphemeralSettingGroup': 'privacy',
  'acceptPMsSelect': 'pms',
  'acceptCallsSelect': 'pms',
  'dmForwardSecrecySelect': 'pms',
  'dmTTLGroup': 'pms',
  'readReceiptsSelect': 'pms',
  'typingIndicatorsSelect': 'pms',
  'showStatusSelect': 'pms',
  'spamFilterSelect': 'safety',
  'spamFilterAggressiveSelect': 'safety',
  'appVerifiedSelect': 'safety',
  'blurImagesSelect': 'safety',
  'keywordList': 'safety',
  'filterPackList': 'safety',
  'blockedList': 'safety',
  'friendsList': 'safety',
  'cachePMsSelect': 'data',
  'pinnedLandingChannelSearch': 'channels',
};

String? settingsSectionForAnchor(String? anchor) {
  if (anchor == null || anchor.isEmpty) return null;
  const keys = {
    'appearance',
    'privacy',
    'pms',
    'safety',
    'messaging',
    'channels',
    'mesh',
    'mobile',
    'data',
  };
  if (keys.contains(anchor)) return anchor;
  return kSettingsAnchors[anchor] ??
      kSettingsAnchors[anchor.replaceFirst(RegExp(r'Toggle$'), 'Select')];
}

/// Theme options in order.
List<({NymThemeKey value, String label})> _themeOptions() => [
      (value: NymThemeKey.bitchat, label: tr('Bitchat (Multicolor)')),
      (value: NymThemeKey.matrix, label: tr('Matrix Green')),
      (value: NymThemeKey.amber, label: tr('Amber Terminal')),
      (value: NymThemeKey.cyber, label: tr('Cyberpunk')),
      (value: NymThemeKey.hacker, label: tr('Hacker Blue')),
      (value: NymThemeKey.ghost, label: tr('Ghost (B&W)')),
    ];

/// 3-column grid of the built-in patterns plus Upload, selection ringed.
class _WallpaperPicker extends StatelessWidget {
  const _WallpaperPicker({
    required this.value,
    required this.onChanged,
    required this.onUploadCustom,
    this.customThumbPath,
    this.uploading = false,
  });
  final String value;
  final ValueChanged<String> onChanged;

  /// The Upload tile runs this instead of `onChanged('custom')`.
  final Future<void> Function() onUploadCustom;

  /// Custom wallpaper thumbnail on the Upload tile, or null for the glyph.
  final String? customThumbPath;

  /// Upload in progress.
  final bool uploading;

  List<({String id, String label})> get _options => [
        (id: 'none', label: tr('None')),
        (id: 'geometric', label: tr('Geometric')),
        (id: 'circuit', label: tr('Circuit')),
        (id: 'dots', label: tr('Dots')),
        (id: 'waves', label: tr('Waves')),
        (id: 'topography', label: tr('Topography')),
        (id: 'hexagons', label: tr('Hexagons')),
        (id: 'diamonds', label: tr('Diamonds')),
        (id: 'custom', label: tr('Upload')),
      ];

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    // Plain rows rather than GridView, since tile heights vary.
    return Column(
      children: [
        for (var row = 0; row < _options.length; row += 3) ...[
          if (row > 0) const SizedBox(height: 10),
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              for (var i = row; i < row + 3 && i < _options.length; i++) ...[
                if (i > row) const SizedBox(width: 10),
                Expanded(child: _option(c, _options[i])),
              ],
            ],
          ),
        ],
      ],
    );
  }

  /// Wallpaper tile with an always-2px border so selecting never shifts content.
  Widget _option(NymColors c, ({String id, String label}) o) {
    final selected = o.id == value;
    return GestureDetector(
      onTap: o.id == 'custom' ? onUploadCustom : () => onChanged(o.id),
      child: Container(
        padding: const EdgeInsets.all(6),
        decoration: BoxDecoration(
          color: selected ? c.primaryA(0.1) : null,
          borderRadius: NymRadius.rsm,
          border: Border.all(
            color: selected ? c.primary : Colors.transparent,
            width: 2,
          ),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            AspectRatio(
              aspectRatio: 16 / 10,
              child: Container(
                decoration: BoxDecoration(
                  // Light previews use a white background.
                  color: c.isLight
                      ? Colors.white
                      : Colors.black.withValues(alpha: 0.3),
                  borderRadius: NymRadius.rxs,
                  border: Border.all(
                    color: c.isLight ? const Color(0x1F000000) : c.glassBorder,
                  ),
                ),
                alignment: Alignment.center,
                // Pattern tiles use the live wallpaper painter at thumbnail scale.
                child: o.id == 'none'
                    ? NymSvgIcon(NymIcons.close, size: 20, color: c.textDim)
                    : o.id == 'custom'
                        ? _customTile(c)
                        : ClipRRect(
                            borderRadius: NymRadius.rxs,
                            child: CustomPaint(
                              size: Size.infinite,
                              painter: WallpaperPatternPainter(
                                type: o.id,
                                primary: c.primary,
                                isLight: c.isLight,
                                preview: true,
                              ),
                            ),
                          ),
              ),
            ),
            const SizedBox(height: 6),
            Text(
              o.label,
              textAlign: TextAlign.center,
              style: TextStyle(
                color: selected ? c.primary : c.textDim,
                fontSize: 11,
              ),
            ),
          ],
        ),
      ),
    );
  }

  /// Upload tile: "Uploading...", the current custom thumbnail, or the glyph.
  Widget _customTile(NymColors c) {
    if (uploading) {
      return Text(
        tr('Uploading...'),
        style: TextStyle(color: c.textDim, fontSize: 10),
      );
    }
    final path = customThumbPath;
    if (path != null && path.isNotEmpty) {
      // Older installs may hold a local file path instead of a URL.
      final isRemote =
          path.startsWith('http://') || path.startsWith('https://');
      if (isRemote || File(path).existsSync()) {
        final src = proxiedAvatarUrl(path) ?? path;
        return ClipRRect(
          borderRadius: NymRadius.rxs,
          child: SizedBox.expand(
            child: isRemote
                // Proxied like every other remote image.
                ? Image(
                    image: noAvifNetworkImage(src,
                        headers: InlineNetworkImage.imageHeadersFor(src)),
                    fit: BoxFit.cover,
                    errorBuilder: (_, _, _) =>
                        NymSvgIcon(NymIcons.upload, size: 20, color: c.textDim),
                  )
                : Image.file(File(path), fit: BoxFit.cover),
          ),
        );
      }
    }
    return NymSvgIcon(NymIcons.upload, size: 20, color: c.textDim);
  }
}

/// Selectable preview card for the view and layout pickers.
class _PreviewCard extends StatelessWidget {
  const _PreviewCard({
    required this.selected,
    required this.label,
    required this.preview,
    required this.onTap,
  });

  final bool selected;
  final String label;
  final Widget preview;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return Expanded(
      child: GestureDetector(
        onTap: onTap,
        child: AnimatedContainer(
          duration: NymThemeSwap.motion(context, NymMotion.transition),
          curve: NymMotion.curve,
          padding: const EdgeInsets.all(8),
          decoration: BoxDecoration(
            borderRadius: NymRadius.rsm,
            border: Border.all(
              color: selected ? c.primary : c.glassBorder,
              width: 2,
            ),
            boxShadow: selected
                ? [BoxShadow(color: c.primaryA(0.25), blurRadius: 12)]
                : null,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              preview,
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Text(
                  label,
                  textAlign: TextAlign.center,
                  style: TextStyle(
                    color: selected ? c.primary : c.textDim,
                    fontSize: 11,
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

/// Faux column in the view preview; `bars` are full (true) or 60% width.
class _VpCol extends StatelessWidget {
  const _VpCol({required this.bars});
  final List<bool> bars;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return Container(
      padding: const EdgeInsets.all(5),
      decoration: BoxDecoration(
        color: c.bgTertiary,
        borderRadius: BorderRadius.circular(4),
        border: Border.all(color: c.glassBorder),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          for (var i = 0; i < bars.length; i++) ...[
            if (i > 0) const SizedBox(height: 4),
            FractionallySizedBox(
              alignment: Alignment.centerLeft,
              widthFactor: bars[i] ? 1.0 : 0.6,
              child: Container(
                height: 5,
                decoration: BoxDecoration(
                  color: c.textDim.withValues(alpha: 0.5),
                  borderRadius: BorderRadius.circular(3),
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// Single vs columns picker with miniature previews.
class _ViewPicker extends StatelessWidget {
  const _ViewPicker({required this.value, required this.onChanged});
  final String value;
  final ValueChanged<String> onChanged;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;

    Widget previewBox(
        bool selected, MainAxisAlignment align, List<Widget> cols) {
      return Container(
        constraints: const BoxConstraints(minHeight: 90),
        width: double.infinity,
        padding: const EdgeInsets.all(8),
        decoration: BoxDecoration(
          color: selected
              ? c.primaryA(c.isLight ? 0.12 : 0.08)
              : Colors.black.withValues(alpha: c.isLight ? 0.06 : 0.3),
          borderRadius: NymRadius.rxs,
        ),
        child: Row(
          mainAxisAlignment: align,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: cols,
        ),
      );
    }

    final singleSel = value == 'single';
    final columnsSel = value == 'columns';
    // Equal-height cards.
    return IntrinsicHeight(
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _PreviewCard(
            selected: singleSel,
            label: tr('Single Chat (Default)'),
            onTap: () => onChanged('single'),
            // Flex 1:3:1 spacers make a centered 60% column.
            preview: previewBox(singleSel, MainAxisAlignment.center, const [
              Spacer(),
              Expanded(
                  flex: 3, child: _VpCol(bars: [true, false, true, false])),
              Spacer(),
            ]),
          ),
          const SizedBox(width: 12),
          _PreviewCard(
            selected: columnsSel,
            label: tr('Column View'),
            onTap: () => onChanged('columns'),
            preview: previewBox(columnsSel, MainAxisAlignment.start, const [
              Expanded(child: _VpCol(bars: [true, false])),
              SizedBox(width: 4),
              Expanded(child: _VpCol(bars: [false, true])),
              SizedBox(width: 4),
              Expanded(child: _VpCol(bars: [true])),
            ]),
          ),
        ],
      ),
    );
  }
}

/// Bubbles vs IRC picker with 3-line mock chats.
class _LayoutPicker extends StatelessWidget {
  const _LayoutPicker({required this.value, required this.onChanged});
  final String value;
  final ValueChanged<String> onChanged;

  // The mock preview messages.
  static const _rows = <({String nick, String suffix, String msg, bool self})>[
    (nick: 'alice', suffix: '#e45f', msg: 'hey there!', self: false),
    (nick: 'you', suffix: '#6si9', msg: 'hello!', self: true),
    (nick: 'bob', suffix: '#2t5g', msg: "what's up?", self: false),
  ];

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final bubblesSel = value == 'bubbles';
    final ircSel = value == 'irc';
    // Equal-height cards.
    return IntrinsicHeight(
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _PreviewCard(
            selected: bubblesSel,
            label: tr('Bubbles (Default)'),
            onTap: () => onChanged('bubbles'),
            preview: _layoutPreviewBox(context, c, bubbles: true),
          ),
          const SizedBox(width: 12),
          _PreviewCard(
            selected: ircSel,
            label: tr('IRC Style'),
            onTap: () => onChanged('irc'),
            preview: _layoutPreviewBox(context, c, bubbles: false),
          ),
        ],
      ),
    );
  }

  Widget _layoutPreviewBox(BuildContext context, NymColors c,
      {required bool bubbles}) {
    return Container(
      constraints: const BoxConstraints(minHeight: 72),
      width: double.infinity,
      padding: bubbles
          ? const EdgeInsets.symmetric(horizontal: 4, vertical: 6)
          : const EdgeInsets.all(8),
      decoration: BoxDecoration(
        color: Colors.black.withValues(alpha: c.isLight ? 0.06 : 0.3),
        borderRadius: NymRadius.rxs,
      ),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (var i = 0; i < _rows.length; i++) ...[
            if (i > 0) SizedBox(height: bubbles ? 4 : 3),
            bubbles ? _bubble(c, _rows[i]) : _ircLine(context, c, _rows[i]),
          ],
        ],
      ),
    );
  }

  /// Mini chat bubble: others left, self right.
  Widget _bubble(
      NymColors c, ({String nick, String suffix, String msg, bool self}) r) {
    final bubble = Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
      decoration: BoxDecoration(
        // Light mode flips both bubble fills.
        color: r.self
            ? c.primaryA(c.isLight ? 0.15 : 0.2)
            : (c.isLight
                ? const Color(0x12000000)
                : Colors.white.withValues(alpha: 0.14)),
        // Radius 8 with the inner top corner squared.
        borderRadius: BorderRadius.only(
          topLeft: Radius.circular(r.self ? 8 : 2),
          topRight: Radius.circular(r.self ? 2 : 8),
          bottomLeft: const Radius.circular(8),
          bottomRight: const Radius.circular(8),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          NymLabel(
            r.nick,
            suffix: r.suffix,
            style: TextStyle(
              color: c.secondary,
              fontSize: 7,
              fontWeight: FontWeight.w600,
              height: 1.0,
            ),
          ),
          const SizedBox(height: 1),
          Text(
            r.msg,
            style: TextStyle(color: c.text, fontSize: 8, height: 1.3),
          ),
        ],
      ),
    );
    // Max 80% width, left for others, right for self.
    return FractionallySizedBox(
      widthFactor: 0.8,
      alignment: r.self ? Alignment.centerRight : Alignment.centerLeft,
      child: Align(
        alignment: r.self ? Alignment.centerRight : Alignment.centerLeft,
        child: bubble,
      ),
    );
  }

  /// IRC preview line `<nick#suffix> msg`.
  Widget _ircLine(BuildContext context,
      NymColors c, ({String nick, String suffix, String msg, bool self}) r) {
    final nickColor = r.self ? c.primary : c.secondary;
    return Text.rich(
      TextSpan(
        children: [
          TextSpan(
            text: '<${r.nick}',
            style: TextStyle(color: nickColor, fontWeight: FontWeight.w600),
          ),
          TextSpan(
            text: r.suffix,
            style: nymSuffixStyle(
                TextStyle(
                  color: nickColor,
                  fontWeight: FontWeight.w600,
                  fontFamily: kMonoFont,
                  fontSize: 9,
                  height: 1.4,
                ),
                contrast: context.highContrast),
          ),
          TextSpan(
            text: '> ',
            style: TextStyle(color: nickColor, fontWeight: FontWeight.w600),
          ),
          TextSpan(text: r.msg, style: TextStyle(color: c.text)),
        ],
      ),
      maxLines: 1,
      overflow: TextOverflow.clip,
      softWrap: false,
      style: TextStyle(
        fontFamily: kMonoFont,
        fontSize: 9,
        height: 1.4,
      ),
    );
  }
}

/// Text-size slider row with value badge and Reset.
class _TextSizeRow extends StatelessWidget {
  const _TextSizeRow({
    required this.value,
    required this.onChanged,
    required this.onChangeEnd,
    required this.onReset,
  });

  final double value;
  final ValueChanged<double> onChanged;
  final ValueChanged<double> onChangeEnd;
  final VoidCallback onReset;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final slider = <Widget>[
        Text('A', style: TextStyle(color: c.textDim, fontSize: 12)),
        Expanded(
          child: SliderTheme(
            // Uniform 4px track, 16px primary thumb.
            data: SliderThemeData(
              activeTrackColor: c.glassBorder,
              inactiveTrackColor: c.glassBorder,
              thumbColor: c.primary,
              overlayColor: c.primaryA(0.2),
              trackHeight: 4,
              thumbShape: const RoundSliderThumbShape(enabledThumbRadius: 8),
            ),
            child: Slider(
              value: value.clamp(NymTextSize.min, NymTextSize.max),
              min: NymTextSize.min,
              max: NymTextSize.max,
              divisions: (NymTextSize.max - NymTextSize.min).round(),
              onChanged: onChanged,
              onChangeEnd: onChangeEnd,
            ),
          ),
        ),
        Text('A', style: TextStyle(color: c.textDim, fontSize: 20)),
    ];
    final tail = <Widget>[
        Container(
          constraints: const BoxConstraints(minWidth: 32),
          alignment: Alignment.center,
          child: Text(
            '${value.round()}px',
            style: TextStyle(color: c.textDim, fontSize: 12),
          ),
        ),
        const SizedBox(width: 8),
        NymOutlineButton(
            label: tr('Reset'), onPressed: onReset, uppercase: false),
    ];
    if (MediaQuery.textScalerOf(context).scale(10) > 15) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(children: slider),
          Row(mainAxisAlignment: MainAxisAlignment.end, children: tail),
        ],
      );
    }
    return Row(
      children: [...slider, const SizedBox(width: 8), ...tail],
    );
  }
}

/// Notification-sound options in order.
List<({String value, String label})> notificationSoundOptions() => [
      (value: 'beep', label: tr('Classic Beep')),
      (value: 'low', label: tr('Low Tone')),
      (value: 'high', label: tr('High Ping')),
      (value: 'uhoh', label: tr('ICQ Uh-Oh')),
      (value: 'msnding', label: tr('MSN Alert')),
      (value: 'nudge', label: tr('MSN Nudge')),
      (value: 'nokia', label: tr('Nokia SMS')),
      (value: 'nokiatune', label: tr('Nokia Tune')),
      (value: 'dialup', label: tr('Dial-Up Modem')),
      (value: 'coin', label: tr('Mario Coin')),
      (value: 'oneup', label: tr('Mario 1-Up')),
      (value: 'powerup', label: tr('Mario Power-Up')),
      (value: 'secret', label: tr('Zelda Secret')),
      (value: 'gameboy', label: tr('Game Boy Boot')),
      (value: 'tetris', label: tr('Tetris')),
      (value: 'pokeheal', label: tr('Pokémon Heal')),
      (value: 'chirp', label: tr('Communicator Chirp')),
      (value: 'f1', label: tr('F1 Radio')),
      (value: 'none', label: tr('Silent')),
    ];

/// Opens the full language chooser, since the list is too long for a dropdown.
class _LanguageSelectRow extends StatelessWidget {
  const _LanguageSelectRow(
      {super.key, required this.currentName, required this.onTap});

  final String currentName;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return InkWell(
      onTap: onTap,
      borderRadius: NymRadius.rsm,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
        decoration: BoxDecoration(
          color: c.bgTertiary,
          borderRadius: NymRadius.rsm,
          border: Border.all(color: c.glassBorder),
        ),
        child: Row(
          children: [
            Expanded(
              child: Text(
                currentName,
                style: TextStyle(color: c.text, fontSize: 14),
              ),
            ),
            Icon(Icons.keyboard_arrow_down, size: 20, color: c.textDim),
          ],
        ),
      ),
    );
  }
}

/// Expandable, copyable dump of the live post-quantum terms.
class _PqDiagnostics extends ConsumerStatefulWidget {
  const _PqDiagnostics();

  @override
  ConsumerState<_PqDiagnostics> createState() => _PqDiagnosticsState();
}

class _PqDiagnosticsState extends ConsumerState<_PqDiagnostics> {
  String? _text;

  void _refresh() => setState(
      () => _text = ref.read(nostrControllerProvider).pqDiagnosticsText());

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final text = _text;
    return Theme(
      data: Theme.of(context).copyWith(dividerColor: Colors.transparent),
      child: Material(
        type: MaterialType.transparency,
        child: ExpansionTile(
        tilePadding: EdgeInsets.zero,
        childrenPadding: EdgeInsets.zero,
        title: Text(tr('Post-quantum diagnostics'),
            style: TextStyle(color: c.textDim, fontSize: 12)),
        onExpansionChanged: (open) {
          if (open) _refresh();
        },
        children: [
          Container(
            width: double.infinity,
            constraints: const BoxConstraints(maxHeight: 260),
            padding: const EdgeInsets.all(8),
            decoration: BoxDecoration(
              color: Colors.white.withValues(alpha: 0.04),
              borderRadius: BorderRadius.circular(6),
            ),
            child: SingleChildScrollView(
              child: SelectableText(
                text ?? '',
                style: TextStyle(
                    color: c.textDim, fontSize: 11, fontFamily: 'monospace'),
              ),
            ),
          ),
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton(
              onPressed: text == null || text.isEmpty
                  ? null
                  : () => Clipboard.setData(ClipboardData(text: text)),
              child: Text(tr('Copy')),
            ),
          ),
        ],
      ),
      ),
    );
  }
}

const String kLargeTargetsHint =
    'Bigger buttons, menu rows and fields for easier tapping.';
const String kHighContrastHint = 'Stronger colors for small and dim text.';
