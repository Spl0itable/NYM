<p align="center">
  <a href="https://web.nymchat.app"><img src="images/readme/nymchat.webp" alt="Nymchat on a desktop and two phones: a geohash channel, a private message with quantum-resistant encryption, and the Bluetooth mesh map" width="100%"></a>
</p>

<h1 align="center">Nymchat</h1>

<p align="center">
  Chat by place or by topic, with a nym instead of an account.<br>
  It runs on <a href="https://github.com/nostr-protocol/nostr">Nostr</a> when you're online and on a Bluetooth mesh when you're not.
</p>

<p align="center">
  <a href="https://web.nymchat.app"><img src="https://img.shields.io/badge/Open_the_web_app-0b7a2f?style=for-the-badge&logo=pwa&logoColor=white" alt="Open the web app" height="28"></a>
  <a href="https://testflight.apple.com/join/k8FS8Mm3"><img src="https://img.shields.io/badge/iOS_TestFlight-1c1c1e?style=for-the-badge&logo=apple&logoColor=white" alt="Join the iOS TestFlight" height="28"></a>
  <a href="https://play.google.com/store/apps/details?id=com.nym.bar"><img src="https://img.shields.io/badge/Google_Play-1c1c1e?style=for-the-badge&logo=googleplay&logoColor=white" alt="Get it on Google Play" height="28"></a>
  <a href="https://zapstore.dev/apps/com.nym.bar"><img src="https://img.shields.io/badge/Zapstore-1c1c1e?style=for-the-badge&logo=lightning&logoColor=white" alt="Get it on Zapstore" height="28"></a>
  <a href="https://download.nostrservices.com/apk/nymchat/app-release.apk"><img src="https://img.shields.io/badge/Android_APK-1c1c1e?style=for-the-badge&logo=android&logoColor=white" alt="Download the Android APK" height="28"></a>
</p>

<p align="center">
  <a href="https://github.com/Spl0itable/NYM/releases"><img src="https://img.shields.io/github/v/release/Spl0itable/NYM?label=release&color=0b7a2f" alt="Latest release"></a>
  <a href="https://github.com/Spl0itable/NYM/actions/workflows/build-provenance.yml"><img src="https://img.shields.io/github/actions/workflow/status/Spl0itable/NYM/build-provenance.yml?branch=main&label=reproducible%20build" alt="Build provenance status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Spl0itable/NYM?color=0b7a2f" alt="License: AGPL-3.0"></a>
  <a href="https://github.com/Spl0itable/NYM/commits/main"><img src="https://img.shields.io/github/last-commit/Spl0itable/NYM?color=0b7a2f" alt="Last commit"></a>
  <a href="https://github.com/Spl0itable/NYM/stargazers"><img src="https://img.shields.io/github/stars/Spl0itable/NYM?style=flat&color=0b7a2f" alt="GitHub stars"></a>
  <a href="#encryption"><img src="https://img.shields.io/badge/post--quantum-ML--KEM--768-7c5cff" alt="Post-quantum: ML-KEM-768"></a>
</p>

<p align="center">
  <a href="https://nymchat.app">Website</a> ·
  <a href="https://nymchat.app/docs/">Knowledge base</a> ·
  <a href="https://nymchat.app/docs/comparison/">Comparison</a> ·
  <a href="flutter/CHANGELOG.md">Changelog</a> ·
  <a href="#verify-build">Verify the build</a> ·
  <a href="SECURITY.md">Security</a>
</p>

---

Open Nymchat, pick a nym, and you're in a channel. There is no phone number or email to give, because there is no account: your identity is a key made on your device. Keep it, throw it away, or sign in with a Nostr key you already have.

Channels are public. Some are places, like `#9q5` for Los Angeles, and some are topics, like `#bitcoin`. Private messages, group chats and calls are end-to-end encrypted. When the internet is gone, phones pass messages to each other over Bluetooth or a shared Wi-Fi network, on the same mesh that [Bitchat](https://bitchat.free) uses, so the two apps can talk to each other.

There's a web app and native apps for Android and iOS. All of the code is in this repository.

## Contents

- [What it does](#what-it-does)
- [How it works](#how-it-works)
- [Commands](#commands)
- [Nymbot](#nymbot)
- [Run it yourself](#run-it-yourself)
- [Verify Build](#verify-build)
- [Warrant canary](#warrant-canary)
- [Contributing](#contributing)
- [License](#license)

## What it does

### Channels

- Join a geohash channel to talk to people around a place, or any `#name` to talk about a subject. If a name isn't in use yet, joining it creates it.
- Find busy places on the geohash explorer, a map with activity, day and night, and the geohash grid.
- See who is in the channel right now.
- Sort location channels by distance, keep favorites at the top, and share a channel as a link.

### Messages

- Private messages and group chats of up to 100 people, with owners, admins and moderators.
- Threads, quotes, reactions, polls, edits, custom emoji, GIFs, voice messages and short round video notes.
- Photos, videos and view-once media. Location, camera model and other hidden details are removed before a file leaves your device.
- Files up to 2 GB sent straight to the other person's device.
- Disappearing messages, messages scheduled up to 30 days ahead, and anonymous posts in public channels from a one-time key.
- Location sharing, once or live, and group events with RSVPs.
- Translation, when you ask for it. The app itself comes in more than 130 languages.
- Search across channels, people and messages. On a wide screen, open several chats side by side in columns.

### Without the internet

- Phones find each other over Bluetooth, or over a Wi-Fi network or hotspot they share. Messages hop through the phones in between, up to seven hops.
- If the person you're writing to isn't in range, other Nymchat phones carry your sealed message until they meet someone closer. They can't open it. Private and group messages are carried for up to 3 days.
- One phone with a signal can post for everyone around it and bring back their messages.
- Voice calls work over Bluetooth in the mobile apps. Video needs both people on the same Wi-Fi or hotspot.
- Send an SOS with your location to every phone in reach, or pin a notice for people who turn up later. An SOS doesn't contact emergency services.
- Save the messages your phone is carrying to a file (a "mail pack") and hand it over on a memory card, or leave an old phone plugged in somewhere as a drop box.
- Ghost Mode swaps every identifier your radio announces about every 15 minutes, so you're harder to follow. It isn't full anonymity: the phone's operating system controls the Bluetooth address, not the app.

The web app can join the Bluetooth mesh from Chrome, Edge, Opera or Brave. Browsers can't advertise themselves over Bluetooth, so a browser has to connect to a phone. It can also link to another device by scanning a code, in any browser with a camera.

### Calls

Voice and video, one to one or in a group, sent directly between devices over WebRTC. You can make a call link for someone who isn't in the chat, and you admit each person who opens it.

### Money

- Zap a message or a person over Lightning. Link your own wallet with Nostr Wallet Connect to pay in one tap.
- Keep up to 100,000 sats in an ecash pocket, at a mint you choose, and send them in private chats or to people nearby with no internet. The mint holds the bitcoin, so treat it like cash in your pocket.
- Lightning invoices pasted into a message turn into a card you can pay.
- The flair shop sells cosmetic styles for your messages and nickname. No feature is locked behind it.

### Privacy and safety

- Relays see Nymchat's proxy and not your IP address. The proxy does see it, so the mobile apps also have Tor built in (Android 8 or iOS 16 and later), and the web app works in Tor Browser.
- Decoy Traffic sends fake messages at random times, so someone watching your connection has a harder time telling when you wrote a real one.
- Lock your key with a password, PIN, passkey or fingerprint. You can also lock single chats.
- A duress PIN opens a decoy identity, and can erase the real ones.
- Hold your nym for two seconds to wipe the app. There is no confirmation, so be careful with it. You can have it wipe your other devices too.
- A dead man's switch can send messages you wrote in advance, or delete your data, if you stop opening the app.
- Block people, channels and words. Images from strangers stay blurred until you tap them.
- Delete everything our server holds about you from inside the app.

Tor, Decoy Traffic, the duress PIN and the dead man's switch are off until you turn them on.

### Looks

Six themes, each in light and dark. Chat bubbles or IRC-style lines. Wallpapers, text size, and notification sounds that include the ICQ "uh-oh" and a dial-up modem.

## How it works

| | Event | Tags |
| --- | --- | --- |
| Geohash channel | `kind 20000`, ephemeral | `['g', geohash]`, `['n', nym]` |
| Named channel | `kind 23333`, ephemeral | `['d', channel]`, `['n', nym]` |
| Private and group messages | `kind 14` inside a `kind 13` seal inside a `kind 1059` gift wrap ([NIP-17](https://github.com/nostr-protocol/nips/blob/master/17.md), [NIP-59](https://github.com/nostr-protocol/nips/blob/master/59.md)) | |
| Reactions | `kind 7` ([NIP-25](https://github.com/nostr-protocol/nips/blob/master/25.md)) | `['k', originalKind]` |
| Zaps | `kind 9734` / `9735` ([NIP-57](https://github.com/nostr-protocol/nips/blob/master/57.md)) | |

The [protocol page](https://nymchat.app/docs/protocol/) lists every event kind and NIP in use.

The web app is static files plus Cloudflare Pages Functions in `functions/api/`. The functions proxy relays and media, make link previews, run Nymbot and the flair shop, and store encrypted settings and message archives. Every channel message is a signed Nostr event, so other clients can read and answer it.

### Encryption

Each private message is wrapped with a key used only once, and its timestamp is moved back by up to two hours. A relay sees that something arrived for a public key. It doesn't see who sent it, or exactly when.

Between Nymchat users there is more. None of it needs switching on, and people on Bitchat or other Nostr apps keep getting plain NIP-17.

- Every message has a second key exchange, [ML-KEM-768](https://csrc.nist.gov/pubs/fips/203/final), around the usual NIP-44 encryption. Someone recording traffic now for a future quantum computer would have to break both.
- The outer layer uses a key that changes every day and is deleted after two weeks. After that, a saved copy can't be opened, even with your long-term keys. Strict Forward Secrecy cuts it to two days and keeps no history on the server.
- Group messages go to one-time keys that rotate with every message you send, so relays can't work out who is in the group.

<details>
<summary><b>Details for people who read crypto code</b></summary>

<br>

**Post-quantum layer.** The message is encrypted with NIP-44 v2 as usual. The result is encrypted again with ChaCha20-Poly1305, using a key derived by HKDF-SHA256 from a fresh ML-KEM-768 encapsulation. Both public keys, the ML-KEM ciphertext and the recipient's ML-KEM key go into the derivation and the associated data, so a layer can't be moved to another message. The payload is `pq2.<base64url(ciphertext)>.<base64url(sealed NIP-44 payload)>`. Because the inner part is an ordinary NIP-44 operation, browser extensions (NIP-07) and remote signers (NIP-46) can take part too. Older messages in the `pq1.` format stay readable.

**Where the ML-KEM key comes from.** From 32 random bytes made once per identity and shown as a `nympq1…` code beside your nsec. It isn't derived from the nsec: a quantum computer that recovered your nsec from your public key would then have both halves. To read new messages on another device, paste the code there once.

**Forward secrecy.** The gift wrap uses `pq3.<day>.<ciphertext>.<sealed payload>`, which mixes ML-KEM-768 and secp256k1 ECDH against that day's keys. Day keys come from a one-way chain, so a device can move forward and never back. The chain starts from random bytes and is shared only between your own devices, encrypted. It becomes active once every device you used in the last 30 days supports it.

**Finding out who supports it.** Each client publishes a signed `kind 30078` event tagged `nym-pq` that carries its keys and expires after a week. If you hold a valid one for someone, you use it. If you don't, the message goes out as standard NIP-17. A relay that hides the announcement can cost you the extra layers but can't swap in another key.

**Groups.** Every member gets their own wrap, so one group can mix people with and without post-quantum support. A message only shows the purple shield when every member got it that way. Sending also hands out a fresh key for you inside the encrypted message, which locks out someone who had copied the old one.

**What it doesn't cover.** Signatures are still secp256k1. This protects what you wrote, and doesn't stop someone with a working quantum computer from forging a signature. A post-quantum wrap is a few kilobytes bigger than a normal one, for each recipient.

**Server history.** So that a new device can load old messages, the server keeps an encrypted copy that opens with your long-term keys. Turn off Keep Message History On Server to delete it and stop keeping it.

ML-KEM is tested against the NIST ACVP vectors, and the web and mobile apps are tested against the same shared fixtures. More in the knowledge base: [quantum resistance](https://nymchat.app/docs/post-quantum/), [private messages](https://nymchat.app/docs/private-messages/), [group chats](https://nymchat.app/docs/groups/).

</details>

### The mesh

Nymchat speaks Bitchat's Bluetooth LE protocol byte for byte: the same service, packets, Noise XX sessions and hop limit. A signed `nostrLink` in the announcement lets the app recognize someone nearby as the person you know from Nostr. Private and group messages between Nymchat devices cross the mesh as the same sealed event a relay would get, with the same encryption. The [mesh page](https://nymchat.app/docs/mesh/) explains what carriers can and can't learn.

## Commands

Type `/` in any chat to get the list, or `/help`.

<details>
<summary><b>All slash commands</b></summary>

<br>

| Command | What it does |
| --- | --- |
| `/join #channel`, `/j` | Join a channel, for example `/join #9q5` |
| `/who`, `/w` | List who is active in the channel |
| `/share` | Copy a link to the channel |
| `/poll` | Make a poll |
| `/pm nym` | Open a private message. Use `/pm nym#a1b2` if two people share a name |
| `/invite @nym` | Invite someone to the channel, or add them to the group |
| `/leave` | Leave the channel or group |
| `/block`, `/unblock` | Block or unblock a nym or a `#channel` |
| `/search` | Search this chat |
| `/clear` | Clear the chat from view |
| `/nick name` | Change your nym |
| `/me action` | Send an action, for example `/me is compiling` |
| `/brb message`, `/back` | Set an away message that replies for you, and clear it |
| `/zap nym` | Zap someone |
| `/slap nym`, `/hug nym` | Trout, or a hug |
| `/quit` | Disconnect |

**Groups**

| Command | What it does | Who can |
| --- | --- | --- |
| `/group @a @b [name]` | Start a group | Anyone |
| `/addmember @nym` | Add someone | Owner and admins, or members if allowed |
| `/groupinfo` | List the members | Anyone |
| `/kick`, `/ban`, `/unban` `@nym` | Remove, ban, lift a ban | Owner, admins, moderators |
| `/addmod`, `/removemod` `@nym` | Change moderators | Owner, admins |
| `/addadmin`, `/removeadmin` `@nym` | Change admins | Owner |
| `/transferowner @nym` | Hand over the group | Owner |

**Formatting**

| Command | Sends |
| --- | --- |
| `/bold`, `/b` | `**text**` |
| `/italic`, `/i` | `*text*` |
| `/underline`, `/u` | `__text__` |
| `/strike`, `/s` | `~~text~~` |
| `/spoiler` | `\|\|text\|\|` |
| `/subtext` | `-# text` |
| `/code`, `/c` | A code block |
| `/quote`, `/q` | `> text` |
| `/timestamp` | A date and time shown in each reader's own time zone |

</details>

## Nymbot

Nymbot is the AI bot that lives in the app. In a channel, start a message with `?`, mention `@Nymbot`, or reply to one of its messages. That's free, and everyone in the channel sees the answer.

You can also talk to it in a private, encrypted chat, which you pay for with credits bought over Lightning. Standard credits cost 10 sats each and pick a model for you. Pro credits cost 100 sats each and let you choose one, from Anthropic, OpenAI, Google, xAI and others. `?model` lists them with prices. It can look at pictures, make them with `?image` and read text aloud with `?speak`.

`?anon` moves the private chat to a throwaway key that Nymbot can't connect to your nym. Your credits move over as blind vouchers, so the payment doesn't connect them either.

Nymbot also has its own app at [nymbot.ai](https://nymbot.ai). It only runs on our servers, so a copy of Nymchat that you host yourself won't have it.

<details>
<summary><b>All bot commands</b></summary>

<br>

| Command | What it does |
| --- | --- |
| `?ask question` | Ask anything. It can see recent messages in the channel |
| `?summarize` | Sum up the discussion |
| `?define word` | Look up a word |
| `?translate text` | Translate, with the language detected for you |
| `?news` | Headlines |
| `?trivia [category]` | `general`, `history`, `science`, `crypto` or `nostr` |
| `?wordplay [mode]` | `wordle`, `anagram` or `scramble` |
| `?riddle`, `?joke` | One of either |
| `?flip`, `?8ball question`, `?pick a b c` | Let chance decide |
| `?math`, `?units 10 km to mi` | Calculate and convert |
| `?time`, `?btc` | UTC time, Bitcoin price |
| `?who`, `?top`, `?last [N]`, `?seen nym` | Who is here, busy channels, recent messages, when someone was last around |
| `?about`, `?nostr`, `?changelog [version]` | About the app, a Nostr tip, release notes |
| `?help` | The list, inside the app |

In the private chat:

| Command | What it does |
| --- | --- |
| `?balance`, `?buy` | See and buy credits |
| `?model [name\|off]` | Pick a Pro model, or go back to standard |
| `?image description` | Make a picture. `?image models` lists the generators |
| `?speak text` | Make a voice clip, up to 800 characters |
| `?gift @nym`, `?transfer @nym` | Give someone credits, or your whole balance |
| `?anon` | Switch to a throwaway key |

</details>

## Run it yourself

You need Node 22 or newer for the web app.

```sh
git clone https://github.com/Spl0itable/NYM
cd NYM
npm ci
npm run build
python3 -m http.server 8080 -d dist
```

Then open http://localhost:8080. Without the Cloudflare functions the app connects to relays directly, so they see your IP address, and Nymbot, the shop and link previews are missing.

The Android and iOS app is a Flutter project in [`flutter/`](flutter/).

## Verify Build

The web app builds the same way every time, so you can check that the site is running the code in this repository.

Open **About** in the app. It downloads each file it is running, hashes it in your browser, works out a single `bundleHash` from the result, and looks that hash up in the attestations that [GitHub Actions](../../actions/workflows/build-provenance.yml) signs for every commit here. Since the hash comes from the files and not from anything the site claims, a modified site can't vouch for itself.

| About says | Meaning |
| --- | --- |
| ✓ Verified official app | Every file matches a signed build, on the official domain |
| ⚠ Verified build · not the official app | The same code, hosted by someone else |
| ✗ Mismatch or Unofficial build | Files were changed, or no signed build matches |
| ⚠ Provenance unreachable | GitHub couldn't be reached to check |

To check it without trusting the app:

```sh
git clone https://github.com/Spl0itable/NYM
cd NYM
git checkout <commit shown in the About dialog>
npm ci
npm run build   # prints "Build hash: <bundleHash>"
```

The hash should match the one in the About dialog and in that commit's Build provenance run. You can check the signature too:

```sh
gh attestation verify dist/build-manifest.json --repo Spl0itable/NYM
```

<details>
<summary><b>Android and iOS</b></summary>

<br>

**Android.** The app hashes its own APK and compares it with the hash published for that release on [Zapstore](https://zapstore.dev/apps/com.nym.bar). That listing is a signed Nostr event (`kind 3063`), and the app only accepts it from our publisher key. About shows the APK hash and the certificate hash so you can repeat the check elsewhere: run `sha256sum` on the downloaded APK and compare it with the `x` tag of the event on `relay.zapstore.dev`. `keytool -printcert -jarfile <apk>` prints the certificate hash.

**Google Play.** This can't be checked. Google signs the app again and builds a different file for each device, so there is no published hash to compare. The app tells you so. Install the APK if you want to verify it.

**iOS.** This can't be checked either. Apple encrypts every download separately. If you want verified code on an iPhone, use the web app.

</details>

## Warrant canary

[`canary.json`](canary.json) is a signed statement that we have not received a secret government order. A gag order can stop us from talking about one, but it can't make us keep publishing a statement that isn't true. If the canary goes stale or disappears, take that as the message.

It has a date by which it must be renewed, and the latest Bitcoin block hash from when it was signed, which proves it wasn't signed long in advance. The About dialog checks it straight from this repository and shows green when it's current, yellow when it's overdue, and red when the signature is wrong or the file is gone.

## Contributing

Pull requests are welcome. For anything big, open an issue first so we can talk it through. Security problems should go through [private reporting](SECURITY.md) and not a public issue.

If you fork Nymchat, read [AGENTS.md](AGENTS.md). It covers the credit and source link that have to stay.

## Contact

Nymchat is made and run by [21 Million LLC](https://nostrservices.com). The lead developer is [@Luxas#a8df](https://njump.me/npub16jdfqgazrkapk0yrqm9rdxlnys7ck39c7zmdzxtxqlmmpxg04r0sd733sv).

Using Nymchat on nymchat.app means agreeing to the [Terms of Service](https://nymchat.app/terms/) and [Privacy Policy](https://nymchat.app/privacy/).

## License

Copyright © 21 Million LLC

Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0). See the [LICENSE](LICENSE) file for the full text, or https://www.gnu.org/licenses/agpl-3.0.html.

[NOTICE](NOTICE) adds two additional terms under AGPL-3.0 section 7: any copy or modified version not distributed by 21 Million LLC must show the attribution "Based on Nymchat by 21 Million LLC" with a link to the original source, https://github.com/Spl0itable/NYM, in its NOTICE file and on its About screen, and modified versions must mark themselves as modified. The original app shows the credit "© 21 Million LLC" instead. [AGENTS.md](AGENTS.md) explains what that means for a fork.

Map data in `data/` (and the Flutter app's `assets/data/`) comes from [Natural Earth](https://www.naturalearthdata.com/), which is in the public domain, through [world-atlas](https://github.com/topojson/world-atlas) (ISC license) for country outlines. The geohash explorer draws it on the device and loads it only from our own origin; no map tiles or third-party map servers are used.

Town and neighbourhood names from zoom 6 (`data/geo-places-lo.nyp.gz` and `data/geo-places-hi.nyp.gz`, also in the Flutter app's `assets/data/`) come from [GeoNames](https://www.geonames.org/) (cities500 plus every PPLX section from allCountries), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), filtered and thinned by us.
