import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/nym_colors.dart';
import '../../state/nostr_controller.dart';
import '../i18n/i18n.dart';
import '../layout/layout_model.dart';
import '../sync/settings_sync_state.dart';

String settingsSyncText(String kind, int at, int now) => switch (kind) {
      'locked' => tr('Link this device to sync your settings'),
      'busy' => tr('Syncing settings…'),
      'error' => tr("Couldn't sync settings. Tap to try again."),
      'waiting' => tr('Changes waiting to sync'),
      'never' => tr('Settings not synced yet'),
      _ => now - at < 60000
          ? tr('Settings synced just now')
          : tr('Settings synced {time} ago', {
              'time': relativeTime(now, at, (s, [args]) => tr(s, args)),
            }),
    };

class SettingsSyncStatus extends ConsumerStatefulWidget {
  const SettingsSyncStatus({super.key, this.onLocked});

  final VoidCallback? onLocked;

  @override
  ConsumerState<SettingsSyncStatus> createState() => _SettingsSyncStatusState();
}

class _SettingsSyncStatusState extends ConsumerState<SettingsSyncStatus> {
  Timer? _tick;

  @override
  void initState() {
    super.initState();
    _tick = Timer.periodic(const Duration(seconds: 5), (_) {
      if (mounted) setState(() {});
    });
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) ref.read(nostrControllerProvider).settingsSyncOpened();
    });
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final ctrl = ref.read(nostrControllerProvider);
    return ValueListenableBuilder<SettingsSyncState>(
      valueListenable: ctrl.settingsSync,
      builder: (context, s, _) {
        final kind = s.kind;
        if (kind == 'off') return const SizedBox.shrink();
        final dot = switch (kind) {
          'ok' => c.primary,
          'error' || 'locked' => c.danger,
          'waiting' => c.warning,
          _ => c.textDim,
        };
        return Semantics(
          button: true,
          child: InkWell(
            key: const ValueKey('settingsSyncStatus'),
            borderRadius: BorderRadius.circular(8),
            onTap: () {
              final link = widget.onLocked;
              if (kind == 'locked' && link != null) {
                link();
              } else {
                unawaited(ctrl.settingsSyncNow());
              }
            },
            child: Padding(
              padding: const EdgeInsetsDirectional.fromSTEB(0, 8, 8, 8),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(
                    width: 8,
                    height: 8,
                    decoration:
                        BoxDecoration(color: dot, shape: BoxShape.circle),
                  ),
                  const SizedBox(width: 8),
                  Flexible(
                    child: Text(
                      settingsSyncText(
                          kind, s.at, DateTime.now().millisecondsSinceEpoch),
                      style: TextStyle(color: c.textDim, fontSize: 12),
                    ),
                  ),
                ],
              ),
            ),
          ),
        );
      },
    );
  }
}
