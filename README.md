# Chordalyzer

A static web tool that shows the **dominant notes of a song over time** to help with writing guitar tabs. It runs entirely in the browser, so it can be hosted for free on GitHub Pages.

## Using it

**YouTube tab (Chrome / Edge, works with any video):** click **Open on YouTube** and get the song ready in that tab. Back on Chordalyzer, click **Capture YouTube tab**, pick the YouTube tab under *Chrome tab*, and turn on **Share tab audio**. Play the song, then click **Stop & analyze** (or *Stop sharing* in Chrome's bar). The page plays back its own recording, so seeking and slowing down act on that recording.

**Embedded video (Chrome / Edge):** paste a link, click **Load**, then **Capture embedded video**. Clicking the roll then seeks the video itself. Many music videos refuse to play embedded on other sites, so for those, use the YouTube-tab route.

**Audio file (any browser):** drop in an mp3/wav/ogg/m4a/flac. The file is decoded locally and never uploaded.

When the analysis finishes, the piano roll shows the strength of every note from E2 to E6 over time. The strongest notes in each moment are outlined. The readout on the right lists the dominant notes at the cursor. The loudest is 100%, and each of the others is shown as a percentage of it. Rows for the open strings in standard tuning are marked in orange.

| Control | Action |
| --- | --- |
| Mouse wheel | Scroll through time |
| Ctrl/⌘ + wheel, `+` / `-` | Zoom |
| Drag | Pan |
| Click | Move cursor and seek playback |
| `←` / `→` (Shift = 1 s) | Step frame by frame |
| Space | Play / pause |
| Overview strip | Jump around the song |
| Click a key (left edge) | Play that note as a pure sine reference tone (follows the A4 tuning setting) |
| `[` / `]` | Slower / faster |

**Speed** goes from 1× down to 0.1× without changing pitch. Down to 0.25×, the browser or YouTube player handles it. Below that (or at speeds YouTube doesn't offer), the page plays the analysed audio through its own time-stretcher, a phase vocoder in an AudioWorklet (`js/stretch.js`). In YouTube mode this means the captured recording plays instead of the video, and the label shows *(stretched)*.

**Range** (above the readout) limits the listed notes to a band, for example just the bass. The loudest note inside the band counts as 100%, and rows outside the band are dimmed on the roll.

**Curve** goes from *linear* to *curved*. Linear shows quiet notes and overtones too, listing anything at 10% or more of the loudest note. Curved darkens weak notes and lists only the strongest (about 63% or more at the far end). The default matches the original view.

**Level** moves the whole curve up or down. Up is brighter and lists quieter notes. Down is darker and lists fewer, until only the loudest is left.

**Remove drums / vocals** filters the song before it's analysed. Files and YouTube-tab recordings also play back filtered, so you hear what's being analysed.
- *Drums* uses harmonic/percussive separation: sustained notes are smooth over time, drum hits are smooth across frequencies, and the hits are masked out. Some cymbal wash and pick attack can remain.
- *Vocals* removes whatever is mixed dead centre (identical in both speakers). That's usually the singer, but also often the bass, kick and snare, and sometimes a centred lead guitar. It needs a stereo file or recording, and the checkbox is greyed out for mono.
- The embedded YouTube video can't be filtered and keeps playing the full mix. Only the analysis and speeds below 0.25× use the filtered audio.
- Neither can split a guitar from a piano or keyboard; that needs an AI stem separator such as Demucs, whose output you can load as an audio file.
- It's all done in the browser in a few seconds. A 4-minute song takes about 3–5 s on a desktop.

**Colour vs. blue boxes:** colour is the raw sound energy at each pitch, and a single real note also lights up its overtones (an octave up, an octave and a fifth up, and so on). Blue boxes mark the notes the analysis actually thinks are being played, after taking each louder note's overtones out. They match the readout list. Turn the boxes off with **Outlines**, or tick **Detected notes only** to fade everything that isn't a detected note.

**Detail:** *Balanced* uses a long analysis window that can tell the lowest semitones apart. *Fast notes* halves the window and doubles the time resolution (~23 ms steps), which separates quick runs much better but blurs notes below about D3.

The A4 setting compensates for recordings that aren't tuned to 440 Hz.

## How it works

1. The audio is mixed down to mono and low-pass decimated to about 22–24 kHz.
2. An STFT runs with an 8192-sample Hann window (about 2.9 Hz bins, fine enough to separate low-E semitones) and a hop of about 46 ms.
3. Each note's salience is a weighted sum of its first five harmonics. Notes with little energy at their own fundamental are faded out.
4. Dominant notes are picked greedily: take the strongest note, subtract its partials from the spectrum (using a spectral-smoothness estimate so shared overtones survive), and repeat up to four times.

The analysis runs in a Web Worker (`js/analysis-worker.js`). The core in `js/analysis.js` is pure JS with no DOM, so it can be unit tested under Node.

## Development

No build step. Serve the folder and open it:

```sh
npm run serve        # python3 serve.py 8000 (no caching, so edits show up)  →  http://localhost:8000
npm test             # node --test: analysis + time-stretch on synthetic tones
```

Tab capture needs a secure context. `localhost` and `*.github.io` both qualify.

## Deploying to GitHub Pages

Push to GitHub, then go to **Settings → Pages → Build and deployment**, choose **Deploy from a branch**, and pick `main` / `(root)`. The site will be at `https://<user>.github.io/chordalyzer/`.
