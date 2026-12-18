# NN-16 · neural network sequencer

A webcam-driven neural network that plays music. Move in front of the camera:
a MobileNet watches, its layer activations light up in 3D, and 16 "note
neurons" are quantised to a scale and played by a built-in synth and/or sent
out as MIDI.

Everything runs in the browser. Video never leaves the device.

## How it works

```
webcam ─► motion + 224² frame ─► MobileNet v1 (α 0.25, TF.js/WebGL)
          │                        taps: pw·02 / pw·05 / pw·09 / pw·13
          │                        global-avg-pooled, z-scored online
          │                                   │
          │                 sparse random projection (scene + change)
          ▼                                   ▼
     motion gate ──────────────►  16 note neurons (0..1)
     motion x-position ─"guide"─►        │
                                         ▼
                 sequencer: 16th grid, threshold + hysteresis,
                 polyphony cap, chord-tone bias, bass + chords
                                         │
                       ┌─────────────────┴────────────┐
                   WebAudio synth                 Web MIDI out
```

- **Simplify** (swarm → calm) moves several settings together:
  - note grid: 16ths → 8ths → quarters
  - polyphony: 5 voices → 1
  - firing threshold
  - smoothing of the activations
  - bias towards chord tones
  - bass rhythm, from a syncopated pattern down to whole notes
- **On a phone** the screen goes edge to edge on top with the controls below, and the network flows top to bottom: camera, layers, then notes falling in columns.
- **Click a layer** in the 3D view to choose which one drives the notes. Each note is one channel of that layer, and the 3D view draws a wire from each of those channels to its note. Keys 2–5 pick pw·02–pw·13; key 1 picks `mix`, a random blend of deep channels.
- **Model sees** shows the network's original output: its top-5 ImageNet guesses (1,000 everyday object classes). The music never uses this output; it's shown so you can compare what the model was built to do with what its inner layers are doing.
- **Layer size = musical complexity.** Each layer shows nodes in proportion to its real channel count (4 / 8 / 16 / 32 for 32 / 64 / 128 / 256 channels) and plays that many notes. pw·02 plays four chord tones with one slow voice; pw·13 plays 32 notes over about 4 octaves, with up to six voices on 16ths. 
- **Pad chords:** a warm pad holds the current chord as stacked scale-thirds (triads for pw·02, up to 9th chords for pw·13; quartal colours in pentatonic scales), voice-led so each chord moves smoothly to the next. It's sent as MIDI too, on channel 3 by default.
- The input panel shows the exact 224×224 crop the network receives. Behind everything, a 90s-demo sine scroller spells out the classifier's current top guess.
- **Guide** (off by default) blends the raw network output with where you move horizontally (left = low notes), so the network becomes playable.
- **Sens** sets how much movement opens the motion gate. When you're still, it goes quiet.
- **Tone** sets the synth's filter brightness.

## Run locally

The camera needs a secure context, and `localhost` counts as one. The model files also need to be served over HTTP; opening the page as `file://` won't load them.

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

## Deploy to GitHub Pages

It's a static site with no build step:

```sh
git init && git add . && git commit -m "NN-16"
git branch -M main
git remote add origin git@github.com:<you>/<repo>.git
git push -u origin main
```

Then go to **Settings → Pages → Deploy from branch → `main` / root**. `.nojekyll` is included so files are served as-is.

## MIDI

Click **midi out → enable**, then pick a port. Lead and bass go out on separate channels (1 and 2 by default).

- **macOS:** open *Audio MIDI Setup → Window → Show MIDI Studio → IAC Driver*, tick *Device is online*, then select the IAC port in your DAW.
- **Browsers:** Chrome and Edge work. Firefox asks for an extra permission. Safari has no Web MIDI; the built-in synth still works there.

## Files

| path | what |
|---|---|
| `js/net.js` | MobileNet taps, online normalisation, projection to note neurons |
| `js/music.js` | scales, sequencer, chord/bass logic |
| `js/synth.js` | WebAudio preview synth |
| `js/midi.js` | Web MIDI output |
| `js/viz3d.js` | Three.js network view (middle of the screen) |
| `js/scroller.js` | background sine scroller with the top ImageNet guess |
| `js/viz.js` | 2D input panel + note neurons + piano roll (also the all-2D fallback) |
| `js/main.js` | camera/pointer input, render loop, UI wiring |
| `vendor/` | TF.js 4.22, Three.js r170 (self-hosted) |
| `model/` | MobileNet v1 0.25/224 weights, about 2 MB |

## Credits

- [TensorFlow.js](https://github.com/tensorflow/tfjs) and MobileNet: Apache 2.0.
- [Three.js](https://github.com/mrdoob/three.js): MIT (`vendor/three/LICENSE`).
- The visual style is inspired by minimalist hardware synth design. It is not affiliated with any manufacturer.
