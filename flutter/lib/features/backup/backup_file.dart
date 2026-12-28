import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:pointycastle/export.dart'
    show
        AEADParameters,
        AESEngine,
        GCMBlockCipher,
        HMac,
        KeyParameter,
        PBKDF2KeyDerivator,
        Pbkdf2Parameters,
        SHA256Digest;

import '../../core/utils/isolate_gate.dart';

const String kBackupFormat = 'nymchat-backup';
const int kBackupVersion = 1;
const String kBackupKdf = 'PBKDF2-SHA256';
const int kBackupIterations = 600000;
const String _aad = 'nymchat-backup:1';
const int kBackupMinPassword = 8;
const int kBackupMaxFile = 5 * 1024 * 1024;
const int _maxList = 5000;

const List<String> kBackupPeople = [
  'friends',
  'blockedUsers',
  'blockedKeywords',
];

const List<String> kBackupChannels = [
  'userJoinedChannels',
  'pinnedChannels',
  'hiddenChannels',
  'blockedChannels',
  'pinnedLandingChannel',
  'columnsLayout',
  'sidebarSectionOrder',
  'hideNonPinned',
  'sortByProximity',
];

const List<String> kBackupSettings = [
  'acceptCalls',
  'acceptPMs',
  'addedRelays',
  'appVerifiedFilter',
  'autoscroll',
  'backgroundConnectivity',
  'backgroundConnectivityChosen',
  'blockedEmojiPacks',
  'blockedRelays',
  'blurOthersImages',
  'botMaxRuns',
  'botProModel',
  'cachePMs',
  'channelCounts',
  'chatLayout',
  'chatViewMode',
  'colorMode',
  'colorfulMessages',
  'columnsWallpaper',
  'coverTraffic',
  'dateFormat',
  'dmForwardSecrecyEnabled',
  'dmTTLSeconds',
  'emojiCategoryFavorites',
  'emojiPackFavorites',
  'eventToasts',
  'favoriteGifs',
  'filterPacks',
  'firstMsgFilter',
  'gesturesEnabled',
  'groupChatPMOnlyMode',
  'groupNotifyMentionsOnly',
  'hidePreviews',
  'highContrast',
  'hoverActions',
  'keepCallHistory',
  'keepServerHistory',
  'largeTargets',
  'lowDataMode',
  'meshCover',
  'meshGateway',
  'meshPrefer',
  'meshWifi',
  'nickStyle',
  'notificationsEnabled',
  'notifyFriendsOnly',
  'powDifficulty',
  'pubkeyFormat',
  'readReceiptsEnabled',
  'readReceiptsScope',
  'recentEmojis',
  'showStatus',
  'showTimestamps',
  'sidebarChannelsMode',
  'sound',
  'spamFilterAggressive',
  'spamFilterEnabled',
  'streetDetail',
  'strictForwardSecrecy',
  'swipeLeftAction',
  'swipeReactEmoji',
  'swipeRightAction',
  'swipeThreshold',
  'syncMLSHistory',
  'textSize',
  'theme',
  'threadNotifyMentionsOnly',
  'threadsEnabled',
  'timeFormat',
  'translateFavoriteLanguages',
  'translateLanguage',
  'transparencyEnabled',
  'typingIndicatorsEnabled',
  'typingIndicatorsScope',
  'uiLanguage',
  'voiceSpeed',
  'wallpaperCustomUrl',
  'wallpaperType',
];

const Map<String, String> kBackupLists = {
  'friends': '',
  'blockedUsers': '',
  'blockedKeywords': '',
  'userJoinedChannels': '',
  'pinnedChannels': '',
  'hiddenChannels': '',
  'blockedChannels': '',
  'translateFavoriteLanguages': '',
  'emojiPackFavorites': '',
  'emojiCategoryFavorites': '',
  'favoriteGifs': 'url',
  'blockedEmojiPacks': 'coord',
};

const Map<String, String> kBackupStamps = {
  'addedRelays': 'addedRelays',
  'colorfulMessages': 'colorfulMessages',
  'firstMsgFilter': 'spamFilter',
  'hidePreviews': 'hidePreviews',
  'highContrast': 'highContrast',
  'keepCallHistory': 'keepCallHistory',
  'largeTargets': 'largeTargets',
  'pubkeyFormat': 'pubkeyFormat',
  'sidebarChannelsMode': 'sidebarChannelsMode',
  'spamFilterAggressive': 'spamFilter',
  'spamFilterEnabled': 'spamFilter',
  'swipeReactEmoji': 'swipeReactEmoji',
  'voiceSpeed': 'voiceSpeed',
};

const Map<String, int> _profileLimits = {
  'name': 80,
  'about': 1000,
  'picture': 2048,
  'banner': 2048,
  'lud16': 320,
};

const List<String> kBackupParts = [
  'profile',
  'people',
  'settings',
  'channels',
  'chats',
];

final RegExp _pk = RegExp(r'^[0-9a-f]{64}$');
final RegExp _http = RegExp(r'^https?://', caseSensitive: false);

enum BackupProblem {
  notABackup,
  tooLarge,
  newer,
  damaged,
  wrongPassword,
  shortPassword,
}

class BackupException implements Exception {
  const BackupException(this.problem);

  final BackupProblem problem;

  @override
  String toString() => 'BackupException(${problem.name})';
}

typedef BackupSummary = ({
  int at,
  String name,
  int profile,
  int friends,
  int blocked,
  int keywords,
  int channels,
  int settings,
  int folders,
  int saved,
  int pins,
});

bool backupPasswordOk(String password) =>
    password.runes.length >= kBackupMinPassword;

Uint8List _key(String password, Uint8List salt) =>
    (PBKDF2KeyDerivator(HMac(SHA256Digest(), 64))
          ..init(Pbkdf2Parameters(salt, kBackupIterations, 32)))
        .process(Uint8List.fromList(utf8.encode(password)));

GCMBlockCipher _cipher(bool forward, Uint8List key, Uint8List iv) =>
    GCMBlockCipher(AESEngine())
      ..init(
          forward,
          AEADParameters(KeyParameter(key), 128, iv,
              Uint8List.fromList(utf8.encode(_aad))));

String _sealSync(List<Object> a) {
  final password = a[0] as String;
  final plain = a[1] as String;
  final salt = a[2] as Uint8List;
  final iv = a[3] as Uint8List;
  final data = _cipher(true, _key(password, salt), iv)
      .process(Uint8List.fromList(utf8.encode(plain)));
  return jsonEncode({
    'format': kBackupFormat,
    'v': kBackupVersion,
    'kdf': kBackupKdf,
    'iterations': kBackupIterations,
    'salt': base64.encode(salt),
    'iv': base64.encode(iv),
    'data': base64.encode(data),
  });
}

String? _openSync(List<Object> a) {
  final key = _key(a[0] as String, a[1] as Uint8List);
  final Uint8List plain;
  try {
    plain = _cipher(false, key, a[2] as Uint8List).process(a[3] as Uint8List);
  } catch (_) {
    return null;
  }
  try {
    return utf8.decode(plain);
  } catch (_) {
    return '';
  }
}

Uint8List _random(int n) {
  final r = Random.secure();
  return Uint8List.fromList(List<int>.generate(n, (_) => r.nextInt(256)));
}

Future<String> sealBackup(Map<String, dynamic> payload, String password,
    {Uint8List? salt, Uint8List? iv}) async {
  if (!backupPasswordOk(password)) {
    throw const BackupException(BackupProblem.shortPassword);
  }
  return gatedCompute(_sealSync, <Object>[
    password,
    jsonEncode(payload),
    salt ?? _random(16),
    iv ?? _random(12),
  ]);
}

Uint8List? _unb64(Object? text) {
  if (text is! String) return null;
  try {
    return base64.decode(base64.normalize(text));
  } catch (_) {
    return null;
  }
}

({Uint8List salt, Uint8List iv, Uint8List data}) readBackupFile(String text) {
  if (text.length > kBackupMaxFile) {
    throw const BackupException(BackupProblem.tooLarge);
  }
  Object? o;
  try {
    o = jsonDecode(text.startsWith('\uFEFF') ? text.substring(1) : text);
  } catch (_) {
    throw const BackupException(BackupProblem.notABackup);
  }
  if (o is! Map || o['format'] != kBackupFormat) {
    throw const BackupException(BackupProblem.notABackup);
  }
  final v = o['v'];
  if (v is num && v > kBackupVersion) {
    throw const BackupException(BackupProblem.newer);
  }
  final salt = _unb64(o['salt']);
  final iv = _unb64(o['iv']);
  final data = _unb64(o['data']);
  if (v != kBackupVersion ||
      o['kdf'] != kBackupKdf ||
      o['iterations'] != kBackupIterations ||
      salt == null ||
      salt.length != 16 ||
      iv == null ||
      iv.length != 12 ||
      data == null ||
      data.length < 17) {
    throw const BackupException(BackupProblem.damaged);
  }
  return (salt: salt, iv: iv, data: data);
}

Future<Map<String, dynamic>> openBackup(String text, String password) async {
  final f = readBackupFile(text);
  if (password.isEmpty) {
    throw const BackupException(BackupProblem.wrongPassword);
  }
  final plain = await gatedCompute(
      _openSync, <Object>[password, f.salt, f.iv, f.data]);
  if (plain == null) {
    throw const BackupException(BackupProblem.wrongPassword);
  }
  Object? o;
  try {
    o = jsonDecode(plain);
  } catch (_) {
    throw const BackupException(BackupProblem.damaged);
  }
  final v = o is Map ? o['v'] : null;
  if (o is! Map || v is! num) {
    throw const BackupException(BackupProblem.damaged);
  }
  if (v > kBackupVersion) throw const BackupException(BackupProblem.newer);
  return cleanBackup(o);
}

List<dynamic> _cleanList(String name, Object? list, String self) {
  final field = kBackupLists[name]!;
  final people = name == 'friends' || name == 'blockedUsers';
  final seen = <String>{};
  final out = <dynamic>[];
  for (final el in list is List ? list : const []) {
    final key = field.isEmpty ? el : (el is Map ? el[field] : null);
    if (key is! String ||
        key.isEmpty ||
        key.length > 2048 ||
        seen.contains(key)) {
      continue;
    }
    if (people && (!_pk.hasMatch(key) || key == self)) continue;
    seen.add(key);
    out.add(el);
    if (out.length >= _maxList) break;
  }
  return out;
}

Map<String, dynamic> _cleanProfile(Object? p) {
  final out = <String, dynamic>{};
  if (p is! Map) return out;
  _profileLimits.forEach((k, max) {
    final raw = p[k];
    final v = raw is String ? raw.trim() : '';
    if (v.isEmpty || v.length > max) return;
    if ((k == 'picture' || k == 'banner') && !_http.hasMatch(v)) return;
    out[k] = v;
  });
  return out;
}

Map<String, dynamic> _pick(Object? src, List<String> keys) {
  final out = <String, dynamic>{};
  if (src is! Map) return out;
  for (final k in keys) {
    final v = src[k];
    if (v == null) continue;
    if (kBackupLists.containsKey(k)) {
      final list = _cleanList(k, v, '');
      if (list.isNotEmpty) out[k] = list;
    } else if (k == 'blockedRelays') {
      final items = v is Map ? v['items'] : null;
      if (items is Map && items.isNotEmpty) {
        out[k] = <String, dynamic>{
          ...(v as Map).cast<String, dynamic>(),
          'removed': <String, dynamic>{},
        };
      }
    } else {
      out[k] = v;
    }
  }
  return out;
}

Map<String, dynamic>? _stripped(Object? state, List<String> gone) {
  if (state is! Map) return null;
  final out = Map<String, dynamic>.from(state);
  for (final k in gone) {
    if (out.containsKey(k)) out[k] = <String, dynamic>{};
  }
  return out;
}

Map<String, dynamic> cleanBackup(Map<dynamic, dynamic> o) {
  final at = o['at'];
  final out = <String, dynamic>{
    'v': kBackupVersion,
    'at': at is num && at.isFinite && at > 0 ? at.floor() : 0,
    'profile': _cleanProfile(o['profile']),
    'people': _pick(o['people'], kBackupPeople),
    'channels': _pick(o['channels'], kBackupChannels),
    'settings': _pick(o['settings'], kBackupSettings),
  };
  final folders = _stripped(o['folders'], const ['removed', 'deleted']);
  final saved = _stripped(o['saved'], const ['removed']);
  final pins = _stripped(o['pins'], const ['removed']);
  final f = folders?['folders'];
  final s = saved?['items'];
  final p = pins?['items'];
  if (f is Map && f.isNotEmpty) out['folders'] = folders;
  if (s is List && s.isNotEmpty) out['saved'] = saved;
  if (p is Map && p.isNotEmpty) out['pins'] = pins;
  return out;
}

Map<String, dynamic> packBackup(Map<String, dynamic> src, int nowMs) =>
    cleanBackup({
      'v': kBackupVersion,
      'at': nowMs,
      'profile': src['profile'],
      'people': src['settings'],
      'channels': src['settings'],
      'settings': src['settings'],
      'folders': src['folders'],
      'saved': src['saved'],
      'pins': src['pins'],
    });

Map<String, dynamic> _section(Map<String, dynamic> p, String k) =>
    (p[k] as Map).cast<String, dynamic>();

BackupSummary backupSummary(Map<String, dynamic> p) {
  int n(Object? v) => v is List ? v.length : 0;
  final people = _section(p, 'people');
  final channels = _section(p, 'channels');
  final profile = _section(p, 'profile');
  final folders = p['folders'];
  final saved = p['saved'];
  final pins = p['pins'];
  return (
    at: p['at'] as int,
    name: profile['name'] as String? ?? '',
    profile: profile.length,
    friends: n(people['friends']),
    blocked: n(people['blockedUsers']),
    keywords: n(people['blockedKeywords']),
    channels: {
      ...(channels['userJoinedChannels'] as List? ?? const []),
      ...(channels['pinnedChannels'] as List? ?? const []),
    }.length,
    settings: _section(p, 'settings').length,
    folders: folders is Map ? (folders['folders'] as Map).length : 0,
    saved: saved is Map ? (saved['items'] as List).length : 0,
    pins: pins is Map ? (pins['items'] as Map).length : 0,
  );
}

List<String> backupPartsIn(Map<String, dynamic> p) {
  final s = backupSummary(p);
  final has = <String, bool>{
    'profile': s.profile > 0,
    'people': _section(p, 'people').isNotEmpty,
    'settings': s.settings > 0,
    'channels': _section(p, 'channels').isNotEmpty,
    'chats': s.folders + s.saved + s.pins > 0,
  };
  return [
    for (final k in kBackupParts)
      if (has[k]!) k,
  ];
}

Map<String, dynamic> backupPlan(
  Map<String, dynamic> p,
  int now, {
  Iterable<String>? parts,
  String self = '',
  Map<String, dynamic> current = const {},
  Iterable<String> groups = const [],
}) {
  final want = {...(parts ?? backupPartsIn(p))};
  final src = <String, dynamic>{
    if (want.contains('people')) ..._section(p, 'people'),
    if (want.contains('channels')) ..._section(p, 'channels'),
    if (want.contains('settings')) ..._section(p, 'settings'),
  };
  final settings = <String, dynamic>{};
  src.forEach((k, v) {
    if (kBackupLists.containsKey(k)) {
      final have = current[k];
      settings[k] =
          _cleanList(k, [...(have is List ? have : const []), ...(v as List)], self);
    } else if (k == 'columnsLayout') {
      if (v is! List) return;
      final cols = [
        for (final d in v)
          if (d is Map &&
              (d['type'] != 'group' || groups.contains(d['groupId'])) &&
              !(d['type'] == 'pm' && d['pubkey'] == self))
            d,
      ];
      if (cols.isNotEmpty) settings[k] = cols;
    } else {
      settings[k] = v;
    }
    final stamp = kBackupStamps[k];
    if (stamp != null) settings['${stamp}Ts'] = now;
  });
  return {
    'profile': want.contains('profile')
        ? Map<String, dynamic>.of(_section(p, 'profile'))
        : <String, dynamic>{},
    'settings': settings,
    if (want.contains('chats'))
      for (final k in const ['folders', 'saved', 'pins'])
        if (p[k] != null) k: p[k],
  };
}

String backupFileName(DateTime local) {
  String two(int n) => n.toString().padLeft(2, '0');
  return 'nymchat-backup-${local.year.toString().padLeft(4, '0')}-'
      '${two(local.month)}-${two(local.day)}.json';
}
