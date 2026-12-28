import 'dart:convert';
import 'dart:typed_data';

class MeshProfileRequest {
  const MeshProfileRequest(
      {this.wantAvatar = true, this.wantBanner = false, this.have});

  final bool wantAvatar;
  final bool wantBanner;
  final Uint8List? have;

  static const int _flagAvatar = 0x01;
  static const int _flagBanner = 0x02;

  int get flags =>
      (wantAvatar ? _flagAvatar : 0) | (wantBanner ? _flagBanner : 0);

  Uint8List encode() => Uint8List.fromList(
      [flags, ...?have?.take(MeshProfile.hashBytes)]);

  static MeshProfileRequest decode(Uint8List data) {
    final flags = data.isEmpty ? _flagAvatar : data[0];
    return MeshProfileRequest(
      wantAvatar: (flags & _flagAvatar) != 0,
      wantBanner: (flags & _flagBanner) != 0,
      have: data.length > MeshProfile.hashBytes
          ? data.sublist(1, 1 + MeshProfile.hashBytes)
          : null,
    );
  }
}

/// Nymchat-only mesh profile TLV (`type:1 · length:2 BE · value`); bitchat ignores it.
class MeshProfile {
  MeshProfile({
    required this.nickname,
    this.nostrPubkey,
    this.avatar,
    this.avatarMime,
    this.banner,
    this.bannerMime,
    this.same = 0,
  });

  final String nickname;
  final String? nostrPubkey; // 64-hex
  final Uint8List? avatar;
  final String? avatarMime;
  final Uint8List? banner;
  final String? bannerMime;
  final int same;

  static const int hashBytes = 8;
  static const int _tNickname = 0x01;
  static const int _tNostrPubkey = 0x02;
  static const int _tSame = 0x03;
  static const int _tAvatar = 0x10;
  static const int _tAvatarMime = 0x11;
  static const int _tBanner = 0x20;
  static const int _tBannerMime = 0x21;

  Uint8List encode() {
    final out = BytesBuilder();
    void field(int type, List<int> value) {
      if (value.length > 0xFFFF) return;
      out.addByte(type);
      out.addByte((value.length >> 8) & 0xFF);
      out.addByte(value.length & 0xFF);
      out.add(value);
    }

    field(_tNickname, utf8.encode(nickname));
    if (nostrPubkey != null) field(_tNostrPubkey, utf8.encode(nostrPubkey!));
    if (same != 0) field(_tSame, [same]);
    if (avatar != null) field(_tAvatar, avatar!);
    if (avatarMime != null) field(_tAvatarMime, utf8.encode(avatarMime!));
    if (banner != null) field(_tBanner, banner!);
    if (bannerMime != null) field(_tBannerMime, utf8.encode(bannerMime!));
    return out.toBytes();
  }

  static MeshProfile? decode(Uint8List data) {
    var offset = 0;
    String? nickname;
    String? nostrPubkey;
    Uint8List? avatar;
    String? avatarMime;
    Uint8List? banner;
    String? bannerMime;
    var same = 0;

    while (offset + 3 <= data.length) {
      final type = data[offset];
      final len = (data[offset + 1] << 8) | data[offset + 2];
      offset += 3;
      if (offset + len > data.length) return null;
      final value = Uint8List.sublistView(data, offset, offset + len);
      offset += len;
      switch (type) {
        case _tNickname:
          nickname = utf8.decode(value, allowMalformed: true);
          break;
        case _tNostrPubkey:
          nostrPubkey = utf8.decode(value, allowMalformed: true);
          break;
        case _tSame:
          if (value.isNotEmpty) same = value[0];
          break;
        case _tAvatar:
          avatar = Uint8List.fromList(value);
          break;
        case _tAvatarMime:
          avatarMime = utf8.decode(value, allowMalformed: true);
          break;
        case _tBanner:
          banner = Uint8List.fromList(value);
          break;
        case _tBannerMime:
          bannerMime = utf8.decode(value, allowMalformed: true);
          break;
        default:
          break; // Forward-compatible: ignore unknown fields.
      }
    }
    if (nickname == null) return null;
    return MeshProfile(
      nickname: nickname,
      nostrPubkey: nostrPubkey,
      avatar: avatar,
      avatarMime: avatarMime,
      banner: banner,
      bannerMime: bannerMime,
      same: same,
    );
  }
}
