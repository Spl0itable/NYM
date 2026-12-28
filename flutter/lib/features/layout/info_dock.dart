import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../models/message.dart';
import '../../widgets/context_menu/context_menu_actions.dart';
import 'layout_model.dart';

class DockedInfo {
  const DockedInfo.group(this.groupId)
      : channelKey = null,
        target = null,
        message = null,
        backToGroupId = null,
        onReact = null,
        onTranslateInline = null;

  const DockedInfo.channel(this.channelKey)
      : groupId = null,
        target = null,
        message = null,
        backToGroupId = null,
        onReact = null,
        onTranslateInline = null;

  const DockedInfo.user(CtxTarget this.target,
      {this.message,
      this.backToGroupId,
      this.onReact,
      this.onTranslateInline})
      : groupId = null,
        channelKey = null;

  final String? groupId;
  final String? channelKey;
  final CtxTarget? target;
  final Message? message;
  final String? backToGroupId;
  final VoidCallback? onReact;
  final ValueChanged<String?>? onTranslateInline;

  bool get isGroup => groupId != null;

  bool get isChannel => channelKey != null;

  String get kind => isGroup ? 'group' : (isChannel ? 'channel' : 'user');

  String? get pubkey => target?.pubkey;
}

final infoDockProvider = StateProvider<DockedInfo?>((ref) => null);

final ValueNotifier<double> infoDockCover = ValueNotifier<double>(0);

class InfoDockInset extends InheritedWidget {
  const InfoDockInset({super.key, required this.end, required super.child});

  final double end;

  static double endOf(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<InfoDockInset>()?.end ?? 0;

  static double peekEndOf(BuildContext context) =>
      context.getInheritedWidgetOfExactType<InfoDockInset>()?.end ?? 0;

  static EdgeInsets of(BuildContext context) =>
      EdgeInsetsDirectional.only(end: endOf(context))
          .resolve(Directionality.of(context));

  @override
  bool updateShouldNotify(InfoDockInset oldWidget) => oldWidget.end != end;
}

class InfoDockClear extends StatelessWidget {
  const InfoDockClear({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) => Padding(
        padding: EdgeInsetsDirectional.only(end: InfoDockInset.endOf(context)),
        child: child,
      );
}

class InfoDock {
  InfoDock._();

  static int _hosts = 0;

  static void attach() => _hosts++;

  static void detach() => _hosts = _hosts > 0 ? _hosts - 1 : 0;

  static bool get hosted => _hosts > 0;

  static bool canDock(BuildContext context) =>
      hosted &&
      infoPanelMode(MediaQuery.sizeOf(context).width) == 'docked';

  static bool tryDock(BuildContext context, DockedInfo info) {
    if (!canDock(context)) return false;
    ProviderScope.containerOf(context, listen: false)
        .read(infoDockProvider.notifier)
        .state = info;
    return true;
  }
}
