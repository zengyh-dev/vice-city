'use strict';

// Only a dedicated worker can hold synchronous OPFS file handles.
const catalog = fetch('packs.json').then(response => response.json());
const folder = navigator.storage?.getDirectory?.().then(root => root.getDirectoryHandle('vice-packs-v1', {create:true}));
let abort, engine, rate, clock = 0, next = 0, hasPolice = false;
let maxMode = true, song, level, revision = 0, selectedNames = '';
const libraries = ['radio', 'music', 'npc', 'police'];
const names = ['电台节目', '歌词', 'NPC 对话', '警用电台'];
const send = (type, data) => postMessage({type, revision, ...data});
const flat = name => name.replaceAll('/', '-');
const part = (id,n) => id + '-' + n + '.part';
const fileName = (id,key) => id + '-' + flat(key);
const handle = async name => {
  const file = await (await folder).getFileHandle(name, {create:true});
  if (!file.createSyncAccessHandle) throw new Error('当前浏览器不支持离线字幕库，请更新系统或浏览器。');
  return file.createSyncAccessHandle();
};
const remove = async name => {
  try { await (await folder).removeEntry(name); }
  catch (e) { if (e.name !== 'NotFoundError') throw e; }
};
const sizeOf = async name => {
  try { return (await (await (await folder).getFileHandle(name)).getFile()).size; }
  catch (e) { if (e.name === 'NotFoundError') return 0; throw e; }
};

async function status(id) {
  const spec = (await catalog)[id];
  let ready = true, bytes = 0;
  for (const [name, entry] of Object.entries(spec.files)) {
    if (await sizeOf(fileName(id,name)) !== entry.size) { ready = false; break; }
  }
  if (ready) ready = await sizeOf(id + '.ok') === 1;
  for (let n=0; n<spec.parts.length; n++) bytes += await sizeOf(part(id,n));
  return {ready, bytes, size:spec.size};
}

function write(file, buf, at) {
  if (file.write(buf, {at}) !== buf.length) throw new DOMException('存储写入不完整。','QuotaExceededError');
}

// When retiring compressed shards in order, only the current shard overlaps
// the output, plus the cumulative growth of the DEFLATE entries.
function shouldReleaseParts(spec, downloaded, estimate) {
  const pending = spec.size - downloaded;
  const available = estimate?.quota - estimate?.usage;
  if (!Number.isFinite(available)) return true;
  const free = Math.max(0, available);
  if (free >= pending + spec.expanded + 80000000) return false;
  const growth = Object.values(spec.files).reduce((sum, entry) =>
    sum + Math.max(0, entry.size - entry.compressed), 0);
  // Browsers can reserve more space than the bytes already written to an open file.
  const reserve = Math.min(144000000, Math.max(...Object.values(spec.files).map(entry => entry.size)));
  const needed = pending + growth + Math.min(spec.stride, spec.size) + reserve;
  if (free < needed) {
    const gb = n => (n / 1e9).toFixed(2) + ' GB';
    const gap = needed - free;
    throw new Error('浏览器估算本站可用 ' + gb(free) + '，本次安装预计需要 ' + gb(needed) +
      '，还差约 ' + (gap < 10000000 ? Math.ceil(gap / 1e6) + ' MB' : gb(gap)) +
      '。手机空间充足时，可能是浏览器限制。请保留本站数据。');
  }
  return true;
}

async function download(id, spec, mirror, signal) {
  const prefix = new URL(mirror ? mirror.replace(/\/+$/,'') + '/' : './packs/', location.href);
  if (mirror && (prefix.protocol !== 'https:' || prefix.username || prefix.password || prefix.search || prefix.hash))
    throw new Error('请填写 HTTPS 分片目录地址。');
  let complete = 0;
  for (let n=0; n<spec.parts.length; n++) {
    const length = Math.min(spec.stride, spec.size - n*spec.stride);
    const file = await handle(part(id,n));
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          if (signal.aborted) return;
          // Earlier OPFS implementations return promises for size, truncate, flush and close.
          let at = await file.getSize();
          if (at > length) { await file.truncate(0); at = 0; }
          if (at < length) {
            const url = new URL(id + '/' + n + '.part',prefix);
            const response = await fetch(url,{signal,cache:'no-store',headers:at ? {Range:'bytes='+at+'-'} : {}});
            if (response.status === 401) throw new Error('当前授权已失效，请重新打开页面确认激活状态。');
            if (response.status === 200) { await file.truncate(0); at = 0; }
            else if (response.status !== 206 || response.headers.get('Content-Range') !==
                     'bytes '+at+'-'+(length-1)+'/'+length) throw new Error('分片下载失败，请检查下载源。');
            const reader = response.body.getReader();
            let last = 0;
            for (;;) {
              const {done,value} = await reader.read();
              if (done) break;
              if (at+value.length > length) { await reader.cancel(); throw new Error('分片大小有误。'); }
              write(file, value, at);
              at += value.length;
              if (performance.now()-last > 250) {
                send('progress',{bytes:complete+at,phase:'下载中'});
                last = performance.now();
              }
            }
            await file.flush();
          }
          if (at !== length) throw new Error('分片下载中断，请继续。');
          if (await verify(file,length,spec.parts[n])) break;
          await file.truncate(0);
          throw new Error('分片校验失败，请检查资源版本。');
        } catch (e) {
          if (signal.aborted || attempt >= 2 || e.name === 'QuotaExceededError') throw e;
          await new Promise(resolve => setTimeout(resolve, 600*(attempt+1)));
        }
      }
    } finally { await file.close(); }
    complete += length;
    send('progress',{bytes:complete,phase:'下载中'});
  }
}

async function verify(file,length,expected) {
  const bytes = new Uint8Array(length);
  if (file.read(bytes,{at:0}) !== length) return false;
  const digest = await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('') === expected;
}

async function fallbackDecoder() {
  // Some browsers expose DecompressionStream but reject ZIP's raw DEFLATE format.
  if (typeof DecompressionStream === 'function' && ReadableStream.prototype.pipeThrough) {
    try { new DecompressionStream('deflate-raw'); return null; } catch {}
  }
  try {
    if (typeof loadEngine !== 'function') importScripts('engine.js');
    const decoder = await loadEngine();
    if (decoder._zipOpen && decoder._zipPush && decoder._zipClose) return decoder;
  } catch {}
  throw new Error('无法加载兼容解压模块，请联网刷新页面后重试。');
}

// Stream each ZIP entry across the verified shard boundaries. Never materialize a whole ZIP or database.
async function unpack(id, spec, fallback, releaseParts) {
  let src, previous = -1;
  try {
    for (const [key, entry] of Object.entries(spec.files).sort((a,b) => a[1].offset - b[1].offset)) {
      let offset = entry.offset, left = entry.compressed, written = 0;
      const output = await handle(fileName(id,key));
      try {
        await output.truncate(0);
        const decoder = entry.method === 8 ? fallback : null;
        let stream = new ReadableStream({
          async pull(controller) {
            if (!left) return controller.close();
            const n = Math.floor(offset/spec.stride);
            if (n !== previous) {
              await src?.close();
              if (releaseParts && previous >= 0) await remove(part(id,previous));
              src = await handle(part(id,n));
              previous = n;
            }
            const at = offset % spec.stride;
            const buf = new Uint8Array(Math.min(decoder ? 65536 : 256*1024, left, spec.stride-at));
            if (src.read(buf,{at}) !== buf.length) throw new Error('读取分片失败。');
            controller.enqueue(buf);
            left -= buf.length;
            offset += buf.length;
          }
        });
        const append = value => {
          if (written + value.length > entry.size) throw new Error('资源格式有误。');
          write(output,value,written);
          written += value.length;
        };
        if (entry.method === 8 && !decoder) stream = stream.pipeThrough(new DecompressionStream('deflate-raw'));
        const reader = stream.getReader();
        let ended = false;
        const input = decoder?._zipOpen();
        if (decoder && !input) throw new Error('无法初始化解压模块，请重新打开页面。');
        try {
          if (decoder) decoder.writeZip = append;
          for (;;) {
            const {done,value} = await reader.read();
            if (done) break;
            if (!decoder) { append(value); continue; }
            if (ended) throw new Error('资源格式有误。');
            decoder.HEAPU8.set(value,input);
            const result = decoder._zipPush(value.length);
            if (result < 0) throw new Error('资源格式有误。');
            ended = result === 1;
          }
        } finally {
          if (decoder) { decoder._zipClose(); delete decoder.writeZip; }
        }
        if ((decoder && !ended) || written !== entry.size) throw new Error('解压不完整，请重试。');
        await output.flush();
      } finally { await output.close(); }
    }
  } finally { await src?.close(); }
  const ok = await handle(id+'.ok');
  try { write(ok,new Uint8Array([1]),0); await ok.flush(); } finally { await ok.close(); }
  for (let n=0; n<spec.parts.length; n++) await remove(part(id,n));
}

async function clearOutput(id, spec) {
  await remove(id+'.ok');
  for (const key of Object.keys(spec.files)) await remove(fileName(id,key));
}

async function manage({id, action, mirror}) {
  if (!['base','police'].includes(id) || abort) return;
  const spec = (await catalog)[id];
  abort = new AbortController();
  try {
    if (action !== 'remove' && action !== 'download') return;
    const state = await status(id);
    if (action === 'download' && state.ready) return;
    // A previous interrupted extraction can leave large, unusable output files.
    // Keep the original parts for resume, and never touch the other library.
    await clearOutput(id,spec);
    if (action === 'remove') {
      for (let n=0; n<spec.parts.length; n++) await remove(part(id,n));
    } else {
      const decoder = await fallbackDecoder();
      const estimate = await navigator.storage.estimate?.().catch(() => undefined);
      const releaseParts = shouldReleaseParts(spec,state.bytes,estimate);
      await download(id,spec,mirror,abort.signal);
      if (abort.signal.aborted) return;
      send('progress',{phase:'安装中',bytes:spec.size});
      try {
        await unpack(id,spec,decoder,releaseParts);
      } catch (error) {
        // A browser may overestimate quota. The first pass still has all verified parts.
        if (releaseParts || error.name !== 'QuotaExceededError') throw error;
        await clearOutput(id,spec);
        await unpack(id,spec,decoder,true);
      }
    }
  } catch (error) {
    if (!abort.signal.aborted) throw error;
  } finally { abort = null; }
}

async function report(error = '') {
  send('state',{state:{base:await status('base'),police:await status('police'),active:'',phase:'',error}});
}

async function start(sampleRate) {
  rate = sampleRate;
  if (!(await status('base')).ready) throw new Error('请先安装基础字幕库。');
  hasPolice = (await status('police')).ready;
  importScripts('engine.js');
  engine = await loadEngine();
  const fs = engine.FS;
  for (const name of libraries) fs.mkdir('/'+name);
  // MEMFS supplies POSIX stat and seek. Reads go directly to the requested slice in OPFS.
  for (const id of hasPolice ? ['base','police'] : ['base']) {
    for (const key of Object.keys((await catalog)[id].files)) {
      if (key.endsWith('.json')) continue;
      const access = await handle(fileName(id,key));
      const path = (id === 'base' ? '/' : '/police/') + key;
      const node = fs.create(path);
      node.usedBytes = await access.getSize();
      node.stream_ops = {...node.stream_ops, read(stream, buffer, offset, len, at) {
        return access.read(buffer.subarray(offset, offset+len),{at});
      }};
    }
  }
  fs.writeFile('/npc/conversations.bin',new Uint8Array(await (await fetch('conversations.bin')).arrayBuffer()));
  const result = engine._init(rate,hasPolice ? 1 : 0);
  if (result) throw new Error('识别库启动失败（'+result+'）。');
  send('ready',{police:hasPolice,heap:engine.HEAPU8.length});
}

function syncSong(now, id) {
  if (song?.id !== id) {
    const text = engine._lyrics();
    if (!text) throw new Error('读取歌词失败，请重新启动收音。');
    const [title,duration,lines] = JSON.parse(engine.UTF8ToString(text));
    song = {id,title:title || '歌曲',duration,lines};
  }
  // The native tracker can coast for 12 seconds while returning a frozen position.
  // Only a fresh match can renew the anchor used to advance the lyrics.
  const pos = engine._position();
  if (pos !== song.pos) {
    song.pos = pos;
    song.at = now;
  }
}

function speech(index) {
  const host = index === 1;
  if (!(host ? engine._hostCue() : engine._cue())) return;
  const col = n => engine.UTF8ToString(host ? engine._hostColumn(n) : engine._column(n));
  return {zh:col(0),en:col(1),source:col(2) || names[host ? 0 : index]};
}

function displaySong(now) {
  const elapsed = now - song.at;
  const pos = song.pos + elapsed;
  const fresh = elapsed <= (maxMode ? 2.5 : 1.2) && pos < song.duration;
  const nextLine = song.lines.findIndex(line => line[0] > pos);
  const line = song.lines[(nextLine < 0 ? song.lines.length : nextLine) - 1];
  // Bridge short gaps, but never keep a line over the next one's start.
  const visible = fresh && line && pos < line[1] + .8;
  const key = visible ? line : fresh;
  const voice = now - song.voiceAt < .45 ? song.voice : undefined;
  if (song.last === key && song.lastVoice === voice) return;
  song.last = key;
  song.lastVoice = voice;
  const prefix = maxMode ? 'MAX · ' : '';
  if (!visible && voice) {
    send('subtitle',{state:{listening:true,locked:true,level,status:prefix+'已锁定',...voice}});
    return;
  }
  send('subtitle',{state:{listening:true,locked:fresh,level,
    status:prefix + (!fresh ? '重新匹配中' : visible ? '已识别歌曲' : song.title),
    voice,
    source:song.title, cueStart:visible ? line[0] : undefined,
    zh:visible ? line[2] : '', en:visible ? line[3] : ''}});
}

function feed(block) {
  if (!engine || !block?.length) return;
  for (let i=0; i<block.length; i+=16384) {
    const window = block.subarray(i,i+16384);
    engine.HEAPF32.set(window,engine._samples()/4);
    engine._push(window.length);
    clock += window.length;
    const now = clock/rate;
    if (clock < next) {
      if (song) displaySong(now);
      continue;
    }
    const before = performance.now();
    level = engine._step(now);
    // Leave headroom on slower devices so fingerprint work cannot queue up behind live audio.
    const cost = (performance.now()-before)/1000;
    next = clock + rate*Math.max(maxMode ? .15 : .3, cost*1.4);
    const index = engine._locked();
    const id = engine._songId();
    if (id) syncSong(now,id);
    const spoken = index >= 0 ? speech(index) : undefined;
    if (id || (index === 0 && song && now-song.at <= (maxMode ? 2.5 : 1.2))) {
      if (spoken) {
        if (spoken.zh !== song.voice?.zh || spoken.en !== song.voice?.en) song.voice = spoken;
        song.voiceAt = now;
      }
      displaySong(now);
      continue;
    }
    if (index < 0 && song && level > -70 && now-song.at < .5) {
      displaySong(now);
      continue;
    }
    song = undefined;
    const locked = index >= 0;
    const source = locked ? (spoken?.source || names[index]) :
      selectedNames || names.slice(0,hasPolice ? 4 : 3).join(' · ');
    send('subtitle',{state:{listening:true, status:(maxMode ? 'MAX · ' : '')+(locked?'已锁定':'正在收音'), locked, level, source,
                            zh:locked ? spoken?.zh || '' : '等待游戏声音', en:spoken?.en || ''}});
  }
}

self.onmessage = async ({data}) => {
  try {
    if (!folder) throw new Error('请使用支持离线存储的新版 Safari 和 HTTPS 地址。');
    if (data.action === 'audio') return feed(data.block);
    if (data.action === 'scope') {
      if (!Array.isArray(data.scope) || data.scope.some(id => !libraries.includes(id))) throw new Error('未知的识别来源。');
      if (data.scope.includes('police') && !hasPolice) throw new Error('请先安装警用电台字幕库。');
      const indices = data.scope.map(id => libraries.indexOf(id));
      const mask = indices.reduce((bits, i) => bits | (1 << i), 0);
      engine._selectLibraries(mask || (hasPolice ? 15 : 7));
      selectedNames = indices.map(i => names[i]).join(' · ');
      revision = data.revision;
      song = undefined;
      next = clock;
      return;
    }
    if (data.action === 'start' || data.action === 'mode') {
      maxMode = data.max !== false;
      next = clock;
      if (song) song.last = undefined;
      if (data.action === 'start') await start(data.rate);
      return;
    }
    if (data.action === 'pause') return abort?.abort();
    if (abort) return;
    if (data.action !== 'status') await manage(data);
    await report();
  } catch (e) {
    const error = e.name === 'QuotaExceededError' ? '浏览器无法继续写入，请检查手机剩余空间或网站存储限额。请保留本站数据。' : e.message;
    if (['start','audio','scope'].includes(data.action)) return send('failure',{error});
    try { await report(error); } catch { send('failure',{error}); }
  }
};
