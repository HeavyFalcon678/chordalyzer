// Runs the (optional) drum/vocal removal and the analysis off the main thread.
import { analyze } from './analysis.js';
import { separate } from './separate.js';

self.onmessage = (e) => {
  const { samples, left, right, sampleRate, a4, detail, remove } = e.data;
  try {
    let input = samples;
    let processed = null;
    let centreSkipped = false;
    const separating = !!(remove?.drums || remove?.vocals);
    if (separating) {
      ({ samples: processed, centreSkipped } = separate({ left, right, sampleRate }, {
        drums: remove.drums,
        vocals: remove.vocals,
        onProgress: (f) => self.postMessage({ type: 'progress', fraction: f / 2, phase: 'separating' }),
      }));
      input = processed;
    }
    const result = analyze(input, sampleRate, {
      a4,
      detail,
      onProgress: (f) => self.postMessage({
        type: 'progress', fraction: separating ? 0.5 + f / 2 : f, phase: 'analyzing',
      }),
    });
    // The worker is terminated after this, so the processed audio can be
    // handed over by transfer instead of copied.
    const transfer = [result.salience.buffer, result.top.buffer, result.topStrength.buffer];
    if (processed) transfer.push(processed.buffer);
    self.postMessage({ type: 'done', result, processed, centreSkipped }, transfer);
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err?.message ?? err) });
  }
};
