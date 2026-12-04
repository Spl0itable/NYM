import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/widgets.dart' show StringCharacters;

import '../../services/mesh/noise/noise_crypto.dart';

class BitchatReaction {
  const BitchatReaction(this.shortId, this.emoji);
  final String shortId;
  final String emoji;

  @override
  bool operator ==(Object other) => other is BitchatReaction && other.shortId == shortId && other.emoji == emoji;

  @override
  int get hashCode => Object.hash(shortId, emoji);
}

class BitchatReact {
  const BitchatReact._();

  static const String prefix = '[react:';
  static const int shortIdLength = 8;
  static const int _minBytes = 11;
  static const int _maxTarget = 16;
  static const int _maxEmoji = 4;
  static const List<String> _prefixUnits = ['[', 'r', 'e', 'a', 'c', 't', ':'];
  static const int _maxGraphemes = 7 + _maxTarget + 1 + _maxEmoji + 1;
  static const String _bitcoin = '\u20BF';

  static const String _strictUnit =
      r'(?:[\u{1F1E0}-\u{1F1FF}]{2})|(?:[#*0-9]\u{FE0F}?\u{20E3})|'
      r'(?:(?:\p{Emoji_Presentation}|\p{Extended_Pictographic})'
      r'(?:\u{FE0F}|\u{FE0E})?(?:[\u{1F3FB}-\u{1F3FF}])?'
      r'(?:\u{200D}(?:\p{Emoji_Presentation}|\p{Extended_Pictographic})'
      r'(?:\u{FE0F}|\u{FE0E})?(?:[\u{1F3FB}-\u{1F3FF}])?)*)'
      r'(?:[\u{E0020}-\u{E007E}]+\u{E007F})?';
  static final RegExp _strict = RegExp('^(?:$_strictUnit)\$', unicode: true);

  static bool _isSwiftSpace(int c) =>
      c == 0x20 ||
      (c >= 0x09 && c <= 0x0D) ||
      c == 0x85 ||
      c == 0xA0 ||
      c == 0x1680 ||
      (c >= 0x2000 && c <= 0x200A) ||
      c == 0x2028 ||
      c == 0x2029 ||
      c == 0x202F ||
      c == 0x205F ||
      c == 0x3000;

  static String swiftTrim(String s) {
    var a = 0;
    var b = s.length;
    while (a < b && _isSwiftSpace(s.codeUnitAt(a))) {
      a++;
    }
    while (b > a && _isSwiftSpace(s.codeUnitAt(b - 1))) {
      b--;
    }
    return (a == 0 && b == s.length) ? s : s.substring(a, b);
  }

  static bool _hasMinBytes(String s) {
    var n = 0;
    for (var i = 0; i < s.length; i++) {
      final c = s.codeUnitAt(i);
      if (c < 0x80) {
        n += 1;
      } else if (c < 0x800) {
        n += 2;
      } else if (c >= 0xD800 && c <= 0xDBFF) {
        n += 4;
        i++;
      } else {
        n += 3;
      }
      if (n >= _minBytes) return true;
    }
    return false;
  }

  static bool isStrictReactionEmoji(String e) => e == _bitcoin || _strict.hasMatch(e);

  static BitchatReaction? parse(String content) {
    if (content.length < 3 || !_hasMinBytes(content)) return null;
    var i = 0;
    while (i < content.length) {
      final c = content.codeUnitAt(i);
      if (c == 0x20 || c == 0x09 || c == 0x0A || c == 0x0D) {
        i++;
      } else {
        break;
      }
    }
    if (i >= content.length) return null;
    final first = content.codeUnitAt(i);
    if (first < 0x80 && first != 0x5B) return null;
    if (first == 0x5B && !content.startsWith(prefix, i)) return null;
    final trimmed = swiftTrim(content);
    if (!trimmed.startsWith(prefix) || trimmed.codeUnitAt(trimmed.length - 1) != 0x5D) return null;
    final g = trimmed.characters.take(_maxGraphemes + 1).toList(growable: false);
    if (g.length > _maxGraphemes || g.length < _prefixUnits.length + 1) return null;
    for (var k = 0; k < _prefixUnits.length; k++) {
      if (g[k] != _prefixUnits[k]) return null;
    }
    if (g.last != ']') return null;
    final inner = g.sublist(_prefixUnits.length, g.length - 1);
    final sep = inner.indexOf(':');
    if (sep < 1 || sep > _maxTarget) return null;
    final emoji = inner.sublist(sep + 1);
    if (emoji.isEmpty || emoji.length > _maxEmoji) return null;
    return BitchatReaction(inner.sublist(0, sep).join(), emoji.join());
  }

  static String _shortId(String id) => id.characters.take(shortIdLength).toString();

  static String encode(String targetId, String emoji) => '$prefix${_shortId(targetId)}:${swiftTrim(emoji)}]';

  static bool matches(String id, String shortId) {
    if (shortId.isEmpty) return false;
    if (shortId.length != (id.length < shortIdLength ? id.length : shortIdLength)) return false;
    return id.toLowerCase().startsWith(shortId.toLowerCase());
  }

  static String meshStableId(String senderHex16, int tsMs, String content) {
    final input = '${senderHex16.toLowerCase()}|$tsMs|${swiftTrim(content)}';
    final digest = NoiseCrypto.sha256(Uint8List.fromList(utf8.encode(input)));
    final hex = StringBuffer();
    for (var k = 0; k < 16; k++) {
      hex.write(digest[k].toRadixString(16).padLeft(2, '0'));
    }
    return hex.toString();
  }
}
