import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/nym_a11y.dart';
import '../../core/theme/nym_colors.dart';
import '../../core/utils/nym_utils.dart';
import '../../features/chat_lock/chat_lock_providers.dart';
import '../../features/i18n/i18n.dart';
import '../../features/pms/upload_activity.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../chat/typing_indicator.dart';
import '../common/nym_label.dart' show isolateNym, nymSuffixStyle;
import 'sidebar_chrome.dart';

@immutable
class RowTyping {
  const RowTyping(this.pubkeys, this.sig);

  final List<String> pubkeys;
  final String sig;

  @override
  bool operator ==(Object other) => other is RowTyping && other.sig == sig;

  @override
  int get hashCode => sig.hashCode;
}

String _typingSig(AppState s) {
  if (s.typing.isEmpty) return '';
  final b = StringBuffer();
  s.typing.forEach((k, expiry) {
    final pk = k.substring(k.lastIndexOf('|') + 1);
    b
      ..write(k)
      ..write('\u0000')
      ..write(expiry)
      ..write('\u0000')
      ..write(s.users[pk]?.nym ?? '')
      ..write('\u0000')
      ..write(s.typingActivity[k] ?? '')
      ..write(s.isPersonHidden(pk) ? '\u0002' : '\u0001');
  });
  return b.toString();
}

final sidebarTypingProvider = Provider<Map<String, RowTyping>>((ref) {
  ref.watch(appStateProvider.select(_typingSig));
  final s = ref.read(appStateProvider);
  if (s.typing.isEmpty) return const {};
  final now = DateTime.now().millisecondsSinceEpoch;
  var next = 0;
  final byKey = <String, List<String>>{};
  s.typing.forEach((k, expiry) {
    if (expiry <= now) return;
    final cut = k.lastIndexOf('|');
    if (cut <= 0) return;
    final pk = k.substring(cut + 1);
    if (pk.isEmpty || pk == s.selfPubkey || s.isPersonHidden(pk)) return;
    (byKey[k.substring(0, cut)] ??= <String>[]).add(pk);
    if (next == 0 || expiry < next) next = expiry;
  });
  if (next > 0) {
    final timer =
        Timer(Duration(milliseconds: next - now + 1), ref.invalidateSelf);
    ref.onDispose(timer.cancel);
  }
  return {
    for (final e in byKey.entries)
      e.key: RowTyping(List.unmodifiable(e.value), [
        for (final pk in e.value)
          '$pk\u0000${s.users[pk]?.nym ?? ''}\u0000${s.typingActivity['${e.key}|$pk'] ?? ''}',
      ].join('\u0001')),
  };
});

final RegExp _slot = RegExp(r'\{nym\}|\{other\}|\{n\}');

class SidebarRowSubLine extends ConsumerWidget {
  const SidebarRowSubLine({
    super.key,
    required this.storageKey,
    required this.textSize,
    this.child,
  });

  final String storageKey;
  final double textSize;
  final Widget? child;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final typing =
        ref.watch(sidebarTypingProvider.select((m) => m[storageKey]));
    final fallback = child ?? const SizedBox.shrink();
    if (typing == null) return fallback;
    ref.watch(chatLockRevisionProvider);
    if (ref.read(chatLockProvider).isConversationLocked(storageKey)) {
      return fallback;
    }
    final typers = typing.pubkeys;
    final app = ref.read(appStateProvider);
    final c = context.nym;
    final size = textSize - 3;
    final style = TextStyle(
        color: c.primary,
        fontSize: size,
        height: math.max(kSidebarSubLine, size * 1.3) / size);
    final suffix = nymSuffixStyle(style, contrast: context.highContrast);
    final controller = ref.read(nostrControllerProvider);
    final tpl = tr(UploadActivity.label([
      for (final pk in typers)
        (
          activity: app.typingActivity['$storageKey|$pk'],
          bot: typers.length == 1 && controller.isVerifiedBot(pk),
        ),
    ]));

    List<InlineSpan> nymSpans(String pk) {
      final nym = app.users[pk]?.nym;
      final split =
          splitNymSuffix(nym != null && nym.isNotEmpty ? nym : 'Someone');
      return [
        TextSpan(text: isolateNym(capNymBase(split.base))),
        if (split.suffix.isNotEmpty) TextSpan(text: split.suffix, style: suffix),
      ];
    }

    final spans = <InlineSpan>[];
    var at = 0;
    for (final m in _slot.allMatches(tpl)) {
      if (m.start > at) spans.add(TextSpan(text: tpl.substring(at, m.start)));
      switch (m.group(0)) {
        case '{nym}':
          spans.addAll(nymSpans(typers[0]));
        case '{other}':
          if (typers.length > 1) spans.addAll(nymSpans(typers[1]));
        case '{n}':
          spans.add(TextSpan(text: '${typers.length}'));
      }
      at = m.end;
    }
    if (at < tpl.length) spans.add(TextSpan(text: tpl.substring(at)));

    return Padding(
      key: const ValueKey('rowTyping'),
      padding: const EdgeInsets.only(top: 1),
      child: Row(
        children: [
          TypingDots(color: c.primary),
          const SizedBox(width: 6),
          Expanded(
            child: Text.rich(
              TextSpan(style: style, children: spans),
              key: const ValueKey('rowTypingText'),
              style: style,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              softWrap: false,
            ),
          ),
        ],
      ),
    );
  }
}
