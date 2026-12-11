import 'package:flutter_riverpod/flutter_riverpod.dart';

final StateProvider<bool> networkDownProvider =
    StateProvider<bool>((_) => false);

class NetworkDownLaunch {
  NetworkDownLaunch(this._down);

  final StateController<bool> _down;
  int _events = 0;

  int begin() => _events;

  void noteEvent() => _events++;

  void apply(int token, bool? up) {
    if (token != _events || up == null) return;
    _down.state = !up;
  }
}
