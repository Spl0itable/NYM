import 'dart:async';
import 'dart:convert';
import 'dart:ffi';
import 'dart:io';
import 'dart:isolate';
import 'dart:typed_data';


typedef ScrupleReply = Map<String, dynamic>;

abstract class ScrupleEngine {
  Future<ScrupleReply> begin(int id, Map<String, dynamic> input);
  Future<ScrupleReply> step(int id, Map<String, dynamic> input);
  void end(int id);
}

const ScrupleReply _crash = {
  'fail': {'code': 'crash'},
};

bool scrupleOver(ScrupleReply out) =>
    out.containsKey('done') || out.containsKey('fail');

class NativeScrupleEngine implements ScrupleEngine {
  NativeScrupleEngine({
    this.library,
    this.idle = const Duration(seconds: 60),
  });

  final String? library;
  final Duration idle;

  Future<SendPort>? _port;
  Isolate? _isolate;
  ReceivePort? _inbox;
  Timer? _timer;
  final Map<int, Completer<ScrupleReply>> _wait = {};
  final Set<int> _open = {};

  Future<SendPort> _start() async {
    final inbox = ReceivePort();
    final ready = Completer<SendPort>();
    _inbox = inbox;
    inbox.listen((m) {
      if (m is SendPort) {
        ready.complete(m);
      } else if (m is List && m.length == 2 && m[0] is int) {
        final out = jsonDecode(m[1] as String) as ScrupleReply;
        final id = m[0] as int;
        if (scrupleOver(out)) _close(id);
        _wait.remove(id)?.complete(out);
      } else {
        if (!ready.isCompleted) ready.completeError(StateError('engine'));
        _stop();
      }
    });
    _isolate = await Isolate.spawn(
      _serve,
      (inbox.sendPort, library),
      onError: inbox.sendPort,
      onExit: inbox.sendPort,
      debugName: 'scruple',
    );
    return ready.future;
  }

  Future<ScrupleReply> _send(String type, int id, Map<String, dynamic> input) async {
    _timer?.cancel();
    _open.add(id);
    final done = Completer<ScrupleReply>();
    _wait[id] = done;
    try {
      final port = await (_port ??= _start());
      port.send([type, id, jsonEncode(input)]);
    } catch (_) {
      _stop();
    }
    return done.future;
  }

  @override
  Future<ScrupleReply> begin(int id, Map<String, dynamic> input) =>
      _send('begin', id, input);

  @override
  Future<ScrupleReply> step(int id, Map<String, dynamic> input) =>
      _send('step', id, input);

  @override
  void end(int id) {
    unawaited(_port?.then((p) => p.send(['end', id, '']), onError: (_) {}));
    _wait.remove(id)?.complete(_crash);
    _close(id);
  }

  void _close(int id) {
    _open.remove(id);
    _timer?.cancel();
    if (_open.isEmpty) _timer = Timer(idle, _stop);
  }

  void _stop() {
    _timer?.cancel();
    _inbox?.close();
    _isolate?.kill();
    _inbox = null;
    _isolate = null;
    _port = null;
    _open.clear();
    final left = [..._wait.values];
    _wait.clear();
    for (final w in left) {
      w.complete(_crash);
    }
  }

  void dispose() => _stop();
}

typedef _AllocN = Pointer<Uint8> Function(Size);
typedef _AllocD = Pointer<Uint8> Function(int);
typedef _FreeN = Void Function(Pointer<Uint8>, Size);
typedef _FreeD = void Function(Pointer<Uint8>, int);
typedef _BeginN = Uint32 Function(Pointer<Uint8>, Size);
typedef _BeginD = int Function(Pointer<Uint8>, int);
typedef _StepN = Pointer<Uint8> Function(Uint32, Pointer<Uint8>, Size);
typedef _StepD = Pointer<Uint8> Function(int, Pointer<Uint8>, int);
typedef _EndN = Void Function(Uint32);
typedef _EndD = void Function(int);
typedef _DropN = Void Function(Pointer<Uint8>);
typedef _DropD = void Function(Pointer<Uint8>);

_Native _openLibrary(String? path) {
  if (path == null && Platform.isIOS) {
    return _Native(
      DynamicLibrary.open('NymScruple.framework/NymScruple'),
      'nym_scr_',
    );
  }
  return _Native(DynamicLibrary.open(path ?? 'libscruple_engine.so'), 'scr_');
}

class _Native {
  _Native(DynamicLibrary lib, String prefix)
    : alloc = lib.lookupFunction<_AllocN, _AllocD>('${prefix}alloc'),
      free = lib.lookupFunction<_FreeN, _FreeD>('${prefix}free'),
      begin = lib.lookupFunction<_BeginN, _BeginD>('${prefix}begin'),
      step = lib.lookupFunction<_StepN, _StepD>('${prefix}step'),
      end = lib.lookupFunction<_EndN, _EndD>('${prefix}end'),
      drop = lib.lookupFunction<_DropN, _DropD>('${prefix}drop');

  final _AllocD alloc;
  final _FreeD free;
  final _BeginD begin;
  final _StepD step;
  final _EndD end;
  final _DropD drop;

  T give<T>(String text, T Function(Pointer<Uint8> ptr, int len) use) {
    final bytes = utf8.encode(text);
    final ptr = alloc(bytes.length);
    ptr.asTypedList(bytes.length).setAll(0, bytes);
    try {
      return use(ptr, bytes.length);
    } finally {
      free(ptr, bytes.length);
    }
  }

  String stepText(int handle, String input) {
    final out = give(input, (p, n) => step(handle, p, n));
    final len = ByteData.sublistView(
      out.asTypedList(4),
    ).getUint32(0, Endian.little);
    final text = utf8.decode((out + 4).asTypedList(len));
    drop(out);
    return text;
  }
}

void _serve((SendPort, String?) start) {
  final (out, path) = start;
  final inbox = ReceivePort();
  final handles = <int, int>{};
  _Native? lib;
  out.send(inbox.sendPort);
  inbox.listen((m) {
    final [String type, int id, String input] = m as List;
    try {
      final native = lib ??= _openLibrary(path);
      if (type == 'end') {
        final h = handles.remove(id);
        if (h != null) native.end(h);
        return;
      }
      if (type == 'begin') {
        final h = native.give(input, native.begin);
        if (h == 0) throw StateError('begin');
        handles[id] = h;
      }
      final text = native.stepText(
        handles[id] ?? 0,
        type == 'begin' ? '{"now":${jsonDecode(input)['now']}}' : input,
      );
      if (scrupleOver(jsonDecode(text) as ScrupleReply)) {
        native.end(handles.remove(id)!);
      }
      out.send([id, text]);
    } catch (e) {
      out.send([
        id,
        jsonEncode({
          'fail': {'code': 'crash', 'detail': '$e'},
        }),
      ]);
    }
  });
}
