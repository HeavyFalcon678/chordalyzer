// Maps between capture time (seconds into the recording) and video time.
// Sync points are sampled during capture, so pauses, seeks and speed
// changes while recording still line up afterwards.

export class TimeMap {
  constructor(points = []) {
    // points: [{ t, v, playing, rate }] sorted by t
    this.points = points;
  }

  get isIdentity() {
    return this.points.length === 0;
  }

  toVideo(t) {
    const p = this.pointBefore(t);
    if (!p) return t;
    return p.playing ? p.v + (t - p.t) * p.rate : p.v;
  }

  // Returns null if that video time was never captured.
  toCapture(v) {
    const pts = this.points;
    if (!pts.length) return v;
    let match = null;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (!p.playing) continue;
      const span = (i + 1 < pts.length ? pts[i + 1].t : Infinity) - p.t;
      const dv = (v - p.v) / p.rate;
      // Later captures win if a section was recorded twice.
      if (dv >= -0.05 && dv <= span + 0.05) match = p.t + Math.max(0, dv);
    }
    return match;
  }

  pointBefore(t) {
    const pts = this.points;
    let lo = 0, hi = pts.length - 1, ans = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (pts[mid].t <= t) { ans = pts[mid]; lo = mid + 1; } else hi = mid - 1;
    }
    return ans ?? pts[0] ?? null;
  }
}
