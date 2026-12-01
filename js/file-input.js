// Decode a user-supplied audio file to mono PCM, keeping the stereo
// channels too (for vocal removal).

export async function decodeFile(file) {
  const bytes = await file.arrayBuffer();
  const ctx = new AudioContext();
  try {
    const buffer = await ctx.decodeAudioData(bytes);
    const stereo = buffer.numberOfChannels >= 2;
    return {
      samples: toMono(buffer),
      left: buffer.getChannelData(0),
      right: stereo ? buffer.getChannelData(1) : null,
      sampleRate: buffer.sampleRate,
    };
  } finally {
    ctx.close();
  }
}

function toMono(buffer) {
  if (buffer.numberOfChannels === 1) return buffer.getChannelData(0);
  const out = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i] += data[i];
  }
  const scale = 1 / buffer.numberOfChannels;
  for (let i = 0; i < out.length; i++) out[i] *= scale;
  return out;
}
