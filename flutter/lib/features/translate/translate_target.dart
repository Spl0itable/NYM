import '../i18n/i18n.dart';

import '../../models/settings.dart';

/// Target language for a manual translate; never empty, defaulting to the language picked at first run.
String manualTranslateTargetFor(Settings settings) {
  if (settings.translateLanguage.isNotEmpty) return settings.translateLanguage;
  final ui = settings.uiLanguage;
  return ui.isNotEmpty ? ui : 'en';
}

/// Message-id prefix of Nymbot's welcome messages (`nymbot-welcome` and `nymbot-welcome-<ts>`).
const String kNymbotWelcomeIdPrefix = 'nymbot-welcome';

final RegExp _rxWelcomeBullet = RegExp(r'^•\s*');
final RegExp _rxWelcomeLetter = RegExp(r'\p{L}', unicode: true);

String _welcomeLineText(String line) =>
    line.replaceFirst(_rxWelcomeBullet, '').trim();

Iterable<String> botWelcomeLines(String text) =>
    text.split('\n').map(_welcomeLineText).where(_rxWelcomeLetter.hasMatch);

String _localizeWelcomeLine(String line) {
  final source = _welcomeLineText(line);
  if (!_rxWelcomeLetter.hasMatch(source)) return line;
  var out = tr(source).replaceAll('\n', ' ');
  if ('**'.allMatches(out).length != '**'.allMatches(source).length) {
    out = out.replaceAll('**', '');
  }
  return _rxWelcomeBullet.hasMatch(line) ? '• $out' : out;
}

/// Localizes Nymbot's welcome copy via [tr] so it follows the UI language; other messages pass through.
String localizeBotWelcome(String messageId, String content) =>
    messageId.startsWith(kNymbotWelcomeIdPrefix)
        ? content.split('\n').map(_localizeWelcomeLine).join('\n')
        : content;
