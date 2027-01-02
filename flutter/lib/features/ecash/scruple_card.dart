import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/nym_colors.dart';
import '../i18n/i18n.dart';
import 'ecash_card.dart';
import 'ecash_service.dart';
import 'ecash_sheet.dart';
import 'scruple_service.dart';
import 'scruple_token.dart';

class ScrupleCard extends ConsumerStatefulWidget {
  const ScrupleCard({super.key, required this.token});

  final ScrupleToken token;

  @override
  ConsumerState<ScrupleCard> createState() => _ScrupleCardState();
}

class _ScrupleCardState extends ConsumerState<ScrupleCard> {
  bool _busy = false;

  Future<void> _tap() async {
    final service = ref.read(scrupleProvider);
    final look = service.look(widget.token);
    if (look == null ||
        look.status != 'new' ||
        !look.known ||
        !look.usable) {
      return EcashSheet.openScruple(context, widget.token);
    }
    setState(() => _busy = true);
    await service.claim(widget.token, false);
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final service = ref.read(scrupleProvider);
    return ListenableBuilder(
      listenable: service,
      builder: (context, _) {
        final t = widget.token;
        final look = service.look(t);
        final status = look?.status ?? 'new';
        return PocketCard(
          icon: kScrupleSvg,
          wholeIcon: true,
          tint: context.nym.scruple,
          title: tr('Scruple ecash'),
          amount: xsl(t.amount),
          note: t.note,
          sub: status == 'new'
              ? scrupleMintLabel(t).split('/').first
              : tr(kEcashStates[status]!),
          done: kEcashDone.contains(status),
          busy: _busy,
          claim: status == 'new' && (look?.usable ?? false),
          onTap: () => unawaited(_tap()),
        );
      },
    );
  }
}

class ScrupleChip extends StatelessWidget {
  const ScrupleChip({super.key, required this.token, required this.size});

  final ScrupleToken token;
  final double size;

  @override
  Widget build(BuildContext context) => PocketChip(
    icon: kScrupleSvg,
    tint: context.nym.scruple,
    label: '${tr('Scruple ecash')} · ${xsl(token.amount)}',
    size: size,
    onTap: () => EcashSheet.openScruple(context, token),
  );
}
