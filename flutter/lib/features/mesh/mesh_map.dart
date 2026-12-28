import 'dart:math' as math;
import 'dart:ui' show PathMetric;

import 'package:flutter/foundation.dart' show setEquals;
import 'package:flutter/material.dart';

import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../services/mesh/mesh_peer.dart';
import '../../services/mesh/offline/mesh_topology.dart';
import '../../widgets/common/nym_avatar.dart';
import '../../widgets/common/nym_field.dart';
import '../../widgets/nym_icons.dart';
import '../i18n/i18n.dart';
import 'mesh_controller.dart';
import 'mesh_offline_ui.dart' show MeshIcons;

class MeshMapScene {
  MeshMapScene._({
    required this.size,
    required this.me,
    required this.hop,
    required this.reach,
    required this.radius,
    required this.nodes,
    required this.links,
  });

  final Size size;
  final Offset me;
  final double hop;
  final double reach;
  final double radius;
  final List<({String id, int hops, Offset at})> nodes;
  final List<({Path path, bool mutual, PathMetric? metric})> links;

  static const double _layout = 300;
  static const double _wide = 360;

  static MeshMapScene of(
      String self, Iterable<String> peers, List<MeshEdge> all, double width) {
    final ids = {self, ...peers}.take(40).toSet();
    final edges = [
      for (final e in all)
        if (ids.contains(e.a) && ids.contains(e.b)) e
    ];
    final dots = layoutMeshMap(self, ids, edges, _layout);
    final r = dots.length > 18
        ? 9.0
        : dots.length > 9
            ? 12.0
            : 16.0;
    final ys = dots.map((d) => d.y);
    var top = ys.reduce(math.min) - r - 22;
    var tall = ys.reduce(math.max) + r + 30 - top;
    if (tall < 230) {
      top -= (230 - tall) / 2;
      tall = 230;
    }
    final k = width / _wide;
    const left = (_layout - _wide) / 2;
    Offset place(MeshMapDot d) => Offset((d.x - left) * k, (d.y - top) * k);
    final at = {for (final d in dots) d.id: place(d)};
    final depth = {for (final d in dots) d.id: d.hops};
    final me = at[self]!;
    var hop = _layout * 0.24 * k;
    for (final d in dots) {
      if (d.hops > 0) {
        hop = (at[d.id]! - me).distance / d.hops;
        break;
      }
    }
    final size = Size(width, tall * k);
    return MeshMapScene._(
      size: size,
      me: me,
      hop: math.max(8, hop),
      reach: Offset(math.max(me.dx, size.width - me.dx),
              math.max(me.dy, size.height - me.dy))
          .distance,
      radius: r * math.min(k, 1.3),
      nodes: [
        for (final d in [...dots]..sort((a, b) => b.hops - a.hops))
          (id: d.id, hops: d.hops, at: at[d.id]!)
      ],
      links: [
        for (final e in edges)
          if (at[e.a] != null && at[e.b] != null)
            _link(depth[e.a]! <= depth[e.b]! ? at[e.a]! : at[e.b]!,
                depth[e.a]! <= depth[e.b]! ? at[e.b]! : at[e.a]!, e.mutual)
      ],
    );
  }

  static ({Path path, bool mutual, PathMetric? metric}) _link(
      Offset a, Offset b, bool mutual) {
    final mid = (a + b) / 2;
    final d = b - a;
    final path = Path()
      ..moveTo(a.dx, a.dy)
      ..quadraticBezierTo(
          mid.dx - d.dy * 0.12, mid.dy + d.dx * 0.12, b.dx, b.dy);
    final m = path.computeMetrics().toList();
    return (path: path, mutual: mutual, metric: m.isEmpty ? null : m.first);
  }
}

class _SweepPainter extends CustomPainter {
  _SweepPainter(this.scene, this.color, this.t) : super(repaint: t);
  final MeshMapScene scene;
  final Color color;
  final Animation<double> t;

  @override
  void paint(Canvas canvas, Size size) {
    final rect = Rect.fromCircle(center: Offset.zero, radius: scene.reach);
    canvas
      ..clipRect(Offset.zero & size)
      ..translate(scene.me.dx, scene.me.dy)
      ..rotate(t.value * 2 * math.pi - math.pi / 2)
      ..drawCircle(
          Offset.zero,
          scene.reach,
          Paint()
            ..shader = SweepGradient(
              colors: [
                color.withValues(alpha: 0),
                color.withValues(alpha: 0),
                color.withValues(alpha: 0.05),
                color.withValues(alpha: 0.3),
              ],
              stops: const [0, 0.78, 0.84, 1],
            ).createShader(rect));
  }

  @override
  bool shouldRepaint(_SweepPainter old) =>
      old.scene != scene || old.color != color || old.t != t;
}

class MeshMapPainter extends CustomPainter {
  MeshMapPainter(this.scene, this.color);
  final MeshMapScene scene;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.clipRect(Offset.zero & size);
    final line = Paint()
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round;
    final me = scene.me;
    line
      ..strokeWidth = 1
      ..color = color.withValues(alpha: 0.08);
    canvas
      ..drawLine(Offset(0, me.dy), Offset(size.width, me.dy), line)
      ..drawLine(Offset(me.dx, 0), Offset(me.dx, size.height), line);
    for (var i = 1; i < 12 && i * scene.hop < scene.reach; i++) {
      line.color =
          color.withValues(alpha: 0.22 * math.max(0.15, 1 - i * 0.2));
      canvas.drawCircle(me, i * scene.hop, line);
    }
    for (final l in scene.links) {
      if (l.mutual) {
        canvas
          ..drawPath(
              l.path,
              line
                ..strokeWidth = 6
                ..color = color.withValues(alpha: 0.14))
          ..drawPath(
              l.path,
              line
                ..strokeWidth = 1.4
                ..color = color.withValues(alpha: 0.5));
        continue;
      }
      final m = l.metric;
      if (m == null) continue;
      line
        ..strokeWidth = 1.4
        ..color = color.withValues(alpha: 0.35);
      for (var d = 0.0; d < m.length; d += 7) {
        canvas.drawPath(m.extractPath(d, d + 2), line);
      }
    }
  }

  @override
  bool shouldRepaint(MeshMapPainter old) =>
      old.scene != scene || old.color != color;
}

class _FlowPainter extends CustomPainter {
  _FlowPainter(this.scene, this.color, this.net, this.online, this.t)
      : super(repaint: t);
  final MeshMapScene scene;
  final Color color;
  final Color net;
  final Set<String> online;
  final Animation<double> t;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.clipRect(Offset.zero & size);
    final p = Paint()
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round
      ..strokeWidth = 2.6
      ..color = color;
    final at = t.value * 3 % 1;
    for (final l in scene.links) {
      final m = l.metric;
      if (!l.mutual || m == null) continue;
      final head = m.length * (at * 1.07);
      canvas.drawPath(
          m.extractPath(math.max(0, head - m.length * 0.07),
              math.min(m.length, head)),
          p);
    }
    final blip = Paint();
    for (final n in scene.nodes) {
      if (n.at == scene.me) continue;
      final d = n.at - scene.me;
      final since = (t.value - math.atan2(d.dx, -d.dy) / (2 * math.pi)) % 1;
      if (since >= 0.22) continue;
      final k = Curves.easeOut.transform(since / 0.22);
      canvas.drawCircle(
          n.at,
          scene.radius * (1.15 + 0.95 * k),
          blip
            ..color = (online.contains(n.id) ? net : color)
                .withValues(alpha: 0.75 * (1 - k)));
    }
    final ping = Curves.easeOut.transform(t.value * 2 % 1);
    canvas.drawCircle(
        scene.me,
        (scene.radius + 3) * (1 + 2 * ping),
        p
          ..strokeWidth = 1.5
          ..color = color.withValues(alpha: 0.8 * (1 - ping)));
  }

  @override
  bool shouldRepaint(_FlowPainter old) =>
      old.scene != scene ||
      old.color != color ||
      old.net != net ||
      !setEquals(old.online, online) ||
      old.t != t;
}

class MeshMap extends StatefulWidget {
  const MeshMap({
    super.key,
    required this.mesh,
    required this.peers,
    required this.selfPubkey,
    this.selfAvatar,
    this.onOpenPeer,
  });

  final MeshUiState mesh;
  final List<MeshPeer> peers;
  final String selfPubkey;
  final String? selfAvatar;
  final ValueChanged<MeshPeer>? onOpenPeer;

  @override
  State<MeshMap> createState() => _MeshMapState();
}

class _MeshMapState extends State<MeshMap>
    with SingleTickerProviderStateMixin {
  late final AnimationController _t =
      AnimationController(vsync: this, duration: const Duration(seconds: 6));
  String _sig = '';
  MeshMapScene? _scene;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (MediaQuery.disableAnimationsOf(context)) {
      _t.stop();
    } else if (!_t.isAnimating) {
      _t.repeat();
    }
  }

  @override
  void dispose() {
    _t.dispose();
    super.dispose();
  }

  MeshMapScene _sceneFor(String self, double width) {
    final sig = [
      self,
      width,
      for (final p in widget.peers) p.peerID,
      for (final e in widget.mesh.edges) '${e.a}>${e.b}${e.mutual}',
    ].join('|');
    if (_scene == null || sig != _sig) {
      _sig = sig;
      _scene = MeshMapScene.of(self, widget.peers.map((p) => p.peerID),
          widget.mesh.edges, width);
    }
    return _scene!;
  }

  @override
  Widget build(BuildContext context) {
    final self = widget.mesh.myPeerID;
    if (self == null) return const SizedBox.shrink();
    final c = context.nym;
    final still = MediaQuery.disableAnimationsOf(context);
    final byId = {for (final p in widget.peers) p.peerID: p};
    return Container(
      margin: const EdgeInsets.fromLTRB(4, 0, 4, 8),
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        color: NymField.fill(c),
        borderRadius: NymRadius.rsm,
        gradient: RadialGradient(
          radius: 0.7,
          colors: [
            Color.alphaBlend(c.primaryA(0.1), NymField.fill(c)),
            NymField.fill(c),
          ],
        ),
      ),
      foregroundDecoration: BoxDecoration(
        borderRadius: NymRadius.rsm,
        border: Border.all(color: NymField.border(c)),
      ),
      child: LayoutBuilder(builder: (context, box) {
        final scene = _sceneFor(self, box.maxWidth);
        return Semantics(
          label: tr('Map of who hears whom'),
          container: true,
          child: SizedBox(
            key: const ValueKey('meshMap'),
            width: scene.size.width,
            height: scene.size.height,
            child: Stack(
              clipBehavior: Clip.none,
              children: [
                Positioned.fill(
                  child: RepaintBoundary(
                      child: CustomPaint(
                          painter: _SweepPainter(scene, c.primary, _t))),
                ),
                Positioned.fill(
                  child: RepaintBoundary(
                      child: CustomPaint(
                          painter: MeshMapPainter(scene, c.primary))),
                ),
                if (!still)
                  Positioned.fill(
                    child: RepaintBoundary(
                        child: CustomPaint(
                            painter: _FlowPainter(scene, c.primary, c.secondary, {
                          for (final p in widget.peers)
                            if (p.hasInternet) p.peerID
                        }, _t))),
                  ),
                for (final n in scene.nodes)
                  _node(c, scene, n.at, n.id == self ? null : byId[n.id]),
                if (widget.peers.any((p) => p.hasInternet))
                  PositionedDirectional(
                    start: 10,
                    bottom: 8,
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      spacing: 6,
                      children: [
                        Container(
                          width: 8,
                          height: 8,
                          decoration: BoxDecoration(
                            shape: BoxShape.circle,
                            border: Border.all(color: c.secondary, width: 1.5),
                          ),
                        ),
                        Text(tr('has internet'),
                            style: TextStyle(color: c.textDim, fontSize: 10)),
                      ],
                    ),
                  ),
              ],
            ),
          ),
        );
      }),
    );
  }

  Widget _node(NymColors c, MeshMapScene scene, Offset at, MeshPeer? peer) {
    final self = peer == null;
    final r = scene.radius + (self ? 3 : 0);
    final net = peer?.hasInternet ?? false;
    final box = peer?.isBox ?? false;
    final linked =
        peer != null && peer.nostrLinkVerified && peer.nostrPubkey != null;
    final full = self ? tr('You') : peer.displayName;
    final name = String.fromCharCodes(full.runes.take(12));
    final label = TextStyle(fontSize: 10.5, height: 1.2, color: c.text);
    final open = widget.onOpenPeer;
    const wide = 92.0;
    Widget face = Container(
      width: r * 2,
      height: r * 2,
      alignment: Alignment.center,
      decoration: BoxDecoration(color: c.bg, shape: BoxShape.circle),
      foregroundDecoration: BoxDecoration(
        shape: BoxShape.circle,
        border: Border.all(
          color: net
              ? c.secondary
              : self
                  ? c.primary
                  : c.primaryA(0.55),
          width: self ? 2.2 : 1.5,
        ),
      ),
      child: box
          ? NymSvgIcon(MeshIcons.packOut, size: r * 1.1, color: c.primary)
          : NymAvatar(
              seed: self
                  ? widget.selfPubkey
                  : peer.nostrPubkey ?? peer.peerID,
              size: r * 2 - 3,
              imageUrl: self ? widget.selfAvatar : peer.avatarUrl,
              label: full,
            ),
    );
    if (net) {
      face = Stack(clipBehavior: Clip.none, children: [
        face,
        Positioned(
          right: -3,
          bottom: -3,
          child: Container(
            width: 13,
            height: 13,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: c.bg,
              shape: BoxShape.circle,
              border: Border.all(color: c.secondary, width: 1.4),
            ),
            child: NymSvgIcon(NymIcons.globe, size: 8, color: c.secondary),
          ),
        ),
      ]);
    }
    return Positioned(
      left: at.dx - wide / 2,
      top: at.dy - r,
      width: wide,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (linked && !box && open != null)
            GestureDetector(
              key: ValueKey('meshMapNode-${peer.peerID}'),
              behavior: HitTestBehavior.opaque,
              onTap: () => open(peer),
              child: MouseRegion(cursor: SystemMouseCursors.click, child: face),
            )
          else
            face,
          IgnorePointer(
            child: Stack(children: [
              Text(name,
                  maxLines: 1,
                  textScaler: TextScaler.noScaling,
                  style: label.copyWith(
                      foreground: Paint()
                        ..style = PaintingStyle.stroke
                        ..strokeWidth = 3
                        ..strokeJoin = StrokeJoin.round
                        ..color = c.bg,
                      color: null)),
              Text(name,
                  maxLines: 1,
                  textScaler: TextScaler.noScaling,
                  style: label),
            ]),
          ),
        ],
      ),
    );
  }
}
