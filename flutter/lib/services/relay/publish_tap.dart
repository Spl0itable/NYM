import '../../models/nostr_event.dart';

class PublishTap {
  PublishTap._();

  static void Function(NostrEvent event, int tier)? offer;

  static bool Function(NostrEvent event)? refuses;

  static bool take(NostrEvent event, {bool anon = false}) {
    if (refuses?.call(event) ?? false) return false;
    if (!anon && event.kind != 1059) offer?.call(event, 0);
    return true;
  }
}
