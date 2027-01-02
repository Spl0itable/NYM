part of 'ecash_sheet.dart';

enum _Page {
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
  pieces,
  zaps,
  mints,
  words,
  restore,
}

const List<int> _quickIn = [1000000, 10000000, 100000000, 1000000000];
const List<int> _quickZap = [100000, 1000000, 10000000, 100000000];
const Map<String, String> _scrupleLog = {
  'top': 'Topped up',
  'in': 'Received',
  'out': 'Sent',
  'zap': 'Zapped',
  'back': 'Taken back',
  'late': 'Too late, already claimed',
  'pay': 'Cashed out',
  'found': 'Restored',
};

class _ScrupleSheet extends ConsumerStatefulWidget {
  const _ScrupleSheet({
    required this.zap,
    required this.target,
    required this.token,
    required this.send,
    required this.note,
    required this.up,
    required this.pick,
    required this.other,
  });

  final EcashZap? zap;
  final EcashTarget? target;
  final ScrupleToken? token;
  final bool send;
  final String note;
  final VoidCallback? up;
  final VoidCallback? pick;
  final VoidCallback other;

  @override
  ConsumerState<_ScrupleSheet> createState() => _ScrupleSheetState();
}

class _ScrupleSheetState extends ConsumerState<_ScrupleSheet>
    with _PocketPages<_ScrupleSheet> {
  final _amount = TextEditingController();
  final _note = TextEditingController();
  final _paste = TextEditingController();
  final _to = TextEditingController();
  final _url = TextEditingController();
  final _phrase = TextEditingController();
  final _count = TextEditingController(text: '3');

  late final ScrupleService _service = ref.read(scrupleProvider);
  late _Page _at;
  late String _chosen = _service.mints.first.id;
  ScrupleToken? _token;
  bool _inside = false;
  ScrupleSend? _made;
  String _madeNote = '';
  ScruplePending? _wait;
  ({String address, int amount, ScrupleFed from})? _out;
  List<String>? _words;
  ScrupleConfig? _config;
  bool _public = true;
  bool _restoreFromSetup = false;
  bool _held = false;
  int _turn = 0;

  ScruplePocket get _pocket => _service.pocket!;
  ScrupleView get _v => _service.view;
  EcashZap? get _zap => widget.zap;
  bool get _offline => !ref.read(nostrControllerProvider).sendAsOnline;
  bool get _publicly => _config != null && _public;

  @override
  void initState() {
    super.initState();
    _note.text = widget.note;
    _service
      ..addListener(_changed)
      ..onWorking = _working;
    final token = widget.token;
    final v = _v;
    if (token != null) {
      _token = token;
      _at = _Page.token;
    } else if (!v.ready) {
      _at = _Page.setup;
    } else if (widget.send && (v.balance > 0 || v.pieces.isNotEmpty)) {
      _at = _Page.send;
      unawaited(_askPublic());
    } else {
      _at = _Page.home;
    }
  }

  @override
  void dispose() {
    _service.removeListener(_changed);
    if (_service.onWorking == _working) _service.onWorking = null;
    _secret(false);
    for (final c in [_amount, _note, _paste, _to, _url, _phrase, _count]) {
      c.dispose();
    }
    super.dispose();
  }

  void _changed() {
    if (mounted) setState(() {});
  }

  void _working() {
    if (mounted && _busy) setState(() => _status = tr(kScrupleWorking));
  }

  void _secret(bool on) {
    if (_held == on) return;
    _held = on;
    unawaited(on ? SecretScreen.hold() : SecretScreen.release());
  }

  @override
  String _fault(Object e) => scrupleErrorText(e);

  @override
  void _home([String status = '']) =>
      _go(_v.ready ? _Page.home : _Page.setup, status);

  void _go(_Page page, [String status = '']) {
    if (!mounted) return;
    _turn++;
    _secret(page == _Page.words || page == _Page.restore);
    setState(() {
      _at = page;
      _busy = false;
      _status = status;
      _copied = '';
      if (page != _Page.words) _words = null;
    });
  }

  Future<void> _askPublic() async {
    final zap = _zap;
    if (zap == null || !zap.place.public || zap.messageId.isEmpty) return;
    final c = await ref
        .read(nostrControllerProvider)
        .scrupleZaps
        .configOf(zap.target.view.id);
    if (!mounted || c == null) return;
    final feds = _v.feds;
    if (c.mints.any(
      (m) => feds.any((f) => f.id == m.fed && f.balance > 0),
    )) {
      setState(() => _config = c);
    }
  }

  int _amountOf() {
    final n = scrupleGrains(_amount.text);
    if (n < 1) throw const ScrupleError('amount');
    return n;
  }

  String _mintName(String fed) =>
      _v.fed(fed)?.name ?? scrupleKnown(fed)?.name ?? '';

  Widget _amountField(NymColors c, VoidCallback enter, {bool focus = true}) =>
      _field(
        c,
        'ecashAmount',
        tr('Amount in XSL'),
        _amount,
        enter: enter,
        decimal: true,
        max: 20,
        focus: focus,
      );

  Widget _quicks(NymColors c, Iterable<int> values) => Padding(
    padding: const EdgeInsets.only(bottom: 14),
    child: Wrap(
      spacing: 8,
      runSpacing: 4,
      children: [
        for (final n in values)
          _small(
            c,
            xslText(n),
            _busy ? null : () => _amount.text = xslText(n),
            key: 'ecashQuick-$n',
          ),
      ],
    ),
  );

  List<Widget> _upBtn(NymColors c) => [
    if (widget.up != null) _backBtn(c, widget.up),
  ];

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final page = _v.locked && _at != _Page.token
        ? _page(
            c,
            'Scruple pocket',
            [_text(c, tr(kScrupleErrors['locked']!))],
            [..._upBtn(c), _closeBtn(c)],
          )
        : switch (_at) {
            _Page.setup => _setupPage(c),
            _Page.home => _homePage(c),
            _Page.send => _sendPage(c),
            _Page.made => _madePage(c),
            _Page.receive => _receivePage(c),
            _Page.token => _tokenPage(c),
            _Page.topUp => _topUpPage(c),
            _Page.topUpWait => _topUpWaitPage(c),
            _Page.cashOut => _cashOutPage(c),
            _Page.review => _reviewPage(c),
            _Page.pieces => _piecesPage(c),
            _Page.zaps => _zapsPage(c),
            _Page.mints => _mintsPage(c),
            _Page.words => _wordsPage(c),
            _Page.restore => _restorePage(c),
          };
    return _frame(context, c, _at, page);
  }

  Widget? _zapHint(NymColors c) => _zap == null
      ? null
      : _text(
          c,
          tr('Add money to your Scruple pocket, then zap {name} again.', {
            'name': _zap!.target.name,
          }),
        );

  Widget _setupPage(NymColors c) => _page(
    c,
    'Scruple pocket',
    [
      _zapHint(c),
      _text(
        c,
        tr(
          'A small pocket of Scruple (XSL) for private chats and zaps, even over the mesh without internet.',
        ),
      ),
      _text(
        c,
        tr(
          'Scruple ecash is issued by a mint that several keepers run together. They hold the real Scruple and you hold its coins. If enough of them fail or refuse, the money is gone. Nymchat does not run any mint and cannot get money back.',
        ),
      ),
      _text(
        c,
        tr(
          "This is new, and outside experts haven't checked it yet. Only keep what you can afford to lose.",
        ),
      ),
      _text(
        c,
        tr(
          'People can zap your channel messages with Scruple, and everyone can see that you take it. You can turn this off under Zaps.',
        ),
      ),
      ModalChrome.formLabel(c, tr('Choose who holds your money')),
      const SizedBox(height: 8),
      for (final m in _service.mints)
        _option(
          c,
          m.name,
          m.urls.first.replaceFirst(RegExp('^https?://'), ''),
          key: 'ecashMint-${m.name}',
          on: _chosen == m.id,
          run: () => setState(() => _chosen = m.id),
        ),
      _option(
        c,
        tr('Another mint'),
        tr('Type its address'),
        key: 'ecashMint-own',
        on: _chosen.isEmpty,
        run: () => setState(() => _chosen = ''),
      ),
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
        tr('The pocket stays on this device and holds up to {cap} XSL.', {
          'cap': xslText(kScrupleCap),
        }),
      ),
    ],
    [
      if (widget.pick ?? widget.up case final back?)
        _backBtn(c, back)
      else
        ModalChrome.iconButton(c, tr('Cancel'), _busy ? null : _close),
      ModalChrome.iconButton(
        c,
        tr('Restore'),
        _busy ? null : () => _startRestore(true),
      ),
      _goBtn(c, 'scrupleStart', 'Start', () async {
        final ok = await _run(
          () => _pocket.addMint(_chosen.isEmpty ? _url.text : _chosen),
          tr('Asking the mint…'),
        );
        if (ok != null) _home();
      }),
    ],
  );

  void _startRestore([bool setup = false]) {
    _restoreFromSetup = setup;
    _phrase.clear();
    _url.clear();
    _go(_Page.restore);
  }

  void _start(_Page page) {
    _amount.clear();
    _note.clear();
    _to.clear();
    _url.clear();
    _paste.clear();
    _go(page);
  }

  String _seen(int seen, int need) => need > 0
      ? tr('Payment seen, {seen} of {need} confirmations', {
          'seen': ecashNumber(seen < need ? seen : need),
          'need': ecashNumber(need),
        })
      : tr('Payment seen, waiting for confirmations');

  Widget _pendingRow(NymColors c, ScruplePending p) {
    final amount = {'amount': xsl(p.amount)};
    return switch (p.kind) {
      'top' => _row(
        c,
        tr('Top up {amount}', amount),
        p.paid ? _seen(p.seen, p.need) : tr('Waiting for your payment'),
        actions: [
          _small(c, tr('Show'), () => _showTopUp(p)),
          if (!p.paid)
            _small(
              c,
              tr('Cancel'),
              () => unawaited(
                _pocket.cancelTopUp(p.id).then((_) {}, onError: (_) {}),
              ),
            ),
        ],
      ),
      'out' => _row(
        c,
        tr('Cashing out {amount}', amount),
        tr(
          p.sent
              ? 'Waiting for the Scruple network'
              : 'Waiting for the mint',
        ),
      ),
      'send' => _row(
        c,
        tr('Exchanging {amount}', amount),
        tr('Waiting for the mint'),
      ),
      _ => _row(
        c,
        tr('Receiving {amount}', amount),
        tr('Waiting for the mint'),
      ),
    };
  }

  Widget _homePage(NymColors c) {
    final v = _v;
    if (!v.ready) return _setupPage(c);
    final held = [
      for (final f in v.feds)
        if (f.balance > 0) f,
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
    return _page(
      c,
      'Scruple pocket',
      [
        _zapHint(c),
        _big(
          c,
          xsl(v.balance),
          held.length > 1
              ? tr('Held by {n} mints', {'n': held.length})
              : tr('Held by {mint}', {
                  'mint': _mintName(held.isEmpty ? v.main : held.first.id),
                }),
        ),
        if (v.moving > 0)
          _text(
            c,
            tr(
              '{amount} more is on the move and can be spent when it arrives.',
              {'amount': xsl(v.moving)},
            ),
          ),
        Row(
          children: [
            big(
              'ecashSend',
              'Send',
              v.balance > 0 || v.pieces.isNotEmpty
                  ? () {
                      _start(_Page.send);
                      _config = null;
                      unawaited(_askPublic());
                    }
                  : null,
            ),
            const SizedBox(width: 10),
            big('ecashReceive', 'Receive', () => _start(_Page.receive)),
          ],
        ),
        const SizedBox(height: 10),
        Row(
          children: [
            big('ecashTopUp', 'Top up', () => _start(_Page.topUp)),
            const SizedBox(width: 10),
            big(
              'ecashCashOut',
              'Cash out',
              v.balance > 0 ? () => _start(_Page.cashOut) : null,
            ),
          ],
        ),
        const SizedBox(height: 16),
        if (v.balance > 0 && !v.backedUp)
          _nudge(
            c,
            tr('If this device is lost, only 24 words can bring this money back.'),
            _showWords,
          ),
        _list(c, 'In progress', [
          for (final p in v.pending) _pendingRow(c, p),
          for (final w in v.waiting)
            _row(
              c,
              tr('Receiving {amount}', {'amount': xsl(w.amount)}),
              tr('Not confirmed yet'),
              actions: [
                if (!w.busy)
                  _small(c, tr('Remove'), () => unawaited(_forget(w.id))),
              ],
            ),
        ]),
        _list(c, 'Sent, not claimed yet', [
          for (final x in v.sent)
            _row(
              c,
              xsl(x.amount),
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
          for (final l in v.log.take(8))
            _row(
              c,
              tr(_scrupleLog[l.kind] ?? 'Received'),
              when(l.at) +
                  (l.fee > 0
                      ? ' · ${tr('fee {amount}', {'amount': xsl(l.fee)})}'
                      : ''),
              end:
                  (const {'out', 'pay', 'zap'}.contains(l.kind)
                      ? '−'
                      : l.kind == 'late'
                      ? ''
                      : '+') +
                  xsl(l.amount),
            ),
        ]),
        Wrap(
          alignment: WrapAlignment.center,
          spacing: 12,
          children: [
            for (final (key, label, run) in [
              ('ecashOffline', 'For offline', () => _start(_Page.pieces)),
              ('ecashZaps', 'Zaps', () => _start(_Page.zaps)),
              ('ecashMints', 'Mints', () => _start(_Page.mints)),
              ('ecashWords', '24 words', _showWords),
              ('ecashRestore', 'Restore', _startRestore),
              ('ecashOther', 'Bitcoin pocket', widget.other),
            ])
              TextButton(
                key: ValueKey(key),
                onPressed: _busy ? null : run,
                style: TextButton.styleFrom(foregroundColor: c.primary),
                child: Text(tr(label)),
              ),
          ],
        ),
      ],
      [..._upBtn(c), _closeBtn(c)],
    );
  }

  Future<void> _forget(String id) async {
    if (await showAppConfirm(
      context,
      tr('Remove this ecash? If nobody claimed it yet, you lose it.'),
      title: tr('Remove ecash'),
      okLabel: tr('Remove'),
      danger: true,
    )) {
      try {
        await _pocket.forget(id);
      } catch (_) {}
    }
  }

  Future<void> _takeBack(String id) async {
    final page = _at;
    final r = await _run(() async {
      final got = await _pocket.takeBack(id);
      return (got: got);
    }, tr('Taking it back…'));
    if (r != null) {
      final got = r.got;
      showToast(
        got == null
            ? tr(kScrupleErrors['spent']!)
            : tr('You took back {amount}.', {'amount': xsl(got)}),
        kind: got == null ? ToastKind.info : ToastKind.success,
      );
    }
    if (mounted && _at == page) _home(_status);
  }

  Future<ScrupleSend> _make(int n, String note) async {
    final p = _pocket, offline = _offline;
    try {
      return await p.send(n, note, offline: offline);
    } on ScrupleError catch (e) {
      if (offline || e.code != 'net') rethrow;
      if (p.view().pending.any((x) => x.kind == 'send')) {
        throw const ScrupleError('pending');
      }
      return p.send(n, note, offline: true);
    }
  }

  Future<void> _send() async {
    final target = widget.target, zap = _zap, config = _config;
    final ctl = ref.read(nostrControllerProvider);
    final public = _publicly && config != null && zap != null;
    final note = _note.text.trim();
    void zapped(int amount) {
      Haptics.medium();
      showToast(
        tr('You zapped {name} {amount}.', {
          'name': zap!.target.name,
          'amount': xsl(amount),
        }),
        kind: ToastKind.success,
      );
      if (mounted) _close(true);
    }

    final r = await _run(() async {
      final n = _amountOf();
      final v = _v;
      if (n > v.balance && !v.pieces.any((p) => p.amount == n)) {
        throw const ScrupleError('short');
      }
      if (!public) {
        return _make(
          n,
          note.isNotEmpty || zap == null
              ? note
              : tr(
                  zap.messageId.isEmpty ? 'Zap for you' : 'Zap for your message',
                ),
        );
      }
      if (_offline) throw const ScrupleError('net');
      await ctl.scrupleZaps.publicZap(
        config: config,
        place: zap.place,
        messageId: zap.messageId,
        recipient: zap.target.view.id,
        amount: n,
        note: note,
      );
      return (id: '', token: '', amount: n, fed: '');
    });
    if (r == null) return;
    if (public) return zapped(r.amount);
    var left = '';
    if (target != null) {
      var out = false;
      try {
        out = await ctl.sendEcash(target.view, r.token);
      } catch (_) {}
      if (out) {
        if (zap == null) {
          if (mounted) _close(true);
          return;
        }
        ctl.scrupleZaps.privateZap(
          place: zap.place,
          messageId: zap.messageId,
          recipient: zap.target.view.id,
          token: r.token,
        );
        return zapped(r.amount);
      }
      left = tr(
        "The message didn't go out. Your money is safe: copy the ecash and send it another way, or take it back.",
      );
    }
    _made = r;
    _madeNote = left;
    _go(_Page.made);
  }

  Widget _sendPage(NymColors c) {
    final v = _v, zap = _zap, target = widget.target;
    final offline = _offline;
    final ready = offline ? _pocket.offlineAmounts() : const <int>[];
    final quick = offline
        ? ready.skip(ready.length > 8 ? ready.length - 8 : 0).toList()
        : zap == null
        ? const <int>[]
        : [
            for (final n in _quickZap)
              if (n <= v.balance) n,
          ];
    return _page(
      c,
      zap == null ? 'Send ecash' : 'Zap with Scruple',
      [
        _big(c, xsl(v.balance), tr('In your pocket')),
        if (target != null) _text(c, tr('To {name}', {'name': target.name})),
        _amountField(c, _send),
        if (quick.isNotEmpty) _quicks(c, quick),
        _field(
          c,
          'ecashNote',
          tr('Note (optional)'),
          _note,
          enter: _send,
          max: kEcashNoteMax,
        ),
        if (_config != null) ...[
          _option(
            c,
            tr('On their message'),
            tr('Everyone in the channel sees the zap and who sent it.'),
            key: 'scrupleWay-public',
            on: _public,
            run: () => setState(() => _public = true),
          ),
          _option(
            c,
            tr('In private'),
            tr('Only they see it, in a private message.'),
            key: 'scrupleWay-private',
            on: !_public,
            run: () => setState(() => _public = false),
          ),
          const SizedBox(height: 4),
        ] else if (zap != null)
          _text(c, zap.seenBy),
        if (offline)
          _text(
            c,
            tr(
              ready.isEmpty
                  ? "You're offline and have no coins ready to send. Get some ready when you're online."
                  : "You're offline, so you can only send the amounts above.",
            ),
          ),
        if (target?.group ?? false)
          _text(c, tr('In a group, the first person to claim it gets it.')),
        if (target == null)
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
          zap != null
              ? 'Zap'
              : target == null
              ? 'Make ecash'
              : 'Send',
          _send,
        ),
      ],
    );
  }

  Widget _madePage(NymColors c) {
    final r = _made!;
    return _page(
      c,
      'Ecash',
      [
        _big(c, xsl(r.amount), _mintName(r.fed)),
        if (_madeNote.isNotEmpty) _text(c, _madeNote),
        _code(c, r.token, lines: 4),
      ],
      [_backBtn(c), _copyBtn(c, r.token, main: true)],
    );
  }

  Widget _receivePage(NymColors c) {
    void next() {
      final t = decodeScruple(_paste.text);
      if (t == null) {
        setState(() => _status = tr(kScrupleErrors['token']!));
        return;
      }
      _token = t;
      _inside = true;
      _go(_Page.token);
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
          hint: 'scashA…',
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

  Widget _tokenPage(NymColors c) {
    final t = _token!;
    final look = _service.look(t);
    final leave = _inside ? _backBtn(c) : _closeBtn(c);
    final parts = [
      _big(c, xsl(t.amount), scrupleMintLabel(t)),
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
    if (look == null) {
      return _page(
        c,
        'Ecash',
        [
          ...parts,
          if (_service.pocket != null)
            _text(c, tr(kScrupleErrors['locked']!)),
        ],
        [leave, _copyBtn(c, t.raw)],
      );
    }
    if (look.status != 'new') {
      return _page(
        c,
        'Ecash',
        [...parts, _text(c, tr(kEcashStates[look.status]!))],
        [
          leave,
          if (look.status == 'sent') ...[
            _copyBtn(c, t.raw),
            _goBtn(
              c,
              'ecashTakeBack',
              'Take back',
              () => unawaited(_takeBack(look.id)),
            ),
          ],
        ],
      );
    }
    if (!look.usable) {
      return _page(
        c,
        'Ecash',
        [...parts, _text(c, tr(kScrupleErrors['locked-token']!))],
        [leave, _copyBtn(c, t.raw)],
      );
    }
    final mint = {'mint': scrupleMintLabel(t)};
    return _page(
      c,
      'Claim ecash?',
      [
        ...parts,
        if (!look.known) ...[
          _text(
            c,
            scrupleKnown(t.fed) != null
                ? tr('This money is held by {mint}.', mint)
                : tr(
                    'This money is held by {mint}. Nymchat has not checked this mint. If it shuts down or refuses to pay, the money is gone.',
                    mint,
                  ),
          ),
          if (!_v.ready) ...[
            _text(
              c,
              tr(
                "Claiming it opens a Scruple pocket on this device. Scruple ecash is new, and outside experts haven't checked it yet, so only keep what you can afford to lose.",
              ),
            ),
            _text(
              c,
              tr(
                'People can zap your channel messages with Scruple, and everyone can see that you take it. You can turn this off under Zaps.',
              ),
            ),
          ],
        ],
      ],
      [
        leave,
        _copyBtn(c, t.raw),
        _goBtn(c, 'ecashClaim', 'Claim', () async {
          setState(() {
            _busy = true;
            _status = tr('Claiming…');
          });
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

  Widget _topUpPage(NymColors c) {
    final main = _v.fed(_v.main);
    Future<void> go() async {
      final r = await _run(() => _pocket.topUp(_amountOf()));
      if (r != null && mounted) _showTopUp(r);
    }

    return _page(
      c,
      'Top up',
      [
        _text(
          c,
          tr(
            'You send Scruple from any wallet to an address, and {mint} gives you ecash for it. It arrives after the network confirms it, which takes a while.',
            {'mint': _mintName(_v.main)},
          ),
        ),
        _amountField(c, go),
        _quicks(c, _quickIn),
        if (main != null && main.minIn > 0)
          _text(c, tr('At least {amount}.', {'amount': xsl(main.minIn)})),
      ],
      [_backBtn(c), _goBtn(c, 'ecashTopUpGo', 'Next', go)],
    );
  }

  void _showTopUp(ScruplePending p) {
    _wait = p;
    _go(_Page.topUpWait);
    unawaited(_watch(p.id, _turn));
  }

  Future<void> _watch(String id, int turn) async {
    bool here() => mounted && _turn == turn;
    while (here()) {
      ScrupleTopUp? s;
      try {
        if (_service.visible()) s = await _pocket.checkTopUp(id);
      } catch (_) {}
      if (!here()) return;
      if (s != null && s.done) {
        if (s.got > 0) {
          showToast(
            tr('{amount} added to your Scruple pocket.', {
              'amount': xsl(s.got),
            }),
            kind: ToastKind.success,
          );
        }
        return _home(
          s.over == 'EXPIRED'
              ? tr('This address ran out. Start a new top-up.')
              : '',
        );
      }
      if (s != null && s.paid) {
        final text = _seen(s.seen, s.need);
        setState(() => _status = text);
      }
      await Future<void>.delayed(const Duration(seconds: 10));
    }
  }

  Widget _topUpWaitPage(NymColors c) {
    final w = _wait!;
    final uri =
        'scruple:${w.address}?amount=${scrupleAmount(w.amount, 'en_US').replaceAll(',', '')}';
    return _page(
      c,
      'Top up',
      [
        _big(
          c,
          xsl(w.amount),
          tr('Send exactly this much to the address below'),
        ),
        ..._invoice(c, w.address, data: uri, tint: c.scruple),
        const SizedBox(height: 12),
        _text(
          c,
          w.expires > 0
              ? tr('Use this address only once, before {time}.', {
                  'time': DateFormat.yMMMd(
                    resolveTimestampLocale(null),
                  ).add_jm().format(
                    DateTime.fromMillisecondsSinceEpoch(w.expires),
                  ),
                })
              : tr('Use this address only once.'),
        ),
        _text(
          c,
          tr(
            'You can close this. The money shows up in your pocket by itself.',
          ),
        ),
      ],
      [
        _backBtn(c),
        _copyBtn(c, w.address, label: 'Copy address'),
        DialogButton(
          label: tr('Open wallet'),
          onTap: () => _wallet(
            uri,
            'No Scruple wallet found. Copy the address instead.',
          ),
        ),
      ],
    );
  }

  Widget _cashOutPage(NymColors c) {
    final v = _v;
    final from = v.feds.reduce((a, b) => b.balance > a.balance ? b : a);
    Future<void> go() async {
      final r = await _run(() async {
        final n = _amountOf();
        final to = _to.text
            .trim()
            .replaceFirst(RegExp('^scruple:', caseSensitive: false), '')
            .split('?')
            .first;
        if (n < from.minOut) throw ScrupleError('least', n: from.minOut);
        if (n > from.maxOut) throw ScrupleError('most', n: from.maxOut);
        if (n > _pocket.mostOut(from.id)) {
          throw ScrupleError('short', need: n + from.outFee);
        }
        try {
          await _pocket.checkAddress(to);
        } on ScrupleError catch (e) {
          if (e.code == 'address' || e.code == 'network') {
            throw const ScrupleError('payout');
          }
          rethrow;
        }
        return (address: to, amount: n, from: from);
      });
      if (r == null || !mounted) return;
      _out = r;
      _go(_Page.review);
    }

    return _page(
      c,
      'Cash out',
      [
        _big(c, xsl(v.balance), tr('In your pocket')),
        _field(
          c,
          'ecashTo',
          tr('Scruple address'),
          _to,
          enter: go,
          hint: 'xsl1…',
          focus: true,
        ),
        _amountField(c, go, focus: false),
        Padding(
          padding: const EdgeInsets.only(bottom: 14),
          child: Align(
            alignment: AlignmentDirectional.centerStart,
            child: _small(
              c,
              tr('Everything'),
              _busy
                  ? null
                  : () => _amount.text = xslText(_pocket.mostOut(from.id)),
              key: 'ecashAll',
            ),
          ),
        ),
        if (from.minOut > 0)
          _text(c, tr('At least {amount}.', {'amount': xsl(from.minOut)})),
      ],
      [_backBtn(c), _goBtn(c, 'ecashCashOutGo', 'Next', go)],
    );
  }

  Widget _reviewPage(NymColors c) {
    final o = _out!;
    return _page(
      c,
      'Cash out',
      [
        _big(c, xsl(o.amount), tr('To this Scruple address')),
        _code(c, o.address, tint: c.scruple, lines: 6),
        const SizedBox(height: 12),
        _text(
          c,
          tr('Fee: up to {amount}.', {'amount': xsl(o.from.outFee)}),
        ),
        _text(
          c,
          tr(
            "Your change can't be spent until the Scruple network confirms the payment, which takes a while.",
          ),
        ),
      ],
      [
        _backBtn(c, () => _go(_Page.cashOut)),
        _goBtn(c, 'ecashPay', 'Cash out', () async {
          final r = await _run(
            () => _pocket.cashOut(o.address, o.amount, o.from.id),
          );
          if (r == null) return;
          showToast(
            tr('{amount} is on its way to the address.', {
              'amount': xsl(o.amount),
            }),
            kind: ToastKind.success,
          );
          _home();
        }),
      ],
    );
  }

  Widget _piecesPage(NymColors c) {
    final groups = <int, List<ScrupleSent>>{};
    for (final p in _v.pieces) {
      (groups[p.amount] ??= []).add(p);
    }
    Future<void> go() async {
      final want = (int.tryParse(_count.text) ?? 1).clamp(
        1,
        kScruplePiecesMax,
      );
      final made = await _run(() => _pocket.prepare(_amountOf(), want));
      if (made == null) return;
      _go(
        _Page.pieces,
        made < want
            ? tr('Made {n}. The rest did not go through.', {'n': made})
            : '',
      );
    }

    return _page(
      c,
      'For offline',
      [
        _text(
          c,
          tr(
            "Without internet you can only send coins you already hold in the right size. Make some now, and send them over the mesh when you're offline.",
          ),
        ),
        for (final amount in groups.keys.toList()..sort())
          _row(
            c,
            xsl(amount),
            tr('{n} ready', {'n': ecashNumber(groups[amount]!.length)}),
            actions: [
              _small(
                c,
                tr('Put back'),
                _busy
                    ? null
                    : () async {
                        final r = await _run(() async {
                          await _pocket.takeBack(groups[amount]!.first.id);
                          return true;
                        });
                        if (r != null) _go(_Page.pieces);
                      },
              ),
            ],
          ),
        if (groups.isNotEmpty) const SizedBox(height: 14),
        _amountField(c, go, focus: false),
        _field(
          c,
          'ecashCount',
          tr('How many'),
          _count,
          number: true,
          max: 2,
          enter: go,
        ),
        Padding(
          padding: const EdgeInsets.only(bottom: 14),
          child: Wrap(
            spacing: 8,
            runSpacing: 4,
            children: [
              for (final n in const [1, 3, 5, 10])
                _small(
                  c,
                  ecashNumber(n),
                  _busy ? null : () => _count.text = '$n',
                ),
            ],
          ),
        ),
        _text(c, tr('Each one takes about 10 seconds to make.')),
      ],
      [_backBtn(c), _goBtn(c, 'ecashPiecesGo', 'Get ready', go)],
    );
  }

  Widget _zapsPage(NymColors c) {
    final on = _v.public;
    Future<void> go() async {
      final r = await _run(() async {
        await ref.read(nostrControllerProvider).scrupleZaps.setPublic(!on);
        return true;
      });
      if (r != null) _go(_Page.zaps);
    }

    return _page(
      c,
      'Zaps',
      [
        _text(
          c,
          tr(
            on
                ? 'People can zap your channel messages with Scruple. Everyone sees the zap on your message.'
                : 'Let people zap your channel messages with Scruple. Everyone sees the zap on your message.',
          ),
        ),
        _text(
          c,
          tr(
            'This publishes a key for your zaps, so everyone can see that you take Scruple. Zaps in private chats work without it.',
          ),
        ),
      ],
      [
        _backBtn(c),
        _goBtn(c, 'scruplePublic', on ? 'Turn off' : 'Turn on', go),
      ],
    );
  }

  Widget _mintsPage(NymColors c) {
    final v = _v;
    Future<void> add() async {
      final ok = await _run(() => _pocket.addMint(_url.text, main: false));
      if (ok != null) _start(_Page.mints);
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
        for (final f in v.feds)
          _row(
            c,
            f.name,
            [
              f.url.replaceFirst(RegExp('^https?://'), ''),
              xsl(f.balance),
              if (f.main) tr('Used for top-ups'),
            ].join(' · '),
            actions: [
              if (!f.main) ...[
                _small(
                  c,
                  tr('Use'),
                  _busy ? null : () => unawaited(_pocket.setMain(f.id)),
                ),
                _small(
                  c,
                  tr('Remove'),
                  _busy
                      ? null
                      : () async {
                          final r = await _run(() async {
                            await _pocket.removeMint(f.id);
                            return true;
                          });
                          if (r != null) _go(_Page.mints);
                        },
                ),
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

  Future<void> _showWords() async {
    _go(_Page.words);
    final turn = _turn;
    final got = await _run(() => _pocket.words());
    if (got == null || !mounted || _turn != turn) return;
    setState(() {
      _busy = false;
      _words = got;
    });
  }

  Widget _wordsPage(NymColors c) {
    final list = _words;
    final own = [
      for (final f in _v.feds)
        if (scrupleKnown(f.id) == null) f.url,
    ].join('\n');
    return _page(
      c,
      'Your 24 words',
      [
        if (list != null) ...[
          _text(
            c,
            tr(
              'Write these on paper, in this order. Anyone who sees them can take the money.',
            ),
          ),
          _wordGrid(c, list),
          const SizedBox(height: 16),
          if (own.isNotEmpty) ...[
            _text(
              c,
              tr(
                'Write down the mint address too. You need both to get the money back.',
              ),
            ),
            SelectableText(
              own,
              style: TextStyle(color: c.text, fontSize: 13, height: 1.5),
            ),
          ],
        ],
      ],
      [
        _backBtn(c),
        if (list != null)
          _goBtn(c, 'ecashWordsDone', 'I wrote them down', () async {
            await _run(() async {
              await _pocket.markBackedUp();
              return true;
            });
            _home(_status);
          }),
      ],
    );
  }

  Widget _restorePage(NymColors c) => _page(
    c,
    'Restore pocket',
    [
      _field(c, 'ecashPhrase', tr('Your 24 words'), _phrase, rows: 4),
      _field(
        c,
        'ecashMintUrl',
        tr('Mint address (only if you used another mint)'),
        _url,
        url: true,
        hint: 'https://',
      ),
      _text(
        c,
        tr(
          "Do not use the same 24 words on two devices at once. The two pockets would get in each other's way, and money can get lost.",
        ),
      ),
    ],
    [
      _backBtn(c, () => _restoreFromSetup ? _go(_Page.setup) : _home()),
      _goBtn(c, 'ecashRestoreDo', 'Restore', () async {
        final got = await _run(
          () => _pocket.restore(_phrase.text, _url.text.trim()),
          tr('Looking for your money…'),
        );
        if (got == null) return;
        showToast(
          tr('Found {amount}.', {'amount': xsl(got)}),
          kind: ToastKind.success,
        );
        _phrase.clear();
        _home();
      }),
    ],
  );
}
