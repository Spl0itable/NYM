import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/constants/storage_keys.dart';
import '../../services/storage/key_value_store.dart';
import '../../services/storage/sealed_key_value.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../../state/settings_provider.dart';
import '../identity/panic_wipe.dart';
import 'search_history.dart';
import 'viewed_chats.dart';

class ViewedChatsController {
  ViewedChatsController(this._kv, this._sealed,
      {required this.currentOwner, this.now});

  final KeyValueStore _kv;
  final SealedKeyValue _sealed;
  final String Function() currentOwner;
  final int Function()? now;
  Future<void> _chain = Future<void>.value();

  bool get remember =>
      _kv.getString(StorageKeys.rememberSearches) != SearchHistoryKeys.off;

  int get _nowMs => now?.call() ?? DateTime.now().millisecondsSinceEpoch;

  Future<void> get idle async {
    await _chain;
    await _sealed.idle;
  }

  Future<T> _serial<T>(Future<T> Function() f) {
    final r = _chain.then((_) => f());
    _chain = r.then((_) {}, onError: (_) {});
    return r;
  }

  Future<List<ViewedChat>?> _read(String pk) async {
    SealedRead read;
    try {
      read = await _sealed.readDetailed(StorageKeys.viewedChatsFor(pk));
    } catch (_) {
      return null;
    }
    if (read.status == SealedReadStatus.locked ||
        read.status == SealedReadStatus.unreadable) {
      return null;
    }
    return decodeViewedChats(read.value);
  }

  Future<List<ViewedChat>> load() => _serial(() async {
        final pk = currentOwner();
        if (pk.isEmpty || !remember) return const <ViewedChat>[];
        return await _read(pk) ?? const <ViewedChat>[];
      });

  Future<void> record(String key) {
    final at = _nowMs;
    return _update((items) => addViewedChat(items, key, at));
  }

  Future<void> remove(String key) =>
      _update((items) => removeViewedChat(items, key));

  Future<void> clear() => _serial(() async {
        final pk = currentOwner();
        if (pk.isNotEmpty) _sealed.remove(StorageKeys.viewedChatsFor(pk));
      });

  Future<void> _update(
          List<ViewedChat> Function(List<ViewedChat>) change) =>
      _serial(() async {
        final pk = currentOwner();
        if (pk.isEmpty || !remember) return;
        final items = await _read(pk);
        if (items == null || currentOwner() != pk || !remember) return;
        final next = change(items);
        if (identical(next, items)) return;
        final key = StorageKeys.viewedChatsFor(pk);
        if (next.isEmpty) {
          _sealed.remove(key);
        } else {
          _sealed.write(key, encodeViewedChats(next));
        }
      });
}

final viewedChatsProvider = Provider<ViewedChatsController>((ref) {
  ref.watch(bootEpochProvider);
  final kv = ref.watch(keyValueStoreProvider);
  return ViewedChatsController(
    kv,
    SealedKeyValue(kv,
        blocked: () =>
            PanicWipe.inProgress ||
            kv.getString(StorageKeys.rememberSearches) ==
                SearchHistoryKeys.off),
    currentOwner: () => ref.read(appStateProvider).selfPubkey,
  );
});
