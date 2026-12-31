import { test } from 'node:test';
import assert from 'node:assert/strict';
import { options } from '../tinyasr-gpu.js';
import { completed, progressLine, speakerProgress } from '../cli/progress.js';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { once } from 'node:events';
import { asset } from '../web/assets.js';
import { transcript } from '../cli/transcript.mjs';
import { windowReader } from '../cli/recognize.js';
import { initialize, open, measureDuration } from '../cli/audio.js';

test('LIF resolves bundled workers, WASM and original examples', ()=>{
  const original = globalThis.$lif;
  try {
    const t = (name, folder)=>assert.equal(asset(name),new URL('../'+folder+'/'+name,import.meta.url).href);
    t('worker.js','web');
    globalThis.$lif = {};
    t('worker.js','runtime');
    t('wer-worker.js','runtime');
    t('search-worker.js','runtime');
    t('tinyasr_bg.wasm','runtime');
    t('example-en.opus','web');
  } finally {
    if (original===undefined) delete globalThis.$lif;
    else globalThis.$lif = original;
  }
});

test('Node opens the published WASM and reads the complete local sample', async()=>{
  await initialize(readFileSync(new URL('../runtime/tinyasr_bg.wasm',import.meta.url)));
  const bytes = readFileSync(new URL('fixtures/ru.wav',import.meta.url));
  assert.equal(await measureDuration(bytes, 'ru'), 5.4);
  const audio = await open(bytes, 'ru', 1);
  try {
    const first = await audio.next_window();
    assert.equal(first.samples, 5400*16);
    first.free();
    assert.equal(await audio.next_window(), undefined);
  } finally {
    audio.free();
  }
});

test('speaker labels, switches and joined text across windows', ()=>{
  const turns = [{start:0,end:2,speaker:8},{start:2,end:4,speaker:3}];
  const words = [{from:0,to:3,start:0,end:1},{from:4,to:7,start:2,end:3}];
  const t = (lang, a, b)=>{
    let piece;
    const result = transcript({language:lang},turns,s=>piece=s);
    const format = w=>{
      result.add({words:[], ...w});
      return piece;
    };
    assert.equal(format({text:'one two',start:0,end:3,words}), a+': one\n'+b+': two');
    assert.equal(format({text:'more',start:3,end:4}), ' more');
    assert.equal(format({text:'back',start:4,end:5,words:[{start:0,end:1,from:0,to:4}]}),'\n'+a+': back');
  };
  t('he','א','ב');
  t('en','A','B');
  t('ru','A','B');
});

test('invalid flags fail before model downloads', ()=>{
  const t = flag=>assert.throws(()=>options([flag, 'tests/fixtures/ru.wav']), /tinyasr-gpu.js/);
  t('--threads=0');
  t('--speakers=1');
  t('--beam=3');
  t('--backend=unknown');
});

test('decoder word times, speaker numbers and raw scores survive annotation', ()=>{
  const parts = [];
  const turns = [{start:0,end:1,speaker:8}, {start:1,end:4,speaker:3}];
  const result = transcript({language:'en', annotated:true}, turns, p=>parts.push(p));
  const read = windowReader('en', result);
  const text = 'One. Two three.';
  const frames = Array.from(text, (_,i)=>i<5 ? 8 : i<9 ? 20 : 58);
  read({text, frames, margins:Array(text.length).fill(24), samples:48000});
  assert.equal(parts.join(''), '[00:00] A: One.\n[00:00] A: Two\n[00:02] B: three.');
  const {segments, windows, duration} = result.data;
  assert.equal(duration, 3);
  assert.deepEqual(windows[0].frames, frames);
  assert.deepEqual(segments.flatMap(s=>s.words.map(w=>[w.text,w.start,w.speaker,w.margin])),
    [['One',0,1,3],['Two',0.48,1,3],['three',2,2,3]]);
});

test('audio defaults to two speakers, JSON replay needs no backend', ()=>{
  const t = (flags, expected)=>assert.equal(options([...flags, 'file']).speakers, expected);
  t([], 2);
  t(['--speakers'], 2);
  t(['--speakers=2'], 2);
  t(['--speakers=3'], 3);
  t(['--threads=1'], 2);
  t(['--no-speakers'], 0);
  t(['--json'], undefined);
});

test('CLI keeps batch numbers, skips existing text and continues with the next file', async t=>{
  const dir = mkdtempSync(join(tmpdir(), 'tinyasr-gpu-'));
  t.after(()=>rmSync(dir, {recursive:true, force:true}));
  const input = join(dir, 'in')+'/', output = join(dir, 'out')+'/';
  mkdirSync(input);
  mkdirSync(output);
  const run = async (...argv)=>{
    const messages = [];
    const worker = new Worker(new URL('../tinyasr-gpu.js', import.meta.url),
      {argv, workerData:{cli:true, terminal:true}});
    worker.on('message', m=>messages.push(m));
    assert.deepEqual(await once(worker, 'exit'), [0]);
    return messages;
  };
  writeFileSync(input+'a.wav', 'invalid audio');
  writeFileSync(output+'a.txt', 'keep');
  const skipped = await run(input, output);
  assert.equal(skipped.length, 1);
  assert.equal(progressLine(skipped[0]), '[1/1] a.wav  already done');
  assert.equal(skipped[0].end, true);
  assert.equal(existsSync(output+'a.json'), false);

  writeFileSync(input+'a.json', 'invalid JSON');
  writeFileSync(input+'a.txt', 'existing transcript');
  writeFileSync(output+'a.json', 'keep');
  const list = input+'file list.txt';
  writeFileSync(input+'not audio.png', '');
  const names = ['a.mp3', 'not audio.png', 'a.txt', 'a.json', 'a.wav'];
  writeFileSync(list, '\uFEFF'+names.map(name=>input+name).join('\r\n\r\n')+'\r\n');
  const listed = await run('--list='+list, output);
  assert.deepEqual(listed.map(m=>m.message), ['does not exist', 'not audio filename', 'already done']);
  assert.equal(listed[2].prefix, '[5/5] '+input+'a.wav  ');
  writeFileSync(input+'b.json', JSON.stringify({version:1, duration:28.96, segments:[{start:0, text:'Hi'}]}));
  const messages = await run('--json', input, output);
  assert.equal(messages.length, 2);
  assert.match(progressLine(messages.find(m=>m.message=='Replayed')), /00:28  Replayed$/);
  for (const [i, m] of messages.entries()){
    assert.ok(m.prefix.startsWith('['+(i+1)+'/2] '));
    assert.equal(m.message, m.prefix.includes('a.json') ? 'already done' : 'Replayed');
    assert.equal(m.end, true);
  }
  assert.equal(readFileSync(output+'a.txt','utf8'), 'keep');
  assert.equal(readFileSync(output+'b.txt','utf8'), 'Hi\n');
  assert.equal((await run('--json', input+'b.json', output+'b.txt'))[0].message, 'already done');
});

test('progress shows audio time and finishes with duration and speed', ()=>{
  const prefix = '[23/188] abc.m4a  ';
  const t = (position, duration, message, expected)=>{
    assert.equal(progressLine({prefix, position, duration, message}), prefix+expected);
  };
  t(75.76, 233.01, 'Transcribing (he)', '01:15 / 03:53  Transcribing (he)');
  t(3600, undefined, 'Transcribing (he)', '60:00  Transcribing (he)');
  t(28.96, undefined, completed({duration:28.96, elapsedSeconds:16.79}), '00:28  Done (1.72x)');
});

test('speaker percentages retain duration and use audio position when available', ()=>{
  const lines = [];
  const report = (message, end, position, duration)=>
    lines.push(progressLine({prefix:'', message, end, position, duration}));
  const update = speakerProgress(1460, report);
  assert.equal(update(850,1000), 0);
  update(851,1000);
  update(1000,1000);
  assert.deepEqual(lines, ['0% (finding speech)', '85%', '100%'].map(s=>
    '00:00 / 24:20  Identifying speakers '+s));
  const batches = speakerProgress(27, report);
  batches(4,8,18.1);
  batches(8,8,27);
  assert.equal(lines.at(-2), '00:18 / 00:27  Identifying speakers 50%');
  assert.equal(lines.at(-1), '00:27 / 00:27  Identifying speakers 100%');
});

test('unknown window count uses measured audio length even on a narrow terminal', ()=>{
  const prefix = '[25/188] '+ 'long recording name '.repeat(4);
  const lines = [];
  const update = speakerProgress(1444, (message, end, position, duration)=>{
    lines.push(progressLine({prefix, message, end, position, duration}, 79));
  });
  update(1, undefined, 722);
  update(2, undefined, 1444);
  const t = (i, status)=>{
    assert.ok(lines[i].startsWith('[25/188] '));
    assert.ok(lines[i].endsWith(status));
    assert.ok(lines[i].length<=79);
  };
  t(0, '00:00 / 24:04  Identifying speakers 0% (finding speech)');
  t(1, '12:02 / 24:04  Identifying speakers 50%');
  t(2, '24:04 / 24:04  Identifying speakers 100%');
});
