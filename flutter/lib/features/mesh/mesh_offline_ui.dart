import 'dart:async';
import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:share_plus/share_plus.dart';

import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../core/utils/nym_utils.dart';
import '../../services/mesh/offline/mesh_event_codec.dart' show MailPack;
import '../../services/mesh/offline/mesh_notice.dart';
import '../../services/mesh/transport/rtc_links.dart';
import '../share/share_origin.dart';
import '../../widgets/common/nym_field.dart';
import '../../widgets/common/nym_label.dart';
import '../../widgets/common/nym_switch.dart';
import '../../widgets/nym_icons.dart';
import '../group_tools/group_tools_providers.dart' show currentGtPosition;
import '../group_tools/group_tools_ui.dart' show GtMapView;
import '../i18n/i18n.dart';
import '../identity/modal_chrome.dart';
import '../share/branded_qr.dart';
import '../share/share_scanner.dart';
import '../toasts/toast_center.dart';
import '../toasts/toast_model.dart';
import 'mesh_controller.dart';
import 'mesh_sheets.dart';

class MeshIcons {
  const MeshIcons._();

  static const String _open =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
      'stroke-linecap="round" stroke-linejoin="round">';

  static const String sos =
      '$_open<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>'
      '<path d="M12 9v4M12 17h.01"/></svg>';
  static const String pin =
      '$_open<path d="M12 17v5M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V17h14v-1.8a2 2 0 0 0-1.1-1.8l-1.8-.9A2 2 0 0 1 15 10.8V7h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z"/></svg>';
  static const String packOut =
      '$_open<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/></svg>';
  static const String packIn =
      '$_open<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>';
  static const String place = '$_open<path d="M12 2 19 21l-7-4-7 4z"/></svg>';
}

final meshMyPlaceProvider = StateProvider<MeshPlace?>((ref) => null);

String meshNoticeAge(MeshNotice n) {
  final min =
      (DateTime.now().millisecondsSinceEpoch - n.createdAt) ~/ 60000;
  if (min < 1) return tr('Just now');
  if (min < 60) return tr('{count} min ago', {'count': min});
  if (min < 1440) return tr('{count} h ago', {'count': (min / 60).round()});
  return tr('{count} d ago', {'count': (min / 1440).round()});
}

String meshPlaceText(MeshPlace place, MeshPlace? me) {
  if (me == null) {
    return '${place.lat.toStringAsFixed(5)}, ${place.lon.toStringAsFixed(5)}';
  }
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  final m = me.metersTo(place);
  final dir = dirs[(me.bearingTo(place) / 45).round() % 8];
  final far = m < 1000
      ? '${(m / 10).round() * 10} m'
      : '${(m / 1000).toStringAsFixed(m < 10000 ? 1 : 0)} km';
  return '$far $dir';
}

Future<MeshPlace?> meshLocate(WidgetRef ref) async {
  final p = await currentGtPosition();
  if (p == null) return null;
  final at = MeshPlace(p.lat, p.lon, p.acc);
  if (ref.context.mounted) ref.read(meshMyPlaceProvider.notifier).state = at;
  return at;
}

Future<bool> _post(WidgetRef ref, String text,
    {required bool urgent, required int lifetimeMs}) async {
  final ctl = ref.read(meshControllerProvider.notifier);
  final n = await ctl.postNotice(text, urgent: urgent, lifetimeMs: lifetimeMs);
  final linked = (ctl.service?.connectedLinkCount ?? 0) > 0;
  showToast(
      n == null
          ? tr('Could not post the notice.')
          : linked
              ? tr('Sent across the mesh.')
              : tr('Saved. It goes out when a phone comes into range.'),
      kind: n == null ? ToastKind.error : ToastKind.success);
  return n != null;
}

Widget _check(NymColors c, Key key, String label, bool value,
        ValueChanged<bool> onChanged) =>
    Semantics(
      toggled: value,
      child: Row(
        children: [
          Expanded(
              child: Text(label,
                  style: TextStyle(color: c.text, fontSize: NymType.sm))),
          const SizedBox(width: 12),
          NymSwitch(key: key, value: value, onChanged: onChanged),
        ],
      ),
    );

Widget _note(NymColors c, String text) => Text(text,
    style: TextStyle(color: c.textDim, fontSize: NymType.sm, height: 1.4));

class MeshNoticeSheet extends ConsumerStatefulWidget {
  const MeshNoticeSheet({super.key});

  @override
  ConsumerState<MeshNoticeSheet> createState() => _MeshNoticeSheetState();
}

class _MeshNoticeSheetState extends ConsumerState<MeshNoticeSheet> {
  final _text = TextEditingController();
  int _life = 2;
  bool _urgent = false;
  bool _busy = false;

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_text.text.trim().isEmpty || _busy) return;
    setState(() => _busy = true);
    final ok = await _post(ref, _text.text,
        urgent: _urgent, lifetimeMs: MeshNotice.lifetimesMs[_life]);
    if (!mounted) return;
    setState(() => _busy = false);
    if (ok) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final labels = [
      tr('1 hour'),
      tr('6 hours'),
      tr('24 hours'),
      tr('7 days'),
    ];
    return MeshSheetFrame(
      title: tr('Pin a notice'),
      actions: [
        ModalChrome.iconButton(
            c, tr('Cancel'), () => Navigator.of(context).pop()),
        KeyedSubtree(
          key: const ValueKey('meshNoticePost'),
          child: ModalChrome.sendButton(
              c, tr('Post notice'), _busy ? null : _submit),
        ),
      ],
      children: [
        TextField(
          key: const ValueKey('meshNoticeText'),
          controller: _text,
          textCapitalization: TextCapitalization.sentences,
          autofocus: true,
          minLines: 3,
          maxLines: 5,
          maxLength: 500,
          style: TextStyle(color: c.inputText),
          decoration: NymField.decoration(c,
                  hint: tr('What should people nearby know?'))
              .copyWith(counterText: ''),
        ),
        const SizedBox(height: 12),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (var i = 0; i < labels.length; i++)
              Semantics(
                button: true,
                selected: i == _life,
                child: InkWell(
                  key: ValueKey('meshNoticeLife-$i'),
                  borderRadius: NymRadius.rsm,
                  onTap: () => setState(() => _life = i),
                  child: Container(
                    padding:
                        const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                    decoration: BoxDecoration(
                      color:
                          i == _life ? c.primaryA(0.14) : NymField.fill(c),
                      borderRadius: NymRadius.rsm,
                      border: Border.all(
                          color: i == _life ? c.primary : NymField.border(c)),
                    ),
                    child: Text(labels[i],
                        style: TextStyle(
                            color: i == _life ? c.primary : c.text,
                            fontSize: NymType.sm)),
                  ),
                ),
              ),
          ],
        ),
        const SizedBox(height: 12),
        _check(c, const ValueKey('meshNoticeUrgent'),
            tr('Urgent: alert everyone who gets it'), _urgent,
            (v) => setState(() => _urgent = v)),
        const SizedBox(height: 12),
        _note(c,
            tr('Anyone nearby can read this. It is signed with your mesh key.')),
      ],
    );
  }
}

class MeshSosSheet extends ConsumerStatefulWidget {
  const MeshSosSheet({super.key});

  @override
  ConsumerState<MeshSosSheet> createState() => _MeshSosSheetState();
}

class _MeshSosSheetState extends ConsumerState<MeshSosSheet> {
  final _text = TextEditingController();
  bool _place = true;
  bool _busy = false;
  String? _status;

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _status = _place ? tr('Getting your location…') : null;
    });
    final at = _place ? await meshLocate(ref) : null;
    if (!mounted) return;
    if (_place && at == null) {
      setState(() => _status =
          tr('Could not get your location. Sending without it.'));
    }
    final ok = await _post(ref, MeshNotice.sosText(_text.text, at),
        urgent: true, lifetimeMs: MeshNotice.lifetimesMs[2]);
    if (!mounted) return;
    setState(() => _busy = false);
    if (ok) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return MeshSheetFrame(
      title: tr('Send an SOS'),
      actions: [
        ModalChrome.iconButton(
            c, tr('Cancel'), () => Navigator.of(context).pop()),
        KeyedSubtree(
          key: const ValueKey('meshSosSend'),
          child: ModalChrome.sendButton(
              c, tr('Send SOS'), _busy ? null : _submit,
              danger: true),
        ),
      ],
      children: [
        Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: c.warning.withValues(alpha: 0.08),
            borderRadius: NymRadius.rsm,
            border: Border.all(color: c.warning.withValues(alpha: 0.35)),
          ),
          child: Text(
              tr('This alerts every phone in reach of the mesh. It does not call emergency services.'),
              style:
                  TextStyle(color: c.text, fontSize: NymType.sm, height: 1.4)),
        ),
        const SizedBox(height: 12),
        TextField(
          key: const ValueKey('meshSosText'),
          controller: _text,
          textCapitalization: TextCapitalization.sentences,
          minLines: 3,
          maxLines: 5,
          maxLength: 280,
          style: TextStyle(color: c.inputText),
          decoration:
              NymField.decoration(c, hint: tr('What do you need? (optional)'))
                  .copyWith(counterText: ''),
        ),
        const SizedBox(height: 12),
        _check(c, const ValueKey('meshSosPlace'), tr('Include my location'),
            _place, (v) => setState(() => _place = v)),
        if (_status != null) ...[
          const SizedBox(height: 12),
          Semantics(liveRegion: true, child: _note(c, _status!)),
        ],
      ],
    );
  }
}

class _MeshPlaceSheet extends ConsumerWidget {
  const _MeshPlaceSheet({required this.title, required this.place});

  final String title;
  final MeshPlace place;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = context.nym;
    final me = ref.watch(meshMyPlaceProvider);
    final coords = meshPlaceText(place, null);
    return MeshSheetFrame(
      title: title,
      actions: [
        ModalChrome.iconButton(
            c, tr('Close'), () => Navigator.of(context).pop()),
        ModalChrome.sendButton(c, tr('Copy coordinates'), () async {
          await Clipboard.setData(ClipboardData(text: coords));
          showToast(tr('Coordinates copied.'));
        }),
      ],
      children: [
        GtMapView(
          minLon: place.lon - 4,
          maxLon: place.lon + 4,
          minLat: place.lat - 2,
          maxLat: place.lat + 2,
          pin: (lat: place.lat, lon: place.lon),
          accDeg: (place.accuracy ?? 0) / 111320,
        ),
        const SizedBox(height: 12),
        if (me != null)
          Text(meshPlaceText(place, me),
              key: const ValueKey('meshPlaceFar'),
              style: TextStyle(
                  color: c.text,
                  fontSize: 20,
                  fontWeight: FontWeight.w600)),
        SelectableText(coords,
            style: TextStyle(
                color: c.textDim, fontSize: 13, fontFamily: 'monospace')),
      ],
    );
  }
}

class MeshNoticeCard extends ConsumerWidget {
  const MeshNoticeCard(this.notice, {super.key});

  final MeshNotice notice;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = context.nym;
    final ctl = ref.read(meshControllerProvider.notifier);
    final carry = ctl.carry;
    if (carry == null) return const SizedBox.shrink();
    final me = ref.watch(meshMyPlaceProvider);
    final a = carry.authorOf(notice);
    final parts = a.own || a.pubkey.isEmpty
        ? (base: a.name, suffix: '')
        : splitNymSuffix(getNymFromPubkey(a.name, a.pubkey));
    final place = notice.place;
    final tint = notice.isUrgent ? c.danger : null;
    return Container(
      margin: const EdgeInsets.fromLTRB(4, 0, 4, 8),
      padding: const EdgeInsets.fromLTRB(14, 6, 6, 12),
      decoration: BoxDecoration(
        color: tint?.withValues(alpha: 0.08) ?? NymField.fill(c),
        borderRadius: NymRadius.rsm,
        border: Border.all(
            color: tint?.withValues(alpha: 0.4) ?? NymField.border(c)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: NymLabel(parts.base,
                    suffix: parts.suffix,
                    style: TextStyle(
                        color: c.text,
                        fontSize: NymType.sm,
                        fontWeight: FontWeight.w600)),
              ),
              const SizedBox(width: 8),
              Text(meshNoticeAge(notice),
                  style: TextStyle(color: c.textDim, fontSize: 12)),
              IconButton(
                key: ValueKey('meshNoticeX-${notice.key}'),
                tooltip: a.own ? tr('Remove notice') : tr('Hide notice'),
                icon: NymSvgIcon(NymIcons.close, size: 14, color: c.textDim),
                visualDensity: VisualDensity.compact,
                padding: EdgeInsets.zero,
                constraints: const BoxConstraints(minWidth: 36, minHeight: 36),
                onPressed: () => a.own
                    ? unawaited(ctl.withdrawNotice(notice))
                    : carry.hideNotice(notice.key),
              ),
            ],
          ),
          Padding(
            padding: const EdgeInsets.only(right: 8),
            child: Text.rich(
              TextSpan(children: [
                if (notice.isSos)
                  TextSpan(
                      text: 'SOS ',
                      style: TextStyle(
                          color: c.danger, fontWeight: FontWeight.w700)),
                TextSpan(text: notice.words),
              ]),
              style: TextStyle(color: c.text, fontSize: 14, height: 1.4),
            ),
          ),
          if (place != null)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: InkWell(
                key: ValueKey('meshPlace-${notice.key}'),
                borderRadius: NymRadius.rxs,
                onTap: () {
                  if (me == null) unawaited(meshLocate(ref));
                  unawaited(showMeshSheet<void>(
                      context,
                      (_) => _MeshPlaceSheet(
                          title: notice.isSos ? 'SOS' : a.name, place: place)));
                },
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 6),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      NymSvgIcon(MeshIcons.place, size: 13, color: c.primary),
                      const SizedBox(width: 6),
                      Text(meshPlaceText(place, me),
                          style: TextStyle(
                              color: c.primary, fontSize: NymType.sm)),
                    ],
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class MeshNoticeStrip extends ConsumerWidget {
  const MeshNoticeStrip({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final notices = ref.watch(meshControllerProvider.select((m) => m.notices));
    final carry = ref.read(meshControllerProvider.notifier).carry;
    if (notices.isEmpty || carry == null) return const SizedBox.shrink();
    final c = context.nym;
    final n = notices.first;
    final a = carry.authorOf(n);
    final parts = a.own || a.pubkey.isEmpty
        ? (base: a.name, suffix: '')
        : splitNymSuffix(getNymFromPubkey(a.name, a.pubkey));
    final tint = n.isUrgent ? c.danger : c.primary;
    return Material(
      color: tint.withValues(alpha: 0.1),
      child: InkWell(
        key: const ValueKey('meshNoticeStrip'),
        onTap: () => ref.read(meshScreenOpenProvider.notifier).state = true,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
          child: Row(
            children: [
              NymSvgIcon(n.isSos ? MeshIcons.sos : MeshIcons.pin,
                  size: 14, color: tint),
              const SizedBox(width: 8),
              Flexible(
                child: NymLabel(parts.base,
                    suffix: parts.suffix,
                    style: TextStyle(
                        color: c.text,
                        fontSize: NymType.sm,
                        fontWeight: FontWeight.w600)),
              ),
              const SizedBox(width: 8),
              Expanded(
                flex: 3,
                child: Text(n.words,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: c.text, fontSize: NymType.sm)),
              ),
              if (notices.length > 1)
                Text('+${notices.length - 1}',
                    style: TextStyle(color: c.textDim, fontSize: 12)),
            ],
          ),
        ),
      ),
    );
  }
}

Future<void> saveMeshMailPack(BuildContext context, WidgetRef ref) async {
  final service = ref.read(meshControllerProvider.notifier).service;
  if (service == null) return;
  final pack = await service.exportPack();
  if (!context.mounted) return;
  if (pack.count == 0) {
    showToast(tr('Nothing to carry yet.'), kind: ToastKind.info);
    return;
  }
  await SharePlus.instance.share(ShareParams(
    files: [
      XFile.fromData(pack.bytes,
          mimeType: 'application/octet-stream', name: MailPack.fileName)
    ],
    fileNameOverrides: const [MailPack.fileName],
    sharePositionOrigin: shareOriginOf(context),
  ));
}

Future<void> openMeshMailPack(WidgetRef ref, {Uint8List? given}) async {
  var bytes = given;
  if (bytes == null) {
    try {
      final r = await FilePicker.pickFiles(withData: true);
      if (r == null || r.files.isEmpty) return;
      bytes = r.files.first.bytes;
    } catch (_) {}
  }
  final service = ref.read(meshControllerProvider.notifier).service;
  if (service == null) return;
  final n = bytes == null ? null : await service.importPack(bytes);
  showToast(
      n == null
          ? tr('This is not a mail pack.')
          : n == 0
              ? tr('Nothing new in this mail pack.')
              : tr('{count} new items from the mail pack.', {'count': n}),
      kind: n == null ? ToastKind.error : ToastKind.success);
}

class MeshLinkSheet extends ConsumerStatefulWidget {
  const MeshLinkSheet({super.key});

  @override
  ConsumerState<MeshLinkSheet> createState() => _MeshLinkSheetState();
}

class _MeshLinkSheetState extends ConsumerState<MeshLinkSheet> {
  String? _code;
  bool _offering = false;
  bool _busy = false;
  StreamSubscription<dynamic>? _watch;

  RtcLinks? get _rtc => ref.read(meshControllerProvider.notifier).rtc;

  @override
  void dispose() {
    _watch?.cancel();
    super.dispose();
  }

  void _fail(String text) => showToast(text, kind: ToastKind.error);

  Future<void> _host() async {
    final rtc = _rtc;
    if (rtc == null || _busy) return;
    setState(() => _busy = true);
    String? code;
    try {
      code = await rtc.createOffer();
    } catch (_) {}
    if (!mounted) return;
    setState(() {
      _busy = false;
      _code = code;
      _offering = code != null;
    });
    if (code == null) {
      _fail(tr('No Wi-Fi or hotspot found. Join one and try again.'));
    }
  }

  Future<void> _scan() async {
    final rtc = _rtc;
    if (rtc == null || _busy) return;
    final text = await scanQrText(context);
    if (text == null || !mounted) return;
    final s = LinkSignal.decode(text);
    if (s == null || s.isOffer == _offering) {
      _fail(tr('That is not a link code.'));
      return;
    }
    setState(() => _busy = true);
    try {
      if (s.isOffer) {
        final r = await rtc.acceptOffer(text);
        if (!mounted) return;
        if (r == null) throw StateError('no answer');
        setState(() => _code = r.code);
        _await(rtc, r.linkId);
      } else {
        final id = await rtc.acceptAnswer(text);
        if (id == null) throw StateError('no draft');
        _await(rtc, id);
      }
    } catch (_) {
      _fail(tr(
          'Could not link. Check both phones are on the same Wi-Fi or hotspot.'));
    }
    if (mounted) setState(() => _busy = false);
  }

  void _await(RtcLinks rtc, String id) {
    var done = false;
    void check() {
      if (done || !mounted) return;
      if (rtc.isOpen(id)) {
        done = true;
        showToast(tr('Phones linked.'), kind: ToastKind.success);
        Navigator.of(context).pop();
      } else if (!rtc.isPending(id)) {
        done = true;
        _fail(tr(
            'Could not link. Check both phones are on the same Wi-Fi or hotspot.'));
      }
    }

    _watch?.cancel();
    _watch = rtc.links.listen((_) => check());
    check();
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final code = _code;
    return MeshSheetFrame(
      title: tr('Link phones by code'),
      actions: [
        ModalChrome.iconButton(
            c, tr('Cancel'), () => Navigator.of(context).pop()),
        if (code == null)
          KeyedSubtree(
            key: const ValueKey('meshLinkShow'),
            child: ModalChrome.sendButton(
                c, tr('Show my code'), _busy ? null : _host),
          ),
        if (code == null || _offering)
          KeyedSubtree(
            key: const ValueKey('meshLinkScan'),
            child: ModalChrome.sendButton(
                c,
                _offering ? tr('Scan their code') : tr('Scan a code'),
                _busy ? null : _scan),
          ),
      ],
      children: [
        if (code == null)
          _note(c,
              tr('Put both phones on the same Wi-Fi, or turn on the hotspot on one and join it with the other. No internet is needed.'))
        else ...[
          Center(
            child: Container(
              padding: const EdgeInsets.all(12),
              decoration: const BoxDecoration(
                color: Color(0xFFFFFFFF),
                borderRadius: BorderRadius.all(Radius.circular(12)),
              ),
              child: BrandedQr(
                  key: const ValueKey('meshLinkQr'),
                  data: code,
                  size: 260,
                  semanticLabel: tr('Code to link phones')),
            ),
          ),
          const SizedBox(height: 12),
          _note(
              c,
              _offering
                  ? tr('Let the other phone scan this, then scan the code it shows.')
                  : tr('Now let the first phone scan this code.')),
        ],
      ],
    );
  }
}
