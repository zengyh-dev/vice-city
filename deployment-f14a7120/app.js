(() => {
  let packs = {active:'',base:{size:147961270,bytes:0},police:{size:2011477971,bytes:0}};
  let capture, offlineError = '';
  const maxMode = document.getElementById('max-mode');
  const maxKey = 'vice-city-subtitles.max';
  try { maxMode.checked = localStorage.getItem(maxKey) !== '0'; } catch {}
  maxMode.parentElement.hidden = false;
  maxMode.addEventListener('change', () => {
    try { localStorage.setItem(maxKey, maxMode.checked ? '1' : '0'); } catch {}
    capture?.worker?.postMessage({action:'mode',max:maxMode.checked});
  });
  const manager = new Worker('worker.js');
  const render = () => window.renderPackState?.({...packs,error:packs.error || offlineError});
  function stop() {
    const mic = capture;
    capture = null;
    if (!mic) return;
    mic.stream?.getTracks().forEach(track => track.stop());
    mic.source?.disconnect();
    mic.node?.disconnect();
    mic.worker?.terminate();
    mic.ctx?.close().catch(() => {});
  }
  function fail(message) {
    stop();
    window.renderGameSubtitle({listening:false,source:message});
  }
  async function start(scope) {
    stop();
    const mic = capture = {scope,revision:0};
    try {
      mic.ctx = new AudioContext();
      const active = mic.ctx.resume();
      const stream = await navigator.mediaDevices.getUserMedia({audio:{
        echoCancellation:false,noiseSuppression:false,autoGainControl:false
      }});
      if (capture !== mic) { stream.getTracks().forEach(t => t.stop()); return; }
      mic.stream = stream;
      await active;
      await mic.ctx.audioWorklet.addModule('mic.js');
      if (capture !== mic) return;
      mic.node = new AudioWorkletNode(mic.ctx,'vice-mic',{processorOptions:{blockSize:2048}});
      mic.source = mic.ctx.createMediaStreamSource(stream);
      mic.worker = new Worker('worker.js');
      mic.worker.onerror = () => fail('无法启动识别引擎，请重新打开页面。');
      mic.worker.onmessage = ({data}) => {
        if (capture !== mic) return;
        if (data.type === 'ready') {
          mic.ready = true;
          if (mic.scope.length || mic.revision) mic.worker.postMessage({action:'scope',scope:mic.scope,revision:mic.revision});
          mic.node.port.onmessage = ({data:block}) => mic.worker.postMessage({action:'audio',block},[block.buffer]);
          mic.source.connect(mic.node).connect(mic.ctx.destination);
        } else if (data.type === 'subtitle' && data.revision === mic.revision) window.renderGameSubtitle(data.state);
        else if (data.type === 'failure') fail(data.error);
      };
      mic.worker.postMessage({action:'start',rate:mic.ctx.sampleRate,max:maxMode.checked});
      stream.getAudioTracks()[0].onended = () => { if (capture === mic) fail('收音已中断，请重新开始。'); };
    } catch (e) {
      if (capture === mic) fail(e.name === 'NotAllowedError' ? '请允许 Safari 使用麦克风。' : '无法收音，请检查浏览器支持和麦克风。');
    }
  }
  manager.onmessage = ({data}) => {
    if (data.type === 'progress') {
      if (!packs.active) return;
      packs[packs.active].bytes = data.bytes;
      packs.phase = data.phase;
    } else if (data.type === 'state') packs = data.state;
    else if (data.type === 'failure') { packs.active = ''; packs.error = data.error; }
    render();
  };
  manager.onerror = () => { packs.active=''; packs.error='离线字幕库启动失败，请重新打开。'; render(); };
  window.ViceSubtitles = { build:'bc4e769a1629680b', postMessage(message) {
    const command = JSON.parse(message);
    if (command.action === 'start') return start(command.scope || []);
    if (command.action === 'scope') {
      if (!capture) return;
      capture.scope = command.scope;
      capture.revision++;
      if (capture.ready) capture.worker.postMessage({action:'scope',scope:capture.scope,revision:capture.revision});
      return;
    }
    if (command.action === 'stop') return stop();
    if (command.action === 'status' && packs.active) return render();
    if (['download','remove'].includes(command.action)) {
      if (packs.active || capture) return;
      if (command.action === 'download') navigator.storage?.persist?.().catch(() => {});
      packs.active = command.id;
      packs.phase = command.action === 'download' ? '下载中' : '清理中';
      packs.error = '';
      render();
    }
    manager.postMessage(command);
  }};
  const unavailable = () => { offlineError = '离线启动尚未就绪，请联网后刷新。'; render(); };
  if (navigator.serviceWorker) navigator.serviceWorker.register('sw.js',{updateViaCache:'none'}).catch(unavailable);
  else unavailable();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && capture) { stop(); window.stopSubtitleSession?.(); }
  });
  window.addEventListener('pagehide', stop);
})();
