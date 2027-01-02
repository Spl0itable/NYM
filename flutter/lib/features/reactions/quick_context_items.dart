import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../ecash/ecash_sheet.dart';
import '../../core/constants/event_kinds.dart';
import '../../core/constants/relays.dart';
import '../../core/crypto/bech32_codec.dart' show encodeNevent;
import '../../core/utils/nym_utils.dart';
import '../../models/channel.dart';
import '../../models/message.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../../widgets/chat/event_details_sheet.dart';
import '../../widgets/common/app_dialog.dart';
import '../../widgets/context_menu/context_menu_actions.dart';
import '../../widgets/context_menu/context_menu_panel.dart';
import '../../widgets/context_menu/interaction_hooks.dart';
import '../../widgets/context_menu/report_modal.dart';
import '../chat_tools/chat_tools_providers.dart';
import '../chat_tools/chat_tools_ui.dart';
import '../i18n/i18n.dart';
import '../mesh/mesh_channel.dart';
import '../reports/report_record.dart';
import '../share/share_destination_sheet.dart';
import '../zaps/zap_modal.dart';
import '../../widgets/common/nym_label.dart' show isolateNym;
import '../toasts/toast_center.dart';
import 'message_actions.dart';
import 'quick_react_popup.dart';

final RegExp _hex64 = RegExp(r'^[0-9a-f]{64}$', caseSensitive: false);

bool forwardAvailableFor(Message? m, String? storageKey) {
  if (m == null || storageKey == null || !storageKey.startsWith('#')) {
    return false;
  }
  if (!_hex64.hasMatch(m.id) || m.pubkey.isEmpty || m.isSystemRow) return false;
  return !isBluetoothMeshChannel(storageKey.substring(1));
}

String forwardReference(Message m, String storageKey) {
  final name = storageKey.startsWith('#') ? storageKey.substring(1) : storageKey;
  final nevent = encodeNevent(m.id,
      author: m.pubkey,
      relays: RelayConfig.defaultRelays.take(3).toList(),
      kind: m.poll != null ? EventKind.appData : channelWire(name).kind);
  return nevent.isEmpty ? '' : 'nostr:$nevent';
}

({MsgActionFacts facts, Message? stored, bool modDelete}) messageActionFactsFor(
  WidgetRef ref,
  Message message, {
  bool threadable = false,
}) {
  final app = ref.read(appStateProvider);
  final self = app.selfPubkey;
  final pubkey = message.pubkey;
  final isSelf = message.isOwn || (pubkey.isNotEmpty && pubkey == self);
  final found = findMessageAnywhere(app, message.nymMessageId ?? message.id) ??
      (message.id.isEmpty ? null : findMessageAnywhere(app, message.id));
  final tools = ref.read(chatToolsProvider);
  final stored = found?.msg;
  final toolActions = chatToolActionsFor(
    message: stored,
    storageKey: found?.key,
    self: self,
    saved: stored != null && tools.isMessageSaved(stored),
    kept: stored != null && tools.isMessageKept(stored),
    keepOffered: stored != null && tools.keepAvailableFor(stored, found!.key),
  );
  final target = enrichCtxTarget(
    app,
    ctxTargetForMessage(message, selfPubkey: self),
  );
  final modDelete = !isSelf && canModDeleteMessage(target);
  final facts = MsgActionFacts(
    isSelf: isSelf,
    hasId: message.id.isNotEmpty,
    hasContent: message.content.isNotEmpty,
    hasAuthor: pubkey.isNotEmpty,
    threadable: threadable,
    stored: stored != null,
    replyPrivately: toolActions.contains(ChatToolAction.replyPrivately),
    saved: toolActions.contains(ChatToolAction.unsave),
    forward: forwardAvailableFor(stored, found?.key),
    keepOffered: toolActions.contains(ChatToolAction.keep) ||
        toolActions.contains(ChatToolAction.unkeep),
    kept: toolActions.contains(ChatToolAction.unkeep),
    modDelete: modDelete,
    edited: message.isEdited,
    hexId: _hex64.hasMatch(message.id),
    bot: message.isBot,
    anonLane: message.anonLane || (stored?.anonLane ?? false),
    bluetooth: isBluetoothMeshChannel(message.channel ?? ''),
    poll: message.poll != null,
    noReport: !ref
        .read(nostrControllerProvider)
        .reportTargetAllowed(pubkey, message: message),
  );
  return (facts: facts, stored: stored, modDelete: modDelete);
}

List<QuickContextItem> buildQuickContextItems(
  BuildContext context,
  WidgetRef ref,
  Message message, {
  VoidCallback? onTranslate,
  VoidCallback? onEdit,
  VoidCallback? onThread,
  BuildContext? host,
}) {
  final info = messageActionFactsFor(ref, message, threadable: onThread != null);
  final read = ProviderScope.containerOf(context, listen: false).read;
  BuildContext at() => context.mounted ? context : (host ?? context);
  final app = ref.read(appStateProvider);
  final baseNym = pickDisplayNym(app.users[message.pubkey]?.nym, message.author);
  final fullNym = '${stripPubkeySuffix(baseNym)}#${getPubkeySuffix(message.pubkey)}';
  final stored = info.stored ?? message;

  VoidCallback? run(MsgAction a) {
    switch (a) {
      case MsgAction.reply:
        return () => read(pendingComposerActionProvider.notifier)
            .requestQuote(
                fullNym: fullNym,
                content: message.content,
                messageId: message.id,
                pubkey: message.pubkey);
      case MsgAction.replyPrivately:
        return () => ChatToolsActions.replyPrivately(read, stored);
      case MsgAction.thread:
        return onThread;
      case MsgAction.copy:
        return () async {
          await Clipboard.setData(
              ClipboardData(text: app.shownContent(message)));
          showToast(tr('Message copied to clipboard'));
        };
      case MsgAction.translate:
        return onTranslate;
      case MsgAction.save:
      case MsgAction.unsave:
        return () => ChatToolsActions.toggleSave(read, stored);
      case MsgAction.forward:
        final key = findMessageAnywhere(app, stored.nymMessageId ?? stored.id)?.key ??
            findMessageAnywhere(app, stored.id)?.key;
        if (key == null) return null;
        final text = forwardReference(stored, key);
        if (text.isEmpty) return null;
        return () => showShareDestinationSheet(
              at(),
              ref,
              SharedPayload(text: text),
              title: tr('Forward message'),
              preview: app.shownContent(stored),
              exclude: ChatView.channel(key.substring(1).toLowerCase()),
            );
      case MsgAction.keep:
      case MsgAction.unkeep:
        return () => ChatToolsActions.toggleKeep(read, stored);
      case MsgAction.zap:
        return () => _zap(at, read, message, stripPubkeySuffix(baseNym));
      case MsgAction.edit:
        return onEdit;
      case MsgAction.delete:
        return () => _confirmDelete(at(), read, message, mod: info.modDelete);
      case MsgAction.editHistory:
        return () => EditHistorySheet.open(at(), message);
      case MsgAction.eventDetails:
        return () => showEventDetails(
              at(),
              eventId: message.id,
              pubkey: message.pubkey,
              nym: message.author,
              channel: message.geohash ?? message.channel,
              createdAt: message.dateTime,
              powTarget: message.powTarget,
            );
      case MsgAction.report:
        return () => _report(at(), read, message, fullNym);
    }
  }

  final controller = ref.read(nostrControllerProvider);
  final reportKey = controller.reportEntryBlocked(message.pubkey, message.id);
  final reported = reportKey.isNotEmpty;

  return [
    for (final a in buildMessageActions(info.facts))
      if (a == MsgAction.report && reported)
        QuickContextItem(
          id: a.id,
          label: tr('Reported'),
          svg: msgActionSvg(a),
          color: QuickContextItemColor.normal,
          onTap: () => controller.showReportRefusal(reportKey),
        )
      else if (run(a) case final onTap?)
        QuickContextItem(
          id: a.id,
          label: msgActionLabel(a),
          svg: msgActionSvg(a),
          color: quickItemColorFor(msgActionTone(a)),
          onTap: onTap,
        ),
  ];
}

Future<void> _report(
  BuildContext context,
  ChatToolsReader read,
  Message message,
  String fullNym,
) async {
  final controller = read(nostrControllerProvider);
  if (!controller.reportTargetAllowed(message.pubkey, message: message)) return;
  final entry = controller.reportEntryBlocked(message.pubkey, message.id);
  if (entry.isNotEmpty) {
    controller.showReportRefusal(entry);
    return;
  }
  final reportId = controller.reportMessageId(message.id);
  await ReportModal.show(
    context,
    targetNym: fullNym,
    hasMessage: reportId != null,
    reportedChanges: controller.reportedRevision,
    messageNote: controller.reportMessageLockedNote(message.pubkey, message.id),
    alreadyReported: (reportMessage) {
      final k = ReportRecord.keyFor(
          pubkey: message.pubkey,
          messageId: reportId,
          includeMessage: reportMessage);
      return controller.isTargetReported(k) ? controller.reportRefusal(k) : null;
    },
    onSubmit: (type, details, reportMessage) {
      controller.submitReport(
        pubkey: message.pubkey,
        messageId: reportMessage ? reportId : null,
        type: type,
        details: details,
      );
    },
  );
}

Future<void> _zap(
  BuildContext Function() at,
  ChatToolsReader read,
  Message message,
  String baseNym,
) async {
  if (read(nostrControllerProvider).anonLaneZapRefused(message.id)) return;
  showToast(tr('Checking if @{nym} can receive zaps...',
      {'nym': isolateNym(baseNym)}));
  final String? lnAddr;
  try {
    lnAddr = await read(nostrControllerProvider)
        .resolveLightningAddressForZap(message.pubkey);
  } catch (_) {
    showToast(
        tr('Failed to check if @{nym} can receive zaps',
            {'nym': isolateNym(baseNym)}));
    return;
  }
  if (lnAddr == null || lnAddr.isEmpty) {
    if (EcashSheet.openZap(at(), message.pubkey, messageId: message.id)) return;
    showToast(tr(
        '@{user} cannot receive zaps (no lightning address set)',
        {'user': baseNym}));
    return;
  }
  final context = at();
  if (!context.mounted) return;
  await ZapModal.show(
    context,
    recipientPubkey: message.pubkey,
    recipientNym: baseNym,
    lightningAddress: lnAddr,
    messageId: message.id,
    originalKind:
        inferOriginalKind(message, view: read(currentViewProvider)),
  );
}

Future<void> _confirmDelete(
  BuildContext context,
  ChatToolsReader read,
  Message message, {
  required bool mod,
}) async {
  final controller = read(nostrControllerProvider);
  final view = read(currentViewProvider);
  final ok = await showAppConfirm(
    context,
    mod
        ? tr("Delete this member's message for everyone in the group?")
        : tr('Are you sure you want to delete this message? This will send a deletion request to relays.'),
    okLabel: tr('Delete'),
    danger: true,
  );
  if (!ok) return;
  if (mod) {
    await controller.modDeleteGroupMessage(
        view.kind == ViewKind.group ? view.id : '', message.id, message.pubkey);
  } else {
    await controller.deleteMessage(message.id);
  }
}
