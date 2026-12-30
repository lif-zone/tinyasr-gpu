#!/usr/bin/env node
import {availableParallelism} from 'node:os';
import {spawn} from 'node:child_process';
import {existsSync, readFileSync, readdirSync, statSync, writeFileSync} from 'node:fs';
import {join, resolve, extname, basename} from 'node:path';
import {parseArgs} from 'node:util';
import {initialize, detect, speechModel, voices} from './cli/audio.js';
import {recognize} from './cli/recognize.js';
import catalog from './web/catalog.js';
import {selectModel} from './web/weights.js';

const usage = `tinyasr-gpu.js [options] FILE [OUTPUT]
tinyasr-gpu.js [options] DIR/ [OUTPUT_DIR/]
  --lang=CODE        auto-detect with ../tinyasr when omitted
  --threads=N        number of parallel WASM windows, 1 to 6
  --beam=1|4|5       decoder beam width (default 1)
  --speakers[=N]     label two speakers or specify a count (WASM)
  --backend=wasm|auto|cpu|cuda|vulkan|amd|dx12|metal
                     wasm runs in Node. Other backends use the Rust CLI.`;
const audio = new Set(['.wav','.flac','.mp3','.oga','.ogg','.opus','.m4a','.m4b','.mp4','.aac','.alac']);
const native = join(import.meta.dirname, 'target/release/tinyasr'+(process.platform=='win32' ? '.exe' : ''));

export function options(argv){
  const {values, positionals} = parseArgs({args:argv.map(a=>a=='--speakers' ? '--speakers=2' : a),
    allowPositionals:true, options:{help:{type:'boolean',short:'h'},
      lang:{type:'string'}, threads:{type:'string'}, beam:{type:'string'},
      speakers:{type:'string'}, backend:{type:'string'}}});
  if (values.help) return;
  if (positionals.length<1 || positionals.length>2)
    throw Error(usage);
  const [input, output] = positionals;
  const batch = input.endsWith('/');
  if (!input || output!==undefined && (!output || output.endsWith('/')!=batch))
    throw Error('Use FILE [OUTPUT] or DIR/ [OUTPUT_DIR/]');
  if (!batch && statSync(input).isDirectory())
    throw Error('Append / to the input directory');
  if (batch && output && !statSync(output).isDirectory())
    throw Error('Output must be an existing directory');
  const threads = Number(values.threads ?? Math.min(6, Math.max(1, Math.floor(availableParallelism()/2))));
  const beam = Number(values.beam ?? 1);
  const speakers = Number(values.speakers ?? 0);
  if (!Number.isInteger(threads) || threads<1 || threads>6 || ![1,4,5].includes(beam) ||
      values.speakers!==undefined && (!Number.isInteger(speakers) || speakers<2 || speakers>32))
    throw Error(usage);
  const explicitWasm = speakers || values.threads || beam!=1;
  const backend = values.backend ?? (!explicitWasm && existsSync(native) ? 'auto' : 'wasm');
  if (!['wasm','auto','cpu','cuda','vulkan','amd','dx12','metal'].includes(backend))
    throw Error(usage);
  if (backend!='wasm'){
    if (explicitWasm)
      throw Error('Speaker labels, worker count and beam options require --backend=wasm');
    if (!existsSync(native))
      throw Error('Build the native backend first (see CLI.md)');
  }
  const language = values.lang!==undefined && selectModel(catalog, values.lang).languages.find(
    code=>code.toLowerCase()==values.lang.toLowerCase());
  return {input, output, batch, language, threads, beam, speakers, backend};
}

async function runNative(file, language, backend, model, write){
  const cmd = spawn(native, ['--backend',backend,'--lang',language,'--model',model,
    '--jsonl',resolve(file)], {stdio:['ignore','pipe','inherit']});
  let json = '';
  cmd.stdout.setEncoding('utf8');
  cmd.stdout.on('data', part=>json+=part);
  const code = await new Promise((resolve,reject)=>cmd.once('error',reject).once('close',resolve));
  if (code!==0) throw Error('Native recognition failed');
  const result = JSON.parse(json);
  write(result.text);
  return result.duration_s;
}

async function main(){
  const config = options(process.argv.slice(2));
  if (!config) return console.log(usage);
  const {input, output, batch, backend, speakers} = config;
  const files = batch ? readdirSync(input, {withFileTypes:true})
    .filter(f=>f.isFile() && audio.has(extname(f.name).toLowerCase()))
    .map(f=>join(input, f.name)) : [input];
  let module, previous, weights;
  if (backend=='wasm' || !config.language){
    module = await WebAssembly.compile(readFileSync(new URL('./runtime/tinyasr_bg.wasm', import.meta.url)));
    await initialize(module);
  }
  for (const [i, file] of files.entries()){
    const start = performance.now();
    try {
      const dest = batch ? join(output || input, basename(file)+'.txt') : output;
      if (dest && existsSync(dest)){
        const a = statSync(file), b = statSync(dest);
        if (a.dev==b.dev && a.ino==b.ino)
          throw Error('Input and output are the same file');
      }
      console.error('['+(i+1)+'/'+files.length+'] '+file);
      const bytes = module && readFileSync(file);
      const language = config.language || await detect(bytes);
      console.error('Language '+language+'  Loading model');
      if (previous!=language){
        weights = await speechModel(language);
        previous = language;
      }
      const pieces = [];
      // Show live progress below the transcript without writing it into stdout.
      const interactive = !dest && process.stdout.isTTY && process.stderr.isTTY;
      const write = dest ? str=>pieces.push(str) : str=>{
        if (interactive) process.stderr.write('\r\x1b[2K');
        process.stdout.write(interactive ? str.trimStart()+'\n' : str);
      };
      const progress = message=>{
        if (interactive)
          process.stderr.write('\r\x1b[2K'+message);
        else
          console.error(message);
      };
      const turns = speakers && await voices(bytes, language, speakers);
      const seconds = backend=='wasm' ?
        await recognize(bytes, {...config, language, module, model:weights.bytes, turns, progress, interactive}, write) :
        await runNative(file, language, backend, weights.path, write);
      if (interactive) process.stderr.write('\r\x1b[2K');
      else write('\n');
      if (dest) writeFileSync(dest, pieces.join(''));
      const elapsed = (performance.now()-start)/1000;
      console.error('Done '+seconds.toFixed(2)+'s in '+elapsed.toFixed(2)+'s ('+
        (seconds/elapsed).toFixed(2)+'x)');
    } catch(e){
      console.error(file+': '+e.message);
      process.exitCode = 1;
    }
  }
}

if (import.meta.main ?? (process.argv[1] && resolve(process.argv[1])==import.meta.filename)){
  main().catch(e=>{
    console.error(e.message);
    process.exitCode = 1;
  });
}
