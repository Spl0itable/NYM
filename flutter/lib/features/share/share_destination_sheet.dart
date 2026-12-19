import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/nym_colors.dart';
import '../../core/utils/nym_utils.dart';
import '../../state/app_state.dart';
import '../../widgets/context_menu/interaction_hooks.dart';
import '../../widgets/nym_icons.dart';
import '../i18n/i18n.dart';
import '../../widgets/common/nym_sheet.dart';
import '../../widgets/common/nym_label.dart';
import '../../widgets/common/nym_field.dart';
import '../mesh/mesh_channel.dart';
import 'forward_recents.dart';
import 'forward_recents_provider.dart';

class SharedPayload {
  const SharedPayload({this.text, this.filePaths = const []});
  final String? text;
  final List<String> filePaths;

  bool get isEmpty =>
      (text == null || text!.trim().isEmpty) && filePaths.isEmpty;
}

/// Picks a channel, PM or group for a shared payload and drops it into that composer; nothing auto-sends.
Future<void> showShareDestinationSheet(
  BuildContext context,
  WidgetRef ref,
  SharedPayload payload, {
  String? title,
  String? preview,
  ChatView? exclude,
}) {
  if (payload.isEmpty) return Future.value();
  return showNymBottomSheet<void>(
    context,
    (_) => _ShareDestinationSheet(
        payload: payload, title: title, preview: preview, exclude: exclude),
  );
}

class _ShareDestinationSheet extends ConsumerStatefulWidget {
  const _ShareDestinationSheet(
      {required this.payload, this.title, this.preview, this.exclude});
  final SharedPayload payload;
  final String? title;
  final String? preview;
  final ChatView? exclude;

  @override
  ConsumerState<_ShareDestinationSheet> createState() =>
      _ShareDestinationSheetState();
}

class _ShareDestinationSheetState
    extends ConsumerState<_ShareDestinationSheet> {
  String _query = '';
  List<ForwardRecent> _recents = const [];

  @override
  void initState() {
    super.initState();
    ref.read(forwardRecentsProvider).load().then((items) {
      if (mounted && items.isNotEmpty) setState(() => _recents = items);
    });
  }

  void _forget(String key) {
    setState(() => _recents = removeForwardRecent(_recents, key));
    ref.read(forwardRecentsProvider).remove(key);
  }

  void _deliverTo(ChatView view) {
    ref.read(forwardRecentsProvider).record(view.storageKey);
    final notifier = ref.read(appStateProvider.notifier);
    final hooks = ref.read(pendingComposerActionProvider.notifier);
    notifier.switchView(view);
    // Files first so an accompanying caption lands below them.
    if (widget.payload.filePaths.isNotEmpty) {
      hooks.requestShareFiles(widget.payload.filePaths);
    }
    final text = widget.payload.text?.trim();
    if (text != null && text.isNotEmpty) {
      hooks.requestInsertText(text);
    }
    Navigator.of(context).maybePop();
  }

  bool _matches(String label) =>
      _query.isEmpty || label.toLowerCase().contains(_query.toLowerCase());

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final channels = ref.watch(channelsProvider);
    final pms = ref.watch(pmListProvider);
    final groups = ref.watch(groupsProvider);
    final app = ref.watch(appStateProvider);

    final rows = <Widget>[];
    void section(String title) {
      rows.add(Padding(
        padding: const EdgeInsets.fromLTRB(20, 16, 20, 6),
        child: Text(title.toUpperCase(),
            style: TextStyle(
                color: c.textDim,
                fontSize: 11,
                fontWeight: FontWeight.w700,
                letterSpacing: 0.8)),
      ));
    }

    final chanTargets = [
      for (final ch in channels)
        if (!app.isChannelHidden(ch.key) &&
            widget.exclude != ChatView.channel(ch.key))
          _Target(
              ChatView.channel(ch.key),
              channelHashLabel(ch.isGeohash ? ch.geohashKey : ch.channel),
              ch.isGeohash ? ch.geohashKey : ch.channel,
              NymSvgIcon(channelGlyphSvg(geohash: ch.isGeohash),
                  size: 18, color: c.primary))
    ];
    final pmTargets = [
      for (final pm in pms)
        if (!app.isPersonHidden(pm.pubkey, pm.nym))
          _Target(
              ChatView.pm(pm.pubkey),
              getNymFromPubkey(pm.nym, pm.pubkey),
              getNymFromPubkey(pm.nym, pm.pubkey),
              Icon(Icons.person, size: 18, color: c.primary))
    ];
    final groupTargets = [
      for (final g in groups)
        _Target(
            ChatView.group(g.id),
            app.groupLabel(g),
            app.groupLabel(g),
            Icon(Icons.group, size: 18, color: c.primary))
    ];
    final all = [...chanTargets, ...pmTargets, ...groupTargets];
    final byKey = <String, _Target>{
      for (final t in all) ?normalizeForwardKey(t.view.storageKey): t,
    };
    final top = _query.isEmpty
        ? [
            for (final k in pickForwardRecents(_recents, byKey.keys,
                widget.exclude?.storageKey))
              byKey[k]!
          ]
        : const <_Target>[];
    if (top.isNotEmpty) {
      section(tr('Recent'));
      for (final t in top) {
        final key = normalizeForwardKey(t.view.storageKey)!;
        rows.add(_row(c, t.leading, t.label, () => _deliverTo(t.view),
            trailing: IconButton(
              key: ValueKey('share-recent-remove-$key'),
              tooltip: tr('Remove {name} from recent', {'name': t.label}),
              icon: Icon(Icons.close, size: 16, color: c.textDim),
              onPressed: () => _forget(key),
            )));
      }
    }

    void group(String title, List<_Target> targets) {
      final shown = [
        for (final t in targets)
          if (!top.contains(t) && _matches(t.match)) t
      ];
      if (shown.isEmpty) return;
      section(title);
      for (final t in shown) {
        rows.add(_row(c, t.leading, t.label, () => _deliverTo(t.view)));
      }
    }

    group(tr('Channels'), chanTargets);
    group(tr('Private messages'), pmTargets);
    group(tr('Groups'), groupTargets);

    if (rows.isEmpty) {
      rows.add(Padding(
        padding: const EdgeInsets.all(28),
        child: Center(
          child: Text(tr('No conversations match'),
              style: TextStyle(color: c.textDim)),
        ),
      ));
    }

    final preview = widget.preview ?? (widget.payload.filePaths.isNotEmpty
        ? tr('{n} file(s)', {'n': '${widget.payload.filePaths.length}'})
        : (widget.payload.text ?? ''));

    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(20, 0, 20, 4),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(widget.title ?? tr('Share to…'),
                  style: TextStyle(
                      color: c.text,
                      fontSize: 16,
                      fontWeight: FontWeight.w700)),
              if (preview.trim().isNotEmpty) ...[
                const SizedBox(height: 4),
                Text(preview,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: c.textDim, fontSize: 12)),
              ],
            ],
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
          child: TextField(
            onChanged: (v) => setState(() => _query = v),
            style: TextStyle(color: c.inputText),
            decoration: NymField.decoration(c,
              hint: tr('Search conversations'),
              radius: BorderRadius.circular(10),
              prefixIcon: Icon(Icons.search, size: 18, color: NymField.icon(c))),
          ),
        ),
        Flexible(
          child: ListView(
              padding: const EdgeInsets.only(bottom: 20), children: rows),
        ),
      ],
    );
  }

  Widget _row(NymColors c, Widget leading, String label, VoidCallback onTap,
      {Widget? trailing}) {
    return ListTile(
      dense: true,
      leading: SizedBox(width: 24, child: Center(child: leading)),
      title: Align(
        alignment: AlignmentDirectional.centerStart,
        child: NymLabel(label, style: TextStyle(color: c.text)),
      ),
      trailing: trailing,
      onTap: onTap,
    );
  }
}

class _Target {
  const _Target(this.view, this.label, this.match, this.leading);
  final ChatView view;
  final String label;
  final String match;
  final Widget leading;
}
