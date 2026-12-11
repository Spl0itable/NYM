import '../../state/app_state.dart' show ChatView, ViewKind;

const String kMeshNearbyChannel = '~mesh';

const String kLegacyMeshChannel = 'mesh';

const String kMeshNearbyLabel = '#mesh';

bool isBluetoothMeshChannel(String key) {
  final k = key.startsWith('#') ? key.substring(1) : key;
  return k == kMeshNearbyChannel;
}

bool isBluetoothMeshView(ChatView view) =>
    view.kind == ViewKind.channel && isBluetoothMeshChannel(view.id);

String channelHashLabel(String key) =>
    isBluetoothMeshChannel(key) ? kMeshNearbyLabel : '#$key';
