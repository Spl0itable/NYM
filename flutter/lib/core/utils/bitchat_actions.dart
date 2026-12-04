class BitchatAction {
  const BitchatAction(this.kind, this.target, this.text);

  final String kind;
  final String target;
  final String text;
}

const String _hug = '\u{1FAC2}';
const String _fish = '\u{1F41F}';
const String _trout = ' around a bit with a large trout';
const int _actorMax = 50;
const int _targetMax = 32;

final RegExp _suffix = RegExp(r'#[0-9a-fA-F]{4}$');
final RegExp _blank = RegExp(
    '[\u0000-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5'
    '\u180E\u200B\u200D-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0]');

String bitchatActionBase(String name) => name.replaceFirst(_suffix, '');

bool _nameToken(String token, int max) {
  if (token == 'you') return true;
  if (token.isEmpty || token.runes.length > max) return false;
  if (_blank.hasMatch(token) || token.trim().isEmpty) return false;
  final lower = token.toLowerCase();
  return !lower.contains('://') &&
      !lower.contains('www.') &&
      !lower.contains('http');
}

BitchatAction? parseBitchatAction(String content,
    {required String? sender, required bool isPM}) {
  final s = content.trim();
  if (s.length < 5 || !s.startsWith('* ') || !s.endsWith(' *')) return null;
  if (sender == null) return null;
  final actor = bitchatActionBase(sender);
  if (actor == 'you' || !_nameToken(actor, _actorMax)) return null;
  final inner = s.substring(2, s.length - 2);
  final hugPrefix = '$_hug $actor hugs ';
  if (inner.startsWith(hugPrefix)) {
    final target = inner.substring(hugPrefix.length);
    return _nameToken(target, _targetMax)
        ? BitchatAction('hug', target, 'hugs $target $_hug')
        : null;
  }
  final slapPrefix = '$_fish $actor slaps ';
  if (inner.startsWith(slapPrefix) &&
      inner.endsWith(_trout) &&
      inner.length > slapPrefix.length + _trout.length) {
    final target =
        inner.substring(slapPrefix.length, inner.length - _trout.length);
    return _nameToken(target, _targetMax)
        ? BitchatAction('slap', target, 'slaps $target$_trout $_fish')
        : null;
  }
  if (isPM && inner == '$actor took a screenshot') {
    return const BitchatAction('screenshot', '', 'took a screenshot');
  }
  return null;
}

bool bitchatActionMentions(String target,
    {required String me, String? suffix, required bool isPM}) {
  if (target == 'you') return isPM;
  final base = bitchatActionBase(me);
  if (base.isEmpty) return false;
  final lower = target.toLowerCase();
  if (lower == base.toLowerCase()) return true;
  return suffix != null &&
      suffix.isNotEmpty &&
      lower == '$base#$suffix'.toLowerCase();
}

String? buildBitchatAction(String kind, String actor, String target) {
  if (kind == 'hug') return '* $_hug $actor hugs $target *';
  if (kind == 'slap') return '* $_fish $actor slaps $target$_trout *';
  return null;
}
