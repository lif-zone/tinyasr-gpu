#!/usr/bin/env node
import {isMainThread, workerData} from 'node:worker_threads';
import {createInterface} from 'node:readline';
import {beginFile, progress, completed, transcribing, stdout, interactive, runTerminal} from './cli/progress.js';
import {availableParallelism} from 'node:os';
import {spawn} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {join, resolve, basename} from 'node:path';
import {parseArgs} from 'node:util';
import {initialize, detect, speechModel, voices} from './cli/audio.js';
import {recognize, windowReader} from './cli/recognize.js';
import {jobs, skipReason, transcript, replay, saveOutput} from './cli/transcript.mjs';
import catalog from './web/catalog.js';
import {selectModel} from './web/weights.js';

const usage = `tinyasr-gpu.js [options] FILE [OUTPUT]
tinyasr-gpu.js [options] DIR/ [OUTPUT_DIR/]
tinyasr-gpu.js [options] --list=FILES [OUTPUT_DIR/]  (one audio path per line)
  --lang=CODE        auto-detect with ../tinyasr when omitted
  --threads=N        number of parallel WASM windows, 1 to 6
  --beam=1|4|5       decoder beam width (default 1)
  --ann              timestamp every sentence and speaker change
  --json             replay saved JSON without loading audio or models
  --no-ann           remove timestamps on replay
  --speakers[=N]     set number of speakers (default --speakers=2)
  --no-speakers      skip speaker identification
  --backend=wasm|auto|cpu|cuda|vulkan|amd|dx12|metal
                     wasm runs in Node. Other backends use the Rust CLI.`;
const audio = new Set(['.wav','.flac','.mp3','.oga','.ogg','.opus','.m4a','.m4b','.mp4','.aac','.alac']);
const native = join(import.meta.dirname, 'target/release/tinyasr'+(process.platform=='win32' ? '.exe' : ''));

export function options(argv){
  const {values, positionals} = parseArgs({args:argv.map(a=>a=='--speakers' ? '--speakers=2' : a),
    allowPositionals:true, options:{help:{type:'boolean',short:'h'},
      ann:{type:'boolean'}, 'no-ann':{type:'boolean'}, json:{type:'boolean'},
      'no-speakers':{type:'boolean'}, lang:{type:'string'}, threads:{type:'string'}, beam:{type:'string'},
      speakers:{type:'string'}, backend:{type:'string'}, list:{type:'string'}}});
  if (values.help) return;
  const {list} = values;
  if (list!==undefined ? !list || positionals.length>1 : !positionals.length || positionals.length>2)
    throw Error(usage);
  const [input, output] = list ? [undefined, positionals[0]] : positionals;
  const ann = values['no-ann'] ? false : values.ann;
  const json = !!values.json;
  if (json) return {input, output, ann, json, list};
  const threads = Number(values.threads ?? Math.min(6, Math.max(1, Math.floor(availableParallelism()/2))));
  const beam = Number(values.beam ?? 1);
  const speakers = values['no-speakers'] ? 0 : Number(values.speakers ?? 2);
  if (!Number.isInteger(threads) || threads<1 || threads>6 || ![1,4,5].includes(beam) ||
      values.speakers!==undefined && (!Number.isInteger(speakers) || speakers<2 || speakers>32))
    throw Error(usage);
  const explicitWasm = values.threads || beam!=1;
  const backend = values.backend ?? (!explicitWasm && existsSync(native) ? 'auto' : 'wasm');
  if (!['wasm','auto','cpu','cuda','vulkan','amd','dx12','metal'].includes(backend))
    throw Error(usage);
  if (backend!='wasm' && explicitWasm)
    throw Error('Worker count and beam options require --backend=wasm');
  const language = values.lang!==undefined && selectModel(catalog, values.lang).languages.find(
    code=>code.toLowerCase()==values.lang.toLowerCase());
  return {input, output, language, threads, beam, speakers, backend, ann, json, list};
}

async function runNative(file, language, backend, model, result){
  const {duration} = result.data;
  progress('Transcribing ('+language+')  '+backend, false, 0, duration);
  const cmd = spawn(native, ['--backend',backend,'--lang',language,'--model',model,
    '--jsonl',resolve(file)], {stdio:['ignore','pipe','pipe'],
    env:{...process.env, TINYASR_PROGRESS:'1'}});
  let json = '', diagnostic;
  createInterface({input:cmd.stderr}).on('line', line=>{
    const match = /^progress (\d+(?:\.\d+)?) (\d+(?:\.\d+)?)$/.exec(line);
    if (match) return transcribing(language, +match[1], duration || +match[2]);
    diagnostic = line;
    progress('Transcribing ('+language+')  '+line, false, 0, duration);
  });
  cmd.stdout.setEncoding('utf8');
  cmd.stdout.on('data', part=>json+=part);
  const code = await new Promise((resolve,reject)=>cmd.once('error',reject).once('close',resolve));
  if (code!==0) throw Error(diagnostic || 'Native recognition failed');
  const {windows, ...nativeResult} = JSON.parse(json);
  if (!Array.isArray(windows))
    throw Error('Rebuild the native executable for word timing (see CLI.md)');
  const read = windowReader(language, result);
  windows.forEach(read);
  Object.assign(result.data, {backend:nativeResult.backend, native:nativeResult});
}

async function main(){
  const config = options(process.argv.slice(2));
  if (!config) return console.log(usage);
  const {backend, speakers} = config;
  const files = jobs(config, ext=>audio.has(ext));
  if (!files.length) return;
  let module, previous, weights;
  for (const [i, job] of files.entries()){
    const {file, dest} = job;
    beginFile(i+1, files.length, config.list ? file : basename(file));
    const skip = skipReason(job);
    if (skip!==undefined){
      if (skip) progress(skip, true, null);
      continue;
    }
    const start = performance.now();
    try {
      const pieces = [];
      const write = dest ? str=>pieces.push(str) : stdout;
      let data;
      if (config.json)
        data = replay(file, config, write);
      else {
        if (backend!='wasm' && !existsSync(native))
          throw Error('Build the native backend first (see CLI.md)');
        if (!module && (backend=='wasm' || speakers || !config.language)){
          progress('Loading TinyASR');
          const path = new URL('./runtime/tinyasr_bg.wasm', import.meta.url);
          const wasm = await WebAssembly.compile(readFileSync(path));
          await initialize(wasm);
          module = wasm;
        }
        progress('Reading audio');
        const bytes = module && readFileSync(file);
        const detection = config.language ? {language:config.language} : await detect(bytes);
        const {language} = detection;
        if (previous!=language){
          progress('Language '+language+'  Loading model');
          weights = await speechModel(language);
          previous = language;
        }
        const {turns, ...voiceInfo} = await voices(bytes, language, speakers, !!dest);
        const result = transcript({file:basename(file), engine:'tinyasr-gpu', backend,
          beam:config.beam, threads:backend=='wasm' ? config.threads : undefined,
          annotated:!!config.ann,
          requestedSpeakers:speakers, ...voiceInfo, ...detection,
          languageSource:config.language ? 'specified' : 'detected',
          model:basename(weights.path)}, turns, write, interactive && !dest, !!dest);
        if (backend=='wasm')
          await recognize(bytes, {...config, language, module, model:weights.bytes}, result);
        else
          await runNative(file, language, backend, weights.path, result);
        data = result.data;
        data.elapsedSeconds = (performance.now()-start)/1000;
      }
      if (dest) saveOutput(job, pieces, data);
      else if (!interactive) stdout('\n');
      progress(config.json ? 'Replayed' : completed(data), true, data.duration);
    } catch(e){
      progress(e.message, true);
      process.exitCode = 1;
    }
  }
}

const entry = import.meta.main ?? (process.argv[1] && resolve(process.argv[1])==import.meta.filename);
if (workerData?.cli || entry){
  if (isMainThread && process.stderr.isTTY)
    runTerminal(import.meta.url);
  else
    main().catch(e=>{
      progress(e.message, true);
      process.exitCode = 1;
    });
}
