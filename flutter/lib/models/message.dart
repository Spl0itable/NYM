import '../core/utils/bitchat_actions.dart';
import '../core/utils/nym_utils.dart';
import 'poll.dart';

enum DeliveryStatus { sending, sent, delivered, read, failed }

/// Row type: ordinary message, system pill, action pill, or `/me` emote.
enum MessageKind { normal, system, action, me }

MessageKind messageKindFromString(String? s) {
  switch (s) {
    case 'system':
      return MessageKind.system;
    case 'action':
      return MessageKind.action;
    case 'me':
      return MessageKind.me;
    default:
      return MessageKind.normal;
  }
}

DeliveryStatus deliveryStatusFromString(String? s) {
  switch (s) {
    case 'sent':
      return DeliveryStatus.sent;
    case 'delivered':
      return DeliveryStatus.delivered;
    case 'read':
      return DeliveryStatus.read;
    case 'failed':
      return DeliveryStatus.failed;
    default:
      return DeliveryStatus.sending;
  }
}

/// Discriminator for an inline action button on a system row.
enum SystemActionKind { reportSpamFalsePositive, retryMediaNote }

class SystemAction {
  const SystemAction({
    required this.kind,
    required this.label,
    this.payload = '',
  });

  final SystemActionKind kind;

  final String label;

  /// Action data, e.g. the flagged body for a spam false-positive report.
  final String payload;
}

/// Unified channel, PM and group message model, mirroring the PWA's IndexedDB record.
class Message {
  Message({
    required this.id,
    required this.author,
    this.nameAt,
    required this.pubkey,
    required this.content,
    required this.createdAt,
    this.originalCreatedAt,
    this.ms = 0,
    this.seq = 0,
    int? timestamp,
    this.isOwn = false,
    this.isPM = false,
    this.isGroup = false,
    this.groupId,
    this.conversationKey,
    this.conversationPubkey,
    this.eventKind = 0,
    this.isHistorical = false,
    this.senderVerified,
    this.pqEncrypted = false,
    this.pqRoot = false,
    this.pqPending = false,
    this.anonLane = false,
    this.pqCoverage,
    this.bitchatMessageId,
    this.nymMessageId,
    this.meshAlias,
    this.rumorId,
    this.bitchatMid,
    this.threadRoot,
    this.replyTo,
    this.anchorAt,
    this.anchorMs,
    this.deliveryStatus = DeliveryStatus.sending,
    this.isEdited = false,
    this.editAt = 0,
    this.editId = '',
    this.channel,
    this.geohash,
    this.isFileOffer = false,
    this.fileOffer,
    this.localMediaPath,
    this.localMediaMime,
    this.localMediaName,
    this.viaMesh = false,
    this.isBot = false,
    this.powTarget,
    this.thinking,
    this.optimistic = false,
    this.spamGated = false,
    this.blocked = false,
    this.kind = MessageKind.normal,
    this.systemAction,
    this.expiresAt,
    this.slowHeld = false,
    this.nymClient = false,
    Map<String, String>? readers,
    this.people = const [],
    this.names = const [],
    this.quoted = const [],
    this.heldTags = const [],
    this.poll,
  })  : timestamp = timestamp ?? createdAt * 1000,
        readers = readers ?? <String, String>{};

  List<String> people;

  List<String> quoted;

  List<List<String>> heldTags;

  final Poll? poll;

  final List<String> names;

  String id;
  String author;
  int? nameAt;
  String pubkey;
  String content;

  /// Nostr timestamp, seconds.
  int createdAt;
  int? originalCreatedAt;

  /// Absolute ms from the `ms` tag, the sub-second tiebreak; values <= created_at*1000 are ignored.
  int ms;

  /// Local monotonic arrival sequence (final ordering tiebreak).
  int seq;

  /// Milliseconds since epoch (createdAt*1000, clamped to now if future).
  int timestamp;

  bool isOwn;
  bool isPM;
  bool isGroup;
  String? groupId;
  String? conversationKey;
  String? conversationPubkey;

  /// 20000 | 23333 | 14 | 1059 | …
  int eventKind;

  bool isHistorical;

  /// Seal verification: true when signer matches author, false for a throwaway-key seal, null if unavailable.
  bool? senderVerified;

  /// Post-quantum transport; confidentiality, orthogonal to [senderVerified].
  bool pqEncrypted;

  /// Whether every ML-KEM key was root-seeded; defaults false, as history used nsec-derived keys.
  bool pqRoot;

  bool pqPending;

  bool anonLane;

  /// PQ wraps out of total members for a group message we sent; overrides [pqEncrypted].
  ({int pq, int total})? pqCoverage;
  String? bitchatMessageId;
  String? nymMessageId;

  String? meshAlias;

  String? rumorId;

  String? bitchatMid;

  /// Thread root, via NIP-10 `e` root tag for channels or `nymthread` for PMs/groups; null at top level.
  String? threadRoot;

  String? replyTo;

  int? anchorAt;

  int? anchorMs;
  DeliveryStatus deliveryStatus;
  bool isEdited;

  int editAt;

  String editId;

  String? channel;
  String? geohash;

  bool isFileOffer;
  Map<String, dynamic>? fileOffer;

  /// Session-local path of a mesh attachment; [localMediaMime] selects image or file card.
  String? localMediaPath;
  String? localMediaMime;
  String? localMediaName;

  bool get hasLocalMedia =>
      localMediaPath != null && localMediaPath!.isNotEmpty;
  bool get isLocalImage => localMediaMime?.startsWith('image/') ?? false;

  /// Delivered over the Bluetooth mesh.
  bool viaMesh;

  bool isBot;

  /// NIP-13 committed difficulty, or null without a nonce tag; session-local.
  int? powTarget;

  /// Nymbot reasoning block.
  String? thinking;

  /// Pre-sign placeholder; cleared when the signed event arrives.
  bool optimistic;

  /// Held until the sender becomes trusted.
  bool spamGated;

  /// Flagged from a blocked user.
  bool blocked;

  MessageKind kind;

  /// Optional session-local action button for a system row.
  SystemAction? systemAction;

  int? expiresAt;

  bool slowHeld;

  bool nymClient;

  bool heldShown = false;

  bool foreignKey = false;

  bool get localOnlyRow => optimistic && foreignKey;

  /// Read-receipt readers of own channel/group messages: pubkey to nym.
  final Map<String, String> readers;

  bool get isSystemRow =>
      kind == MessageKind.system || kind == MessageKind.action;

  /// True for `/me` emotes, by kind or by the `/me ` content prefix as the PWA does.
  bool get isMeAction =>
      kind == MessageKind.me ||
      content.startsWith('/me ') ||
      bitchatAction != null;

  BitchatAction? get bitchatAction {
    if (kind != MessageKind.normal || !content.startsWith('* ')) return null;
    final pm = isPM && !isGroup;
    if (pm && !isOwn && isPlaceholderNym(author)) return null;
    return parseBitchatAction(content, sender: author, isPM: pm);
  }

  DateTime get dateTime => DateTime.fromMillisecondsSinceEpoch(timestamp);

  Map<String, dynamic> toJson() => {
        'id': id,
        'author': author,
        if (nameAt != null) 'nameAt': nameAt,
        'pubkey': pubkey,
        'content': content,
        'created_at': createdAt,
        '_originalCreatedAt': originalCreatedAt,
        '_ms': ms,
        '_seq': seq,
        'timestamp': timestamp,
        'isOwn': isOwn,
        'isPM': isPM,
        'isGroup': isGroup,
        'groupId': groupId,
        'conversationKey': conversationKey,
        'conversationPubkey': conversationPubkey,
        'eventKind': eventKind,
        'isHistorical': isHistorical,
        'senderVerified': senderVerified,
        'pqEncrypted': pqEncrypted,
        'pqRoot': pqRoot,
        if (pqPending) 'pqPending': true,
        if (anonLane) 'anonLane': true,
        if (pqCoverage != null) 'pqCoverPq': pqCoverage!.pq,
        if (pqCoverage != null) 'pqCoverTotal': pqCoverage!.total,
        'bitchatMessageId': bitchatMessageId,
        'nymMessageId': nymMessageId,
        if (meshAlias != null) 'meshAlias': meshAlias,
        if (rumorId != null) 'rumorId': rumorId,
        if (bitchatMid != null) 'bitchatMid': bitchatMid,
        'threadRoot': threadRoot,
        if (replyTo != null) 'replyTo': replyTo,
        if (anchorAt != null) '_anchorAt': anchorAt,
        if (anchorMs != null) '_anchorMs': anchorMs,
        'deliveryStatus': deliveryStatus.name,
        'isEdited': isEdited,
        if (editAt != 0) 'editAt': editAt,
        if (editId.isNotEmpty) 'editId': editId,
        'channel': channel,
        'geohash': geohash,
        'isFileOffer': isFileOffer,
        'fileOffer': fileOffer,
        if (viaMesh) 'viaMesh': true,
        'isBot': isBot,
        'thinking': thinking,
        'kind': kind.name,
        if (powTarget != null) 'powTarget': powTarget,
        if (expiresAt != null) 'expiresAt': expiresAt,
        if (slowHeld) 'slowHeld': true,
        if (nymClient) 'nymClient': true,
        if (people.isNotEmpty) 'people': people,
        if (names.isNotEmpty) 'names': names,
        if (quoted.isNotEmpty) 'quoted': quoted,
        if (heldTags.isNotEmpty) 'heldTags': heldTags,
      };

  /// Centered system pill like `displaySystemMessage`; [action] selects the italic action variant.
  factory Message.system(
    String content, {
    bool action = false,
    int? createdAtMs,
    List<String> people = const [],
    List<String> names = const [],
    String? id,
  }) {
    final ms = createdAtMs ?? DateTime.now().millisecondsSinceEpoch;
    return Message(
      id: id ?? 'sys-${ms.toRadixString(36)}-${content.hashCode.toUnsigned(20)}',
      author: '',
      pubkey: '',
      content: content,
      createdAt: ms ~/ 1000,
      timestamp: ms,
      kind: action ? MessageKind.action : MessageKind.system,
      people: people,
      names: names,
    );
  }

  /// A system pill carrying an inline [SystemAction] button.
  factory Message.systemWithAction(
    String content,
    SystemAction action, {
    int? createdAtMs,
  }) {
    final ms = createdAtMs ?? DateTime.now().millisecondsSinceEpoch;
    return Message(
      id: 'sys-${ms.toRadixString(36)}-${content.hashCode.toUnsigned(20)}',
      author: '',
      pubkey: '',
      content: content,
      createdAt: ms ~/ 1000,
      timestamp: ms,
      kind: MessageKind.system,
      systemAction: action,
    );
  }

  factory Message.fromJson(Map<String, dynamic> j) {
    return Message(
      id: j['id'] as String,
      author: capNym((j['author'] ?? '') as String),
      nameAt: (j['nameAt'] as num?)?.toInt(),
      pubkey: (j['pubkey'] ?? '') as String,
      content: (j['content'] ?? '') as String,
      createdAt: (j['created_at'] as num?)?.toInt() ?? 0,
      originalCreatedAt: (j['_originalCreatedAt'] as num?)?.toInt(),
      ms: (j['_ms'] as num?)?.toInt() ?? 0,
      seq: (j['_seq'] as num?)?.toInt() ?? 0,
      timestamp: (j['timestamp'] as num?)?.toInt(),
      isOwn: j['isOwn'] == true,
      isPM: j['isPM'] == true,
      isGroup: j['isGroup'] == true,
      groupId: j['groupId'] as String?,
      conversationKey: j['conversationKey'] as String?,
      conversationPubkey: j['conversationPubkey'] as String?,
      eventKind: (j['eventKind'] as num?)?.toInt() ?? 0,
      isHistorical: j['isHistorical'] == true,
      senderVerified:
          j['senderVerified'] is bool ? j['senderVerified'] as bool : null,
      // Absent in messages persisted before post-quantum shipped.
      pqEncrypted: j['pqEncrypted'] is bool ? j['pqEncrypted'] as bool : false,
      pqRoot: j['pqRoot'] is bool ? j['pqRoot'] as bool : false,
      pqPending: j['pqPending'] == true,
      anonLane: j['anonLane'] == true,
      pqCoverage: (j['pqCoverPq'] is int && j['pqCoverTotal'] is int)
          ? (pq: j['pqCoverPq'] as int, total: j['pqCoverTotal'] as int)
          : null,
      bitchatMessageId: j['bitchatMessageId'] as String?,
      nymMessageId: j['nymMessageId'] as String?,
      meshAlias: j['meshAlias'] is String ? j['meshAlias'] as String : null,
      rumorId: j['rumorId'] is String ? j['rumorId'] as String : null,
      bitchatMid: j['bitchatMid'] is String ? j['bitchatMid'] as String : null,
      threadRoot: j['threadRoot'] as String?,
      replyTo: j['replyTo'] as String?,
      anchorAt: (j['_anchorAt'] as num?)?.toInt(),
      anchorMs: (j['_anchorMs'] as num?)?.toInt(),
      deliveryStatus: deliveryStatusFromString(j['deliveryStatus'] as String?),
      isEdited: j['isEdited'] == true,
      editAt: (j['editAt'] as num?)?.toInt() ?? 0,
      editId: j['editId'] is String ? j['editId'] as String : '',
      channel: j['channel'] as String?,
      geohash: j['geohash'] as String?,
      isFileOffer: j['isFileOffer'] == true,
      fileOffer: (j['fileOffer'] as Map?)?.cast<String, dynamic>(),
      viaMesh: j['viaMesh'] == true,
      isBot: j['isBot'] == true,
      thinking: j['thinking'] as String?,
      kind: messageKindFromString(j['kind'] as String?),
      powTarget: (j['powTarget'] as num?)?.toInt(),
      expiresAt: (j['expiresAt'] as num?)?.toInt(),
      slowHeld: j['slowHeld'] == true,
      nymClient: j['nymClient'] == true,
      people: _people(j['people']),
      names: _names(j['people'], j['names']),
      quoted: quotedKeys(j['quoted']),
      heldTags: heldTagsOf(j['heldTags']),
    );
  }

  static List<List<String>> heldTagsOf(Object? raw) {
    if (raw is! List) return const [];
    final out = <List<String>>[];
    for (final t in raw) {
      if (out.length >= 24) break;
      if (t is! List || t.isEmpty || t.any((x) => x is! String)) continue;
      final tag = [for (final x in t.take(8)) x as String];
      if (tag[0] != 'emoji' && tag[0] != 'imeta') continue;
      if (out.any((h) => h.join('\u0000') == tag.join('\u0000'))) continue;
      out.add(tag);
    }
    return out;
  }

  static final RegExp _hex64 = RegExp(r'^[0-9a-f]{64}$');

  static List<String> quotedKeys(Object? raw) {
    if (raw is! List) return const [];
    final out = <String>[];
    for (final p in raw) {
      if (p is! String) continue;
      final k = p.toLowerCase();
      if (_hex64.hasMatch(k) && !out.contains(k)) out.add(k);
      if (out.length >= 4) break;
    }
    return out;
  }

  static List<String> quotedFromTags(List<List<String>> tags) => quotedKeys([
        for (final t in tags)
          if (t.length > 1 && t[0] == 'quote_pk') t[1],
      ]);

  static List<String> _people(Object? raw) => raw is List
      ? [
          for (final p in raw)
            if (p is String && p.isNotEmpty) p,
        ]
      : const [];

  static List<String> _names(Object? rawPeople, Object? rawNames) {
    if (rawNames is! List) return const [];
    final people = rawPeople is List ? rawPeople : const [];
    final out = <String>[];
    for (var i = 0; i < rawNames.length; i++) {
      final p = i < people.length ? people[i] : null;
      if (p is! String || p.isEmpty) continue;
      final n = rawNames[i];
      out.add(n is String ? n : '');
    }
    return out;
  }
}

/// Leading zero bits of a 64-hex event id (NIP-13 proven work); 0 for anything else.
int powBitsForId(String? id) {
  if (id == null || id.length != 64) return 0;
  var bits = 0;
  for (var i = 0; i < id.length; i++) {
    final nibble = int.tryParse(id[i], radix: 16);
    if (nibble == null) return 0; // Not hex, so not an event id.
    if (nibble == 0) {
      bits += 4;
      continue;
    }
    // Leading zeros within this nibble: 8->0, 4->1, 2->2, 1->3.
    if (nibble >= 8) return bits;
    if (nibble >= 4) return bits + 1;
    if (nibble >= 2) return bits + 2;
    return bits + 3;
  }
  return bits;
}

int _orderAt(Message m) => m.anchorAt ?? m.createdAt;

int _orderMs(Message m) => m.anchorMs ?? m.ms;

bool _hasRealOrderMs(Message m) {
  final ms = _orderMs(m);
  return ms > 0 && ms > _orderAt(m) * 1000;
}

int compareMessages(Message a, Message b) {
  final sa = _orderAt(a);
  final sb = _orderAt(b);
  if (sa != sb) return sa - sb;
  if (_hasRealOrderMs(a) && _hasRealOrderMs(b)) {
    final dm = _orderMs(a) - _orderMs(b);
    if (dm != 0) return dm;
  }
  return a.seq - b.seq;
}
