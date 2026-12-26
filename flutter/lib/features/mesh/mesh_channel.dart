import '../../models/nostr_event.dart';
import '../../state/app_state.dart' show ChatView, ViewKind;

const String kMeshNearbyChannel = '~mesh';

const String kLegacyMeshChannel = 'mesh';

const String kMeshNearbyLabel = '#mesh';

bool isBluetoothMeshChannel(String key) {
  final k = key.startsWith('#') ? key.substring(1) : key;
  return k == kMeshNearbyChannel;
}

final Set<String> meshGroupNames = <String>{};

bool isMeshOnlyChannel(String key) {
  if (isBluetoothMeshChannel(key)) return true;
  final k = key.startsWith('#') ? key.substring(1) : key;
  return meshGroupNames.contains(k.toLowerCase());
}

bool leaksMeshGroup(NostrEvent event) {
  if (meshGroupNames.isEmpty || event.kind == 30078 || event.kind == 1059) {
    return false;
  }
  for (final t in event.tags) {
    if (t.length > 1 &&
        (t[0] == 'g' || t[0] == 'd') &&
        meshGroupNames.contains(t[1].toLowerCase())) {
      return true;
    }
  }
  return false;
}

bool isBluetoothMeshView(ChatView view) =>
    view.kind == ViewKind.channel && isBluetoothMeshChannel(view.id);

String channelHashLabel(String key) =>
    isBluetoothMeshChannel(key) ? kMeshNearbyLabel : '#$key';
