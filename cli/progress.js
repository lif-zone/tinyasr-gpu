import {Worker, parentPort, workerData} from 'node:worker_threads';

export const interactive = !!workerData?.terminal;
let prefix = '';

export function beginFile(index, total, name){
  prefix = '['+index+'/'+total+'] '+name+'  ';
}

export function progressLine({prefix, message, position, duration, end}, width=Infinity){
  const status = position==null ? message :
    time(position)+(duration ? ' / '+time(duration) : '')+'  '+message;
  const room = Math.max(prefix.indexOf(']')+2, width-status.length-3);
  const label = !end && prefix.length>room+3 ? prefix.slice(0,room)+'…  ' : prefix;
  return label+status;
}

export function progress(message, end=false, position=0, duration){
  const line = {prefix, message, end, position, duration};
  if (workerData?.cli)
    parentPort.postMessage(line);
  else
    console.error(progressLine(line));
}

export function completed({duration, elapsedSeconds}){
  return 'Done ('+(duration/elapsedSeconds).toFixed(2)+'x)';
}

export function transcribing(language, position, duration){
  const percent = duration ? '  '+Math.min(99, Math.floor(100*position/duration))+'%' : '';
  progress('Transcribing ('+language+')'+percent, false, position, duration);
}

export function speakerProgress(duration, report=progress){
  const status = (detail, position=0)=>report('Identifying speakers'+detail, false, position, duration);
  status(' 0% (finding speech)');
  let lastPercent;
  return (done, total, position=0)=>{
    // Without a window count, use the audio position and measured duration.
    if (!total && position && duration){
      done = position;
      total = duration;
    }
    if (!total)
      status(done==null ? ' (progress unavailable)' : '', position);
    else {
      const percent = Math.min(100, Math.floor(100*done/total));
      if (percent!=lastPercent || position)
        status(' '+percent+'%', position);
      lastPercent = percent;
    }
    return 0;
  };
}

export function stdout(text){
  if (interactive)
    parentPort.postMessage({text});
  else
    process.stdout.write(text);
}

function time(seconds){
  const pad = n=>(''+Math.floor(n)).padStart(2, '0');
  return pad(seconds/60)+':'+pad(seconds%60);
}

// Only this thread draws on the terminal.
export function runTerminal(url){
  const worker = new Worker(new URL(url), {argv:process.argv.slice(2),
    workerData:{cli:true, terminal:!!process.stdout.isTTY}});
  const clear = '\r\x1b[2K';
  let line;
  function draw(){
    if (!line) return;
    const width = (process.stderr.columns || 80)-1;
    process.stderr.write(clear+progressLine(line,width)+(line.end ? '\n' : ''));
  }
  worker.on('message', event=>{
    if (event.text!==undefined){
      process.stderr.write(clear);
      process.stdout.write(event.text.trimStart()+'\n');
      draw();
      return;
    }
    line = event;
    draw();
    if (line.end) line = undefined;
  });
  worker.on('exit', code=>{
    if (line) process.stderr.write('\n');
    process.exitCode = code;
  });
}
