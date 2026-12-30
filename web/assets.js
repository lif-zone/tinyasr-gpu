// URLs are relative to the deployment directory. The single-file build
// resolves the very same assets to embedded ArrayBuffers.
export function asset(name) {
  // Blob workers need the standalone scripts from the matching Pages release.
  if (globalThis.$lif && (name.endsWith('worker.js') || name.endsWith('.wasm')))
    return new URL('../runtime/' + name, import.meta.url).href;
  return new URL(name, import.meta.url).href;
}
