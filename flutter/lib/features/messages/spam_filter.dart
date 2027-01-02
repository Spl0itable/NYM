/// Heuristic content spam filter; unicode patterns use `\u` escapes to match the JS exactly.
library;

import 'package:flutter/foundation.dart' show visibleForTesting;

/// Pure static detector; gate booleans default to `true` like the PWA.
class SpamFilter {
  SpamFilter._();

  static final RegExp _rxOnlyAlphaNum = RegExp(r'^[a-zA-Z0-9]+$');

  // Splits on whitespace (including unicode spaces), ASCII and CJK punctuation, and newlines.
  static final RegExp _rxWordSplit = RegExp(
      '[\\s\u3000\u2000-\u200B\u0020\u00A0.,;!?\u3002\u3001\uFF0C\uFF1B\uFF01\uFF1F\n]');

  static final RegExp _rxLnInvoice =
      RegExp(r'^ln(bc|tb|ts)', caseSensitive: false);
  static final RegExp _rxCashu = RegExp(r'^(cashu|scash)', caseSensitive: false);
  static final RegExp _rxNostrBech = RegExp(
      r'^(npub|nsec|note|nevent|naddr|nprofile)1[a-z0-9]+$',
      caseSensitive: false);
  static final RegExp _rxHex64Full = RegExp(r'^[0-9a-fA-F]{64}$');

  /// Domains stripped from text rather than dropping the message, which would hide the conversation around it.
  static const List<String> maliciousDomains = ['glub.chat'];

  /// Scheme, subdomains and trailing path optional, so full URLs and bare domains both go.
  static final RegExp _rxMaliciousDomain = RegExp(
    '(?:https?:\\/\\/)?(?:[\\w-]+\\.)*(?:'
    '${maliciousDomains.map((d) => d.replaceAll('.', '\\.')).join('|')}'
    ')\\b(?:\\/[^\\s]*)?',
    caseSensitive: false,
  );
  static final RegExp _rxMaliciousHint = RegExp(
    maliciousDomains.map((d) => d.replaceAll('.', '\\.')).join('|'),
    caseSensitive: false,
  );
  static final RegExp _rxDoubleSpace = RegExp(r'[ \t]{2,}');
  static final RegExp _rxSpaceBeforePunct = RegExp(r'[ \t]+([.,!?;:])');

  /// Removes known-malicious domains, leaving the rest of the message intact.
  static String stripMaliciousDomains(String content) {
    if (content.isEmpty ||
        !_rxMaliciousHint.hasMatch(content) ||
        !_rxMaliciousDomain.hasMatch(content)) {
      return content;
    }
    return content
        .replaceAll(_rxMaliciousDomain, '')
        // Collapse the gap the link leaves behind.
        .replaceAll(_rxDoubleSpace, ' ')
        .replaceAllMapped(_rxSpaceBeforePunct, (m) => m[1]!)
        .trim();
  }

  @visibleForTesting
  static int debugChecks = 0;

  static const int _verdictCap = 5000;
  static final Map<String, (String, bool, bool, bool)> _verdicts =
      <String, (String, bool, bool, bool)>{};

  static void clearVerdicts() => _verdicts.clear();

  static bool isSpamMessageFor(
    String id,
    Object? content, {
    bool enabled = true,
    bool aggressive = true,
  }) {
    if (id.isEmpty || content is! String) {
      return isSpamMessage(content, enabled: enabled, aggressive: aggressive);
    }
    final hit = _verdicts[id];
    if (hit != null &&
        hit.$2 == enabled &&
        hit.$3 == aggressive &&
        hit.$1 == content) {
      return hit.$4;
    }
    final verdict =
        isSpamMessage(content, enabled: enabled, aggressive: aggressive);
    if (hit == null && _verdicts.length >= _verdictCap) {
      _verdicts.remove(_verdicts.keys.first);
    }
    _verdicts[id] = (content, enabled, aggressive, verdict);
    return verdict;
  }

  static bool isSpamMessage(
    Object? content, {
    bool enabled = true,
    bool aggressive = true,
  }) {
    debugChecks++;
    if (enabled == false) return false;
    if (content is! String) return false;

    final trimmed = content.trim();

    if (trimmed.contains('["client","chorus"]')) return true;

    if (aggressive == false) return false;

    if (trimmed.length < 6) return false;

    if (trimmed.contains('://') || trimmed.startsWith('www.')) return false;
    if (_rxLnInvoice.hasMatch(trimmed)) return false;
    if (_rxCashu.hasMatch(trimmed)) return false;
    if (_rxNostrBech.hasMatch(trimmed)) return false;
    if (_rxHex64Full.hasMatch(trimmed)) return false;
    if (trimmed.contains('```') || trimmed.contains('`')) return false;
    if (trimmed.startsWith('data:image')) return false;

    final filteredWords =
        trimmed.split(_rxWordSplit).where((w) => w.isNotEmpty).toList();
    var longestWord = 0;
    for (final w in filteredWords) {
      if (w.length > longestWord) longestWord = w.length;
    }

    if (longestWord > 100) {
      final hasOnlyAlphaNumeric = _rxOnlyAlphaNum.hasMatch(trimmed);
      if (hasOnlyAlphaNumeric && trimmed.length > 100) return true;

      String? longWord;
      for (final w in filteredWords) {
        if (w.length > 100) {
          longWord = w;
          break;
        }
      }
      if (longWord != null && _rxOnlyAlphaNum.hasMatch(longWord)) {
        final charFreq = <String, int>{};
        for (final char in longWord.split('')) {
          charFreq[char] = (charFreq[char] ?? 0) + 1;
        }
        final frequencies = charFreq.values.toList();
        final avgFreq = longWord.length / charFreq.keys.length;
        var sumSq = 0.0;
        for (final freq in frequencies) {
          final d = freq - avgFreq;
          sumSq += d * d;
        }
        final variance = sumSq / frequencies.length;
        if (variance < 2 && longWord.length > 100) return true;
      }
    }

    return false;
  }
}
