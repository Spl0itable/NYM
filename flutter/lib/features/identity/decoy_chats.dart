import 'dart:math';

typedef DecoyText = (int, String);

class DecoyLine {
  const DecoyLine(this.who, this.text, this.at);

  final int who;
  final String text;
  final int at;
}

class DecoyRoom {
  const DecoyRoom(this.title, this.lines, {this.others = 3});

  final String title;
  final List<DecoyLine> lines;
  final int others;
}

class DecoyPlan {
  const DecoyPlan({
    this.people = const [],
    this.rooms = const [],
    this.to = 0,
    this.lines = const [],
    required this.state,
  });

  final List<List<DecoyLine>> people;
  final List<DecoyRoom> rooms;
  final int to;
  final List<DecoyLine> lines;
  final Map<String, dynamic> state;
}

abstract final class DecoyChats {
  static const String key = 'nym_chat_starters';
  static const int _hour = 3600000;
  static const int _day = 24 * _hour;
  static const int nextAfter = 18 * _hour;

  static const List<List<DecoyText>> talks = [
    [
      (1, 'Are you still coming on Saturday?'),
      (0, "Yes, I'll be there around seven"),
      (1, 'Great, can you bring some ice?'),
      (0, 'Sure'),
      (1, "And don't be late this time"),
      (0, 'No promises'),
    ],
    [
      (1, 'Did you get home okay?'),
      (0, 'Yes, just got in. Thanks for tonight'),
      (1, 'It was fun, we should do it again soon'),
    ],
    [
      (0, 'Do you still have my charger?'),
      (1, "Oh no, it's in my bag"),
      (1, 'I can drop it off tomorrow after work'),
      (0, 'Perfect, no rush'),
    ],
    [
      (1, 'What was the name of that restaurant?'),
      (0, "The one near the station? I'll look it up"),
      (0, "I can't find it, but it's next to the bakery"),
      (1, 'Found it, thank you!'),
    ],
    [
      (1, 'I finished the show last night'),
      (0, 'No spoilers! I have two episodes left'),
      (1, "Call me when you're done"),
      (0, "It's going to be a long weekend"),
    ],
    [
      (0, 'Can you swap shifts with me on Friday?'),
      (1, 'Let me check'),
      (1, 'Yes, that works. You owe me one'),
      (0, 'Deal, thank you so much'),
    ],
    [
      (1, 'The dentist was fine, nothing to worry about'),
      (0, 'Told you! Did you get the lunch you promised yourself?'),
      (1, 'Of course I did'),
    ],
    [
      (1, 'Is it raining where you are?'),
      (0, "Pouring. I'm staying in today"),
      (1, 'Same here, soup and a film'),
    ],
    [
      (0, 'Happy birthday! Have a great day'),
      (1, "Thank you! Cake later if you're around"),
      (0, 'Save me a slice'),
    ],
    [
      (1, "I'm at the shop, do we need anything?"),
      (0, 'Milk, eggs and something for dinner'),
      (1, 'Pasta again?'),
      (0, 'Always pasta'),
    ],
    [
      (0, 'My train is late again'),
      (1, 'How late?'),
      (0, 'Twenty minutes, maybe more'),
      (1, "Okay, I'll order without you"),
    ],
    [
      (1, 'Did you see the photos from the trip?'),
      (0, 'Not yet, send me the good ones'),
      (1, 'There are no good ones of you'),
      (0, 'Rude'),
    ],
    [
      (0, 'How did the interview go?'),
      (1, 'I think it went well, they want a second one'),
      (0, "That's great news!"),
    ],
    [
      (1, 'Can I borrow your drill this weekend?'),
      (0, 'Of course, come by any time after lunch'),
      (1, 'Thanks, I only need it for an hour'),
    ],
  ];

  static const List<(String, List<DecoyText>)> rooms = [
    ('Weekend hike', [
      (1, "Who's in for Sunday?"),
      (2, "Me, if it's not too early"),
      (0, "I'm in"),
      (1, 'We leave at nine from the car park'),
      (3, "Nine?! Fine, I'll bring coffee"),
      (2, 'Then I forgive you'),
      (0, 'See you all there'),
    ]),
    ('Game night', [
      (1, 'Same time this week?'),
      (2, 'Yes, my place'),
      (0, "I'll bring snacks"),
      (3, 'I might be a bit late, start without me'),
      (1, 'We always do'),
    ]),
    ('Five-a-side', [
      (1, 'We need one more for Thursday'),
      (2, "I'll ask my neighbour"),
      (0, 'My knee is better, count me in'),
      (1, 'Good, that makes ten'),
      (3, 'Who has the ball?'),
      (2, 'I do'),
    ]),
    ('Flat 12', [
      (1, 'Can someone take the bins out tonight?'),
      (0, "I'll do it"),
      (2, 'Thank you! The internet bill is paid too'),
      (1, "I'll send you my half"),
    ]),
  ];

  static double _between(Random rnd, num a, num b) =>
      a + rnd.nextDouble() * (b - a);

  static int _awake(int at) {
    final h = DateTime.fromMillisecondsSinceEpoch(at).hour;
    return h < 8 ? at - (h + 2) * _hour : at;
  }

  static List<DecoyLine> _timed(List<DecoyText> lines, int end, Random rnd) {
    var at = _awake(end);
    final out = <DecoyLine>[];
    for (final (who, text) in lines.reversed) {
      out.insert(0, DecoyLine(who, text, at));
      at -= (rnd.nextDouble() < 0.15
              ? _between(rnd, 20, 70) * 60000
              : _between(rnd, 25, 360) * 1000)
          .floor();
    }
    return out;
  }

  static List<int> _shuffled(int n, Random rnd) =>
      List.generate(n, (i) => i)..shuffle(rnd);

  static DecoyPlan first(int now, Random rnd) {
    final left = _shuffled(talks.length, rnd);
    int back(num a, num b, int unit) => now - (_between(rnd, a, b) * unit).floor();
    final ends = [
      back(1.2, 5, _hour),
      back(14, 30, _hour),
      back(2, 4, _day),
      back(5, 8, _day),
      if (rnd.nextBool()) back(9, 13, _day),
    ];
    final people = [
      for (final end in ends) _timed(talks[left.removeAt(0)], end, rnd),
    ];
    people[0].insertAll(
        0, _timed(talks[left.removeAt(0)], back(6, 10, _day), rnd));
    final pick = _shuffled(rooms.length, rnd);
    final at = [back(3, 9, _hour), back(1.5, 4, _day)];
    return DecoyPlan(
      people: people,
      rooms: [
        for (var i = 0; i < at.length; i++)
          DecoyRoom(rooms[pick[i]].$1, _timed(rooms[pick[i]].$2, at[i], rnd)),
      ],
      state: {'v': 1, 'left': left, 'at': now},
    );
  }

  static DecoyPlan? next(
      Map<String, dynamic> state, int now, Random rnd, int count) {
    final was = (state['at'] as num?)?.toInt() ?? 0;
    final raw = state['left'];
    final left = [
      if (raw is List)
        for (final i in raw)
          if (i is int && i >= 0 && i < talks.length) i,
    ];
    if (left.isEmpty || count < 1 || now - was < nextAfter) return null;
    final end = max(now - (_between(rnd, 0.7, 6) * _hour).floor(), was + _hour);
    return DecoyPlan(
      to: rnd.nextInt(count),
      lines: [
        for (final l in _timed(talks[left.first], end, rnd))
          if (l.at > was) l,
      ],
      state: {'v': 1, 'left': left.sublist(1), 'at': now},
    );
  }
}
