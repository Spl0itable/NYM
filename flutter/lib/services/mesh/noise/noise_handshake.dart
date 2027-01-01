import 'dart:convert';
import 'dart:typed_data';

import 'noise_crypto.dart';

/// Exactly 32 bytes, so the initial handshake hash is the name itself.
const String kNoiseProtocolName = 'Noise_XX_25519_ChaChaPoly_SHA256';

/// A Noise `CipherState`; with a null [k], encrypt/decrypt pass through.
class NoiseCipherState {
  NoiseCipherState([this._k]);

  Uint8List? _k;
  int _n = 0;

  bool get hasKey => _k != null;
  int get nonce => _n;

  void initializeKey(Uint8List key) {
    _k = key;
    _n = 0;
  }

  void setNonce(int n) => _n = n;

  Future<Uint8List> encryptWithAd(Uint8List ad, Uint8List plaintext) async {
    final k = _k;
    if (k == null) return plaintext;
    final ct = await NoiseCrypto.aeadEncrypt(k, _n, ad, plaintext);
    _n++;
    return ct;
  }

  Future<Uint8List> decryptWithAd(Uint8List ad, Uint8List ciphertext) async {
    final k = _k;
    if (k == null) return ciphertext;
    final pt = await NoiseCrypto.aeadDecrypt(k, _n, ad, ciphertext);
    _n++;
    return pt;
  }
}

class NoiseSymmetricState {
  NoiseSymmetricState._(this._ck, this._h, this._cipher);

  Uint8List _ck;
  Uint8List _h;
  final NoiseCipherState _cipher;

  Uint8List get handshakeHash => _h;
  bool get hasKey => _cipher.hasKey;

  factory NoiseSymmetricState.initialize(String protocolName) {
    final nameBytes = Uint8List.fromList(utf8.encode(protocolName));
    Uint8List h;
    if (nameBytes.length <= NoiseCrypto.hashLen) {
      h = Uint8List(NoiseCrypto.hashLen)
        ..setRange(0, nameBytes.length, nameBytes);
    } else {
      h = NoiseCrypto.sha256(nameBytes);
    }
    return NoiseSymmetricState._(Uint8List.fromList(h), h, NoiseCipherState());
  }

  void mixKey(Uint8List inputKeyMaterial) {
    final out = NoiseCrypto.hkdf(_ck, inputKeyMaterial, 2);
    _ck = out[0];
    _cipher.initializeKey(out[1]);
  }

  void mixHash(Uint8List data) {
    _h = NoiseCrypto.sha256(Uint8List.fromList([..._h, ...data]));
  }

  Future<Uint8List> encryptAndHash(Uint8List plaintext) async {
    final ct = await _cipher.encryptWithAd(_h, plaintext);
    mixHash(ct);
    return ct;
  }

  Future<Uint8List> decryptAndHash(Uint8List ciphertext) async {
    final pt = await _cipher.decryptWithAd(_h, ciphertext);
    mixHash(ciphertext);
    return pt;
  }

  (Uint8List, Uint8List, Uint8List?, int) snapshot() =>
      (_ck, _h, _cipher._k, _cipher._n);

  void restore((Uint8List, Uint8List, Uint8List?, int) kept) {
    _ck = kept.$1;
    _h = kept.$2;
    _cipher._k = kept.$3;
    _cipher._n = kept.$4;
  }

  (NoiseCipherState, NoiseCipherState) split() {
    final out = NoiseCrypto.hkdf(_ck, Uint8List(0), 2);
    return (NoiseCipherState(out[0]), NoiseCipherState(out[1]));
  }
}

enum _Token { e, s, ee, es, se }

/// Noise `XX` handshake with an empty prologue and no pre-message keys, matching bitchat.
class NoiseHandshakeState {
  NoiseHandshakeState._(this.isInitiator, this._sym, this._sPriv, this._sPub);

  final bool isInitiator;
  final NoiseSymmetricState _sym;

  final Uint8List _sPriv; // Local static private seed.
  final Uint8List _sPub;
  Uint8List? _ePriv; // Local ephemeral private seed.
  Uint8List? _re;
  Uint8List? _rs;

  int _msgIndex = 0;

  static const List<List<_Token>> _xxPatterns = [
    [_Token.e],
    [_Token.e, _Token.ee, _Token.s, _Token.es],
    [_Token.s, _Token.se],
  ];

  Uint8List get handshakeHash => _sym.handshakeHash;
  Uint8List? get remoteStaticPublicKey => _rs;
  bool get isComplete => _msgIndex >= _xxPatterns.length;

  factory NoiseHandshakeState.xx({
    required bool initiator,
    required Uint8List staticPrivate,
    required Uint8List staticPublic,
  }) {
    final sym = NoiseSymmetricState.initialize(kNoiseProtocolName);
    // MixHash(prologue) is mandatory even when the prologue is empty.
    sym.mixHash(Uint8List(0));
    return NoiseHandshakeState._(initiator, sym, staticPrivate, staticPublic);
  }

  /// Writes the next handshake message (empty Noise payload) and returns the bytes to transmit.
  Future<Uint8List> writeMessage() async {
    final pattern = _xxPatterns[_msgIndex];
    final buf = BytesBuilder();
    for (final token in pattern) {
      switch (token) {
        case _Token.e:
          final (priv, pub) = await NoiseCrypto.x25519Generate();
          _ePriv = priv;
          buf.add(pub);
          _sym.mixHash(pub);
          break;
        case _Token.s:
          buf.add(await _sym.encryptAndHash(_sPub));
          break;
        case _Token.ee:
          _sym.mixKey(await NoiseCrypto.dh(_ePriv!, _re!));
          break;
        case _Token.es:
          _sym.mixKey(isInitiator
              ? await NoiseCrypto.dh(_ePriv!, _rs!)
              : await NoiseCrypto.dh(_sPriv, _re!));
          break;
        case _Token.se:
          _sym.mixKey(isInitiator
              ? await NoiseCrypto.dh(_sPriv, _re!)
              : await NoiseCrypto.dh(_ePriv!, _rs!));
          break;
      }
    }
    buf.add(await _sym.encryptAndHash(Uint8List(0)));
    _msgIndex++;
    return buf.toBytes();
  }

  /// Reads a handshake message and returns its payload (empty for bitchat).
  Future<Uint8List> readMessage(Uint8List message) async {
    final kept = _sym.snapshot();
    final re = _re;
    final rs = _rs;
    try {
      return await _readMessage(message);
    } catch (_) {
      _sym.restore(kept);
      _re = re;
      _rs = rs;
      rethrow;
    }
  }

  Future<Uint8List> _readMessage(Uint8List message) async {
    final pattern = _xxPatterns[_msgIndex];
    var offset = 0;
    for (final token in pattern) {
      switch (token) {
        case _Token.e:
          _re = Uint8List.fromList(Uint8List.sublistView(
              message, offset, offset + NoiseCrypto.dhLen));
          offset += NoiseCrypto.dhLen;
          _sym.mixHash(_re!);
          break;
        case _Token.s:
          final len =
              NoiseCrypto.dhLen + (_sym.hasKey ? NoiseCrypto.tagLen : 0);
          final temp = Uint8List.fromList(
              Uint8List.sublistView(message, offset, offset + len));
          offset += len;
          _rs = await _sym.decryptAndHash(temp);
          break;
        case _Token.ee:
          _sym.mixKey(await NoiseCrypto.dh(_ePriv!, _re!));
          break;
        case _Token.es:
          _sym.mixKey(isInitiator
              ? await NoiseCrypto.dh(_ePriv!, _rs!)
              : await NoiseCrypto.dh(_sPriv, _re!));
          break;
        case _Token.se:
          _sym.mixKey(isInitiator
              ? await NoiseCrypto.dh(_sPriv, _re!)
              : await NoiseCrypto.dh(_ePriv!, _rs!));
          break;
      }
    }
    final payload = Uint8List.fromList(
        Uint8List.sublistView(message, offset, message.length));
    final clear = await _sym.decryptAndHash(payload);
    _msgIndex++;
    return clear;
  }

  /// Transport ciphers, valid only once the handshake is complete.
  (NoiseCipherState, NoiseCipherState) split() => _sym.split();
}
