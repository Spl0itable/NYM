import 'dart:convert';

import '../core/constants/storage_keys.dart';
import '../services/storage/key_value_store.dart';

class BitchatReactTx {
  const BitchatReactTx(this._kv, this._pubkey);

  final KeyValueStore _kv;
  final String _pubkey;

  String get _key => StorageKeys.bitchatReactTxFor(_pubkey);

  Map<String, int> _load() {
    final out = <String, int>{};
    if (_pubkey.isEmpty) return out;
    final raw = _kv.getString(_key);
    if (raw == null || raw.isEmpty) return out;
    try {
      final rows = jsonDecode(raw);
      final floor = DateTime.now().millisecondsSinceEpoch ~/ 1000 - 30 * 86400;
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

  bool has(String entry) => _load().containsKey(entry);

  Future<void> note(String entry, bool on) async {
    if (_pubkey.isEmpty) return;
    final map = _load()..remove(entry);
    if (on) map[entry] = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final rows = [
      for (final e in map.entries) [e.key, e.value],
    ];
    final kept = rows.length > 500 ? rows.sublist(rows.length - 500) : rows;
    try {
      if (kept.isEmpty) {
        await _kv.remove(_key);
      } else {
        await _kv.setString(_key, jsonEncode(kept));
      }
    } catch (_) {}
  }
}
