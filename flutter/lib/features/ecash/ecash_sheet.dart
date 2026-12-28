import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/constants/app_distribution.dart';
import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../core/utils/haptics.dart';
import '../../core/utils/secret_screen.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../../widgets/common/app_dialog.dart';
import '../../widgets/common/dialog_button.dart';
import '../../widgets/common/keyboard_inset_dialog.dart';
import '../../widgets/common/nym_sheet.dart';
import '../i18n/i18n.dart';
import '../identity/modal_chrome.dart';
import '../messages/format/discord_timestamp.dart';
import '../toasts/toast_center.dart';
import '../toasts/toast_model.dart';
import '../shop/shop_purchase_policy.dart';
import '../wallet/nwc.dart';
import '../wallet/wallet_service.dart';
import '../zaps/ln_invoice.dart';
import 'cashu_token.dart';
import 'ecash_pocket.dart';
import 'ecash_service.dart';

const String ecashHint =
    'A small pocket of digital cash for sending sats in private chats, even '
    'over the mesh without internet.';

const String walletSettingsHint =
    'Link your own Lightning wallet to pay in one tap, and keep a small ecash '
    'pocket: digital cash you can send in private chats and groups, even over '
    'the mesh.';

const String _payHint =
    'Link your own wallet to zap and pay invoices in one tap, with no code to '
    'scan.';

const String _shopHint =
    'Link your own wallet to zap, buy Nymbot credits and shop items, and pay '
    'invoices in one tap, with no code to scan.';

enum _View {
  loading,
  locked,
  setup,
  home,
  send,
  made,
  receive,
  token,
  topUp,
  topUpWait,
  cashOut,
  review,
  asking,
  mints,
  words,
  restore,
  wallet,
  link,
  lnPay,
  lnReview,
  lnReceive,
  lnWait,
}

class EcashZap {
  const EcashZap(this.target, this.messageId);

  final EcashTarget target;
  final String messageId;
}

class EcashSheet extends ConsumerStatefulWidget {
  const EcashSheet({
    super.key,
    this.token,
    this.pr = '',
    this.send = false,
    this.wallet = false,
    this.link = false,
    this.zap,
    this.note = '',
    this.amount = 0,
  });

  final CashuToken? token;
  final String pr;
  final bool send;
  final bool wallet;
  final bool link;
  final EcashZap? zap;
  final String note;
  final int amount;

  static Future<bool?> _show(BuildContext context, EcashSheet sheet) =>
      showNymSheet<bool>(
        context,
        (_) => sheet,
        barrierColor: Colors.black.withValues(alpha: 0.7),
      );

  static Future<void> open(BuildContext context) =>
      _show(context, const EcashSheet());

  static Future<void> openWallet(BuildContext context) =>
      _show(context, const EcashSheet(wallet: true));

  static Future<void> openLink(BuildContext context) =>
      _show(context, const EcashSheet(link: true));

  static bool canZap(BuildContext context, String pubkey) {
    if (!kEcashOn || !context.mounted) return false;
    final read = ProviderScope.containerOf(context, listen: false).read;
    final ctl = read(nostrControllerProvider);
    return pubkey.isNotEmpty &&
        pubkey != ctl.identity?.pubkey &&
        !ctl.isVerifiedBot(pubkey) &&
        !read(appStateProvider).blockedUsers.contains(pubkey) &&
        !ecashBlockedIn(read, ChatView.pm(pubkey)) &&
        read(ecashProvider).pocket != null;
  }

  static bool openZap(
    BuildContext context,
    String pubkey, {
    String? messageId,
    String note = '',
    int amount = 0,
  }) {
    if (!canZap(context, pubkey)) return false;
    final read = ProviderScope.containerOf(context, listen: false).read;
    unawaited(
      _show(
        context,
        EcashSheet(
          send: true,
          zap: EcashZap(
            EcashTarget(
              ChatView.pm(pubkey),
              read(nostrControllerProvider).ecashNym(pubkey),
            ),
            messageId ?? '',
          ),
          note: note,
          amount: amount,
        ),
      ),
    );
    return true;
  }

  static Future<void> openSend(BuildContext context) =>
      _show(context, const EcashSheet(send: true));

  static Future<void> openToken(BuildContext context, CashuToken token) =>
      _show(context, EcashSheet(token: token));

  static Future<bool> openPay(BuildContext context, String pr) async =>
      await _show(context, EcashSheet(pr: pr)) ?? false;

  @override
  ConsumerState<EcashSheet> createState() => _EcashSheetState();
}

class _EcashSheetState extends ConsumerState<EcashSheet> {
  final _amount = TextEditingController();
  final _note = TextEditingController();
  final _paste = TextEditingController();
  final _to = TextEditingController();
  final _url = TextEditingController();
  final _phrase = TextEditingController();
  final _uri = TextEditingController();

  late final EcashService _service = ref.read(ecashProvider);
  late final WalletService _wallets = ref.read(walletProvider);
  LinkedWallet? _linked;
  bool _toWallet = false;
  bool _byHand = false;
  String _balance = '';
  LnInvoiceInfo? _lnInvoice;
  EcashTarget? _target;
  _View _view = _View.loading;
  bool _busy = false;
  String _status = '';
  String _copied = '';
  String _chosen = kEcashMints.first.url;
  CashuToken? _token;
  bool _inside = false;
  ({String token, int amount, String mint})? _made;
  String _madeNote = '';
  ({String id, String pr, int amount})? _wait;
  EcashQuote? _quote;
  String _payTo = '';
  bool _restoreFromSetup = false;
  bool _held = false;
  int _turn = 0;

  EcashPocket get _pocket => _service.pocket!;

  @override
  void initState() {
    super.initState();
    _target = widget.zap?.target ?? ecashTargetOf(ref);
    _note.text = widget.note;
    if (widget.amount > 0) _amount.text = '${widget.amount}';
    _service.addListener(_changed);
    unawaited(_open());
  }

  @override
  void dispose() {
    _service.removeListener(_changed);
    _secret(false);
    for (final c in [_amount, _note, _paste, _to, _url, _phrase, _uri]) {
      c.dispose();
    }
    super.dispose();
  }

  void _changed() {
    if (mounted) setState(() {});
  }

  void _secret(bool on) {
    if (_held == on) return;
    _held = on;
    unawaited(on ? SecretScreen.hold() : SecretScreen.release());
  }

  Future<void> _open() async {
    final token = widget.token;
    if (token != null && !kEcashOn) {
      _token = token;
      return _go(_View.token);
    }
    final p = _service.pocket;
    if (p != null && kEcashOn) {
      await p.open();
      _service.start();
    }
    if (!mounted) return;
    if (widget.link) return _go(_View.link);
    _linked = _wallets.wallet;
    unawaited(_wallets.load().then((_) => _relink()));
    if (widget.wallet) {
      await _hub();
      if (p?.ready ?? false) unawaited(_service.sync());
      return;
    }
    if (p == null || p.broken) return _go(_View.locked);
    if (token != null) {
      _token = token;
      _go(_View.token);
    } else if (!p.ready) {
      _go(_View.setup);
    } else if (widget.pr.isNotEmpty) {
      _go(_View.asking);
      final q = await _run(() => p.quote(widget.pr));
      if (q != null && mounted) {
        _quote = q;
        _go(_View.review);
      }
    } else if (widget.send && p.balance > 0) {
      _go(_View.send);
    } else {
      _home();
    }
    if (p.ready) unawaited(_service.sync());
  }

  void _go(_View v, [String status = '']) {
    if (!mounted) return;
    _turn++;
    _secret(v == _View.words || v == _View.restore);
    setState(() {
      _view = v;
      _busy = false;
      _status = status;
      _copied = '';
    });
  }

  void _relink() {
    if (mounted) setState(() => _linked = _wallets.wallet);
  }

  Future<void> _hub([String status = '']) async {
    final w = await _wallets.load();
    if (!mounted) return;
    _linked = w;
    _balance = w == null ? '' : '…';
    _go(_View.wallet, status);
    if (w == null) return;
    final turn = _turn;
    bool here() => mounted && _turn == turn;
    try {
      final n = await w.client.balance();
      if (here()) setState(() => _balance = ecashSats(n));
    } catch (e) {
      if (!here()) return;
      final quiet = e is NwcError && (e.code == 'cannot' || e.code == 'refused');
      setState(() {
        _balance = '';
        if (!quiet) _status = nwcErrorText(e);
      });
    }
  }

  void _home() => _go(_pocket.ready ? _View.home : _View.setup);

  void _close([bool done = false]) => Navigator.of(context).pop(done);

  Future<T?> _run<T>(Future<T> Function() fn, [String status = '']) async {
    if (_busy) return null;
    setState(() {
      _busy = true;
      _status = status;
    });
    try {
      return await fn();
    } catch (e) {
      final text = e is NwcError ? nwcErrorText(e) : ecashErrorText(e);
      if (mounted) {
        setState(() {
          _busy = false;
          _status = text;
        });
      } else {
        showToast(text);
      }
      return null;
    }
  }

  int _amountOf() {
    final n = int.tryParse(_amount.text.replaceAll(RegExp('[^0-9]'), ''));
    if (n == null || n < 1) throw const EcashError('amount');
    return n;
  }

  Future<void> _copy(String value, String id) async {
    await Clipboard.setData(ClipboardData(text: value));
    if (mounted) setState(() => _copied = id);
  }

  Future<void> _wallet(String uri, String none) async {
    var ok = false;
    try {
      ok = await launchUrl(
        Uri.parse(uri),
        mode: LaunchMode.externalApplication,
      );
    } catch (_) {}
    if (!ok) showToast(tr(none));
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final view = switch (_view) {
      _View.loading => _page(
        c,
        'Ecash pocket',
        [_text(c, tr('Loading…'))],
        [_closeBtn(c)],
      ),
      _View.locked => _page(
        c,
        'Ecash pocket',
        [_text(c, tr(kEcashErrors['locked']!))],
        [..._hubBtn(c), _closeBtn(c)],
      ),
      _View.setup => _setup(c),
      _View.home => _homeView(c),
      _View.send => _sendView(c),
      _View.made => _madeView(c),
      _View.receive => _receiveView(c),
      _View.token => _tokenView(c),
      _View.topUp => _topUpView(c),
      _View.topUpWait => _topUpWaitView(c),
      _View.cashOut => _cashOutView(c),
      _View.review => _reviewView(c),
      _View.asking => _page(
        c,
        'Pay from pocket',
        [if (_busy) _text(c, tr('Asking the mint…'))],
        [_closeBtn(c)],
      ),
      _View.mints => _mintsView(c),
      _View.words => _wordsView(c),
      _View.restore => _restoreView(c),
      _View.wallet => _walletView(c),
      _View.link => _linkView(c),
      _View.lnPay => _lnPayView(c),
      _View.lnReview => _lnReviewView(c),
      _View.lnReceive => _lnReceiveView(c),
      _View.lnWait => _lnWaitView(c),
    };
    return nymSheetOr(
      context,
      Material(
        type: MaterialType.transparency,
        child: SingleChildScrollView(
          key: ValueKey(_view),
          padding: ModalChrome.sheetPadding,
          child: view,
        ),
      ),
      (_) => KeyboardInsetDialog(
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: Material(
              color: Colors.transparent,
              child: ModalChrome.box(
                c,
                child: SingleChildScrollView(
                  key: ValueKey(_view),
                  padding: const EdgeInsets.all(32),
                  child: view,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _page(
    NymColors c,
    String title,
    List<Widget?> children,
    List<Widget> actions,
  ) => Column(
    mainAxisSize: MainAxisSize.min,
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      Container(
        padding: const EdgeInsets.only(bottom: 14),
        margin: const EdgeInsets.only(bottom: 20),
        decoration: BoxDecoration(
          border: Border(bottom: BorderSide(color: c.glassBorder)),
        ),
        child: Text(
          tr(title).toUpperCase(),
          style: TextStyle(
            color: c.primary,
            fontSize: 22,
            fontWeight: FontWeight.w700,
            letterSpacing: 1.5,
          ),
        ),
      ),
      ...children.nonNulls,
      if (_status.isNotEmpty)
        Semantics(
          liveRegion: true,
          child: Padding(
            padding: const EdgeInsets.only(top: 4),
            child: Text(
              _status,
              key: const ValueKey('ecashStatus'),
              style: TextStyle(
                color: _busy ? c.textDim : c.danger,
                fontSize: 13,
                height: 1.4,
              ),
            ),
          ),
        ),
      const SizedBox(height: 20),
      DialogActions(children: actions),
    ],
  );

  Widget _text(NymColors c, String text) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: Text(
      text,
      style: TextStyle(color: c.textDim, fontSize: 13, height: 1.5),
    ),
  );

  Widget _closeBtn(NymColors c, [String label = 'Close']) =>
      ModalChrome.iconButton(c, tr(label), _close);

  List<Widget> _hubBtn(NymColors c) => [
    if (widget.wallet) _backBtn(c, () => unawaited(_hub())),
  ];

  Widget _backBtn(NymColors c, [VoidCallback? run]) =>
      ModalChrome.iconButton(c, tr('Back'), _busy ? null : run ?? _home);

  Widget _goBtn(NymColors c, String key, String label, VoidCallback run) =>
      KeyedSubtree(
        key: ValueKey(key),
        child: ModalChrome.sendButton(
          c,
          tr(label),
          _busy ? null : run,
          child: _busy
              ? SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(
                    strokeWidth: 2,
                    color: c.primary,
                  ),
                )
              : null,
        ),
      );

  Widget _copyBtn(
    NymColors c,
    String value, {
    String label = 'Copy',
    bool main = false,
  }) => main
      ? DialogButton(
          label: _copied == value ? tr('Copied') : tr(label),
          onTap: () => _copy(value, value),
        )
      : ModalChrome.iconButton(
          c,
          _copied == value ? tr('Copied') : tr(label),
          () => _copy(value, value),
        );

  Widget _small(NymColors c, String label, VoidCallback? run, {String? key}) =>
      Opacity(
        opacity: run == null ? 0.4 : 1,
        child: OutlinedButton(
          key: key == null ? null : ValueKey(key),
          onPressed: run,
          style: OutlinedButton.styleFrom(
            foregroundColor: c.text,
            disabledForegroundColor: c.text,
            backgroundColor: c.subtleFill,
            side: BorderSide(color: c.glassBorder),
            minimumSize: const Size(0, 36),
            padding: const EdgeInsets.symmetric(horizontal: 12),
            tapTargetSize: MaterialTapTargetSize.padded,
            shape: const RoundedRectangleBorder(borderRadius: NymRadius.rsm),
          ),
          child: Text(
            label,
            style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
          ),
        ),
      );

  Widget _field(
    NymColors c,
    String key,
    String label,
    TextEditingController t, {
    VoidCallback? enter,
    bool number = false,
    bool url = false,
    int rows = 1,
    int? max,
    String hint = '',
    bool focus = false,
    ValueChanged<String>? changed,
  }) => Padding(
    padding: const EdgeInsets.only(bottom: 14),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        ModalChrome.formLabel(c, label),
        const SizedBox(height: 6),
        ModalChrome.focusRing(
          c,
          child: TextField(
            key: ValueKey(key),
            controller: t,
            enabled: !_busy,
            autofocus: focus,
            minLines: rows,
            maxLines: rows,
            maxLength: max,
            autocorrect: false,
            enableSuggestions: false,
            keyboardType: number
                ? TextInputType.number
                : url
                ? TextInputType.url
                : rows > 1
                ? TextInputType.multiline
                : TextInputType.text,
            inputFormatters: [
              if (number) FilteringTextInputFormatter.digitsOnly,
            ],
            onChanged: changed,
            onSubmitted: enter == null ? null : (_) => enter(),
            style: TextStyle(color: c.inputText, fontSize: 15),
            decoration: ModalChrome.inputDecoration(
              c,
              hint,
            ).copyWith(counterText: ''),
          ),
        ),
      ],
    ),
  );

  Widget _amountField(NymColors c, VoidCallback enter, {bool focus = true}) =>
      _field(
        c,
        'ecashAmount',
        tr('Amount in sats'),
        _amount,
        enter: enter,
        number: true,
        max: 7,
        focus: focus,
      );

  Widget _big(NymColors c, String value, String sub) => Padding(
    padding: const EdgeInsets.only(top: 4, bottom: 16),
    child: Column(
      children: [
        Text(
          value,
          key: const ValueKey('ecashBig'),
          textAlign: TextAlign.center,
          style: TextStyle(
            color: c.text,
            fontSize: 30,
            height: 1.2,
            fontWeight: FontWeight.w700,
            fontFeatures: const [FontFeature.tabularFigures()],
          ),
        ),
        if (sub.isNotEmpty) ...[
          const SizedBox(height: 4),
          Text(
            sub,
            textAlign: TextAlign.center,
            style: TextStyle(color: c.textDim, fontSize: 14),
          ),
        ],
      ],
    ),
  );

  Widget _row(
    NymColors c,
    String main,
    String sub, {
    List<Widget> actions = const [],
    String end = '',
  }) => Container(
    padding: const EdgeInsets.symmetric(vertical: 8),
    decoration: BoxDecoration(
      border: Border(top: BorderSide(color: c.glassBorder)),
    ),
    child: Row(
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(main, style: TextStyle(color: c.text, fontSize: 14)),
              Text(
                sub,
                style: TextStyle(color: c.textDim, fontSize: 12, height: 1.4),
              ),
            ],
          ),
        ),
        for (final a in actions) ...[const SizedBox(width: 8), a],
        if (end.isNotEmpty) ...[
          const SizedBox(width: 10),
          Text(
            end,
            style: TextStyle(
              color: c.text,
              fontSize: 14,
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
          ),
        ],
      ],
    ),
  );

  Widget? _list(NymColors c, String title, List<Widget> rows) => rows.isEmpty
      ? null
      : Padding(
          padding: const EdgeInsets.only(bottom: 16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              ModalChrome.formLabel(c, tr(title)),
              const SizedBox(height: 6),
              ...rows,
            ],
          ),
        );

  Widget _setup(NymColors c) {
    Widget pick(String value, String name, String sub) => Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Semantics(
        inMutuallyExclusiveGroup: true,
        checked: _chosen == value,
        child: InkWell(
          key: ValueKey('ecashMint-$name'),
          borderRadius: NymRadius.rsm,
          onTap: _busy ? null : () => setState(() => _chosen = value),
          child: Container(
            constraints: const BoxConstraints(minHeight: 48),
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            decoration: BoxDecoration(
              border: Border.all(
                color: _chosen == value ? c.primary : c.glassBorder,
              ),
              borderRadius: NymRadius.rsm,
            ),
            child: Row(
              children: [
                Icon(
                  _chosen == value
                      ? Icons.radio_button_checked
                      : Icons.radio_button_off,
                  size: 20,
                  color: _chosen == value ? c.primary : c.textDim,
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(name, style: TextStyle(color: c.text, fontSize: 14)),
                      Text(
                        sub,
                        style: TextStyle(color: c.textDim, fontSize: 12),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
    return _page(
      c,
      'Ecash pocket',
      [
        if (widget.zap != null)
          _text(
            c,
            tr('Add money to your ecash pocket, then zap {name} again.', {
              'name': widget.zap!.target.name,
            }),
          ),
        _text(c, tr(ecashHint)),
        _text(
          c,
          tr(
            'Ecash is issued by a mint. The mint holds the real bitcoin and you hold its coins, so only keep what you would carry in cash. If the mint shuts down, the money is gone. Nymchat does not run any mint and cannot get money back.',
          ),
        ),
        ModalChrome.formLabel(c, tr('Choose who holds your money')),
        const SizedBox(height: 8),
        for (final m in kEcashMints) pick(m.url, m.name, mintLabelOf(m.url)),
        pick('', tr('Another mint'), tr('Type its address')),
        if (_chosen.isEmpty)
          _field(
            c,
            'ecashMintUrl',
            tr('Mint address'),
            _url,
            url: true,
            hint: 'https://',
          ),
        const SizedBox(height: 4),
        _text(
          c,
          tr('The pocket stays on this device and holds up to {cap} sats.', {
            'cap': ecashNumber(kEcashCap),
          }),
        ),
      ],
      [
        if (widget.wallet)
          ..._hubBtn(c)
        else
          ModalChrome.iconButton(c, tr('Cancel'), _busy ? null : _close),
        ModalChrome.iconButton(
          c,
          tr('Restore'),
          _busy ? null : () => _startRestore(true),
        ),
        _goBtn(c, 'ecashStart', 'Start', () async {
          final ok = await _run(() async {
            await _pocket.addMint(_chosen.isEmpty ? _url.text : _chosen);
            return true;
          });
          if (ok == true) _home();
        }),
      ],
    );
  }

  void _startSend() {
    _amount.clear();
    _note.clear();
    _go(_View.send);
  }

  void _startRestore([bool setup = false]) {
    _restoreFromSetup = setup;
    _phrase.clear();
    final main = _pocket.state?.main ?? '';
    _url.text = main.isEmpty ? kEcashMints.first.url : main;
    _go(_View.restore);
  }

  Widget _homeView(NymColors c) {
    final p = _pocket;
    final s = p.state;
    if (s == null) return _setup(c);
    final held = [
      for (final e in s.mints.entries)
        if (e.value.balance > 0) e.key,
    ];
    Widget big(String key, String label, VoidCallback? run) => Expanded(
      child: DialogButton.secondary(
        key: ValueKey(key),
        label: tr(label),
        onTap: run,
        fullWidth: true,
      ),
    );
    String when(int ms) => relativeTimestamp(ms ~/ 1000);
    const names = {
      'top': 'Topped up',
      'in': 'Received',
      'out': 'Sent',
      'back': 'Taken back',
      'late': 'Too late, already claimed',
      'pay': 'Paid',
      'found': 'Restored',
    };
    return _page(
      c,
      'Ecash pocket',
      [
        if (widget.zap != null)
          _text(
            c,
            tr('Add money to your ecash pocket, then zap {name} again.', {
              'name': widget.zap!.target.name,
            }),
          ),
        _big(
          c,
          ecashSats(p.balance),
          held.length > 1
              ? tr('Held by {n} mints', {'n': held.length})
              : tr('Held by {mint}', {
                  'mint': p.nameOf(held.isEmpty ? s.main : held.first),
                }),
        ),
        Row(
          children: [
            big('ecashSend', 'Send', p.balance > 0 ? _startSend : null),
            const SizedBox(width: 10),
            big('ecashReceive', 'Receive', () {
              _paste.clear();
              _go(_View.receive);
            }),
          ],
        ),
        const SizedBox(height: 10),
        Row(
          children: [
            big('ecashTopUp', 'Top up', () {
              _amount.clear();
              _go(_View.topUp);
            }),
            const SizedBox(width: 10),
            big(
              'ecashCashOut',
              'Cash out',
              p.balance > 0
                  ? () {
                      _amount.clear();
                      _to.text =
                          ref
                              .read(nostrControllerProvider)
                              .ownLightningAddress ??
                          '';
                      _toWallet = _linked != null;
                      _go(_View.cashOut);
                    }
                  : null,
            ),
          ],
        ),
        const SizedBox(height: 16),
        if (p.balance > 0 && !s.backedUp)
          Container(
            margin: const EdgeInsets.only(bottom: 16),
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: BoxDecoration(
              color: c.lightning.withValues(alpha: 0.08),
              border: Border.all(color: c.lightning.withValues(alpha: 0.4)),
              borderRadius: NymRadius.rsm,
            ),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    tr(
                      'If this device is lost, only 12 words can bring this money back.',
                    ),
                    style: TextStyle(color: c.text, fontSize: 13, height: 1.4),
                  ),
                ),
                const SizedBox(width: 12),
                _small(
                  c,
                  tr('Write them down'),
                  () => _go(_View.words),
                  key: 'ecashBackUp',
                ),
              ],
            ),
          ),
        _list(c, 'In progress', [
          for (final o in p.pending)
            o.kind == 'mint'
                ? _row(
                    c,
                    tr('Top up {sats}', {'sats': ecashSats(o.amount)}),
                    tr('Waiting for your payment'),
                    actions: [
                      _small(c, tr('Show'), () => _showInvoice(o)),
                      _small(
                        c,
                        tr('Cancel'),
                        () => unawaited(p.cancelTopUp(o.id)),
                      ),
                    ],
                  )
                : _row(
                    c,
                    o.kind == 'melt'
                        ? tr('Paying {sats}', {'sats': ecashSats(o.amount)})
                        : tr('Exchanging {sats}', {
                            'sats': ecashSats(o.amount),
                          }),
                    tr('Waiting for the mint'),
                  ),
          for (final w in p.waiting)
            _row(
              c,
              tr('Receiving {sats}', {'sats': ecashSats(w.amount)}),
              w.ok
                  ? tr('Not confirmed yet, signature checked')
                  : tr('Not confirmed yet'),
              actions: [
                if (!w.busy)
                  _small(c, tr('Remove'), () => unawaited(_forget(w))),
              ],
            ),
        ]),
        _list(c, 'Sent, not claimed yet', [
          for (final x in p.openSent)
            _row(
              c,
              ecashSats(x.amount),
              tr('Sent {time}', {'time': when(x.at)}),
              actions: [
                _small(
                  c,
                  _copied == x.id ? tr('Copied') : tr('Copy'),
                  () => _copy(x.token, x.id),
                ),
                _small(
                  c,
                  tr('Take back'),
                  _busy ? null : () => unawaited(_takeBack(x.id)),
                ),
              ],
            ),
        ]),
        _list(c, 'Activity', [
          for (final l in s.log.take(8))
            _row(
              c,
              tr(names[l.kind] ?? 'Received') +
                  (l.kind == 'pay' && l.to.isNotEmpty ? ' · ${l.to}' : ''),
              when(l.at) +
                  (l.fee > 0
                      ? ' · ${tr('fee {sats}', {'sats': ecashSats(l.fee)})}'
                      : ''),
              end:
                  (l.kind == 'out' || l.kind == 'pay'
                      ? '−'
                      : l.kind == 'late'
                      ? ''
                      : '+') +
                  ecashSats(l.amount),
            ),
        ]),
        Wrap(
          alignment: WrapAlignment.center,
          spacing: 12,
          children: [
            for (final (key, label, run) in [
              (
                'ecashMints',
                'Mints',
                () {
                  _url.clear();
                  _go(_View.mints);
                },
              ),
              ('ecashWords', '12 words', () => _go(_View.words)),
              ('ecashRestore', 'Restore', _startRestore),
            ])
              TextButton(
                key: ValueKey(key),
                onPressed: run,
                style: TextButton.styleFrom(foregroundColor: c.primary),
                child: Text(tr(label)),
              ),
          ],
        ),
      ],
      [..._hubBtn(c), _closeBtn(c)],
    );
  }

  Future<void> _forget(EcashWait w) async {
    if (await showAppConfirm(
      context,
      tr('Remove this ecash? If nobody claimed it yet, you lose it.'),
      title: tr('Remove ecash'),
      okLabel: tr('Remove'),
      danger: true,
    )) {
      await _pocket.forget(w.id);
    }
  }

  Future<void> _takeBack(String id) async {
    final r = await _run(() => _pocket.takeBack(id));
    if (r != null) {
      showToast(
        r.waiting
            ? tr(
                "You're offline. Nymchat takes it back when you're online, unless someone claims it first.",
              )
            : tr('You took back {sats}.', {'sats': ecashSats(r.amount)}),
        kind: r.waiting ? ToastKind.info : ToastKind.success,
      );
    }
    if (mounted && _view != _View.loading) _go(_View.home, _status);
  }

  Future<({String token, int amount, String mint})> _makeToken(int n) async {
    final p = _pocket;
    if (n > p.balance) throw const EcashError('short');
    try {
      final zap = widget.zap;
      final note = _note.text.trim();
      return await p.send(
        n,
        note: note.isNotEmpty || zap == null
            ? note
            : tr(zap.messageId.isEmpty ? 'Zap for you' : 'Zap for your message'),
      );
    } on EcashError catch (e) {
      if (e.code != 'net') rethrow;
      if (p.pending.any((o) => o.kind == 'swap')) {
        throw const EcashError('pending');
      }
      final best = p.bestOffline(n);
      throw best > 0 ? EcashError('exact', n: best) : e;
    }
  }

  Future<void> _send() async {
    final target = _target;
    final ctl = ref.read(nostrControllerProvider);
    final r = await _run(() => _makeToken(_amountOf()));
    if (r == null) return;
    var note = '';
    if (target != null) {
      var out = false;
      try {
        out = await ctl.sendEcash(target.view, r.token);
      } catch (_) {}
      if (out) {
        if (widget.zap != null) {
          Haptics.medium();
          showToast(
            tr('You zapped {name} {sats}.', {
              'name': target.name,
              'sats': ecashSats(r.amount),
            }),
            kind: ToastKind.success,
          );
        }
        if (mounted) _close(true);
        return;
      }
      note = tr(
        "The message didn't go out. Your money is safe: copy the ecash and send it another way, or take it back.",
      );
    }
    _made = r;
    _madeNote = note;
    _go(_View.made);
  }

  Widget _sendView(NymColors c) => _page(
    c,
    widget.zap == null ? 'Send ecash' : 'Zap with ecash',
    [
      _big(c, ecashSats(_pocket.balance), tr('In your pocket')),
      if (_target != null) _text(c, tr('To {name}', {'name': _target!.name})),
      _amountField(c, _send),
      if (widget.zap != null)
        Padding(
          padding: const EdgeInsets.only(bottom: 14),
          child: Wrap(
            spacing: 8,
            runSpacing: 4,
            children: [
              for (final n in const [21, 100, 500, 1000])
                if (n <= _pocket.balance)
                  _small(
                    c,
                    ecashNumber(n),
                    _busy ? null : () => _amount.text = '$n',
                    key: 'ecashQuick-$n',
                  ),
            ],
          ),
        ),
      _field(
        c,
        'ecashNote',
        tr('Note (optional)'),
        _note,
        enter: _send,
        max: kEcashNoteMax,
      ),
      if (widget.zap != null)
        _text(
          c,
          tr(
            'It goes to them in a private message, even over the mesh. Nobody else sees who you zapped or how much.',
          ),
        ),
      if (_target?.group ?? false)
        _text(c, tr('In a group, the first person to claim it gets it.')),
      if (_target == null)
        _text(
          c,
          tr(
            'You get a line of text to copy. Whoever claims it first has the money.',
          ),
        ),
    ],
    [
      widget.send ? _closeBtn(c, 'Cancel') : _backBtn(c),
      _goBtn(
        c,
        'ecashSendGo',
        widget.zap != null
            ? 'Zap'
            : _target == null
            ? 'Make ecash'
            : 'Send',
        _send,
      ),
    ],
  );

  Widget _madeView(NymColors c) {
    final r = _made!;
    return _page(
      c,
      'Ecash',
      [
        _big(c, ecashSats(r.amount), _pocket.nameOf(r.mint)),
        if (_madeNote.isNotEmpty) _text(c, _madeNote),
        Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: c.subtleFill,
            border: Border.all(color: c.glassBorder),
            borderRadius: NymRadius.rsm,
          ),
          child: Text(
            r.token,
            maxLines: 4,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(color: c.textDim, fontSize: 12),
          ),
        ),
      ],
      [_backBtn(c), _copyBtn(c, r.token, main: true)],
    );
  }

  Widget _receiveView(NymColors c) {
    void next() {
      final t = decodeCashuToken(_paste.text);
      if (t == null) {
        setState(() => _status = tr(kEcashErrors['token']!));
        return;
      }
      _token = t;
      _inside = true;
      _go(_View.token);
    }

    return _page(
      c,
      'Receive ecash',
      [
        _field(
          c,
          'ecashPaste',
          tr('Paste ecash here'),
          _paste,
          rows: 4,
          hint: 'cashuB…',
          focus: true,
        ),
        _text(
          c,
          tr(
            'Ecash someone sends you in a chat has its own Claim button. Paste here when it came from somewhere else.',
          ),
        ),
      ],
      [_backBtn(c), _goBtn(c, 'ecashReceiveGo', 'Next', next)],
    );
  }

  Widget _tokenView(NymColors c) {
    final t = _token!;
    final look = kEcashOn ? _service.pocket?.look(t) : null;
    final status = look?.status ?? 'new';
    final leave = _inside ? _backBtn(c) : _closeBtn(c);
    final others = [
      _copyBtn(c, t.token),
      ModalChrome.iconButton(
        c,
        tr('Open in wallet'),
        _busy
            ? null
            : () => _wallet(
                'cashu:${t.token}',
                'No wallet found for ecash. Copy it and paste it into one.',
              ),
      ),
    ];
    final parts = [
      _big(c, ecashAmountLabel(t), mintLabelOf(t.mint)),
      if (t.note.isNotEmpty)
        Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: Text(
            t.note,
            textAlign: TextAlign.center,
            style: TextStyle(color: c.text, fontSize: 14, height: 1.4),
          ),
        ),
    ];
    if (status != 'new') {
      return _page(
        c,
        'Ecash',
        [...parts, _text(c, tr(kEcashStates[status]!))],
        [
          leave,
          if (status == 'sent') ...[
            _copyBtn(c, t.token),
            _goBtn(
              c,
              'ecashTakeBack',
              'Take back',
              () => unawaited(_takeBack(look!.key)),
            ),
          ],
        ],
      );
    }
    if (!kEcashOn) return _page(c, 'Ecash', parts, [leave, ...others]);
    if (!t.usable) {
      return _page(
        c,
        'Ecash',
        [
          ...parts,
          _text(
            c,
            tr(
              kEcashErrors[t.unit != 'sat'
                  ? 'unit'
                  : t.locked
                  ? 'locked-token'
                  : 'newer']!,
            ),
          ),
        ],
        [leave, ...others],
      );
    }
    return _page(
      c,
      'Claim ecash?',
      [
        ...parts,
        if (!(look?.known ?? false)) ...[
          _text(
            c,
            tr(
              'This money is held by {mint}. Nymchat has not checked this mint. If it shuts down or refuses to pay, the money is gone.',
              {'mint': mintLabelOf(t.mint)},
            ),
          ),
          if (!_service.ready)
            _text(
              c,
              tr(
                'Claiming it opens an ecash pocket on this device. You can cash it out to any Lightning wallet.',
              ),
            ),
        ],
      ],
      [
        leave,
        ...others,
        _goBtn(c, 'ecashClaim', 'Claim', () async {
          setState(() => _busy = true);
          final r = await _service.claim(t, true);
          if (!mounted) return;
          if (!r.ok) {
            setState(() {
              _busy = false;
              _status = r.text;
            });
          } else if (_inside) {
            _home();
          } else {
            _close(true);
          }
        }),
      ],
    );
  }

  Widget _topUpView(NymColors c) {
    Future<void> go() async {
      final r = await _run(() => _pocket.topUp(_amountOf()));
      if (r != null && mounted) _showInvoice(r);
    }

    return _page(
      c,
      'Top up',
      [
        _text(
          c,
          tr(
            'You pay a Lightning invoice from any wallet, and {mint} gives you ecash for it.',
            {'mint': _pocket.nameOf(_pocket.state!.main)},
          ),
        ),
        _amountField(c, go),
        Wrap(
          spacing: 8,
          runSpacing: 4,
          children: [
            for (final n in const [500, 1000, 5000, 10000])
              _small(
                c,
                ecashNumber(n),
                _busy ? null : () => _amount.text = '$n',
              ),
          ],
        ),
      ],
      [_backBtn(c), _goBtn(c, 'ecashTopUpGo', 'Next', go)],
    );
  }

  void _showInvoice(EcashOp op) {
    _wait = (id: op.id, pr: op.pr, amount: op.amount);
    _byHand = false;
    _go(_View.topUpWait);
    unawaited(_watch(op.id, op.amount, _turn));
  }

  Future<void> _watch(String id, int amount, int turn) async {
    while (true) {
      await Future<void>.delayed(const Duration(seconds: 3));
      if (!mounted || _turn != turn) return;
      var paid = false;
      try {
        paid = await _pocket.checkTopUp(id);
      } catch (_) {}
      if (!paid) continue;
      if (!mounted || _turn != turn) return;
      showToast(
        tr('{sats} added to your ecash pocket.', {'sats': ecashSats(amount)}),
        kind: ToastKind.success,
      );
      _home();
      return;
    }
  }

  List<Widget> _invoice(NymColors c, String pr) => [
    Center(
      child: Container(
        margin: const EdgeInsets.only(bottom: 12),
        padding: const EdgeInsets.all(12),
        decoration: const BoxDecoration(
          color: Colors.white,
          borderRadius: NymRadius.rsm,
        ),
        child: QrImageView(
          data: pr,
          size: 200,
          padding: EdgeInsets.zero,
          backgroundColor: Colors.white,
        ),
      ),
    ),
    Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: c.subtleFill,
        border: Border.all(color: c.lightning.withValues(alpha: 0.3)),
        borderRadius: NymRadius.rsm,
      ),
      child: Text(
        pr,
        maxLines: 3,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(color: c.textDim, fontSize: 12),
      ),
    ),
  ];

  Widget _textLink(NymColors c, String key, String label, VoidCallback run) =>
      Center(
        child: TextButton(
          key: ValueKey(key),
          onPressed: _busy ? null : run,
          style: TextButton.styleFrom(foregroundColor: c.primary),
          child: Text(label, textAlign: TextAlign.center),
        ),
      );

  Future<void> _linkedPay(String pr, VoidCallback done) async {
    final w = _linked;
    if (w == null) return;
    final paid = await _run(() => w.client.pay(pr), tr('Paying…'));
    if (paid == null) return;
    if (!mounted) {
      if (!paid) showToast(tr(kNwcUnsure));
      return;
    }
    if (paid) return done();
    setState(() {
      _busy = false;
      _status = tr(kNwcUnsure);
    });
  }

  Widget _topUpWaitView(NymColors c) {
    final w = _wait!;
    final linked = _linked;
    final byHand = linked == null || _byHand;
    return _page(
      c,
      'Top up',
      [
        _big(
          c,
          ecashSats(w.amount),
          tr(
            linked == null
                ? 'Pay this invoice from your wallet'
                : 'To your ecash pocket',
          ),
        ),
        if (byHand)
          ..._invoice(c, w.pr)
        else
          _textLink(
            c,
            'ecashByHand',
            tr('Pay with another wallet'),
            () => setState(() => _byHand = true),
          ),
      ],
      [
        _backBtn(c),
        if (byHand) _copyBtn(c, w.pr, label: 'Copy invoice'),
        if (linked != null)
          _goBtn(
            c,
            'ecashLinkedPay',
            tr('Pay with {wallet}', {'wallet': linked.label}),
            () => unawaited(
              _linkedPay(
                w.pr,
                () => setState(
                  () => _status = tr('Paid. Waiting for confirmation…'),
                ),
              ),
            ),
          )
        else
          DialogButton(
            label: tr('Open wallet'),
            onTap: () => _wallet(
              'lightning:${w.pr}',
              'No Lightning wallet found to open the invoice. Copy it manually to pay.',
            ),
          ),
      ],
    );
  }

  Widget _card(
    NymColors c,
    String title,
    String sub, {
    String amount = '',
    List<Widget> actions = const [],
  }) => Container(
    margin: const EdgeInsets.only(bottom: 12),
    padding: const EdgeInsets.all(14),
    decoration: BoxDecoration(
      color: c.subtleFill,
      border: Border.all(color: c.glassBorder),
      borderRadius: NymRadius.rmd,
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    title,
                    style: TextStyle(
                      color: c.text,
                      fontSize: 15,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    sub,
                    style: TextStyle(
                      color: c.textDim,
                      fontSize: 13,
                      height: 1.4,
                    ),
                  ),
                ],
              ),
            ),
            if (amount.isNotEmpty) ...[
              const SizedBox(width: 12),
              Text(
                amount,
                style: TextStyle(
                  color: c.text,
                  fontSize: 17,
                  fontWeight: FontWeight.w700,
                  fontFeatures: const [FontFeature.tabularFigures()],
                ),
              ),
            ],
          ],
        ),
        if (actions.isNotEmpty) ...[
          const SizedBox(height: 12),
          Wrap(spacing: 8, runSpacing: 8, children: actions),
        ],
      ],
    ),
  );

  Widget _walletView(NymColors c) {
    final w = _linked;
    final p = kEcashOn ? _service.pocket : null;
    return _page(
      c,
      'Wallet',
      [
        if (w == null)
          _card(
            c,
            tr('Lightning wallet'),
            tr(shopPurchasesDisabled ? _payHint : _shopHint),
            actions: [
              _goBtn(c, 'walletLink', 'Link a wallet', () => _go(_View.link)),
            ],
          )
        else
          _card(
            c,
            w.label,
            tr('Your linked Lightning wallet'),
            amount: _balance,
            actions: [
              _small(c, tr('Pay'), () {
                _to.clear();
                _amount.clear();
                _go(_View.lnPay);
              }, key: 'walletPay'),
              _small(c, tr('Receive'), () {
                _amount.clear();
                _go(_View.lnReceive);
              }, key: 'walletReceive'),
              _small(
                c,
                tr('Unlink'),
                () => unawaited(_unlink()),
                key: 'walletUnlink',
              ),
            ],
          ),
        if (p != null)
          p.broken
              ? _card(c, tr('Ecash pocket'), tr(kEcashErrors['locked']!))
              : _card(
                  c,
                  tr('Ecash pocket'),
                  p.ready
                      ? tr(
                          'Cash for private chats and zaps, even over the mesh',
                        )
                      : tr(
                          'Digital cash for private chats and zaps, even over the mesh without internet.',
                        ),
                  amount: p.ready ? ecashSats(p.balance) : '',
                  actions: [
                    _small(
                      c,
                      tr(p.ready ? 'Open' : 'Set up'),
                      _home,
                      key: 'walletPocket',
                    ),
                  ],
                ),
      ],
      [_closeBtn(c)],
    );
  }

  Future<void> _unlink() async {
    if (!await showAppConfirm(
      context,
      tr(
        'Nymchat can no longer pay from this wallet on any of your devices. Your money stays in it. Remove the link in your wallet app too.',
      ),
      title: tr('Unlink wallet'),
      okLabel: tr('Unlink'),
      danger: true,
    )) {
      return;
    }
    await _wallets.disconnect();
    if (mounted) await _hub();
  }

  Widget _linkView(NymColors c) {
    Future<void> go() async {
      final w = await _run(
        () => _wallets.connect(_uri.text),
        tr('Asking your wallet…'),
      );
      if (w == null) return;
      showToast(tr('Wallet linked.'), kind: ToastKind.success);
      if (!mounted) return;
      _uri.clear();
      if (widget.link) return _close(true);
      await _hub();
    }

    return _page(
      c,
      'Link a Lightning wallet',
      [
        _text(
          c,
          tr(
            'In your wallet app, make a Nostr Wallet Connect (NWC) link and paste it here. Alby Hub, Coinos, Primal, Zeus and others have it.',
          ),
        ),
        _field(
          c,
          'nwcUri',
          tr('Wallet link'),
          _uri,
          rows: 3,
          hint: 'nostr+walletconnect://…',
          focus: true,
        ),
        _text(
          c,
          tr(
            'Give the link a spending limit in your wallet app. The link syncs to your other devices, encrypted with your key, and Nymchat only pays when you tap a pay button.',
          ),
        ),
      ],
      [
        if (widget.link)
          _closeBtn(c, 'Cancel')
        else
          _backBtn(c, () => unawaited(_hub())),
        _goBtn(c, 'nwcLinkGo', 'Link', () => unawaited(go())),
      ],
    );
  }

  Widget _lnPayView(NymColors c) {
    final to = _to.text.trim();
    final address = _rxAddress.hasMatch(to);
    Future<void> go() async {
      final inv = await _run(() async {
        final pr = address ? await _service.invoiceFor(to, _amountOf()) : to;
        final inv = decodeLnInvoice(pr);
        if (inv == null) throw const EcashError('address2');
        if (inv.sats == null || inv.expired()) {
          throw const EcashError('invoice');
        }
        return inv;
      });
      if (inv == null || !mounted) return;
      _lnInvoice = inv;
      _payTo = address ? to : '';
      _go(_View.lnReview);
    }

    return _page(
      c,
      'Pay',
      [
        _field(
          c,
          'ecashTo',
          tr('Lightning invoice or address'),
          _to,
          enter: go,
          focus: true,
          changed: (_) => setState(() {}),
        ),
        if (address) _amountField(c, go, focus: false),
      ],
      [
        _backBtn(c, () => unawaited(_hub())),
        _goBtn(c, 'walletPayNext', 'Next', () => unawaited(go())),
      ],
    );
  }

  Widget _lnReviewView(NymColors c) {
    final inv = _lnInvoice!;
    final sats = ecashSats(inv.sats!.ceil());
    final wallet = _linked?.label ?? '';
    return _page(
      c,
      'Pay',
      [
        _big(
          c,
          sats,
          _payTo.isNotEmpty
              ? _payTo
              : inv.note.isNotEmpty
              ? inv.note
              : tr('Lightning invoice'),
        ),
        _text(c, tr('From {wallet}', {'wallet': wallet})),
      ],
      [
        _backBtn(c, () => _go(_View.lnPay)),
        _goBtn(
          c,
          'walletPayGo',
          'Pay',
          () => unawaited(
            _linkedPay(inv.pr, () {
              showToast(
                tr('Paid {sats} from {wallet}.', {
                  'sats': sats,
                  'wallet': wallet,
                }),
                kind: ToastKind.success,
              );
              unawaited(_hub());
            }),
          ),
        ),
      ],
    );
  }

  Widget _lnReceiveView(NymColors c) {
    Future<void> go() async {
      final w = _linked;
      if (w == null) return;
      final inv = await _run(
        () async => decodeLnInvoice(await w.client.invoice(_amountOf())),
      );
      if (inv == null || !mounted) return;
      _lnInvoice = inv;
      _go(_View.lnWait);
      unawaited(_watchLn(w, inv, _turn));
    }

    return _page(
      c,
      'Receive',
      [_amountField(c, go)],
      [
        _backBtn(c, () => unawaited(_hub())),
        _goBtn(c, 'walletReceiveGo', 'Next', () => unawaited(go())),
      ],
    );
  }

  Future<void> _watchLn(LinkedWallet w, LnInvoiceInfo inv, int turn) async {
    bool here() => mounted && _turn == turn;
    while (here()) {
      await Future<void>.delayed(const Duration(seconds: 3));
      if (!here()) return;
      if (!await w.client.settled(inv.pr) || !here()) continue;
      showToast(
        tr('{sats} arrived in {wallet}.', {
          'sats': ecashSats(inv.sats!.ceil()),
          'wallet': w.label,
        }),
        kind: ToastKind.success,
      );
      return _hub();
    }
  }

  Widget _lnWaitView(NymColors c) {
    final inv = _lnInvoice!;
    return _page(
      c,
      'Receive',
      [
        _big(
          c,
          ecashSats(inv.sats!.ceil()),
          tr('To {name}', {'name': _linked?.label ?? ''}),
        ),
        ..._invoice(c, inv.pr),
      ],
      [
        _backBtn(c, () => unawaited(_hub())),
        _copyBtn(c, inv.pr, label: 'Copy invoice', main: true),
      ],
    );
  }

  static final RegExp _rxAddress = RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$');

  void _review(EcashQuote? q, String to) {
    if (q == null || !mounted) return;
    _quote = q;
    _payTo = to;
    _go(_View.review);
  }

  Widget _cashOutView(NymColors c) {
    final p = _pocket;
    final w = _linked;
    final mine = _toWallet && w != null;
    final to = mine ? w.label : _to.text.trim();
    final address = !mine && _rxAddress.hasMatch(to);
    Future<String> invoiceFor(int n) => mine
        ? w.client.invoice(n, tr('From my ecash pocket'))
        : _service.invoiceFor(to, n);
    Future<void> go() async {
      final q = await _run(() async {
        if (mine || address) {
          final n = _amountOf();
          if (n > p.balance) throw const EcashError('short');
          return p.quote(await invoiceFor(n));
        }
        final inv = decodeLnInvoice(to);
        if (inv == null) throw const EcashError('address2');
        if (inv.sats == null || inv.expired()) {
          throw const EcashError('invoice');
        }
        return p.quote(inv.pr);
      });
      _review(q, mine || address ? to : '');
    }

    Future<void> all() async {
      final q = await _run(() async {
        final mints = p.state!.mints;
        final best = mints.keys.reduce(
          (a, b) => mints[b]!.balance > mints[a]!.balance ? b : a,
        );
        final had = mints[best]!.balance;
        var n = had;
        for (var i = 0; i < 5 && n > 0; i++) {
          try {
            return await p.quote(await invoiceFor(n), mint: best);
          } on EcashError catch (e) {
            if (e.code != 'short') rethrow;
            final over = (e.need > 0 ? e.need : n) - had;
            n -= over < 1 ? 1 : over;
          }
        }
        throw const EcashError('small');
      });
      _review(q, to);
    }

    return _page(
      c,
      'Cash out',
      [
        _big(c, ecashSats(p.balance), tr('In your pocket')),
        if (mine)
          _text(c, tr('To {name}', {'name': to}))
        else
          _field(
            c,
            'ecashTo',
            tr('Lightning invoice or address'),
            _to,
            enter: go,
            changed: (_) => setState(() {}),
          ),
        if (mine || address) ...[
          _amountField(c, go, focus: mine),
          Align(
            alignment: AlignmentDirectional.centerStart,
            child: _small(
              c,
              tr('Everything'),
              _busy ? null : all,
              key: 'ecashAll',
            ),
          ),
        ],
        if (w != null)
          _textLink(
            c,
            'ecashOtherWay',
            mine
                ? tr('Send it somewhere else')
                : tr('Send it to {wallet}', {'wallet': w.label}),
            () => setState(() => _toWallet = !_toWallet),
          ),
      ],
      [_backBtn(c), _goBtn(c, 'ecashCashOutGo', 'Next', go)],
    );
  }

  Widget _reviewView(NymColors c) {
    final q = _quote!;
    final paying = widget.pr.isNotEmpty;
    final note = decodeLnInvoice(q.pr)?.note ?? '';
    return _page(
      c,
      'Pay from pocket',
      [
        _big(
          c,
          ecashSats(q.amount),
          _payTo.isNotEmpty
              ? _payTo
              : note.isNotEmpty
              ? note
              : tr('Lightning invoice'),
        ),
        _text(
          c,
          tr(
            'Fee: up to {sats}. What the payment does not use comes back to your pocket.',
            {'sats': ecashSats(q.reserve + q.inFee)},
          ),
        ),
      ],
      [
        paying ? _closeBtn(c, 'Cancel') : _backBtn(c),
        _goBtn(c, 'ecashPay', 'Pay', () async {
          final r = await _run(() async {
            final r = await _pocket.pay(q, to: _payTo);
            if (r.result == EcashPaid.failed) throw const EcashError('retry');
            return r;
          }, tr('Paying…'));
          if (r == null) return;
          final paid = r.result == EcashPaid.paid;
          showToast(
            paid
                ? tr('Paid {sats} from your ecash pocket.', {
                    'sats': ecashSats(q.amount),
                  })
                : tr(
                    'The payment is on its way. The pocket shows when it arrives.',
                  ),
            kind: paid ? ToastKind.success : ToastKind.info,
          );
          if (!mounted) return;
          if (paying) {
            _close(paid);
          } else {
            _home();
          }
        }),
      ],
    );
  }

  Widget _mintsView(NymColors c) {
    final p = _pocket;
    final s = p.state!;
    Future<void> add() async {
      final ok = await _run(() => p.addMint(_url.text, main: false));
      if (ok == null || !mounted) return;
      _url.clear();
      _go(_View.mints);
    }

    return _page(
      c,
      'Mints',
      [
        _text(
          c,
          tr(
            'Each mint holds the money for its own coins. A mint can see your internet address and the amounts, but not who you send to. Use Tor or a VPN to hide your address.',
          ),
        ),
        for (final url in s.mints.keys)
          _row(
            c,
            p.nameOf(url),
            [
              mintLabelOf(url),
              ecashSats(s.mints[url]!.balance),
              if (url == s.main) tr('Used for top-ups'),
            ].join(' · '),
            actions: [
              if (url != s.main) ...[
                _small(c, tr('Use'), () => unawaited(p.setMain(url))),
                _small(c, tr('Remove'), () async {
                  await _run(() => p.removeMint(url));
                  if (mounted) setState(() => _busy = false);
                }),
              ],
            ],
          ),
        const SizedBox(height: 14),
        _field(
          c,
          'ecashMintUrl',
          tr('Add a mint'),
          _url,
          url: true,
          hint: 'https://',
          enter: add,
        ),
      ],
      [_backBtn(c), _goBtn(c, 'ecashMintAdd', 'Add', add)],
    );
  }

  Widget _wordsView(NymColors c) {
    final s = _pocket.state!;
    final list = s.words.split(' ');
    return _page(
      c,
      'Your 12 words',
      [
        _text(
          c,
          tr(
            'Write these on paper, in this order. Anyone who sees them can take the money.',
          ),
        ),
        LayoutBuilder(
          builder: (context, box) {
            final cols = box.maxWidth > 380 ? 3 : 2;
            final width = (box.maxWidth - 8 * (cols - 1)) / cols;
            return Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (var i = 0; i < list.length; i++)
                  Container(
                    width: width,
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 8,
                    ),
                    decoration: BoxDecoration(
                      border: Border.all(color: c.glassBorder),
                      borderRadius: NymRadius.rsm,
                    ),
                    child: Text.rich(
                      TextSpan(
                        children: [
                          TextSpan(
                            text: '${i + 1} ',
                            style: TextStyle(color: c.textDim),
                          ),
                          TextSpan(
                            text: list[i],
                            style: TextStyle(color: c.text),
                          ),
                        ],
                        style: const TextStyle(
                          fontFamily: 'monospace',
                          fontSize: 14,
                        ),
                      ),
                    ),
                  ),
              ],
            );
          },
        ),
        const SizedBox(height: 16),
        _text(
          c,
          tr(
            'Write down the mint address too. You need both to get the money back.',
          ),
        ),
        SelectableText(
          s.mints.keys.join('\n'),
          style: TextStyle(color: c.text, fontSize: 13, height: 1.5),
        ),
      ],
      [
        _backBtn(c),
        _goBtn(c, 'ecashWordsDone', 'I wrote them down', () async {
          await _pocket.markBackedUp();
          _home();
        }),
      ],
    );
  }

  Widget _restoreView(NymColors c) => _page(
    c,
    'Restore pocket',
    [
      _field(c, 'ecashPhrase', tr('Your 12 words'), _phrase, rows: 3),
      _field(
        c,
        'ecashMintUrl',
        tr('Mint address'),
        _url,
        url: true,
        hint: 'https://',
      ),
      _text(
        c,
        tr(
          "Do not use the same 12 words on two devices at once. The two pockets would get in each other's way.",
        ),
      ),
    ],
    [
      _backBtn(c, () => _restoreFromSetup ? _go(_View.setup) : _home()),
      _goBtn(c, 'ecashRestoreDo', 'Restore', () async {
        final got = await _run(
          () => _pocket.restore(_phrase.text, _url.text),
          tr('Looking for your money…'),
        );
        if (got == null) return;
        showToast(
          tr('Found {sats}.', {'sats': ecashSats(got)}),
          kind: ToastKind.success,
        );
        _phrase.clear();
        if (mounted) _home();
      }),
    ],
  );
}
