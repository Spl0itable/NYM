import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../state/settings_provider.dart';
import '../i18n/i18n.dart';
import 'format/link_preview.dart';

class LowDataOpened extends Notifier<Set<String>> {
  static const int cap = 500;

  @override
  Set<String> build() => const {};

  void open(String url) {
    if (url.isEmpty || state.contains(url)) return;
    final next = {...state, url};
    while (next.length > cap) {
      next.remove(next.first);
    }
    state = next;
  }
}

final lowDataOpenedProvider =
    NotifierProvider<LowDataOpened, Set<String>>(LowDataOpened.new);

bool watchLowDataHeld(WidgetRef ref, String url) =>
    ref.watch(settingsProvider.select((s) => s.lowDataMode)) &&
    !ref.watch(lowDataOpenedProvider.select((s) => s.contains(url)));

class LowDataPicture extends StatelessWidget {
  const LowDataPicture(
      {super.key, required this.onLoad, this.inGallery = false});

  final VoidCallback onLoad;
  final bool inGallery;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final icon = Icon(Icons.image_outlined, size: 20, color: c.primary);
    final label = Text(tr('Picture'),
        style: TextStyle(
            color: c.text, fontSize: 13, fontWeight: FontWeight.w600));
    final hint = Text(tr('Tap to load'),
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(color: c.textDim, fontSize: 12));
    final content = inGallery
        ? Center(
            child: FittedBox(
              fit: BoxFit.scaleDown,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [icon, const SizedBox(height: 6), label, hint],
              ),
            ),
          )
        : Row(
            children: [
              icon,
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [label, hint],
                ),
              ),
            ],
          );
    return Semantics(
      button: true,
      excludeSemantics: true,
      label: '${tr('Picture')}, ${tr('Tap to load')}',
      onTap: onLoad,
      child: Material(
        color: c.bgTertiary,
        shape: RoundedRectangleBorder(
          borderRadius: inGallery ? BorderRadius.zero : NymRadius.rsm,
          side: BorderSide(color: c.glassBorder),
        ),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onLoad,
          child: inGallery
              ? content
              : ConstrainedBox(
                  constraints:
                      const BoxConstraints(minHeight: 64, maxWidth: 220),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                        horizontal: 14, vertical: 10),
                    child: content,
                  ),
                ),
        ),
      ),
    );
  }
}

class LowDataLinkPreview extends ConsumerWidget {
  const LowDataLinkPreview({super.key, required this.url, this.blur = false});

  final String url;
  final bool blur;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (!watchLowDataHeld(ref, url)) {
      return LinkPreviewCard(url: url, blur: blur);
    }
    final c = context.nym;
    final host =
        (Uri.tryParse(url)?.host ?? '').replaceFirst(RegExp(r'^www\.'), '');
    return Padding(
      padding: const EdgeInsets.only(top: 8),
      child: Semantics(
        button: true,
        child: Material(
          color: Colors.transparent,
          shape: RoundedRectangleBorder(
            borderRadius: NymRadius.rsm,
            side: BorderSide(color: c.glassBorder),
          ),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: () => ref.read(lowDataOpenedProvider.notifier).open(url),
            child: ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 44),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 12),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(tr('Show preview'),
                        style: TextStyle(
                            color: c.text,
                            fontSize: 12,
                            fontWeight: FontWeight.w600)),
                    const SizedBox(width: 8),
                    Flexible(
                      child: Text(host,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(color: c.textDim, fontSize: 12)),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
