import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import '../../models/nostr_event.dart';
import '../../services/nostr/event_signer.dart';
import 'bitchat.dart' as bitchat;
import 'keys.dart';
import 'nip44.dart' as nip44;
import 'pq.dart' as pq;
import 'pq_day.dart';
import 'schnorr.dart';

final Random _rng = Random.secure();

/// `now - rand*7200` seconds, NIP-59 timestamp backdating.
int randomNow([int? atSec]) {
  final r = _rng.nextDouble();
  final now = atSec != null && atSec > 0
      ? atSec.toDouble()
      : DateTime.now().millisecondsSinceEpoch / 1000.0;
  return (now - r * 7200).round();
}

int bitchatNow([int? atSec]) {
  final r = _rng.nextDouble();
  final now = atSec != null && atSec > 0
      ? atSec.toDouble()
      : DateTime.now().millisecondsSinceEpoch / 1000.0;
  return (now + (r * 2 - 1) * 900).round();
}

Map<String, dynamic> _buildRumorMap(UnsignedEvent rumor, String senderPub) {
  final r = NostrEvent(
    pubkey: senderPub,
    createdAt: rumor.createdAt,
    kind: rumor.kind,
    tags: rumor.tags,
    content: rumor.content,
  );
  final id = r.computeId();
  // Rumor JSON: id and standard fields, no sig (NIP-59).
  return {
    'id': id,
    'pubkey': senderPub,
    'created_at': r.createdAt,
    'kind': r.kind,
    'tags': r.tags,
    'content': r.content,
  };
}

/// NIP-59 wraps [rumor] for [recipientPubkey] into a signed kind-1059 event.
NostrEvent nip59Wrap({
  required UnsignedEvent rumor,
  required Uint8List senderPrivkey,
  required String recipientPubkey,
  int? expiration,
  List<List<String>> extraTags = const [],
  int? at,
}) {
  final senderPub = getPublicKeyHex(senderPrivkey);
  final rumorMap = _buildRumorMap(rumor, senderPub);

  // Seal (kind 13) signed by the real sender key.
  final ckSeal = nip44.getConversationKey(senderPrivkey, recipientPubkey);
  final seal = finalizeEvent(
    UnsignedEvent(
      pubkey: senderPub,
      createdAt: randomNow(at),
      kind: 13,
      tags: const [],
      content: nip44.encrypt(jsonEncode(rumorMap), ckSeal),
    ),
    senderPrivkey,
  );

  // Wrap (kind 1059) signed by a fresh ephemeral key.
  final ephSk = generatePrivateKey();
  final ckWrap = nip44.getConversationKey(ephSk, recipientPubkey);
  final tags = <List<String>>[
    ['p', recipientPubkey],
    ...extraTags,
    if (expiration != null && expiration != 0) ['expiration', '$expiration'],
  ];
  return finalizeEvent(
    UnsignedEvent(
      pubkey: getPublicKeyHex(ephSk),
      createdAt: randomNow(at),
      kind: 1059,
      tags: tags,
      content: nip44.encrypt(jsonEncode(seal.toJson()), ckWrap),
    ),
    ephSk,
  );
}

/// Hybrid PQ NIP-59: both layers key off ECDH + ML-KEM-768; local keys only, since signers can't inject a hybrid key.
NostrEvent pqNip59Wrap({
  required UnsignedEvent rumor,
  required Uint8List senderPrivkey,
  required String recipientPubkey,
  required Uint8List recipientKemPublicKey,
  int? expiration,
  List<List<String>> extraTags = const [],
  int? at,
}) {
  final senderPub = getPublicKeyHex(senderPrivkey);
  final rumorMap = _buildRumorMap(rumor, senderPub);

  final seal = finalizeEvent(
    UnsignedEvent(
      pubkey: senderPub,
      createdAt: randomNow(at),
      kind: 13,
      tags: const [],
      content: pq.pqEncrypt(jsonEncode(rumorMap), senderPrivkey, recipientPubkey,
          recipientKemPublicKey),
    ),
    senderPrivkey,
  );

  final ephSk = generatePrivateKey();
  final tags = <List<String>>[
    ['p', recipientPubkey],
    ...extraTags,
    if (expiration != null && expiration != 0) ['expiration', '$expiration'],
  ];
  return finalizeEvent(
    UnsignedEvent(
      pubkey: getPublicKeyHex(ephSk),
      createdAt: randomNow(at),
      kind: 1059,
      tags: tags,
      content: pq.pqEncrypt(jsonEncode(seal.toJson()), ephSk, recipientPubkey,
          recipientKemPublicKey),
    ),
    ephSk,
  );
}

/// pq2 gift wrap: both NIP-59 layers, layered rather than combined.
Future<NostrEvent> pq2Nip59Wrap({
  required UnsignedEvent rumor,
  required Uint8List senderPrivkey,
  required String recipientPubkey,
  required Uint8List recipientKemPublicKey,
  int? expiration,
  List<List<String>> extraTags = const [],
  int? at,
  FsPublic? fs,
}) async {
  final senderPub = getPublicKeyHex(senderPrivkey);
  final rumorMap = _buildRumorMap(rumor, senderPub);

  final seal = finalizeEvent(
    UnsignedEvent(
      pubkey: senderPub,
      createdAt: randomNow(at),
      kind: 13,
      tags: const [],
      content: await pq.pq2Encrypt(jsonEncode(rumorMap), senderPrivkey,
          recipientPubkey, recipientKemPublicKey),
    ),
    senderPrivkey,
  );

  final ephSk = generatePrivateKey();
  final tags = <List<String>>[
    ['p', recipientPubkey],
    ...extraTags,
    if (expiration != null && expiration != 0) ['expiration', '$expiration'],
  ];
  final sealJson = jsonEncode(seal.toJson());
  return _withSeal(
      finalizeEvent(
        UnsignedEvent(
          pubkey: getPublicKeyHex(ephSk),
          createdAt: randomNow(at),
          kind: 1059,
          tags: tags,
          content: fs != null
              ? await pq3Encrypt(sealJson, ephSk, recipientPubkey, fs)
              : await pq.pq2Encrypt(
                  sealJson, ephSk, recipientPubkey, recipientKemPublicKey),
        ),
        ephSk,
      ),
      seal);
}

final Expando<NostrEvent> _seals = Expando<NostrEvent>();

NostrEvent _withSeal(NostrEvent wrap, NostrEvent seal) {
  _seals[wrap] = seal;
  return wrap;
}

NostrEvent? sealOf(NostrEvent wrap) => _seals[wrap];

Future<NostrEvent> fsKeepWrap(
    NostrEvent wrap, NostrEvent seal, Uint8List recipientKemPublicKey) async {
  final to = wrap.tags.firstWhere((t) => t.length > 1 && t[0] == 'p')[1];
  final ephSk = generatePrivateKey();
  return finalizeEvent(
    UnsignedEvent(
      pubkey: getPublicKeyHex(ephSk),
      createdAt: wrap.createdAt,
      kind: 1059,
      tags: [
        for (final t in wrap.tags)
          if (t.isEmpty || t[0] != 'o') t,
        ['o', wrap.id],
      ],
      content: await pq.pq2Encrypt(
          jsonEncode(seal.toJson()), ephSk, to, recipientKemPublicKey),
    ),
    ephSk,
  );
}

/// Signer-driven wrap for local or remote signers; [recipientKemPublicKey] makes only the wrap layer hybrid.
Future<NostrEvent> nip59WrapAsync({
  required UnsignedEvent rumor,
  required EventSigner senderSigner,
  required String recipientPubkey,
  int? expiration,
  Uint8List? recipientKemPublicKey,
  bool layered = false,
  List<List<String>> extraTags = const [],
  bool bitchatTime = false,
  FsPublic? fs,
}) async {
  final senderPub = senderSigner.pubkey;
  final rumorMap = _buildRumorMap(rumor, senderPub);

  // Seal signed and encrypted by the possibly remote signer.
  final sealContent =
      await senderSigner.nip44Encrypt(recipientPubkey, jsonEncode(rumorMap));
  final seal = await senderSigner.sign(
    UnsignedEvent(
      pubkey: senderPub,
      createdAt: bitchatTime ? bitchatNow() : randomNow(),
      kind: 13,
      tags: const [],
      content: sealContent,
    ),
  );

  // Wrap uses a fresh local ephemeral key.
  final ephSk = generatePrivateKey();
  final tags = <List<String>>[
    ['p', recipientPubkey],
    ...extraTags,
    if (expiration != null && expiration != 0) ['expiration', '$expiration'],
  ];
  final sealJson = jsonEncode(seal.toJson());
  final content = recipientKemPublicKey == null
      ? nip44.encrypt(sealJson, nip44.getConversationKey(ephSk, recipientPubkey))
      : layered && fs != null
          ? await pq3Encrypt(sealJson, ephSk, recipientPubkey, fs)
          : layered
          ? await pq.pq2Encrypt(
              sealJson, ephSk, recipientPubkey, recipientKemPublicKey)
          : pq.pqEncrypt(sealJson, ephSk, recipientPubkey, recipientKemPublicKey);
  return _withSeal(
      finalizeEvent(
        UnsignedEvent(
          pubkey: getPublicKeyHex(ephSk),
          createdAt: bitchatTime ? bitchatNow() : randomNow(),
          kind: 1059,
          tags: tags,
          content: content,
        ),
        ephSk,
      ),
      seal);
}

/// Signer-driven [bitchatWrap]; seal content still needs a local key.
Future<NostrEvent> bitchatWrapAsync({
  required UnsignedEvent rumor,
  required Uint8List senderPrivkey,
  required EventSigner senderSigner,
  required String recipientPubkey,
  int? expiration,
}) async {
  // bitchat seal content is keyed by the local key; only the signature goes through the signer.
  final senderPub = senderSigner.pubkey;
  final rumorMap = _buildRumorMap(rumor, senderPub);

  final seal = await senderSigner.sign(
    UnsignedEvent(
      pubkey: senderPub,
      createdAt: bitchatNow(),
      kind: 13,
      tags: const [],
      content: await bitchat.encryptBitchat(
          jsonEncode(rumorMap), senderPrivkey, recipientPubkey),
    ),
  );

  final ephSk = generatePrivateKey();
  final tags = <List<String>>[
    ['p', recipientPubkey],
    if (expiration != null && expiration != 0) ['expiration', '$expiration'],
  ];
  return finalizeEvent(
    UnsignedEvent(
      pubkey: getPublicKeyHex(ephSk),
      createdAt: bitchatNow(),
      kind: 1059,
      tags: tags,
      content: await bitchat.encryptBitchat(
          jsonEncode(seal.toJson()), ephSk, recipientPubkey),
    ),
    ephSk,
  );
}

Future<NostrEvent> bitchatWrap({
  required UnsignedEvent rumor,
  required Uint8List senderPrivkey,
  required String recipientPubkey,
  int? expiration,
  int? at,
}) async {
  final senderPub = getPublicKeyHex(senderPrivkey);
  final rumorMap = _buildRumorMap(rumor, senderPub);

  final seal = finalizeEvent(
    UnsignedEvent(
      pubkey: senderPub,
      createdAt: bitchatNow(at),
      kind: 13,
      tags: const [],
      content: await bitchat.encryptBitchat(
          jsonEncode(rumorMap), senderPrivkey, recipientPubkey),
    ),
    senderPrivkey,
  );

  final ephSk = generatePrivateKey();
  final tags = <List<String>>[
    ['p', recipientPubkey],
    if (expiration != null && expiration != 0) ['expiration', '$expiration'],
  ];
  return finalizeEvent(
    UnsignedEvent(
      pubkey: getPublicKeyHex(ephSk),
      createdAt: bitchatNow(at),
      kind: 1059,
      tags: tags,
      content: await bitchat.encryptBitchat(
          jsonEncode(seal.toJson()), ephSk, recipientPubkey),
    ),
    ephSk,
  );
}

/// Decrypt candidate; null KEM material just never matches a `pq1.` payload.
typedef UnwrapCandidate = ({
  Uint8List sk,
  bool bitchat,
  Uint8List? kemSk,
  Uint8List? kemPk,
});

UnwrapCandidate classicalCandidate(Uint8List sk, {bool bitchat = false}) =>
    (sk: sk, bitchat: bitchat, kemSk: null, kemPk: null);

bool _isV2(String? content) => content != null && content.startsWith('v2:');

/// Unwraps [wrap] with ordered [candidates]; the payload prefix, never a tag, picks the transport.
Future<
    ({
      NostrEvent seal,
      Map<String, dynamic> rumor,
      bool isBitchat,
      bool isPq
    })?> unwrapGiftWrap(
    NostrEvent wrap, List<UnwrapCandidate> candidates,
    {List<FsDayKeys> days = const []}) async {
  if (isPq3Payload(wrap.content)) return _unwrapDayKeyed(wrap, candidates, days);
  for (final cand in candidates) {
    final sk = cand.sk;
    try {
      NostrEvent seal;
      Map<String, dynamic> rumor;
      var isBitchat = false;
      var isPq = false;

      if (pq.isPq2Payload(wrap.content)) {
        final kemSk = cand.kemSk, kemPk = cand.kemPk;
        if (kemSk == null || kemPk == null) continue;
        final self =
            pq.PqIdentity(privkey: sk, kemSecretKey: kemSk, kemPublicKey: kemPk);
        seal = NostrEvent.fromJson(
            jsonDecode(await pq.pq2Decrypt(wrap.content, wrap.pubkey, self))
                as Map<String, dynamic>);
        // A NIP-44 seal stays readable, as in the pq1 branch.
        final rumorJson = pq.isPq2Payload(seal.content)
            ? await pq.pq2Decrypt(seal.content, seal.pubkey, self)
            : nip44.decrypt(
                seal.content, nip44.getConversationKey(sk, seal.pubkey));
        rumor = jsonDecode(rumorJson) as Map<String, dynamic>;
        isPq = true;
      } else if (pq.isPqPayload(wrap.content)) {
        final kemSk = cand.kemSk, kemPk = cand.kemPk;
        if (kemSk == null || kemPk == null) continue;
        final self =
            pq.PqIdentity(privkey: sk, kemSecretKey: kemSk, kemPublicKey: kemPk);
        seal = NostrEvent.fromJson(
            jsonDecode(pq.pqDecrypt(wrap.content, wrap.pubkey, self))
                as Map<String, dynamic>);
        // Accept a NIP-44 seal too, so a wrap-only variant stays readable.
        final rumorJson = pq.isPqPayload(seal.content)
            ? pq.pqDecrypt(seal.content, seal.pubkey, self)
            : nip44.decrypt(
                seal.content, nip44.getConversationKey(sk, seal.pubkey));
        rumor = jsonDecode(rumorJson) as Map<String, dynamic>;
        isPq = true;
      } else if (cand.bitchat && _isV2(wrap.content)) {
        final sealJson =
            await bitchat.decryptBitchat(wrap.content, wrap.pubkey, sk);
        seal =
            NostrEvent.fromJson(jsonDecode(sealJson) as Map<String, dynamic>);
        final rumorJson = _isV2(seal.content)
            ? await bitchat.decryptBitchat(seal.content, seal.pubkey, sk)
            : nip44.decrypt(
                seal.content,
                nip44.getConversationKey(sk, seal.pubkey),
              );
        rumor = jsonDecode(rumorJson) as Map<String, dynamic>;
        isBitchat = true;
      } else {
        final ckWrap = nip44.getConversationKey(sk, wrap.pubkey);
        seal = NostrEvent.fromJson(
            jsonDecode(nip44.decrypt(wrap.content, ckWrap))
                as Map<String, dynamic>);
        final ckSeal = nip44.getConversationKey(sk, seal.pubkey);
        rumor = jsonDecode(nip44.decrypt(seal.content, ckSeal))
            as Map<String, dynamic>;
      }

      return (seal: seal, rumor: rumor, isBitchat: isBitchat, isPq: isPq);
    } catch (_) {
      // Try the next candidate.
    }
  }
  return null;
}

Future<
    ({
      NostrEvent seal,
      Map<String, dynamic> rumor,
      bool isBitchat,
      bool isPq
    })?> _unwrapDayKeyed(NostrEvent wrap, List<UnwrapCandidate> candidates,
        List<FsDayKeys> days) async {
  if (days.isEmpty) return null;
  final tried = <String>{};
  for (final cand in candidates) {
    final sk = cand.sk;
    final self = getPublicKeyHex(sk);
    if (!tried.add(self)) continue;
    try {
      final inner = await pq3OpenAny(wrap.content, wrap.pubkey, self, days);
      final seal = NostrEvent.fromJson(jsonDecode(nip44.decrypt(
              inner, nip44.getConversationKey(sk, wrap.pubkey)))
          as Map<String, dynamic>);
      String? rumorJson;
      if (pq.isPq2Payload(seal.content)) {
        for (final c in candidates) {
          final kemSk = c.kemSk, kemPk = c.kemPk;
          if (kemSk == null || kemPk == null) continue;
          if (getPublicKeyHex(c.sk) != self) continue;
          try {
            rumorJson = await pq.pq2Decrypt(
                seal.content,
                seal.pubkey,
                pq.PqIdentity(
                    privkey: sk, kemSecretKey: kemSk, kemPublicKey: kemPk));
            break;
          } catch (_) {}
        }
      }
      rumorJson ??= nip44.decrypt(
          seal.content, nip44.getConversationKey(sk, seal.pubkey));
      return (
        seal: seal,
        rumor: jsonDecode(rumorJson) as Map<String, dynamic>,
        isBitchat: false,
        isPq: true
      );
    } catch (_) {}
  }
  return null;
}
