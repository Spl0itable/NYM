import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../state/settings_provider.dart';

import '../toasts/toast_center.dart';
import 'pq_root.dart';
import '../../core/crypto/pq.dart' as pq;
import '../../core/crypto/bech32_codec.dart';
import '../../core/crypto/key_format.dart';
import '../../core/theme/nym_a11y.dart';
import '../../core/theme/nym_colors.dart';
import '../../core/utils/nym_utils.dart';
import '../../core/theme/nym_metrics.dart';
import '../../core/utils/secret_screen.dart';
import '../../services/nostr/nym_generator.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../../widgets/common/app_dialog.dart';
import '../../widgets/common/nym_label.dart';
import '../../widgets/common/dialog_button.dart';
import '../../widgets/common/nym_avatar.dart';
import '../../widgets/nym_icons.dart';
import '../share/share_sheet.dart';
import '../../widgets/common/nym_sheet.dart';
import '../ecash/ecash_service.dart';
import '../i18n/i18n.dart';
import '../accounts/account_host.dart';
import '../accounts/account_logic.dart' show AccountLogic;
import '../accounts/account_switcher.dart'
    show accountKeyText, accountLandingText, accountRemoveText;
import '../backup/backup_ui.dart';
import '../settings/settings_widgets.dart' show FormGroup;
import 'dev_nsec_modal.dart';
import 'key_backup/key_backup_actions.dart';
import 'modal_chrome.dart';
import 'profile_autosave.dart';
import 'nym_identicon.dart';
import '../../widgets/common/nym_field.dart';
import '../../widgets/common/hit_slop.dart';
import '../media_notes/profile_image.dart';
import '../messages/avif_guard.dart' show avifUploadRefusal;
import '../messages/inline_network_image.dart' show InlineNetworkImage;

class NickEditModal extends ConsumerStatefulWidget {
  const NickEditModal({super.key, this.embedded = false});

  final bool embedded;

  static Future<void> open(BuildContext context) {
    return showNymSheet<void>(
      context,
      (_) => const NickEditModal(),
      barrierColor: Colors.black.withValues(alpha: 0.7),
    );
  }

  @override
  ConsumerState<NickEditModal> createState() => _NickEditModalState();
}

class _NickEditModalState extends ConsumerState<NickEditModal> {
  late final TextEditingController _nick;
  late final ProfileAutoSave _auto;
  final FocusNode _nickFocus = FocusNode();
  final FocusNode _bioFocus = FocusNode();
  final FocusNode _lightningFocus = FocusNode();
  String? _refusedNick;
  bool _closing = false;
  late final TextEditingController _bio;
  late final TextEditingController _lightning;

  /// Originals so `_save` writes only changed fields and never blanks an existing value.
  String _originalBio = '';
  String _originalLightning = '';
  String _originalNick = '';
  String _publishedNick = '';

  /// Hosted avatar/banner URLs, re-published on every save since kind 0 is a full replacement; never `file://`.
  String? _currentAvatarUrl;
  String? _currentBannerUrl;

  /// Values at open, so "Remove" reverts a fresh pick instead of blanking the avatar.
  String? _origAvatarUrl;
  String? _origBannerUrl;

  /// Local preview paths for the on-screen thumbnail only.
  String? _avatarPath;
  String? _bannerPath;
  String? _bannerPick;
  String _owner = '';

  /// Upload progress state: bar visibility, label, and fill fraction.
  bool _uploading = false;
  String _uploadLabel = 'Uploading…';
  double _uploadProgress = 0;

  bool _nsecVisible = false;
  bool _pqRootVisible = false;
  final TextEditingController _pqRootLink = TextEditingController();
  String? _pqRootLinkStatus;
  bool _pqRootLinking = false;
  final TextEditingController _pqRootReplace = TextEditingController();
  String? _pqRootReplaceStatus;
  bool _pqRootReplacing = false;
  bool _pqRootReplaceOpen = false;
  bool _saving = false;



  /// Full-pubkey display form, shared app-wide with the context menu.
  PubkeyFormat _pubkeyFormat = PubkeyFormat.npub;

  @override
  void initState() {
    super.initState();
    SharedPreferences.getInstance().then((prefs) {
      if (!mounted) return;
      final stored = readPubkeyFormat(prefs);
      if (stored != _pubkeyFormat) setState(() => _pubkeyFormat = stored);
    });
    final id = ref.read(nostrControllerProvider).identity;
    _owner = id?.pubkey ?? '';
    _auto =
        ProfileAutoSave.of(ProviderScope.containerOf(context, listen: false));
    final draft = _auto.draftFor(_owner);
    // Prefer the live `selfNym` (updated from the saved profile) over the derived ephemeral nym.
    final selfNym = ref.read(appStateProvider).selfNym;
    final nym = selfNym.isNotEmpty ? selfNym : (id?.nym ?? '');
    _publishedNick = normalizeNym(splitNymSuffix(nym).base, pubkey: _owner);
    _originalNick = draft?.name ?? _publishedNick;
    _nick = TextEditingController(text: _originalNick);

    // Pre-fill bio and lightning so saving can't silently blank them.
    final profile = id != null
        ? ref.read(appStateProvider).users[id.pubkey]?.profile
        : null;
    _originalBio = draft?.about ?? profile?.about ?? '';
    _originalLightning = draft?.lud16 ??
        ref.read(nostrControllerProvider).ownLightningAddress ??
        profile?.lightningAddress ??
        '';
    _currentAvatarUrl = draft?.picture ?? profile?.picture;
    _currentBannerUrl = draft?.banner ?? profile?.banner;
    if (_currentAvatarUrl == '') _currentAvatarUrl = null;
    if (_currentBannerUrl == '') _currentBannerUrl = null;
    _origAvatarUrl = _currentAvatarUrl;
    _origBannerUrl = _currentBannerUrl;
    _bio = TextEditingController(text: _originalBio);
    _lightning = TextEditingController(text: _originalLightning);
    if (widget.embedded) {
      _auto.attach(_commitAll);
      _nickFocus.addListener(_onNickFocus);
      _bioFocus.addListener(_onBioFocus);
      _lightningFocus.addListener(_onLightningFocus);
    }
  }

  bool get _canPrompt {
    if (!mounted || _closing) return false;
    return ModalRoute.isCurrentOf(context) ?? true;
  }

  void _onNickFocus() {
    if (!_nickFocus.hasFocus) unawaited(_commitNick(prompt: _canPrompt));
  }

  void _onBioFocus() {
    if (!_bioFocus.hasFocus) _commitBio();
  }

  void _onLightningFocus() {
    if (!_lightningFocus.hasFocus) _commitLightning();
  }

  void _commitAll() {
    unawaited(_commitNick(prompt: false));
    _commitBio();
    _commitLightning();
  }

  Future<void> _commitNick({required bool prompt}) async {
    if (!widget.embedded || _owner.isEmpty) return;
    final next = normalizeNym(_nick.text, pubkey: _owner);
    if (next.isEmpty || next == _originalNick) return;
    if (isReservedNick(next, pubkey: _owner)) {
      if (!prompt || _refusedNick == next) return;
      _refusedNick = next;
      final verified = await DevNsecModal.open(context);
      if (!mounted || _closing || verified == null) return;
    }
    _originalNick = next;
    _auto.put(_owner, name: next);
  }

  void _commitBio() {
    if (!widget.embedded || _owner.isEmpty || _bio.text == _originalBio) {
      return;
    }
    _originalBio = _bio.text;
    _auto.put(_owner, about: _bio.text.trim());
  }

  void _commitLightning() {
    if (!widget.embedded ||
        _owner.isEmpty ||
        _lightning.text == _originalLightning) {
      return;
    }
    _originalLightning = _lightning.text;
    _auto.put(_owner, lud16: _lightning.text.trim());
  }

  @override
  void dispose() {
    if (widget.embedded) {
      _closing = true;
      _nickFocus.removeListener(_onNickFocus);
      _bioFocus.removeListener(_onBioFocus);
      _lightningFocus.removeListener(_onLightningFocus);
      _auto.detach(_commitAll);
      _commitAll();
    }
    _nickFocus.dispose();
    _bioFocus.dispose();
    _lightningFocus.dispose();
    _nick.dispose();
    _bio.dispose();
    _lightning.dispose();
    _pqRootLink.dispose();
    _pqRootReplace.dispose();
    super.dispose();
  }

  String get _pubkey =>
      ref.read(nostrControllerProvider).identity?.pubkey ?? '';

  String get _suffix {
    final pk = _pubkey;
    return pk.length >= 4 ? '#${pk.substring(pk.length - 4)}' : '';
  }

  @override
  Widget build(BuildContext context) {
    final c = context.nym;
    if (widget.embedded) return _embeddedForm(c);
    final media = MediaQuery.of(context);
    final keyboardInset = media.viewInsets.bottom;
    final content = SingleChildScrollView(
      key: const ValueKey('nickEditScroll'),
      child: Stack(
        children: [
          Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              NymSheetDragRegion(inScroll: true, child: _modalHeader(c)),
              Padding(
                padding: const EdgeInsets.all(20),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: _formGroups(c),
                ),
              ),
              _actions(c),
              _logoutRow(c),
            ],
          ),
          ModalChrome.closeChip(c, () => Navigator.of(context).pop()),
        ],
      ),
    );
    return NymDiscardGuard(
      isDirty: () => _dirty,
      child: nymSheetOr(
        context,
        content,
        (_) => Center(
          child: AnimatedPadding(
            duration: const Duration(milliseconds: 150),
            curve: Curves.easeOut,
            padding: EdgeInsets.only(
              left: 20,
              right: 20,
              top: 20,
              bottom: 20 + keyboardInset,
            ),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 500),
              child: Material(
                color: Colors.transparent,
                child: ModalChrome.box(
                  c,
                  child: ConstrainedBox(
                    constraints: BoxConstraints(
                      maxHeight: (media.size.height - keyboardInset) * 0.9,
                    ),
                    child: content,
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  bool get _dirty =>
      !_saving &&
      (_nick.text.trim() != _originalNick.trim() ||
          _bio.text != _originalBio ||
          _lightning.text != _originalLightning ||
          _avatarPath != null ||
          _bannerPath != null ||
          _currentAvatarUrl != _origAvatarUrl ||
          _currentBannerUrl != _origBannerUrl ||
          _pqRootLink.text.isNotEmpty ||
          _pqRootReplace.text.isNotEmpty);

  // Full width and left-aligned, never centered.
  Widget _modalHeader(NymColors c) => Container(
        width: double.infinity,
        padding: const EdgeInsets.fromLTRB(24, 22, 56, 14),
        decoration: BoxDecoration(
          border: Border(bottom: BorderSide(color: c.glassBorder)),
        ),
        child: FitWordsText(
          tr("View or Edit Nym's Details").toUpperCase(),
          style: TextStyle(
            color: c.primary,
            fontSize: 22,
            fontWeight: FontWeight.w700,
            letterSpacing: 1.5,
          ),
        ),
      );

  Widget _label(NymColors c, String text) => Padding(
        padding: const EdgeInsets.only(bottom: 6),
        child: Text(
          text,
          style: TextStyle(
            color: c.text,
            fontSize: 12,
            fontWeight: FontWeight.w600,
          ),
        ),
      );

  Widget _hint(NymColors c, String text) => Padding(
        padding: const EdgeInsets.only(top: 6),
        child: Text(text, style: TextStyle(color: c.textDim, fontSize: 11)),
      );

  Widget _nicknameGroup(NymColors c) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _label(c, tr('Nickname')),
        TextField(
          controller: _nick,
          focusNode: _nickFocus,
          onSubmitted: widget.embedded
              ? (_) => unawaited(_commitNick(prompt: _canPrompt))
              : null,
          maxLength: 20,
          inputFormatters: const [NymLengthFormatter()],
          buildCounter: (_,
                  {required currentLength, required isFocused, maxLength}) =>
              null,
          onChanged: (_) => setState(() {}),
          style: TextStyle(color: c.inputText, fontSize: 14),
          decoration: NymField.decoration(c,
              hint: tr('Enter new nym'),
              fontSize: 14,
              contentPadding:
                  const EdgeInsets.symmetric(horizontal: 12, vertical: 11),
              minHeight: largeFieldMin(context),
              suffixIcon: Padding(
                padding: const EdgeInsets.only(left: 4, right: 12),
                child: Text(
                  _suffix,
                  style: nymSuffixStyleOf(
                      context, TextStyle(color: c.inputText, fontSize: 14)),
                ),
              ),
              suffixIconConstraints:
                  const BoxConstraints(minWidth: 0, minHeight: 0)),
        ),
        Align(
          alignment: Alignment.centerRight,
          child: Text(
            '${nymGraphemes(_nick.text)}/20',
            style: TextStyle(color: c.textDim, fontSize: 11),
          ),
        ),
      ],
    );
  }

  /// Full pubkey panel above the nickname field, explaining where the `#suffix` comes from.
  Widget _pubkeySlideout(NymColors c) {
    // Same app-wide npub/hex preference as the context menu.
    final isNpub = _pubkeyFormat == PubkeyFormat.npub;
    final pk = formatPubkeyForDisplay(_pubkey, _pubkeyFormat);
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.04),
        borderRadius: NymRadius.rsm,
        border: Border.all(color: c.glassBorder),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
              isNpub
                  ? tr('Full Public Key (npub)')
                  : tr('Full Public Key (hex)'),
              style: TextStyle(
                  color: c.text, fontSize: 12, fontWeight: FontWeight.w600)),
          const SizedBox(height: 6),
          Text(
            tr('A "pubkey" aka "public key" is one half of a keypair: your '
                'public key identifies you to everyone, like a username, while '
                'your private key proves you are really you, like a password. '
                'Others use this pubkey to find you on Nymchat, and you use '
                'theirs to find them. The same key has two formats — npub '
                'and hex — and they are interchangeable. The four characters '
                'after the # in a nickname are the last four of the hex '
                'format.'),
            style: TextStyle(color: c.textDim, fontSize: 11, height: 1.4),
          ),
          const SizedBox(height: 8),
          // The key gets the full width, with the controls below it.
          _largeSlop(SelectableText(
            pk,
            style: TextStyle(
              color: c.text,
              fontFamily: 'monospace',
              fontSize: 11,
            ),
          )),
          const SizedBox(height: 10),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              _smallButton(
                c,
                isNpub ? tr('Copy npub') : tr('Copy hex pubkey'),
                () => _copyToClipboard(
                    pk, isNpub ? tr('npub copied') : tr('Pubkey copied')),
              ),
              _smallButton(
                c,
                isNpub ? tr('Show hex') : tr('Show npub'),
                _togglePubkeyFormat,
                icon: NymIcons.ctxSwapFormat,
              ),
              KeyedSubtree(
                key: const ValueKey('profile-share'),
                child: _smallButton(
                  c,
                  tr('Share profile'),
                  () => unawaited(ShareSheet.openOwnProfile(context)),
                  icon: NymIcons.shareNodes,
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }

  /// Flip npub/hex and persist so the context menu agrees.
  Future<void> _togglePubkeyFormat() async {
    final next = _pubkeyFormat == PubkeyFormat.npub
        ? PubkeyFormat.hex
        : PubkeyFormat.npub;
    setState(() => _pubkeyFormat = next);
    final prefs = await SharedPreferences.getInstance();
    await writePubkeyFormat(prefs, next);
    if (!mounted) return;
    try {
      ProviderScope.containerOf(context, listen: false)
          .read(settingsProvider.notifier)
          .notePrefChanged('pubkeyFormat');
    } catch (_) {}
  }

  Widget _avatarGroup(NymColors c) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _label(c, tr('Avatar')),
        Row(
          children: [
            // A circle with a 2px glass border.
            Container(
              width: 64,
              height: 64,
              clipBehavior: Clip.antiAlias,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: Colors.white.withValues(alpha: 0.04),
                border: Border.all(color: c.glassBorder, width: 2),
              ),
              child: SizedBox(
                width: 64,
                height: 64,
                child: _avatarPath != null
                    ? Image.file(File(_avatarPath!), fit: BoxFit.cover)
                    : (_currentAvatarUrl != null &&
                            _currentAvatarUrl!.isNotEmpty
                        ? NymAvatar(
                            seed: _pubkey,
                            size: 64,
                            imageUrl: _currentAvatarUrl,
                          )
                        : NymIdenticon(seed: _pubkey, size: 64)),
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      _smallButton(
                          c, tr('Change photo'), () => _pickImage(true)),
                      if (_avatarPath != null) ...[
                        _smallButton(
                          c,
                          tr('Remove'),
                          () {
                            setState(() {
                              _avatarPath = null;
                              _currentAvatarUrl = _origAvatarUrl;
                            });
                            if (widget.embedded) {
                              _auto.put(_owner, picture: _origAvatarUrl ?? '');
                            }
                          },
                          danger: true,
                        ),
                      ],
                    ],
                  ),
                  if (_uploading && _uploadLabel == 'Uploading avatar…')
                    _uploadProgressBar(c),
                ],
              ),
            ),
          ],
        ),
      ],
    );
  }

  Widget _bannerGroup(NymColors c) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _label(c, tr('Banner')),
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            _bannerPreview(c),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      _smallButton(
                          c, tr('Choose banner'), () => _pickImage(false)),
                      if (_bannerPath != null) ...[
                        _smallButton(
                            c,
                            tr('Remove'),
                            () {
                              setState(() {
                                _bannerPath = null;
                                _currentBannerUrl = _origBannerUrl;
                              });
                              if (widget.embedded) {
                                _auto.put(_owner, banner: _origBannerUrl ?? '');
                              }
                            },
                            danger: true),
                      ],
                    ],
                  ),
                  if (_uploading && _uploadLabel == 'Uploading banner…')
                    _uploadProgressBar(c),
                ],
              ),
            ),
          ],
        ),
      ],
    );
  }

  Widget _bannerPreview(NymColors c) {
    final own = _owner.isNotEmpty && _pubkey == _owner;
    final local = own ? _bannerPick ?? _bannerPath : null;
    final remote =
        own && local == null ? proxiedAvatarUrl(_currentBannerUrl) : null;
    final broken = Center(
      key: const ValueKey('nickBannerError'),
      child: Opacity(
        opacity: 0.6,
        child: Icon(Icons.broken_image_outlined, size: 16, color: c.textDim),
      ),
    );
    final Widget image;
    if (local != null) {
      image = Image.file(
        File(local),
        key: const ValueKey('nickBannerLocal'),
        fit: BoxFit.cover,
        width: 140,
        height: 48,
        errorBuilder: (_, _, _) => broken,
      );
    } else if (remote != null) {
      image = InlineNetworkImage(
        key: ValueKey('nickBannerImage:$remote'),
        url: remote,
        width: 140,
        height: 48,
        fit: BoxFit.cover,
        placeholder: const SizedBox.expand(key: ValueKey('nickBannerLoading')),
        errorChild: broken,
      );
    } else {
      image = Center(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 6),
          child: FittedBox(
            fit: BoxFit.scaleDown,
            child: Opacity(
              opacity: 0.6,
              child: Text(
                tr('No banner set'),
                style: TextStyle(color: c.textDim, fontSize: 11),
              ),
            ),
          ),
        ),
      );
    }
    return Container(
      key: const ValueKey('nickBannerPreview'),
      width: 140,
      height: 48,
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.04),
        borderRadius: NymRadius.rxs,
        border: Border.all(color: c.glassBorder),
      ),
      child: Stack(
        fit: StackFit.expand,
        children: [
          image,
          if (_bannerPick != null)
            ColoredBox(
              key: const ValueKey('nickBannerUploading'),
              color: Colors.black.withValues(alpha: 0.4),
              child: Center(
                child: SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(
                      strokeWidth: 2, color: c.primary),
                ),
              ),
            ),
        ],
      ),
    );
  }

  Widget _uploadProgressBar(NymColors c) {
    return Padding(
      padding: const EdgeInsets.only(top: 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(_uploadLabel, style: TextStyle(color: c.textDim, fontSize: 12)),
          const SizedBox(height: 6),
          ClipRRect(
            borderRadius: const BorderRadius.all(Radius.circular(10)),
            child: Container(
              height: 6,
              color: Colors.white.withValues(alpha: 0.05),
              child: Align(
                alignment: Alignment.centerLeft,
                child: FractionallySizedBox(
                  widthFactor: _uploadProgress.clamp(0.0, 1.0),
                  child: Container(
                    decoration: BoxDecoration(
                      borderRadius: const BorderRadius.all(Radius.circular(10)),
                      gradient:
                          LinearGradient(colors: [c.primary, c.secondary]),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _bioGroup(NymColors c) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _label(c, tr('Bio')),
        TextField(
          controller: _bio,
          textCapitalization: TextCapitalization.sentences,
          focusNode: _bioFocus,
          maxLength: 150,
          maxLines: 3,
          onChanged: (_) => setState(() {}),
          buildCounter: (_,
                  {required currentLength, required isFocused, maxLength}) =>
              null,
          style: TextStyle(color: c.inputText, fontSize: 14),
          decoration: NymField.decoration(c,
              hint: tr('Tell people a bit about yourself...'),
              fontSize: 14,
              isDense: false),
        ),
        Align(
          alignment: Alignment.centerRight,
          child: Text('${_bio.text.length}/150',
              style: TextStyle(color: c.textDim, fontSize: 11)),
        ),
        _hint(c, tr('Short bio shown on your profile (max 150 characters)')),
      ],
    );
  }

  Widget _lightningGroup(NymColors c) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _label(c, tr('Bitcoin Lightning Address')),
        TextField(
          controller: _lightning,
          focusNode: _lightningFocus,
          onSubmitted: widget.embedded ? (_) => _commitLightning() : null,
          style: TextStyle(color: c.inputText, fontSize: 14),
          decoration: NymField.decoration(c,
              hint: 'your@lightning-address.com',
              fontSize: 14,
              minHeight: largeFieldMin(context),
              contentPadding:
                  const EdgeInsets.symmetric(horizontal: 12, vertical: 11)),
        ),
        _hint(c, tr('Your Bitcoin Lightning address for receiving zaps')),
      ],
    );
  }

  Widget _privkeyGroup(NymColors c) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: c.warning.withValues(alpha: 0.08),
            borderRadius: NymRadius.rsm,
            border: Border.all(color: c.warning.withValues(alpha: 0.3)),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  NymSvgIcon(NymIcons.warningTriangle,
                      size: 16, color: c.warning),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      tr('Your private key (nsec) is like a password for your '
                          'Nym identity. Anyone with access to it can post as you '
                          'and read your encrypted messages. Never share it.'),
                      style: TextStyle(color: c.text, fontSize: 11),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              // The nsec reveals on a plain toggle with no hold gate.
              _nsecRow(c),
              const SizedBox(height: 16),
              _pqRootRow(c),
              if (!widget.embedded && canShowKeyBackup(ref)) ...[
                const SizedBox(height: 16),
                const KeyBackupActions(),
              ],
            ],
          ),
        ),
      ],
    );
  }

  /// Recovery code row; without it another device can't read quantum-resistant messages.
  Widget _pqRootRow(NymColors c) {
    final ctrl = ref.read(nostrControllerProvider);
    final code = ctrl.pqRootCode;
    return code == null ? _pqRootLinkRow(c) : _pqRootCodeRow(c, code);
  }

  Widget _pqRootCodeRow(NymColors c, String code) {
    final display = _pqRootVisible ? code : '•' * code.length.clamp(8, 24);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (_pqRootVisible) const SecretGuard(),
        Text(tr('Post-quantum recovery code'),
            style: TextStyle(color: c.text, fontSize: 12)),
        const SizedBox(height: 4),
        Text(
          tr('This code, not your nsec, is what makes your messages '
              'quantum-resistant. Copy it to any other device you use this '
              'account on. Store it with your nsec and never share it.'),
          style: TextStyle(color: c.textDim, fontSize: 11),
        ),
        const SizedBox(height: 6),
        Row(
          children: [
            Expanded(
              child: Container(
                padding:
                    const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                decoration: BoxDecoration(
                  color: Colors.white.withValues(alpha: 0.05),
                  borderRadius: NymRadius.rxs,
                  border: Border.all(color: c.glassBorder),
                ),
                child: Text(
                  display,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                      color: c.inputText, fontFamily: 'monospace', fontSize: 12),
                ),
              ),
            ),
            IconButton(
              tooltip: tr('Show/hide'),
              icon: NymSvgIcon(NymIcons.nsecEye, size: 18, color: c.textDim),
              onPressed: () =>
                  setState(() => _pqRootVisible = !_pqRootVisible),
            ),
            IconButton(
              tooltip: tr('Copy'),
              icon: NymSvgIcon(NymIcons.ctxCopy, size: 16, color: c.textDim),
              onPressed: () => _copyToClipboard(
                  code, tr('Post-quantum recovery code copied'),
                  secret: true),
            ),
          ],
        ),
        // The fingerprint lets devices be compared without revealing the code and confirms a paste took.
        if (_pqRootFingerprint != null) ...[
          const SizedBox(height: 6),
          Text(
            tr('Fingerprint: {fp}', {'fp': _pqRootFingerprint!}),
            style: TextStyle(
                color: c.textDim, fontFamily: 'monospace', fontSize: 11),
          ),
        ],
        const SizedBox(height: 6),
        _pqRootReplaceRow(c),
      ],
    );
  }

  Widget _pqRootReplaceRow(NymColors c) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _largeSlop(InkWell(
          onTap: () =>
              setState(() => _pqRootReplaceOpen = !_pqRootReplaceOpen),
          child: Text(
            tr('Replace with a different code'),
            style: TextStyle(color: c.primary, fontSize: 11),
          ),
        )),
        if (_pqRootReplaceOpen) ...[
          const SizedBox(height: 4),
          Text(
            tr('If this device created a new code by mistake and you still '
                'have your previous nympq1… code, paste it here to make it '
                'this account\u2019s recovery code again, on this device and '
                'in your synced account record.'),
            style: TextStyle(color: c.textDim, fontSize: 11),
          ),
          const SizedBox(height: 6),
          Row(
            children: [
              Expanded(
                child: TextField(
                  controller: _pqRootReplace,
                  autocorrect: false,
                  enableSuggestions: false,
                  style: TextStyle(
                      color: c.inputText,
                      fontFamily: 'monospace',
                      fontSize: 12),
                  decoration: NymField.decoration(c,
                      hint: 'nympq1…',
                      fontSize: 12,
                      minHeight: largeFieldMin(context),
                      contentPadding: const EdgeInsets.symmetric(
                          horizontal: 12, vertical: 10)),
                ),
              ),
              const SizedBox(width: 8),
              TextButton(
                onPressed: _pqRootReplacing ? null : _replacePqRoot,
                child: Text(tr('Replace'),
                    style: TextStyle(color: c.primary, fontSize: 12)),
              ),
            ],
          ),
          if (_pqRootReplaceStatus != null) ...[
            const SizedBox(height: 4),
            Text(_pqRootReplaceStatus!,
                style: TextStyle(color: c.textDim, fontSize: 11)),
          ],
        ],
      ],
    );
  }

  Future<void> _replacePqRoot() async {
    final code = _pqRootReplace.text.trim();
    if (code.isEmpty) return;
    final ctrl = ref.read(nostrControllerProvider);
    final verdict = ctrl.pqRootLinkVerdict(code);
    if (verdict == 'invalid') {
      setState(() => _pqRootReplaceStatus =
          tr('That is not a valid nympq1… code. Check it and try again.'));
      return;
    }
    if (ctrl.pqRootCode == code) {
      setState(() => _pqRootReplaceStatus =
          tr('This device already uses that code.'));
      return;
    }
    final confirmed = await _confirmPqRootReplace();
    if (!confirmed || !mounted) return;
    setState(() {
      _pqRootReplacing = true;
      _pqRootReplaceStatus = tr('Replacing…');
    });
    final ok = await ctrl.replacePqRootWithCode(code);
    if (!mounted) return;
    setState(() {
      _pqRootReplacing = false;
      _pqRootReplaceStatus = ok
          ? tr('Replaced. This account now uses the code you pasted.')
          : tr('The code could not be saved to your account right now. '
              'Check your connection and try again.');
      if (ok) {
        _pqRootReplace.clear();
        _pqRootReplaceOpen = false;
      }
    });
  }

  Future<bool> _confirmPqRootReplace() => showAppConfirm(
        context,
        tr('This replaces the recovery code this account uses with the one '
            'you pasted, on this device and in your synced account record.'
            '\n\nEvery other device on this account will then need the '
            'pasted code. Messages sealed to the current code stay readable '
            'only on devices that still hold it.\n\nReplace the recovery '
            'code?'),
        title: tr('Replace the recovery code?'),
        okLabel: tr('Replace'),
        danger: true,
      );

  /// Short public fingerprint of the held root, or null.
  String? get _pqRootFingerprint {
    final code = ref.read(nostrControllerProvider).pqRootCode;
    if (code == null) return null;
    final bytes = pqRootFromCode(code);
    return bytes == null ? null : pq.pqRootFingerprint(bytes);
  }

  Widget _pqRootLinkRow(NymColors c) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        ValueListenableBuilder<TextEditingValue>(
          valueListenable: _pqRootLink,
          builder: (_, value, _) => value.text.trim().isEmpty
              ? const SizedBox.shrink()
              : const SecretGuard(),
        ),
        Text(tr('Post-quantum recovery code'),
            style: TextStyle(color: c.text, fontSize: 12)),
        const SizedBox(height: 4),
        Text(
          ref.read(nostrControllerProvider).pqRootRowUnreadable
              ? tr('This account\u2019s recovery-code record could not be '
                  'read on this device. Paste your nympq1… code to restore '
                  'it for this account.')
              : tr('This device has no recovery code yet. Paste the one from a '
                  'device that already has it — you will find it in this same '
                  'panel there — so both can read the same quantum-resistant '
                  'messages.'),
          style: TextStyle(color: c.textDim, fontSize: 11),
        ),
        const SizedBox(height: 6),
        Row(
          children: [
            Expanded(
              child: TextField(
                controller: _pqRootLink,
                autocorrect: false,
                enableSuggestions: false,
                style: TextStyle(
                    color: c.inputText, fontFamily: 'monospace', fontSize: 12),
                decoration: NymField.decoration(c,
                    hint: 'nympq1…',
                    fontSize: 12,
                    minHeight: largeFieldMin(context),
                    contentPadding: const EdgeInsets.symmetric(
                        horizontal: 12, vertical: 10)),
              ),
            ),
            const SizedBox(width: 8),
            TextButton(
              onPressed: _pqRootLinking ? null : _linkPqRoot,
              child: Text(tr('Link'),
                  style: TextStyle(color: c.primary, fontSize: 12)),
            ),
          ],
        ),
        if (_pqRootLinkStatus != null) ...[
          const SizedBox(height: 4),
          Text(_pqRootLinkStatus!,
              style: TextStyle(color: c.textDim, fontSize: 11)),
        ],
      ],
    );
  }

  Future<void> _linkPqRoot() async {
    final code = _pqRootLink.text.trim();
    if (code.isEmpty) return;
    final ctrl = ref.read(nostrControllerProvider);
    if (ctrl.pqRootLinkVerdict(code) == 'mismatch') {
      setState(() => _pqRootLinkStatus = tr(
          'That code does not match this account\u2019s current recovery code.'));
      final replace = await showAppConfirm(
        context,
        tr('This code does not match the recovery code the account currently '
            'uses.\n\nIf the current code was created by mistake, you can '
            'replace it with this one. Every device on this account will then '
            'need this code, and messages sealed to the current code will only '
            'stay readable on devices that still hold it.\n\nReplace the '
            'account\u2019s recovery code with the one you pasted?'),
        title: tr('Replace the recovery code?'),
        okLabel: tr('Replace'),
        danger: true,
      );
      if (!replace || !mounted) return;
      setState(() => _pqRootLinking = true);
      final replaced = await ctrl.replacePqRootWithCode(code);
      if (!mounted) return;
      setState(() {
        _pqRootLinking = false;
        _pqRootLinkStatus = replaced
            ? tr('Replaced. This account now uses the code you pasted.')
            : tr('The code could not be saved to your account right now. '
                'Check your connection and try again.');
        if (replaced) _pqRootLink.clear();
      });
      return;
    }
    setState(() => _pqRootLinking = true);
    final ok = await ctrl.linkPqRootFromCode(code);
    if (!mounted) return;
    setState(() {
      _pqRootLinking = false;
      _pqRootLinkStatus = ok
          ? tr('Linked. This device can now read your quantum-resistant '
              'messages.')
          : tr('That code does not match this account. Check it and try '
              'again.');
      if (ok) _pqRootLink.clear();
    });
  }

  Widget _nsecRow(NymColors c) {
    final id = ref.read(nostrControllerProvider).identity;
    String nsec = '';
    if (id?.privkey != null) {
      try {
        nsec = encodeNsecBytes(id!.privkey!);
      } catch (_) {}
    }
    final display = nsec.isEmpty
        ? tr('No local private key (delegated signer)')
        : (_nsecVisible ? nsec : '•' * (nsec.length.clamp(8, 24)));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (_nsecVisible && nsec.isNotEmpty) const SecretGuard(),
        Text(tr('nsec (Nostr Private Key)'),
            style: TextStyle(color: c.text, fontSize: 12)),
        const SizedBox(height: 6),
        Row(
          children: [
            Expanded(
              child: Container(
                padding:
                    const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                decoration: BoxDecoration(
                  color: Colors.white.withValues(alpha: 0.05),
                  borderRadius: NymRadius.rxs,
                  border: Border.all(color: c.glassBorder),
                ),
                child: Text(
                  display,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    color: c.inputText,
                    fontFamily: 'monospace',
                    fontSize: 12,
                  ),
                ),
              ),
            ),
            IconButton(
              // Same eye glyph for both states; only the visibility flips.
              tooltip: tr('Show/hide'),
              icon: NymSvgIcon(NymIcons.nsecEye, size: 18, color: c.textDim),
              onPressed: () => setState(() => _nsecVisible = !_nsecVisible),
            ),
            if (nsec.isNotEmpty)
              IconButton(
                tooltip: tr('Copy'),
                icon: NymSvgIcon(NymIcons.ctxCopy, size: 16, color: c.textDim),
                onPressed: () =>
                    _copyToClipboard(nsec, tr('Private key copied'),
                        secret: true),
              ),
          ],
        ),
      ],
    );
  }

  List<Widget> _formGroups(NymColors c) => [
        _pubkeySlideout(c),
        const SizedBox(height: 18),
        _nicknameGroup(c),
        const SizedBox(height: 18),
        _avatarGroup(c),
        const SizedBox(height: 18),
        _bannerGroup(c),
        const SizedBox(height: 18),
        _bioGroup(c),
        const SizedBox(height: 18),
        _lightningGroup(c),
        const SizedBox(height: 18),
        _privkeyGroup(c),
        const SizedBox(height: 18),
        FormGroup(
          label: tr('Backup File'),
          hint: backupHint(),
          child: const BackupFileActions(key: ValueKey('nickBackupFile')),
        ),
      ];

  Widget _embeddedForm(NymColors c) => Column(
        key: const ValueKey('profileKeysForm'),
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _nicknameGroup(c),
          const SizedBox(height: 18),
          _avatarGroup(c),
          const SizedBox(height: 18),
          _bannerGroup(c),
          const SizedBox(height: 18),
          _bioGroup(c),
          const SizedBox(height: 18),
          _lightningGroup(c),
          const SizedBox(height: 12),
          DialogActions(
            children: [
              ModalChrome.iconButton(c, tr('Randomize'), _randomize),
            ],
          ),
          const SizedBox(height: 24),
          _pubkeySlideout(c),
          const SizedBox(height: 18),
          _privkeyGroup(c),
        ],
      );

  Widget _actions(NymColors c) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        border: Border(top: BorderSide(color: c.glassBorder)),
      ),
      child: DialogActions(
        children: [
          ModalChrome.iconButton(
              c, tr('Randomize'), _saving ? null : _randomize),
          ModalChrome.iconButton(
              c, tr('Cancel'), () => Navigator.of(context).pop()),
          ModalChrome.sendButton(
            c,
            tr('Change'),
            _saving ? null : _save,
            child: _saving
                ? SizedBox(
                    width: 16,
                    height: 16,
                    child: CircularProgressIndicator(
                        strokeWidth: 2, color: c.primary),
                  )
                : null,
          ),
        ],
      ),
    );
  }

  Future<void> _logout() async {
    final controller = ref.read(nostrControllerProvider);
    final accounts = ref.read(accountsProvider);
    final index = accounts?.changes.value;
    final current = index?.activeAccount;
    final self = controller.identity;
    final pocket = await ref.read(ecashProvider).leaveLine();
    if (!mounted) return;
    final ok = index != null && current != null
        ? await showAppConfirm(
            context,
            accountRemoveText(current, accountLandingText(index, current.id),
                pocket: pocket),
            title: tr('Log out'),
            okLabel: tr('Log out'),
            danger: true,
          )
        : await showAppConfirm(
            context,
            [
              tr('Sign out of {nym} and disconnect from Nymchat?', {
                'nym': self == null
                    ? tr('this identity')
                    : isolateNymLabel(getNymFromPubkey(self.nym, self.pubkey))
              }),
              accountKeyText(AccountLogic.methodFromStorage(
                  ref.read(keyValueStoreProvider).getString)),
              if (pocket.isNotEmpty) pocket,
              tr('You will return to the welcome screen.'),
            ].join('\n\n'),
            okLabel: tr('Sign out'),
            danger: true,
          );
    if (!ok) return;
    if (mounted) Navigator.of(context).pop();
    if (accounts != null && current != null) {
      await accounts.logout();
      return;
    }
    await controller.signOut();
  }

  Widget _logoutRow(NymColors c) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
      child: Material(
        type: MaterialType.transparency,
        child: InkWell(
          key: const ValueKey('nickLogoutBtn'),
          onTap: _logout,
          borderRadius: NymRadius.rxs,
          hoverColor: c.danger.withValues(alpha: 0.12),
          focusColor: c.danger.withValues(alpha: 0.12),
          child: Container(
            constraints: const BoxConstraints(minHeight: 40),
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            alignment: Alignment.center,
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                NymSvgIcon(NymIcons.logout, size: 16, color: c.danger),
                const SizedBox(width: 8),
                Text(
                  tr('Log out'),
                  style: TextStyle(
                    color: c.danger,
                    fontSize: 13,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _largeSlop(Widget child) =>
      context.largeTouchTargets ? HitSlop(child: child) : child;

  Widget _smallButton(NymColors c, String label, VoidCallback onTap,
      {bool danger = false, String? icon}) {
    final fg = danger ? c.danger : c.text;
    return HitSlop(child: GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
        decoration: BoxDecoration(
          color: Colors.white.withValues(alpha: 0.05),
          borderRadius: NymRadius.rxs,
          border: Border.all(
            color: danger ? c.danger.withValues(alpha: 0.4) : c.glassBorder,
          ),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (icon != null) ...[
              NymSvgIcon(icon, size: 12, color: fg),
              const SizedBox(width: 5),
            ],
            Flexible(
                child: Text(label, style: TextStyle(color: fg, fontSize: 12))),
          ],
        ),
      ),
    ));
  }

  /// Uploads the picked image before saving so kind 0 carries a hosted URL; on failure the old image is kept.
  Future<void> _pickImage(bool avatar) async {
    if (_uploading) return; // one upload at a time
    final embedded = widget.embedded;
    final Uint8List bytes;
    final String contentType;
    final String path;
    try {
      final picker = ImagePicker();
      final file = await picker.pickImage(source: ImageSource.gallery);
      if (file == null || !mounted) return;
      bytes = await file.readAsBytes();
      contentType = profileImageContentType(bytes,
          path: file.path, declared: file.mimeType ?? '');
      path = file.path;
    } catch (_) {
      // Picker unavailable (tests, desktop): ignore.
      return;
    }
    if (!mounted) return;

    // Enforce the size cap before uploading.
    final cap = profileImageMaxBytes(avatar: avatar);
    if (bytes.length > cap) {
      final capMb = cap ~/ (1024 * 1024);
      final actualMb = (bytes.length / (1024 * 1024)).toStringAsFixed(1);
      await showAppAlert(
        context,
        tr('{label} must be under {cap}MB (this image is {actual}MB).', {
          'label': avatar ? tr('Avatar') : tr('Banner'),
          'cap': capMb,
          'actual': actualMb,
        }),
      );
      return;
    }

    final refused = avifUploadRefusal(bytes, contentType, name: path);
    if (refused != null) {
      await showAppAlert(context, tr('Failed: {error}', {'error': refused}));
      return;
    }

    setState(() {
      _uploading = true;
      _uploadProgress = 0.15;
      _uploadLabel = avatar ? 'Uploading avatar…' : 'Uploading banner…';
      if (!avatar) _bannerPick = path;
    });

    String? url;
    try {
      url = await ref.read(nostrControllerProvider).uploadImage(
        bytes,
        contentType: contentType,
        onProgress: (p) {
          if (mounted) setState(() => _uploadProgress = p);
        },
      );
    } catch (_) {
      url = null;
    }
    if (embedded && url != null && url.isNotEmpty) {
      avatar
          ? _auto.put(_owner, picture: url)
          : _auto.put(_owner, banner: url);
      if (!_auto.visiting) unawaited(_auto.flush());
    }
    if (!mounted) return;

    if (url == null || url.isEmpty) {
      // Keep the old image; never publish a broken or local value.
      setState(() {
        _uploading = false;
        _uploadProgress = 0;
        _bannerPick = null;
      });
      await showAppAlert(context, tr('Upload failed — try again.'));
      return;
    }

    setState(() {
      _uploading = false;
      _uploadProgress = 1;
      if (avatar) {
        _currentAvatarUrl = url;
        _avatarPath = path;
      } else {
        _currentBannerUrl = url;
        _bannerPath = path;
        _bannerPick = null;
      }
    });
    if (avatar && mounted) {
      await showAppAlert(context, tr('Avatar updated successfully'));
    }
  }

  Future<void> _save() async {
    final newNick = normalizeNym(_nick.text, pubkey: _owner);
    final nickChanged = newNick.isNotEmpty &&
        (newNick != _publishedNick || newNick != _originalNick);

    // Reserved nicknames require proving the developer nsec first.
    if (nickChanged &&
        newNick != _originalNick &&
        isReservedNick(newNick, pubkey: _owner)) {
      final verified = await DevNsecModal.open(context);
      if (!mounted) return;
      if (verified == null) {
        // Check canceled: persist bio and lightning but keep the current nick.
        await _persist(includeName: false);
        return;
      }
    }

    await _persist(includeName: nickChanged);
  }

  /// Publishes the full kind-0 from current fields; [includeName] gates the rename.
  Future<void> _persist({required bool includeName}) async {
    setState(() => _saving = true);
    final bio = _bio.text.trim();
    final lightning = _lightning.text.trim();
    final pending = widget.embedded ? null : _auto.draftFor(_owner);
    bool ok = false;
    try {
      ok = await ref.read(nostrControllerProvider).saveProfile(
            name: includeName ? normalizeNym(_nick.text, pubkey: _owner) : null,
            about: bio,
            // Always hosted URLs, never a local file.
            picture: _currentAvatarUrl != _origAvatarUrl
                ? _currentAvatarUrl
                : (pending?.picture ?? _currentAvatarUrl),
            banner: _currentBannerUrl != _origBannerUrl
                ? _currentBannerUrl
                : (pending?.banner ?? _currentBannerUrl),
            lud16: lightning,
          );
    } catch (_) {
      ok = false;
    }
    if (ok) _auto.supersede(name: includeName);
    if (!mounted) return;
    setState(() => _saving = false);
    Navigator.of(context).pop();
    showToast(ok ? tr('Profile updated') : tr('Could not save profile'));
  }

  /// Fills the nick field with a random nym.
  void _randomize() {
    final pk = _pubkey;
    final generated = NymGenerator().generate(pk);
    setState(() => _nick.text = splitNymSuffix(generated).base);
    if (widget.embedded) unawaited(_commitNick(prompt: false));
  }

  void _copyToClipboard(String value, String confirm, {bool secret = false}) {
    if (secret) {
      SecretScreen.copy(value);
    } else {
      Clipboard.setData(ClipboardData(text: value));
    }
    showToast(confirm);
  }
}
