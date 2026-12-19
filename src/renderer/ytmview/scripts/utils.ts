export function getYTMTextRun(runs: { text: string }[]) {
  let final = "";
  for (const run of runs) {
    final += run.text;
  }
  return final;
}

// YoutubeNonStop delays pauses while the user is idle, so pauses requested by the app count as user interaction first
export function pausePlayback(playerApi: any) {
  window.__YTMD_YOUTUBE_NONSTOP_MARK_INTERACTION__?.();
  playerApi.pauseVideo();
}

// Ends the startup pause guard because playback was requested by the user through the app
export function allowPlayback() {
  window.__YTMD_ALLOW_PLAYBACK__?.();
}
