import 'dart:io' show Platform;

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../mesh/mesh_controller.dart';

bool? debugMeshVoiceSupported;

bool get meshVoiceSupported {
  final o = debugMeshVoiceSupported;
  if (o != null) return o;
  if (kIsWeb) return false;
  try {
    return Platform.isAndroid || Platform.isIOS;
  } catch (_) {
    return false;
  }
}

abstract class CallMesh {
  bool get offline;

  bool canCall(String pubkey);

  bool canVoice(String pubkey);

  Future<bool> sendCallSignal(String pubkey, Map<String, dynamic> signal);

  bool sendVoice(String pubkey, int tag, Uint8List datagram);

  void Function(String pubkey, int tag, Uint8List datagram)? onVoice;
}

final callMeshProvider = Provider<CallMesh? Function()>((ref) => () {
      try {
        return ref.read(meshControllerProvider.notifier).bridge;
      } catch (_) {
        return null;
      }
    });
