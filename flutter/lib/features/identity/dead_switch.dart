import 'dart:convert';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/constants/storage_keys.dart';
import '../../services/storage/key_value_store.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../../state/settings_provider.dart';
import '../chat_nav/chat_nav.dart';
import '../chat_nav/chat_nav_service.dart';
import '../day_separators/day_labels.dart' show formatLongDate;
import '../i18n/i18n.dart';
import '../i18n/localization_service.dart';
import '../toasts/toast_center.dart';
import '../toasts/toast_model.dart';
import 'delete_account.dart';
import 'panic_wipe.dart';
import 'remote_panic.dart';

typedef SwitchChat = ({String t, String k});

class SwitchState {
  const SwitchState({
    required this.status,
    required this.period,
    required this.due,
    required this.rev,
    this.signedAt = 0,
    this.firedAt = 0,
    this.data = false,
    this.devices = false,
    this.count = 0,
    this.note = '',
  });

  final String status;
  final int period;
  final int due;
  final int rev;
  final int signedAt;
  final int firedAt;
  final bool data;
  final bool devices;
  final int count;
  final String note;

  bool get armed => status == 'armed';
  bool get fired => status == 'fired';
}

class SwitchNote {
  const SwitchNote(this.text, this.chats);
  final String text;
  final List<SwitchChat> chats;
}

class SwitchForm {
  const SwitchForm({
    required this.period,
    this.message = false,
    this.text = '',
    this.chats = const [],
    this.data = false,
    this.devices = false,
  });

  final int period;
  final bool message;
  final String text;
  final List<SwitchChat> chats;
  final bool data;
  final bool devices;
}

class DeadSwitch {
  DeadSwitch._();

  static const int day = 86400;
  static const List<int> periods = [7, 14, 30, 60, 90, 180];
  static const int defaultPeriod = 30;
  static const int maxChats = 10;
  static const int maxText = 4000;
  static const int checkEveryS = 3600;
  static const int resignLocalS = day;
  static const int resignSignerS = 7 * day;

  static final RegExp _hex64 = RegExp(r'^[0-9a-f]{64}$');

  static List<SwitchChat> cleanChats(Iterable<SwitchChat> list) {
    final out = <SwitchChat>[];
    for (final c in list) {
      final ok = c.t == 'dm'
          ? _hex64.hasMatch(c.k)
          : c.t == 'group' && c.k.isNotEmpty && c.k.length <= 128;
      if (!ok || out.contains(c) || out.length >= maxChats) continue;
      out.add(c);
    }
    return out;
  }

  static String _cut(String s) =>
      s.length > maxText ? s.substring(0, maxText) : s;

  static String noteJson(String text, List<SwitchChat> chats) => jsonEncode({
        'v': 1,
        'text': _cut(text),
        'chats': [
          for (final c in cleanChats(chats)) {'t': c.t, 'k': c.k}
        ],
      });

  static SwitchNote? noteParse(String json) {
    try {
      final o = jsonDecode(json);
      if (o is! Map || o['v'] != 1) return null;
      final raw = o['chats'];
      return SwitchNote(
        o['text'] is String ? _cut(o['text'] as String) : '',
        cleanChats([
          if (raw is List)
            for (final c in raw)
              if (c is Map && c['t'] is String && c['k'] is String)
                (t: c['t'] as String, k: c['k'] as String),
        ]),
      );
    } catch (_) {
      return null;
    }
  }

  static SwitchState? fromServer(Object? raw) {
    if (raw is! Map) return null;
    final status = raw['status'];
    if (status != 'armed' && status != 'fired') return null;
    if (raw['due'] is! int || raw['period'] is! int || raw['rev'] is! int) {
      return null;
    }
    int n(String k) => raw[k] is int ? raw[k] as int : 0;
    return SwitchState(
      status: status as String,
      period: n('period'),
      due: n('due'),
      rev: n('rev'),
      signedAt: n('signedAt'),
      firedAt: n('firedAt'),
      data: raw['data'] == true,
      devices: raw['devices'] == true,
      count: n('count'),
      note: raw['note'] is String ? raw['note'] as String : '',
    );
  }

  static bool wantsCheckIn({
    required String pubkey,
    required bool visible,
    required bool online,
    required bool busy,
    required int? last,
    required int now,
  }) =>
      pubkey.isNotEmpty &&
      visible &&
      online &&
      !busy &&
      (last == null || now - last >= checkEveryS || last > now);

  static bool needsResign(SwitchState sw, int nextDue,
      {required bool local, int? loginAt}) {
    if (sw.count == 0 && !sw.devices) return false;
    if (sw.count > 0 && !local) return false;
    if (loginAt != null && sw.signedAt <= loginAt) return true;
    return nextDue - sw.signedAt >= (local ? resignLocalS : resignSignerS);
  }

  static String formError(SwitchForm f) {
    if (!periods.contains(f.period)) return 'Choose how long to wait.';
    if (!f.message && !f.data && !f.devices) {
      return 'Choose what the switch should do.';
    }
    if (f.message) {
      final text = f.text.trim();
      if (text.isEmpty) return 'Write the message to send.';
      if (text.startsWith('/')) {
        return "Commands can't be sent by the switch.";
      }
      if (cleanChats(f.chats).isEmpty) {
        return 'Pick at least one chat to send it to.';
      }
    }
    return '';
  }

  static String errorText(Object e) {
    final code = e is ScheduleApiError ? e.code : '';
    return switch (code) {
      'rev' => tr(
          'The switch was changed on another device. Here is the current one.'),
      'firing' => tr('The switch is going off right now.'),
      'big' => tr('The message or its list of people is too large.'),
      'off' => tr(
          "The dead man's switch isn't available right now. Try again later."),
      _ => tr("That didn't work. Check your connection and try again."),
    };
  }

  static String date(int sec) => formatLongDate(
      DateTime.fromMillisecondsSinceEpoch(sec * 1000),
      LocalizationService.instance.language);

  static String periodLabel(int days) =>
      days == 180 ? tr('6 months') : tr('{n} days', {'n': '$days'});

  static String remind(int due) => tr(
      "Your dead man's switch goes off on {date}. Open Nymchat with this identity before then to stop it.",
      {'date': date(due)});
}

class DeadSwitchHooks {
  const DeadSwitchHooks({
    required this.pubkey,
    required this.localKey,
    required this.visible,
    required this.online,
    required this.busy,
    required this.api,
    required this.build,
    required this.encrypt,
    required this.decrypt,
    required this.mark,
    required this.loginAt,
    required this.knowsGroup,
    required this.now,
    required this.told,
  });

  final String Function() pubkey;
  final bool Function() localKey;
  final bool Function() visible;
  final bool Function() online;
  final bool Function() busy;
  final Future<Map<String, dynamic>> Function(
      String action, Map<String, dynamic> body) api;
  final Future<ScheduleBuild> Function(String key, String text, int at) build;
  final Future<String?> Function(String json) encrypt;
  final Future<String?> Function(String blob) decrypt;
  final Future<Map<String, dynamic>?> Function(int at) mark;
  final int? Function() loginAt;
  final bool Function(String id) knowsGroup;
  final int Function() now;
  final void Function(String text) told;
}

class DeadSwitchService {
  DeadSwitchService(this._kv, this._h);

  final KeyValueStore _kv;
  final DeadSwitchHooks _h;
  bool _busy = false;

  bool get localKey => _h.localKey();

  Map<String, dynamic> _read() {
    final pk = _h.pubkey();
    try {
      final o = jsonDecode(_kv.getString(StorageKeys.deadSwitch) ?? '');
      if (o is Map && o['pk'] == pk) return Map<String, dynamic>.from(o);
    } catch (_) {}
    return {'pk': pk};
  }

  Future<void> _write(Map<String, dynamic> patch) => _kv.setString(
      StorageKeys.deadSwitch,
      jsonEncode({..._read(), ...patch, 'pk': _h.pubkey()}));

  Future<Map<String, dynamic>> _payload({
    required bool message,
    required String text,
    required List<SwitchChat> chats,
    required bool devices,
    required int due,
  }) async {
    final events = <Map<String, dynamic>>[];
    final relays = <String>{};
    if (message) {
      for (final c in chats) {
        final built =
            await _h.build(scheduleChatKey({'t': c.t, 'k': c.k}), text, due);
        events.addAll(built.events);
        relays.addAll(built.relays);
      }
    }
    Map<String, dynamic>? mark;
    if (devices) {
      final m = await _h.mark(due);
      if (m == null) throw StateError('sign');
      mark = {'at': m['created_at'], 'id': m['id'], 'sig': m['sig']};
    }
    return {
      'at': due,
      'events': events,
      'relays': scheduleRelays(relays.toList()),
      'remind': DeadSwitch.remind(due),
      'mark': ?mark,
    };
  }

  Future<SwitchNote?> openNote(SwitchState? sw) async {
    if (sw == null || sw.note.isEmpty) return null;
    try {
      final json = await _h.decrypt(sw.note);
      return json == null ? null : DeadSwitch.noteParse(json);
    } catch (_) {
      return null;
    }
  }

  Future<SwitchState?> load() async =>
      DeadSwitch.fromServer((await _h.api('switch-get', const {}))['switch']);

  Future<SwitchState?> save(SwitchForm f, {int rev = 0}) async {
    final pk = _h.pubkey();
    final due = _h.now() + f.period * DeadSwitch.day;
    final chats = DeadSwitch.cleanChats(f.chats);
    final body = {
      ...await _payload(
          message: f.message,
          text: f.text.trim(),
          chats: chats,
          devices: f.devices,
          due: due),
      'period': f.period,
      'data': f.data,
      'rev': rev,
    };
    if (f.message) {
      final note = await _h.encrypt(DeadSwitch.noteJson(f.text.trim(), chats));
      if (note == null) throw StateError('encrypt');
      body['note'] = note;
    }
    if (_h.pubkey() != pk) throw StateError('identity');
    final sw =
        DeadSwitch.fromServer((await _h.api('switch-set', body))['switch']);
    if (_h.pubkey() == pk) await _write({'last': _h.now(), 'on': true});
    return sw;
  }

  Future<void> turnOff() async {
    await _h.api('switch-off', const {});
    await _write({'on': false});
  }

  Future<SwitchState?> checkIn({bool force = false}) async {
    final pk = _h.pubkey();
    final mem = _read();
    final last = mem['last'];
    if (!DeadSwitch.wantsCheckIn(
      pubkey: pk,
      visible: _h.visible(),
      online: _h.online(),
      busy: _busy || _h.busy(),
      last: force || last is! int ? null : last,
      now: _h.now(),
    )) {
      return null;
    }
    _busy = true;
    try {
      var sw = await load();
      if (_h.pubkey() != pk) return null;
      if (sw != null && sw.armed) {
        final due = _h.now() + sw.period * DeadSwitch.day;
        final plain = <String, dynamic>{'remind': DeadSwitch.remind(due)};
        var body = plain;
        if (DeadSwitch.needsResign(sw, due,
            local: _h.localKey(), loginAt: _h.loginAt())) {
          try {
            final note = sw.count > 0 ? await openNote(sw) : null;
            final known = [
              for (final c in note?.chats ?? const <SwitchChat>[])
                if (c.t == 'dm' || _h.knowsGroup(c.k)) c,
            ];
            if (sw.count == 0 || known.isNotEmpty) {
              body = {
                ...await _payload(
                    message: sw.count > 0,
                    text: note?.text ?? '',
                    chats: known,
                    devices: sw.devices,
                    due: due),
                'rev': sw.rev,
              };
            }
          } catch (_) {
            body = plain;
          }
        }
        if (_h.pubkey() != pk) return null;
        Map<String, dynamic> res;
        try {
          res = await _h.api('switch-checkin', body);
        } catch (_) {
          if (identical(body, plain)) rethrow;
          res = await _h.api('switch-checkin', plain);
        }
        sw = DeadSwitch.fromServer(res['switch']);
      }
      if (_h.pubkey() != pk) return null;
      await _write({'last': _h.now(), 'on': sw?.armed ?? false});
      if (sw != null && sw.fired && mem['told'] != sw.firedAt) {
        await _write({'told': sw.firedAt});
        _h.told(tr("Your dead man's switch went off on {date}. It is off now.",
            {'date': DeadSwitch.date(sw.firedAt)}));
      }
      return sw;
    } catch (_) {
      return null;
    } finally {
      _busy = false;
    }
  }
}

final deadSwitchProvider = Provider<DeadSwitchService>((ref) {
  NostrController nostr() => ref.read(nostrControllerProvider);
  final kv = ref.watch(keyValueStoreProvider);
  return DeadSwitchService(
    kv,
    DeadSwitchHooks(
      pubkey: () => nostr().identity?.pubkey ?? '',
      localKey: () => nostr().scheduleNoteKeyLocal,
      visible: () {
        final s = WidgetsBinding.instance.lifecycleState;
        return s == null || s == AppLifecycleState.resumed;
      },
      online: () => ref.read(appStateProvider).connectedRelays > 0,
      busy: () => PanicWipe.inProgress || DeleteAccountRun.inProgress,
      api: (action, body) => nostr().scheduleApi(action, body),
      build: (key, text, at) =>
          nostr().buildScheduledEvents(key, text, at, null, noExpiry: true),
      encrypt: (json) => nostr().encryptScheduleNote(json),
      decrypt: (blob) => nostr().decryptScheduleNote(blob),
      mark: (at) => nostr().signDeletionMark(at),
      loginAt: () => RemotePanicPrefs.loginAt(kv),
      knowsGroup: (id) =>
          ref.read(appStateProvider.notifier).groupById(id) != null,
      now: RemotePanicSignals.nowSec,
      told: (text) => showToast(text, kind: ToastKind.info),
    ),
  );
});
