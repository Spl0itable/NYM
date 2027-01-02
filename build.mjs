import { transform } from 'esbuild';
import { minify as minifyHtml } from 'html-minifier-terser';
import { promises as fs } from 'fs';
import { execSync } from 'child_process';
import path from 'path';
import crypto from 'crypto';

const root = process.cwd();
const dist = path.join(root, 'dist');

const sha8 = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 8);
const sha256b64 = (buf) => 'sha256-' + crypto.createHash('sha256').update(buf).digest('base64');
const toPosix = (p) => p.split(path.sep).join('/');

function gitCommit() {
  const env = process.env.CF_PAGES_COMMIT_SHA || process.env.GITHUB_SHA || process.env.COMMIT_SHA;
  if (env) return env.trim();
  try { return execSync('git rev-parse HEAD').toString().trim(); } catch (_) { return 'unknown'; }
}

function gitCommitTime() {
  try { return execSync('git log -1 --format=%cI').toString().trim(); } catch (_) { return ''; }
}

async function walk(dir) {
  const out = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(full));
    else out.push(full);
  }
  return out;
}

function hashedName(rel, content) {
  const ext = path.extname(rel);
  const stem = rel.slice(0, -ext.length);
  return `${stem}.${sha8(content)}${ext}`;
}

const htmlMinifyOptions = {
  collapseWhitespace: true,
  conservativeCollapse: true,
  removeComments: true,
  removeRedundantAttributes: true,
  minifyCSS: true,
  minifyJS: true,
};

// Keyed like the runtime lookup (makeKey in i18n/strings.mjs), not raw English; returns a build-summary line.
async function emitI18nPacks() {
  let languages;
  let sources;
  let counts;
  let packEntry;
  let makeKey;
  try {
    const strings = await import('./i18n/strings.mjs');
    ({ packEntry, makeKey } = strings);
    ({ sources, counts } = await strings.loadSources());
    languages = await (await import('./i18n/languages.mjs')).loadLanguages();
  } catch (err) {
    return `i18n packs: skipped (${err.message})`;
  }

  // Only strings still in the app.
  const live = new Set(sources);
  const liveKeys = new Set(sources.map((s) => makeKey(s).key));

  let written = 0;
  let bytes = 0;
  let covered = 0;
  for (const lang of languages) {
    let cache;
    try {
      cache = JSON.parse(await fs.readFile(path.join(root, 'i18n', 'cache', `${lang.code}.json`), 'utf8'));
    } catch {
      continue; // No cache for this language yet.
    }
    const pack = {};
    let have = 0;
    for (const [source, translated] of Object.entries(cache)) {
      if (!live.has(source) || typeof translated !== 'string' || !translated) continue;
      // Null when the translation can't be templated back; those stay live-translated.
      const entry = packEntry(source, translated);
      if (!entry) continue;
      const [key, value] = entry;
      if (pack[key] != null) continue; // sources that collapse to one key
      pack[key] = value;
      have++;
    }
    if (have === 0) continue;
    const body = JSON.stringify(pack);
    await emit(path.join('i18n', `${lang.code}.json`), body);
    written++;
    bytes += body.length;
    covered += have / liveKeys.size;
  }

  // Name the catalog source so a pack missing the newest copy shows in the build log.
  const from = counts.dartKind === 'none'
    ? 'markup only — no Flutter catalog found, so app strings are not covered'
    : `${counts.total} strings (${counts.dartKind} catalog + markup)`;
  if (written === 0) return `i18n packs: none (run \`npm run i18n\`) — ${from}`;
  // Coverage, not "complete": untemplatable entries are dropped on purpose.
  return `i18n packs: ${written} languages from ${from}, `
    + `${((covered / written) * 100).toFixed(0)}% of strings covered, `
    + `${(bytes / written / 1024).toFixed(0)} KB each on average`;
}

async function emit(rel, code) {
  const dest = path.join(dist, rel);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.writeFile(dest, code);
}

async function run() {
  await fs.rm(dist, { recursive: true, force: true });
  await fs.mkdir(dist, { recursive: true });

  // rel-from-root path -> hashed rel-from-root path
  const assetMap = new Map();
  // public path ('/js/app.<hash>.js') -> 'sha256-<base64>' of the served bytes
  const manifestFiles = {};

  // Hash data/ first so '/data/...' references in JS get rewritten to hashed names.
  for (const file of await walk(path.join(root, 'data'))) {
    if (file.endsWith('.nyp.gz')) {
      const rel = toPosix(path.relative(root, file));
      const content = await fs.readFile(file);
      const hashed = hashedName(rel, content);
      await emit(hashed, content);
      assetMap.set(rel, hashed);
      manifestFiles['/' + hashed] = sha256b64(content);
      continue;
    }
    if (!file.endsWith('.json')) continue;
    const rel = toPosix(path.relative(root, file));
    const code = JSON.stringify(JSON.parse(await fs.readFile(file, 'utf8')));
    const hashed = hashedName(rel, code);
    await emit(hashed, code);
    assetMap.set(rel, hashed);
    manifestFiles['/' + hashed] = sha256b64(Buffer.from(code));
  }

  for (const file of await walk(path.join(root, 'images'))) {
    const rel = toPosix(path.relative(root, file));
    if (rel.startsWith('images/readme/')) continue;
    const content = await fs.readFile(file);
    const hashed = hashedName(rel, content);
    await emit(hashed, content);
    assetMap.set(rel, hashed);
  }

  for (const file of (await walk(path.join(root, 'js', 'vendor'))).filter((f) => f.endsWith('.wasm'))) {
    const rel = toPosix(path.relative(root, file));
    const content = await fs.readFile(file);
    const hashed = hashedName(rel, content);
    await emit(hashed, content);
    assetMap.set(rel, hashed);
    manifestFiles['/' + hashed] = sha256b64(content);
  }

  // Leaves first so '/js/...' references are rewritten to hashed names before hashing the referrer.
  const jsWave = (rel) => {
    if (rel === 'js/nostr-tools.js' || rel.startsWith('js/vendor/')) return 0;
    // Worker dependencies before workers, workers before their referrers.
    if (rel === 'js/modules/syntax-highlight.js' || rel === 'js/geo-decode.js' || rel === 'js/modules/geo-places.js'
        || rel === 'js/modules/message-format.js' || rel === 'js/modules/media-notes.js' || rel === 'js/modules/nick-parse.js'
        || rel === 'js/modules/call-link-icon.js' || rel === 'js/modules/ln-invoice.js' || rel === 'js/modules/cashu-token.js' || rel === 'js/modules/scruple-token.js' || rel === 'js/modules/bitchat-verify.js') return 1;
    if (rel === 'js/verify-worker.js' || rel === 'js/highlight-worker.js'
        || rel === 'js/geo-decode-worker.js' || rel === 'js/format-worker.js' || rel === 'js/geo-street-worker.js' || rel === 'js/scruple-worker.js') return 2;
    return 3;
  };
  const jsFiles = (await walk(path.join(root, 'js')))
    .filter((f) => f.endsWith('.js'))
    .sort((a, b) => jsWave(toPosix(path.relative(root, a))) - jsWave(toPosix(path.relative(root, b))));
  const { catalogHash, stampCatalog } = await import('./i18n/catalog-key.mjs');
  const i18nCatalog = catalogHash((await (await import('./i18n/strings.mjs')).loadSources()).sources);
  for (const file of jsFiles) {
    const rel = toPosix(path.relative(root, file));
    let src = await fs.readFile(file, 'utf8');
    if (rel === 'js/modules/i18n.js') src = stampCatalog(src, i18nCatalog);
    for (const [orig, hashed] of assetMap) src = src.split('/' + orig).join('/' + hashed);
    const { code } = await transform(src, { loader: 'js', minify: true, legalComments: 'none' });
    const hashed = hashedName(rel, code);
    await emit(hashed, code);
    assetMap.set(rel, hashed);
    manifestFiles['/' + hashed] = sha256b64(Buffer.from(code));
  }

  for (const file of await walk(path.join(root, 'css'))) {
    if (!file.endsWith('.css')) continue;
    const rel = toPosix(path.relative(root, file));
    let src = await fs.readFile(file, 'utf8');
    for (const [orig, hashed] of assetMap) src = src.split('/' + orig).join('/' + hashed);
    const { code, warnings } = await transform(src, { loader: 'css', minify: true, legalComments: 'none' });
    if (warnings.length) {
      const w = warnings[0];
      throw new Error(`${rel}:${w.location ? w.location.line : '?'} ${w.text}`);
    }
    const hashed = hashedName(rel, code);
    await emit(hashed, code);
    assetMap.set(rel, hashed);
    manifestFiles['/' + hashed] = sha256b64(Buffer.from(code));
  }

  // Longest keys first so shorter paths can't partially shadow longer ones.
  const replacements = [...assetMap.entries()].sort((a, b) => b[0].length - a[0].length);
  const rewriteHtml = (html) => {
    for (const [orig, hashed] of replacements) html = html.split(orig).join(hashed);
    return html;
  };

  const rawIndex = rewriteHtml(await fs.readFile(path.join(root, 'index.html'), 'utf8'));
  const buildMeta = '<meta name="nym-build" content="">';
  if (!rawIndex.includes(buildMeta)) throw new Error('index.html has no nym-build meta');
  const buildId = sha8([...assetMap.values()].sort().join('|') + rawIndex + await fs.readFile(path.join(root, 'sw.js'), 'utf8'));
  const indexHtml = rawIndex.replace(buildMeta, `<meta name="nym-build" content="${buildId}">`);
  const indexOut = await minifyHtml(indexHtml, htmlMinifyOptions);
  await emit('index.html', indexOut);
  manifestFiles['/index.html'] = sha256b64(Buffer.from(indexOut));

  const notFoundHtml = rewriteHtml(await fs.readFile(path.join(root, '404.html'), 'utf8'));
  const notFoundOut = await minifyHtml(notFoundHtml, htmlMinifyOptions);
  await emit('404.html', notFoundOut);

  await emit('robots.txt', await fs.readFile(path.join(root, 'robots.txt')));

  // The app is one page; the site's real sitemap is on the apex domain.
  await emit('sitemap.xml', await fs.readFile(path.join(root, 'sitemap.xml')));

  // Markdown pointer file for AI agents and automated readers.
  await emit('llms.txt', await fs.readFile(path.join(root, 'llms.txt')));

  // Retired /static/*.html pages redirect to the apex domain for shipped app builds.
  await emit('_redirects', await fs.readFile(path.join(root, '_redirects')));

  await emit('_routes.json', await fs.readFile(path.join(root, '_routes.json')));

  // Vulnerability-disclosure pointer (RFC 9116).
  await emit('.well-known/security.txt', await fs.readFile(path.join(root, '.well-known', 'security.txt')));
  for (const name of ['apple-app-site-association', 'assetlinks.json']) {
    await emit(`.well-known/${name}`, await fs.readFile(path.join(root, '.well-known', name)));
  }

  // NYMCHAT_VERSION from js/app.js, served so native apps can show the live version.
  const appJsSource = await fs.readFile(path.join(root, 'js', 'app.js'), 'utf8');
  const versionMatch = appJsSource.match(/NYMCHAT_VERSION\s*=\s*['"]([^'"]+)['"]/);
  const appVersion = versionMatch ? versionMatch[1] : 'unknown';
  await emit('version.json', JSON.stringify({ version: appVersion, build: buildId }));

  const packSummary = await emitI18nPacks();

  // Per-build cache version so each deploy gets a fresh cache and old ones are pruned on activate.
  const swVersion = sha8([...assetMap.values()].sort().join('|'));

  // Critical shell assets to precache on SW install (hashed names).
  const criticalSources = [
    'css/styles-core.css', 'css/styles-shell.css', 'css/styles-chat.css',
    'css/styles-components.css', 'css/styles-themes-responsive.css', 'css/styles-columns.css',
    'css/no-inline.css',
    'js/defer-css.js', 'js/storage-guard.js', 'js/accounts.js', 'js/theme-init.js', 'js/setup-modal-init.js',
    'js/languages.js', 'js/first-lang.js',
    'js/modules/call-link-icon.js', 'js/modules/menu-dots-icon.js',
    'js/modules/inline-bindings.js', 'js/modules/dialog.js', 'js/modules/sheets.js',
    'js/nostr-tools.js',
    'js/app.js', 'js/vendor/ml-kem.js', 'js/nym-crypto.js', 'js/modules/crypto-pool.js',
    'js/modules/pq.js',
    'js/modules/persistence.js', 'js/modules/key-vault.js', 'js/modules/decoy-chats.js', 'js/modules/duress.js', 'js/modules/dead-switch.js', 'js/modules/dead-switch-ui.js', 'js/modules/bip39-words.js', 'js/modules/cashu.js', 'js/modules/ecash.js', 'js/modules/nwc.js', 'js/modules/ecash-ui.js', 'js/modules/scruple-token.js', 'js/modules/scruple.js', 'js/modules/scruple-ui.js', 'js/modules/scruple-zaps.js', 'js/modules/wallet-ui.js', 'js/modules/cover-traffic.js', 'js/modules/quiet-lane.js', 'js/modules/panic.js',
    'js/modules/remote-panic.js', 'js/modules/remote-panic-ui.js',
    'js/modules/ai-consent.js',
    'js/modules/attest.js', 'js/modules/filter-packs.js', 'js/modules/nick-parse.js', 'js/modules/content-filter.js', 'js/modules/first-msg.js', 'js/modules/emoji-block.js', 'js/modules/pm-block.js', 'js/modules/pm-block-ui.js', 'js/modules/channel-block.js', 'js/modules/channel-block-ui.js', 'js/modules/report-record.js', 'js/modules/event-details.js',
    'js/modules/wrap-outbox.js', 'js/modules/d1-cursor.js', 'js/modules/bridge-block.js', 'js/modules/encrypted-blob.js', 'js/modules/bitchat-verify.js', 'js/modules/bitchat-react.js', 'js/modules/bitchat-frame.js', 'js/modules/relay-add.js', 'js/modules/relay-block.js',
    'js/modules/relays.js', 'js/modules/nostr-core.js', 'js/modules/nym-suffix.js', 'js/modules/users.js',
    'js/modules/channel-name.js', 'js/modules/channels.js', 'js/modules/syntax-highlight.js', 'js/modules/messages.js',
    'js/modules/pms.js', 'js/modules/groups.js', 'js/modules/ui-context.js',
    'js/modules/update-banner.js',
    'js/modules/init.js', 'js/modules/build-verify.js', 'js/modules/canary-verify.js',
    'js/modules/columns.js', 'js/modules/threads.js', 'js/modules/key-backup.js',
    'js/modules/passkey-backup.js',
    'js/modules/mesh/mesh-protocol.js', 'js/modules/mesh/mesh-crypto.js', 'js/modules/mesh/mesh-transport.js', 'js/modules/mesh/mesh-courier.js', 'js/modules/mesh/mesh-sync.js', 'js/modules/mesh/mesh-extras.js', 'js/modules/mesh/mesh-route-exchange.js', 'js/modules/mesh/mesh-notices.js', 'js/modules/mesh/mesh-topology.js', 'js/modules/mesh/mesh-events.js', 'js/modules/mesh/mesh-cover.js', 'js/modules/mesh/mesh-links.js', 'js/modules/mesh/mesh-service.js', 'js/modules/mesh/mesh-ui.js', 'js/modules/mesh/mesh-faces.js', 'js/modules/mesh/mesh-offline-ui.js', 'js/modules/mesh/mesh-outbox.js',
    'js/vendor/qrcode.min.js', 'images/nym-qr-mark.png', 'images/nym-badge.png', 'js/vendor/jsqr.min.js',
  ];
  const precache = criticalSources
    .map((rel) => assetMap.get(rel))
    .filter(Boolean)
    .map((hashed) => '/' + hashed);

  const swSrc = await fs.readFile(path.join(root, 'sw.js'), 'utf8');
  const swOut = swSrc
    .replace('__CACHE_VERSION__', swVersion)
    .replace('__PRECACHE_ASSETS__', JSON.stringify(precache));
  await emit('sw.js', swOut);
  manifestFiles['/sw.js'] = sha256b64(Buffer.from(swOut));

  // Reproducible: bundleHash covers only hashed assets and builtAt is the commit time.
  const bundleHash = crypto.createHash('sha256')
    .update(Object.keys(manifestFiles).sort().map((p) => p + ':' + manifestFiles[p]).join('\n'))
    .digest('hex');
  const commit = gitCommit();
  await emit('bundle-hash.txt', bundleHash + '\n');
  await emit('build-manifest.json', JSON.stringify({
    app: 'nymchat',
    commit,
    builtAt: gitCommitTime(),
    algo: 'sha256',
    bundleHash,
    files: manifestFiles,
  }, null, 2));

  // Immutable caching for hashed assets, no-cache for entry.
  const headers = await fs.readFile(path.join(root, '_headers'), 'utf8');
  const cacheRules = `

/js/*
  Cache-Control: public, max-age=31536000, immutable
/css/*
  Cache-Control: public, max-age=31536000, immutable
/data/*
  Cache-Control: public, max-age=31536000, immutable
/images/*
  Cache-Control: public, max-age=31536000, immutable
/i18n/*
  Cache-Control: public, max-age=86400
/index.html
  Cache-Control: no-cache
/404.html
  Cache-Control: no-cache
/
  Cache-Control: no-cache
/sw.js
  Cache-Control: no-cache
/build-manifest.json
  Cache-Control: no-cache
/version.json
  Cache-Control: public, max-age=300
/llms.txt
  Cache-Control: public, max-age=3600
`;
  await emit('_headers', headers.replace(/\s*$/, '') + cacheRules);

  console.log(`Built ${assetMap.size} assets to dist/.`);
  console.log(packSummary);
  console.log(`Build hash: ${bundleHash}`);
  console.log(`Commit: ${commit}`);
}

run().catch((e) => { console.error(e); process.exit(1); });
