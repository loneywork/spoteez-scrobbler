// Runs in the page world: reads mediaSession and media elements, posts snapshots to content.js.
(() => {
  if (window.__spoteezHooked) return;
  window.__spoteezHooked = true;

  const media = new Set();
  const origPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (...args) {
    media.add(this);
    return origPlay.apply(this, args);
  };

  const ms = navigator.mediaSession;
  let posState = null;
  if (ms && typeof ms.setPositionState === "function") {
    const origSet = ms.setPositionState;
    ms.setPositionState = function (state) {
      posState = state && Number.isFinite(state.duration) ? { ...state, at: Date.now() } : null;
      return origSet.call(this, state);
    };
  }

  function pickCover(artwork) {
    if (!artwork || !artwork.length) return null;
    let best = null;
    let bestSize = -1;
    for (const a of artwork) {
      const size = Math.max(0, ...String(a.sizes || "").split(/\s+/).map((s) => parseInt(s, 10) || 0));
      if (size >= bestSize) {
        best = a.src;
        bestSize = size;
      }
    }
    return best;
  }

  function elements() {
    for (const el of document.querySelectorAll("audio, video")) media.add(el);
    return [...media];
  }

  function snapshot() {
    const md = ms && ms.metadata;
    if (!md || !md.title) return null;

    const els = elements();
    const playingEl = els.find((el) => !el.paused && !el.ended && el.readyState > 2);
    const el = playingEl || els.find((el) => Number.isFinite(el.duration) && el.duration > 0 && el.currentTime > 0);

    let playing;
    if (ms.playbackState === "paused") playing = false;
    else if (playingEl || ms.playbackState === "playing") playing = true;
    else playing = els.length === 0;

    let duration = null;
    let position = null;
    if (posState) {
      duration = posState.duration;
      position = posState.position || 0;
      if (playing) position += ((Date.now() - posState.at) / 1000) * (posState.playbackRate || 1);
      position = Math.min(position, duration);
    } else if (el && Number.isFinite(el.duration) && el.duration > 0) {
      duration = el.duration;
      position = el.currentTime;
    }

    return {
      artist: md.artist || "",
      track: md.title,
      album: md.album || "",
      cover_url: pickCover(md.artwork),
      duration,
      position,
      playing,
    };
  }

  setInterval(() => {
    window.postMessage({ __spoteez: true, state: snapshot() }, window.location.origin);
  }, 1000);
})();
