(function (root) {
    const TALKS = [
        [[1, 'Are you still coming on Saturday?'], [0, "Yes, I'll be there around seven"], [1, 'Great, can you bring some ice?'], [0, 'Sure'], [1, "And don't be late this time"], [0, 'No promises']],
        [[1, 'Did you get home okay?'], [0, 'Yes, just got in. Thanks for tonight'], [1, 'It was fun, we should do it again soon']],
        [[0, 'Do you still have my charger?'], [1, "Oh no, it's in my bag"], [1, 'I can drop it off tomorrow after work'], [0, 'Perfect, no rush']],
        [[1, 'What was the name of that restaurant?'], [0, "The one near the station? I'll look it up"], [0, "I can't find it, but it's next to the bakery"], [1, 'Found it, thank you!']],
        [[1, 'I finished the show last night'], [0, 'No spoilers! I have two episodes left'], [1, "Call me when you're done"], [0, "It's going to be a long weekend"]],
        [[0, 'Can you swap shifts with me on Friday?'], [1, 'Let me check'], [1, 'Yes, that works. You owe me one'], [0, 'Deal, thank you so much']],
        [[1, 'The dentist was fine, nothing to worry about'], [0, 'Told you! Did you get the lunch you promised yourself?'], [1, 'Of course I did']],
        [[1, 'Is it raining where you are?'], [0, "Pouring. I'm staying in today"], [1, 'Same here, soup and a film']],
        [[0, 'Happy birthday! Have a great day'], [1, "Thank you! Cake later if you're around"], [0, 'Save me a slice']],
        [[1, "I'm at the shop, do we need anything?"], [0, 'Milk, eggs and something for dinner'], [1, 'Pasta again?'], [0, 'Always pasta']],
        [[0, 'My train is late again'], [1, 'How late?'], [0, 'Twenty minutes, maybe more'], [1, "Okay, I'll order without you"]],
        [[1, 'Did you see the photos from the trip?'], [0, 'Not yet, send me the good ones'], [1, 'There are no good ones of you'], [0, 'Rude']],
        [[0, 'How did the interview go?'], [1, 'I think it went well, they want a second one'], [0, "That's great news!"]],
        [[1, 'Can I borrow your drill this weekend?'], [0, 'Of course, come by any time after lunch'], [1, 'Thanks, I only need it for an hour']]
    ];
    const ROOMS = [
        { name: 'Weekend hike', lines: [[1, "Who's in for Sunday?"], [2, "Me, if it's not too early"], [0, "I'm in"], [1, 'We leave at nine from the car park'], [3, "Nine?! Fine, I'll bring coffee"], [2, 'Then I forgive you'], [0, 'See you all there']] },
        { name: 'Game night', lines: [[1, 'Same time this week?'], [2, 'Yes, my place'], [0, "I'll bring snacks"], [3, 'I might be a bit late, start without me'], [1, 'We always do']] },
        { name: 'Five-a-side', lines: [[1, 'We need one more for Thursday'], [2, "I'll ask my neighbour"], [0, 'My knee is better, count me in'], [1, 'Good, that makes ten'], [3, 'Who has the ball?'], [2, 'I do']] },
        { name: 'Flat 12', lines: [[1, 'Can someone take the bins out tonight?'], [0, "I'll do it"], [2, 'Thank you! The internet bill is paid too'], [1, "I'll send you my half"]] }
    ];
    const HOUR = 3600000, DAY = 24 * HOUR;
    const NEXT_AFTER = 18 * HOUR;

    const between = (rnd, a, b) => a + rnd() * (b - a);
    const shuffled = (n, rnd) => {
        const a = Array.from({ length: n }, (_, i) => i);
        for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
        return a;
    };
    const awake = (at) => { const h = new Date(at).getHours(); return h < 8 ? at - (h + 2) * HOUR : at; };

    function timed(lines, end, rnd) {
        let at = awake(end);
        const out = [];
        for (let i = lines.length - 1; i >= 0; i--) {
            out.unshift({ who: lines[i][0], text: lines[i][1], at: Math.floor(at) });
            at -= rnd() < 0.15 ? between(rnd, 20, 70) * 60000 : between(rnd, 25, 360) * 1000;
        }
        return out;
    }

    function first(now, rnd) {
        const talks = shuffled(TALKS.length, rnd);
        const ends = [between(rnd, 1.2, 5) * HOUR, between(rnd, 14, 30) * HOUR, between(rnd, 2, 4) * DAY, between(rnd, 5, 8) * DAY];
        if (rnd() < 0.5) ends.push(between(rnd, 9, 13) * DAY);
        const people = ends.map((back) => ({ lines: timed(TALKS[talks.shift()], now - back, rnd) }));
        people[0].lines.unshift(...timed(TALKS[talks.shift()], now - between(rnd, 6, 10) * DAY, rnd));
        const pick = shuffled(ROOMS.length, rnd);
        const rooms = [between(rnd, 3, 9) * HOUR, between(rnd, 1.5, 4) * DAY].map((back, i) => {
            const r = ROOMS[pick[i]];
            return { name: r.name, others: 3, lines: timed(r.lines, now - back, rnd) };
        });
        return { people, rooms, state: { v: 1, left: talks, at: now } };
    }

    function next(state, now, rnd, count) {
        const left = Array.isArray(state && state.left) ? state.left.filter((i) => TALKS[i]) : [];
        if (!left.length || !count || now - Number(state.at || 0) < NEXT_AFTER) return null;
        const at = Math.max(now - between(rnd, 0.7, 6) * HOUR, Number(state.at || 0) + HOUR);
        const lines = timed(TALKS[left[0]], at, rnd).filter((l) => l.at > Number(state.at || 0));
        return { to: Math.floor(rnd() * count), lines, state: { v: 1, left: left.slice(1), at: now } };
    }

    root.NymDecoyChats = { TALKS, ROOMS, KEY: 'nym_chat_starters', first, next };
})(typeof self !== 'undefined' ? self : this);
