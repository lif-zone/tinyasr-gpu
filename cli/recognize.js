import {Worker, workerData, parentPort} from 'node:worker_threads';
import {once} from 'node:events';
import {progress, transcribing} from './progress.js';
import {initialize, open} from './audio.js';
import {Features, TinyASR} from '../runtime/tinyasr.js';
import {workerCount} from '../web/parallelism.js';
import {wordTimes} from '../web/timing.js';
import {locale} from '../web/languages.js';
import {takeCandidates} from '../web/rerank.js';

if (workerData?.module){
  const {module, model, language, beam} = workerData;
  await initialize(module);
  const engine = await TinyASR.load(model, language, 'cpu');
  const decoder = engine.take_decoder();
  decoder.configure('', beam);
  parentPort.on('message', async ({samples, frames, levels})=>{
    const input = Features.from_parts(samples, frames, levels);
    const encoded = await engine.encode(input);
    const text = decoder.decode(encoded);
    parentPort.postMessage({text, samples, levels, frames:decoder.take_frames(),
      margins:decoder.take_margins(), substitutions:decoder.take_substitutions(),
      candidates:takeCandidates(decoder)});
  });
  parentPort.postMessage('ready');
}

// Both engines return offsets in UTF-16 code units and 40 ms frames.
export function windowReader(language, result){
  const segmenter = new Intl.Segmenter(locale(language), {granularity:'word'});
  let samples = 0;
  return window=>{
    const {text, frames, margins} = window;
    const start = samples/16000, end = (samples+=window.samples)/16000;
    const words = wordTimes(text, frames, segmenter, start, end, margins);
    result.add({...window, start, end, words});
    result.data.samples = samples;
    result.data.duration = end;
    return end;
  };
}

// Decode and cut once. Each worker has its own encoder. Retire windows in
// file order, keeping at most one outstanding request per worker.
export async function recognize(bytes, options, result){
  const {language, beam, threads, model, module} = options;
  const audio = await open(bytes, language, beam);
  const pool = [];
  const read = windowReader(language, result);
  try {
    const duration = result.data.duration || audio.duration;
    const count = workerCount(threads, audio.duration);
    result.data.cpuWorkers = count;
    progress('Transcribing ('+language+')  CPU (WASM), '+count+' workers, beam '+beam,
      false, 0, duration);
    for (let i = 0; i<count; i++)
      pool.push(new Worker(new URL(import.meta.url), {workerData:{model, language, beam, module}}));
    await Promise.all(pool.map(w=>once(w, 'message')));
    const pending = [];
    let ended = false;
    async function submit(worker){
      if (ended) return;
      const block = await audio.next_window();
      if (!block){
        ended = true;
        return;
      }
      const n = block.samples, levels = block.take_levels(), frames = block.into_frames();
      const reply = once(worker, 'message');
      reply.catch(()=>{}); // handled when its turn arrives
      worker.postMessage({samples:n, levels, frames}, [frames.buffer, levels.buffer]);
      pending.push({worker, reply});
    }
    for (const worker of pool)
      await submit(worker);
    while (pending.length){
      const {worker, reply} = pending.shift();
      const [window] = await reply;
      const end = read(window);
      transcribing(language, end, duration);
      await submit(worker);
    }
    if (!result.data.samples) throw Error('Empty recording');
  } finally {
    audio.free();
    await Promise.all(pool.map(w=>w.terminate()));
  }
}
