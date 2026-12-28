import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:url_launcher/url_launcher.dart';

import '../toasts/toast_model.dart';
import '../wallet/pay_panel.dart';
import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../widgets/chat/relative_time_ticker.dart';
import '../../widgets/chat/row_tap.dart';
import '../../widgets/common/dialog_button.dart';
import '../../widgets/common/keyboard_inset_dialog.dart';
import '../../widgets/common/nym_sheet.dart';
import '../i18n/i18n.dart';
import '../identity/modal_chrome.dart';
import '../toasts/toast_center.dart';
import 'ln_invoice.dart';

class LnInvoiceCard extends StatelessWidget {
  const LnInvoiceCard({super.key, required this.invoice});

  final LnInvoiceInfo invoice;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: RelativeTimeTicker.instance,
        builder: (context, _) => _card(context),
      );

  Widget _card(BuildContext context) {
    final c = context.nym;
    final expired = invoice.expired();
    final tint = expired ? c.textDim : c.lightning;
    final dim = TextStyle(color: c.textDim, fontSize: 12, height: 1.35);
    return Container(
      constraints: const BoxConstraints(maxWidth: 340),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: tint.withValues(alpha: 0.08),
        border: Border.all(
            color: expired ? c.glassBorder : tint.withValues(alpha: 0.35)),
        borderRadius: NymRadius.rsm,
      ),
      child: Row(
        children: [
          Container(
            width: 36,
            height: 36,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: tint.withValues(alpha: 0.16),
            ),
            child: Icon(Icons.bolt, size: 22, color: tint),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  invoice.test
                      ? '${tr('Lightning invoice')} · ${tr('Test network')}'
                      : tr('Lightning invoice'),
                  style: dim,
                ),
                const SizedBox(height: 2),
                Text(
                  lnAmountLabel(invoice),
                  style: TextStyle(
                    color: expired ? c.textDim : c.text,
                    fontSize: 17,
                    fontWeight: FontWeight.w700,
                    height: 1.25,
                  ),
                ),
                if (invoice.note.isNotEmpty) ...[
                  const SizedBox(height: 2),
                  Text(
                    invoice.note,
                    maxLines: 3,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: c.text, fontSize: 13, height: 1.35),
                  ),
                ],
                const SizedBox(height: 2),
                Text(lnExpiryLabel(invoice), style: dim),
              ],
            ),
          ),
          if (!expired) ...[
            const SizedBox(width: 12),
            RowTap(
              key: const ValueKey('lnCardPay'),
              onTap: () => LnInvoiceSheet.show(context, invoice),
              child: Container(
                constraints: const BoxConstraints(minHeight: 40),
                padding: const EdgeInsets.symmetric(horizontal: 18),
                decoration: ShapeDecoration(
                  color: c.lightning,
                  shape: const RoundedRectangleBorder(
                      borderRadius: NymRadius.rsm),
                ),
                child: Center(
                  widthFactor: 1,
                  heightFactor: 1,
                  child: Text(
                    tr('Pay'),
                    style: const TextStyle(
                      color: Color(0xFF1A0F00),
                      fontSize: 14,
                      fontWeight: FontWeight.w700,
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

class LnInvoiceChip extends StatelessWidget {
  const LnInvoiceChip({super.key, required this.invoice, required this.size});

  final LnInvoiceInfo invoice;
  final double size;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return RowTap(
      onTap: () => LnInvoiceSheet.show(context, invoice),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(Icons.bolt, size: size * 1.15, color: c.lightning),
          SizedBox(width: size * 0.2),
          Flexible(
            child: Text(
              '${tr('Lightning invoice')} · ${lnAmountLabel(invoice)}',
              style: TextStyle(color: c.secondary, fontSize: size),
            ),
          ),
        ],
      ),
    );
  }
}

class LnInvoiceSheet extends ConsumerStatefulWidget {
  const LnInvoiceSheet({super.key, required this.invoice});

  final LnInvoiceInfo invoice;

  static Future<void> show(BuildContext context, LnInvoiceInfo invoice) async {
    if (invoice.expired()) {
      showToast(tr('This invoice has expired. Ask for a new one.'));
      return;
    }
    await showNymSheet<void>(
      context,
      (_) => LnInvoiceSheet(invoice: invoice),
      barrierColor: context.nym.isLight
          ? const Color(0x73000000)
          : const Color(0xBF000000),
    );
  }

  @override
  ConsumerState<LnInvoiceSheet> createState() => _LnInvoiceSheetState();
}

class _LnInvoiceSheetState extends ConsumerState<LnInvoiceSheet> {
  bool _copied = false;
  Timer? _copiedTimer;

  @override
  void dispose() {
    _copiedTimer?.cancel();
    super.dispose();
  }

  Future<void> _copy() async {
    await Clipboard.setData(ClipboardData(text: widget.invoice.pr));
    if (!mounted) return;
    setState(() => _copied = true);
    _copiedTimer?.cancel();
    _copiedTimer = Timer(const Duration(seconds: 2), () {
      if (mounted) setState(() => _copied = false);
    });
  }

  Future<void> _openWallet() async {
    var launched = false;
    try {
      launched = await launchUrl(Uri.parse('lightning:${widget.invoice.pr}'),
          mode: LaunchMode.externalApplication);
    } catch (_) {}
    if (launched) return;
    await Clipboard.setData(ClipboardData(text: widget.invoice.pr));
    showToast(tr(
        'No Lightning wallet found to open the invoice. It has been copied - paste it into your wallet.'));
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final invoice = widget.invoice;
    final dim = TextStyle(color: c.textDim, fontSize: 13);
    final body = Material(
      type: MaterialType.transparency,
      child: Stack(
        children: [
          SingleChildScrollView(
            padding: const EdgeInsets.all(32),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Container(
                  padding: const EdgeInsets.only(bottom: 14),
                  decoration: BoxDecoration(
                    border: Border(bottom: BorderSide(color: c.glassBorder)),
                  ),
                  child: Text(
                    tr('Pay Lightning Invoice').toUpperCase(),
                    style: TextStyle(
                      color: c.primary,
                      fontSize: 22,
                      fontWeight: FontWeight.w700,
                      letterSpacing: 1.5,
                    ),
                  ),
                ),
                const SizedBox(height: 24),
                Text(
                  lnAmountLabel(invoice),
                  textAlign: TextAlign.center,
                  style: TextStyle(
                    color: c.lightning,
                    fontSize: 26,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                if (invoice.note.isNotEmpty) ...[
                  const SizedBox(height: 6),
                  Text(invoice.note,
                      textAlign: TextAlign.center,
                      style: TextStyle(color: c.text, fontSize: 15)),
                ],
                const SizedBox(height: 6),
                ListenableBuilder(
                  listenable: RelativeTimeTicker.instance,
                  builder: (context, _) => Text(
                    invoice.test
                        ? '${lnExpiryLabel(invoice)} · ${tr('Test network')}'
                        : lnExpiryLabel(invoice),
                    textAlign: TextAlign.center,
                    style: dim,
                  ),
                ),
                if (invoice.sats == null) ...[
                  const SizedBox(height: 6),
                  Text(tr('Choose the amount in your wallet.'),
                      textAlign: TextAlign.center, style: dim),
                ],
                PayPanel(
                  pr: invoice.pr,
                  byHand: [
                    const SizedBox(height: 20),
                    Center(
                      child: Container(
                        padding: const EdgeInsets.all(10),
                        decoration: BoxDecoration(
                          color: Colors.white,
                          border: Border.all(
                              color: c.lightning.withValues(alpha: 0.3), width: 2),
                          borderRadius: NymRadius.rsm,
                        ),
                        child: QrImageView(
                          data: invoice.pr,
                          size: 220,
                          padding: EdgeInsets.zero,
                          backgroundColor: Colors.white,
                        ),
                      ),
                    ),
                    const SizedBox(height: 20),
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: c.subtleFill,
                        border: Border.all(
                            color: c.lightning.withValues(alpha: 0.3)),
                        borderRadius: NymRadius.rsm,
                      ),
                      child: Text(
                        invoice.pr,
                        maxLines: 4,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: c.textDim, fontSize: 12),
                      ),
                    ),
                  ],
                  actions: (byHand) => DialogActions(
                    children: [
                      if (byHand) ...[
                        DialogButton.secondary(
                            label: _copied ? tr('Copied!') : tr('Copy Invoice'),
                            onTap: _copy),
                        DialogButton(
                            label: tr('Open Wallet'), onTap: _openWallet),
                      ] else
                        DialogButton.secondary(
                            label: tr('Close'),
                            onTap: () => Navigator.of(context).pop()),
                    ],
                  ),
                  onPaid: () {
                    showToast(tr('Paid.'), kind: ToastKind.success);
                    Navigator.of(context).pop();
                  },
                ),
              ],
            ),
          ),
          ModalChrome.closeChip(c, () => Navigator.of(context).pop()),
        ],
      ),
    );
    return nymSheetOr(
      context,
      body,
      (body) => KeyboardInsetDialog(
        child: Container(
          constraints: const BoxConstraints(maxWidth: 400),
          width: MediaQuery.of(context).size.width * 0.9,
          margin: const EdgeInsets.all(16),
          clipBehavior: Clip.antiAlias,
          decoration: BoxDecoration(
            color: c.bgSecondary,
            border: Border.all(color: c.glassBorder),
            borderRadius: NymRadius.rxl,
          ),
          child: body,
        ),
      ),
    );
  }
}
