const CACHE_NAME = 'mushaf-cache-v235';
// Book files (books/<id>/NNN.json - تفسير البرهان etc.), one per surah: served
// cache-first from their own cache, which app updates never clear.
const BOOKS_CACHE_NAME = 'mushaf-books-v1';
const APP_SHELL = ['./index.html', './manifest.json'];
// Recitation audio downloaded via the "⬇" download manager in the app is
// stored in this separate cache (page JS writes to it directly through the
// Cache API - see downloadAudioUrl() in work.html). This worker's only job
// for it is to serve a matching request from that cache first, so a
// downloaded ayah/surah plays back offline exactly like it would online.
const AUDIO_CACHE_NAME = 'mushaf-audio-v1';
const AUDIO_HOSTS = ['everyayah.com', 'mp3quran.net', 'cdn.islamic.network', 'quranicaudio.com', 'audio.qurancdn.com'];
// مصحّح التلاوة: its listening model (model/*.onnx on this site) and the onnxruntime-web
// files (jsDelivr) are kept in their own cache once fetched, so the trainer
// works offline afterwards and an app update doesn't download them again.
// صوت كريم (tts/): the Arabic reading voice, filled by the page when asked for
const VOICE_CACHE_NAME = 'mushaf-voice-v1';
const TAJWEED_CACHE_NAME = 'mushaf-tajweed-v4';
const TAJWEED_HOSTS = ['huggingface.co', 'cdn.jsdelivr.net', 'unpkg.com'];
// The saved copy of a file: from this version's own copy first; only if it
// has none yet, from the newest older copy still kept. (A plain
// caches.match() looks through the caches oldest first, so after an update
// whose first download was cut short it could bring back a much older
// version of the page on a slow connection.)
function appVersionOf(name) { const m = /^mushaf-cache-v(\d+)$/.exec(name); return m ? parseInt(m[1], 10) : -1; }
function savedCopy(request) {
  return caches.open(CACHE_NAME).then((c) => c.match(request)).then((hit) => hit || caches.keys().then((keys) => {
    const older = keys.filter((k) => k !== CACHE_NAME && appVersionOf(k) >= 0).sort((a, b) => appVersionOf(b) - appVersionOf(a));
    let p = Promise.resolve(undefined);
    older.forEach((k) => { p = p.then((r) => r || caches.open(k).then((c) => c.match(request))); });
    return p;
  }));
}
// once this version holds the page, older copies of the app go (never a newer
// one: a version just installed may be waiting beside this one)
function dropOlderAppCaches() {
  return caches.keys().then((keys) => Promise.all(keys.filter((k) => appVersionOf(k) >= 0 && appVersionOf(k) < appVersionOf(CACHE_NAME)).map((k) => caches.delete(k))));
}
const pageTag = (r) => (r && (r.headers.get('etag') || r.headers.get('last-modified'))) || '';
function refreshPage() {
  return Promise.all([caches.open(CACHE_NAME), fetch('./index.html', { cache: 'no-cache' })]).then(([cache, resp]) => {
    if (!resp || !resp.ok) return undefined;
    return cache.match('./index.html').then((old) => {
      if (old && pageTag(old) && pageTag(old) === pageTag(resp)) return dropOlderAppCaches(); // nothing new
      return cache.put('./index.html', resp).then(() => dropOlderAppCaches()).then(() => (old
        ? self.clients.matchAll({ type: 'window' }).then((cs) => cs.forEach((c) => c.postMessage({ type: 'mushaf-update-ready' })))
        : undefined));
    });
  });
}
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL.map((u) => new Request(u, { cache: 'no-cache' })))).catch(() => {}));
  self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  // Old app copies are deleted only once this version's own copy of the page
  // is fully saved. On a slow or broken connection the install step can fail
  // to save it; deleting the previous copy then would leave nothing to open
  // offline or on 3G. The old copy is kept (and still served) until a later
  // visit manages to save the new one.
  event.waitUntil(caches.open(CACHE_NAME).then((c) => c.match('./index.html')).then((have) => {
    if (!have) return;
    return caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME && k !== AUDIO_CACHE_NAME && k !== BOOKS_CACHE_NAME && k !== TAJWEED_CACHE_NAME && k !== VOICE_CACHE_NAME).map((k) => caches.delete(k))));
  }));
  self.clients.claim();
});
// This version's own copy of the page can be missing (its download was cut
// short, or the version before it cleared it away while handing over): looked
// at once, a little after this version starts serving, and fetched if so.
let copyChecked = false;
function checkOwnCopy() {
  return new Promise((r) => setTimeout(r, 9000)).then(() => caches.open(CACHE_NAME)).then((c) => c.match('./index.html')).then((have) => (have ? undefined : refreshPage())).catch(() => { copyChecked = false; });
}
self.addEventListener('fetch', (event) => {
  if (!copyChecked) { copyChecked = true; event.waitUntil(checkOwnCopy()); }
  if (event.request.method !== 'GET') return;
  let hostname = '';
  try { hostname = new URL(event.request.url).hostname; } catch (e) { /* ignore */ }
  const isAudio = AUDIO_HOSTS.some((h) => hostname === h || hostname.endsWith('.' + h));
  const isTajweedModel = /\/model\/[^/]+\.onnx$/.test(new URL(event.request.url).pathname) || /\/tajweed\/\d+\.json$/.test(new URL(event.request.url).pathname);
  if (isTajweedModel || TAJWEED_HOSTS.some((h) => hostname === h)) {
    event.respondWith(
      caches.open(TAJWEED_CACHE_NAME).then((cache) =>
        cache.match(event.request.url).then((cached) => cached || fetch(event.request).then((resp) => {
          if (resp && resp.ok) cache.put(event.request.url, resp.clone()).catch(() => {});
          return resp;
        }))
      )
    );
    return;
  }
  if (/\/tts\/[^?]+$/.test(new URL(event.request.url).pathname)) {
    // only served from here; the page itself fills it (with its progress shown)
    event.respondWith(caches.open(VOICE_CACHE_NAME).then((cache) => cache.match(event.request.url)).then((hit) => hit || fetch(event.request)));
    return;
  }
  if (isAudio) {
    event.respondWith(
      caches.open(AUDIO_CACHE_NAME).then((cache) =>
        cache.match(event.request).then((cached) => cached || fetch(event.request, { mode: 'no-cors' }).catch(() => undefined))
      )
    );
    return;
  }
  if (/\/books\/[^/]+\/\d+\.json$/.test(new URL(event.request.url).pathname)) {
    event.respondWith(
      caches.open(BOOKS_CACHE_NAME).then((cache) =>
        cache.match(event.request.url).then((cached) => cached || fetch(event.request).then((resp) => {
          if (resp && resp.ok) cache.put(event.request.url, resp.clone());
          return resp;
        }))
      )
    );
    return;
  }
  // The app's own page: the saved copy is shown at once, with no waiting for
  // the network. A few seconds later - once it has opened - the site is asked
  // whether it has a newer one; if so it is saved, and used from the next
  // opening on (see the page's update script).
  const reqUrl = new URL(event.request.url);
  const scope = new URL('./', self.location.href);
  if (reqUrl.origin === scope.origin && (reqUrl.pathname === scope.pathname || reqUrl.pathname === scope.pathname + 'index.html')) {
    event.respondWith(savedCopy('./index.html').then((hit) => hit || savedCopy('./')).then((hit) => {
      if (hit) { event.waitUntil(new Promise((r) => setTimeout(r, 6000)).then(refreshPage).catch(() => {})); return hit; }
      return fetch(event.request, { cache: 'no-cache' }).then((resp) => {
        if (resp && resp.ok) { const copy = resp.clone(); event.waitUntil(caches.open(CACHE_NAME).then((c) => c.put('./index.html', copy)).catch(() => {})); }
        return resp;
      });
    }));
    return;
  }
  // Network-first with a time limit: an update published to the site still
  // shows up on the very next open whenever the connection is reasonably
  // quick, but on a slow connection (3G) the app no longer sits waiting for
  // the ~5 MB page - after NETWORK_WAIT_MS the saved copy is shown at once,
  // while the download carries on in the background and refreshes the saved
  // copy for the next open. Offline, the saved copy is used straight away.
  const NETWORK_WAIT_MS = 1800;
  const sameOrigin = new URL(event.request.url).origin === self.location.origin;
  const isPage = event.request.mode === 'navigate' || /\/(index\.html)?$/.test(new URL(event.request.url).pathname);
  let servedSaved = false; // the saved copy was shown because the network was slow
  const network = fetch(event.request, sameOrigin ? { cache: 'no-cache' } : undefined).then((resp) => {
    if (resp && resp.ok) {
      const clone = resp.clone();
      return caches.open(CACHE_NAME).then((cache) => cache.match(event.request).then((old) => {
        // The page on screen came from the saved copy and the site now has a
        // different version: once it's saved, tell the page, which switches to it
        // quietly at a safe moment (see the page's update script).
        const changed = !old || (old.headers.get('etag') || old.headers.get('last-modified') || '') !== (resp.headers.get('etag') || resp.headers.get('last-modified') || '');
        return cache.put(event.request, clone).then(() => {
          if (isPage) dropOlderAppCaches().catch(() => {});
          if (isPage && servedSaved && changed) {
            self.clients.matchAll({ type: 'window' }).then((cs) => cs.forEach((c) => c.postMessage({ type: 'mushaf-update-ready' })));
          }
        });
      })).then(() => resp, () => resp);
    }
    return resp;
  });
  event.waitUntil(network.catch(() => {}));
  const cachedCopy = () => savedCopy(event.request).then((cached) => cached || (event.request.mode === 'navigate' ? savedCopy('./index.html') : undefined));
  event.respondWith(new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done && r) { done = true; resolve(r); } };
    network.then(finish, () => cachedCopy().then((c) => { if (!done) { done = true; resolve(c || Response.error()); } }));
    setTimeout(() => { if (!done) cachedCopy().then((c) => { if (!done && c) servedSaved = true; finish(c); }); }, NETWORK_WAIT_MS);
  }));
});
