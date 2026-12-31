# Local transcription

Use Node.js 22.22 or newer. The Node CLI uses the bundled TinyASR GPU
WebAssembly decoder and CPU workers. It needs no npm install or FFmpeg.
The optional native executable can also use a hardware GPU.

```sh
./tinyasr-gpu.js ~/tinyasr/x.m4a
./tinyasr-gpu.js input.m4a transcript.txt
./tinyasr-gpu.js recordings/
./tinyasr-gpu.js recordings/ existing-output-dir/
./tinyasr-gpu.js --list=files.txt
```

Use a trailing slash for directory arguments. The output directory must
already exist. In directory mode, `abc.m4a` produces `abc.txt` and `abc.json`.
An explicit output such as `notes.txt` produces `notes.txt` and `notes.json`.
If the destination text file exists, the CLI reports `already done`
and skips the file, even if its JSON is missing. This also applies to
`--json` replay. Choose a new output path to regenerate a transcript.
A single input without an output path writes only text to stdout.

`--list=files.txt` reads a UTF-8 file once and processes one audio path per
line in order. Relative paths start in the current working directory.
Absolute paths and `~/` work too. Blank lines and existing `.txt` and `.json`
entries are ignored. Missing files and unsupported names are reported.
By default each recording gets its own adjacent `.txt` and `.json` files.
You can also supply an existing output directory ending in `/`.
List mode skips complete pairs and writes only missing outputs for
incomplete pairs. Use `--json` separately for replay.

All audio backends default to `--speakers=2`. The short form `--speakers`
also selects two. Use `--speakers=3` for three speakers or `--no-speakers`
to skip identification. A change of speaker starts a new line. Labels are
`א:`, `ב:` in Hebrew and `A:`, `B:` in other languages. Use `--ann` for
sentence and speaker timestamps such as `[01:23] A:`. Timing and speaker
assignments are estimates. The requested count guides clustering.
During overlapping speech the label goes to the speaker covering more
of the word, keeping the previous speaker on a tie. The transcript can
therefore use fewer speakers than the detector reports.

```sh
./tinyasr-gpu.js --ann abc.m4a abc.txt
./tinyasr-gpu.js --json abc.json
./tinyasr-gpu.js --json --no-ann abc.json plain.txt
./tinyasr-gpu.js --json --ann recordings/ existing-output-dir/
```

Both TinyASR CLIs read the same JSON format. Replay uses the original
annotation setting unless overridden with `--ann` or `--no-ann`. It reads
only `.json` files in directory mode, leaves the JSON untouched and
requires no audio, models or native build.

The JSON includes the source filename, language and detection probability
when available, duration in seconds, sample count and rate, and engine
settings. `turns` records speaker intervals and original IDs. `speakerCount`
counts voices in those intervals, and `wordSpeakers` lists the speaker
numbers actually assigned to words. `segments`
contains the text used for replay, with start and end times in seconds,
speaker numbers starting at 1, and timed `words`. `windows` preserves
engine-specific decoder output, including raw words or frame and
confidence data. When using the web speaker models, `speakerPackets`
also contains activity, support and voice embedding vectors. Treat these
files as private recordings.

The terminal updates one line per file. The clock shows audio position
and duration in `MM:SS` when known. Speaker identification starts at 0%
and counts completed analysis windows. If the file has no duration in its
header, the CLI first counts decoded samples and then reports progress
by audio position. The local Sherpa fallback keeps
the position at `00:00` and reports a percentage after finding speech.
The final line shows the recording length and speed, such as
`00:28  Done (1.72x)`. Skipped files show `already done` without a clock.
Redirected stderr gets plain progress messages.
The WASM backend streams text as windows finish.
The native executable provides text at file completion.

For automatic language detection keep the original `tinyasr` checkout next
to `tinyasr-gpu`. To use this repo alone, pass a language such as `--lang=he`
or `--lang=en`. Speech weights are taken from the adjacent checkout when
available. Missing weights download from the pinned model catalog. Audio
stays local. Verified models are cached under `~/.cache/tinyasr-gpu/` or
`TINYASR_MODELS_DIR`.

```sh
./tinyasr-gpu.js --threads=2 --lang=he input.m4a
./tinyasr-gpu.js --beam=4 input.m4a
./tinyasr-gpu.js --speakers input.m4a
./tinyasr-gpu.js --speakers=3 input.m4a
```

Each CPU worker holds a model copy. The default is half the logical CPUs,
capped at six, with fewer workers for short recordings. The decoder defaults
to beam 1. The CLI runs the acoustic decoder without the website's personal
dictionary and reranking. Speaker identification downloads two
additional models on first use. If unavailable, it can use the original
TinyASR speaker installation. Without either set, use `--no-speakers`.

## Optional native CPU and GPU

Build the existing Rust executable once. Cargo needs access to crates.io
on a cold build. On Linux, the default GPU feature includes Vulkan.

```sh
cargo build --locked --release --features cli --bin tinyasr
./tinyasr-gpu.js --backend=auto input.m4a
./tinyasr-gpu.js --backend=vulkan input.m4a
```

For NVIDIA CUDA, use `make cli` and `--backend=cuda`. The default switches to
the Rust executable when present. Its the default mode can fall back to CPU.
To require a particular GPU, select it explicitly and check stderr.
Use `--backend=wasm` to select the bundled runtime. Explicit worker counts
and wider beams also select that runtime.

## LIF

Run `npx lif-serve` here and open `http://localhost:3000/`. After pushing
the files to the fork, open
[the LIF webapp](https://lif.net/?webapp=github:lif-zone/tinyasr-gpu).
The page runs from the source modules with [prebuilt assets](runtime/README.md)
from the matching Pages revision. The browser needs WebAssembly JSPI.
WebGPU availability depends on the browser and its GPU adapter.
