// Thin wrapper around the YouTube IFrame Player API.

let apiPromise = null;

function loadApi() {
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve, reject) => {
    if (window.YT?.Player) return resolve(window.YT);
    window.onYouTubeIframeAPIReady = () => resolve(window.YT);
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => reject(new Error('Could not load the YouTube player API'));
    document.head.appendChild(s);
  });
  return apiPromise;
}

export function parseVideoId(input) {
  const text = input.trim();
  if (/^[\w-]{11}$/.test(text)) return text;
  try {
    const url = new URL(text);
    if (url.hostname === 'youtu.be') return url.pathname.slice(1, 12) || null;
    const v = url.searchParams.get('v');
    if (v) return v;
    const m = url.pathname.match(/\/(?:embed|shorts|live|v)\/([\w-]{11})/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

export const PLAYING = 1;
export const ENDED = 0;

export class YouTubePlayer {
  constructor(elementId) {
    this.elementId = elementId;
    this.player = null;
    this.onStateChange = null;
  }

  async load(videoId) {
    const YT = await loadApi();
    if (this.player) {
      this.player.cueVideoById(videoId);
      return;
    }
    await new Promise((resolve, reject) => {
      this.player = new YT.Player(this.elementId, {
        videoId,
        playerVars: { playsinline: 1, rel: 0 },
        events: {
          onReady: () => resolve(),
          onError: (e) => reject(new Error(`YouTube player error ${e.data}`)),
          onStateChange: (e) => this.onStateChange?.(e.data),
        },
      });
    });
  }

  get ready() { return !!this.player?.getCurrentTime; }
  getTime() { return this.player?.getCurrentTime?.() ?? 0; }
  getRate() { return this.player?.getPlaybackRate?.() ?? 1; }
  isPlaying() { return this.player?.getPlayerState?.() === PLAYING; }
  play() { this.player?.playVideo(); }
  pause() { this.player?.pauseVideo(); }
  seek(t) { this.player?.seekTo(Math.max(0, t), true); }
  setRate(r) { this.player?.setPlaybackRate(r); }
  supportsRate(r) {
    const rates = this.player?.getAvailablePlaybackRates?.() ?? [0.25, 0.5, 0.75, 1];
    return rates.some((x) => Math.abs(x - r) < 1e-3);
  }
}
