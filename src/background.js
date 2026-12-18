const API = "https://api.spoteez.cc/api/v1/me";
const MAX_AGE_SEC = 14 * 24 * 3600 - 600;
const RECENT_LIMIT = 20;
const USER_SCRIPT_IDS = ["spoteez-user-main", "spoteez-user-content"];

const ERRORS = {
  no_token: "Вставьте токен из /scrobble_token",
  unauthorized: "Токен неверный или отозван — выпустите новый: /scrobble_token",
  lastfm_auth_required: "Нет доступа к Last.fm — откройте /scrobble_mode и снова выберите Last.fm",
  lastfm_unavailable: "Last.fm не ответил, повторим позже",
  subscription_required: "Подпишитесь на @spoteezy, чтобы треки засчитывались",
  network: "Нет связи с api.spoteez.cc, повторим позже",
  rate_limited: "Слишком много запросов, повторим позже",
  server: "Бот перезапускается, повторим позже",
};

const local = chrome.storage.local;
const session = chrome.storage.session;

async function getSettings() {
  return local.get({ token: "", enabled: true, sites: [] });
}

async function api(method, path, body) {
  const { token } = await getSettings();
  if (!token) return { status: 0, error: "no_token" };
  let res;
  try {
    res = await fetch(API + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    return { status: 0, error: "network" };
  }
  let data = null;
  try {
    data = await res.json();
  } catch {}
  let error = data && data.error;
  if (!res.ok && !error) error = res.status === 429 ? "rate_limited" : res.status >= 500 ? "server" : `http_${res.status}`;
  return { status: res.status, ok: res.ok, data, error };
}

async function setError(code) {
  await local.set({ lastError: code ? { code, text: ERRORS[code] || code, at: Date.now() } : null });
  const fatal = ["no_token", "unauthorized", "lastfm_auth_required"].includes(code);
  chrome.action.setBadgeBackgroundColor({ color: "#e5484d" });
  chrome.action.setBadgeText({ text: fatal ? "!" : "" });
}

async function handleResult(r) {
  if (r.ok) {
    const { lastError } = await local.get("lastError");
    if (lastError && lastError.code !== "subscription_required") await setError(null);
  } else {
    await setError(r.error);
  }
  return r;
}

async function nowPlaying(tabId, track, site) {
  await session.set({ owner: tabId, nowPlaying: { ...track, site, at: Date.now() } });
  await handleResult(await api("POST", track.video_source ? "/video/now-playing" : "/now-playing", track));
}

async function stop(tabId) {
  const { owner } = await session.get("owner");
  if (owner !== tabId) return;
  await session.set({ owner: null, nowPlaying: null });
  await handleResult(await api("DELETE", "/now-playing"));
}

async function enqueue(listen, site) {
  const { queue = [] } = await local.get("queue");
  const dup = queue.some((q) => q.played_at === listen.played_at && q.artist === listen.artist && q.track === listen.track);
  if (!dup) queue.push({ ...listen, _site: site });
  await local.set({ queue });
  await flush();
}

let flushing = null;
function flush() {
  if (!flushing) flushing = doFlush().finally(() => (flushing = null));
  return flushing;
}

async function doFlush() {
  const nowSec = Math.floor(Date.now() / 1000);
  const blocked = new Set();
  for (;;) {
    let { queue = [] } = await local.get("queue");
    const fresh = queue.filter((q) => nowSec - q.played_at < MAX_AGE_SEC);
    if (fresh.length !== queue.length) await local.set({ queue: fresh });
    queue = fresh;
    if (!queue.length) return;

    // Also protect YouTube listens left in the 1.0 offline queue.
    for (const q of queue) {
      if (q._site !== 'music.youtube.com' && /(^|\.)youtube\.com$/.test(q._site)) q.video_source = 'YOUTUBE';
    }
    const first = queue.find((q) => !blocked.has(!!q.video_source));
    if (!first) return;
    const video = !!first.video_source;
    const indices = new Set();
    const batch = queue.filter((q, i) => {
      if (!!q.video_source !== video || indices.size >= 50) return false;
      indices.add(i);
      return true;
    });
    const listens = batch.map(({ _site, ...l }) => l);
    const r = await api("POST", video ? "/video/listens" : "/listens", { listens });

    if (!r.ok && !(r.status === 400 && ["bad_listens", "bad_json", "bad_body"].includes(r.error))) {
      await handleResult(r);
      blocked.add(video);
      continue;
    }

    const rejected = new Map(((r.data && r.data.rejected) || []).map((x) => [x.index, x.error]));
    const { recent = [] } = await local.get("recent");
    batch.forEach((l, i) => {
      recent.unshift({
        artist: l.artist,
        track: l.track,
        cover_url: l.cover_url || null,
        site: l._site,
        played_at: l.played_at,
        status: !r.ok ? "rejected" : rejected.has(i) ? `rejected:${rejected.get(i)}` : r.data.subscription_required ? "pending" : "ok",
      });
    });

    const { queue: latest = [] } = await local.get("queue");
    await local.set({
      queue: latest.filter((_, i) => !indices.has(i)),
      recent: recent.slice(0, RECENT_LIMIT),
      subscription: r.data && r.data.subscription_required ? { required: true, channel: r.data.channel || "https://t.me/spoteezy" } : { required: false },
    });

    if (r.ok && r.data.subscription_required) await setError("subscription_required");
    else if (!blocked.size) await handleResult(r);
  }
}

async function checkToken() {
  const r = await handleResult(await api("GET", ""));
  if (r.ok) {
    await local.set({ me: r.data, subscription: { required: !r.data.subscribed, channel: "https://t.me/spoteezy" } });
    flush();
  }
  return r;
}

async function syncUserScripts() {
  const { sites } = await getSettings();
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: USER_SCRIPT_IDS }).catch(() => []);
  if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: existing.map((s) => s.id) });
  if (!sites.length) return;
  const matches = sites.map((origin) => `${origin}/*`);
  await chrome.scripting.registerContentScripts([
    { id: USER_SCRIPT_IDS[0], matches, js: ["src/page.js"], world: "MAIN", runAt: "document_start" },
    { id: USER_SCRIPT_IDS[1], matches, js: ["src/content.js"], runAt: "document_start" },
  ]);
}

async function addSite(origin, tabId) {
  const { sites } = await getSettings();
  if (!sites.includes(origin)) sites.push(origin);
  await local.set({ sites });
  await syncUserScripts();
  if (tabId != null) {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["src/page.js"], world: "MAIN" }).catch(() => {});
    await chrome.scripting.executeScript({ target: { tabId }, files: ["src/content.js"] }).catch(() => {});
  }
}

async function removeSite(origin) {
  const { sites } = await getSettings();
  await local.set({ sites: sites.filter((s) => s !== origin) });
  await syncUserScripts();
  await chrome.permissions.remove({ origins: [`${origin}/*`] }).catch(() => {});
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab ? sender.tab.id : null;
  (async () => {
    if (["np", "stop", "listen"].includes(msg.type)) {
      const { enabled, token } = await getSettings();
      if (!enabled) return null;
      if (!token) return setError("no_token");
      if (msg.type === "np") return nowPlaying(tabId, msg.track, msg.site);
      if (msg.type === "stop") return stop(tabId);
      return enqueue(msg.listen, msg.site);
    }
    switch (msg.type) {
      case "check":
        return checkToken();
      case "flush":
        return flush();
      case "setEnabled":
        await local.set({ enabled: msg.enabled });
        if (!msg.enabled) {
          const { owner } = await session.get("owner");
          if (owner != null) await stop(owner);
        }
        return null;
      case "addSite":
        return addSite(msg.origin, msg.tabId);
      case "removeSite":
        return removeSite(msg.origin);
    }
    return null;
  })().then(sendResponse, (e) => sendResponse({ error: String(e) }));
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => stop(tabId));

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "flush") flush();
});

function init() {
  chrome.alarms.create("flush", { periodInMinutes: 1 });
  syncUserScripts().catch(() => {});
}
chrome.runtime.onInstalled.addListener(init);
chrome.runtime.onStartup.addListener(init);
