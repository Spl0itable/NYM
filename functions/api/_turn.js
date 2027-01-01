var TURN_API = "https://rtc.live.cloudflare.com/v1/turn/keys/";
var TURN_TTL_SEC = 3600;
var TURN_RING_TTL_SEC = 600;
var TURN_TIMEOUT_MS = 4000;

function turnConfigured(env) {
  return !!(env && env.TURN_KEY_ID && env.TURN_KEY_API_TOKEN);
}

function cleanIceServers(list) {
  var out = [];
  (Array.isArray(list) ? list : list ? [list] : []).forEach(function (s) {
    if (!s || typeof s !== "object") return;
    var urls = (Array.isArray(s.urls) ? s.urls : [s.urls]).filter(function (u) {
      return typeof u === "string" && /^turns?:[^\s]+$/.test(u) && !/:53(\?|$)/.test(u);
    });
    if (!urls.length || typeof s.username !== "string" || typeof s.credential !== "string") return;
    out.push({ urls: urls, username: s.username, credential: s.credential });
  });
  return out;
}

async function turnServers(env, ttl, fetcher) {
  if (!turnConfigured(env)) return { iceServers: [], ttl: 0 };
  var res = await (fetcher || fetch)(TURN_API + encodeURIComponent(env.TURN_KEY_ID) + "/credentials/generate-ice-servers", {
    method: "POST",
    headers: { "Authorization": "Bearer " + env.TURN_KEY_API_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify({ ttl: ttl }),
    signal: AbortSignal.timeout(TURN_TIMEOUT_MS)
  });
  if (!res.ok) throw new Error("turn " + res.status);
  var data = await res.json();
  var servers = cleanIceServers(data && data.iceServers);
  return { iceServers: servers, ttl: servers.length ? ttl : 0 };
}

export { turnConfigured, cleanIceServers, turnServers, TURN_TTL_SEC, TURN_RING_TTL_SEC };
