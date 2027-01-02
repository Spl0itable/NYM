import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../core/theme/nym_theme_swap.dart';
import '../../core/utils/nym_utils.dart';
import '../../models/message.dart';
import '../../models/poll.dart';
import '../../models/settings.dart';
import '../../models/user.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../../state/settings_provider.dart';
import '../../widgets/chat/message_row.dart';
import '../../widgets/common/nym_avatar.dart';
import '../i18n/i18n.dart';
import '../translate/translate_languages.dart';
import '../translate/translate_service.dart';
import '../../widgets/anchored_popup.dart';
import '../../widgets/common/nym_label.dart';
import 'poll_quote.dart';

/// Inline poll rendered as a full message row; tapping an option votes, the footer opens the voters list.
class PollCard extends ConsumerWidget {
  const PollCard({
    super.key,
    required this.poll,
    required this.settings,
    this.columnsMode = false,
    this.scrollKey,
    this.onReactionPicker,
  });

  final Poll poll;
  final Settings settings;
  final bool columnsMode;
  final String? scrollKey;
  final ValueChanged<Message>? onReactionPicker;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final self = ref.watch(appStateProvider.select((s) => s.selfPubkey));
    return MessageGroup(
      entries: [
        MessageGroupEntry(
          message: PollMessage.of(poll, isOwn: poll.pubkey == self),
          reactions:
              ref.watch(reactionsProvider.select((r) => r[poll.id])) ??
                  const [],
          mentioned: false,
        ),
      ],
      settings: settings,
      columnsMode: columnsMode,
      scrollKey: scrollKey,
      onReactionPicker: onReactionPicker,
    );
  }
}

const Object kPollChoices = 'poll-choices';

class ChannelPollBody extends ConsumerWidget {
  const ChannelPollBody({
    super.key,
    required this.message,
    required this.fontSize,
    required this.bubble,
  });

  final Message message;
  final double fontSize;
  final bool bubble;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = context.nym;
    final controller = ref.read(nostrControllerProvider);
    final appState = ref.watch(appStateProvider);
    final live = appState.polls[message.id];
    final poll = live == null ? message.poll! : appState.visiblePoll(live);
    final closed = ref.read(appStateProvider.notifier).isPollClosed(poll.id);
    final votedIndex = poll.votes[appState.selfPubkey];
    final users = ref.watch(usersProvider);
    final box = Container(
      key: ValueKey('pollBox-${poll.id}'),
      padding: const EdgeInsets.all(16),
      decoration: pollBoxDecoration(c),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Row(
              children: [
                Text(
                  tr('📊 POLL'),
                  style: TextStyle(
                    color: c.textDim,
                    fontSize: 11,
                    letterSpacing: 1,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                if (closed) ...[
                  const SizedBox(width: 8),
                  Container(
                    key: ValueKey('pollClosed-${poll.id}'),
                    padding:
                        const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                    decoration: BoxDecoration(
                      border: Border.all(color: c.glassBorder),
                      borderRadius: NymRadius.rxs,
                    ),
                    child: Text(
                      tr('Closed'),
                      style: TextStyle(color: c.textDim, fontSize: 11),
                    ),
                  ),
                ],
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.only(bottom: 14),
            child: Text(
              poll.question,
              style: TextStyle(
                color: c.textBright,
                fontSize: fontSize,
                fontWeight: FontWeight.w600,
                height: 1.4,
              ),
            ),
          ),
          MetaData(
            metaData: kPollChoices,
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              excludeFromSemantics: true,
              onTap: () {},
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  for (var i = 0; i < poll.options.length; i++) ...[
                    if (i > 0) const SizedBox(height: 8),
                    PollOptionTile(
                      key: ValueKey('pollOption-${poll.id}-$i'),
                      poll: poll,
                      option: poll.options[i],
                      total: poll.totalVotes,
                      fontSize: fontSize,
                      selected: votedIndex == poll.options[i].index,
                      avatarFor: (pk) => users[pk]?.profile?.picture,
                      onTap: votedIndex != null
                          ? null
                          : () => controller.votePoll(
                              poll.id, poll.options[i].index),
                    ),
                  ],
                ],
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.only(top: 12),
            child: PollVotesFooter(
              total: poll.totalVotes,
              onTap: (rect) {
                if (poll.votes.isEmpty) return;
                showPollVotersModal(
                  context,
                  anchorRect: rect,
                  poll: poll,
                  selfPubkey: appState.selfPubkey,
                  onOpenPM: (pk) => controller.startPM(pk),
                );
              },
            ),
          ),
        ],
      ),
    );
    if (bubble) return PollBubbleBody(child: box);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 400),
        child: box,
      ),
    );
  }
}

BoxDecoration pollBoxDecoration(NymColors c) => BoxDecoration(
      color: c.solidUi
          ? c.glassBg
          : c.isLight
              ? const Color(0x08000000)
              : Colors.white.withValues(alpha: 0.04),
      border: Border.all(color: c.glassBorder),
      borderRadius: NymRadius.rmd,
    );

class PollBubbleBody extends StatelessWidget {
  const PollBubbleBody({super.key, required this.child, this.minWidth = 156});

  final double minWidth;
  final Widget child;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: ConstrainedBox(
          constraints: BoxConstraints(minWidth: minWidth, maxWidth: 400),
          child: IntrinsicWidth(child: child),
        ),
      );
}

/// Option row: bar animating to `pct%` over 400ms, text and `NN%`, and up to 8 voter avatars; hover beats the selected fill.
class PollOptionTile extends StatefulWidget {
  const PollOptionTile({
    super.key,
    required this.poll,
    required this.option,
    required this.total,
    required this.selected,
    required this.avatarFor,
    required this.onTap,
    this.fontSize = 15,
  });

  final Poll poll;
  final PollOption option;
  final int total;
  final double fontSize;
  final bool selected;
  final String? Function(String pubkey) avatarFor;
  final VoidCallback? onTap;

  @override
  State<PollOptionTile> createState() => _PollOptionState();
}

class _PollOptionState extends State<PollOptionTile> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final poll = widget.poll;
    final option = widget.option;
    final selected = widget.selected;
    final count = poll.votesFor(option.index);
    final pct = widget.total > 0 ? ((count / widget.total) * 100).round() : 0;
    final voters =
        poll.votes.entries.where((e) => e.value == option.index).toList();

    return MouseRegion(
      cursor: SystemMouseCursors.click,
      onEnter: (_) => setState(() => _hover = true),
      onExit: (_) => setState(() => _hover = false),
      child: GestureDetector(
        onTap: widget.onTap,
        child: AnimatedContainer(
          duration: NymThemeSwap.motion(context, NymMotion.transition),
          curve: NymMotion.curve,
          decoration: BoxDecoration(
            // Hover specificity beats the selected fill.
            color: _hover
                ? (c.isLight
                    ? const Color(0x0A000000)
                    : Colors.white.withValues(alpha: 0.03))
                : (selected
                    ? Colors.white.withValues(alpha: 0.06)
                    : Colors.transparent),
            border: Border.all(
                color: (_hover || selected) ? c.primary : c.glassBorder),
            borderRadius: NymRadius.rsm,
          ),
          clipBehavior: Clip.antiAlias,
          child: Stack(
            children: [
              Positioned.fill(
                child: AnimatedFractionallySizedBox(
                  duration: const Duration(milliseconds: 400),
                  curve: Curves.ease,
                  alignment: Alignment.centerLeft,
                  widthFactor: (pct / 100.0).clamp(0.0, 1.0),
                  heightFactor: 1,
                  child: DecoratedBox(
                    decoration: BoxDecoration(
                      borderRadius: NymRadius.rsm,
                      // Light mode uses a black bar and a blue selected tint.
                      gradient: LinearGradient(
                        begin: Alignment.centerLeft,
                        end: Alignment.centerRight,
                        colors: selected
                            ? (c.isLight
                                ? const [Color(0x1F0064C8), Color(0x0A0064C8)]
                                : [c.primaryA(0.15), c.primaryA(0.05)])
                            : (c.isLight
                                ? const [Color(0x0F000000), Color(0x05000000)]
                                : [
                                    Colors.white.withValues(alpha: 0.06),
                                    Colors.white.withValues(alpha: 0.02),
                                  ]),
                      ),
                    ),
                  ),
                ),
              ),
              Padding(
                padding:
                    const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            option.text,
                            style: TextStyle(
                                color: c.text, fontSize: widget.fontSize - 2),
                          ),
                        ),
                        if (widget.total > 0)
                          ConstrainedBox(
                            constraints: const BoxConstraints(minWidth: 35),
                            child: Text(
                              '$pct%',
                              textAlign: TextAlign.right,
                              style: TextStyle(
                                color: c.textDim,
                                fontSize: 12,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ),
                      ],
                    ),
                    // Always reserves the voter strip, even with no votes.
                    Padding(
                      padding: const EdgeInsets.only(top: 6),
                      child: Container(
                        constraints: const BoxConstraints(minHeight: 20),
                        alignment: Alignment.centerLeft,
                        child: _VoterStack(
                          voters: voters.map((e) => e.key).toList(),
                          avatarFor: widget.avatarFor,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Up to 8 20px avatars plus "+N".
class _VoterStack extends StatelessWidget {
  const _VoterStack({required this.voters, required this.avatarFor});
  final List<String> voters;
  final String? Function(String pubkey) avatarFor;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final visible = voters.take(8).toList();
    final extra = voters.length - visible.length;
    return Wrap(
      spacing: 2,
      runSpacing: 2,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        for (final pk in visible)
          NymAvatar(
              seed: pk, size: 20, imageUrl: avatarFor(pk), ring: c.avatarRing),
        if (extra > 0)
          Padding(
            padding: const EdgeInsets.only(left: 2),
            child: Text(
              '+$extra',
              style: TextStyle(color: c.textDim, fontSize: 10),
            ),
          ),
      ],
    );
  }
}

/// Raw "N vote(s)" count (no abbreviation) that becomes a pill on hover; tapping opens the voters list.
class PollVotesFooter extends StatefulWidget {
  const PollVotesFooter(
      {super.key, required this.total, required this.onTap});
  final int total;
  final ValueChanged<Rect> onTap;

  @override
  State<PollVotesFooter> createState() => _PollFooterState();
}

class _PollFooterState extends State<PollVotesFooter> {
  bool _hover = false;

  void _handleTap() {
    final box = context.findRenderObject() as RenderBox?;
    final rect = (box != null && box.hasSize)
        ? box.localToGlobal(Offset.zero) & box.size
        : Rect.zero;
    widget.onTap(rect);
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    // Raw integer, pluralized.
    final label =
        widget.total == 1 ? tr('1 vote') : tr('{n} votes', {'n': widget.total});
    return Transform.translate(
      offset: const Offset(-6, 0),
      child: MouseRegion(
        cursor: SystemMouseCursors.click,
        onEnter: (_) => setState(() => _hover = true),
        onExit: (_) => setState(() => _hover = false),
        child: GestureDetector(
          onTap: _handleTap,
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 150),
            curve: Curves.ease,
            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
            decoration: BoxDecoration(
              color: _hover
                  ? Colors.white.withValues(alpha: 0.06)
                  : Colors.transparent,
              borderRadius: NymRadius.rxs,
            ),
            child: AnimatedDefaultTextStyle(
              duration: NymThemeSwap.motion(context, const Duration(milliseconds: 150)),
              curve: Curves.ease,
              style: TextStyle(
                color: _hover ? c.text : c.textDim,
                fontSize: 11,
              ),
              child: Text(label),
            ),
          ),
        ),
      ),
    );
  }
}

/// Max voter rows before the "+N more" line.
const int _kPollVotersMaxRows = 100;

/// Voters popup left-aligned to the footer (10px from edges), above if it fits, else below; outside tap dismisses.
void showPollVotersModal(
  BuildContext context, {
  required Rect anchorRect,
  required Poll poll,
  required String selfPubkey,
  required void Function(String pubkey) onOpenPM,
}) {
  final overlay = Overlay.of(context, rootOverlay: true);
  late OverlayEntry entry;

  void close() {
    if (entry.mounted) entry.remove();
  }

  entry = OverlayEntry(
    builder: (ctx) => Stack(
      children: [
        // Outside-tap scrim.
        Positioned.fill(
          child: GestureDetector(
            behavior: HitTestBehavior.translucent,
            onTap: close,
          ),
        ),
        AnchoredPopup(
          anchor: anchorRect,
          child: _PollVotersModal(
            poll: poll,
            selfPubkey: selfPubkey,
            onTapRow: (pk) {
              close();
              if (pk != selfPubkey) onOpenPM(pk);
            },
          ),
        ),
      ],
    ),
  );
  overlay.insert(entry);
}

/// Voters list with count, "you" chip and each voter's choice, capped at 100 rows; nyms resolve live.
class _PollVotersModal extends ConsumerWidget {
  const _PollVotersModal({
    required this.poll,
    required this.selfPubkey,
    required this.onTapRow,
  });

  final Poll poll;
  final String selfPubkey;
  final void Function(String pubkey) onTapRow;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = context.nym;
    final users = ref.watch(usersProvider);
    final optionLabel = {for (final o in poll.options) o.index: o.text};
    final entries = poll.votes.entries.toList();
    final shown = entries.take(_kPollVotersMaxRows).toList();
    final overflow = entries.length - shown.length;
    final borderColor =
        c.isLight ? Colors.black.withValues(alpha: 0.08) : c.glassBorder;

    return Material(
      type: MaterialType.transparency,
      child: Container(
        constraints: const BoxConstraints(minWidth: 160, maxWidth: 240),
        decoration: BoxDecoration(
          color: c.bgSecondary,
          border: Border.all(color: borderColor),
          borderRadius: NymRadius.rmd,
          boxShadow: c.isLight
              ? const [
                  BoxShadow(
                      color: Color(0x1F000000),
                      offset: Offset(0, 8),
                      blurRadius: 32),
                ]
              : [
                  const BoxShadow(
                      color: Color(0x80000000),
                      offset: Offset(0, 8),
                      blurRadius: 32),
                  BoxShadow(color: c.primaryA(0.1), blurRadius: 20),
                  const BoxShadow(color: Color(0x0DFFFFFF), spreadRadius: 1),
                ],
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
              decoration: BoxDecoration(
                border: Border(bottom: BorderSide(color: borderColor)),
              ),
              child: Row(
                children: [
                  Text(
                    tr('📊 Voters'),
                    style: TextStyle(fontSize: 16, color: c.text),
                  ),
                  const SizedBox(width: 6),
                  Text(
                    '${poll.votes.length}',
                    style: TextStyle(fontSize: 12, color: c.textDim),
                  ),
                ],
              ),
            ),
            Flexible(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxHeight: 320),
                child: ListView(
                  padding: const EdgeInsets.symmetric(vertical: 4),
                  shrinkWrap: true,
                  children: [
                    for (final e in shown)
                      _row(
                        context,
                        users,
                        e.key,
                        optionLabel[e.value] ??
                            tr('Option {n}', {'n': e.value + 1}),
                      ),
                    if (overflow > 0)
                      Padding(
                        padding: const EdgeInsets.symmetric(
                            horizontal: 14, vertical: 8),
                        child: Text(
                          tr('+{n} more', {'n': overflow}),
                          style: TextStyle(
                            fontSize: 12,
                            color: c.textDim,
                            fontStyle: FontStyle.italic,
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  /// Voter row: avatar, ellipsized nym, optional "you" chip, and the choice pill (max 140px).
  Widget _row(
    BuildContext context,
    Map<String, User> users,
    String pk,
    String choice,
  ) {
    final c = context.nym;
    final isYou = pk == selfPubkey;
    final nym = pickDisplayNym(users[pk]?.nym, null);
    final suffix = getPubkeySuffix(pk);
    return InkWell(
      onTap: () => onTapRow(pk),
      hoverColor: c.isLight
          ? Colors.black.withValues(alpha: 0.05)
          : Colors.white.withValues(alpha: 0.06),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
        child: Row(
          children: [
            NymAvatar(
                seed: pk,
                size: 18,
                imageUrl: users[pk]?.profile?.picture,
                ring: context.nym.avatarRing),
            const SizedBox(width: 6),
            Expanded(
              child: Align(
                alignment: AlignmentDirectional.centerStart,
                child: NymLabel(
                  nym,
                  suffix: suffix,
                  style: TextStyle(fontSize: 13, color: c.text),
                ),
              ),
            ),
            if (isYou) ...[
              const SizedBox(width: 6),
              Text(
                tr('you'),
                style: TextStyle(fontSize: 11, color: c.textDim),
              ),
            ],
            const SizedBox(width: 6),
            Container(
              constraints: const BoxConstraints(maxWidth: 140),
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
              decoration: BoxDecoration(
                color: Colors.white.withValues(alpha: 0.06),
                borderRadius: NymRadius.rxs,
              ),
              child: Text(
                choice,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 13 * 0.85, color: c.textDim),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// Inline poll translation of question and options, styled like [MessageTranslation].
class PollTranslation extends ConsumerStatefulWidget {
  const PollTranslation({super.key, required this.poll, this.targetLang});

  final Poll poll;

  /// Override target language; defaults to `settings.translateLanguage`.
  final String? targetLang;

  @override
  ConsumerState<PollTranslation> createState() => _PollTranslationState();
}

class _PollTranslationState extends ConsumerState<PollTranslation> {
  final TranslateService _service = TranslateService();
  late final List<String> _segments;
  late final Future<List<TranslationResult>> _future;

  String get _target =>
      widget.targetLang ?? ref.read(settingsProvider).translateLanguage;

  @override
  void initState() {
    super.initState();
    // The question followed by each option's text.
    _segments = [
      widget.poll.question,
      for (final o in widget.poll.options) o.text,
    ];
    final target = _target.isEmpty ? 'en' : _target;
    _future = Future.wait(
      _segments.map((s) => _service.translate(s, target)),
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(top: 6),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.04),
        border: Border(left: BorderSide(color: c.primary, width: 3)),
        borderRadius: const BorderRadius.only(
          topRight: Radius.circular(NymRadius.xs),
          bottomRight: Radius.circular(NymRadius.xs),
        ),
      ),
      child: FutureBuilder<List<TranslationResult>>(
        future: _future,
        builder: (context, snap) {
          if (snap.connectionState != ConnectionState.done) {
            // Static italic, no pulse.
            return Text(
              tr('Translating...'),
              style: TextStyle(
                color: c.textDim.withValues(alpha: 0.6),
                fontStyle: FontStyle.italic,
                fontSize: 13,
              ),
            );
          }
          if (snap.hasError) {
            return Text(
              tr('Translation failed'),
              style: TextStyle(color: c.danger, fontSize: 12),
            );
          }
          final results = snap.data!;
          final translated = [
            for (final r in results) r.translatedText,
          ];
          // Every segment came back blank or unchanged.
          final allNoop = () {
            for (var i = 0; i < _segments.length; i++) {
              final t = (i < translated.length ? translated[i] : '').trim();
              if (t.isNotEmpty && t != _segments[i].trim()) return false;
            }
            return true;
          }();
          if (allNoop) {
            return Text.rich(
              TextSpan(children: [
                const TextSpan(text: '🌐 '),
                TextSpan(
                  text: tr('Already in {lang} (nothing to translate)',
                      {'lang': languageName(_target)}),
                  style: TextStyle(color: c.danger, fontSize: 13 * 0.85),
                ),
              ]),
            );
          }
          // First non-`auto` detected language wins.
          var detected = 'auto';
          for (final r in results) {
            if (r.detectedLanguage.isNotEmpty && r.detectedLanguage != 'auto') {
              detected = r.detectedLanguage;
              break;
            }
          }
          final showLang = detected != 'auto' && detected != _target;
          final question = translated.isNotEmpty && translated[0].isNotEmpty
              ? translated[0]
              : widget.poll.question;
          return Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text.rich(
                TextSpan(
                  style: TextStyle(color: c.textDim, fontSize: 13, height: 1.4),
                  children: [
                    const TextSpan(text: '🌐 '),
                    TextSpan(
                      text: question,
                      style: const TextStyle(fontWeight: FontWeight.w600),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 4),
              for (var i = 0; i < widget.poll.options.length; i++)
                Text(
                  '• ${(i + 1 < translated.length && translated[i + 1].isNotEmpty) ? translated[i + 1] : widget.poll.options[i].text}',
                  style: TextStyle(
                    color: c.textDim.withValues(alpha: 0.9),
                    fontSize: 13 * 0.95,
                    height: 1.4,
                  ),
                ),
              if (showLang)
                Padding(
                  padding: const EdgeInsets.only(top: 2),
                  child: Text(
                    '${languageName(detected)} → ${languageName(_target)}',
                    style: TextStyle(
                      color: c.textDim.withValues(alpha: 0.7),
                      fontSize: 13 * 0.8,
                    ),
                  ),
                ),
            ],
          );
        },
      ),
    );
  }
}
