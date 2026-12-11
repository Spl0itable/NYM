import 'dart:math' as math;

const String avifRefusedText = 'Content type not allowed: image/avif';

final RegExp _avifPath = RegExp(r'\.avifs?$', caseSensitive: false);
final RegExp _queryOrFragment = RegExp(r'[?#]');
const Set<String> _avifBrands = {'avif', 'avis'};

bool isAvifContentType(String? type) {
  final t = (type ?? '').split(';').first.trim().toLowerCase();
  return t == 'image/avif' || t == 'image/avif-sequence';
}

bool isAvifUrl(String? url) {
  final s = (url ?? '').trim();
  if (s.isEmpty) return false;
  if (s.length >= 5 && s.substring(0, 5).toLowerCase() == 'data:') {
    return isAvifContentType(s.substring(5).split(RegExp('[;,]')).first);
  }
  if (_avifPath.hasMatch(s.split(_queryOrFragment).first)) return true;
  final q = s.indexOf('?');
  if (q < 0) return false;
  var inner = '';
  try {
    inner = Uri.splitQueryString(s.substring(q + 1).split('#').first)['url'] ??
        '';
  } on ArgumentError {
    inner = '';
  } on FormatException {
    inner = '';
  }
  return inner.isNotEmpty &&
      inner != s &&
      _avifPath.hasMatch(inner.split(_queryOrFragment).first);
}

bool isAvifBytes(List<int>? head) {
  final b = head;
  if (b == null || b.length < 12) return false;
  String at(int i) => String.fromCharCodes(b.sublist(i, i + 4));
  if (at(4) != 'ftyp') return false;
  if (_avifBrands.contains(at(8))) return true;
  final size = (b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3];
  final end = size >= 16 ? math.min(size, b.length) : b.length;
  for (var i = 16; i + 4 <= end; i += 4) {
    if (_avifBrands.contains(at(i))) return true;
  }
  return false;
}

bool isAvifData(List<int>? bytes) => isAvifBytes(
    bytes != null && bytes.length > 64 ? bytes.sublist(0, 64) : bytes);

bool isAvifImage({String? url, String? contentType, List<int>? head}) =>
    isAvifUrl(url) || isAvifContentType(contentType) || isAvifBytes(head);

String? avifUploadRefusal(List<int> bytes, String contentType,
        {String name = ''}) =>
    isAvifUrl(name) || isAvifContentType(contentType) || isAvifData(bytes)
        ? avifRefusedText
        : null;
