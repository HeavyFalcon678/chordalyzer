// Pure sine reference tones for clicked piano-roll keys.

let ctx = null;

export function playTone(freq, seconds = 1.2) {
  ctx ??= new AudioContext();
  ctx.resume();
  const t = ctx.currentTime;
  const osc = new OscillatorNode(ctx, { type: 'sine', frequency: freq });
  const gain = new GainNode(ctx, { gain: 0 });
  gain.gain.linearRampToValueAtTime(0.15, t + 0.005);
  gain.gain.setTargetAtTime(0, t + 0.3, (seconds - 0.3) / 4);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + seconds);
  osc.onended = () => gain.disconnect();
}
