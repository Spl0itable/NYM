class PacketPayloadLimits {
  const PacketPayloadLimits._();

  static const int maxFramedFileBytes =
      1024 * 1024 + 18 + 0xFFFF * 2 + 16 + 8 + 8 + 64;
  static const int maxFrameOverheadBytes = 16 + 8 + 8 + 1 + 255 * 8 + 4 + 64 + 255;

  static const Set<int> _bitchatTypes = {
    0x01, 0x02, 0x03, 0x04, 0x10, 0x11, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25,
    0x26, 0x27, 0x28, 0x29, 0x2E,
  };
  static const Set<int> _nymTypes = {0x50, 0x51, 0x52, 0x53, 0x54, 0x55};

  static int maxPayloadBytes(int type) {
    switch (type) {
      case 0x11:
      case 0x22:
        return maxFramedFileBytes;
      case 0x02:
      case 0x25:
        return 128 * 1024;
      case 0x04:
      case 0x28:
      case 0x55:
        return 64 * 1024;
      case 0x21:
      case 0x56:
        return 8 * 1024;
      case 0x20:
        return 1280;
      case 0x01:
      case 0x03:
      case 0x10:
      case 0x23:
      case 0x24:
      case 0x26:
      case 0x27:
      case 0x29:
      case 0x2C:
      case 0x2D:
      case 0x2E:
        return 4 * 1024;
      case 0x51:
        return 512 * 1024;
      default:
        return 128 * 1024;
    }
  }

  static int maxDeflateRatio(int type) => type == 0x11 || type == 0x22 ? 32 : 1032;

  static int maxFrameBytes(int type) => maxPayloadBytes(type) + maxFrameOverheadBytes;

  static bool isRelayableType(int type) =>
      _bitchatTypes.contains(type) || _nymTypes.contains(type);
}
