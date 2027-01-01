import 'package:flutter/material.dart';

import '../../../services/storage/key_value_store.dart';
import '../../../widgets/common/app_dialog.dart';
import '../../i18n/i18n.dart';

class KeyBackupReminder {
  KeyBackupReminder(this._kv, {DateTime Function()? now})
      : _now = now ?? DateTime.now;

  static const String storageKey = 'nym_key_backup_strong';
  static const Duration again = Duration(days: 3);

  final KeyValueStore _kv;
  final DateTime Function() _now;

  bool due(String pubkey) {
    final saved = (_kv.getString(storageKey) ?? '').split(':');
    if (saved.length != 2 || saved.first != pubkey) return true;
    final until = int.tryParse(saved.last) ?? 0;
    return until > 0 && _now().millisecondsSinceEpoch >= until;
  }

  void done(String pubkey) => _kv.setString(storageKey, '$pubkey:0');

  void later(String pubkey) => _kv.setString(storageKey,
      '$pubkey:${_now().add(again).millisecondsSinceEpoch}');

  Future<bool> ask(BuildContext context, String pubkey) async {
    later(pubkey);
    final answer = await showAppConfirmWithCheckbox(
      context,
      tr('If you backed up your key to Google or Apple with a PIN, replace '
          'that backup now. Someone who gets into your account could guess a '
          'PIN that short. Backups now use a password of at least 12 '
          'characters.'),
      title: tr('Replace your old key backup'),
      okLabel: tr('Replace it'),
      cancelLabel: tr('Not now'),
      checkboxLabel: tr('I have no backup with a PIN'),
    );
    if (!answer.confirmed && answer.checked) done(pubkey);
    return answer.confirmed;
  }
}
