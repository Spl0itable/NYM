import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/utils/nym_utils.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../i18n/i18n.dart';
import '../toasts/toast_center.dart';
import 'panic_wipe.dart';

class ProfileDraft {
  const ProfileDraft({
    this.name,
    this.about,
    this.lud16,
    this.picture,
    this.banner,
  });

  final String? name;
  final String? about;
  final String? lud16;
  final String? picture;
  final String? banner;
}

class ProfileAutoSave {
  ProfileAutoSave._(this._container);

  static final Expando<ProfileAutoSave> _byContainer = Expando();

  static ProfileAutoSave of(ProviderContainer container) =>
      _byContainer[container] ??= ProfileAutoSave._(container);

  final ProviderContainer _container;
  int _visits = 0;
  int _gen = 0;
  String _owner = '';
  String? _name;
  String? _about;
  String? _lud16;
  String? _picture;
  String? _banner;
  VoidCallback? _editor;

  bool get pending =>
      _name != null ||
      _about != null ||
      _lud16 != null ||
      _picture != null ||
      _banner != null;

  ProfileDraft? draftFor(String owner) =>
      owner.isNotEmpty && owner == _owner && pending
      ? ProfileDraft(
          name: _name,
          about: _about,
          lud16: _lud16,
          picture: _picture,
          banner: _banner,
        )
      : null;

  void attach(VoidCallback commit) => _editor = commit;

  void detach(VoidCallback commit) {
    if (_editor == commit) _editor = null;
  }

  void commitEditor() => _editor?.call();

  bool get visiting => _visits > 0;

  void opened() => _visits++;

  void closed() {
    if (_visits > 0) _visits--;
    leave();
  }

  void leave() {
    commitEditor();
    unawaited(flush());
  }

  void put(
    String owner, {
    String? name,
    String? about,
    String? lud16,
    String? picture,
    String? banner,
  }) {
    if (PanicWipe.inProgress || !_active(owner)) return;
    if (owner != _owner) _clear();
    _owner = owner;
    if (name != null) _name = name;
    if (about != null) _about = about;
    if (lud16 != null) _lud16 = lud16;
    if (picture != null) _picture = picture;
    if (banner != null) _banner = banner;
  }

  bool _active(String owner) {
    if (owner.isEmpty) return false;
    try {
      return _container.read(nostrControllerProvider).identity?.pubkey == owner;
    } catch (_) {
      return false;
    }
  }

  void supersede({required bool name}) {
    _gen++;
    _about = null;
    _lud16 = null;
    _picture = null;
    _banner = null;
    if (name) _name = null;
  }

  void _clear() {
    _name = null;
    _about = null;
    _lud16 = null;
    _picture = null;
    _banner = null;
  }

  Future<bool> flush() async {
    if (!pending) return true;
    final owner = _owner;
    final taken = ProfileDraft(
      name: _name,
      about: _about,
      lud16: _lud16,
      picture: _picture,
      banner: _banner,
    );
    _clear();
    final NostrController ctrl;
    try {
      ctrl = _container.read(nostrControllerProvider);
    } catch (_) {
      return false;
    }
    final id = ctrl.identity;
    if (PanicWipe.inProgress || id == null || id.pubkey != owner) {
      return false;
    }
    final app = _container.read(appStateProvider);
    final profile = app.users[owner]?.profile;
    final selfNym = app.selfNym.isNotEmpty ? app.selfNym : id.nym;
    final publishedNick = normalizeNym(
      splitNymSuffix(selfNym).base,
      pubkey: owner,
    );
    final publishedAbout = profile?.about ?? '';
    final publishedLud16 =
        ctrl.ownLightningAddress ?? profile?.lightningAddress ?? '';
    final name = taken.name != null && taken.name != publishedNick
        ? taken.name
        : null;
    final about = taken.about ?? publishedAbout;
    final lud16 = taken.lud16 ?? publishedLud16;
    final picture = taken.picture ?? profile?.picture;
    final banner = taken.banner ?? profile?.banner;
    if (name == null &&
        about == publishedAbout &&
        lud16 == publishedLud16 &&
        (picture ?? '') == (profile?.picture ?? '') &&
        (banner ?? '') == (profile?.banner ?? '')) {
      return true;
    }
    final gen = _gen;
    bool ok;
    try {
      ok = await ctrl.saveProfile(
        name: name,
        about: about,
        picture: picture,
        banner: banner,
        lud16: lud16,
      );
    } catch (_) {
      ok = false;
    }
    if (!ok && !PanicWipe.inProgress) {
      if (_owner == owner && _gen == gen) {
        _name ??= taken.name;
        _about ??= taken.about;
        _lud16 ??= taken.lud16;
        _picture ??= taken.picture;
        _banner ??= taken.banner;
      }
      showToast(tr('Could not save profile'));
    }
    return ok;
  }
}
