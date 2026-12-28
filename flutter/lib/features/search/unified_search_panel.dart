import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter/semantics.dart'
    show Assertiveness, CustomSemanticsAction, SemanticsService;
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/nym_a11y.dart';
import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_metrics.dart';
import '../../core/utils/nym_utils.dart';
import '../../models/channel.dart';
import '../../models/group.dart';
import '../../models/message.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../../state/settings_provider.dart';
import '../../state/view_history.dart';
import '../../widgets/chat/message_row.dart' show formatFullTimestamp;
import '../../widgets/common/nym_avatar.dart';
import '../../widgets/common/nym_sheet.dart';
import '../../widgets/context_menu/context_menu_actions.dart' show CtxTarget;
import '../../widgets/context_menu/context_menu_panel.dart';
import '../../widgets/nym_icons.dart';
import '../../widgets/sidebar/conversation_avatar.dart';
import '../autocomplete/autocomplete_queries.dart' show geohashLocationLabel;
import '../channels/geohash_place_cache.dart' show geohashPlaceCacheProvider;
import '../chat_lock/chat_lock_providers.dart';
import '../chat_lock/chat_lock_ui.dart' show openLockedChats;
import '../chat_nav/chat_nav_providers.dart' show chatNavProvider;
import '../chat_tools/chat_tools_ui.dart'
    show ChatToolsReader, chatDisplayNym, chatInfoFor;
import '../toasts/toast_center.dart' show showToast;
import '../../widgets/chat/messages_list.dart' show messageListScrollerProvider;
import '../i18n/i18n.dart';
import '../layout/layout_model.dart' show mentionSuffixRanges;
import '../layout/slide_out_list.dart' show showChatRequestProvider;
import '../shortcuts/shortcuts.dart';
import 'search_history.dart';
import 'search_history_providers.dart';
import 'search_source.dart';
import 'unified_search.dart';
import 'viewed_chats.dart' show kViewedChatsStrings;
import '../../widgets/common/nym_field.dart';
import '../../widgets/common/nym_tooltip.dart';
import '../../widgets/common/nym_label.dart';
import '../duo/duo_rail.dart';
import '../mesh/mesh_channel.dart';

export '../../widgets/common/nym_label.dart' show nymSuffixStyle;

String _s(String key, [Map<String, Object?>? args]) =>
    tr(kUnifiedSearchStrings[key]!, args);

String _h(String key, [Map<String, Object?>? args]) =>
    tr(kSearchHistoryStrings[key]!, args);

ChatView searchViewForKey(String key) => key.startsWith('pm-')
    ? ChatView.pm(key.substring(3))
    : key.startsWith('group-')
        ? ChatView.group(key.substring(6))
        : ChatView.channel(key.startsWith('#') ? key.substring(1) : key);

void openSearchHit(ChatToolsReader read, String key, Message m) {
  final app = read(appStateProvider);
  final root = m.threadRoot ?? '';
  final rootHere = root.isNotEmpty && threadRootLoaded(app.messages[key], root);
  final inThread = appThreadsEnabled && rootHere;
  final shown = (inThread
          ? threadRepliesFor(app, key, root)
          : visibleMessagesFor(app, key))
      .any((x) => x.id == m.id);
  final plan = searchJumpPlan(
      reply: root.isNotEmpty,
      threadsOn: appThreadsEnabled,
      rootHere: rootHere,
      shown: shown);
  final view = searchViewForKey(key);
  read(showChatRequestProvider.notifier).state++;
  final switched = view != app.view;
  if (switched) read(appStateProvider.notifier).switchView(view);
  if (plan.open == 'thread') {
    final target = ActiveThread(view: view, rootId: root);
    final threads = read(activeThreadProvider.notifier);
    if (threads.state != target) threads.state = target;
    read(threadLandProvider.notifier).state = ThreadLand(target, m.id);
    read(flashedMessageProvider.notifier).flash(m.id);
    return;
  }
  final leftThread = read(activeThreadProvider) != null;
  if (leftThread) {
    read(activeThreadProvider.notifier).state = null;
    read(viewHistoryProvider).dropForward();
  }
  if (!plan.highlight) {
    showToast(_s('gone'));
    return;
  }
  read(chatNavProvider)
    ..capture(view.storageKey)
    ..markLanded(view.storageKey);
  final scroller = read(messageListScrollerProvider(view.storageKey));
  final flash = read(flashedMessageProvider.notifier);
  var attempts = 8;
  var settle = switched || leftThread ? 2 : 0;
  flash.flash(m.id);
  void tryJump(Duration _) {
    if (settle > 0) {
      settle--;
      SchedulerBinding.instance.addPostFrameCallback(tryJump);
      SchedulerBinding.instance.scheduleFrame();
      return;
    }
    if (scroller.scrollToMessage(m.id)) {
      flash.flash(m.id);
      return;
    }
    if (--attempts > 0) {
      SchedulerBinding.instance.addPostFrameCallback(tryJump);
      SchedulerBinding.instance.scheduleFrame();
      return;
    }
    showToast(_s('gone'));
  }

  SchedulerBinding.instance.addPostFrameCallback(tryJump);
  SchedulerBinding.instance.scheduleFrame();
}

const List<SingleActivator> kUnifiedSearchShortcuts = [
  SingleActivator(LogicalKeyboardKey.keyK, control: true),
  SingleActivator(LogicalKeyboardKey.keyK, meta: true),
];

bool isUnifiedSearchShortcut(KeyEvent e) {
  if (e is! KeyDownEvent) return false;
  for (final a in kUnifiedSearchShortcuts) {
    if (a.accepts(e, HardwareKeyboard.instance)) return true;
  }
  return false;
}

class UnifiedSearchPanel extends ConsumerStatefulWidget {
  const UnifiedSearchPanel(
      {super.key, this.scope, this.initialQuery = '', this.showViewed = false});

  final String? scope;
  final String initialQuery;
  final bool showViewed;

  static _UnifiedSearchPanelState? _live;

  static bool get isOpen => _live != null;

  static final ValueNotifier<bool> openListenable = ValueNotifier<bool>(false);

  static void _syncOpen() {
    SchedulerBinding.instance.addPostFrameCallback((_) {
      openListenable.value = _live != null;
    });
    SchedulerBinding.instance.scheduleFrame();
  }

  static Future<void> open(BuildContext context,
      {String? scope,
      String initialQuery = '',
      VoidCallback? onViewed}) async {
    final live = _live;
    if (live != null && live.mounted) {
      live._focus.requestFocus();
      return;
    }
    final viewed = await showNymSheet<bool>(
      context,
      (_) => UnifiedSearchPanel(
          scope: scope,
          initialQuery: initialQuery,
          showViewed: onViewed != null),
      fullHeight: true,
      dragAnywhere: false,
    );
    if (viewed == true) onViewed?.call();
  }

  @override
  ConsumerState<UnifiedSearchPanel> createState() => _UnifiedSearchPanelState();
}

class _Row {
  _Row(this.id, this.label, this.activate,
      {this.remove, this.history = false});

  final String id;
  final String label;
  final VoidCallback activate;
  final VoidCallback? remove;
  final bool history;
}

class _UnifiedSearchPanelState extends ConsumerState<UnifiedSearchPanel> {
  late final TextEditingController _input =
      TextEditingController(text: widget.initialQuery);
  final FocusNode _focus = FocusNode();
  final ScrollController _scroll = ScrollController();
  Timer? _debounce;
  late String _query = widget.initialQuery;
  SearchLimits _limits = UnifiedSearchConfig.pages;
  late bool _scoped = widget.scope != null && widget.scope!.isNotEmpty;
  int _active = -1;
  List<_Row> _rows = const [];
  final Map<String, GlobalKey> _keys = <String, GlobalKey>{};
  UnifiedSearchResult? _memo;
  List<Object?> _memoKey = const [];
  String? _notice;
  late final ValueNotifier<int> _places;

  @override
  void initState() {
    super.initState();
    UnifiedSearchPanel._live = this;
    UnifiedSearchPanel._syncOpen();
    _input.addListener(_onText);
    _places = ref.read(geohashPlaceCacheProvider).changes
      ..addListener(_onText);
    SchedulerBinding.instance.addPostFrameCallback((_) {
      if (mounted) unawaited(ref.read(searchHistoryProvider.notifier).load());
    });
  }

  void _onText() {
    if (mounted) setState(() {});
  }

  UnifiedSearchResult _search(AppState app, int lockRev) {
    final scope = _scoped ? (widget.scope ?? '') : '';
    final key = <Object?>[app, lockRev, _query, _limits, scope];
    final memo = _memo;
    if (memo != null && _sameKey(key, _memoKey)) return memo;
    final lock = ref.read(chatLockProvider);
    final corpus = buildSearchCorpus(app, ref.read(unifiedSearchIndexProvider),
        locked: (k) => lock.isConversationLocked(k));
    final result = unifiedSearch(
      _query,
      channels: corpus.channels,
      nyms: corpus.nyms,
      messages: corpus.messages,
      limits: _limits,
      scope: scope,
      visible: corpus.visible,
    );
    _memo = result;
    _memoKey = key;
    return result;
  }

  static bool _sameKey(List<Object?> a, List<Object?> b) {
    if (a.length != b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (!identical(a[i], b[i]) && a[i] != b[i]) return false;
    }
    return true;
  }

  @override
  void dispose() {
    if (identical(UnifiedSearchPanel._live, this)) UnifiedSearchPanel._live = null;
    UnifiedSearchPanel._syncOpen();
    _debounce?.cancel();
    _input.removeListener(_onText);
    _places.removeListener(_onText);
    _input.dispose();
    _focus.dispose();
    _scroll.dispose();
    super.dispose();
  }

  void _onChanged(String v) {
    if (ref.read(chatLockProvider).matchesSecret(v)) {
      _debounce?.cancel();
      _input.clear();
      _close((c, root) => unawaited(openLockedChats(root, c.read)));
      return;
    }
    if (_notice != null) setState(() => _notice = null);
    _debounce?.cancel();
    _debounce = Timer(
        const Duration(milliseconds: UnifiedSearchConfig.debounceMs), () {
      if (!mounted) return;
      setState(() {
        _query = v;
        _limits = UnifiedSearchConfig.pages;
        _active = -1;
      });
    });
  }

  void _clear() {
    _debounce?.cancel();
    _input.clear();
    setState(() {
      _query = '';
      _limits = UnifiedSearchConfig.pages;
      _active = -1;
    });
    _focus.requestFocus();
  }

  void _move(int delta) {
    if (_rows.isEmpty) return;
    setState(() {
      _active = _active < 0
          ? (delta > 0 ? 0 : _rows.length - 1)
          : (_active + delta).clamp(0, _rows.length - 1);
    });
    SchedulerBinding.instance.addPostFrameCallback((_) {
      if (!mounted || _active < 0 || _active >= _rows.length) return;
      final ctx = _keys[_rows[_active].id]?.currentContext;
      if (ctx != null && ctx.mounted) {
        Scrollable.ensureVisible(ctx,
            alignmentPolicy: ScrollPositionAlignmentPolicy.keepVisibleAtEnd,
            duration: Duration.zero);
        Scrollable.ensureVisible(ctx,
            alignmentPolicy: ScrollPositionAlignmentPolicy.keepVisibleAtStart,
            duration: Duration.zero);
      }
    });
  }

  KeyEventResult _onKey(FocusNode node, KeyEvent e) {
    if (e is! KeyDownEvent && e is! KeyRepeatEvent) return KeyEventResult.ignored;
    final k = e.logicalKey;
    if (k == LogicalKeyboardKey.arrowDown) {
      _move(1);
      return KeyEventResult.handled;
    }
    if (k == LogicalKeyboardKey.arrowUp) {
      _move(-1);
      return KeyEventResult.handled;
    }
    if (k == LogicalKeyboardKey.enter || k == LogicalKeyboardKey.numpadEnter) {
      _submit();
      return KeyEventResult.handled;
    }
    if (k == LogicalKeyboardKey.delete ||
        (k == LogicalKeyboardKey.backspace && _input.text.isEmpty)) {
      final remove =
          _active >= 0 && _active < _rows.length ? _rows[_active].remove : null;
      if (remove != null) {
        remove();
        return KeyEventResult.handled;
      }
    }
    if (k == LogicalKeyboardKey.escape) {
      Navigator.of(context).maybePop();
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  void _submit() {
    if (_debounce?.isActive ?? false) {
      _debounce!.cancel();
      setState(() {
        _query = _input.text;
        _limits = UnifiedSearchConfig.pages;
        _active = -1;
      });
      SchedulerBinding.instance.addPostFrameCallback((_) {
        if (mounted) _submitRow();
      });
      return;
    }
    _submitRow();
  }

  void _submitRow() {
    final i = _active >= 0 && _active < _rows.length
        ? _active
        : _rows.indexWhere((r) => !r.history);
    if (i >= 0) {
      _rows[i].activate();
    } else {
      _recordSearch(_input.text);
    }
  }

  void _recordSearch(String raw) {
    unawaited(ref.read(searchHistoryProvider.notifier).record(raw));
  }

  void _runRecent(String q) {
    _debounce?.cancel();
    _input.value = TextEditingValue(
        text: q, selection: TextSelection.collapsed(offset: q.length));
    _recordSearch(q);
    setState(() {
      _query = q;
      _limits = UnifiedSearchConfig.pages;
      _active = -1;
      _notice = null;
    });
    _focus.requestFocus();
  }

  void _removeRecent(String q) {
    unawaited(ref.read(searchHistoryProvider.notifier).remove(q));
    _announce(_h('removed'));
    _focus.requestFocus();
  }

  void _clearRecent() {
    unawaited(ref.read(searchHistoryProvider.notifier).clear());
    setState(() => _active = -1);
    _announce(_h('cleared'));
    _focus.requestFocus();
  }

  void _announce(String text) {
    setState(() => _notice = text);
    final view = View.maybeOf(context);
    if (view == null) return;
    SemanticsService.sendAnnouncement(
      view,
      text,
      Directionality.maybeOf(context) ?? TextDirection.ltr,
      assertiveness: Assertiveness.polite,
    );
  }

  void _close(void Function(ProviderContainer c, BuildContext root) then) {
    final container = ProviderScope.containerOf(context, listen: false);
    final nav = Navigator.of(context);
    final root = Navigator.of(context, rootNavigator: true).context;
    nav.pop();
    then(container, root);
  }

  void _openChannel(SearchChannelItem it) {
    _recordSearch(_input.text);
    _close((c, _) {
      if (it.kind == 'group') {
        c.read(appStateProvider.notifier).switchView(ChatView.group(it.key));
        return;
      }
      if (!it.joined) {
        c.read(nostrControllerProvider).switchChannel(it.key,
            geohash: it.kind == 'geohash' ? it.key : '');
        return;
      }
      c.read(appStateProvider.notifier).switchView(ChatView.channel(it.key));
    });
  }

  void _join(SearchJoin j) {
    _recordSearch(_input.text);
    _close((c, _) => c
        .read(nostrControllerProvider)
        .switchChannel(j.key, geohash: j.geohash ? j.key : ''));
  }

  void _openNym(SearchNymItem it) {
    _recordSearch(_input.text);
    _close((c, root) {
      final self = c.read(appStateProvider).selfPubkey;
      ContextMenuPanel.show(
        root,
        target: CtxTarget(
          pubkey: it.pubkey,
          nym: it.nym,
          isSelf: it.pubkey == self,
          isBot: kVerifiedBotPubkeys.contains(it.pubkey),
          profileOnly: true,
        ),
      );
    });
  }

  void _openMessage(SearchMessageItem it) {
    final m = it.ref;
    if (m is! Message) return;
    _recordSearch(_input.text);
    _close((c, _) => openSearchHit(c.read, it.key, m));
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final app = ref.watch(appStateProvider);
    final lockRev = ref.watch(chatLockRevisionProvider);
    final settings = ref.watch(settingsProvider);
    final result = _search(app, lockRev);
    final q = result.query;
    final nameSize = settings.textSize - 1.0;
    final metaSize = settings.textSize - 3.0;
    final rows = <_Row>[];
    final children = <Widget>[];

    Widget header(String title, int? total) => Semantics(
          key: ValueKey('searchHeader-$title'),
          header: true,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(4, 14, 4, 6),
            child: Text(
              total == null
                  ? title.toUpperCase()
                  : '${title.toUpperCase()}  ·  $total',
              style: TextStyle(
                color: c.textDim,
                fontSize: 11,
                letterSpacing: 1.2,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        );

    Widget more(String group, int shown, int total, SearchLimits next) =>
        SizedBox(
          width: double.infinity,
          child: TextButton(
            key: ValueKey('searchMore-$group'),
            onPressed: () => setState(() => _limits = next),
            child: Text('${_s('showMore')} (${total - shown})',
                textAlign: TextAlign.center),
          ),
        );

    Widget glyph(String key) {
      final Widget inner;
      final String kind;
      if (key.startsWith('pm-')) {
        kind = 'pm';
        inner = NymSvgIcon(NymIcons.ctxPm, size: 18, color: c.primary);
      } else if (key.startsWith('group-')) {
        final id = key.substring(6);
        Group? g;
        for (final x in app.groups) {
          if (x.id == id) g = x;
        }
        final avatar = g == null ? null : app.groupAvatar(g);
        if (g != null && avatar != null && avatar.isNotEmpty) {
          kind = 'groupAvatar';
          inner = NymAvatar(
              seed: g.id, size: 22, imageUrl: avatar, ring: c.avatarRing);
        } else {
          kind = 'group';
          inner = NymSvgIcon(groupChatGlyphSvg, size: 18, color: c.primary);
        }
      } else {
        final geo = isValidGeohash(key.replaceFirst(RegExp(r'^#+'), ''));
        kind = 'channel';
        inner = NymSvgIcon(channelGlyphSvg(geohash: geo),
            size: 18, color: c.primary);
      }
      return SizedBox(
        key: ValueKey('searchConv-$key'),
        width: 28,
        height: 24,
        child: Center(
            child: KeyedSubtree(key: ValueKey('searchGlyph-$kind'), child: inner)),
      );
    }

    Widget conv(String key) {
      final Widget inner;
      if (key.startsWith('pm-')) {
        final peer = key.substring(3);
        inner = NymAvatar(
            seed: peer,
            size: 26,
            imageUrl: app.users[peer]?.profile?.picture,
            ring: c.avatarRing);
      } else if (key.startsWith('group-')) {
        final id = key.substring(6);
        Group? g;
        for (final x in app.groups) {
          if (x.id == id) g = x;
        }
        inner = g == null
            ? NymSvgIcon(groupChatGlyphSvg, size: 18, color: c.primary)
            : GroupSidebarAvatar(
                group: g, selfPubkey: app.selfPubkey, users: app.users);
      } else {
        inner = NymSvgIcon(
            channelGlyphSvg(
                geohash:
                    isValidGeohash(key.replaceFirst(RegExp(r'^#+'), ''))),
            size: 18,
            color: c.primary);
      }
      return Align(
          alignment: Alignment.centerLeft,
          child: KeyedSubtree(key: ValueKey('searchConv-$key'), child: inner));
    }

    Widget row(_Row r, Widget child) {
      final i = rows.length;
      rows.add(r);
      final selected = i == _active;
      final remove = r.remove;
      return Semantics(
        key: _keys.putIfAbsent(r.id, GlobalKey.new),
        button: true,
        selected: selected,
        label: r.label,
        excludeSemantics: true,
        customSemanticsActions: remove == null
            ? null
            : {CustomSemanticsAction(label: _h('removeShort')): remove},
        child: Material(
          color: selected ? c.primaryA(0.12) : Colors.transparent,
          borderRadius: NymRadius.rxs,
          child: InkWell(
            key: ValueKey('searchRow-${r.id}'),
            borderRadius: NymRadius.rxs,
            onTap: r.activate,
            child: ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 44),
              child: Padding(
                padding: remove == null
                    ? const EdgeInsets.symmetric(horizontal: 8, vertical: 8)
                    : const EdgeInsets.symmetric(horizontal: 8),
                child: child,
              ),
            ),
          ),
        ),
      );
    }

    final history = ref.watch(searchHistoryProvider);
    final historyOf = ref.read(searchHistoryProvider.notifier);
    final recent = !historyOf.remember || !historyOf.loaded
        ? const <SearchHistoryEntry>[]
        : q.isEmpty
            ? recentSearches(history)
            : suggestSearches(history, _query);

    Widget recentRow(SearchHistoryEntry e) {
      final key = foldSearchText(e.q);
      return row(
        _Row('recent-$key', _h('recentRow', {'q': e.q}), () => _runRecent(e.q),
            remove: () => _removeRecent(e.q), history: true),
        Row(children: [
          SizedBox(
            width: 36,
            child: Align(
                alignment: Alignment.centerLeft,
                child: Icon(Icons.history, size: 18, color: c.textDim)),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: _Highlighted(
              text: e.q,
              tokens: q.isEmpty ? const [] : [q.text],
              style: TextStyle(color: c.text, fontSize: nameSize),
              hit: TextStyle(
                  color: c.primary,
                  fontWeight: FontWeight.w700,
                  backgroundColor: c.primaryA(0.18)),
            ),
          ),
          IconButton(
            key: ValueKey('searchHistoryRemove-$key'),
            tooltip: _h('remove', {'q': e.q}),
            constraints: const BoxConstraints(minWidth: 44, minHeight: 44),
            padding: EdgeInsets.zero,
            style: const ButtonStyle(
                tapTargetSize: MaterialTapTargetSize.shrinkWrap),
            onPressed: () => _removeRecent(e.q),
            icon: Icon(Icons.close, size: 16, color: c.textDim),
          ),
        ]),
      );
    }

    if (recent.isNotEmpty) {
      children.add(header(_h('recent'), null));
      for (final e in recent) {
        children.add(recentRow(e));
      }
      if (q.isEmpty) {
        children.add(row(
          _Row('clearHistory', _h('clearAll'), _clearRecent, history: true),
          Center(
            child: Text(_h('clearAll'),
                key: const ValueKey('searchHistoryClear'),
                style: TextStyle(color: c.primary, fontSize: 14)),
          ),
        ));
        children.add(Padding(
          key: const ValueKey('searchRecentFoot'),
          padding: const EdgeInsets.fromLTRB(8, 16, 8, 0),
          child: Text(_s('emptyHint'),
              textAlign: TextAlign.center,
              style: TextStyle(color: c.textDim, fontSize: 12)),
        ));
      }
    }

    if (!q.isEmpty) {
      if (result.channels.total > 0 || result.join != null) {
        children.add(header(_s('channels'), result.channels.total));
        for (final it in result.channels.items) {
          final label = it.kind == 'group' ? it.name : channelHashLabel(it.name);
          final sub = it.kind == 'group'
              ? _s('group')
              : it.joined
                  ? _s('joined')
                  : _s('notJoined');
          children.add(row(
            _Row('channel-${it.kind}-${it.key}', '$label, $sub',
                () => _openChannel(it)),
            Row(children: [
              SizedBox(
                width: 36,
                child: conv(it.kind == 'group' ? 'group-${it.key}' : '#${it.key}'),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: _Highlighted(
                  text: label,
                  tokens: q.nameTokens,
                  style: TextStyle(color: c.text, fontSize: nameSize),
                  hit: TextStyle(
                      color: c.primary,
                      fontWeight: FontWeight.w700,
                      backgroundColor: c.primaryA(0.18)),
                ),
              ),
              Text(sub, style: TextStyle(color: c.textDim, fontSize: 11)),
            ]),
          ));
        }
        if (result.channels.total > result.channels.items.length) {
          children.add(more(
              'channels',
              result.channels.items.length,
              result.channels.total,
              _limits.copyWith(
                  channels:
                      _limits.channels + UnifiedSearchConfig.steps.channels)));
        }
        final j = result.join;
        if (j != null) {
          final label = j.geohash
              ? _s('joinGeohash', {'name': j.key})
              : _s('joinChannel', {'name': j.key});
          final place = j.geohash
              ? ref.read(geohashPlaceCacheProvider).nameFor(j.key) ??
                  geohashLocationLabel(j.key)
              : '';
          children.add(row(
            _Row('join-${j.key}', place.isEmpty ? label : '$label, $place',
                () => _join(j)),
            Row(children: [
              SizedBox(
                width: 28,
                child: Icon(Icons.add, size: 18, color: c.primary),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(label,
                    style: TextStyle(color: c.primary, fontSize: nameSize)),
              ),
              if (place.isNotEmpty) ...[
                const SizedBox(width: 8),
                Flexible(
                  child: Text(place,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: c.textDim, fontSize: 11)),
                ),
              ],
            ]),
          ));
        }
      }
      if (result.nyms.total > 0) {
        children.add(header(_s('nyms'), result.nyms.total));
        for (final it in result.nyms.items) {
          final suffix = getPubkeySuffix(it.pubkey);
          final label = '${it.nym}#$suffix';
          children.add(row(
            _Row('nym-${it.pubkey}',
                it.friend ? '$label, ${_s('friend')}' : label,
                () => _openNym(it)),
            Row(children: [
              SizedBox(
                width: 36,
                child: Center(
                    child: NymAvatar(
                        seed: it.pubkey,
                        size: 20,
                        imageUrl: app.users[it.pubkey]?.profile?.picture,
                        ring: c.avatarRing)),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: _NymName(
                  base: it.nym,
                  pubkey: it.pubkey,
                  tokens: q.nameTokens,
                  style: TextStyle(color: c.text, fontSize: nameSize),
                  hit: TextStyle(
                      color: c.primary,
                      fontWeight: FontWeight.w700,
                      backgroundColor: c.primaryA(0.18)),
                ),
              ),
              if (it.friend)
                Text(_s('friend'),
                    style: TextStyle(color: c.textDim, fontSize: 11)),
            ]),
          ));
        }
        if (result.nyms.total > result.nyms.items.length) {
          children.add(more(
              'nyms',
              result.nyms.items.length,
              result.nyms.total,
              _limits.copyWith(
                  nyms: _limits.nyms + UnifiedSearchConfig.steps.nyms)));
        }
      }
      if (result.messages.total > 0) {
        children.add(header(_s('messages'), result.messages.total));
        for (final it in result.messages.items) {
          final m = it.ref as Message;
          final sender = chatDisplayNym(app, m.pubkey, m.author);
          final senderBase = stripPubkeySuffix(sender);
          final info = chatInfoFor(app, it.key, from: m);
          final chat = info['t'] == 'dm'
              ? _s('dm', {'name': info['n']})
              : '${info['n']}';
          final when = formatFullTimestamp(
              DateTime.fromMillisecondsSinceEpoch(m.timestamp),
              settings.timeFormat,
              settings.dateFormat);
          final snip = searchSnippet(it.text, q.tokens);
          children.add(row(
            _Row('message-${it.key}-${it.id}',
                '$sender, $chat, $when: ${snip.text}', () => _openMessage(it)),
            Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              glyph(it.key),
              const SizedBox(width: 16),
              Expanded(child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(children: [
                  if (m.pubkey.isNotEmpty) ...[
                    NymAvatar(
                        seed: m.pubkey,
                        size: 16,
                        imageUrl: app.users[m.pubkey]?.profile?.picture,
                        ring: c.avatarRing),
                    const SizedBox(width: 6),
                  ],
                  Flexible(
                    child: _NymName(
                        base: senderBase,
                        pubkey: m.pubkey,
                        tokens: const [],
                        style: TextStyle(
                            color: c.secondary,
                            fontSize: metaSize,
                            fontWeight: FontWeight.w600),
                        hit: const TextStyle()),
                  ),
                  Text('  ·  ',
                      style: TextStyle(color: c.textDim, fontSize: metaSize)),
                  Flexible(
                    child: NymFitText(chat,
                        style: TextStyle(color: c.textDim, fontSize: metaSize),
                        span: (l) => nymTextSpan(context, l,
                            style: TextStyle(
                                color: c.textDim, fontSize: metaSize))),
                  ),
                  const SizedBox(width: 8),
                  Flexible(
                    child: Text(when,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: c.textDim, fontSize: 11)),
                  ),
                ]),
                const SizedBox(height: 3),
                _Highlighted(
                  text: snip.text,
                  ranges: snip.ranges,
                  dim: mentionSuffixRanges(snip.text),
                  maxLines: 3,
                  style: TextStyle(
                      color: c.text,
                      fontSize: settings.textSize - 2.0,
                      height: 1.3),
                  hit: TextStyle(
                      color: c.primary,
                      fontWeight: FontWeight.w700,
                      backgroundColor: c.primaryA(0.18)),
                ),
              ],
            )),
            ]),
          ));
        }
        if (result.messages.total > result.messages.items.length) {
          children.add(more(
              'messages',
              result.messages.items.length,
              result.messages.total,
              _limits.copyWith(
                  messages:
                      _limits.messages + UnifiedSearchConfig.steps.messages)));
        }
      }
    }
    _rows = rows;
    final live = {for (final r in rows) r.id};
    _keys.removeWhere((id, _) => !live.contains(id));
    if (_active >= rows.length) _active = rows.isEmpty ? -1 : rows.length - 1;

    final total =
        result.channels.total + result.nyms.total + result.messages.total;
    Widget list(Key key, List<Widget> items) => ListView(
          key: key,
          controller: _scroll,
          padding: const EdgeInsets.fromLTRB(8, 0, 8, 16),
          children: items,
        );
    Widget body;
    if (q.isEmpty) {
      body = recent.isNotEmpty
          ? list(const ValueKey('searchRecentList'), children)
          : _State(
              key: const ValueKey('searchEmptyState'),
              icon: NymIcons.search,
              title: _s('empty'),
              hint: _s('emptyHint'),
            );
    } else if (result.isEmpty) {
      final none = _State(
        key: const ValueKey('searchNoResults'),
        icon: NymIcons.search,
        title: _s('noResults', {'q': _query.trim()}),
        hint: q.text.length < UnifiedSearchConfig.minMessageChars
            ? _s('shortMessages')
            : null,
      );
      body = recent.isEmpty
          ? none
          : list(const ValueKey('searchResults'), [...children, none]);
    } else {
      body = list(const ValueKey('searchResults'), children);
    }

    final scopeKey = widget.scope ?? '';
    final scopeName = scopeKey.isEmpty ? '' : '${chatInfoFor(app, scopeKey)['n']}';
    final panel = Column(
      mainAxisSize: MainAxisSize.max,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 4, 6, 6),
          child: Row(children: [
            Expanded(
              child: Focus(
                onKeyEvent: _onKey,
                child: TextField(
                  key: const ValueKey('unifiedSearchInput'),
                  controller: _input,
                  focusNode: _focus,
                  autofocus: true,
                  textInputAction: TextInputAction.search,
                  onChanged: _onChanged,
                  onSubmitted: (_) => _submit(),
                  style: TextStyle(color: c.text, fontSize: 15),
                  decoration: NymField.decoration(c,
                    hint: _input.text.isEmpty ? _s('placeholder') : null,
                    prefixIcon: Padding(
                      padding: const EdgeInsets.all(12),
                      child: NymSvgIcon(NymIcons.search,
                          size: 16, color: NymField.icon(c)),
                    ),
                    suffixIcon: _input.text.isEmpty && !widget.showViewed
                        ? null
                        : Row(mainAxisSize: MainAxisSize.min, children: [
                            if (_input.text.isNotEmpty)
                              IconButton(
                                tooltip: tr('Clear'),
                                onPressed: _clear,
                                icon: Icon(Icons.close,
                                    size: 16, color: NymField.icon(c)),
                              ),
                            if (widget.showViewed) ...[
                              const _FieldDivider(),
                              _ViewedChatsButton(
                                  key: const ValueKey('searchPanelViewed'),
                                  onTap: () =>
                                      Navigator.of(context).pop(true)),
                            ],
                          ])),
                ),
              ),
            ),
            DuoRailSwap.close(
              onTap: () => Navigator.of(context).maybePop(),
              child: IconButton(
                key: const ValueKey('unifiedSearchClose'),
                tooltip: _s('close'),
                constraints: const BoxConstraints(minWidth: 44, minHeight: 44),
                onPressed: () => Navigator.of(context).maybePop(),
                icon: Icon(Icons.close, size: 20, color: c.textDim),
              ),
            ),
          ]),
        ),
        if (scopeKey.isNotEmpty)
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 0, 12, 4),
            child: Wrap(spacing: 8, children: [
              ChoiceChip(
                key: const ValueKey('searchScopeAll'),
                label: Text(_s('scopeAll')),
                selected: !_scoped,
                onSelected: (_) => setState(() {
                  _scoped = false;
                  _active = -1;
                }),
              ),
              ChoiceChip(
                key: const ValueKey('searchScopeChat'),
                label: Text(_s('scopeChat', {'chat': scopeName})),
                selected: _scoped,
                onSelected: (_) => setState(() {
                  _scoped = true;
                  _active = -1;
                }),
              ),
            ]),
          ),
        if (_notice != null)
          Semantics(
            key: const ValueKey('searchHistoryNotice'),
            container: true,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: Text(_notice!,
                  style: TextStyle(color: c.textDim, fontSize: 11)),
            ),
          ),
        if (!q.isEmpty && !result.isEmpty)
          Semantics(
            liveRegion: true,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: Text(_s('resultCount', {'n': total}),
                  key: const ValueKey('searchCount'),
                  style: TextStyle(color: c.textDim, fontSize: 11)),
            ),
          ),
        Expanded(child: body),
      ],
    );

    return nymSheetOr(
      context,
      panel,
      (body) {
        final size = MediaQuery.sizeOf(context);
        return Center(
          child: Material(
            color: Colors.transparent,
            child: Container(
              width: size.width * 0.92,
              height: size.height * 0.8,
              constraints: const BoxConstraints(maxWidth: 640),
              padding: const EdgeInsets.only(top: 12),
              decoration: BoxDecoration(
                color: c.bgSecondary,
                borderRadius: NymRadius.rxl,
                border: Border.all(color: c.glassBorder),
              ),
              clipBehavior: Clip.antiAlias,
              child: body,
            ),
          ),
        );
      },
    );
  }
}

class _State extends StatelessWidget {
  const _State({super.key, required this.icon, required this.title, this.hint});

  final String icon;
  final String title;
  final String? hint;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            NymSvgIcon(icon, size: 36, color: c.textDim),
            const SizedBox(height: 12),
            Text(title,
                textAlign: TextAlign.center,
                style: TextStyle(color: c.text, fontSize: 15)),
            if (hint != null) ...[
              const SizedBox(height: 6),
              Text(hint!,
                  textAlign: TextAlign.center,
                  style: TextStyle(color: c.textDim, fontSize: 12)),
            ],
          ],
        ),
      ),
    );
  }
}

class _Highlighted extends StatelessWidget {
  const _Highlighted({
    required this.text,
    required this.style,
    required this.hit,
    this.tokens,
    this.ranges,
    this.dim = const [],
    this.maxLines = 1,
  });

  final String text;
  final List<String>? tokens;
  final List<List<int>>? ranges;
  final List<List<int>> dim;
  final TextStyle style;
  final TextStyle hit;
  final int maxLines;

  @override
  Widget build(BuildContext context) {
    final rs = ranges ?? searchHighlight(text, tokens ?? const []);
    final cuts = <int>{0, text.length};
    for (final r in [...rs, ...dim]) {
      cuts
        ..add(r[0].clamp(0, text.length))
        ..add(r[1].clamp(0, text.length));
    }
    final at = cuts.toList()..sort();
    bool inside(List<List<int>> list, int a, int b) =>
        list.any((r) => r[0] <= a && b <= r[1]);
    final spans = <TextSpan>[];
    for (var i = 0; i + 1 < at.length; i++) {
      final a = at[i], b = at[i + 1];
      if (b <= a) continue;
      final h = inside(rs, a, b);
      final d = inside(dim, a, b);
      final TextStyle? st = d
          ? nymSuffixStyle(h ? style.merge(hit) : style,
              contrast: context.highContrast)
          : (h ? hit : null);
      spans.add(TextSpan(text: text.substring(a, b), style: st));
    }
    return Text.rich(
      TextSpan(style: style, children: spans),
      maxLines: maxLines,
      overflow: TextOverflow.ellipsis,
    );
  }
}

class UnifiedSearchButton extends StatefulWidget {
  const UnifiedSearchButton(
      {super.key, required this.onTap, required this.onViewed});

  final VoidCallback onTap;
  final VoidCallback onViewed;

  @override
  State<UnifiedSearchButton> createState() => _UnifiedSearchButtonState();
}

class _UnifiedSearchButtonState extends State<UnifiedSearchButton> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final label = _s('placeholder');
    return ValueListenableBuilder<bool>(
      valueListenable: UnifiedSearchPanel.openListenable,
      builder: (context, open, child) =>
          open ? const SizedBox(height: 58) : child!,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 10, 12, 4),
        child: Container(
          key: const ValueKey('unifiedSearchBar'),
          decoration: BoxDecoration(
            color: NymField.fill(c),
            borderRadius: NymRadius.rsm,
            border: Border.all(
                color: _hover ? c.primaryA(0.4) : NymField.border(c)),
          ),
          child: Row(children: [
          Expanded(
            child: NymTooltip(
              richMessage:
                  keycapTooltip(context, label, shortcutKeyLabel('search')),
              excludeFromSemantics: true,
              child: Semantics(
                button: true,
                label: label,
                excludeSemantics: true,
                child: MouseRegion(
                  cursor: SystemMouseCursors.click,
                  onEnter: (_) => setState(() => _hover = true),
                  onExit: (_) => setState(() => _hover = false),
                  child: GestureDetector(
                    key: const ValueKey('unifiedSearchOpen'),
                    behavior: HitTestBehavior.opaque,
                    onTap: widget.onTap,
                    child: Container(
                      constraints: const BoxConstraints(minHeight: 44),
                      padding: const EdgeInsets.symmetric(horizontal: 12),
                      child: Row(children: [
                        NymSvgIcon(NymIcons.search,
                            size: 15, color: NymField.icon(c)),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Text(label,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                  color: NymField.placeholder(c),
                                  fontSize: 13)),
                        ),
                      ]),
                    ),
                  ),
                ),
              ),
            ),
          ),
          const _FieldDivider(),
          _ViewedChatsButton(onTap: widget.onViewed),
        ])),
      ),
    );
  }
}

class _FieldDivider extends StatelessWidget {
  const _FieldDivider();

  @override
  Widget build(BuildContext context) => Container(
      width: 1, height: 22, color: context.nym.glassBorder);
}

class _ViewedChatsButton extends StatefulWidget {
  const _ViewedChatsButton({super.key, required this.onTap});

  final VoidCallback onTap;

  @override
  State<_ViewedChatsButton> createState() => _ViewedChatsButtonState();
}

class _ViewedChatsButtonState extends State<_ViewedChatsButton> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final label = tr(kViewedChatsStrings['title']!);
    return NymTooltip(
      message: label,
      excludeFromSemantics: true,
      child: Semantics(
        button: true,
        label: label,
        excludeSemantics: true,
        child: MouseRegion(
          cursor: SystemMouseCursors.click,
          onEnter: (_) => setState(() => _hover = true),
          onExit: (_) => setState(() => _hover = false),
          child: GestureDetector(
            key: const ValueKey('viewedChatsOpen'),
            behavior: HitTestBehavior.opaque,
            onTap: widget.onTap,
            child: SizedBox(
              width: 44,
              height: 44,
              child: Center(
                child: NymSvgIcon(NymIcons.clock,
                    size: 18, color: _hover ? c.primary : c.textDim),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _NymName extends StatelessWidget {
  const _NymName({
    required this.base,
    required this.pubkey,
    required this.tokens,
    required this.style,
    required this.hit,
  });

  final String base;
  final String pubkey;
  final List<String> tokens;
  final TextStyle style;
  final TextStyle hit;

  @override
  Widget build(BuildContext context) {
    final suffix = '#${getPubkeySuffix(pubkey)}';
    final label = '$base$suffix';
    final rs = searchHighlight(label, tokens);
    final suffixStyle = nymSuffixStyle(style, contrast: context.highContrast);
    List<InlineSpan> part(int from, int to) {
      final out = <InlineSpan>[];
      var at = from;
      for (final r in rs) {
        final a = r[0] < from ? from : r[0];
        final b = r[1] > to ? to : r[1];
        if (b <= a) continue;
        if (a > at) out.add(TextSpan(text: label.substring(at, a)));
        out.add(TextSpan(text: label.substring(a, b), style: hit));
        at = b;
      }
      if (at < to) out.add(TextSpan(text: label.substring(at, to)));
      return out;
    }

    final tail = part(base.length, label.length);
    return Text.rich(
      TextSpan(style: style, children: [
        ...part(0, base.length),
        tail.length == 1 && tail.single is TextSpan && (tail.single as TextSpan).style == null
            ? TextSpan(text: suffix, style: suffixStyle)
            : TextSpan(style: suffixStyle, children: tail),
      ]),
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
    );
  }
}
