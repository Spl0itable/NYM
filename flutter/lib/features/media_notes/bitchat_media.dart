import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';

import 'package:audioplayers/audioplayers.dart';
import 'package:crypto/crypto.dart' as hashing;
import 'package:cryptography/cryptography.dart';
import 'package:flutter/foundation.dart' show defaultTargetPlatform;
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/crypto/bitchat.dart' as bitchat;
import '../../core/theme/nym_colors.dart';
import '../i18n/i18n.dart';
import '../messages/avif.dart' show isAvifData;
import '../messages/format/message_content.dart' show ViewerItem, openMediaViewer;
import 'media_note_files.dart';
import 'media_notes.dart';
import 'voice_note_format.dart';
import 'voice_note_player.dart';

String? bitchatMediaNoteFromMarker(String content) {
  final d = bitchat.parseBitchatMediaMarker(content);
  if (d == null) return null;
  final out = attachDescriptor(
      d.url,
      MediaNote(
        kind: d.kind,
        mime: d.mime,
        size: d.size,
        bcKey: d.key,
        bcCipherHash: d.cipherHash,
        bcPlainHash: d.plainHash,
      ));
  return out.isEmpty ? null : out;
}

Future<Uint8List> openBitchatMedia(Uint8List ct, MediaNote note) async {
  final size = note.size ?? 0;
  if (!note.sealed || size <= 0 || size > bitchat.kBitchatMediaPlainMax) {
    throw const FormatException('size');
  }
  if (ct.length != size + bitchat.kBitchatMediaGcmOverhead) {
    throw const FormatException('size');
  }
  if (hashing.sha256.convert(ct).toString() != note.bcCipherHash.toLowerCase()) {
    throw const FormatException('hash');
  }
  final key = base64Url.decode(base64Url.normalize(note.bcKey));
  if (key.length != 32) throw const FormatException('key');
  final box = SecretBox(
    Uint8List.sublistView(ct, 12, ct.length - 16),
    nonce: Uint8List.sublistView(ct, 0, 12),
    mac: Mac(Uint8List.sublistView(ct, ct.length - 16)),
  );
  final List<int> clear;
  try {
    clear = await AesGcm.with256bits().decrypt(box, secretKey: SecretKey(key));
  } finally {
    key.fillRange(0, key.length, 0);
  }
  if (clear.length != size) throw const FormatException('size');
  if (hashing.sha256.convert(clear).toString() != note.bcPlainHash.toLowerCase()) {
    throw const FormatException('hash');
  }
  return Uint8List.fromList(clear);
}

typedef BitchatMediaLoader = Future<Uint8List> Function(MediaNote note);

Future<Uint8List> defaultBitchatMediaLoader(MediaNote note) async {
  final size = note.size ?? 0;
  final cap = math.min(size + bitchat.kBitchatMediaGcmOverhead,
      MediaNoteLimits.uploadMaxBytes);
  final ct = await MediaNoteFiles.fetchBounded(note.url, cap);
  return openBitchatMedia(ct, note);
}

final bitchatMediaLoaderProvider =
    Provider<BitchatMediaLoader>((ref) => defaultBitchatMediaLoader);

final Map<String, Uint8List> _openedMedia = <String, Uint8List>{};

void _remember(String hash, Uint8List bytes) {
  _openedMedia.remove(hash);
  _openedMedia[hash] = bytes;
  while (_openedMedia.length > 12) {
    _openedMedia.remove(_openedMedia.keys.first);
  }
}

class BitchatMediaCard extends ConsumerStatefulWidget {
  const BitchatMediaCard({super.key, required this.note});

  final MediaNote note;

  @override
  ConsumerState<BitchatMediaCard> createState() => _BitchatMediaCardState();
}

class _BitchatMediaCardState extends ConsumerState<BitchatMediaCard> {
  Uint8List? _bytes;
  bool _loading = false;
  bool _failed = false;
  AudioPlayer? _player;
  String? _temp;
  bool _playing = false;
  StreamSubscription<PlayerState>? _stateSub;

  bool get _voice => widget.note.kind == 'voice';

  @override
  void initState() {
    super.initState();
    _bytes = _openedMedia[widget.note.bcCipherHash];
  }

  @override
  void dispose() {
    _stateSub?.cancel();
    _player?.dispose();
    MediaNoteFiles.deleteQuietly(_temp);
    super.dispose();
  }

  Future<void> _load() async {
    if (_loading) return;
    setState(() {
      _loading = true;
      _failed = false;
    });
    Uint8List? bytes;
    try {
      bytes = await ref.read(bitchatMediaLoaderProvider)(widget.note);
      if (!_voice && isAvifData(bytes)) bytes = null;
    } catch (_) {
      bytes = null;
    }
    if (!mounted) return;
    if (bytes == null) {
      setState(() {
        _loading = false;
        _failed = true;
      });
      return;
    }
    _remember(widget.note.bcCipherHash, bytes);
    setState(() {
      _loading = false;
      _bytes = bytes;
    });
    if (_voice) await _togglePlay();
  }

  Future<void> _togglePlay() async {
    final bytes = _bytes;
    if (bytes == null) return;
    final p = _player;
    if (p != null) {
      if (_playing) {
        await p.pause();
      } else {
        await p.resume();
      }
      return;
    }
    final f = voiceFileFor(bytes, widget.note.mime, defaultTargetPlatform);
    if (f == null) {
      if (mounted) setState(() => _failed = true);
      return;
    }
    final path = await MediaNoteFiles.writeTempExt(f.bytes, f.ext);
    if (!mounted) {
      await MediaNoteFiles.deleteQuietly(path);
      return;
    }
    _temp = path;
    final player = AudioPlayer();
    _player = player;
    _stateSub = player.onPlayerStateChanged.listen((s) {
      if (mounted) setState(() => _playing = s == PlayerState.playing);
    });
    try {
      await ref.read(voiceSessionPrepProvider)();
      await player.play(DeviceFileSource(path, mimeType: f.mime));
    } catch (_) {
      if (mounted) setState(() => _failed = true);
    }
  }

  void _openPhoto(Uint8List bytes) {
    openMediaViewer(context, [ViewerItem(url: '', image: MemoryImage(bytes))], 0);
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    final bytes = _bytes;
    if (bytes != null && !_voice && !_failed) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: GestureDetector(
          onTap: () => _openPhoto(bytes),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(12),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 260, maxHeight: 320),
              child: Image.memory(bytes, fit: BoxFit.cover, gaplessPlayback: true),
            ),
          ),
        ),
      );
    }
    final label = tr(_voice ? 'Voice message' : 'Photo');
    String state = '';
    if (_failed) {
      state = tr("[Bitchat photo or voice note. Nymchat can't open it.]");
    } else if (_loading) {
      state = tr('Loading...');
    }
    final IconData icon;
    if (_voice && bytes != null) {
      icon = _playing ? Icons.pause : Icons.play_arrow;
    } else {
      icon = _voice ? Icons.mic_none : Icons.image_outlined;
    }
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: InkWell(
        key: ValueKey('bcmedia-${widget.note.bcCipherHash}'),
        borderRadius: BorderRadius.circular(12),
        onTap: _loading
            ? null
            : (bytes != null && _voice && !_failed ? _togglePlay : _load),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          decoration: BoxDecoration(
            color: c.primaryA(0.06),
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: c.primaryA(0.5)),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(icon, color: c.primary, size: 20),
              const SizedBox(width: 10),
              Flexible(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(label,
                        style: TextStyle(
                            color: c.text,
                            fontWeight: FontWeight.w600,
                            fontSize: 13)),
                    if (state.isNotEmpty)
                      Text(state,
                          style: TextStyle(color: c.textDim, fontSize: 12)),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
