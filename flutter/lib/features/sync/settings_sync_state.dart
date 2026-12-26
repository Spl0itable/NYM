class SettingsSyncState {
  const SettingsSyncState({
    this.durable = false,
    this.locked = false,
    this.busy = false,
    this.saveFailed = false,
    this.loadFailed = false,
    this.dirty = false,
    this.at = 0,
  });

  final bool durable;
  final bool locked;
  final bool busy;
  final bool saveFailed;
  final bool loadFailed;
  final bool dirty;
  final int at;

  SettingsSyncState copyWith({
    bool? durable,
    bool? locked,
    bool? busy,
    bool? saveFailed,
    bool? loadFailed,
    bool? dirty,
    int? at,
  }) =>
      SettingsSyncState(
        durable: durable ?? this.durable,
        locked: locked ?? this.locked,
        busy: busy ?? this.busy,
        saveFailed: saveFailed ?? this.saveFailed,
        loadFailed: loadFailed ?? this.loadFailed,
        dirty: dirty ?? this.dirty,
        at: at ?? this.at,
      );

  String get kind => syncKind(
        durable: durable,
        locked: locked,
        busy: busy,
        failed: saveFailed || loadFailed,
        dirty: dirty,
        at: at,
      );

  @override
  bool operator ==(Object other) =>
      other is SettingsSyncState &&
      other.durable == durable &&
      other.locked == locked &&
      other.busy == busy &&
      other.saveFailed == saveFailed &&
      other.loadFailed == loadFailed &&
      other.dirty == dirty &&
      other.at == at;

  @override
  int get hashCode =>
      Object.hash(durable, locked, busy, saveFailed, loadFailed, dirty, at);
}

String syncKind({
  required bool durable,
  bool locked = false,
  bool busy = false,
  bool failed = false,
  bool dirty = false,
  int at = 0,
}) {
  if (!durable) return 'off';
  if (locked) return 'locked';
  if (busy) return 'busy';
  if (failed) return 'error';
  if (dirty) return 'waiting';
  return at > 0 ? 'ok' : 'never';
}
