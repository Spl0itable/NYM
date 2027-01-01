import 'dart:math' as math;

class MeshEdge {
  const MeshEdge(this.a, this.b, this.mutual);
  final String a;
  final String b;
  final bool mutual;
}

class MeshTopology {
  MeshTopology({int Function()? nowMs})
      : _now = nowMs ?? (() => DateTime.now().millisecondsSinceEpoch);

  static const int freshMs = 60 * 1000;
  static const int mapMs = 3 * 60 * 1000;
  static const int maxNodes = 512;
  static const int maxRouteHops = 4;

  final int Function() _now;
  final Map<String, ({Set<String> to, int at})> _claims = {};
  final Map<String, int> _routable = {};

  void update(String peerID, Iterable<String> neighbors) {
    _claims.remove(peerID);
    _claims[peerID] = (
      to: {
        for (final n in neighbors)
          if (n.isNotEmpty && n != peerID) n
      },
      at: _now()
    );
    if (_claims.length > maxNodes) prune();
    while (_claims.length > maxNodes) {
      _claims.remove(_claims.keys.first);
    }
  }

  void noteRoutable(String peerID, bool on) {
    if (on) {
      _routable[peerID] = _now();
    } else {
      _routable.remove(peerID);
    }
  }

  void forget(String peerID) {
    _claims.remove(peerID);
    _routable.remove(peerID);
  }

  void clear() {
    _claims.clear();
    _routable.clear();
  }

  void prune() {
    final cutoff = _now() - mapMs;
    _claims.removeWhere((_, v) => v.at < cutoff);
    _routable.removeWhere((_, at) => at < cutoff);
  }

  Iterable<String> _neighbors(String id, int maxAge, bool mutual) sync* {
    final row = _claims[id];
    final cutoff = _now() - maxAge;
    if (row == null || row.at < cutoff) return;
    for (final n in row.to) {
      if (!mutual) {
        yield n;
        continue;
      }
      final back = _claims[n];
      if (back != null && back.at >= cutoff && back.to.contains(id)) yield n;
    }
  }

  List<String>? path(String from, String to,
      {int maxAge = mapMs,
      bool mutual = false,
      bool routableOnly = false,
      int maxHops = 16}) {
    if (from == to) return const [];
    final parent = <String, String?>{from: null};
    var frontier = [from];
    for (var depth = 0; frontier.isNotEmpty && depth <= maxHops; depth++) {
      final next = <String>[];
      for (final id in frontier) {
        for (final n in _neighbors(id, maxAge, mutual)) {
          if (parent.containsKey(n)) continue;
          if (routableOnly && !_routable.containsKey(n)) continue;
          parent[n] = id;
          if (n == to) {
            final hops = <String>[];
            for (var at = parent[to];
                at != null && at != from;
                at = parent[at]) {
              hops.insert(0, at);
            }
            return hops;
          }
          next.add(n);
        }
      }
      frontier = next;
    }
    return null;
  }

  List<String>? route(String from, String to, {int relays = maxRouteHops}) {
    final most = math.min(relays, maxRouteHops);
    final hops = path(from, to,
        maxAge: freshMs,
        mutual: true,
        routableOnly: true,
        maxHops: most);
    return hops != null && hops.isNotEmpty && hops.length <= most
        ? hops
        : null;
  }

  int? hops(String from, String to) {
    final p = path(from, to);
    return p == null ? null : p.length + 1;
  }

  List<MeshEdge> edges() {
    final cutoff = _now() - mapMs;
    final out = <String, MeshEdge>{};
    for (final e in _claims.entries) {
      if (e.value.at < cutoff) continue;
      for (final b in e.value.to) {
        final first = e.key.compareTo(b) < 0;
        final x = first ? e.key : b, y = first ? b : e.key;
        final back = _claims[b];
        out['$x|$y'] = MeshEdge(x, y,
            back != null && back.at >= cutoff && back.to.contains(e.key));
      }
    }
    return out.values.toList();
  }
}

class RelayPlan {
  const RelayPlan(this.ttl, this.delayMs);
  final int ttl;
  final int delayMs;
}

RelayPlan? relayPlan({
  required int ttl,
  int degree = 0,
  bool handshake = false,
  bool directed = false,
  bool fragment = false,
  bool priority = false,
  double Function()? rand,
}) {
  final t = math.min(ttl, 7);
  if (t <= 1) return null;
  final roll = rand ?? math.Random().nextDouble;
  int span(int lo, int hi) => lo + (roll() * (hi - lo + 1)).floor();
  final dense = degree >= 6;
  if (handshake) return RelayPlan(t - 1, span(10, 35));
  if (directed) return RelayPlan(t - 1, span(20, 60));
  if (fragment) {
    return RelayPlan(math.min(t - 1, dense ? 5 : 7), span(8, 25));
  }
  final cap = dense && !priority ? 5 : (degree <= 2 || priority ? 7 : 6);
  final (lo, hi) = degree <= 2
      ? (10, 40)
      : degree <= 5
          ? (60, 150)
          : degree <= 9
              ? (80, 180)
              : (100, 220);
  return RelayPlan(math.min(t - 1, cap), span(lo, hi));
}

class MeshMapDot {
  const MeshMapDot(this.id, this.hops, this.x, this.y);
  final String id;
  final int hops;
  final double x;
  final double y;
}

List<MeshMapDot> layoutMeshMap(
    String selfID, Iterable<String> ids, List<MeshEdge> edges, double size) {
  final adj = <String, Set<String>>{};
  for (final e in edges) {
    (adj[e.a] ??= {}).add(e.b);
    (adj[e.b] ??= {}).add(e.a);
  }
  final depth = <String, int>{selfID: 0};
  final kids = <String, List<String>>{};
  final order = [selfID];
  for (var i = 0; i < order.length; i++) {
    final id = order[i];
    for (final n in (adj[id] ?? const <String>{}).toList()..sort()) {
      if (depth.containsKey(n)) continue;
      depth[n] = depth[id]! + 1;
      (kids[id] ??= []).add(n);
      order.add(n);
    }
  }
  final deepest = math.max(1, depth.values.reduce(math.max));
  for (final id in {...ids}.toList()..sort()) {
    if (depth.containsKey(id)) continue;
    depth[id] = deepest + (deepest < 2 ? 1 : 0);
    (kids[selfID] ??= []).add(id);
    order.add(id);
  }
  final leaves = <String, int>{};
  for (final id in order.reversed) {
    final sum = (kids[id] ?? const []).fold(0, (n, k) => n + leaves[k]!);
    leaves[id] = math.max(1, sum);
  }
  final from = <String, double>{
    selfID: kids[selfID]?.length == 1 ? 0 : -math.pi / 2
  };
  final span = <String, double>{selfID: 2 * math.pi};
  for (final id in order) {
    var at = from[id]!;
    for (final k in kids[id] ?? const <String>[]) {
      span[k] = span[id]! * leaves[k]! / leaves[id]!;
      from[k] = at;
      at += span[k]!;
    }
  }
  final raw = <String, ({double x, double y})>{
    for (final id in order)
      id: (
        x: math.cos(from[id]! + span[id]! / 2) * depth[id]!,
        y: math.sin(from[id]! + span[id]! / 2) * depth[id]!
      )
  };
  final xs = raw.values.map((p) => p.x), ys = raw.values.map((p) => p.y);
  final x0 = xs.reduce(math.min), x1 = xs.reduce(math.max);
  final y0 = ys.reduce(math.min), y1 = ys.reduce(math.max);
  final room = size - 72;
  final k =
      math.min(room / math.max(1, math.max(x1 - x0, y1 - y0)), size * 0.36);
  final out = [
    for (final id in order)
      MeshMapDot(id, depth[id]!, size / 2 + (raw[id]!.x - (x0 + x1) / 2) * k,
          size / 2 + (raw[id]!.y - (y0 + y1) / 2) * k)
  ];
  return out;
}
