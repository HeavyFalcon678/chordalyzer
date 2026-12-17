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

**Curve** goes from *linear* to *curved*. Linear shows quiet notes and overtones too, listing anything at 10% or more of the loudest note. Curved darkens weak notes and lists only the strongest (about 63% or more at the far end). The default (a little towards linear, listing notes at about 22% or more of the loudest) is the setting that detected chords best on real songs.

**Level** moves the whole curve up or down. Up is brighter and lists quieter notes. Down is darker and lists fewer, until only the loudest is left.

Curve and Level change which notes are detected, not just the colours: the listed notes, the blue boxes and the chords all follow them. **Reset** puts both back to their defaults.

**Marking notes by hand.** A note box can be marked **excluded** (left out of the list and the chords; drawn as a dim dashed box) or **important** (always listed, whatever Curve and Level say, and it counts at least as much as the loudest note in the chord; drawn in gold). A mark covers one box, the stretch of time that note was detected, not every instance of that pitch. Three ways to mark:
- Turn on **Exclude** or **Important** in the toolbar, then click a box to toggle it, or drag a rectangle to mark every box it touches (for a long note or a run of repeats).
- Without a mode: **Alt**+click/drag excludes, **Ctrl** (or **Cmd**)+click/drag marks important.
- Right-click a note for a menu. With a selection, it also offers to mark every instance of that note in the selection.

**Clear marks** removes them all, after asking. Marks are kept when the song is re-analysed (Detail, tuning, Remove drums/vocals) and cleared when a new song is loaded.

**Selecting part of the song:** Shift+drag on the roll or the chord strip to select a span; the Chord panel then shows the chords for exactly that span (the Window setting doesn't apply). Clicking a chord on the strip selects it. Esc, a plain click, or the × clears the selection.

**Remove drums / vocals** filters the song before it's analysed. Files and YouTube-tab recordings also play back filtered, so you hear what's being analysed.
- *Drums* uses harmonic/percussive separation: sustained notes are smooth over time, drum hits are smooth across frequencies, and the hits are masked out. Some cymbal wash and pick attack can remain.
- *Vocals* removes whatever is mixed dead centre (identical in both speakers). That's usually the singer, but also often the bass, kick and snare, and sometimes a centred lead guitar. It needs a stereo file or recording, and the checkbox is greyed out for mono.
- The embedded YouTube video can't be filtered and keeps playing the full mix. Only the analysis and speeds below 0.25× use the filtered audio.
- Neither can split a guitar from a piano or keyboard; that needs an AI stem separator such as Demucs, whose output you can load as an audio file.
- It's all done in the browser in a few seconds. A 4-minute song takes about 3–5 s on a desktop.

**Colour vs. blue boxes:** colour is the raw sound energy at each pitch, and a single real note also lights up its overtones (an octave up, an octave and a fifth up, and so on). Blue boxes mark the notes the analysis actually thinks are being played, after taking each louder note's overtones out. They match the readout list. Turn the boxes off with **Outlines**, or tick **Detected notes only** to fade everything that isn't a detected note.

**Chord:** the panel to the left of the roll lists the likeliest chords at the cursor, each with a likelihood. The strip above the roll shows the chord sequence over the whole song. The panel's first chord is always the strip's chord.
- The likelihoods are shares of 100% across every chord, so a clear chord stands out (for example C 70%, Am 12%, Cmaj7 6%). A close race means the music really is ambiguous there.
- The chords use the listed notes (Range, Curve, Level and your marks). Louder notes count more, but not in proportion, so a loud melody note can't take over. Notes outside a chord count against it, and the lowest note (the bass) counts heavily towards the root.
- Below middle C, a note a semitone from a louder one is ignored for chords: in that register it's usually leakage from a bass note, and it would turn A into Amaj7.
- Plain major and minor chords are preferred. A 7th, add9 or 6 only wins when its extra note is really there, a sus chord only when there's no clear third, a maj7 only when its 7th is strong, and a power chord (C5) only when the third is clearly missing. When the bass holds another chord note for most of a second, it's named as a slash chord (C/E).
- The strip is decoded over the whole song with a cost for changing chord, so it holds steady through a strummed chord instead of flickering. Blends of under about 0.3 s at a change are folded into the neighbouring chord. A brief change of colour on the same root (C to Cmaj7) is usually kept as one chord.
- **Window** (0.25–4 s, default 0.5 s) sets how much time around each moment is pooled. Longer smooths over passing notes; shorter follows quick changes.
- **Snap** sets where the chord may change: on each detected beat (the default), every ¼ or ½ beat, every 2 beats, every bar (assuming 4/4), or anywhere (**Off**). The detected tempo is shown beside it, and the strip has a tick on each beat, brighter at bar starts. Slow songs are often counted in half beats (a 70 BPM ballad shows about 140), which only makes the grid finer; pick **2 beats** for that song's real beat.
- **Range**, **Curve**, **Level** and hand marks all apply, so narrowing the range (for example, to drop a vocal line) or excluding a stray note changes the chords.
- It checks major, minor, 5, 7, maj7, m7, sus2, sus4, dim, aug, add9, 6 and m6 on every root.

**Detail:** *Balanced* uses a long analysis window that can tell the lowest semitones apart. *Fast notes* halves the window and doubles the time resolution (~23 ms steps), which separates quick runs much better but blurs notes below about D3.

**A4 tuning** compensates for recordings that aren't tuned to 440 Hz. With **Auto** ticked (the default), the tuning is detected from where the song's spectral peaks sit between semitones, and the detected value is shown in the field. Typing a value turns Auto off.

## How it works

1. The audio is mixed down to mono and low-pass decimated to about 22–24 kHz.
2. An STFT runs with an 8192-sample Hann window (about 2.9 Hz bins, fine enough to separate low-E semitones) and a hop of about 46 ms.
3. Each note's salience is a weighted sum of its first five harmonics. Notes with little energy at their own fundamental are faded out. This is the colour on the roll.
4. Dominant notes are picked greedily: take the strongest note, subtract its partials from the spectrum (using a spectral-smoothness estimate so shared overtones survive), and repeat, up to eight notes. A candidate is skipped:
   - if the original spectrum has no peak at its own pitch, since leakage beside a loud note has none (low notes are too closely spaced for this test, so there a note right beside a picked one must instead keep a good share of its own fundamental);
   - if most of its fundamental was already used up by louder notes, since then it's their overtone;
   - once it falls below 8% of the strongest pick.
5. Each note's strength over time gets a 3-frame median filter, which drops one-frame blips and fills one-frame gaps.
6. Chords come from the picked notes (see **Chord** above): template correlation per moment, then Viterbi decoding over the whole song (`js/chords.js`).
7. Beats (`js/beats.js`) come from a separate short-window spectrum: the onset strength (rises in log magnitude), its autocorrelation at one, two and four beats for the tempo, and dynamic programming to place beats on strong onsets at a steady spacing (Ellis 2007). The bar start is the beat where the chroma changes most.

`node scripts/eval-chords.mjs` scores note and chord detection on synthetic strummed-guitar songs (`tests/fixtures/songs.mjs`), or on real songs: `node scripts/eval-chords.mjs song.wav labels.txt [song2.wav labels2.txt ...]`. Each line of `labels.txt` is `start end chord` in seconds, and the chord can list accepted alternatives, sheet chord first (`0 2.1 C|Csus2|Cmaj7`). `SNAP=1` (or `0.5`, `bar`, …) scores with a snap grid, and `WINDOW=1` sets the window.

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
