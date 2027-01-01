import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/constants/storage_keys.dart';
import '../../services/storage/key_value_store.dart';
import '../../state/settings_provider.dart';
import '../i18n/i18n.dart';
import '../settings/settings_widgets.dart';

String callProximityLabel() => tr('Proximity Sensor During Calls');

String callProximityHint() => tr(
    'Turns the screen off while you hold the phone to your ear in an audio '
    'call, so your cheek cannot press anything. Switch this off if the screen '
    'goes dark at the wrong time. This setting stays on this device.');

class CallProximityController extends StateNotifier<bool> {
  CallProximityController(this._kv)
      : super(!_kv.getBool(StorageKeys.callProximityOff));

  final KeyValueStore _kv;

  Future<void> setEnabled(bool on) async {
    state = on;
    if (on) {
      await _kv.remove(StorageKeys.callProximityOff);
    } else {
      await _kv.setBool(StorageKeys.callProximityOff, true);
    }
  }
}

final StateNotifierProvider<CallProximityController, bool>
    callProximityProvider =
    StateNotifierProvider<CallProximityController, bool>(
        (ref) => CallProximityController(ref.read(keyValueStoreProvider)));

class CallProximitySetting extends ConsumerWidget {
  const CallProximitySetting({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) => SettingsToggleRow(
        key: const ValueKey('setting-callProximity'),
        label: callProximityLabel(),
        hint: callProximityHint(),
        value: ref.watch(callProximityProvider),
        onChanged: (v) => unawaited(
            ref.read(callProximityProvider.notifier).setEnabled(v)),
      );
}
