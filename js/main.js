import { PianoRoll, formatTime } from './pianoroll.js';
import { YouTubePlayer, parseVideoId, ENDED, PLAYING } from './youtube.js';
import { TabCapture } from './capture.js';
import { TimeMap } from './timemap.js';
import { decodeFile } from './file-input.js';
import { midiToName, midiToFreq, MIDI_MIN, MIDI_MAX } from './notes.js';
import { pickNotes, DEFAULT_DISPLAY } from './display.js';
import { playTone } from './tone.js';
import { SlowPlayer } from './slowplayer.js';
import { encodeWav } from './wav.js';

const $ = (id) => document.getElementById(id);

const roll = new PianoRoll($('roll'));
const yt = new YouTubePlayer('yt-player');
const capture = new TabCapture();
const audio = $('audio');
const slow = new SlowPlayer();

// Firefox mutes <audio> below 0.25x and YouTube stops there too, so slower
// speeds go through our own time-stretcher on the analysed audio.
const NATIVE_MIN_RATE = 0.25;

const state = {
  source: null,       // { samples, left, right, sampleRate } kept for re-analysis
  played: null,       // { samples, sampleRate } heard when stretching: source, or with drums/vocals removed
  originalUrl: null,  // <audio> URL of the file / recording as loaded
  processedUrl: null, // <audio> URL of the drums/vocals-removed version, if any
  timeMap: new TimeMap(),
  native: null,       // the <audio> or YouTube adapter for the current source
  playback: null,     // the adapter in use right now (native or slow)
  capturing: false,
  captureMode: null,  // 'embed' | 'tab' while capturing
  analyzing: false,
  lastFrame: -1,
};

// --- status ---------------------------------------------------------------

function setStatus(text, { error = false, progress = null } = {}) {
  $('status').textContent = text;
  $('status').classList.toggle('error', error);
  $('progress').hidden = progress == null;
  if (progress != null) $('progress').value = progress;
}

// --- playback adapters (all times are "roll time": seconds into the analysed audio)

const fileAdapter = {
  getTime: () => audio.currentTime,
  seek: (t) => { audio.currentTime = t; },
  isPlaying: () => !audio.paused,
  play: () => audio.play(),
  pause: () => audio.pause(),
  toggle: () => (audio.paused ? audio.play() : audio.pause()),
};

const ytAdapter = {
  getTime: () => (yt.ready ? state.timeMap.toCapture(yt.getTime()) : null),
  seek: (t) => yt.seek(state.timeMap.toVideo(t)),
  isPlaying: () => yt.isPlaying(),
  play: () => yt.play(),
  pause: () => yt.pause(),
  toggle: () => (yt.isPlaying() ? yt.pause() : yt.play()),
};

const slowAdapter = {
  getTime: () => slow.getTime(),
  seek: (t) => slow.seek(t),
  isPlaying: () => slow.isPlaying(),
  play: () => slow.play(),
  pause: () => slow.pause(),
  toggle: () => (slow.isPlaying() ? slow.pause() : slow.play()),
};

function needsSlowEngine(rate) {
  if (rate < NATIVE_MIN_RATE) return true;
  return state.native === ytAdapter && !yt.supportsRate(rate);
}

// Apply the speed slider, handing playback between the native player and
// the time-stretcher (keeping position and play state) when needed.
async function applySpeed() {
  const rate = Number($('speed').value);
  const useSlow = !!state.played && needsSlowEngine(rate);
  $('speed-value').innerHTML = `${+rate.toFixed(2)}×${useSlow ? ' <small>(stretched)</small>' : ''}`;

  audio.playbackRate = Math.max(NATIVE_MIN_RATE, rate);
  yt.setRate(Math.max(NATIVE_MIN_RATE, rate));
  slow.setRate(rate);
  if (!state.native) return;

  const next = useSlow ? slowAdapter : state.native;
  if (useSlow) await slow.ensure(state.played);
  const prev = state.playback;
  if (prev && prev !== next) {
    const fallback = (roll.cursor ?? 0) * (state.result?.frameDuration ?? 0);
    const t = prev.getTime() ?? fallback;
    const wasPlaying = prev.isPlaying();
    prev.pause();
    next.seek(t);
    if (wasPlaying) next.play();
  }
  state.playback = next;
}

// Point playback at a freshly loaded source.
function usePlayback(native) {
  slow.pause();
  if (native !== fileAdapter) audio.pause();
  if (native !== ytAdapter) yt.pause();
  state.native = native;
  state.playback = native;
  applySpeed();
}

// If the user hits play on the native player while stretching, stop the stretcher.
audio.addEventListener('play', () => { if (state.playback === slowAdapter) slow.pause(); });

roll.onSeek = (t) => state.playback?.seek(t);
roll.onCursor = () => updateReadout();
roll.onKeyClick = (midi) => playTone(midiToFreq(midi, Number($('a4').value) || 440));

// --- note band, curve, level, outlines ---------------------------------------

const display = { ...DEFAULT_DISPLAY, outlines: true, detectedOnly: false };

for (const id of ['band-lo', 'band-hi']) {
  const sel = $(id);
  for (let m = MIDI_MIN; m <= MIDI_MAX; m++) sel.add(new Option(midiToName(m), m));
}
$('band-lo').value = display.lo;
$('band-hi').value = display.hi;
$('curve').value = display.gamma;
$('level').value = display.shift;
$('outlines').checked = display.outlines;
$('detected-only').checked = display.detectedOnly;

function applyDisplay() {
  roll.setDisplay(display);
  state.lastFrame = -1;
  updateReadout();
}

$('band-lo').addEventListener('change', () => {
  display.lo = Number($('band-lo').value);
  if (display.hi < display.lo) $('band-hi').value = display.hi = display.lo;
  applyDisplay();
});
$('band-hi').addEventListener('change', () => {
  display.hi = Number($('band-hi').value);
  if (display.lo > display.hi) $('band-lo').value = display.lo = display.hi;
  applyDisplay();
});
$('curve').addEventListener('input', () => {
  display.gamma = Number($('curve').value);
  applyDisplay();
});
$('level').addEventListener('input', () => {
  display.shift = Number($('level').value);
  applyDisplay();
});
$('outlines').addEventListener('change', (e) => {
  display.outlines = e.target.checked;
  applyDisplay();
});
$('detected-only').addEventListener('change', (e) => {
  display.detectedOnly = e.target.checked;
  applyDisplay();
});
applyDisplay();

// --- analysis -------------------------------------------------------------

let worker = null;

function runAnalysis() {
  const { source } = state;
  if (!source) return;
  worker?.terminate();
  worker = new Worker(new URL('./analysis-worker.js', import.meta.url), { type: 'module' });
  state.analyzing = true;
  const a4 = Number($('a4').value) || 440;
  const detail = $('detail').value;
  const wantVocals = $('remove-vocals').checked;
  const remove = { drums: $('remove-drums').checked, vocals: wantVocals && !!source.right };
  const separating = remove.drums || remove.vocals;
  const removing = `Removing ${[remove.drums && 'drums', remove.vocals && 'vocals'].filter(Boolean).join(' and ')}…`;
  setStatus(separating ? removing : 'Analyzing…', { progress: 0 });
  worker.onmessage = (e) => {
    const msg = e.data;
    if (msg.type === 'progress') {
      const label = msg.phase === 'separating' ? removing : 'Analyzing…';
      setStatus(`${label} ${Math.round(msg.fraction * 100)}%`, { progress: msg.fraction });
    } else if (msg.type === 'done') {
      // Vocal removal on audio that's really mono changes nothing.
      const vocalsDone = remove.vocals && !msg.centreSkipped;
      const changed = msg.processed && (remove.drums || vocalsDone);
      setPlayed(changed ? msg.processed : null);
      state.analyzing = false;
      worker.terminate();
      worker = null;
      state.result = msg.result;
      const map = state.timeMap;
      roll.setData(msg.result, (t) => map.toVideo(t));
      state.lastFrame = -1;
      updateReadout();
      const secs = msg.result.frameCount * msg.result.frameDuration;
      const notes = [];
      const removed = [remove.drums && 'drums', vocalsDone && 'vocals'].filter(Boolean);
      if (removed.length) notes.push(`Removed ${removed.join(' and ')}.`);
      if (wantVocals && !vocalsDone) notes.push('Vocal removal needs a stereo recording, and this one is mono.');
      if (removed.length && state.native === ytAdapter) {
        notes.push('The embedded video still plays the full mix; speeds below 0.25× play the filtered audio.');
      }
      notes.push(`Analyzed ${formatTime(secs)} of audio. Scroll through the roll, and click anywhere to jump there.`);
      setStatus(notes.join(' '));
      roll.canvas.focus({ preventScroll: true });
    } else if (msg.type === 'error') {
      state.analyzing = false;
      setStatus(`Analysis failed: ${msg.message}`, { error: true });
    }
  };
  worker.onerror = (e) => {
    state.analyzing = false;
    setStatus(`Analysis failed: ${e.message}`, { error: true });
  };
  worker.postMessage({
    samples: source.samples,
    left: separating ? source.left : null,
    right: separating ? source.right : null,
    sampleRate: source.sampleRate,
    a4,
    detail,
    remove,
  });
}

// A freshly loaded file or recording.
function setSource(source) {
  state.source = source;
  state.played = source;
  const mono = !source.right;
  $('remove-vocals').disabled = mono;
  $('remove-vocals').closest('label').title = mono
    ? 'Vocal removal needs a stereo recording, and this one is mono.'
    : 'Removes whatever is mixed dead centre: usually the singer, but also often the bass, kick and snare.';
}

// Switch what's heard to the drums/vocals-removed audio (or back, with
// null), keeping the playback position. The embedded video can't be
// filtered, so there this only affects the time-stretcher.
function setPlayed(processed) {
  const { source } = state;
  state.played = processed ? { samples: processed, sampleRate: source.sampleRate } : source;
  if (state.native === fileAdapter) {
    if (state.processedUrl) URL.revokeObjectURL(state.processedUrl);
    state.processedUrl = processed ? URL.createObjectURL(encodeWav(processed, source.sampleRate)) : null;
    const url = state.processedUrl ?? state.originalUrl;
    const t = audio.currentTime;
    const playing = !audio.paused;
    audio.src = url;
    audio.addEventListener('loadedmetadata', () => {
      audio.currentTime = t;
      if (playing) audio.play();
    }, { once: true });
  }
  if (state.playback === slowAdapter) {
    const t = slow.getTime();
    const playing = slow.isPlaying();
    slow.pause();
    slow.ensure(state.played).then(() => {
      slow.seek(t);
      if (playing) slow.play();
    });
  }
}

function isSilent(samples) {
  let peak = 0;
  for (let i = 0; i < samples.length; i += 7) peak = Math.max(peak, Math.abs(samples[i]));
  return peak < 1e-4;
}

// --- readout --------------------------------------------------------------

function currentFrame() {
  const r = state.result;
  if (!r) return -1;
  const t = state.playback?.getTime() ?? null;
  if (t != null) return Math.min(r.frameCount - 1, Math.max(0, Math.round(t / r.frameDuration)));
  return roll.cursor ?? 0;
}

function updateReadout() {
  const r = state.result;
  const f = currentFrame();
  if (!r || f < 0 || f === state.lastFrame) return;
  state.lastFrame = f;
  const a4 = Number($('a4').value) || 440;
  $('readout-time').textContent = formatTime(state.timeMap.toVideo(f * r.frameDuration));
  const list = $('readout-notes');
  list.replaceChildren();
  // The loudest note in the band is 100%; the others are a share of it.
  for (const { midi, rel } of pickNotes(r, f, display)) {
    const pct = `${Math.round(rel * 100)}%`;
    const li = document.createElement('li');
    li.innerHTML = `<span class="name"></span><span class="freq"></span><span class="pct"></span><span class="bar"><span></span></span>`;
    li.querySelector('.name').textContent = midiToName(midi);
    li.querySelector('.freq').textContent = `${midiToFreq(midi, a4).toFixed(1)} Hz`;
    li.querySelector('.pct').textContent = pct;
    li.querySelector('.bar span').style.width = pct;
    list.appendChild(li);
  }
  if (!list.children.length) {
    const li = document.createElement('li');
    const full = display.lo === MIDI_MIN && display.hi === MIDI_MAX;
    li.innerHTML = `<span class="empty">No clear notes ${full ? 'here' : 'in this range'}</span>`;
    list.appendChild(li);
  }
}

// --- render loop ----------------------------------------------------------

let lastPlayhead = undefined;
function tick() {
  if (state.result && state.playback) {
    const t = state.playback.getTime();
    if (t !== lastPlayhead) {
      lastPlayhead = t;
      roll.setPlayhead(t);
      updateReadout();
    }
  }
  if (state.capturing) {
    $('capture-info').textContent = `Recording… ${formatTime(capture.elapsed)}`;
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// --- tabs -----------------------------------------------------------------

document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((b) => {
      b.classList.toggle('active', b === btn);
      b.setAttribute('aria-selected', b === btn);
    });
    $('tab-youtube').hidden = btn.dataset.tab !== 'youtube';
    $('tab-file').hidden = btn.dataset.tab !== 'file';
  });
});

// --- YouTube --------------------------------------------------------------

if (TabCapture.unsupportedReason) {
  $('capture-info').textContent = TabCapture.unsupportedReason;
}

// Point "Open on YouTube" at whatever was pasted.
$('yt-url').addEventListener('input', () => {
  const text = $('yt-url').value.trim();
  const id = parseVideoId(text) ?? parseVideoId(`https://${text}`);
  $('open-yt').href = id ? `https://www.youtube.com/watch?v=${id}` : 'https://www.youtube.com';
});

$('yt-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = parseVideoId($('yt-url').value);
  if (!id) {
    setStatus('That doesn\'t look like a YouTube link.', { error: true });
    return;
  }
  setStatus('Loading video…');
  try {
    await yt.load(id);
    setStatus('Video loaded. Record it from a YouTube tab, or capture the embedded video.');
  } catch (err) {
    setStatus(`${err.message}. If it won't play here, use "Open on YouTube" and then "Capture YouTube tab".`, { error: true });
  }
});

yt.onStateChange = (s) => {
  if (s === ENDED && state.capturing && state.captureMode === 'embed') stopCapture();
  if (s === PLAYING && state.playback === slowAdapter) slow.pause();
};

const captureButtons = { embed: $('capture-btn'), tab: $('capture-tab-btn') };
const captureLabels = { embed: 'Capture embedded video', tab: 'Capture YouTube tab' };

// Buttons stay clickable when idle; a click explains anything that's missing.
function setCaptureUi(mode) {
  for (const [m, btn] of Object.entries(captureButtons)) {
    const active = m === mode;
    btn.textContent = active ? 'Stop & analyze' : captureLabels[m];
    btn.classList.toggle('recording', active);
    btn.disabled = !!mode && !active;
  }
  captureButtons.tab.classList.toggle('primary', !mode);
}

// mode: 'embed' records this page's player (and can seek the video);
// 'tab' records a separate YouTube tab and plays back the recording.
async function startCapture(mode) {
  const embed = mode === 'embed';
  const unsupported = TabCapture.unsupportedReason;
  if (unsupported) {
    setStatus(unsupported, { error: true });
    return;
  }
  if (embed && !yt.ready) {
    setStatus('Paste a link and click Load first, or use "Open on YouTube" and then "Capture YouTube tab".', { error: true });
    return;
  }
  try {
    await capture.start(
      embed ? () => ({ v: yt.getTime(), playing: yt.isPlaying(), rate: yt.getRate() }) : null,
      { otherTab: !embed },
    );
  } catch (err) {
    if (err.name !== 'NotAllowedError') setStatus(err.message, { error: true });
    else setStatus('Capture cancelled.');
    return;
  }
  capture.onEnded = () => state.capturing && stopCapture();
  state.capturing = true;
  state.captureMode = mode;
  setCaptureUi(mode);
  if (embed) {
    setStatus('Recording tab audio. Play the part you want analyzed.');
    yt.play();
  } else {
    yt.pause();
    setStatus('Recording the YouTube tab. Play the song there, then come back and click Stop & analyze.');
  }
}

async function stopCapture() {
  if (!state.capturing) return;
  state.capturing = false;
  const mode = state.captureMode;
  for (const btn of Object.values(captureButtons)) btn.disabled = true;
  const { samples, left, right, sampleRate, syncPoints } = await capture.stop();
  setCaptureUi(null);
  $('capture-info').textContent = '';
  if (mode === 'embed') yt.pause();

  if (samples.length < sampleRate * 0.5) {
    setStatus('Recording was too short to analyze.', { error: true });
    return;
  }
  if (isSilent(samples)) {
    setStatus('The recording was silent. Check that "Share tab audio" was on and the video wasn\'t muted.', { error: true });
    return;
  }
  setSource({ samples, left, right, sampleRate });
  if (mode === 'embed') {
    state.timeMap = new TimeMap(syncPoints);
    usePlayback(ytAdapter);
  } else {
    // We can't control the other tab, so play back the recording itself.
    state.timeMap = new TimeMap();
    setAudioSource(URL.createObjectURL(encodeWav(samples, sampleRate)));
    usePlayback(fileAdapter);
  }
  runAnalysis();
}

for (const [mode, btn] of Object.entries(captureButtons)) {
  btn.addEventListener('click', () => {
    if (state.capturing) stopCapture();
    else startCapture(mode);
  });
}
setCaptureUi(null);

function setAudioSource(url) {
  for (const old of [state.originalUrl, state.processedUrl]) if (old) URL.revokeObjectURL(old);
  state.originalUrl = url;
  state.processedUrl = null;
  audio.src = url;
  audio.hidden = false;
}

// --- file input -----------------------------------------------------------

async function handleFile(file) {
  if (!file) return;
  setStatus(`Decoding ${file.name}…`);
  try {
    const decoded = await decodeFile(file);
    setAudioSource(URL.createObjectURL(file));
    setSource(decoded);
    state.timeMap = new TimeMap();
    usePlayback(fileAdapter);
    runAnalysis();
  } catch (err) {
    setStatus(`Couldn't decode that file: ${err.message || err}`, { error: true });
  }
}

const drop = $('drop-zone');
$('file-input').addEventListener('change', (e) => handleFile(e.target.files[0]));
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  handleFile(e.dataTransfer.files[0]);
});

// --- toolbar --------------------------------------------------------------

$('speed').addEventListener('input', () => applySpeed());

$('detail').addEventListener('change', () => {
  if (state.source && !state.analyzing) runAnalysis();
});

$('a4').addEventListener('change', () => {
  if (state.source && !state.analyzing) runAnalysis();
});

$('follow').addEventListener('change', (e) => { roll.follow = e.target.checked; });

// Restarts any analysis in progress, so quick toggling settles on the last choice.
for (const id of ['remove-drums', 'remove-vocals']) {
  $(id).addEventListener('change', () => { if (state.source) runAnalysis(); });
}

// --- keyboard -------------------------------------------------------------

document.addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, select, textarea')) return;
  const r = state.result;
  if (!r) return;
  if (e.code === 'Space') {
    e.preventDefault();
    state.playback?.toggle();
  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    const step = e.shiftKey ? Math.round(1 / r.frameDuration) : 1;
    const from = currentFrame();
    roll.setCursor(from + (e.key === 'ArrowRight' ? step : -step));
  } else if (e.key === '[' || e.key === ']') {
    const s = $('speed');
    s.value = Number(s.value) + (e.key === ']' ? 1 : -1) * Number(s.step);
    applySpeed();
  } else if (e.key === '+' || e.key === '=') {
    roll.zoomAt(roll.width / 2, 0.7);
  } else if (e.key === '-') {
    roll.zoomAt(roll.width / 2, 1 / 0.7);
  }
});
