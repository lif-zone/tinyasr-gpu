# Local transcription

Use Node.js 22.22 or newer. The Node CLI uses the bundled TinyASR GPU
WebAssembly decoder and CPU workers. It needs no npm install or FFmpeg.
The optional native executable can also use a hardware GPU.

```sh
./tinyasr-gpu.js ~/tinyasr/x.m4a
./tinyasr-gpu.js input.m4a transcript.txt
./tinyasr-gpu.js recordings/
./tinyasr-gpu.js recordings/ existing-output-dir/
```

End directory arguments with a slash. Each audio file gets a sibling
`NAME.EXT.txt` or the same filename under the selected directory. Existing
transcript files are overwritten only after recognition succeeds. Without
an output path a single file streams to stdout as windows finish. Progress
goes to stderr. The native executable provides text at file completion.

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
dictionary and reranking. The speaker option downloads two additional
models on first use and runs a separate pass before streaming. It requests
two speakers by default. Hebrew uses א and ב, other languages use A and B.

## Optional native CPU and GPU

Build the existing Rust executable once. Cargo needs access to crates.io
on a cold build. On Linux, the default GPU feature includes Vulkan.

```sh
cargo build --locked --release --features cli --bin tinyasr
./tinyasr-gpu.js --backend=auto input.m4a
./tinyasr-gpu.js --backend=vulkan input.m4a
```

For NVIDIA CUDA, use `make cli` and `--backend=cuda`. The default switches to
the Rust executable when present. Its automatic mode can fall back to CPU.
To require a particular GPU, select it explicitly and check stderr.
Use `--backend=wasm` to select the bundled runtime. Explicit worker counts,
speaker detection and wider beams also select that runtime.

## LIF

Run `npx lif-serve` here and open `http://localhost:3000/`. After pushing
the files to the fork, open
[the LIF webapp](https://lif.net/?webapp=github:lif-zone/tinyasr-gpu).
The page runs from the source modules with [prebuilt assets](runtime/README.md)
from the matching Pages revision. The browser needs WebAssembly JSPI.
WebGPU availability depends on the browser and its GPU adapter.
