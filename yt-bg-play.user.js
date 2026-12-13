// ==UserScript==
// @name         YouTube / YT Music background play (Android browsers)
// @namespace    local.yt-bg-play
// @version      1.1.0
// @description  Stops YouTube Music and YouTube from pausing when the screen is off or the browser is in the background.
// @match        *://music.youtube.com/*
// @match        *://m.youtube.com/*
// @match        *://www.youtube.com/*
// @run-at       document-start
// @grant        none
// @inject-into  page
// ==/UserScript==
//
// Install:
//   Firefox Android  -> Violentmonkey (or Tampermonkey), add this script.
//   Edge Android     -> Violentmonkey / Tampermonkey, or load this folder as an extension (manifest.json).
//   Vivaldi / Chrome Android cannot run userscripts or extensions.
//   Disable other "background play" / "disable page visibility" addons to avoid conflicts.
//
// Why: the player pauses mobile-web playback in background ("bgmobile suspend" on timeupdate,
// a window-resize check, and a PiP check). Every one of those paths is skipped when the player
// response says the video is backgroundable (what Premium accounts get). Free accounts get no
// `playabilityStatus.backgroundability` field, so we supply it.

(function () {
  'use strict';

  // 5 (declared first, used by 4). Firefox Android only: in the gap between two tracks nothing is
  //    playing, so Firefox drops the tab's media/foreground status and Android freezes the content
  //    process while the screen is off; the next track then only starts after unlocking. Bridge the
  //    gap with a looping, inaudible 15 Hz tone (-41 dBFS) started just before the track ends and
  //    stopped as soon as the next track plays, the user pauses, or after 30 s.
  const isFirefox = /Firefox\//.test(navigator.userAgent);
  let keepAlive = null;
  let keepAliveTimer = 0;
  const makeKeepAlive = () => {
    const rate = 8000, n = rate * 5; // 5 s: long enough to count as controllable media
    const v = new DataView(new ArrayBuffer(44 + n * 2));
    const str = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true);
    v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(300 * Math.sin(2 * Math.PI * 15 * i / rate)), true);
    const a = document.createElement('audio');
    a.src = URL.createObjectURL(new Blob([v], { type: 'audio/wav' }));
    a.loop = true;
    a.preload = 'auto';
    a.hidden = true;
    (document.body || document.documentElement).appendChild(a);
    return a;
  };
  function startKeepAlive() {
    if (!isFirefox) return;
    keepAlive = keepAlive || makeKeepAlive();
    clearTimeout(keepAliveTimer);
    keepAliveTimer = setTimeout(stopKeepAlive, 30_000);
    if (keepAlive.paused) keepAlive.play().catch((err) => console.debug('[yt-bg-play] keep-alive blocked', err));
  }
  function stopKeepAlive() {
    clearTimeout(keepAliveTimer);
    if (keepAlive && !keepAlive.paused) keepAlive.pause();
  }

  // 1. Core fix: every player response reads as backgroundable unless the server sent its own value.
  //    JSON.parse / object literals create own properties, which shadow this prototype accessor.
  Object.defineProperty(Object.prototype, 'backgroundability', {
    configurable: true,
    enumerable: false,
    get() {
      return { backgroundabilityRenderer: { backgroundable: true } };
    },
    set(value) {
      Object.defineProperty(this, 'backgroundability', {
        value, writable: true, enumerable: true, configurable: true,
      });
    },
  });

  // 2. Always report the page as visible and focused.
  const visible = { hidden: false, webkitHidden: false, visibilityState: 'visible', webkitVisibilityState: 'visible' };
  for (const [key, value] of Object.entries(visible)) {
    Object.defineProperty(Document.prototype, key, { configurable: true, get: () => value });
  }
  Document.prototype.hasFocus = () => true;
  for (const type of ['visibilitychange', 'webkitvisibilitychange']) {
    window.addEventListener(type, (e) => e.stopImmediatePropagation(), true);
  }

  // 3. Keep the "last activity" timestamp fresh so "Are you still there?" never pauses playback.
  setInterval(() => { window._lact = Date.now(); }, 60_000);

  // 4. Safety net: after a track ends and the next one loads, make sure it actually plays,
  //    unless the user paused in the meantime.
  let lastUserPause = 0;
  const userPaused = () => { lastUserPause = Date.now(); stopKeepAlive(); };
  const markUser = (e) => { if (e.isTrusted) userPaused(); };
  for (const type of ['pointerdown', 'touchstart', 'keydown']) {
    window.addEventListener(type, markUser, { capture: true, passive: true });
  }
  const mediaSession = navigator.mediaSession;
  if (mediaSession && mediaSession.setActionHandler) {
    const setActionHandler = mediaSession.setActionHandler.bind(mediaSession);
    mediaSession.setActionHandler = (action, handler) => setActionHandler(
      action,
      handler && (action === 'pause' || action === 'stop')
        ? (details) => { userPaused(); return handler(details); }
        : handler,
    );
  }

  let endedAt = 0;
  let resumeTimer = 0;
  const onMedia = (e) => {
    const video = e.target;
    if (!(video instanceof HTMLMediaElement) || video === keepAlive) return;
    if (e.type === 'timeupdate') {
      const left = video.duration - video.currentTime;
      if (video.paused || !Number.isFinite(left) || video.duration < 5) return;
      if (left < 2.5) startKeepAlive();           // track about to end
      else if (left > 5) stopKeepAlive();         // looped / seeked back
    } else if (e.type === 'ended') {
      endedAt = Date.now();
      startKeepAlive();
    } else if (e.type === 'playing') {
      endedAt = 0;
      clearTimeout(resumeTimer);
      stopKeepAlive();
    } else if (endedAt && Date.now() - endedAt < 15_000) { // loadeddata / canplay of the next track
      const since = endedAt;
      clearTimeout(resumeTimer);
      resumeTimer = setTimeout(() => {
        if (!video.paused || lastUserPause > since || endedAt !== since) return;
        const player = document.getElementById('movie_player');
        if (player && typeof player.playVideo === 'function') player.playVideo();
        else video.play().catch(() => {});
      }, 1500);
    }
  };
  for (const type of ['timeupdate', 'ended', 'playing', 'loadeddata', 'canplay']) {
    document.addEventListener(type, onMedia, true);
  }
})();
