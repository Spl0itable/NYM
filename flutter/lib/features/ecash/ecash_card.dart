import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_svg/flutter_svg.dart';

import '../../core/constants/app_distribution.dart';
import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../widgets/chat/row_tap.dart';
import '../i18n/i18n.dart';
import 'cashu_token.dart';
import 'ecash_service.dart';
import 'ecash_sheet.dart';

const String kEcashSvg =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
    'stroke-linecap="round" stroke-linejoin="round">'
    '<circle cx="9" cy="9" r="6"/>'
    '<path d="M15.6 8.2a6 6 0 1 1-7.4 7.4"/><path d="M9 6.5v5"/></svg>';

const Set<String> _done = {'claimed', 'back', 'added', 'spent'};

class EcashCard extends ConsumerStatefulWidget {
  const EcashCard({super.key, required this.token});

  final CashuToken token;

  @override
  ConsumerState<EcashCard> createState() => _EcashCardState();
}

class _EcashCardState extends ConsumerState<EcashCard> {
  bool _busy = false;

  Future<void> _tap() async {
    final service = ref.read(ecashProvider);
    final look = service.pocket?.look(widget.token);
    if (!kEcashOn ||
        look == null ||
        look.status != 'new' ||
        !look.known ||
        !widget.token.usable) {
      return EcashSheet.openToken(context, widget.token);
    }
    setState(() => _busy = true);
    await service.claim(widget.token, false);
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final service = ref.read(ecashProvider);
    return ListenableBuilder(
      listenable: service,
      builder: (context, _) => _card(
        context,
        kEcashOn ? service.pocket?.look(widget.token)?.status ?? 'new' : 'new',
      ),
    );
  }

  Widget _card(BuildContext context, String status) {
    final c = context.nym;
    final t = widget.token;
    final done = _done.contains(status);
    final tint = done ? c.textDim : c.primary;
    final dim = TextStyle(color: c.textDim, fontSize: 12, height: 1.35);
    return Container(
      constraints: const BoxConstraints(maxWidth: 340),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: tint.withValues(alpha: 0.08),
        border: Border.all(
          color: done ? c.glassBorder : tint.withValues(alpha: 0.35),
        ),
        borderRadius: NymRadius.rsm,
      ),
      child: Row(
        children: [
          Container(
            width: 36,
            height: 36,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: tint.withValues(alpha: 0.16),
            ),
            child: SvgPicture.string(
              kEcashSvg,
              width: 20,
              height: 20,
              colorFilter: ColorFilter.mode(tint, BlendMode.srcIn),
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(tr('Ecash'), style: dim),
                const SizedBox(height: 2),
                Text(
                  ecashAmountLabel(t),
                  style: TextStyle(
                    color: done ? c.textDim : c.text,
                    fontSize: 17,
                    fontWeight: FontWeight.w700,
                    height: 1.25,
                  ),
                ),
                if (t.note.isNotEmpty) ...[
                  const SizedBox(height: 2),
                  Text(
                    t.note,
                    maxLines: 3,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: c.text, fontSize: 13, height: 1.35),
                  ),
                ],
                const SizedBox(height: 2),
                Text(
                  status == 'new'
                      ? mintHostOf(t.mint)
                      : tr(kEcashStates[status]!),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: dim,
                ),
              ],
            ),
          ),
          if (!done) ...[
            const SizedBox(width: 12),
            RowTap(
              key: const ValueKey('ecashCardOpen'),
              onTap: _busy ? () {} : () => unawaited(_tap()),
              child: Opacity(
                opacity: _busy ? 0.5 : 1,
                child: Container(
                  constraints: const BoxConstraints(minHeight: 40),
                  padding: const EdgeInsets.symmetric(horizontal: 18),
                  decoration: ShapeDecoration(
                    color: c.primary,
                    shape: const RoundedRectangleBorder(
                      borderRadius: NymRadius.rsm,
                    ),
                  ),
                  child: Center(
                    widthFactor: 1,
                    heightFactor: 1,
                    child: Text(
                      _busy
                          ? tr('Claiming…')
                          : status == 'new' && t.usable && kEcashOn
                          ? tr('Claim')
                          : tr('Open'),
                      style: TextStyle(
                        color: c.isLight
                            ? Colors.white
                            : const Color(0xFF021A0E),
                        fontSize: 14,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class EcashChip extends StatelessWidget {
  const EcashChip({super.key, required this.token, required this.size});

  final CashuToken token;
  final double size;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return RowTap(
      onTap: () => EcashSheet.openToken(context, token),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          SvgPicture.string(
            kEcashSvg,
            width: size * 1.1,
            height: size * 1.1,
            colorFilter: ColorFilter.mode(c.primary, BlendMode.srcIn),
          ),
          SizedBox(width: size * 0.25),
          Flexible(
            child: Text(
              '${tr('Ecash')} · ${ecashAmountLabel(token)}',
              style: TextStyle(color: c.secondary, fontSize: size),
            ),
          ),
        ],
      ),
    );
  }
}
