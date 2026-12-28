import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/constants/app_distribution.dart';
import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../widgets/common/dialog_button.dart';
import '../ecash/ecash_service.dart';
import '../ecash/ecash_sheet.dart';
import '../i18n/i18n.dart';
import '../toasts/toast_center.dart';
import '../toasts/toast_model.dart';
import '../zaps/ln_invoice.dart';
import 'wallet_service.dart';

class PayPanel extends ConsumerStatefulWidget {
  const PayPanel({
    super.key,
    required this.pr,
    required this.byHand,
    required this.actions,
    required this.onPaid,
    this.confirms = false,
  });

  final String pr;
  final List<Widget> byHand;
  final Widget Function(bool byHand) actions;
  final VoidCallback onPaid;
  final bool confirms;

  @override
  ConsumerState<PayPanel> createState() => _PayPanelState();
}

class _PayPanelState extends ConsumerState<PayPanel> {
  late final WalletService _wallets = ref.read(walletProvider);
  late final EcashService _ecash = ref.read(ecashProvider);
  bool _byHand = false;
  bool _busy = false;
  bool _done = false;
  bool _paid = false;
  String _status = '';

  @override
  void initState() {
    super.initState();
    _wallets.addListener(_changed);
    _ecash.addListener(_changed);
    unawaited(_wallets.load());
  }

  @override
  void didUpdateWidget(PayPanel old) {
    super.didUpdateWidget(old);
    if (old.pr == widget.pr) return;
    _byHand = _busy = _done = _paid = false;
    _status = '';
  }

  @override
  void dispose() {
    _wallets.removeListener(_changed);
    _ecash.removeListener(_changed);
    super.dispose();
  }

  void _changed() {
    if (mounted) setState(() {});
  }

  void _settled(String pr) {
    if (!mounted || widget.pr != pr) {
      showToast(tr('Paid.'), kind: ToastKind.success);
      return;
    }
    setState(() {
      _busy = false;
      _done = _paid = true;
      _status = widget.confirms ? tr('Paid. Waiting for confirmation…') : '';
    });
    widget.onPaid();
  }

  Future<void> _payWallet(LinkedWallet w) async {
    if (_busy) return;
    final pr = widget.pr;
    setState(() {
      _busy = true;
      _status = tr('Paying…');
    });
    try {
      if (await w.client.pay(pr)) return _settled(pr);
      if (!mounted || widget.pr != pr) {
        showToast(tr(kNwcUnsure));
        return;
      }
      setState(() {
        _busy = false;
        _done = true;
        _status = tr(kNwcUnsure);
      });
    } catch (e) {
      final text = nwcErrorText(e);
      if (!mounted || widget.pr != pr) {
        showToast(text);
        return;
      }
      setState(() {
        _busy = false;
        _status = text;
      });
    }
  }

  Future<void> _payPocket() async {
    final pr = widget.pr;
    if (await EcashSheet.openPay(context, pr)) _settled(pr);
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final inv = decodeLnInvoice(widget.pr);
    final sats = inv == null || inv.test ? null : inv.sats?.ceil();
    final wallet = _wallets.wallet;
    final balance = _ecash.pocket?.balance ?? 0;
    final linked = wallet != null && sats != null;
    final pocket =
        kEcashOn && _ecash.ready && sats != null && balance >= sats;
    final quick = (linked || pocket) && !_done;
    final byHand = !_done && (_byHand || !(linked || pocket));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (quick) ...[
          const SizedBox(height: 16),
          if (linked)
            DialogButton(
              key: const ValueKey('payWallet'),
              label: tr('Pay {sats} with {wallet}', {
                'sats': ecashSats(sats),
                'wallet': wallet.label,
              }),
              fullWidth: true,
              onTap: _busy ? null : () => unawaited(_payWallet(wallet)),
            ),
          if (linked && pocket) const SizedBox(height: 10),
          if (pocket)
            (linked ? DialogButton.secondary : DialogButton.new)(
              key: const ValueKey('payPocket'),
              label: tr('Pay from ecash pocket ({sats})', {
                'sats': ecashSats(balance),
              }),
              fullWidth: true,
              onTap: _busy ? null : () => unawaited(_payPocket()),
            ),
          if (!_byHand)
            _link(
              c,
              'payByHand',
              'Pay with another wallet',
              _busy ? null : () => setState(() => _byHand = true),
            ),
        ],
        if (byHand) ...widget.byHand,
        if (byHand && wallet == null)
          _link(
            c,
            'payLink',
            'Link your wallet to pay without the code',
            () => unawaited(EcashSheet.openLink(context)),
          ),
        if (_status.isNotEmpty)
          Semantics(
            liveRegion: true,
            child: Container(
              key: const ValueKey('payStatus'),
              margin: const EdgeInsets.only(top: 12),
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: c.subtleFill,
                border: Border.all(
                  color: _busy
                      ? c.warning
                      : _paid
                      ? c.primary
                      : c.glassBorder,
                ),
                borderRadius: NymRadius.rsm,
              ),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  if (_busy || (_paid && widget.confirms)) ...[
                    SizedBox(
                      width: 15,
                      height: 15,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: c.primary,
                      ),
                    ),
                    const SizedBox(width: 10),
                  ],
                  Flexible(
                    child: Text(
                      _status,
                      textAlign: TextAlign.center,
                      style: TextStyle(color: c.text, height: 1.4),
                    ),
                  ),
                ],
              ),
            ),
          ),
        const SizedBox(height: 16),
        widget.actions(byHand),
      ],
    );
  }

  Widget _link(NymColors c, String key, String label, VoidCallback? run) =>
      Padding(
        padding: const EdgeInsets.only(top: 8),
        child: Center(
          child: TextButton(
            key: ValueKey(key),
            onPressed: run,
            style: TextButton.styleFrom(foregroundColor: c.primary),
            child: Text(tr(label), textAlign: TextAlign.center),
          ),
        ),
      );
}
