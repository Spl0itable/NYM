import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';

import '../../core/theme/nym_colors.dart';
import '../../core/theme/nym_theme.dart';
import '../i18n/i18n.dart';
import '../identity/nymchat_wordmark.dart';

class StartApp extends StatefulWidget {
  const StartApp({super.key, required this.boot});

  static const quiet = Duration(milliseconds: 300);

  final Future<Widget> Function() boot;

  @override
  State<StartApp> createState() => _StartAppState();
}

class _StartAppState extends State<StartApp> {
  Widget? _ready;
  Object? _error;
  bool _shown = false;
  Timer? _reveal;

  @override
  void initState() {
    super.initState();
    _reveal = Timer(StartApp.quiet, () {
      if (mounted) setState(() => _shown = true);
    });
    WidgetsBinding.instance.addPostFrameCallback((_) => unawaited(_run()));
  }

  @override
  void dispose() {
    _reveal?.cancel();
    super.dispose();
  }

  Future<void> _run() async {
    if (_error != null) setState(() => _error = null);
    try {
      final app = await widget.boot();
      _reveal?.cancel();
      if (!mounted) return;
      setState(() => _ready = app);
      final binding = WidgetsBinding.instance;
      if (binding.schedulerPhase == SchedulerPhase.idle) {
        binding.scheduleWarmUpFrame();
      }
    } catch (e, stack) {
      FlutterError.reportError(FlutterErrorDetails(
        exception: e,
        stack: stack,
        library: 'nymchat',
        context: ErrorDescription('while starting'),
      ));
      if (mounted) setState(() => _error = e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ready = _ready;
    if (ready != null) return ready;
    final error = _error;
    final colors = resolveNymColors(
      theme: NymThemeKey.bitchat,
      brightness: Brightness.dark,
      solidUi: true,
    );
    return MaterialApp(
      title: 'Nymchat',
      debugShowCheckedModeBanner: false,
      theme: buildNymThemeData(colors),
      home: Scaffold(
        backgroundColor: colors.bg,
        body: SafeArea(
          child: Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(24),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 500),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (_shown || error != null) const NymchatWordmark(),
                    if (error != null) ...[
                      const SizedBox(height: 24),
                      Text(
                        '$error',
                        textAlign: TextAlign.center,
                        maxLines: 6,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: colors.text, fontSize: 14),
                      ),
                      const SizedBox(height: 16),
                      FilledButton(
                        key: const ValueKey('startRetry'),
                        style: FilledButton.styleFrom(
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(12),
                          ),
                        ),
                        onPressed: () => unawaited(_run()),
                        child: Text(tr('Try again')),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
