import { test } from 'node:test';
import assert from 'node:assert/strict';
import { options } from '../tinyasr-gpu.js';
import { readFileSync } from 'node:fs';
import { asset } from '../web/assets.js';
import { formatter } from '../cli/recognize.js';
import { initialize, open } from '../cli/audio.js';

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
  const audio = await open(readFileSync(new URL('fixtures/ru.wav',import.meta.url)), 'ru', 1);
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
    const format = formatter(lang,turns);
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
