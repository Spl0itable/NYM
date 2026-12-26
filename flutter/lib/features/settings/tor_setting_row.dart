import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/constants/storage_keys.dart';
import '../../services/tor/tor_route.dart';
import '../../services/tor/tor_service.dart';
import '../../state/nostr_controller.dart';
import '../../state/settings_provider.dart';
import '../toasts/toast_center.dart';
import '../calls/call_providers.dart';
import '../i18n/i18n.dart';
import 'settings_widgets.dart';

const String kTorHint =
    "Sends the app's connections through Tor, in proxy mode and in direct mode, "
    "so relays and our servers can't see your IP address. Nothing connects "
    'until Tor is ready. It is slower and uses more battery.';

const String kTorLimits =
    "Calls and direct file transfers can't use Tor, so they are off while it "
    'is on. Push notifications, Google and Apple sign-in and links you open '
    "in your browser don't go through Tor.";

String torStateText(TorState s) => switch (s) {
      TorState.off => '',
      TorState.starting => tr('Connecting to Tor…'),
      TorState.ready => tr('Connected through Tor.'),
      TorState.failing => tr("Tor isn't connecting. Trying again…"),
      TorState.unsupported => tr(
          'Tor needs Android 8 or iOS 16. Turn this off to connect without it.'),
    };

class TorSettingRow extends ConsumerStatefulWidget {
  const TorSettingRow({super.key, this.service});

  final TorService? service;

  @override
  ConsumerState<TorSettingRow> createState() => _TorSettingRowState();
}

class _TorSettingRowState extends ConsumerState<TorSettingRow> {
  bool _busy = false;

  TorService get _tor => widget.service ?? TorService.instance;

  Future<void> _set(bool on) async {
    if (_busy) return;
    if (on && ref.read(callServiceProvider).busy) {
      showToast(tr('End the call before you turn on Tor.'));
      return;
    }
    setState(() => _busy = true);
    try {
      if (on && !await _tor.supported()) {
        showToast(tr('Tor needs Android 8 or iOS 16.'));
        return;
      }
      await ref.read(keyValueStoreProvider).setBool(StorageKeys.tor, on);
      if (on) {
        _tor.start();
      } else {
        await _tor.stop();
      }
      ref.read(nostrControllerProvider).torChanged();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => ValueListenableBuilder<TorState>(
        valueListenable: _tor.state,
        builder: (context, state, _) => SettingsToggleRow(
          key: const ValueKey('setting-tor'),
          switchKey: const Key('torSwitch'),
          label: tr('Use Tor'),
          hint: [
            if (state != TorState.off) torStateText(state),
            tr(kTorHint),
            tr(kTorLimits),
          ].join('\n'),
          value: TorRoute.enabled,
          onChanged: _busy ? null : _set,
        ),
      );
}
