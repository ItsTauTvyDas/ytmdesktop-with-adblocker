(function () {
  if (window.__YTMD_START_PAUSED__) return;
  window.__YTMD_START_PAUSED__ = true;

  // While the app starts, YouTube Music may start playing by itself (resuming the last song or a site with high media engagement).
  // Any playback that starts before the user plays something is paused. The guard ends on the first user input, a remote
  // control or media key command, or after GUARD_MILLIS.
  const GUARD_MILLIS = 60 * 1000;
  const pause = HTMLMediaElement.prototype.pause;
  let armed = true;

  function onPlay(event) {
    if (armed && event.target instanceof HTMLMediaElement) pause.call(event.target);
  }

  function onUserInput(event) {
    if (event.isTrusted) allowPlayback();
  }

  function allowPlayback() {
    if (!armed) return;
    armed = false;
    document.removeEventListener("play", onPlay, true);
    document.removeEventListener("pointerdown", onUserInput, true);
    document.removeEventListener("keydown", onUserInput, true);
  }

  window.__YTMD_ALLOW_PLAYBACK__ = allowPlayback;

  document.addEventListener("play", onPlay, true);
  document.addEventListener("pointerdown", onUserInput, true);
  document.addEventListener("keydown", onUserInput, true);
  setTimeout(allowPlayback, GUARD_MILLIS);

  // Media keys reach YouTube Music through media session action handlers
  if (navigator.mediaSession) {
    const setActionHandler = navigator.mediaSession.setActionHandler.bind(navigator.mediaSession);
    navigator.mediaSession.setActionHandler = (action, handler) =>
      setActionHandler(
        action,
        handler
          ? details => {
              allowPlayback();
              return handler(details);
            }
          : handler
      );
  }
})();
