import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart' show DateFormat;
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
import 'bitcoin_icon.dart';
import 'cashu_token.dart';
import 'ecash_pocket.dart';
import 'ecash_service.dart';
import 'scruple_icon.dart';
import 'scruple_pocket.dart';
import 'scruple_service.dart';
import 'scruple_token.dart';
import 'scruple_zaps.dart';

part 'pocket_pages.dart';
part 'scruple_sheet.dart';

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

enum PocketCoin { any, bitcoin, scruple }

enum _View {
  loading,
  choose,
  scruple,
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
  const EcashZap(
    this.target,
    this.messageId, [
    this.place = const ScrupleZapPlace(),
  ]);

  final EcashTarget target;
  final String messageId;
  final ScrupleZapPlace place;

  String get seenBy => messageId.isNotEmpty && place.group.isNotEmpty
      ? tr(
          'It goes to them in a private message, even over the mesh. Everyone in this group sees the zap under the message.',
        )
      : tr(
          'It goes to them in a private message, even over the mesh. Nobody else sees who you zapped or how much.',
        );
}

class EcashSheet extends ConsumerStatefulWidget {
  const EcashSheet({
    super.key,
    this.token,
    this.scruple,
    this.coin = PocketCoin.any,
    this.pr = '',
    this.send = false,
    this.wallet = false,
    this.link = false,
    this.zap,
    this.note = '',
    this.amount = 0,
  });

  final CashuToken? token;
  final ScrupleToken? scruple;
  final PocketCoin coin;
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

  static bool canZap(
    BuildContext context,
    String pubkey, [
    PocketCoin coin = PocketCoin.any,
  ]) {
    if (!kEcashOn || !context.mounted) return false;
    final read = ProviderScope.containerOf(context, listen: false).read;
    final ctl = read(nostrControllerProvider);
    return pubkey.isNotEmpty &&
        pubkey != ctl.identity?.pubkey &&
        !ctl.isVerifiedBot(pubkey) &&
        !read(appStateProvider).blockedUsers.contains(pubkey) &&
        !ecashBlockedIn(read, ChatView.pm(pubkey)) &&
        (coin == PocketCoin.scruple
            ? read(scrupleProvider).pocket != null
            : read(ecashProvider).pocket != null);
  }

  static bool openZap(
    BuildContext context,
    String pubkey, {
    String? messageId,
    String note = '',
    int amount = 0,
    PocketCoin coin = PocketCoin.any,
  }) {
    if (!canZap(context, pubkey, coin)) return false;
    final read = ProviderScope.containerOf(context, listen: false).read;
    final ctl = read(nostrControllerProvider);
    unawaited(
      _show(
        context,
        EcashSheet(
          send: true,
          coin: coin,
          zap: EcashZap(
            EcashTarget(ChatView.pm(pubkey), ctl.ecashNym(pubkey)),
            messageId ?? '',
            messageId == null
                ? const ScrupleZapPlace()
                : ctl.scrupleZapPlace(messageId),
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

  static Future<void> openScruple(BuildContext context, ScrupleToken token) =>
      _show(context, EcashSheet(scruple: token));

  static Future<bool> openPay(BuildContext context, String pr) async =>
      await _show(context, EcashSheet(pr: pr)) ?? false;

  @override
  ConsumerState<EcashSheet> createState() => _EcashSheetState();
}

class _EcashSheetState extends ConsumerState<EcashSheet>
    with _PocketPages<EcashSheet> {
  final _amount = TextEditingController();
  final _note = TextEditingController();
  final _paste = TextEditingController();
  final _to = TextEditingController();
  final _url = TextEditingController();
  final _phrase = TextEditingController();
  final _uri = TextEditingController();

  late final EcashService _service = ref.read(ecashProvider);
  late final ScrupleService _xsl = ref.read(scrupleProvider);
  late EcashZap? _zap = widget.zap;
  late bool _sendFirst = widget.send;
  VoidCallback? _up;
  VoidCallback? _pick;
  late final WalletService _wallets = ref.read(walletProvider);
  LinkedWallet? _linked;
  bool _toWallet = false;
  bool _byHand = false;
  String _balance = '';
  LnInvoiceInfo? _lnInvoice;
  EcashTarget? _target;
  _View _view = _View.loading;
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
    _xsl.addListener(_changed);
    unawaited(_open());
  }

  @override
  void dispose() {
    _service.removeListener(_changed);
    _xsl.removeListener(_changed);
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
    final x = _xsl.pocket;
    if (kEcashOn) {
      await Future.wait([if (p != null) p.open(), if (x != null) x.open()]);
      if (p != null) _service.start();
      if (x != null) _xsl.start();
    }
    if (!mounted) return;
    if (widget.link) return _go(_View.link);
    _linked = _wallets.wallet;
    unawaited(_wallets.load().then((_) => _relink()));
    if (widget.wallet) {
      await _hub();
      _syncBoth();
      return;
    }
    if (widget.scruple != null) return _goScruple();
    if (token != null || widget.pr.isNotEmpty) return _goBitcoin();
    switch (_coin()) {
      case PocketCoin.bitcoin:
        await _goBitcoin();
      case PocketCoin.scruple:
        _goScruple();
      case PocketCoin.any:
        _go(_View.choose);
    }
  }

  void _syncBoth() {
    if (_service.ready) unawaited(_service.sync());
    if (_xsl.ready) unawaited(_xsl.sync());
  }

  PocketCoin _coin() {
    if (widget.coin != PocketCoin.any) return widget.coin;
    if (_xsl.pocket == null) return PocketCoin.bitcoin;
    final p = _service.pocket, v = _xsl.view;
    final btc = p != null && (p.ready || p.broken);
    final coin = v.ready || v.locked;
    if (btc != coin) return btc ? PocketCoin.bitcoin : PocketCoin.scruple;
    if (widget.send && btc && (p.balance > 0) != (v.balance > 0)) {
      return p.balance > 0 ? PocketCoin.bitcoin : PocketCoin.scruple;
    }
    return PocketCoin.any;
  }

  Future<void> _goBitcoin() async {
    final p = _service.pocket;
    final token = widget.token;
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
    } else if (_sendFirst && p.balance > 0) {
      _go(_View.send);
    } else {
      _home();
    }
    if (p.ready) unawaited(_service.sync());
  }

  void _goScruple() {
    _go(_View.scruple);
    if (_xsl.ready) unawaited(_xsl.sync());
  }

  void _otherPocket(PocketCoin coin) {
    _zap = null;
    _sendFirst = false;
    _pick = null;
    _note.clear();
    _target = ecashTargetOf(ref);
    if (coin == PocketCoin.scruple) {
      _goScruple();
    } else {
      unawaited(_goBitcoin());
    }
  }

  void _choose(VoidCallback? up) {
    _up = up;
    _pick = null;
    _go(_View.choose);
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
    _up = () => unawaited(_hub());
    _pick = null;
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

  @override
  String _fault(Object e) =>
      e is NwcError ? nwcErrorText(e) : ecashErrorText(e);

  @override
  void _home() => _go(_pocket.ready ? _View.home : _View.setup);

  int _amountOf() {
    final n = int.tryParse(_amount.text.replaceAll(RegExp('[^0-9]'), ''));
    if (n == null || n < 1) throw const EcashError('amount');
    return n;
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    if (_view == _View.scruple) {
      return _ScrupleSheet(
        zap: _zap,
        target: _target,
        token: widget.scruple,
        send: _sendFirst,
        note: widget.note,
        up: _up,
        pick: _pick,
        other: () => _otherPocket(PocketCoin.bitcoin),
      );
    }
    final view = switch (_view) {
      _View.loading => _page(
        c,
        'Ecash pocket',
        [_text(c, tr('Loading…'))],
        [_closeBtn(c)],
      ),
      _View.choose => _chooseView(c),
      _View.scruple => const SizedBox.shrink(),
      _View.locked => _page(
        c,
        _title,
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
    return _frame(context, c, _view, view);
  }

  List<Widget> _hubBtn(NymColors c) => [
    if (_up != null) _backBtn(c, _up),
  ];

  String get _title => _xsl.ready ? 'Bitcoin pocket' : 'Ecash pocket';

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

  Widget _setup(NymColors c) {
    Widget pick(String value, String name, String sub) => _option(
      c,
      name,
      sub,
      key: 'ecashMint-$name',
      on: _chosen == value,
      run: () => setState(() => _chosen = value),
    );
    return _page(
      c,
      _title,
      [
        if (_zap != null)
          _text(
            c,
            tr('Add money to your ecash pocket, then zap {name} again.', {
              'name': _zap!.target.name,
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
        if (_pick ?? _up case final back?)
          _backBtn(c, back)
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
      _title,
      [
        if (_zap != null)
          _text(
            c,
            tr('Add money to your ecash pocket, then zap {name} again.', {
              'name': _zap!.target.name,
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
          _nudge(
            c,
            tr('If this device is lost, only 12 words can bring this money back.'),
            () => _go(_View.words),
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
              if (_xsl.pocket != null)
                (
                  'ecashOther',
                  'Scruple pocket',
                  () => _otherPocket(PocketCoin.scruple),
                ),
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
      final zap = _zap;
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
        final zap = _zap;
        if (zap != null) {
          ctl.privateEcashZap(
            place: zap.place,
            messageId: zap.messageId,
            recipient: target.view.id,
            sats: r.amount,
          );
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
    _zap == null ? 'Send ecash' : 'Zap with ecash',
    [
      _big(c, ecashSats(_pocket.balance), tr('In your pocket')),
      if (_target != null) _text(c, tr('To {name}', {'name': _target!.name})),
      _amountField(c, _send),
      if (_zap != null)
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
      if (_zap != null)
        _text(c, _zap!.seenBy),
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
      _sendFirst ? _closeBtn(c, 'Cancel') : _backBtn(c),
      _goBtn(
        c,
        'ecashSendGo',
        _zap != null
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
        _code(c, r.token, lines: 4),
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

  Widget _walletView(NymColors c) {
    final w = _linked;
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
        ..._pockets(c),
      ],
      [_closeBtn(c)],
    );
  }

  List<Widget> _pockets(NymColors c) {
    final p = kEcashOn ? _service.pocket : null;
    if (p == null) return const [];
    final v = _xsl.view;
    final able = _xsl.pocket != null;
    final cash = tr('Cash for private chats and zaps, even over the mesh');
    Widget pocket(
      String title,
      String sub,
      String amount,
      String key,
      String label,
      VoidCallback? run,
    ) => _card(
      c,
      tr(title),
      sub,
      amount: amount,
      actions: [if (run != null) _small(c, tr(label), run, key: key)],
    );
    final btc = p.ready || p.broken;
    final coin = v.ready || v.locked;
    return [
      if (btc)
        p.broken
            ? pocket(_title, tr(kEcashErrors['locked']!), '', '', '', null)
            : pocket(
                _title,
                cash,
                ecashSats(p.balance),
                'walletPocket',
                'Open',
                _home,
              ),
      if (coin)
        v.locked
            ? pocket(
                'Scruple pocket',
                tr(kScrupleErrors['locked']!),
                '',
                '',
                '',
                null,
              )
            : pocket(
                'Scruple pocket',
                cash,
                xsl(v.balance),
                'walletScruple',
                'Open',
                _goScruple,
              ),
      if (!btc && !coin)
        pocket(
          'Ecash pocket',
          tr(
            'Digital cash for private chats and zaps, even over the mesh without internet.',
          ),
          '',
          'walletPocket',
          'Set up',
          able ? () => _choose(() => unawaited(_hub())) : _home,
        )
      else if (!btc)
        pocket(
          'Bitcoin pocket',
          tr('Ecash counted in sats'),
          '',
          'walletPocket',
          'Set up',
          _home,
        )
      else if (!coin && able)
        pocket(
          'Scruple pocket',
          tr('Ecash counted in XSL'),
          '',
          'walletScruple',
          'Set up',
          _goScruple,
        ),
    ];
  }

  Widget _chooseView(NymColors c) {
    final p = _service.pocket, v = _xsl.view;
    final btc = p?.ready ?? false;
    final fresh = !btc && !v.ready;
    final up = _up;
    void enter(PocketCoin coin) {
      void again() => _choose(up);
      _up = fresh ? up : again;
      _pick = again;
      if (coin == PocketCoin.scruple) {
        _goScruple();
      } else {
        unawaited(_goBitcoin());
      }
    }

    Widget option(
      String key,
      Widget icon,
      String title,
      String sub,
      String amount,
      VoidCallback run,
    ) => Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Material(
        color: c.subtleFill,
        shape: RoundedRectangleBorder(
          side: BorderSide(color: c.glassBorder),
          borderRadius: NymRadius.rmd,
        ),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          key: ValueKey(key),
          onTap: run,
          child: Container(
            constraints: const BoxConstraints(minHeight: 64),
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
            child: Row(
              children: [
                icon,
                const SizedBox(width: 12),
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
                      fontSize: 15,
                      fontWeight: FontWeight.w700,
                      fontFeatures: const [FontFeature.tabularFigures()],
                    ),
                  ),
                ],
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
        _text(
          c,
          tr(
            fresh
                ? 'Ecash is digital cash for private chats and zaps, even over the mesh without internet. Which money do you want in your pocket?'
                : widget.send
                ? 'Which money do you want to send?'
                : 'Which pocket do you want to open?',
          ),
        ),
        if (_zap != null)
          _text(c, tr('To {name}', {'name': _zap!.target.name})),
        option(
          'pocketBitcoin',
          const BitcoinIcon(size: 40),
          tr('Bitcoin'),
          tr(
            fresh
                ? 'Counted in sats. Add money and cash out over Lightning.'
                : 'Ecash counted in sats',
          ),
          btc ? ecashSats(p!.balance) : '',
          () => enter(PocketCoin.bitcoin),
        ),
        option(
          'pocketScruple',
          const ScrupleIcon(size: 40, color: Color(0xFF78A47B)),
          tr('Scruple'),
          tr(
            fresh
                ? 'Counted in XSL, made to withstand quantum computers. Add money with a Scruple transaction. New and less tested.'
                : 'Ecash counted in XSL',
          ),
          v.ready ? xsl(v.balance) : '',
          () => enter(PocketCoin.scruple),
        ),
        if (fresh) _text(c, tr('You can open the other one later.')),
      ],
      [if (up != null) _backBtn(c, up) else _closeBtn(c)],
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
        _wordGrid(c, list),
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
