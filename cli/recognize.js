import {Worker, workerData, parentPort, isMainThread} from 'node:worker_threads';
import {once} from 'node:events';
import {initialize, open} from './audio.js';
import {Features, TinyASR} from '../runtime/tinyasr.js';
import {workerCount} from '../web/parallelism.js';
import {wordTimes} from '../web/timing.js';
import {locale} from '../web/languages.js';
import {labelSpeakers} from '../web/speaker-text.js';

if (!isMainThread){
  const {module, model, language, beam} = workerData;
  await initialize(module);
  const engine = await TinyASR.load(model, language, 'cpu');
  const decoder = engine.take_decoder();
  decoder.configure('', beam);
  parentPort.on('message', async ({samples, frames, levels})=>{
    const input = Features.from_parts(samples, frames, levels);
    const encoded = await engine.encode(input);
    const text = decoder.decode(encoded);
    parentPort.postMessage({text, samples, frames:decoder.take_frames()});
  });
  parentPort.postMessage('ready');
}

export function formatter(language, turns, interactive=false){
  const labels = language=='he' ? 'אבגדהוזחטיכלמנסעפצקרשת' : 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const ids = new Map();
  let last, space = '';
  return segment=>{
    const rows = turns ? labelSpeakers([segment], turns) : [segment];
    let out = '';
    for (const {text, speaker} of rows){
      if (!text.trim()) continue;
      if (turns && (last!==speaker || interactive && !out)){
        if (!ids.has(speaker)){
          const i = ids.size;
          ids.set(speaker, (i>=labels.length ? labels[0] : '')+labels[i%labels.length]);
        }
        space = (last===undefined ? '' : '\n')+ids.get(speaker)+': ';
        last = speaker;
      }
      out += space+text.trim();
      space = ' ';
    }
    return out;
  };
}

// Decode and cut once. Each worker has its own encoder. Retire windows in
// file order, keeping at most one outstanding request per worker.
export async function recognize(bytes, options, write){
  const {language, beam, threads, model, module, turns} = options;
  const audio = await open(bytes, language, beam);
  const pool = [];
  const format = formatter(language, turns, options.interactive);
  const segmenter = new Intl.Segmenter(locale(language), {granularity:'word'});
  let samples = 0;
  try {
    const count = workerCount(threads, audio.duration);
    console.error('CPU (WASM), '+count+' workers, beam '+beam);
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
      const [{samples:n, text, frames}] = await reply;
      const start = samples/16000, end = (samples+=n)/16000;
      const words = turns && wordTimes(text, frames, segmenter, start, end);
      const piece = format({text, words, start, end});
      if (piece) write(piece);
      options.progress('Transcribed '+end.toFixed(1)+'s'+
        (audio.duration ? ' / '+audio.duration.toFixed(1)+'s' : ''));
      await submit(worker);
    }
    if (!samples) throw Error('Empty recording');
    return samples/16000;
  } finally {
    audio.free();
    await Promise.all(pool.map(w=>w.terminate()));
  }
}
