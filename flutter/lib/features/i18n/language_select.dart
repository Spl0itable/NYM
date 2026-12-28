import 'dart:async';
import 'dart:math' as math;
import '../nymbot/nymbot_providers.dart' show primeBotWelcomeCopy;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/constants/storage_keys.dart';
import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../services/storage/key_value_store.dart';
import '../../state/settings_provider.dart';
import '../identity/gate_buttons.dart' show GateTheme;
import '../identity/nymchat_wordmark.dart';
import '../identity/setup_backdrop.dart';
import '../notifications/background_catch_up.dart' show hasChosenIdentity;
import '../translate/translate_languages.dart';
import '../commands/command_i18n.dart';
import 'app_strings_catalog.dart';
import 'i18n.dart';
import 'localization_service.dart';
import '../../widgets/common/nym_sheet.dart';
import '../../widgets/common/nym_field.dart';
import '../../widgets/common/nym_focusable.dart';
import '../duo/duo_rail.dart';

/// A UI-language option: stored code (empty for English source) and English display name.
class UiLanguageOption {
  const UiLanguageOption(this.code, this.name);
  final String code;
  final String name;
}

/// English first (stored as `''`), then every translator language alphabetically.
final List<UiLanguageOption> kUiLanguageOptions = [
  const UiLanguageOption('', 'English'),
  ...sortedTranslateLanguages()
      .where((e) => e.key != 'en')
      .map((e) => UiLanguageOption(e.key, e.value)),
];

/// Endonym first, with the English name appended when it differs.
String uiLanguageName(String code) {
  if (code.isEmpty || code == 'en') return 'English';
  final subtitle = languageSubtitle(code);
  final native = languageNative(code);
  return subtitle.isEmpty ? native : '$native — $subtitle';
}

/// Applies [code] without blocking; next screens translate on the high-priority lane ahead of the background sweep.
void applyUiLanguage(WidgetRef ref, String code) {
  ref.read(settingsProvider.notifier).setUiLanguage(code);
  // Apply now rather than waiting for the async settings listener; setLanguage is idempotent.
  final svc = LocalizationService.instance;
  svc.setLanguage(code);
  if (!svc.isActive) return; // English: nothing to translate.
  // Command names are typed, so they translate ahead of the bulk catalog.
  svc.prime(commandSourcePhrases());
  // Nymbot greets a new user seconds later, so prime its welcome copy now.
  primeBotWelcomeCopy();
  svc.sweep(kAppStringsCatalog);
}

String deviceUiLanguage(List<Locale> locales) {
  final known = kTranslateLanguageNames.keys.toSet();
  for (final locale in locales) {
    final base = locale.languageCode.toLowerCase();
    if (base.isEmpty) continue;
    if (base == 'en') return '';
    final country = (locale.countryCode ?? '').toLowerCase();
    final full = country.isEmpty ? base : '$base-$country';
    if (known.contains(full)) return full;
    if (known.contains(base)) return base;
  }
  return '';
}

bool needsFirstRunLanguage(KeyValueStore kv) {
  if (kv.getBool(StorageKeys.uiLanguageChosen, defaultValue: false)) {
    return false;
  }
  if ((kv.getString(StorageKeys.uiLanguage) ?? '').isNotEmpty) return false;
  return !hasChosenIdentity(kv);
}

/// First-run language chooser shown before the tutorial; [onComplete] advances.
class LanguageSelectScreen extends ConsumerWidget {
  const LanguageSelectScreen({super.key, required this.onComplete});

  final VoidCallback onComplete;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = context.nym.gate;
    final short = MediaQuery.sizeOf(context).height < 480;
    return Scaffold(
      backgroundColor: c.bg,
      body: GateTheme(
        child: SetupBackdrop(
          child: SafeArea(
            child: Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 500, maxHeight: 760),
                child: Padding(
                  padding: EdgeInsets.all(short ? 14 : 24),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (!short) ...[
                        const NymchatWordmark(),
                        const SizedBox(height: NymSpace.s6),
                      ],
                      Text(
                        // English by design: no language has been chosen yet.
                        'Choose your language',
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          color: c.text,
                          fontSize: NymType.xxl,
                          fontWeight: FontWeight.w700,
                          height: 1.3,
                        ),
                      ),
                      const SizedBox(height: 6),
                      Text(
                        'You can change this anytime in Settings.',
                        textAlign: TextAlign.center,
                        style:
                            TextStyle(color: c.textDim, fontSize: NymType.lg),
                      ),
                      const SizedBox(height: 20),
                      Expanded(
                        child: LanguagePickerList(
                          gate: true,
                          selectedCode: _preselected(ref),
                          onSelected: (code) {
                            applyUiLanguage(ref, code);
                            onComplete();
                          },
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

String _preselected(WidgetRef ref) {
  final saved = ref.watch(settingsProvider.select((s) => s.uiLanguage));
  if (saved.isNotEmpty) return saved;
  return deviceUiLanguage(WidgetsBinding.instance.platformDispatcher.locales);
}

/// Searchable language list, reused by onboarding and the Settings dialog.
class LanguagePickerList extends StatefulWidget {
  const LanguagePickerList({
    super.key,
    required this.selectedCode,
    required this.onSelected,
    this.gate = false,
  });

  final String selectedCode;
  final ValueChanged<String> onSelected;
  final bool gate;

  @override
  State<LanguagePickerList> createState() => _LanguagePickerListState();
}

class _LanguagePickerListState extends State<LanguagePickerList> {
  String _query = '';
  late final ScrollController _scroll = ScrollController(
    initialScrollOffset: _initialOffset(),
  );

  final FocusNode _selectedFocus = FocusNode(debugLabel: 'selectedLanguage');
  final FocusNode _firstFocus = FocusNode(debugLabel: 'firstLanguage');
  final FocusNode _searchFocus = FocusNode(debugLabel: 'languageSearch');
  final TextEditingController _search = TextEditingController();
  bool _keyed = false;
  FocusHighlightMode _mode = FocusManager.instance.highlightMode;
  late final bool _keyboardFirst =
      FocusManager.instance.highlightMode == FocusHighlightMode.traditional;

  @override
  void initState() {
    super.initState();
    FocusManager.instance.addHighlightModeListener(_onMode);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && _keyboardFirst) _searchFocus.requestFocus();
      _revealSelected(6);
    });
  }

  void _onMode(FocusHighlightMode mode) {
    if (mounted && mode != _mode) setState(() => _mode = mode);
  }

  KeyEventResult _onKey(FocusNode node, KeyEvent event) {
    if (event is! KeyDownEvent) return KeyEventResult.ignored;
    if (!_keyed) setState(() => _keyed = true);
    final keys = HardwareKeyboard.instance;
    if (keys.isControlPressed || keys.isMetaPressed || keys.isAltPressed) {
      return KeyEventResult.ignored;
    }
    if (_searchFocus.hasFocus) {
      if (event.logicalKey == LogicalKeyboardKey.tab && !keys.isShiftPressed) {
        return _focusFirstRow()
            ? KeyEventResult.handled
            : KeyEventResult.ignored;
      }
      return KeyEventResult.ignored;
    }
    final ch = event.character;
    if (ch == null || !_typed(ch)) return KeyEventResult.ignored;
    final text = _search.text + ch;
    _search.value = TextEditingValue(
      text: text,
      selection: TextSelection.collapsed(offset: text.length),
    );
    setState(() => _query = text);
    _searchFocus.requestFocus();
    return KeyEventResult.handled;
  }

  static bool _typed(String ch) {
    final runes = ch.runes.toList();
    if (runes.length != 1) return false;
    final r = runes.first;
    return r > 0x20 && r != 0x7f && !(r >= 0x80 && r < 0xa0) && ch.trim() == ch;
  }

  bool _isSelected(UiLanguageOption o) =>
      o.code == widget.selectedCode ||
      (o.code.isEmpty && widget.selectedCode == 'en');

  List<UiLanguageOption> get _items {
    final q = _query.trim().toLowerCase();
    if (q.isEmpty) return kUiLanguageOptions;
    return kUiLanguageOptions
        .where((o) => languageSearchKey(o.code, o.name).contains(q))
        .toList();
  }

  bool _focusFirstRow() {
    final items = _items;
    if (items.isEmpty) return false;
    final node = _isSelected(items.first) ? _selectedFocus : _firstFocus;
    if (node.context != null && (!_scroll.hasClients || _scroll.offset == 0)) {
      node.requestFocus();
      return true;
    }
    if (_scroll.hasClients) _scroll.jumpTo(0);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) node.requestFocus();
    });
    return true;
  }

  int get _selectedIndex {
    final code = widget.selectedCode == 'en' ? '' : widget.selectedCode;
    return kUiLanguageOptions.indexWhere((o) => o.code == code);
  }

  void _revealSelected(int tries) {
    if (!mounted) return;
    final row = _selectedFocus.context;
    if (row != null) {
      unawaited(Scrollable.ensureVisible(row, alignment: 0.3));
      if (!_keyboardFirst) _selectedFocus.requestFocus();
      return;
    }
    final i = _selectedIndex;
    if (tries <= 0 || i < 0 || !_scroll.hasClients) return;
    final pos = _scroll.position;
    final extent = (pos.maxScrollExtent + pos.viewportDimension) /
        kUiLanguageOptions.length;
    _scroll.jumpTo((i * extent - pos.viewportDimension * 0.3)
        .clamp(0.0, pos.maxScrollExtent));
    WidgetsBinding.instance
        .addPostFrameCallback((_) => _revealSelected(tries - 1));
  }

  double _initialOffset() {
    final i = _selectedIndex;
    return i <= 3 ? 0 : (i - 3) * (widget.gate ? 68.0 : 64.0);
  }

  @override
  void dispose() {
    FocusManager.instance.removeHighlightModeListener(_onMode);
    _scroll.dispose();
    _selectedFocus.dispose();
    _firstFocus.dispose();
    _searchFocus.dispose();
    _search.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final items = _items;
    final keyboard = _keyed && _mode == FocusHighlightMode.traditional;
    return Focus(
      canRequestFocus: false,
      skipTraversal: true,
      onKeyEvent: _onKey,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          NymFieldBox(
            padding: EdgeInsets.symmetric(
                horizontal: 12, vertical: widget.gate ? 4 : 0),
            child: Row(
              children: [
                Icon(Icons.search, size: 18, color: NymField.icon(c)),
                const SizedBox(width: 8),
                Expanded(
                  child: TextField(
                    controller: _search,
                    focusNode: _searchFocus,
                    style: TextStyle(color: c.inputText, fontSize: 14),
                    cursorColor: c.primary,
                    decoration: NymField.bare(c,
                        hint: tr('Search languages'), fontSize: 14),
                    onChanged: (v) => setState(() => _query = v),
                  ),
                ),
              ],
            ),
          ),
          SizedBox(height: widget.gate ? 12 : 8),
          Expanded(
            child: ListView.builder(
              controller: _scroll,
              itemCount: items.length,
              itemBuilder: (_, i) {
                final o = items[i];
                final selected = _isSelected(o);
                return _LanguageRow(
                  key: ValueKey('langRow-${o.code}'),
                  name: o.code.isEmpty ? o.name : languageNative(o.code),
                  subtitle: o.code.isEmpty ? '' : languageSubtitle(o.code),
                  selected: selected,
                  keyboard: keyboard,
                  gate: widget.gate,
                  focusNode: selected
                      ? _selectedFocus
                      : i == 0
                          ? _firstFocus
                          : null,
                  onTap: () => widget.onSelected(o.code),
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}

class _LanguageRow extends StatefulWidget {
  const _LanguageRow({
    super.key,
    required this.name,
    required this.subtitle,
    required this.selected,
    required this.keyboard,
    required this.onTap,
    this.gate = false,
    this.focusNode,
  });

  final String name;
  final FocusNode? focusNode;

  /// The English name, shown under the endonym when it adds something.
  final String subtitle;
  final bool selected;
  final bool keyboard;
  final bool gate;
  final VoidCallback onTap;

  @override
  State<_LanguageRow> createState() => _LanguageRowState();
}

class _LanguageRowState extends State<_LanguageRow> {
  bool _focused = false;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final name = widget.name;
    final subtitle = widget.subtitle;
    final selected = widget.selected;
    final gate = widget.gate;
    return Padding(
      padding: EdgeInsets.symmetric(vertical: gate ? 4 : 2),
      child: Semantics(
        button: true,
        selected: selected,
        child: InkWell(
          onTap: widget.onTap,
          focusNode: widget.focusNode,
          focusColor: Colors.transparent,
          onFocusChange: (f) {
            if (f != _focused) setState(() => _focused = f);
          },
          borderRadius: NymRadius.rsm,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
            foregroundDecoration: _focused && widget.keyboard
                ? BoxDecoration(
                    borderRadius: NymRadius.rsm,
                    border: Border.all(
                        color: c.secondary, width: NymFocusable.ringWidth),
                  )
                : null,
            decoration: BoxDecoration(
              color: selected
                  ? c.primary.withValues(alpha: 0.12)
                  : gate
                      ? Colors.white.withValues(alpha: c.isLight ? 0.7 : 0.04)
                      : null,
              borderRadius: NymRadius.rsm,
              border: Border.all(
                color: selected
                    ? c.primary
                    : gate
                        ? (c.isLight
                            ? const Color(0x290F172A)
                            : const Color(0x24FFFFFF))
                        : c.glassBorder,
                width: selected ? 1.5 : 1,
              ),
            ),
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(
                        name,
                        style: TextStyle(
                          color: c.text,
                          fontSize: 15,
                          fontWeight: selected || gate
                              ? FontWeight.w600
                              : FontWeight.w400,
                        ),
                      ),
                      if (subtitle.isNotEmpty)
                        Padding(
                          padding: const EdgeInsets.only(top: 2),
                          child: Text(
                            subtitle,
                            style: TextStyle(color: c.textDim, fontSize: 12),
                          ),
                        ),
                    ],
                  ),
                ),
                if (selected) Icon(Icons.check, size: 18, color: c.primary),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Shared searchable language dialog, used for both the app language and the translation target.
Future<void> showLanguageListDialog(
  BuildContext context, {
  required String selectedCode,
  required ValueChanged<String> onSelected,
  String? title,
}) {
  final c = context.nym;
  return showNymSheet<void>(
    context,
    (dialogContext) {
      final list = Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                title ?? tr('Language'),
                style: TextStyle(
                  color: c.text,
                  fontSize: 18,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ),
            DuoRailSwap.close(
              onTap: () => Navigator.of(dialogContext).pop(),
              child: IconButton(
                icon: Icon(Icons.close, color: c.textDim),
                onPressed: () => Navigator.of(dialogContext).pop(),
              ),
            ),
          ],
        ),
        const SizedBox(height: 8),
        Expanded(
          child: LanguagePickerList(
            selectedCode: selectedCode,
            onSelected: (code) {
              Navigator.of(dialogContext).pop();
              onSelected(code);
            },
          ),
        ),
      ],
    );
      return nymSheetOr(
        dialogContext,
        SizedBox(
          height: math.min(560, MediaQuery.sizeOf(dialogContext).height * 0.75),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(20, 0, 20, 12),
            child: list,
          ),
        ),
        (list) => Dialog(
          backgroundColor: c.bgSecondary,
          insetPadding: const EdgeInsets.all(24),
          shape: RoundedRectangleBorder(
            borderRadius: NymRadius.rlg,
            side: BorderSide(color: c.glassBorder),
          ),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 460, maxHeight: 560),
            child: Padding(
              padding: const EdgeInsets.all(20),
              child: list,
            ),
          ),
        ),
      );
    },
  );
}

/// Appearance language chooser; applies the pick as the UI language.
Future<void> showLanguagePickerDialog(BuildContext context, WidgetRef ref) {
  return showLanguageListDialog(
    context,
    selectedCode: ref.read(settingsProvider).uiLanguage,
    title: tr('Language'),
    onSelected: (code) => applyUiLanguage(ref, code),
  );
}
