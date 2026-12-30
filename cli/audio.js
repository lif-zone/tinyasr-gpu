import {existsSync, mkdirSync, readFileSync, writeFileSync, renameSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {homedir} from 'node:os';
import {gunzipSync} from 'node:zlib';
import init, {AudioFile, SpeakerEngine} from '../runtime/tinyasr.js';
import {voiceBatches, voiceGrid} from '../web/voice-batches.js';
import {voiceModels} from '../web/voice-models.js';
import {buildGroups, regroup} from '../web/speaker-groups.js';
import {check, download, selectModel} from '../web/weights.js';
import catalog from '../web/catalog.js';

const root = resolve(import.meta.dirname, '../..', 'tinyasr');
const cache = process.env.TINYASR_MODELS_DIR || join(homedir(), '.cache/tinyasr-gpu');

// Node 22 lacks JSPI. The only suspending import in this release is read().
// Our reader always returns bytes synchronously, so no stack switch is needed.
// This adapter is private to the CLI process and its CPU workers.
export async function initialize(module){
  if (!WebAssembly.Suspending){
    WebAssembly.Suspending = function(read){ return read; };
    WebAssembly.promising = fn=>fn;
  }
  await init({module_or_path: module});
}

export function open(bytes, language, beam){
  return AudioFile.open({read: (a, b)=>bytes.subarray(a, b)}, bytes.length, language, beam);
}

export async function weights(spec){
  const path = join(cache, spec.name);
  if (existsSync(path)){
    const bytes = readFileSync(path);
    await check(bytes, spec.size, spec.sha256);
    return {bytes, path};
  }
  const gz = join(root, 'models', spec.name+'.gz');
  let bytes;
  if (spec.gzipSize && existsSync(gz))
    bytes = readFileSync(gz);
  else {
    console.error('Downloading '+spec.name);
    bytes = await download(spec, AbortSignal.timeout(180000));
  }
  if (spec.gzipSize){
    await check(bytes, spec.gzipSize, spec.gzipSha256);
    bytes = gunzipSync(bytes, {maxOutputLength:spec.size});
  }
  await check(bytes, spec.size, spec.sha256);
  mkdirSync(cache, {recursive:true});
  const temp = path+'.'+process.pid+'.part';
  writeFileSync(temp, bytes);
  renameSync(temp, path);
  return {bytes, path};
}

export function speechModel(language){
  return weights(selectModel(catalog, language));
}

// Language identification is optional. The GPU project itself requires
// an explicit language, so use the adjacent TinyASR checkout when available.
let lid;
function detector(){
  const wasm = join(root, 'web/tinyasr.wasm');
  if (!existsSync(wasm))
    throw Error('Use --lang=CODE or install tinyasr alongside tinyasr-gpu for auto-detection');
  const x = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(wasm)),
    {env:{now:()=>performance.now()/1000}}).exports;
  function put(bytes){
    const ptr = x.tinyasr_alloc(bytes.length);
    new Uint8Array(x.memory.buffer, ptr, bytes.length).set(bytes);
    return ptr;
  }
  const load = file=>gunzipSync(readFileSync(join(root, 'models', file)));
  const model = load('tinylid.bin.gz'), vad = load('silero_vad.onnx.gz');
  const handle = x.tinylid_load(put(model), model.length);
  if (!handle || x.tinylid_set_vad(handle, put(vad), vad.length))
    throw Error('Cannot load TinyLID');
  const languages = catalog.models.flatMap(model=>model.languages);
  const candidates = put(Buffer.from(languages.join(',')+'\0'));
  const out = x.tinyasr_alloc(32), max = 60*16000, pcm = x.tinyasr_alloc(max*4);
  return async audio=>{
    let n = 0;
    for (;;){
      const chunk = await audio.next_pcm();
      if (chunk){
        const take = Math.min(max-n, chunk.length);
        new Float32Array(x.memory.buffer, pcm+n*4, take).set(chunk.subarray(0, take));
        n += take;
        if (n<max) continue;
      }
      const found = n && x.tinylid_detect(handle, pcm, n, candidates, out, 32, 0);
      if (found<0) throw Error('Language detection failed');
      if (found){
        const buf = Buffer.from(x.memory.buffer);
        return buf.toString('utf8', out, buf.indexOf(0, out));
      }
      if (!chunk) throw Error('No speech detected. Try --lang=CODE');
      n = 0;
    }
  };
}

export async function detect(bytes){
  console.error('Detecting language');
  lid ??= detector();
  const audio = await open(bytes);
  try {
    return await lid(audio);
  } finally {
    audio.free();
  }
}

export async function voices(bytes, language, count){
  console.error('Identifying '+count+' speakers');
  const models = await Promise.all(voiceModels.map(weights));
  const audio = await open(bytes, language);
  let engine;
  try {
    engine = await SpeakerEngine.load(...models.map(m=>m.bytes), 'cpu');
    const grid = voiceGrid(audio.duration);
    const first = await audio.next_pcm(), packets = [];
    if (!first?.length) throw Error('Empty recording');
    let samples;
    for await (const block of voiceBatches(audio, first, 1, grid.step, false, grid.starts)){
      const result = await engine.analyze(block.pcm, block.last);
      packets.push({activity:result.take_activity(), support:result.take_support(),
        vectors:result.into_vectors()});
      samples = block.samples;
    }
    const groups = buildGroups(packets, samples/16000, grid.step, {starts:grid.starts});
    const {turns} = regroup(groups, Math.min(count, groups.limit));
    if (!turns.length) throw Error('No speaker detected');
    return turns;
  } finally {
    engine?.free();
    audio.free();
  }
}
