// Hand marks on detected notes: "exclude" (ignore this note) or
// "important" (always count it, and count it more). Pure, so it runs
// under Node for tests.
//
// A mark covers one box: a run of consecutive frames where a note is
// among the analysis picks (result.top). Boxes don't depend on Curve or
// Level, so marks keep working while those sliders move. Marks are kept
// in seconds, so they survive a re-analysis at another frame rate.

export const EXCLUDE = -1;
export const IMPORTANT = 1;
const KINDS = { exclude: EXCLUDE, important: IMPORTANT };

// Is note n (index into the note range) a pick in frame f?
export function isPick(result, f, n) {
  const { topK: K, top } = result;
  for (let k = 0; k < K; k++) if (top[f * K + k] === n) return true;
  return false;
}

/** The box (run of picked frames) holding note n at frame f, or null. */
export function boxAt(result, f, n) {
  if (f < 0 || f >= result.frameCount || n < 0 || n >= result.noteCount || !isPick(result, f, n)) return null;
  let a = f, z = f;
  while (a > 0 && isPick(result, a - 1, n)) a--;
  while (z + 1 < result.frameCount && isPick(result, z + 1, n)) z++;
  return { n, start: a, end: z };
}

/** Every box touching frames f0..f1 and notes n0..n1 (inclusive, any order). */
export function boxesIn(result, f0, f1, n0, n1) {
  const fa = Math.max(0, Math.min(f0, f1)), fz = Math.min(result.frameCount - 1, Math.max(f0, f1));
  const na = Math.max(0, Math.min(n0, n1)), nz = Math.min(result.noteCount - 1, Math.max(n0, n1));
  const boxes = [];
  for (let n = na; n <= nz; n++) {
    for (let f = fa; f <= fz; f++) {
      const box = boxAt(result, f, n);
      if (!box) continue;
      boxes.push(box);
      f = box.end; // skip to the end of this box
    }
  }
  return boxes;
}

// Box (frames) -> mark (seconds). The span covers the frames' full width,
// so rasterizing at another frame rate finds the same stretch of time.
function toMark(result, box, kind) {
  const fd = result.frameDuration;
  return { midi: result.midiMin + box.n, start: (box.start - 0.5) * fd, end: (box.end + 0.5) * fd, kind };
}

const overlaps = (m, midi, start, end) => m.midi === midi && m.start < end && m.end > start;

/**
 * Set `kind` ('exclude' | 'important' | null to clear) on boxes. Marks the
 * boxes overlap are replaced. With toggle, if every box already has that
 * kind, they're cleared instead. Returns the new marks list.
 */
export function applyMarks(marks, result, boxes, kind, { toggle = false } = {}) {
  if (!boxes.length) return marks;
  const spans = boxes.map((b) => toMark(result, b, kind));
  if (toggle && kind && spans.every((s) => marks.some((m) => m.kind === kind && overlaps(m, s.midi, s.start, s.end)))) {
    kind = null;
  }
  const kept = marks.filter((m) => !spans.some((s) => overlaps(m, s.midi, s.start, s.end)));
  return kind ? kept.concat(spans.map((s) => ({ ...s, kind }))) : kept;
}

/** The kind of mark on note n at frame f ('exclude' | 'important' | null). */
export function markAt(marks, result, f, n) {
  const t = f * result.frameDuration, midi = result.midiMin + n;
  for (const m of marks) if (m.midi === midi && t >= m.start && t < m.end) return m.kind;
  return null;
}

/** Per frame and note: EXCLUDE, IMPORTANT or 0. Null when there are no marks. */
export function rasterize(marks, result) {
  if (!marks.length) return null;
  const { frameCount: F, noteCount: N, frameDuration: fd, midiMin } = result;
  const mask = new Int8Array(F * N);
  for (const m of marks) {
    const n = m.midi - midiMin;
    if (n < 0 || n >= N) continue;
    const a = Math.max(0, Math.ceil(m.start / fd - 1e-9));
    const z = Math.min(F - 1, Math.ceil(m.end / fd - 1e-9) - 1);
    for (let f = a; f <= z; f++) mask[f * N + n] = KINDS[m.kind];
  }
  return mask;
}
