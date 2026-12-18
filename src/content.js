// Isolated world: turns page snapshots into now-playing / pause / listen events.
(() => {
  if (window.__spoteezContent) return;
  window.__spoteezContent = true;

  const MAX_GAP_MS = 5000;
  const RESEND_NP_MS = 4 * 60 * 1000;
  let cur = null;

  function send(msg) {
    try {
      chrome.runtime.sendMessage(msg).catch(() => {});
    } catch {
      // extension was reloaded; this content script is orphaned
    }
  }

  const clean = (s, max) => String(s || "").replace(/\s+/g, " ").trim().slice(0, max);
  const okUrl = (u) => typeof u === "string" && /^https?:\/\//i.test(u) && u.length <= 1024;

  const host = location.hostname.toLowerCase();
  const on = (name) => host === name || host.endsWith(`.${name}`);
  function videoSource(s) {
    // Music players often use a <video> element even for audio-only streams.
    if (host === 'music.youtube.com' || /^(music\.yandex\.|open\.spotify\.|music\.apple\.|listen\.tidal\.)/.test(host) ||
        ['soundcloud.com', 'bandcamp.com', 'deezer.com', 'zvuk.com'].some(on)) return null;
    if (on('youtube.com') || on('youtu.be') || on('youtube-nocookie.com')) return 'YOUTUBE';
    if (s.kino || on('kino.pub')) return 'KINOPUB';
    if (on('rutube.ru')) return 'RUTUBE';
    if (on('twitch.tv')) return 'TWITCH';
    if (on('vimeo.com')) return 'VIMEO';
    if (on('vkvideo.ru') || ((on('vk.ru') || on('vk.com')) && s.video)) return 'VK VIDEO';
    return s.video ? 'VIDEO' : null;
  }

  function trackPayload(s) {
    const p = { artist: s.artist, track: s.track };
    if (s.album) p.album = s.album;
    if (s.cover_url) p.cover_url = s.cover_url;
    // Videos use the server's renewable 5-minute lease, even for long movies.
    if (s.video_source) return { ...p, video_source: s.video_source };
    if (s.duration && s.duration >= 1 && s.duration <= 3600) p.duration_sec = Math.round(s.duration);
    if (s.position != null) p.position_sec = Math.max(0, Math.min(3600, Math.round(s.position)));
    return p;
  }

  function sendNowPlaying(s, now) {
    cur.lastNp = now;
    cur.npDuration = s.duration;
    send({ type: "np", track: trackPayload(s), site: location.hostname });
  }

  function startSession(s, key, now) {
    cur = {
      key,
      startedAt: Math.floor(now / 1000 - (s.video_source ? 0 : s.position || 0)),
      listenedMs: 0,
      lastTick: now,
      lastPos: s.position,
      playing: false,
      scrobbled: false,
      lastNp: 0,
      npDuration: null,
    };
  }

  function tick(raw) {
    const now = Date.now();
    const s = raw && {
      ...raw,
      artist: clean(raw.artist, 256).replace(/ - Topic$/, ""),
      track: clean(raw.track, 256),
      album: clean(raw.album, 256),
      cover_url: okUrl(raw.cover_url) ? raw.cover_url : null,
    };

    if (s) {
      s.video_source = videoSource(s);
      if (s.video_source) {
        s.artist ||= s.video_source;
        if (!s.video || !s.playing) s.playing = false;
        if (s.video_source === 'YOUTUBE' && !/^\/(watch|shorts\/|live\/|embed\/)/.test(location.pathname)) s.playing = false;
      }
    }
    if (!s || !s.artist || !s.track) {
      if (cur && cur.playing) send({ type: "stop" });
      cur = null;
      return;
    }

    const key = `${s.video_source || ''}\u0000${s.artist}\u0000${s.track}`.toLowerCase();
    const dt = now - (cur ? cur.lastTick : now);
    const restarted =
      cur && cur.key === key && cur.scrobbled && s.position != null && cur.lastPos != null && s.position < 5 && cur.lastPos > 30;

    if (!cur || cur.key !== key || restarted) {
      if (cur && cur.playing && !s.playing) send({ type: "stop" });
      startSession(s, key, now);
    }

    if (cur.playing && s.playing) cur.listenedMs += Math.min(dt, MAX_GAP_MS);

    if (s.playing) {
      const seeked =
        cur.playing && s.position != null && cur.lastPos != null && Math.abs(s.position - cur.lastPos - dt / 1000) > 5;
      const durationArrived = s.duration && !cur.npDuration;
      if (!cur.playing || seeked || durationArrived || now - cur.lastNp > RESEND_NP_MS) sendNowPlaying(s, now);
    } else if (cur.playing) {
      send({ type: "stop" });
    }

    cur.playing = s.playing;
    cur.lastTick = now;
    cur.lastPos = s.position;

    if (!cur.scrobbled) {
      const dur = s.duration;
      if (dur && dur < 30) return;
      const needSec = dur ? Math.min(dur / 2, 240) : 240;
      if (cur.listenedMs / 1000 >= needSec) {
        cur.scrobbled = true;
        const listen = { artist: s.artist, track: s.track, played_at: cur.startedAt };
        if (s.video_source) listen.video_source = s.video_source;
        if (s.album) listen.album = s.album;
        if (s.cover_url) listen.cover_url = s.cover_url;
        send({ type: "listen", listen, site: location.hostname });
      }
    }
  }

  window.addEventListener("message", (e) => {
    if (e.source !== window || !e.data || e.data.__spoteez !== true) return;
    tick(e.data.state);
  });

  window.addEventListener("pagehide", () => {
    if (cur && cur.playing) send({ type: "stop" });
  });
})();
