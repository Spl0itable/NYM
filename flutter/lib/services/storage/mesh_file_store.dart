import 'dart:io';
import 'dart:typed_data';

import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

import '../../features/accounts/account_logic.dart';
import 'account_scope.dart';
import 'at_rest_cipher.dart';

class MeshFileStore {
  MeshFileStore({
    this._cipher,
    Future<Directory> Function()? baseDirectory,
    String? account,
  })  : _baseDirectory = baseDirectory ?? getApplicationDocumentsDirectory,
        account = account ?? AccountScope.namespace;

  final String account;

  static MeshFileStore instance = MeshFileStore();

  static const String folderName = 'mesh_files';

  final AtRestCipher? _cipher;
  final Future<Directory> Function() _baseDirectory;

  AtRestCipher get _crypto => _cipher ?? AtRestCipher.instance;

  Future<Directory> directory() async =>
      Directory('${(await _baseDirectory()).path}/'
          '${AccountLogic.dbName(folderName, account)}');

  Future<String?> save(String fileName, Uint8List bytes) async {
    try {
      final dir = await directory();
      if (!dir.existsSync()) dir.createSync(recursive: true);
      final stamp = DateTime.now().microsecondsSinceEpoch;
      final safe = fileName.replaceAll(RegExp(r'[^A-Za-z0-9._-]'), '_');
      final path = '${dir.path}/${stamp}_$safe';
      await File(path)
          .writeAsBytes(await _crypto.encryptBytes(bytes), flush: true);
      return path;
    } catch (_) {
      return null;
    }
  }

  Future<String> _resolvedStoreDir({bool create = false}) async {
    final dir = await directory();
    if (create && !dir.existsSync()) {
      dir.createSync(recursive: true);
    }
    if (dir.existsSync()) {
      return dir.resolveSymbolicLinksSync();
    }
    final parent = dir.parent;
    if (parent.existsSync()) {
      return p.join(parent.resolveSymbolicLinksSync(), p.basename(dir.path));
    }
    return p.canonicalize(dir.path);
  }

  Future<File> _validatedExistingFile(String path) async {
    if (path.isEmpty || FileSystemEntity.isLinkSync(path)) {
      throw FileSystemException('Path outside MeshFileStore', path);
    }
    final file = File(path);
    if (!file.existsSync()) {
      throw FileSystemException('Mesh file does not exist', path);
    }
    final allowedRoot = await _resolvedStoreDir();
    final resolvedFile = file.resolveSymbolicLinksSync();
    if (!p.isWithin(allowedRoot, resolvedFile)) {
      throw FileSystemException('Path outside MeshFileStore', path);
    }
    return File(resolvedFile);
  }

  Future<File> _validatedTargetFile(File file) async {
    final rawPath = file.path;
    if (rawPath.isEmpty || FileSystemEntity.isLinkSync(rawPath)) {
      throw FileSystemException('Path outside MeshFileStore', rawPath);
    }
    final allowedRoot = await _resolvedStoreDir(create: true);
    final parent = file.parent;
    if (!parent.existsSync()) parent.createSync(recursive: true);
    if (FileSystemEntity.isLinkSync(parent.path)) {
      throw FileSystemException('Path outside MeshFileStore', rawPath);
    }
    final resolvedTarget =
        p.join(parent.resolveSymbolicLinksSync(), p.basename(rawPath));
    if (!p.isWithin(allowedRoot, resolvedTarget)) {
      throw FileSystemException('Path outside MeshFileStore', rawPath);
    }
    return File(resolvedTarget);
  }

  Future<void> replace(File file, Uint8List bytes) async {
    final target = await _validatedTargetFile(file);
    final staging = File('${target.path}.sealing');
    await staging.writeAsBytes(await _crypto.encryptBytes(bytes), flush: true);
    await staging.rename(target.path);
  }

  Future<Uint8List> read(String path) async {
    final file = await _validatedExistingFile(path);
    final stored = await file.readAsBytes();
    if (AtRestCipher.isEncryptedBytes(stored)) {
      return _crypto.decryptBytes(stored);
    }
    await _migrate(file, stored);
    return stored;
  }

  Future<void> _migrate(File file, Uint8List plain) async {
    final staging = File('${file.path}.sealing');
    try {
      await staging.writeAsBytes(await _crypto.encryptBytes(plain),
          flush: true);
      await staging.rename(file.path);
    } catch (_) {
      try {
        if (staging.existsSync()) await staging.delete();
      } catch (_) {}
    }
  }

  Future<void> wipe() async {
    final dir = await directory();
    if (dir.existsSync()) await dir.delete(recursive: true);
  }
}
