import 'dart:convert';

import 'package:intl/intl.dart';

import '../i18n/i18n.dart';
import '../messages/format/discord_timestamp.dart';

class LnInvoiceInfo {
  const LnInvoiceInfo({
    required this.pr,
    required this.sats,
    required this.note,
    required this.createdAt,
    required this.expiresAt,
    required this.test,
  });

  final String pr;
  final double? sats;
  final String note;
  final int createdAt;
  final int expiresAt;
  final bool test;

  bool expired([DateTime? now]) =>
      expiresAt * 1000 <= (now ?? DateTime.now()).millisecondsSinceEpoch;
}

const String _charset = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const int _maxLength = 2400;
const double _maxSats = 21e14;
const int _maxExpiry = 10000000000;
const int _signatureWords = 104;
const int _timestampWords = 7;
const int _noteMax = 280;

final RegExp rxLnInvoiceTrigger = RegExp(
    r'ln(?:bcrt|bc|tbs|tb)(?:\d+[munp]?)?1[02-9ac-hj-np-z]{100,}',
    caseSensitive: false);

final RegExp _rxToken = RegExp(
    r'''(?<![\w/.#=&?"'-])(?:lightning:(?://)?)?(ln(?:bcrt|bc|tbs|tb)(?:\d+[munp]?)?1[02-9ac-hj-np-z]{100,})(?![\w-])''',
    caseSensitive: false);

final RegExp _rxScheme = RegExp(r'^lightning:(?://)?', caseSensitive: false);
final RegExp _rxHrp = RegExp(r'^ln(bcrt|bc|tbs|tb)(?:(\d{1,15})([munp]?))?$');
final RegExp _rxInvisible = RegExp(
    '[\\x00-\\x1F\\x7F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFDD0-\uFDEF\uFFFD]');

int _polymod(Iterable<int> values) {
  var chk = 1;
  for (final v in values) {
    final top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    if (top & 1 != 0) chk ^= 0x3b6a57b2;
    if (top & 2 != 0) chk ^= 0x26508e6d;
    if (top & 4 != 0) chk ^= 0x1ea119fa;
    if (top & 8 != 0) chk ^= 0x3d4233dd;
    if (top & 16 != 0) chk ^= 0x2a1462b3;
  }
  return chk;
}

int _number(List<int> words) {
  var n = 0;
  for (final w in words) {
    n = n * 32 + w;
    if (n > _maxExpiry * 32) return n;
  }
  return n;
}

String _noteOf(List<int> words) {
  final bytes = <int>[];
  var acc = 0;
  var bits = 0;
  for (final w in words) {
    acc = ((acc << 5) | w) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.add((acc >> bits) & 0xff);
    }
  }
  final text = utf8
      .decode(bytes, allowMalformed: true)
      .replaceAll(_rxInvisible, ' ')
      .replaceAll(RegExp(r'\s+'), ' ')
      .trim();
  final chars = text.runes.toList();
  if (chars.length <= _noteMax) return text;
  return '${String.fromCharCodes(chars.take(_noteMax - 1)).trimRight()}…';
}

({bool ok, double? sats}) _amount(String? digits, String? unit) {
  if (digits == null || digits.isEmpty) return (ok: true, sats: null);
  if (unit == 'p' && !digits.endsWith('0')) return (ok: false, sats: null);
  final n = double.parse(digits);
  final sats = switch (unit) {
    'm' => n * 100000,
    'u' => n * 100,
    'n' => n / 10,
    'p' => n / 10000,
    _ => n * 100000000,
  };
  if (!(sats > 0) || sats > _maxSats) return (ok: false, sats: null);
  final rounded = (sats * 1000).roundToDouble() / 1000;
  return (ok: true, sats: rounded < 0.001 ? 0.001 : rounded);
}

LnInvoiceInfo? decodeLnInvoice(String raw) {
  var pr = raw.trim().replaceFirst(_rxScheme, '');
  if (pr.length > _maxLength ||
      (pr != pr.toLowerCase() && pr != pr.toUpperCase())) {
    return null;
  }
  pr = pr.toLowerCase();
  final sep = pr.lastIndexOf('1');
  if (sep < 4) return null;
  final hrp = pr.substring(0, sep);
  final m = _rxHrp.firstMatch(hrp);
  if (m == null) return null;
  final words = <int>[];
  for (var i = sep + 1; i < pr.length; i++) {
    final v = _charset.indexOf(pr[i]);
    if (v < 0) return null;
    words.add(v);
  }
  if (words.length < _timestampWords + _signatureWords + 6) return null;
  final check = _polymod([
    for (final u in hrp.codeUnits) u >> 5,
    0,
    for (final u in hrp.codeUnits) u & 31,
    ...words,
  ]);
  if (check != 1) return null;
  final amount = _amount(m[2], m[3]);
  if (!amount.ok) return null;
  final data = words.sublist(0, words.length - 6 - _signatureWords);
  final createdAt = _number(data.sublist(0, _timestampWords));
  String? note;
  int? expiry;
  var at = _timestampWords;
  while (at + 3 <= data.length) {
    final tag = data[at];
    final end = at + 3 + data[at + 1] * 32 + data[at + 2];
    if (end > data.length) return null;
    final body = data.sublist(at + 3, end);
    if (tag == 13) {
      note ??= _noteOf(body);
    } else if (tag == 6 && expiry == null) {
      final n = _number(body);
      expiry = n > _maxExpiry ? _maxExpiry : n;
    }
    at = end;
  }
  return LnInvoiceInfo(
    pr: pr,
    sats: amount.sats,
    note: note ?? '',
    createdAt: createdAt,
    expiresAt: createdAt + (expiry ?? 3600),
    test: m[1] != 'bc',
  );
}

String replaceLnInvoices(
    String text, String Function(LnInvoiceInfo invoice, String raw) build) {
  if (!rxLnInvoiceTrigger.hasMatch(text)) return text;
  return text.replaceAllMapped(_rxToken, (m) {
    final invoice = decodeLnInvoice(m[1]!);
    return invoice == null ? m[0]! : build(invoice, m[1]!);
  });
}

String lnAmountLabel(LnInvoiceInfo invoice, {String? locale}) {
  final sats = invoice.sats;
  if (sats == null) return tr('Any amount');
  final f = NumberFormat.decimalPattern(resolveTimestampLocale(locale))
    ..maximumFractionDigits = 3;
  return tr('{n} sats', {'n': f.format(sats)});
}

String lnExpiryLabel(LnInvoiceInfo invoice, {String? locale, DateTime? now}) =>
    invoice.expired(now)
        ? tr('Expired')
        : tr('Expires {time}', {
            'time':
                relativeTimestamp(invoice.expiresAt, locale: locale, now: now)
          });

String labelLnInvoices(String text, {String? locale}) => replaceLnInvoices(
    text,
    (i, _) =>
        '${tr('Lightning invoice')} · ${lnAmountLabel(i, locale: locale)}');
