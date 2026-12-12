// ==UserScript==
// @name         YouTube / YT Music background play (Android browsers)
// @namespace    local.yt-bg-play
// @version      1.0.0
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
  const markUser = (e) => { if (e.isTrusted) lastUserPause = Date.now(); };
  for (const type of ['pointerdown', 'touchstart', 'keydown']) {
    window.addEventListener(type, markUser, { capture: true, passive: true });
  }
  const mediaSession = navigator.mediaSession;
  if (mediaSession && mediaSession.setActionHandler) {
    const setActionHandler = mediaSession.setActionHandler.bind(mediaSession);
    mediaSession.setActionHandler = (action, handler) => setActionHandler(
      action,
      handler && (action === 'pause' || action === 'stop')
        ? (details) => { lastUserPause = Date.now(); return handler(details); }
        : handler,
    );
  }

  let endedAt = 0;
  let resumeTimer = 0;
  const onMedia = (e) => {
    const video = e.target;
    if (!(video instanceof HTMLMediaElement)) return;
    if (e.type === 'ended') {
      endedAt = Date.now();
    } else if (e.type === 'playing') {
      endedAt = 0;
      clearTimeout(resumeTimer);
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
  for (const type of ['ended', 'playing', 'loadeddata', 'canplay']) {
    document.addEventListener(type, onMedia, true);
  }
})();
