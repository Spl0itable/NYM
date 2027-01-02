import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:scrollable_positioned_list/scrollable_positioned_list.dart';

import '../../core/theme/nym_colors.dart';
import '../../core/utils/nym_utils.dart';
import '../../core/theme/nym_metrics.dart';
import '../../features/channels/channel_share.dart';
import '../../features/chat_nav/chat_nav.dart';
import '../../features/layout/info_dock.dart';
import '../../features/chat_nav/chat_nav_ui.dart';
import '../../features/day_separators/day_labels.dart';
import '../../features/day_separators/day_separator.dart';
import '../../features/globe/geohash_explorer.dart';
import '../../features/i18n/i18n.dart';
import '../../features/layout/pointer_input.dart';
import '../../features/messages/message_announcer.dart';
import '../../features/polls/poll_card.dart';
import '../../features/reactions/reaction_picker.dart';
import '../../features/shortcuts/shortcuts.dart';
import '../../models/channel.dart';
import '../../models/message.dart';
import '../../models/settings.dart';
import '../../models/poll.dart';
import '../../features/mesh/mesh_diagnostics.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../../state/settings_provider.dart';
import '../common/keyboard_dismiss.dart';
import '../common/focus_rebuild_boundary.dart';
import '../common/nym_tooltip.dart';
import '../nym_icons.dart';
import 'list_anchor.dart';
import 'message_row.dart';
import 'message_selection.dart';
import 'message_skeleton.dart';
import 'typing_indicator.dart';

/// Jump-to-message handle for a message list, wrapping [ItemScrollController] and a live id-to-index map.
class MessageListScroller {
  ItemScrollController? _controller;

  Map<String, int> _indexById = const {};

  /// Held by message id, since indexes move as messages arrive, so leaving a thread restores the old position.
  ({String id, double alignment})? _anchor;

  int _newest = 0;

  double Function()? _newestAlignment;

  double Function()? _shown;

  void bind(ItemScrollController controller, Map<String, int> indexById,
      {int newest = 0,
      double Function()? newestAlignment,
      double Function()? shown}) {
    _controller = controller;
    _indexById = indexById;
    _newest = newest;
    _newestAlignment = newestAlignment;
    _shown = shown;
  }

  void rememberAnchor(String messageId, double alignment) {
    _anchor = (id: messageId, alignment: alignment);
  }

  /// Consumed as read: a restore happens once, on the remount the thread caused.
  ({int index, double alignment})? takeAnchor() {
    final anchor = _anchor;
    _anchor = null;
    if (anchor == null) return null;
    final index = _indexById[anchor.id];
    if (index == null) return null;
    return (index: index, alignment: anchor.alignment);
  }

  /// A view switch is not a thread round trip, so the remembered anchor is stale.
  void forgetAnchor() => _anchor = null;

  bool canScrollTo(String messageId) =>
      _indexById.containsKey(messageId) && (_controller?.isAttached ?? false);

  int _scrollCount = 0;
  int _inFlight = 0;
  int _readerJumps = 0;
  int _userMoves = 0;

  void userMoved() => _userMoves++;

  int get scrollCount => _scrollCount;

  int get readerJumps => _readerJumps;

  bool get animating => _inFlight > 0;

  Future<void> animateTo({
    required int index,
    double alignment = 0,
    Duration duration = NymMotion.transition,
    Curve curve = NymMotion.curve,
    bool reader = true,
  }) {
    final controller = _controller;
    if (controller == null || !controller.isAttached) return Future.value();
    if (reader) _readerJumps++;
    alignment *= _shown?.call() ?? 1;
    String? target;
    if (index < _newest) {
      index = _newest;
      alignment += _newestAlignment?.call() ?? 0;
    } else if (index > _newest) {
      target = _idAt(index);
    }
    _scrollCount++;
    _inFlight++;
    final moves = _userMoves;
    final at = index;
    final align = alignment;
    return controller
        .scrollTo(
            index: index,
            alignment: alignment,
            duration: duration,
            curve: curve)
        .whenComplete(() {
      _inFlight--;
      final now = target == null ? null : _indexById[target];
      final c = _controller;
      if (now == null ||
          now == at ||
          _inFlight > 0 ||
          moves != _userMoves ||
          c == null ||
          !c.isAttached) {
        return;
      }
      _scrollCount++;
      c.jumpTo(index: now, alignment: align);
    });
  }

  String? _idAt(int index) {
    for (final e in _indexById.entries) {
      if (e.value == index) return e.key;
    }
    return null;
  }

  /// Scrolls [messageId] near center; returns false when it isn't loaded or the list isn't attached.
  bool scrollToMessage(String messageId) {
    final index = _indexById[messageId];
    final controller = _controller;
    if (index == null || controller == null || !controller.isAttached) {
      return false;
    }
    animateTo(
      index: index,
      // About 0.4 lands the message a little above center, like `scrollIntoView({block:'center'})`.
      alignment: 0.4,
      duration: const Duration(milliseconds: 300),
      curve: Curves.easeInOut,
    );
    return true;
  }
}

/// Scroller per conversation `storageKey`, so a quote tap jumps the list (or deck column) it lives in.
final messageListScrollerProvider =
    Provider.family<MessageListScroller, String>(
        (ref, storageKey) => MessageListScroller());

/// The reversed, lazily built message list; bubble mode groups same-author messages within 5 minutes.
class MessagesList extends ConsumerStatefulWidget {
  const MessagesList({super.key});

  @override
  ConsumerState<MessagesList> createState() => _MessagesListState();
}

class _MessagesListState extends ConsumerState<MessagesList> {
  static const int _groupWindowSec = 300;

  final ItemScrollController _itemScrollController = ItemScrollController();
  final ScrollOffsetController _offsetController = ScrollOffsetController();
  final List<ScrollableState> _scrollables = [];

  /// Reports visible positions for the scroll-to-bottom FAB; index 0 is the newest message.
  final ItemPositionsListener _positionsListener =
      ItemPositionsListener.create();

  final ValueNotifier<bool> _scrollButton = ValueNotifier(false);
  bool _far = false;

  late final MessageAnnouncer _announcer = MessageAnnouncer(speak: _speak);

  void _speak(String text) {
    if (!mounted) return;
    final view = View.maybeOf(context);
    if (view == null) return;
    SemanticsService.sendAnnouncement(
      view,
      text,
      Directionality.maybeOf(context) ?? TextDirection.ltr,
    );
  }

  final _TypingBand _band = _TypingBand();
  late final _BandPositions _shown = _BandPositions(_positionsListener, _band);
  bool _bandQueued = false;

  late final ChatNavListBinding _nav =
      ChatNavListBinding(ref, _shown, inset: _bottomInset)
        ..readerAway = (() => _reader.away);
  String? _navBreak;

  /// Taken once from the scroller on the first build after a thread handed the list back.
  ({int index, double alignment})? _restore;
  bool _restoreDone = false;

  /// Converts normalized [ItemPosition] edges into pixel distances.
  double _viewportHeight = 0;

  /// Unit widgets reused verbatim when inputs are unchanged (by identity), so list rebuilds skip their subtrees.
  final Map<Key, _CachedUnitWidget> _unitWidgetCache = {};
  final Map<String, bool> _mediaUnits = {};

  String? _unitCacheViewKey;

  final AnchoredUnits _anchors = AnchoredUnits();
  late final ListAnchorKeeper _keeper =
      ListAnchorKeeper(controller: _itemScrollController, units: _anchors);
  final ReaderAway _reader = ReaderAway();
  late final HoldCatchUp _catchUp;
  final OwnSend _own = OwnSend();
  final OwnPollSend _ownPolls = OwnPollSend();
  Map<int, String> _unitByIndex = const {};
  _UnitsBuild? _units;
  int _seenScrolls = 0;
  bool _listBuilt = false;
  final DayFloatController _dayFloat = DayFloatController();
  final GlobalKey _floatHost = GlobalKey();
  final DayFloatCover _navDivider = DayFloatCover();

  bool _sameEntries(List<MessageGroupEntry> a, List<MessageGroupEntry> b) {
    if (a.length != b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (!identical(a[i].message, b[i].message) ||
          !identical(a[i].reactions, b[i].reactions) ||
          a[i].mentioned != b[i].mentioned) {
        return false;
      }
    }
    return true;
  }

  bool _sameUnits(_UnitsBuild a, _UnitsBuild b) {
    if (a.useBubbles != b.useBubbles ||
        a.breakBefore != b.breakBefore ||
        a.units.length != b.units.length) {
      return false;
    }
    for (var i = 0; i < a.units.length; i++) {
      final x = a.units[i];
      final y = b.units[i];
      if (x is _GroupUnit && y is _GroupUnit) {
        if (!_sameEntries(x.entries, y.entries)) return false;
      } else if (x is _PollUnit && y is _PollUnit) {
        if (!identical(x.poll, y.poll)) return false;
      } else {
        return false;
      }
    }
    return true;
  }

  bool _navScrolling = false;
  Duration? _navAt;

  void _navTick() {
    final now = SchedulerBinding.instance.currentSystemFrameTimeStamp;
    final last = _navAt;
    if (_navScrolling &&
        last != null &&
        now >= last &&
        now - last < const Duration(milliseconds: 100)) {
      return;
    }
    _navAt = now;
    _nav.update();
  }

  @override
  void initState() {
    super.initState();
    _catchUp = HoldCatchUp(
        reader: _reader, atBottom: () => !_far, toBottom: _scrollToBottom);
    _shown.itemPositions.addListener(_onPositionsChanged);
    _band.onMove = _bandMoved;
    FocusManager.instance.addEarlyKeyEventHandler(_onEarlyKey);
  }

  double get _shownHeight =>
      math.max(0.0, _viewportHeight - _band.height).toDouble();

  void _bandMoved(double delta) {
    var moved = false;
    for (final s in _scrollables) {
      if (!s.mounted) continue;
      final p = s.position;
      if (!p.hasPixels || !p.hasContentDimensions) continue;
      if (p.pixels - p.minScrollExtent <= 1) continue;
      p.correctBy(delta);
      _viewportOf(s)?.markNeedsLayout();
      moved = true;
    }
    if (moved) _shown.drift(delta);
    if (_bandQueued) return;
    _bandQueued = true;
    SchedulerBinding.instance.addPostFrameCallback((_) {
      _bandQueued = false;
      if (!mounted) return;
      _nav.viewport = _shownHeight;
      _shown.refresh();
    });
  }

  static RenderViewportBase? _viewportOf(ScrollableState s) {
    RenderViewportBase? found;
    void visit(RenderObject r) {
      if (found != null) return;
      if (r is RenderViewportBase) {
        found = r;
        return;
      }
      r.visitChildren(visit);
    }

    final root = s.context.findRenderObject();
    if (root != null) visit(root);
    return found;
  }

  /// Ensures the id-to-index map used to save an anchor belongs to the anchor's view.
  String _viewKey = '';

  Map<int, String> _idByIndex = const {};

  @override
  void deactivate() {
    _saveAnchorIfThreadTookOver();
    super.deactivate();
  }

  @override
  void dispose() {
    _catchUp.dispose();
    _shown.itemPositions.removeListener(_onPositionsChanged);
    _band.onMove = null;
    _shown.dispose();
    FocusManager.instance.removeEarlyKeyEventHandler(_onEarlyKey);
    _announcer.dispose();
    _nav.dispose();
    _dayFloat.dispose();
    _scrollButton.dispose();
    super.dispose();
  }

  /// Only a thread replacing this list saves an anchor; other unmounts do not.
  void _saveAnchorIfThreadTookOver() {
    try {
      final thread = ref.read(activeThreadProvider);
      final scroller = ref.read(messageListScrollerProvider(_viewKey));
      if (thread == null || _viewKey.isEmpty) {
        scroller.forgetAnchor();
        return;
      }
      final positions = _shown.real;
      if (positions.isEmpty) return;
      // The item nearest the viewport bottom (leading edge in a reversed list) is what gets restored.
      ItemPosition? nearest;
      for (final p in positions) {
        if (!_idByIndex.containsKey(p.index)) continue;
        if (nearest == null || p.itemLeadingEdge < nearest.itemLeadingEdge) {
          nearest = p;
        }
      }
      final id = nearest == null ? null : _idByIndex[nearest.index];
      if (id == null) return;
      // Already at the newest message: nothing to restore, and pinning would fight the autoscroll.
      if (nearest!.index == (_units?.offset ?? 0) &&
          nearest.itemLeadingEdge >= -0.01) {
        return;
      }
      final unit = _unitByIndex[nearest.index];
      var alignment = (unit == null ? null : _anchors.edgeOf(unit)) ??
          nearest.itemLeadingEdge;
      if (nearest.index == 0 && _viewportHeight > 0) {
        alignment -= _bottomInset / _viewportHeight;
      }
      scroller.rememberAnchor(id, alignment);
    } catch (_) {}
  }

  static const double _bottomInset = 16;

  late final BottomFollow _follow = BottomFollow()
    ..anchor = (() => _anchors.anchor ?? 0);

  double _bottomAlignment(int index) => index == 0 || _viewportHeight <= 0
      ? 0
      : _bottomInset / _viewportHeight;

  bool _keepQueued = false;
  bool _ownPin = false;

  void _keepAnchor() {
    if (!mounted ||
        !_listBuilt ||
        !_itemScrollController.isAttached ||
        _viewportHeight <= 0) {
      return;
    }
    final app = ref.read(appStateProvider);
    if (app.view.storageKey != _viewKey) return;
    final scroller = ref.read(messageListScrollerProvider(_viewKey));
    _reader.sync(scroller.readerJumps);
    final ownMessage =
        _own.arrived(ref.read(messagesForCurrentViewProvider));
    final ownPoll = _ownPolls.arrived(
        ref.read(pollsForCurrentViewProvider), app.selfPubkey);
    if ((ownMessage || ownPoll) && !_ownPin) {
      _reader.reset();
      _ownPin = true;
      SchedulerBinding.instance.addPostFrameCallback((_) {
        _ownPin = false;
        if (!mounted || !_itemScrollController.isAttached) return;
        final newest = _units?.offset ?? 0;
        _keeper.reset(target: newest);
        _itemScrollController.jumpTo(
            index: newest, alignment: _bottomAlignment(newest));
      });
    }
    if (scroller.scrollCount != _seenScrolls) {
      _seenScrolls = scroller.scrollCount;
      _keeper.reset();
    }
    if (scroller.animating) return;
    final settings = ref.read(settingsProvider);
    final before = _units;
    final built = _unitsFor(
      ref.read(messagesForCurrentViewProvider),
      ref.read(pollsForCurrentViewProvider),
      ref.read(reactionsProvider),
      settings.useBubbles,
      '@${_baseNym(app.selfNym)}',
      _navBreak,
    );
    if (before != null &&
        !identical(before, built) &&
        _sameUnits(before, built)) {
      return;
    }
    final phase = SchedulerBinding.instance.schedulerPhase;
    if (_keeper.flinging &&
        (phase == SchedulerPhase.idle ||
            phase == SchedulerPhase.postFrameCallbacks)) {
      if (!_keepQueued) {
        _keepQueued = true;
        SchedulerBinding.instance.scheduleFrameCallback((_) {
          _keepQueued = false;
          _keepAnchor();
        });
      }
      return;
    }
    final positions = _shown.real;
    ItemPosition? newest;
    final newestIndex = before?.offset ?? 0;
    for (final p in positions) {
      if (p.index == newestIndex) {
        newest = p;
        break;
      }
    }
    final follow = !_reader.away &&
        newest != null &&
        _bottomInset - newest.itemLeadingEdge * _viewportHeight <= 150;
    final moved = before == null ||
        before.units.isEmpty ||
        built.indexByUnit[_unitIdOf(before.units.last)] != before.offset;
    if (follow && !moved) {
      _follow.armed = true;
      SchedulerBinding.instance.addPostFrameCallback((_) {
        _follow.armed = false;
      });
      return;
    }
    final oldUnits = _unitByIndex;
    _keeper.keep(
      positions: positions,
      unitAt: (index) => oldUnits[index],
      indexOf: (unit) => built.indexByUnit[unit],
      viewportHeight: _viewportHeight,
      bottomInset: _bottomInset,
      follow: follow,
      newestIndex: before?.offset ?? 0,
      newestTo: built.offset,
      newestUnitTo: built.units.isEmpty ? null : _unitIdOf(built.units.last),
      stable: before != null &&
          _holdsStill(before, built, _keeper.target, _shown.now),
    );
  }

  _UnitsBuild _unitsFor(
    List<Message> messages,
    List<Poll> polls,
    Map<String, List<MessageReaction>> reactions,
    bool useBubbles,
    String mentionToken, [
    String? breakBefore,
  ]) {
    final cached = _units;
    if (cached != null &&
        identical(cached.messages, messages) &&
        identical(cached.polls, polls) &&
        identical(cached.reactions, reactions) &&
        cached.useBubbles == useBubbles &&
        cached.mentionToken == mentionToken &&
        cached.breakBefore == breakBefore) {
      return cached;
    }

    // Mention flags never apply to self or PM/group rows, nor while the self nym is still unknown.
    final raw = <_ListEntry>[
      for (final m in messages)
        _MsgEntry(MessageGroupEntry(
          message: m,
          reactions: reactions[m.id] ?? const [],
          mentioned: mentionToken.length > 1 &&
              !m.isOwn &&
              !m.isPM &&
              m.content.contains(mentionToken),
        )),
      for (final p in polls) _PollEntry(p),
    ];
    final order = List<int>.generate(raw.length, (i) => i)
      ..sort((a, b) {
        final d = raw[a].createdAt.compareTo(raw[b].createdAt);
        return d != 0 ? d : a - b;
      });
    final merged = [for (final i in order) raw[i]];

    // Fold same-author bubble runs in merged order, so polls and system or `/me` rows break a run.
    final units = <_RenderUnit>[];
    for (final e in merged) {
      if (e is _PollEntry) {
        units.add(_PollUnit(e.poll));
        continue;
      }
      final entry = (e as _MsgEntry).entry;
      final last = units.isNotEmpty ? units.last : null;
      if (useBubbles &&
          last is _GroupUnit &&
          entry.message.id != breakBefore &&
          _groupsWith(last.entries.last.message, entry.message)) {
        last.entries.add(entry);
      } else {
        units.add(_GroupUnit([entry]));
      }
    }

    // A unit at forward position `f` has reversed index `units.length - 1 - f`; every message in a group maps to it.
    final indexById = <String, int>{};
    final indexByUnit = <String, int>{};
    final unitByIndex = <int, String>{};
    final atByIndex = <int, int>{};
    final dayStarts = <int>{};
    final offset = _slotOffset(cached, units);
    String? lastDay;
    for (var f = 0; f < units.length; f++) {
      final unit = units[f];
      final revIndex = offset + units.length - 1 - f;
      final firstAt = unit is _GroupUnit
          ? unit.entries.first.message.createdAt
          : (unit as _PollUnit).poll.createdAt;
      final lastAt = unit is _GroupUnit
          ? unit.entries.last.message.createdAt
          : firstAt;
      atByIndex[revIndex] = firstAt;
      final day = DayClock.instance.keyOf(firstAt);
      if (day != lastDay) dayStarts.add(revIndex);
      lastDay = DayClock.instance.keyOf(lastAt);
      if (unit is _GroupUnit) {
        for (final entry in unit.entries) {
          indexById[entry.message.id] = revIndex;
        }
      } else if (unit is _PollUnit) {
        indexById[unit.poll.id] = revIndex;
      }
      final unitId = _unitIdOf(unit);
      indexByUnit[unitId] = revIndex;
      unitByIndex[revIndex] = unitId;
    }
    return _units = _UnitsBuild(
      messages: messages,
      polls: polls,
      reactions: reactions,
      useBubbles: useBubbles,
      mentionToken: mentionToken,
      breakBefore: breakBefore,
      units: units,
      indexById: indexById,
      indexByUnit: indexByUnit,
      unitByIndex: unitByIndex,
      atByIndex: atByIndex,
      dayStarts: dayStarts,
      offset: offset,
    );
  }

  static const int _slotReserve = 64;

  int _slotOffset(_UnitsBuild? prev, List<_RenderUnit> units) {
    if (prev == null || prev.units.isEmpty || units.isEmpty) {
      return _slotReserve;
    }
    final newest = _unitIdOf(prev.units.last);
    for (var f = units.length - 1, k = 0;
        f >= 0 && k <= prev.offset;
        f--, k++) {
      if (_unitIdOf(units[f]) != newest) continue;
      return k > 0 && _split(prev.units.last, units[f])
          ? _slotReserve
          : prev.offset - k;
    }
    return _slotReserve;
  }

  bool _split(_RenderUnit was, _RenderUnit now) =>
      was is _GroupUnit &&
      now is _GroupUnit &&
      !now.entries.any((e) => e.message.id == was.entries.last.message.id);

  bool _sameSlot(_UnitsBuild a, _UnitsBuild b, int index) {
    if (a.dayStarts.contains(index) != b.dayStarts.contains(index)) {
      return false;
    }
    final x = a.unitAt(index);
    final y = b.unitAt(index);
    if (x == null || y == null) {
      return x == null &&
          y == null &&
          (index < a.offset) == (index < b.offset);
    }
    if (x is _GroupUnit && y is _GroupUnit) {
      return _sameEntries(x.entries, y.entries);
    }
    return x is _PollUnit && y is _PollUnit && identical(x.poll, y.poll);
  }

  bool _holdsStill(
      _UnitsBuild a, _UnitsBuild b, int? target, Iterable<ItemPosition> seen) {
    if (target == null ||
        a.useBubbles != b.useBubbles ||
        a.breakBefore != b.breakBefore ||
        a.units.isEmpty ||
        b.indexByUnit[_unitIdOf(a.units.last)] != a.offset) {
      return false;
    }
    var lo = -1;
    var hi = -1;
    for (final p in seen) {
      if (p.itemTrailingEdge <= 0 || p.itemLeadingEdge >= 1) continue;
      if (a.unitAt(p.index) == null) continue;
      if (lo < 0 || p.index < lo) lo = p.index;
      if (p.index > hi) hi = p.index;
    }
    if (lo < 0) return false;
    final to = target > hi ? target : hi;
    for (var i = target < lo ? target : lo; i <= to; i++) {
      if (!_sameSlot(a, b, i)) return false;
    }
    return true;
  }

  /// Offset 0 rests index 0's edge 16px inside the viewport.
  void _onPositionsChanged() {
    final positions = _shown.itemPositions.value;
    if (positions.isEmpty) return;
    _navTick();
    ItemPosition? newest;
    final newestIndex = _units?.offset ?? 0;
    for (final p in positions) {
      if (p.index == newestIndex) {
        newest = p;
        break;
      }
    }
    final bool far;
    final bool shouldShow;
    if (newest == null) {
      far = true;
      shouldShow = true;
    } else if (_viewportHeight <= 0) {
      far = false;
      shouldShow = false;
    } else {
      final distanceFromBottom = 16 - newest.itemLeadingEdge * _shownHeight;
      far = distanceFromBottom > 150;
      shouldShow = bottomShown(distanceFromBottom, _scrollButton.value);
    }
    _far = far;
    _scrollButton.value = shouldShow;
    _updateDayFloat(positions, !far);
  }

  void _updateDayFloat(Iterable<ItemPosition> positions, bool atBottom) {
    final built = _units;
    if (built == null) return;
    ItemPosition? top;
    for (final p in positions) {
      if (p.itemTrailingEdge <= 0 || p.itemLeadingEdge >= 1) continue;
      if (!built.atByIndex.containsKey(p.index)) continue;
      if (top == null || p.index > top.index) top = p;
    }
    _dayFloat.update(
      topCreatedAt: top == null ? null : built.atByIndex[top.index],
      inlineVisible: top != null &&
          built.dayStarts.contains(top.index) &&
          top.itemTrailingEdge <= 1.0,
      atBottom: atBottom,
      cover: _navDivider.measure(_floatHost, inset: ChatNavDivider.pad),
    );
  }

  void _scrollToBottom() {
    if (!_itemScrollController.isAttached) return;
    ref
        .read(messageListScrollerProvider(_viewKey))
        .animateTo(index: 0, alignment: 0);
  }

  KeyEventResult _onEarlyKey(KeyEvent e) {
    if (e is! KeyDownEvent && e is! KeyRepeatEvent) {
      return KeyEventResult.ignored;
    }
    final k = e.logicalKey;
    final page =
        k == LogicalKeyboardKey.pageUp || k == LogicalKeyboardKey.pageDown;
    final edge = k == LogicalKeyboardKey.home || k == LogicalKeyboardKey.end;
    if (!page && !edge) return KeyEventResult.ignored;
    final hk = HardwareKeyboard.instance;
    if (hk.isShiftPressed ||
        hk.isControlPressed ||
        hk.isMetaPressed ||
        hk.isAltPressed) {
      return KeyEventResult.ignored;
    }
    if (!mounted ||
        !_itemScrollController.isAttached ||
        !(ModalRoute.isCurrentOf(context) ?? true) ||
        !_listKeysApply(page)) {
      return KeyEventResult.ignored;
    }
    _scrollByKey(k);
    return KeyEventResult.handled;
  }

  bool _listKeysApply(bool page) {
    final focus = FocusManager.instance.primaryFocus;
    if (focus != null && identical(focus, ComposerShortcutHooks.focus)) {
      final text = ComposerShortcutHooks.text?.text ?? '';
      return text.isEmpty || (page && !text.contains('\n'));
    }
    final ctx = focus?.context;
    if (focus == null || ctx == null || focus is FocusScopeNode) return true;
    if (ctx.widget is EditableText ||
        ctx.findAncestorWidgetOfExactType<EditableText>() != null) {
      return false;
    }
    if (identical(ctx.findAncestorStateOfType<_MessagesListState>(), this)) {
      return true;
    }
    return Scrollable.maybeOf(ctx, axis: Axis.vertical) == null;
  }

  void _scrollByKey(LogicalKeyboardKey k) {
    if (k == LogicalKeyboardKey.home || k == LogicalKeyboardKey.end) {
      unawaited(_scrollToEdge(k == LogicalKeyboardKey.home));
      return;
    }
    final m = _livePosition;
    if (m == null) return;
    final step = (m.viewportDimension - _band.height) * 0.875;
    final target = (m.pixels + (k == LogicalKeyboardKey.pageUp ? step : -step))
        .clamp(m.minScrollExtent, m.maxScrollExtent)
        .toDouble();
    if ((target - m.pixels).abs() < 0.5) return;
    _reader.keyed();
    ref.read(messageListScrollerProvider(_viewKey)).userMoved();
    unawaited(_offsetController.animateScroll(
        offset: target - m.pixels,
        duration: const Duration(milliseconds: 160),
        curve: Curves.easeOut));
  }

  Future<void> _scrollToEdge(bool top) async {
    for (var i = 0; i < 8; i++) {
      final m = _livePosition;
      if (!mounted || m == null) return;
      final gap = (top ? m.maxScrollExtent : m.minScrollExtent) - m.pixels;
      if (gap.abs() < 0.5) return;
      _reader.keyed();
      ref.read(messageListScrollerProvider(_viewKey)).userMoved();
      await _offsetController.animateScroll(
          offset: gap,
          duration: Duration(milliseconds: i == 0 ? 200 : 60),
          curve: Curves.easeOut);
    }
  }

  bool _noteMetrics(ScrollMetricsNotification n) {
    if (n.depth == 0) _noteScrollable(n.context);
    return false;
  }

  void _noteScrollable(BuildContext? ctx) {
    final s = ctx == null ? null : Scrollable.maybeOf(ctx);
    if (s == null) return;
    _scrollables
      ..removeWhere((x) => identical(x, s) || !x.mounted)
      ..add(s);
  }

  @visibleForTesting
  List<ScrollableState> get debugScrollViews => List.unmodifiable(_scrollables);

  ScrollPosition? get _livePosition {
    _scrollables.removeWhere((s) => !s.mounted);
    for (final s in _scrollables.reversed) {
      final p = s.position;
      if (p.hasPixels && p.hasContentDimensions) return p;
    }
    return null;
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final settings = ref.watch(settingsProvider);
    // Watch only the rendered slices, not the whole AppState, which emits on every ambient change.
    final view = ref.watch(appStateProvider.select((s) => s.view));
    final selfNym = ref.watch(appStateProvider.select((s) => s.selfNym));
    final historyMissing =
        ref.watch(appStateProvider.select((s) => s.channelHistoryMissing));
    final messages = ref.watch(messagesForCurrentViewProvider);
    _own.prime(messages);
    final reactions = ref.watch(reactionsProvider);
    final polls = ref.watch(pollsForCurrentViewProvider);
    _ownPolls.prime(polls);
    ref.listen(messagesForCurrentViewProvider, (_, _) => _keepAnchor());
    ref.listen(
      messagesForCurrentViewProvider,
      (prev, next) => _announcer.update(
        ref.read(appStateProvider).view.storageKey,
        prev ?? const <Message>[],
        next,
        nymOf: (m) => stripPubkeySuffix(m.author),
      ),
    );
    ref.listen(pollsForCurrentViewProvider, (_, _) => _keepAnchor());

    // Different views share no keys, so keeping the cache across a switch would only leak.
    if (_unitCacheViewKey != view.storageKey) {
      _unitCacheViewKey = view.storageKey;
      _unitWidgetCache.clear();
      _mediaUnits.clear();
    }

    // The history-edge notice is channel-only.
    final isChannel = view.kind == ViewKind.channel;

    final containerColor = c.isLight
        ? const Color(0x4DFFFFFF)
        : const Color(0x26000000);

    if (messages.isEmpty && polls.isEmpty) {
      _listBuilt = false;
      // Diagnostic: log what the widget sees for mesh-relevant empty views.
      final key = view.storageKey;
      if (key.startsWith('#') || key.startsWith('pm-')) {
        final rawCount = ref.read(appStateProvider).messages[key]?.length ?? 0;
        MeshDiagnostics.instance
            .log('RENDER empty view=${key.startsWith('pm-') ? 'pm' : key} widgetStore=$rawCount visible=0 '
                'rev=${ref.read(appStateProvider).displayRev}');
      }
      // Shimmer skeleton first, settling into the empty note after a grace period.
      return ColoredBox(
        color: containerColor,
        child: Column(
          children: [
            Expanded(
              // Keyed on the view so re-entering reruns the shimmer-then-settle grace period.
              child: _EmptyOrLoading(
                key: ValueKey(view),
                view: view,
                useBubbles: settings.useBubbles,
                // A read suffices: an arriving message bumps the display revision and re-renders this branch.
                emptyNote: _emptyNoteText(ref.read(appStateProvider)),
              ),
            ),
            const InfoDockClear(child: TypingIndicatorRow()),
          ],
        ),
      );
    }

    _navBreak = _nav.prepare(view.storageKey, messages);
    final built = _unitsFor(messages, polls, reactions, settings.useBubbles,
        '@${_baseNym(selfNym)}', _navBreak);
    final units = built.units;
    final indexById = built.indexById;
    _nav.bind(indexById, built.offset + units.length - 1,
        newestIndex: built.offset);
    _nav.observeLive(messages,
        away: _far ||
            !ref.read(appStateProvider.notifier).appVisible);
    final scroller = ref.read(messageListScrollerProvider(view.storageKey));
    scroller.bind(_itemScrollController, indexById,
        newest: built.offset,
        newestAlignment: () => _bottomAlignment(built.offset),
        shown: () =>
            _viewportHeight > 0 ? _shownHeight / _viewportHeight : 1);
    _shown.trailing = built.offset + units.length - (isChannel ? 0 : 1);
    _idByIndex = {for (final e in indexById.entries) e.value: e.key};
    _unitByIndex = built.unitByIndex;
    if (!_restoreDone) {
      // initialScrollIndex is read only on the first layout.
      _restore = scroller.takeAnchor();
      _restoreDone = true;
    } else if (_viewKey != view.storageKey) {
      // Switched conversation without remounting, so the remembered anchor is stale.
      scroller.forgetAnchor();
      _keeper.reset();
      _reader.reset();
    }
    _viewKey = view.storageKey;
    final restore = _restore;
    if (!_listBuilt) {
      _listBuilt = true;
      _seenScrolls = scroller.scrollCount;
      _reader
        ..sync(scroller.readerJumps)
        ..reset();
      _keeper.reset(
        target: restore?.index ?? built.offset,
        anchorUnit: restore == null ? null : built.unitByIndex[restore.index],
      );
    }
    _restore = null;
    _nav.afterBuild(scroller);

    // ScrollablePositionedList can reach off-screen lazy items; it lacks keyboardDismissBehavior, so unfocus on drag.
    return NotificationListener<ScrollMetricsNotification>(
      onNotification: _noteMetrics,
      child: NotificationListener<ScrollNotification>(
      onNotification: (n) {
        if (n.depth == 0) _noteScrollable(n.context);
        return _onScroll(n);
      },
      child: ColoredBox(
        color: containerColor,
        child: _BandHost(
          band: _band,
          child: Column(
          children: [
            Expanded(
              child: RepaintBoundary(
              child: Stack(
                key: _floatHost,
                children: [
                  Positioned.fill(
                    child: _BandPin(
                        band: _band,
              // LayoutBuilder captures the viewport height [_onPositionsChanged] needs.
              child: LayoutBuilder(builder: (context, constraints) {
                _viewportHeight = constraints.maxHeight;
                _shown.full = constraints.maxHeight;
                _nav.viewport = _shownHeight;
                return Stack(
                  children: [
                    Positioned.fill(
                      child: ValueListenableBuilder<bool>(
                        valueListenable: PointerInput.instance,
                        builder: (context, mouse, list) => ScrollConfiguration(
                          behavior: _ListScrollBehavior(
                              ScrollConfiguration.of(context), mouse, c.isLight),
                          child: list!,
                        ),
                        child: FocusRebuildBoundary(
                        child: MessageSelection(
                        builder: (keepAlives) => ScrollablePositionedList.builder(
                        addAutomaticKeepAlives: false,
                        addRepaintBoundaries: false,
                        addSemanticIndexes: false,
                        itemScrollController: _itemScrollController,
                        scrollOffsetController: _offsetController,
                        itemPositionsListener: _positionsListener,
                        reverse: true,
                        physics: KeepReadingPhysics(follow: _follow),
                        initialScrollIndex: restore?.index ?? built.offset,
                        initialAlignment: restore?.alignment ??
                            _bottomAlignment(built.offset),
                        padding: NymDimens.chatListPadding(context),
                        // Channels get one extra top unit, the history-edge notice, shown once the user scrolls back to it.
                        itemCount:
                            built.offset + units.length + (isChannel ? 1 : 0),
                        itemBuilder: (context, revIndex) {
                          Widget item(Widget child, {bool media = false}) {
                            final indexed = IndexedSemantics(
                                index: revIndex, child: child);
                            return keepAlives && media
                                ? AutomaticKeepAlive(child: indexed)
                                : indexed;
                          }
                          if (revIndex < built.offset) {
                            return item(const SizedBox.shrink());
                          }
                          final mouse = PointerInput.mouseOf(context);
                          if (revIndex == built.offset + units.length) {
                            return item(_BandTop(
                                band: _band,
                                active: true,
                                child: MessageSelection.plain(
                                    mouse,
                                    _ChannelHistoryEdgeNotice(
                                        textSize: settings.textSize.toDouble(),
                                        partial: historyMissing))));
                          }
                          final forward =
                              built.offset + units.length - 1 - revIndex;
                          final unit = units[forward];
                          final Widget child;
                          // Key by the group's lead message id so appends don't reparent rows and restart their snap-in animation.
                          final unitId = built.unitByIndex[revIndex]!;
                          final Key unitKey = ValueKey(unitId);
                          if (unit is _PollUnit) {
                            child = MessageSelection.plain(mouse,
                                PollCard(
                                    poll: unit.poll,
                                    settings: settings,
                                    onReactionPicker: (msg) =>
                                        showReactionPicker(
                                            this.context, ref, msg)));
                          } else {
                            final group = unit as _GroupUnit;
                            // Reuse the cached widget when inputs are unchanged; the picker captures the State's stable context.
                            final cached = _unitWidgetCache[unitKey];
                            if (cached != null &&
                                cached.mouse == mouse &&
                                identical(cached.settings, settings) &&
                                _sameEntries(cached.entries, group.entries)) {
                              child = cached.widget;
                            } else {
                              final Widget groupWidget = MessageGroup(
                                entries: group.entries,
                                settings: settings,
                                onReactionPicker: (msg) => showReactionPicker(
                                    this.context, ref, msg),
                              );
                              child = mouse
                                  ? MessageSelectionItem(child: groupWidget)
                                  : groupWidget;
                              _unitWidgetCache[unitKey] = _CachedUnitWidget(
                                  group.entries, settings, child, mouse);
                            }
                          }
                          final navBreak = unit is _GroupUnit &&
                              _navBreak != null &&
                              unit.entries.first.message.id == _navBreak;
                          final dayStart = built.dayStarts.contains(revIndex);
                          final Widget body = Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              if (dayStart)
                                MessageSelection.plain(
                                    mouse,
                                    DaySeparator(
                                      createdAt: built.atByIndex[revIndex]!,
                                      useBubbles: settings.useBubbles,
                                    )),
                              if (navBreak)
                                MessageSelection.plain(
                                    mouse, ChatNavDivider(cover: _navDivider)),
                              KeyedSubtree(
                                  key: const ValueKey('unit'), child: child),
                            ],
                          );
                          // 3px list gap from the top edge; RepaintBoundary keeps each row's repaints from re-rasterizing the whole list.
                          return item(
                            RepaintBoundary(
                              key: unitKey,
                              child: _BandTop(
                                band: _band,
                                active: !isChannel && forward == 0,
                                top: (forward > 0 || isChannel) ? 3 : 0,
                                child: AnchoredUnit(
                                  id: unitId,
                                  units: _anchors,
                                  child: body,
                                ),
                              ),
                            ),
                            media: unit is _GroupUnit &&
                                _mediaUnits.putIfAbsent(
                                    unitId,
                                    () => unit.entries
                                        .any((e) => _holdsMedia(e.message))),
                          );
                        },
                      )),
                      ),
                      ),
                    ),
                    Builder(builder: (context) {
                      final dock = InfoDockInset.of(context);
                      return Positioned(
                      left: ChatFabs.rightPhone + dock.left,
                      right: fabRight(MediaQuery.sizeOf(context).width, false) +
                          dock.right,
                      bottom: 0,
                      child: ChatFloatInset(
                        child: Align(
                          alignment: Alignment.bottomRight,
                          child: ValueListenableBuilder<bool>(
                            valueListenable: _scrollButton,
                            builder: (context, show, _) => ChatNavFabs(
                              binding: _nav,
                              slot: chatFabSlot(context),
                              bottom: show
                                  ? ScrollToBottomFab(
                                      size: chatFabSlot(context),
                                      onTap: _scrollToBottom)
                                  : null,
                            ),
                          ),
                        ),
                      ),
                    );
                    }),
                  ],
                );
              }),
                    ),
                  ),
                  Positioned(
                    top: DayLabels.floatTopPx.toDouble(),
                    left: 0,
                    right: 0,
                    child: Center(
                      child: DayFloatLabel(controller: _dayFloat),
                    ),
                  ),
                ],
              ),
              ),
            ),
            const InfoDockClear(child: TypingIndicatorRow()),
          ],
          ),
        ),
      ),
    ));
  }

  bool _onScroll(ScrollNotification n) {
    if (n.depth == 0 &&
        ((n is UserScrollNotification &&
                n.direction != ScrollDirection.idle) ||
            (n is ScrollUpdateNotification && n.dragDetails != null))) {
      ref.read(messageListScrollerProvider(_viewKey)).userMoved();
    }
    if (!_keeper.retargeting) {
      _reader
        ..sync(ref.read(messageListScrollerProvider(_viewKey)).readerJumps)
        ..observe(n);
    }
    _keeper.observe(n);
    if (n.depth == 0) _dayFloat.observe(n);
    if (n.depth == 0 && n is ScrollStartNotification) _navScrolling = true;
    if (n.depth == 0 && n is ScrollEndNotification) {
      _navScrolling = false;
      _navAt = null;
      if (SchedulerBinding.instance.schedulerPhase ==
          SchedulerPhase.persistentCallbacks) {
        SchedulerBinding.instance.addPostFrameCallback((_) {
          if (mounted) _navTick();
        });
      } else {
        _navTick();
      }
    }
    if ((n is ScrollUpdateNotification && n.dragDetails != null) ||
        n is UserScrollNotification) {
      _nav.userScrolled();
    }
    hideKeyboardOnDrag(context, n);
    if (n is ScrollEndNotification && _keeper.pending && !_keeper.retargeting) {
      _keeper.pending = false;
      _keepAnchor();
    }
    return false;
  }

  static bool _holdsMedia(Message m) =>
      m.hasLocalMedia || m.isFileOffer || m.content.contains('://');

  /// Polls are filtered out earlier, so they never merge.
  bool _groupsWith(Message prev, Message cur) =>
      !prev.localOnlyRow &&
      !cur.localOnlyRow &&
      !prev.isSystemRow &&
      !cur.isSystemRow &&
      !prev.isMeAction &&
      !cur.isMeAction &&
      prev.pubkey == cur.pubkey &&
      (cur.createdAt - prev.createdAt).abs() <= _groupWindowSec &&
      DayClock.instance.sameDay(prev.createdAt, cur.createdAt);

  String _baseNym(String nym) => splitNymSuffix(nym).base;

  String _emptyNoteText(AppState app) {
    final view = app.view;
    if (app.channelHistoryMissing) {
      return tr("Earlier messages aren't available in direct connection mode");
    }
    if (view.kind == ViewKind.channel) {
      final ch = app.channels.firstWhere(
        (c) => c.key == view.id,
        orElse: () => ChannelEntry(channel: view.id),
      );
      return tr('No recent messages in #{channel}',
          {'channel': ch.isGeohash ? ch.geohashKey : ch.channel});
    }
    return tr('No recent messages');
  }
}

/// Shimmer skeleton while history may still load, settling to the empty note after about 3s, like the PWA.
class _EmptyOrLoading extends ConsumerStatefulWidget {
  const _EmptyOrLoading({
    super.key,
    required this.view,
    required this.useBubbles,
    required this.emptyNote,
  });

  final ChatView view;

  final bool useBubbles;

  final String emptyNote;

  @override
  ConsumerState<_EmptyOrLoading> createState() => _EmptyOrLoadingState();
}

class _EmptyOrLoadingState extends ConsumerState<_EmptyOrLoading> {
  static const _settle = Duration(seconds: 3);
  static const _settleAgain = Duration(milliseconds: 400);

  Timer? _timer;
  bool _settled = false;

  @override
  void initState() {
    super.initState();
    final seen = ref.read(_emptyFeedsSeenProvider);
    final wait = seen.contains(widget.view) ? _settleAgain : _settle;
    _timer = Timer(wait, () {
      if (!mounted) return;
      seen.add(widget.view);
      setState(() => _settled = true);
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (!_settled) {
      return MessageSkeleton(useBubbles: widget.useBubbles);
    }
    final c = context.nym;
    return Center(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 24),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                widget.emptyNote,
                textAlign: TextAlign.center,
                style: TextStyle(color: c.textDim, fontSize: 13),
              ),
              if (widget.view.kind == ViewKind.channel) ...[
                const SizedBox(height: 14),
                Wrap(
                  alignment: WrapAlignment.center,
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    _action(c, 'sayHi', tr('Say hi'), _sayHi, main: true),
                    _action(c, 'invite', tr('Invite people'), _invite),
                    _action(c, 'explore', tr('Explore channels'), _explore),
                  ],
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  void _sayHi() => ComposerShortcutHooks.focus?.requestFocus();

  void _invite() =>
      unawaited(ShareChannelModal.open(context, widget.view.id));

  Future<void> _explore() async {
    final gh = await Navigator.of(context)
        .push<String>(GeohashExplorer.route());
    if (gh == null || gh.isEmpty || !mounted) return;
    ref.read(nostrControllerProvider).switchChannel(gh, geohash: gh);
  }

  Widget _action(NymColors c, String id, String label, VoidCallback onTap,
          {bool main = false}) =>
      Semantics(
        button: true,
        child: Material(
          type: MaterialType.transparency,
          child: InkWell(
            key: ValueKey('emptyAction-$id'),
            onTap: onTap,
            borderRadius: NymRadius.rsm,
            child: Container(
              constraints: const BoxConstraints(minHeight: 44),
              padding:
                  const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
              decoration: BoxDecoration(
                borderRadius: NymRadius.rsm,
                border: Border.all(color: main ? c.primary : c.glassBorder),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Flexible(
                    child: Text(
                      label,
                      style: TextStyle(
                        color: main ? c.primary : c.text,
                        fontSize: 13,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      );
}

final _emptyFeedsSeenProvider = Provider<Set<ChatView>>((ref) => {});

/// The pill marking the start of stored channel history.
class _ChannelHistoryEdgeNotice extends StatelessWidget {
  const _ChannelHistoryEdgeNotice({
    required this.textSize,
    this.partial = false,
  });

  final bool partial;

  final double textSize;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 10),
      child: Center(
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
          decoration: BoxDecoration(
            color: Colors.white.withValues(alpha: 0.02),
            border: Border.all(color: Colors.white.withValues(alpha: 0.05)),
            borderRadius: const BorderRadius.all(Radius.circular(20)),
          ),
          child: Text(
            partial
                ? tr(
                    'Earlier messages may be incomplete in direct connection mode')
                : tr("You've reached the edge of this channel's history."),
            textAlign: TextAlign.center,
            style: TextStyle(
              color: c.textDim,
              fontSize: textSize - 3,
              fontStyle: FontStyle.italic,
              // CSS weight 450; w500 is nearest.
              fontWeight: FontWeight.w500,
              height: 1.3,
            ),
          ),
        ),
      ),
    );
  }
}

sealed class _ListEntry {
  int get createdAt;
}

class _MsgEntry extends _ListEntry {
  _MsgEntry(this.entry);
  final MessageGroupEntry entry;
  @override
  int get createdAt => entry.message.createdAt;
}

class _PollEntry extends _ListEntry {
  _PollEntry(this.poll);
  final Poll poll;
  @override
  int get createdAt => poll.createdAt;
}

sealed class _RenderUnit {}

class _PollUnit extends _RenderUnit {
  _PollUnit(this.poll);
  final Poll poll;
}

class _GroupUnit extends _RenderUnit {
  _GroupUnit(this.entries);
  final List<MessageGroupEntry> entries;
}

class _CachedUnitWidget {
  _CachedUnitWidget(this.entries, this.settings, this.widget, this.mouse);
  final List<MessageGroupEntry> entries;
  final Settings settings;
  final Widget widget;
  final bool mouse;
}

class _UnitsBuild {
  _UnitsBuild({
    required this.messages,
    required this.polls,
    required this.reactions,
    required this.useBubbles,
    required this.mentionToken,
    this.breakBefore,
    required this.units,
    required this.indexById,
    required this.indexByUnit,
    required this.unitByIndex,
    required this.atByIndex,
    required this.dayStarts,
    required this.offset,
  });

  final List<Message> messages;
  final List<Poll> polls;
  final Map<String, List<MessageReaction>> reactions;
  final bool useBubbles;
  final String mentionToken;
  final String? breakBefore;
  final List<_RenderUnit> units;
  final Map<String, int> indexById;
  final Map<String, int> indexByUnit;
  final Map<int, String> unitByIndex;
  final Map<int, int> atByIndex;
  final Set<int> dayStarts;
  final int offset;

  _RenderUnit? unitAt(int index) {
    final f = units.length - 1 - (index - offset);
    return index < offset || f < 0 ? null : units[f];
  }
}

String _unitIdOf(_RenderUnit unit) => unit is _GroupUnit
    ? 'group_${unit.entries.first.message.id}'
    : 'poll_${(unit as _PollUnit).poll.id}';

double chatFabSlot(BuildContext context) =>
    MediaQuery.sizeOf(context).width <= ChatFabs.phoneMax ? 36 : 40;

/// 40x40 scroll-to-bottom FAB; unlike the columns copy, it carries the light-mode style.
class ScrollToBottomFab extends StatefulWidget {
  const ScrollToBottomFab({super.key, required this.onTap, this.size = 40});
  final VoidCallback onTap;
  final double size;

  @override
  State<ScrollToBottomFab> createState() => _ScrollToBottomFabState();
}

class _ScrollToBottomFabState extends State<ScrollToBottomFab> {
  bool _pointerHover = false;
  bool _focused = false;

  bool get _hover => _pointerHover || _focused;

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final light = c.isLight;
    final fill = _hover
        ? hoverBarLitFill(c)
        : (light && !c.solidUi ? const Color(0xD9FFFFFF) : c.glassBg);
    final border =
        _hover ? c.primaryA(0.30) : (light ? c.primaryA(0.20) : c.glassBorder);
    final shadow = light
        ? const BoxShadow(
            color: Color(0x26000000),
            offset: Offset(0, 2),
            blurRadius: 12,
          )
        : _hover
            ? BoxShadow(color: c.primaryA(0.15), blurRadius: 15)
            : const BoxShadow(
                color: Color(0x66000000),
                offset: Offset(0, 4),
                blurRadius: 16,
              );

    final label = tr('Scroll to bottom');
    final body = FocusableActionDetector(
      actions: {
        ActivateIntent: CallbackAction<ActivateIntent>(onInvoke: (_) {
          widget.onTap();
          return null;
        }),
      },
      onShowFocusHighlight: (f) => setState(() => _focused = f),
      child: MouseRegion(
      cursor: SystemMouseCursors.click,
      onEnter: (_) => setState(() => _pointerHover = true),
      onExit: (_) => setState(() => _pointerHover = false),
      child: GestureDetector(
        onTap: widget.onTap,
        child: AnimatedScale(
          scale: _hover && !MediaQuery.disableAnimationsOf(context) ? 1.1 : 1.0,
          duration: NymMotion.transition,
          curve: NymMotion.curve,
          child: Container(
            key: const ValueKey('chat-nav-bottom'),
            width: widget.size,
            height: widget.size,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: fill,
              shape: BoxShape.circle,
              border: Border.all(color: border),
              boxShadow: [shadow],
            ),
            child: NymSvgIcon(NymIcons.chevronDown, size: 20, color: c.primary),
          ),
        ),
      ),
    ));
    return NymTooltip(
      message: label,
      excludeFromSemantics: true,
      child: Semantics(button: true, label: label, child: body),
    );
  }
}

class _ListScrollBehavior extends ScrollBehavior {
  const _ListScrollBehavior(this.parent, this.mouse, this.light);

  final ScrollBehavior parent;
  final bool mouse;
  final bool light;

  @override
  TargetPlatform getPlatform(BuildContext context) => parent.getPlatform(context);

  @override
  Set<PointerDeviceKind> get dragDevices => parent.dragDevices;

  @override
  Set<LogicalKeyboardKey> get pointerAxisModifiers => parent.pointerAxisModifiers;

  @override
  MultitouchDragStrategy getMultitouchDragStrategy(BuildContext context) =>
      parent.getMultitouchDragStrategy(context);

  @override
  Widget buildOverscrollIndicator(
          BuildContext context, Widget child, ScrollableDetails details) =>
      parent.buildOverscrollIndicator(context, child, details);

  @override
  GestureVelocityTrackerBuilder velocityTrackerBuilder(BuildContext context) =>
      parent.velocityTrackerBuilder(context);

  @override
  ScrollPhysics getScrollPhysics(BuildContext context) =>
      parent.getScrollPhysics(context);

  @override
  ScrollViewKeyboardDismissBehavior getKeyboardDismissBehavior(
          BuildContext context) =>
      parent.getKeyboardDismissBehavior(context);

  @override
  Widget buildScrollbar(
      BuildContext context, Widget child, ScrollableDetails details) {
    if (!mouse || axisDirectionToAxis(details.direction) != Axis.vertical) {
      return parent.buildScrollbar(context, child, details);
    }
    return RawScrollbar(
      controller: details.controller,
      thickness: 6,
      radius: const Radius.circular(3),
      thumbColor: light ? const Color(0x1F000000) : const Color(0x1FFFFFFF),
      crossAxisMargin: 0,
      mainAxisMargin: 0,
      minThumbLength: 24,
      child: child,
    );
  }

  @override
  bool shouldNotify(covariant _ListScrollBehavior oldDelegate) =>
      oldDelegate.mouse != mouse ||
      oldDelegate.light != light ||
      parent.shouldNotify(oldDelegate.parent);
}

class _TypingBand {
  double height = 0;
  double full = 0;
  final Set<RenderObject> _tops = {};
  void Function(double delta)? onMove;

  void _move(double to) {
    final delta = to - height;
    if (delta == 0) return;
    height = to;
    for (final r in _tops) {
      r.markNeedsLayout();
    }
    onMove?.call(delta);
  }
}

class _BandPositions implements ItemPositionsListener {
  _BandPositions(this._source, this._band) {
    _source.itemPositions.addListener(_fromSource);
  }

  final ItemPositionsListener _source;
  final _TypingBand _band;
  final ValueNotifier<Iterable<ItemPosition>> _shown =
      ValueNotifier(const <ItemPosition>[]);
  double full = 0;
  int trailing = -1;
  double _drift = 0;

  @override
  ValueListenable<Iterable<ItemPosition>> get itemPositions => _shown;

  Iterable<ItemPosition> get real => _map(_source.itemPositions.value, 0);

  Iterable<ItemPosition> get now =>
      _map(_source.itemPositions.value, _band.height);

  void drift(double px) => _drift += px;

  void refresh() => _shown.value = now;

  void _fromSource() {
    _drift = 0;
    refresh();
  }

  Iterable<ItemPosition> _map(Iterable<ItemPosition> from, double band) {
    final h = full;
    final shown = h - band;
    if ((band == 0 && _drift == 0) || h <= 0 || shown <= 0) return from;
    return [
      for (final p in from)
        ItemPosition(
          index: p.index,
          itemLeadingEdge: (p.itemLeadingEdge * h - _drift) / shown,
          itemTrailingEdge: (p.itemTrailingEdge * h -
                  _drift -
                  (p.index == trailing ? band : 0)) /
              shown,
        ),
    ];
  }

  void dispose() {
    _source.itemPositions.removeListener(_fromSource);
    _shown.dispose();
  }
}

class _BandHost extends SingleChildRenderObjectWidget {
  const _BandHost({required this.band, super.child});

  final _TypingBand band;

  @override
  _RenderBandHost createRenderObject(BuildContext context) =>
      _RenderBandHost(band);
}

class _RenderBandHost extends RenderProxyBox {
  _RenderBandHost(this._band);

  final _TypingBand _band;

  @override
  bool get isRepaintBoundary => true;

  @override
  void performLayout() {
    _band.full = constraints.maxHeight;
    super.performLayout();
  }
}

class _BandPin extends SingleChildRenderObjectWidget {
  const _BandPin({required this.band, super.child});

  final _TypingBand band;

  @override
  _RenderBandPin createRenderObject(BuildContext context) =>
      _RenderBandPin(band);
}

class _RenderBandPin extends RenderShiftedBox {
  _RenderBandPin(this._band) : super(null);

  final _TypingBand _band;
  final LayerHandle<ClipRectLayer> _clip = LayerHandle<ClipRectLayer>();

  @override
  Size computeDryLayout(covariant BoxConstraints constraints) =>
      constraints.biggest;

  @override
  void performLayout() {
    size = constraints.biggest;
    final full = math.max(_band.full, size.height);
    final band = full - size.height;
    if (band != _band.height) {
      invokeLayoutCallback<BoxConstraints>((_) => _band._move(band));
    }
    final c = child;
    if (c == null) return;
    c.layout(BoxConstraints.tightFor(width: size.width, height: full));
    (c.parentData! as BoxParentData).offset = Offset(0, size.height - full);
  }

  @override
  Rect? describeApproximatePaintClip(RenderObject child) => Offset.zero & size;

  @override
  void paint(PaintingContext context, Offset offset) {
    if (child == null) {
      _clip.layer = null;
      return;
    }
    _clip.layer = context.pushClipRect(
        needsCompositing, offset, Offset.zero & size, super.paint,
        oldLayer: _clip.layer);
  }

  @override
  void dispose() {
    _clip.layer = null;
    super.dispose();
  }
}

class _BandTop extends SingleChildRenderObjectWidget {
  const _BandTop(
      {required this.band, required this.active, this.top = 0, super.child});

  final _TypingBand band;
  final bool active;
  final double top;

  @override
  _RenderBandTop createRenderObject(BuildContext context) =>
      _RenderBandTop(band, active, top);

  @override
  void updateRenderObject(BuildContext context, _RenderBandTop renderObject) {
    renderObject
      ..active = active
      ..top = top;
  }
}

class _RenderBandTop extends RenderShiftedBox {
  _RenderBandTop(this._band, this._active, this._top) : super(null);

  final _TypingBand _band;
  bool _active;
  double _top;

  double get _inset => _top + (_active ? _band.height : 0);

  set active(bool value) {
    if (value == _active) return;
    _active = value;
    if (attached) {
      value ? _band._tops.add(this) : _band._tops.remove(this);
    }
    markNeedsLayout();
  }

  set top(double value) {
    if (value == _top) return;
    _top = value;
    markNeedsLayout();
  }

  @override
  void attach(PipelineOwner owner) {
    super.attach(owner);
    if (_active) _band._tops.add(this);
  }

  @override
  void detach() {
    _band._tops.remove(this);
    super.detach();
  }

  @override
  double computeMinIntrinsicWidth(double height) =>
      child?.getMinIntrinsicWidth(math.max(0.0, height - _inset)) ?? 0;

  @override
  double computeMaxIntrinsicWidth(double height) =>
      child?.getMaxIntrinsicWidth(math.max(0.0, height - _inset)) ?? 0;

  @override
  double computeMinIntrinsicHeight(double width) =>
      _inset + (child?.getMinIntrinsicHeight(width) ?? 0);

  @override
  double computeMaxIntrinsicHeight(double width) =>
      _inset + (child?.getMaxIntrinsicHeight(width) ?? 0);

  @override
  Size computeDryLayout(covariant BoxConstraints constraints) {
    final inset = _inset;
    final c = child;
    if (c == null) return constraints.constrain(Size(0, inset));
    final s = c.getDryLayout(constraints.deflate(EdgeInsets.only(top: inset)));
    return constraints.constrain(Size(s.width, s.height + inset));
  }

  @override
  void performLayout() {
    final inset = _inset;
    final c = child;
    if (c == null) {
      size = constraints.constrain(Size(0, inset));
      return;
    }
    c.layout(constraints.deflate(EdgeInsets.only(top: inset)),
        parentUsesSize: true);
    (c.parentData! as BoxParentData).offset = Offset(0, inset);
    size = constraints.constrain(Size(c.size.width, c.size.height + inset));
  }
}
