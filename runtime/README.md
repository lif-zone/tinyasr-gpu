These five files are unchanged from the upstream Pages build of
`2c09164fa82a1f4d982386d607ae66af60fe6073`. LIF serves the website from
`web/`. The workers run from blobs and need the bundled imports. Node also
uses the matching wasm-bindgen module. The model weights are separate.

To refresh from a matching Pages revision, run from the project root

```sh
pages=45dc07494bf00578269beb8ca10699253b2cfc0c
git show "$pages:revision.txt"
for f in worker.js wer-worker.js search-worker.js tinyasr.js tinyasr_bg.wasm; do
    git show "$pages:$f" > "runtime/$f"
done
```
