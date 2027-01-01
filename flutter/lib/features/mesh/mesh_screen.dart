import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../core/utils/nym_utils.dart';
import '../../services/mesh/mesh_peer.dart';
import '../../services/mesh/transport/mesh_transport.dart';
import '../../state/app_state.dart';
import '../../state/settings_provider.dart';
import '../../widgets/chat/chat_pane.dart' show NymPageAction, NymPageHeader;
import '../../widgets/common/keyboard_dismiss.dart';
import '../../widgets/common/list_empty_note.dart';
import '../../widgets/common/nym_avatar.dart';
import '../../widgets/common/nym_field.dart';
import '../../widgets/common/nym_label.dart';
import '../../widgets/common/nym_switch.dart';
import '../../widgets/common/nym_tooltip.dart';
import '../../widgets/nym_icons.dart';
import '../../widgets/sidebar/channel_list_item.dart' show SidebarChannelTile;
import '../../widgets/sidebar/sidebar_chrome.dart';
import '../../widgets/sidebar/sidebar.dart' show SidebarMoreRow;
import '../../widgets/sidebar/sidebar_row_gestures.dart';
import '../../widgets/sidebar/unread_pill.dart';
import '../chat_lock/chat_lock_providers.dart';
import '../i18n/i18n.dart';
import '../identity/modal_chrome.dart';
import '../settings/settings_screen.dart';
import '../sidebar/public_stream.dart' show PsButton;
import 'ghost_mode.dart';
import 'ghost_mode_button.dart';
import 'mesh_bridge.dart' show kMeshNearbyChannel, meshStablePubkeyForPeerId;
import 'mesh_channel.dart' show meshGroupNames;
import 'mesh_controller.dart';
import 'mesh_diagnostics.dart';
import 'mesh_map.dart';
import 'mesh_offline_ui.dart';
import 'mesh_sheets.dart';

String meshStatusSubtitle(MeshUiState mesh,
    {required bool enabled, required bool ghost}) {
  String base;
  if (!enabled) {
    base = tr('Off');
  } else if (mesh.error != null) {
    base = tr('Mesh error');
  } else if (mesh.availability == MeshTransportAvailability.unsupported) {
    base = tr('Not supported on this device');
  } else if (mesh.availability == MeshTransportAvailability.unauthorized) {
    base = tr('Bluetooth permission needed');
  } else if (mesh.availability == MeshTransportAvailability.poweredOff) {
    base = tr('Bluetooth is off');
  } else if (!mesh.running) {
    base = tr('Starting…');
  } else if (mesh.peers.isEmpty) {
    base = tr('Searching · no peers yet');
  } else {
    final n = mesh.peers.length;
    final l = mesh.linkCount;
    base = [
      n == 1 ? tr('1 peer') : tr('{count} peers', {'count': n}),
      if (l > 0) l == 1 ? tr('1 link') : tr('{count} links', {'count': l}),
    ].join(' · ');
  }
  if (enabled && ghost) return '$base · ${tr('Ghost Mode')}';
  return base;
}

String meshPeerLine(MeshPeer peer, MeshPingState? ping) {
  if (ping != null) {
    if (ping.isWaiting) return tr('Pinging…');
    if (ping.lost) return tr('No reply to ping');
    final ms = ping.roundTripMs ?? 0;
    final hops = ping.hops;
    if (hops == null) return tr('{ms} ms', {'ms': ms});
    if (hops == 1) return tr('1 hop · {ms} ms', {'ms': ms});
    return tr('{hops} hops · {ms} ms', {'hops': hops, 'ms': ms});
  }
  return [
    peer.isBox
        ? tr('Drop box')
        : peer.isVerified
            ? tr('Verified')
            : tr('Not verified yet'),
    if (peer.isDirectLink || peer.hops == 1)
      tr('direct')
    else if (peer.hops > 1)
      tr('{hops} hops away', {'hops': peer.hops}),
    if (peer.hasInternet) tr('has internet'),
  ].join(' · ');
}

String _sanitizeGroupName(String raw) {
  final lower = raw.trim().toLowerCase().replaceAll(RegExp(r'^#+'), '');
  final cleaned = lower.replaceAll(RegExp(r'[^\p{L}\p{N}]', unicode: true), '');
  return cleaned.length > 40 ? cleaned.substring(0, 40) : cleaned;
}

Future<void> promptMeshGroupPassword(
    BuildContext context, WidgetRef ref, String group) async {
  final result = await showMeshSheet<(String, String)>(
      context, (_) => _JoinSheet(initialName: group));
  if (result == null || !context.mounted) return;
  final name = _sanitizeGroupName(result.$1);
  if (name.isEmpty) return;
  await ref
      .read(meshControllerProvider.notifier)
      .joinChannel(name, password: result.$2);
}

class MeshScreen extends ConsumerStatefulWidget {
  const MeshScreen({super.key, this.onOpenSidebar, this.onBackToList});

  final VoidCallback? onOpenSidebar;
  final VoidCallback? onBackToList;

  @override
  ConsumerState<MeshScreen> createState() => _MeshScreenState();
}

class _MeshScreenState extends ConsumerState<MeshScreen> {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) hideKeyboard(context);
    });
  }

  void _close() {
    ref.read(meshScreenOpenProvider.notifier).state = false;
  }

  Future<void> _promptJoinMeshGroup() async {
    final result = await showMeshSheet<(String, String)>(
        context, (_) => const _JoinSheet());
    if (result == null || !mounted) return;
    final name = _sanitizeGroupName(result.$1);
    if (name.isEmpty) return;
    await ref
        .read(meshControllerProvider.notifier)
        .joinChannel(name, password: result.$2);
    if (!mounted) return;
    ref.read(appStateProvider.notifier).switchChannel(name);
    _close();
  }

  void _openGroup(String name) {
    ref.read(appStateProvider.notifier).switchChannel(name);
    _close();
  }

  void _openPeer(MeshPeer peer) {
    final linked = peer.nostrLinkVerified &&
        peer.nostrPubkey != null &&
        peer.nostrPubkey!.length == 64;
    final pubkey =
        ref.read(meshControllerProvider.notifier).bridge?.openPeerDm(peer) ??
            (linked ? peer.nostrPubkey!.toLowerCase() : null);
    if (pubkey == null) return;
    if (linked) {
      ref
          .read(appStateProvider.notifier)
          .ensurePMConversation(pubkey, nym: peer.displayName);
    }
    ref.read(appStateProvider.notifier).switchView(ChatView.pm(pubkey));
    _close();
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final enabled = ref.watch(settingsProvider.select((s) => s.meshEnabled));
    final ghost = ref.watch(ghostModeProvider.select((s) => s.enabled));
    final subtitle = ref.watch(meshControllerProvider.select(
        (m) => meshStatusSubtitle(m, enabled: enabled, ghost: ghost)));
    final page = Material(
      color: c.bg,
      child: Column(
        children: [
          NymPageHeader(
            tile: NymSvgIcon(NymIcons.bluetooth, size: 18, color: c.primary),
            title: tr('Bluetooth mesh'),
            subtitle: subtitle,
            onBack: _close,
            onBackToList: widget.onBackToList,
            onOpenSidebar: widget.onOpenSidebar,
            kind: 'mesh',
            actions: [
              NymPageAction(
                id: 'ghost',
                key: const ValueKey('meshGhost'),
                svg: NymIcons.ghost,
                tooltip: ghost ? tr('Ghost Mode on') : tr('Ghost Mode off'),
                active: ghost,
                disabled: !enabled,
                onTap: () => toggleGhostMode(context, ref),
              ),
            ],
          ),
          Expanded(
            child: Consumer(builder: (context, ref, _) {
              final mesh = ref.watch(meshControllerProvider);
              return _MeshBody(
                mesh: mesh,
                enabled: enabled,
                onOpenMeshChannel: () {
                  ref
                      .read(appStateProvider.notifier)
                      .switchChannel(kMeshNearbyChannel);
                  _close();
                },
                onOpenGroup: _openGroup,
                onJoin: _promptJoinMeshGroup,
                onOpenPeer: _openPeer,
              );
            }),
          ),
          Consumer(builder: (context, ref, _) {
            ref.watch(contentFilterRevisionProvider);
            final mesh = ref.watch(meshControllerProvider);
            final app = ref.read(appStateProvider);
            return _MeshDiagnostics(
              mesh: mesh,
              peers: [
                for (final p in mesh.peers)
                  if (!meshPeerHidden(app, p)) p
              ],
            );
          }),
        ],
      ),
    );
    return NotificationListener<ScrollUpdateNotification>(
      onNotification: (n) {
        hideKeyboardOnDrag(context, n);
        return false;
      },
      child: page,
    );
  }
}

const int _kListFirst = 5;
const int _kListStep = 20;

class _MeshBody extends ConsumerStatefulWidget {
  const _MeshBody({
    required this.mesh,
    required this.enabled,
    required this.onOpenMeshChannel,
    required this.onOpenGroup,
    required this.onJoin,
    required this.onOpenPeer,
  });

  final MeshUiState mesh;
  final bool enabled;
  final VoidCallback onOpenMeshChannel;
  final ValueChanged<String> onOpenGroup;
  final VoidCallback onJoin;
  final ValueChanged<MeshPeer> onOpenPeer;

  @override
  ConsumerState<_MeshBody> createState() => _MeshBodyState();
}

class _MeshBodyState extends ConsumerState<_MeshBody> {
  final Map<String, int> _shown = {};
  final Map<String, FocusNode> _focus = {};

  FocusNode _node(String id) => _focus[id] ??= FocusNode();

  @override
  void dispose() {
    for (final n in _focus.values) {
      n.dispose();
    }
    super.dispose();
  }

  static String? _linkedKey(MeshPeer p) {
    final pk = p.nostrPubkey;
    return p.nostrLinkVerified && pk != null && pk.length == 64
        ? pk.toLowerCase()
        : null;
  }

  int _visible(String kind, int total) =>
      math.min(math.max(_kListFirst, _shown[kind] ?? 0), total);

  Widget? _more(String kind, int total) {
    if (total <= _kListFirst) return null;
    final shown = math.max<int>(_kListFirst, _shown[kind] ?? 0);
    final int left = total - math.min<int>(shown, total);
    return SidebarMoreRow(
      key: ValueKey('mesh-$kind-more-row'),
      prefix: 'mesh-$kind',
      buttons: [
        if (left > 0)
          PsButton(shown == _kListFirst ? 'view' : 'show',
              math.min<int>(_kListStep, left), shown + _kListStep),
        if (shown > _kListFirst) const PsButton('less', 0, _kListFirst),
      ],
      moreFocus: _node('$kind-more'),
      lessFocus: _node('$kind-less'),
      onTap: (b) => setState(() => _shown[kind] = b.next),
    );
  }

  @override
  Widget build(BuildContext context) {
    final mesh = widget.mesh;
    final enabled = widget.enabled;
    final c = context.nym;
    final textSize =
        ref.watch(settingsProvider.select((s) => s.textSize)).toDouble();
    final needsPermission =
        enabled && mesh.availability == MeshTransportAvailability.unauthorized;
    final poweredOff =
        enabled && mesh.availability == MeshTransportAvailability.poweredOff;
    final short = mesh.myPeerID == null
        ? ''
        : (mesh.myPeerID!.length > 8
            ? mesh.myPeerID!.substring(0, 8)
            : mesh.myPeerID!);
    final String powerSub;
    if (!enabled) {
      powerSub = tr('Chat with people nearby, no internet needed');
    } else if (needsPermission) {
      powerSub = tr('Waiting for permission');
    } else if (poweredOff) {
      powerSub = tr('Turn on Bluetooth');
    } else if (short.isEmpty) {
      powerSub = tr('Starting…');
    } else {
      powerSub = tr('On · your mesh ID {id}', {'id': short});
    }
    ref.watch(contentFilterRevisionProvider);
    ref.watch(chatLockRevisionProvider);
    final lock = ref.read(chatLockProvider);
    final app = ref.read(appStateProvider);
    final groups = [
      for (final g in meshGroupNames)
        if (g != kMeshNearbyChannel &&
            !app.blockedChannels.contains(g) &&
            !lock.isConversationLocked('#$g'))
          g
    ];
    ref.watch(appStateProvider.select((s) => [
          s.unreadCounts['#$kMeshNearbyChannel'] ?? 0,
          for (final g in groups) s.unreadCounts['#$g'] ?? 0,
          for (final p in mesh.peers)
            if (_linkedKey(p) case final pk?)
              '${s.unreadCounts[pk] ?? 0}${s.isFriend(pk)}',
        ].join(',')));
    int unread(String key) => app.unreadCounts[key] ?? 0;
    int peerUnread(MeshPeer p) {
      final pk = _linkedKey(p);
      return pk == null || lock.isConversationLocked('pm-$pk') ? 0 : unread(pk);
    }

    groups.sort((a, b) {
      final ua = unread('#$a') > 0 ? 0 : 1, ub = unread('#$b') > 0 ? 0 : 1;
      return ua != ub ? ua - ub : a.compareTo(b);
    });
    final chatted = {for (final c in app.pmConversations) c.pubkey};
    int rank(MeshPeer p) {
      if (p.isBox) return 5;
      final pk = _linkedKey(p);
      if (peerUnread(p) > 0) return 0;
      if (pk != null && app.isFriend(pk)) return 1;
      if (pk != null && chatted.contains(pk)) return 2;
      return p.isDirectLink ? 3 : 4;
    }

    String sortName(MeshPeer p) =>
        (p.nickname?.isNotEmpty ?? false ? p.nickname! : '~${p.peerID}')
            .toLowerCase();
    final peers = [
      for (final p in mesh.peers)
        if (!meshPeerHidden(app, p)) p
    ]..sort((a, b) {
        final r = rank(a) - rank(b);
        if (r != 0) return r;
        final h = (a.hops > 0 ? a.hops : 9) - (b.hops > 0 ? b.hops : 9);
        return h != 0 ? h : sortName(a).compareTo(sortName(b));
      });
    final peersTitle = enabled && mesh.running && peers.isNotEmpty
        ? tr('People nearby ({count})', {'count': peers.length})
        : tr('People nearby');
    final String? empty;
    if (!enabled) {
      empty = tr('Turn the mesh on to find people nearby.');
    } else if (needsPermission) {
      empty = tr('Allow Bluetooth to find people nearby.');
    } else if (poweredOff) {
      empty = tr('Turn on Bluetooth to find people nearby.');
    } else if (peers.isEmpty) {
      empty = tr(
          'No one in range yet. Peers show up when another Nymchat device is nearby.');
    } else {
      empty = null;
    }

    final running = enabled && mesh.running;
    final ghost = ref.watch(ghostModeProvider.select((s) => s.enabled));
    final top = <Widget>[
      Container(
        margin: const EdgeInsets.fromLTRB(4, 4, 4, 16),
        padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
        decoration: BoxDecoration(
          color: NymField.fill(c),
          borderRadius: NymRadius.rsm,
          border: Border.all(color: NymField.border(c)),
        ),
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(tr('Mesh'),
                      style: TextStyle(
                          color: c.text,
                          fontSize: NymType.md,
                          fontWeight: FontWeight.w600)),
                  const SizedBox(height: 2),
                  Text(powerSub,
                      key: const ValueKey('meshPowerSub'),
                      style: TextStyle(
                          color: c.textDim, fontSize: NymType.sm)),
                ],
              ),
            ),
            const SizedBox(width: 8),
            IconButton(
              key: const ValueKey('meshSettings'),
              icon: NymSvgIcon(NymIcons.settings,
                  size: 18, color: c.textDim),
              tooltip: tr('Mesh settings'),
              visualDensity: VisualDensity.compact,
              onPressed: () =>
                  SettingsScreen.open(context, initialSection: 'mesh'),
            ),
            const SizedBox(width: 8),
            Semantics(
              label: tr('Bluetooth mesh'),
              toggled: enabled,
              child: NymSwitch(
                key: const ValueKey('meshPowerSwitch'),
                value: enabled,
                onChanged: (v) =>
                    ref.read(settingsProvider.notifier).setMeshEnabled(v),
              ),
            ),
          ],
        ),
      ),
      if (needsPermission || poweredOff)
        Container(
          key: const ValueKey('meshBanner'),
          margin: const EdgeInsets.fromLTRB(4, 0, 4, 16),
          padding: const EdgeInsets.fromLTRB(14, 10, 10, 10),
          decoration: BoxDecoration(
            color: c.warning.withValues(alpha: 0.08),
            borderRadius: NymRadius.rsm,
            border: Border.all(color: c.warning.withValues(alpha: 0.35)),
          ),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  needsPermission
                      ? tr('Nymchat needs Bluetooth permission to find people nearby.')
                      : tr('Turn on Bluetooth to find people nearby.'),
                  style: TextStyle(
                      color: c.text, fontSize: NymType.sm, height: 1.4),
                ),
              ),
              if (needsPermission) ...[
                const SizedBox(width: 10),
                ModalChrome.sendButton(
                  c,
                  tr('Allow'),
                  () => ref
                      .read(meshControllerProvider.notifier)
                      .openSystemSettings(),
                ),
              ],
            ],
          ),
        ),
      if (running)
        for (final n in mesh.notices)
          if (n.isUrgent) MeshNoticeCard(n, key: ValueKey('meshNotice-${n.key}')),
    ];
    final chatsMore = _more('chats', groups.length);
    final peopleMore = _more('people', peers.length);
    final talk = <Widget>[
      _SectionTitle(tr('Chats')),
      _MeshRow(
        key: const ValueKey('meshChannelRow'),
        textSize: textSize,
        leading: SidebarChannelTile(geohash: true, svg: NymIcons.bluetooth),
        title: _title(c, textSize, '#mesh'),
        sub: tr('Public · everyone in range'),
        onTap: widget.onOpenMeshChannel,
        trailing: _pill(unread('#$kMeshNearbyChannel')),
      ),
      for (final g in groups.take(_visible('chats', groups.length)))
        _MeshRow(
          key: ValueKey('meshGroup-$g'),
          textSize: textSize,
          leading: SidebarChannelTile(geohash: true, svg: NymIcons.bluetooth),
          title: _title(c, textSize, '#$g'),
          sub: tr('Mesh group'),
          onTap: () => widget.onOpenGroup(g),
          trailing: _pill(unread('#$g')),
        ),
      ?chatsMore,
      _MeshRow(
        key: const ValueKey('meshJoinRow'),
        textSize: textSize,
        leading: SidebarChannelTile(geohash: false, svg: NymIcons.plus),
        title: _title(c, textSize, tr('Join or create a mesh group')),
        sub: tr('Named room · optional password'),
        onTap: widget.onJoin,
      ),
      _SectionTitle(peersTitle),
      if (empty != null)
        KeyedSubtree(
          key: const ValueKey('meshPeersEmpty'),
          child: ListEmptyNote(text: empty),
        )
      else
        for (final peer in peers.take(_visible('people', peers.length)))
          _PeerRow(
            key: ValueKey('meshPeer-${peer.peerID}'),
            peer: peer,
            ping: mesh.pings[peer.peerID],
            textSize: textSize,
            unread: peerUnread(peer),
            onTap: peer.isBox ? null : () => widget.onOpenPeer(peer),
          ),
      if (empty == null) ?peopleMore,
      if (running && !ghost)
        _MeshRow(
          key: const ValueKey('meshLinkRow'),
          textSize: textSize,
          leading: SidebarChannelTile(geohash: false, svg: NymIcons.qrScan),
          title: _title(c, textSize, tr('Link phones by code')),
          sub: tr('Over the same Wi-Fi or hotspot, no internet needed'),
          onTap: () =>
              showMeshSheet<void>(context, (_) => const MeshLinkSheet()),
        ),
    ];
    final calm = [
      for (final n in mesh.notices)
        if (!n.isUrgent) n
    ];
    final tools = <Widget>[
      if (running) ...[
        Padding(
          padding: const EdgeInsets.fromLTRB(4, 12, 4, 8),
          child: IntrinsicHeight(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              spacing: 8,
              children: [
                _MeshAct(
                  key: const ValueKey('meshSosRow'),
                  svg: MeshIcons.sos,
                  tint: c.danger,
                  label: tr('Send an SOS'),
                  hint: tr('Alerts every phone in reach, with your place'),
                  onTap: () =>
                      showMeshSheet<void>(context, (_) => const MeshSosSheet()),
                ),
                _MeshAct(
                  key: const ValueKey('meshNoticeRow'),
                  svg: MeshIcons.pin,
                  label: tr('Pin a notice'),
                  hint: tr('Stays up to 7 days, also for late arrivals'),
                  onTap: () => showMeshSheet<void>(
                      context, (_) => const MeshNoticeSheet()),
                ),
                _MeshAct(
                  key: const ValueKey('meshPackOutRow'),
                  svg: MeshIcons.packOut,
                  label: tr('Save a mail pack'),
                  hint: tr(
                      'A file of sealed messages to hand over any way you like'),
                  onTap: () => saveMeshMailPack(context, ref),
                ),
                _MeshAct(
                  key: const ValueKey('meshPackInRow'),
                  svg: MeshIcons.packIn,
                  label: tr('Open a mail pack'),
                  hint: tr('Reads your messages and carries the rest'),
                  onTap: () => openMeshMailPack(ref),
                ),
              ],
            ),
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 0, 12, 6),
          child: Text(
              [
                mesh.helpers > 0
                    ? tr(
                        'Someone nearby has internet and is passing your messages on.')
                    : peers.any((p) => p.isBox)
                        ? tr(
                            'There is a drop box nearby. It keeps messages for up to 6 days and hands them on to people who pass by.')
                        : tr(
                            'Private messages and groups travel from phone to phone until they arrive.'),
                if (mesh.carried > 0)
                  '${tr('Carrying {count} for others', {
                        'count': mesh.carried
                      })}.',
              ].join(' '),
              key: const ValueKey('meshCarryHint'),
              style:
                  TextStyle(color: c.textDim, fontSize: 11, height: 1.5)),
        ),
        if (calm.isNotEmpty) ...[
          _SectionTitle(tr('Notices nearby')),
          for (final n in calm)
            MeshNoticeCard(n, key: ValueKey('meshNotice-${n.key}')),
        ],
        if (mesh.myPeerID != null) ...[
          _SectionTitle(tr('Mesh map')),
          MeshMap(
            mesh: mesh,
            peers: peers,
            selfPubkey: app.selfPubkey,
            selfAvatar: app.users[app.selfPubkey]?.profile?.picture,
            onOpenPeer: widget.onOpenPeer,
          ),
        ],
      ],
    ];

    return SafeArea(
      top: false,
      bottom: false,
      child: Align(
        alignment: Alignment.topCenter,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 1096),
          child: LayoutBuilder(builder: (context, box) {
            const pad = EdgeInsets.fromLTRB(8, 12, 8, 16);
            if (box.maxWidth < 776 || tools.isEmpty) {
              return Align(
                alignment: Alignment.topCenter,
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 776),
                  child: ListView(
                      padding: pad, children: [...top, ...talk, ...tools]),
                ),
              );
            }
            Widget col(List<Widget> kids) => Expanded(
                child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: kids));
            return SingleChildScrollView(
              padding: pad,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  ...top,
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [col(talk), const SizedBox(width: 20), col(tools)],
                  ),
                ],
              ),
            );
          }),
        ),
      ),
    );
  }
}

Widget? _pill(int n) => n > 0 ? SidebarUnreadPill(count: n) : null;

class _MeshAct extends StatelessWidget {
  const _MeshAct({
    super.key,
    required this.svg,
    required this.label,
    required this.hint,
    required this.onTap,
    this.tint,
  });

  final String svg;
  final String label;
  final String hint;
  final VoidCallback onTap;
  final Color? tint;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final color = tint ?? c.primary;
    return Expanded(
      child: NymTooltip(
        message: hint,
        child: Semantics(
          button: true,
          label: label,
          excludeSemantics: true,
          onTap: onTap,
          child: Material(
            color: NymField.fill(c),
            shape: RoundedRectangleBorder(
              borderRadius: NymRadius.rsm,
              side: BorderSide(color: NymField.border(c)),
            ),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              onTap: onTap,
              hoverColor: color.withValues(alpha: 0.08),
              child: Padding(
                padding: const EdgeInsets.fromLTRB(4, 12, 4, 10),
                child: Column(
                  children: [
                    NymSvgIcon(svg, size: 18, color: color),
                    const SizedBox(height: 8),
                    Text(label,
                        textAlign: TextAlign.center,
                        style: TextStyle(
                            color: c.text, fontSize: 11, height: 1.3)),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

Widget _title(NymColors c, double size, String text) => Text(text,
    maxLines: 1,
    overflow: TextOverflow.ellipsis,
    style: _nameStyle(c, size));

TextStyle _nameStyle(NymColors c, double textSize) => TextStyle(
      color: c.text,
      fontSize: textSize,
      fontWeight: FontWeight.w400,
      height: 1.3,
    );

class _SectionTitle extends StatelessWidget {
  const _SectionTitle(this.title);
  final String title;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 10, 12, 8),
      child: Semantics(
        header: true,
        child: Text(
          title.toUpperCase(),
          overflow: TextOverflow.ellipsis,
          style: TextStyle(
            color: c.textDim,
            fontSize: 10,
            letterSpacing: 2,
            fontWeight: FontWeight.w600,
          ),
        ),
      ),
    );
  }
}

const double _kMeshRowMinH = 54;

class _MeshRow extends StatelessWidget {
  const _MeshRow({
    super.key,
    required this.leading,
    required this.title,
    required this.sub,
    required this.onTap,
    required this.textSize,
    this.trailing,
    this.tooltip,
  });

  final Widget leading;
  final Widget title;
  final String sub;
  final VoidCallback? onTap;
  final double textSize;
  final Widget? trailing;
  final String? tooltip;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final hoverFill = c.isLight
        ? Colors.black.withValues(alpha: 0.04)
        : Colors.white.withValues(alpha: 0.06);
    final text = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        title,
        Padding(
          padding: const EdgeInsets.only(top: 1),
          child: Text(
            sub,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            softWrap: false,
            style: TextStyle(
                color: c.textDim,
                fontSize: NymType.sm,
                height: kSidebarSubLine / NymType.sm),
          ),
        ),
      ],
    );
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
      child: SidebarRowGestures(
          onTap: onTap ?? () {},
          onShowMenu: (_) => false,
          builder: (context, hovered) => Container(
            constraints: const BoxConstraints(minHeight: _kMeshRowMinH),
            padding: EdgeInsets.fromLTRB(hovered && onTap != null ? 14 : 12, 5, 6, 5),
            decoration: BoxDecoration(
              color: hovered && onTap != null ? hoverFill : Colors.transparent,
              borderRadius: NymRadius.rxs,
            ),
            child: Row(
              children: [
                leading,
                const SizedBox(width: kSidebarGap),
                Expanded(
                  child: tooltip == null
                      ? text
                      : NymTooltip(message: tooltip, child: text),
                ),
                ?trailing,
              ],
            ),
          ),
        ),
    );
  }
}

class _PeerRow extends ConsumerWidget {
  const _PeerRow({
    super.key,
    required this.peer,
    required this.ping,
    required this.textSize,
    required this.unread,
    required this.onTap,
  });

  final int unread;
  final MeshPeer peer;
  final MeshPingState? ping;
  final double textSize;
  final VoidCallback? onTap;

  static final RegExp _hex64Re = RegExp(r'^[0-9a-f]{64}$', caseSensitive: false);

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = context.nym;
    final pk = peer.nostrPubkey;
    final linked =
        peer.nostrLinkVerified && pk != null && _hex64Re.hasMatch(pk);
    final named = peer.nickname != null && peer.nickname!.isNotEmpty;
    final display = named || linked
        ? getNymFromPubkey(
            named ? peer.nickname! : 'nym',
            linked
                ? pk
                : (ref
                        .read(meshControllerProvider.notifier)
                        .bridge
                        ?.pubkeyForPeer(peer) ??
                    meshStablePubkeyForPeerId(peer.peerID)))
        : peer.peerID
            .substring(0, peer.peerID.length > 8 ? 8 : peer.peerID.length);
    final parts = splitNymSuffix(display);
    final waiting = ping?.isWaiting ?? false;
    return _MeshRow(
      textSize: textSize,
      tooltip: '${peer.displayName} · ${peer.peerID}',
      leading: NymAvatar(
        seed: pk ?? peer.peerID,
        size: kSidebarIcon,
        imageUrl: peer.avatarUrl,
        label: peer.displayName,
        ring: context.nym.avatarRing,
      ),
      title: NymLabel(
        parts.base,
        suffix: parts.suffix,
        style: _nameStyle(c, textSize),
      ),
      sub: meshPeerLine(peer, ping),
      onTap: onTap,
      trailing: Row(mainAxisSize: MainAxisSize.min, children: [
        ?_pill(unread),
        IconButton(
        key: ValueKey('meshPing-${peer.peerID}'),
        icon: NymSvgIcon(NymIcons.radar,
            size: 16,
            color: waiting ? c.textDim.withValues(alpha: 0.4) : c.textDim),
        tooltip: tr('Ping'),
        visualDensity: VisualDensity.compact,
        padding: EdgeInsets.zero,
        constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
        onPressed: waiting
            ? null
            : () => ref.read(meshControllerProvider.notifier).ping(peer.peerID),
        ),
      ]),
    );
  }
}

bool meshPeerHidden(AppState app, MeshPeer p) =>
    app.isPersonHidden(p.nostrPubkey ?? '', p.nickname ?? '');

class _MeshDiagnostics extends StatefulWidget {
  const _MeshDiagnostics({required this.mesh, required this.peers});
  final MeshUiState mesh;
  final List<MeshPeer> peers;

  @override
  State<_MeshDiagnostics> createState() => _MeshDiagnosticsState();
}

class _MeshDiagnosticsState extends State<_MeshDiagnostics> {
  bool _expanded = false;

  List<String> _ids() => [
        if (widget.mesh.myPeerID != null)
          '${tr('Your mesh ID')}  ${widget.mesh.myPeerID}',
        for (final p in widget.peers) '${p.displayName}  ${p.peerID}',
      ];

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final ids = _ids();
    final mono = TextStyle(
        color: c.textDim, fontSize: 11, fontFamily: 'monospace', height: 1.35);
    return Container(
      decoration: BoxDecoration(
        border: Border(top: BorderSide(color: c.border)),
      ),
      child: SafeArea(
        top: false,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            InkWell(
              key: const ValueKey('meshDiagnostics'),
              onTap: () => setState(() => _expanded = !_expanded),
              child: Padding(
                padding: const EdgeInsets.fromLTRB(12, 8, 4, 8),
                child: Row(
                  children: [
                    NymSvgIcon(
                      _expanded ? NymIcons.chevronDown : NymIcons.chevronRight,
                      size: 14,
                      color: c.textDim,
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(tr('Mesh diagnostics'),
                          style: TextStyle(
                              color: c.textDim,
                              fontSize: 12,
                              fontWeight: FontWeight.w600)),
                    ),
                    if (_expanded) ...[
                      TextButton(
                        onPressed: () {
                          final text = [
                            ...ids,
                            ...MeshDiagnostics.instance.entries.value,
                          ].join('\n');
                          Clipboard.setData(ClipboardData(text: text));
                        },
                        child: Text(tr('Copy'),
                            style: TextStyle(color: c.primary, fontSize: 12)),
                      ),
                      TextButton(
                        onPressed: MeshDiagnostics.instance.clear,
                        child: Text(tr('Clear'),
                            style: TextStyle(color: c.textDim, fontSize: 12)),
                      ),
                    ],
                  ],
                ),
              ),
            ),
            if (_expanded)
              SizedBox(
                height: 190,
                child: ValueListenableBuilder<List<String>>(
                  valueListenable: MeshDiagnostics.instance.entries,
                  builder: (context, entries, _) {
                    if (entries.isEmpty && ids.isEmpty) {
                      return Center(
                        child: Text(tr('No mesh activity yet'),
                            style: TextStyle(color: c.textDim, fontSize: 12)),
                      );
                    }
                    return ListView(
                      padding: const EdgeInsets.symmetric(horizontal: 12),
                      children: [
                        for (final line in ids)
                          SelectableText(line,
                              key: ValueKey('meshDiagId-$line'), style: mono),
                        if (ids.isNotEmpty && entries.isNotEmpty)
                          const SizedBox(height: 6),
                        for (final e in entries)
                          Text(
                            e,
                            style: mono.copyWith(
                              color: e.contains('DROPPED')
                                  ? const Color(0xFFE0736B)
                                  : (e.contains('LANDED')
                                      ? const Color(0xFF6BCB77)
                                      : c.textDim),
                            ),
                          ),
                      ],
                    );
                  },
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _JoinSheet extends StatefulWidget {
  const _JoinSheet({this.initialName = ''});

  final String initialName;

  @override
  State<_JoinSheet> createState() => _JoinSheetState();
}

class _JoinSheetState extends State<_JoinSheet> {
  late final _name = TextEditingController(text: widget.initialName);
  final _pass = TextEditingController();

  @override
  void dispose() {
    _name.dispose();
    _pass.dispose();
    super.dispose();
  }

  void _submit() => Navigator.of(context).pop((_name.text, _pass.text));

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return MeshSheetFrame(
      title: tr('Mesh group'),
      actions: [
        ModalChrome.iconButton(c, tr('Cancel'), () => Navigator.of(context).pop()),
        KeyedSubtree(
          key: const ValueKey('meshJoinSubmit'),
          child: ModalChrome.sendButton(c, tr('Join'), _submit),
        ),
      ],
      children: [
        TextField(
          key: const ValueKey('meshJoinName'),
          controller: _name,
          autofocus: widget.initialName.isEmpty,
          style: TextStyle(color: c.inputText),
          decoration: NymField.decoration(c, hint: tr('Group name')).copyWith(
            prefixText: '#',
            prefixStyle: TextStyle(color: NymField.icon(c)),
          ),
          onSubmitted: (_) => _submit(),
        ),
        const SizedBox(height: 12),
        TextField(
          key: const ValueKey('meshJoinPassword'),
          controller: _pass,
          autofocus: widget.initialName.isNotEmpty,
          obscureText: true,
          style: TextStyle(color: c.inputText),
          decoration: NymField.decoration(c,
              hint: tr('Password (optional, encrypts the group)')),
          onSubmitted: (_) => _submit(),
        ),
      ],
    );
  }
}
