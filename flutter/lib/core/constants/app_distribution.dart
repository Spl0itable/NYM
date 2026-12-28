import 'package:flutter/foundation.dart';

const String kNymDist = String.fromEnvironment('NYM_DIST');

const bool kZapstoreBuild = kNymDist == 'zapstore';

const String kNymEcash = String.fromEnvironment('NYM_ECASH');

@visibleForTesting
bool? debugEcashOn;

bool ecashAllowed(String flag) => flag != 'off';

bool get kEcashOn => debugEcashOn ?? ecashAllowed(kNymEcash);
