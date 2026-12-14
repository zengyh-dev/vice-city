window.bundledCues = [{"start": 0.125, "end": 1.981, "zh": "\u6e2f\u6e7e\u7535\u53f0\uff0c\u665a\u4e0a\u597d\u3002", "en": "Good evening from Harbor Radio."}, {"start": 2.147, "end": 4.808, "zh": "\u706f\u5854\u65c1\u7684\u5496\u5561\u9986\u8fd8\u4eae\u7740\u706f\u3002", "en": "The little cafe by the lighthouse is still open."}, {"start": 4.974, "end": 7.593, "zh": "\u6700\u540e\u4e00\u73ed\u6e21\u8f6e\u5c06\u5728\u5348\u591c\u79bb\u5cb8\u3002", "en": "The last ferry will leave the harbor at midnight."}, {"start": 7.76, "end": 10.168, "zh": "\u6cbf\u7740\u706f\u5149\u56de\u5bb6\uff0c\u665a\u5b89\u3002", "en": "Follow the lights home. Good night."}];
const get = (id) => document.getElementById(id);
const home = get('home');
const reader = get('reader');
const caption = get('caption');
const hostCaption = get('host-caption');
const sourceLabel = get('source-label');
const primary = get('caption-primary');
const secondary = get('caption-secondary');
const sample = get('sample-audio');
const controls = get('reader-controls');
const historyPanel = get('history');
const historyList = get('history-list');
const historyButton = get('open-history');
const settings = get('settings');
const scopes = get('scopes');
const scopeButton = get('scope-button');
const scopeOptions = Array.from(scopes.querySelectorAll('button[data-short]'));
const allSources = scopes.querySelector('[value="all"]');
const sizeInput = get('caption-size');
const languageInputs = document.querySelectorAll('[name="caption-language"]');
const sceneInputs = document.querySelectorAll('[name="caption-scene"]');
const opacityInput = get('scene-opacity');
const storageKey = 'vice-city-subtitles.settings';
const nativePort = window.ViceSubtitles || window.webkit?.messageHandlers?.ViceSubtitles;
const packsDialog = get('packs');
const mirrorInput = get('mirror-url');
let packState;
let confirmRemoval;

let session;
let controlsTimer;
let cues = [];
let sampleCueRequest;
let activeCue = -1;
let mic;
const preferences = { size: 100, language: 'bilingual', scene: 'city', opacity: 25, scope: [] };

try {
  const saved = JSON.parse(localStorage.getItem(storageKey));
  if (saved?.size >= Number(sizeInput.min) && saved.size <= Number(sizeInput.max)) preferences.size = Number(saved.size);
  if (saved?.language === 'zh') preferences.language = 'zh';
  if (window.ViceSubtitles && Array.isArray(saved?.scope)) {
    preferences.scope = scopeOptions.filter(option => saved.scope.includes(option.value)).map(option => option.value);
  }
  if (Array.from(sceneInputs).some(input => input.value === saved?.scene)) preferences.scene = saved.scene;
  if (Number.isInteger(saved?.opacity) && saved.opacity >= 0 && saved.opacity <= 100) preferences.opacity = saved.opacity;
} catch {
  // Settings still work for this visit when browser storage is unavailable.
}

function applyPreferences() {
  const selected = scopeOptions.filter(option => preferences.scope.includes(option.value));
  scopeButton.querySelector('span').textContent = selected.length === 2
    ? selected.map(option => option.dataset.short).join(' + ')
    : selected.length > 2 ? `已选 ${selected.length} 类` : (selected[0] || allSources).textContent;
  for (const input of languageInputs) input.checked = input.value === preferences.language;
  for (const input of sceneInputs) input.checked = input.value === preferences.scene;
  opacityInput.disabled = preferences.scene === 'black';
  opacityInput.value = opacityInput.disabled ? 0 : preferences.opacity;
  get('opacity-value').textContent = opacityInput.value + '%';
  for (const target of [reader, get('size-preview')]) {
    target.dataset.scene = preferences.scene;
    target.style.setProperty('--scene-opacity', opacityInput.value / 100);
  }
  get('size-preview').querySelector('small').hidden = preferences.language === 'zh';
  sizeInput.value = preferences.size;
  get('size-value').textContent = `${preferences.size}%`;
  reader.dataset.language = preferences.language;
  secondary.hidden = preferences.language === 'zh';
  reader.style.setProperty('--caption-size', preferences.size / 100);
  settings.style.setProperty('--caption-size', preferences.size / 100);
}

function savePreferences() {
  applyPreferences();
  try {
    localStorage.setItem(storageKey, JSON.stringify(preferences));
  } catch {
    // The current page can still use the selected settings.
  }
}

function setStatus(message, tone = 'pink') {
  const status = get('reader-status');
  status.textContent = message;
  status.dataset.tone = tone;
}

function showStandby(title, note = '', retry = false) {
  hostCaption.hidden = true;
  caption.hidden = true;
  sourceLabel.hidden = true;
  get('standby-title').textContent = title;
  get('standby-note').textContent = note;
  get('retry-mic').hidden = !retry;
  get('standby').hidden = false;
}

function setHistory(open) {
  historyPanel.hidden = !open;
  historyButton.setAttribute('aria-expanded', String(open));
}

function showControls() {
  if (!session) return;
  clearTimeout(controlsTimer);
  controls.classList.add('is-visible');
  if (!historyPanel.hidden || settings.open || (session.mode === 'demo' && sample.paused)) return;
  controlsTimer = setTimeout(() => controls.classList.remove('is-visible'), 4300);
}

function openReader(mode, opener) {
  const current = { mode, opener };
  session = current;
  reader.dataset.mode = mode;
  home.hidden = true;
  reader.hidden = false;
  get('sample-toggle').hidden = mode !== 'demo';
  scopeButton.hidden = mode !== 'native' || !window.ViceSubtitles;
  get('input-meter').hidden = true;
  get('mic-level').value = 0;
  setHistory(false);
  historyList.replaceChildren();
  get('history-empty').hidden = false;
  activeCue = -1;
  window.scrollTo(0, 0);
  get('back-home').focus({ preventScroll: true });
  showControls();
  return current;
}

function releaseMic(input) {
  if (!input) return;
  cancelAnimationFrame(input.frame);
  for (const track of input.stream?.getTracks() ?? []) track.stop();
  input.source?.disconnect();
  if (input.context.state !== 'closed') input.context.close().catch(() => {});
  if (mic === input) mic = undefined;
}

function closeReader() {
  if (scopes.open) scopes.close();
  const opener = session?.opener;
  if (session?.mode === 'native') sendNative('stop');
  session = undefined;
  sample.pause();
  releaseMic(mic);
  clearTimeout(controlsTimer);
  reader.hidden = true;
  home.hidden = false;
  opener?.focus({ preventScroll: true });
}

function loadSampleCues() {
  if (window.bundledCues) return Promise.resolve(window.bundledCues);
  sampleCueRequest ??= fetch('sample-audio/harbor.tsv').then(async (response) => {
    if (!response.ok) throw new Error('Subtitle sample unavailable');
    const data = (await response.text()).trim().split(/\r?\n/).map((line) => {
      const [start, end, zh, en] = line.split('\t');
      return { start: Number(start) / 1000, end: Number(end) / 1000, zh, en };
    });
    if (!data.length || data.some(({ start, end, zh, en }) => !Number.isFinite(start) || !(end > start) || !zh || !en)) {
      throw new Error('Invalid subtitle sample');
    }
    return data;
  }).catch((error) => {
    sampleCueRequest = undefined;
    throw error;
  });
  return sampleCueRequest;
}

function addHistoryCue(index, cue) {
  const item = document.createElement('li');
  const time = document.createElement('span');
  const zh = document.createElement('p');
  const en = document.createElement('p');
  const seconds = Math.floor(cue.start);
  time.className = 'history-time';
  time.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  zh.className = 'history-zh';
  zh.textContent = cue.zh;
  en.className = 'history-en';
  en.lang = 'en';
  en.textContent = cue.en;
  item.dataset.cue = index;
  item.append(time, zh, en);
  historyList.append(item);
  get('history-empty').hidden = true;
  return item;
}

function updateSampleCaption() {
  if (session?.mode !== 'demo') return;
  let index = -1;
  for (const cue of cues) {
    if (cue.start > sample.currentTime) break;
    index++;
  }
  if (index === activeCue || index < 0) return;

  const cue = cues[index];
  activeCue = index;
  primary.textContent = cue.zh;
  secondary.textContent = cue.en;
  sourceLabel.textContent = '港湾电台';
  sourceLabel.hidden = false;
  caption.hidden = false;
  get('standby').hidden = true;
  historyList.querySelector('[aria-current]')?.removeAttribute('aria-current');
  const item = historyList.querySelector(`[data-cue="${index}"]`) ?? addHistoryCue(index, cue);
  item.setAttribute('aria-current', 'true');
}

function updatePlayback() {
  if (session?.mode !== 'demo') return;
  const label = sample.ended ? '重播' : sample.paused ? '播放' : '暂停';
  const icon = sample.ended ? 'replay' : sample.paused ? 'play' : 'pause';
  get('playback-icon').setAttribute('href', `#icon-${icon}`);
  get('playback-label').textContent = label;
  get('sample-toggle').setAttribute('aria-label', `${label}示例`);
  setStatus(sample.ended ? '示例已播完' : '字幕示例');
  showControls();
}

async function playSample(current) {
  try {
    const [loadedCues] = await Promise.all([loadSampleCues(), sample.play()]);
    if (session !== current) return;
    cues = loadedCues;
    updateSampleCaption();
  } catch {
    if (session !== current) return;
    sample.pause();
    setStatus('示例加载失败', 'muted');
    showStandby('示例暂时无法播放', '轻点下方的播放按钮重试。');
    showControls();
  }
}

function startSample() {
  const current = openReader('demo', get('start-demo'));
  sample.currentTime = 0;
  setStatus('字幕示例');
  showStandby('准备播放示例');
  updatePlayback();
  void playSample(current);
}

async function startMic() {
  if (nativePort) {
    if (!canListen(packState)) {
      if (!packsDialog.open) packsDialog.showModal();
      sendNative('status');
      return;
    }
    if (packsDialog.open) packsDialog.close();
    const police = scopes.querySelector('[value="police"]');
    police.disabled = !packState.police.ready || packState.active === 'police';
    if (police.disabled && preferences.scope.includes('police')) {
      preferences.scope = preferences.scope.filter(id => id !== 'police');
      savePreferences();
    }
    session = openReader('native', get('start-listening'));
    session.startedAt = performance.now();
    setStatus('准备收音');
    showStandby('正在加载字幕库');
    sendNative('start');
    return;
  }
  const current = openReader('mic', get('start-listening'));
  setStatus('连接麦克风', 'muted');
  showStandby('正在连接麦克风', '请允许浏览器使用麦克风。');
  const AudioContext = window.AudioContext ?? window.webkitAudioContext;
  const mediaDevices = navigator.mediaDevices;
  if (!mediaDevices?.getUserMedia || !AudioContext) {
    setStatus('无法收音', 'muted');
    showStandby('此页面无法使用麦克风', '请从支持麦克风的浏览器通过 HTTPS 或 localhost 打开。');
    return;
  }

  let input;
  try {
    input = { context: new AudioContext() };
    mic = input;
    void input.context.resume().catch(() => {});
    const stream = await mediaDevices.getUserMedia({ audio: true });
    input.stream = stream;
    if (session !== current) {
      releaseMic(input);
      return;
    }
    const analyser = input.context.createAnalyser();
    input.source = input.context.createMediaStreamSource(stream);
    input.source.connect(analyser);
    const waveform = new Float32Array(analyser.fftSize);
    const meter = get('mic-level');
    const readLevel = () => {
      analyser.getFloatTimeDomainData(waveform);
      let energy = 0;
      for (const value of waveform) energy += value * value;
      meter.value = Math.min(1, Math.sqrt(energy / waveform.length) * 7);
      input.frame = requestAnimationFrame(readLevel);
    };
    readLevel();
    setStatus('正在收音');
    showStandby('正在收音', '当前预览只显示麦克风音量。');
    get('input-meter').hidden = false;
  } catch (error) {
    releaseMic(input);
    if (session !== current) return;
    const denied = error.name === 'NotAllowedError';
    setStatus('收音未开启', 'muted');
    showStandby(denied ? '麦克风权限未开启' : '无法开启麦克风',
      denied ? '请在浏览器的网站设置中允许麦克风，再重试。' : '请确认设备上有可用的麦克风。', true);
  }
}

get('start-demo').addEventListener('click', startSample);
get('start-listening').addEventListener('click', startMic);
get('retry-mic').addEventListener('click', startMic);
get('back-home').addEventListener('click', closeReader);
scopeButton.addEventListener('click', () => {
  allSources.setAttribute('aria-pressed', String(!preferences.scope.length));
  for (const option of scopeOptions) option.setAttribute('aria-pressed', String(preferences.scope.includes(option.value)));
  scopes.showModal();
  scopes.querySelector('[aria-pressed="true"]').focus();
});
const chosenSources = () => scopeOptions.filter(option => option.getAttribute('aria-pressed') === 'true');
scopes.addEventListener('click', event => {
  if (event.target === scopes) return scopes.close();
  const option = event.target.closest('button[value]');
  if (!option || option.disabled) return;
  if (option === allSources) {
    for (const item of scopeOptions) item.setAttribute('aria-pressed', 'false');
  } else {
    option.setAttribute('aria-pressed', String(option.getAttribute('aria-pressed') !== 'true'));
  }
  allSources.setAttribute('aria-pressed', String(!chosenSources().length));
});
get('scope-done').addEventListener('click', () => {
  scopes.close();
  const selected = chosenSources().map(option => option.value);
  if (selected.length === scopeOptions.length) selected.length = 0;
  if (session?.mode !== 'native' || selected.join() === preferences.scope.join()) return;
  preferences.scope = selected;
  savePreferences();
  session.hasMatch = false;
  session.lastCue = session.lastLyric = undefined;
  historyList.querySelector('[aria-current]')?.removeAttribute('aria-current');
  setStatus('切换中', 'muted');
  showStandby('等待游戏声音', scopeButton.textContent.trim());
  sendNative('scope');
});
get('reader-stage').addEventListener('click', showControls);
reader.addEventListener('keydown', showControls);
get('sample-toggle').addEventListener('click', () => {
  if (!sample.paused) sample.pause();
  else if (sample.ended) startSample();
  else void playSample(session);
});
for (const event of ['play', 'pause', 'ended']) sample.addEventListener(event, updatePlayback);
sample.addEventListener('timeupdate', updateSampleCaption);
historyButton.addEventListener('click', () => {
  setHistory(historyPanel.hidden);
  if (!historyPanel.hidden) get('close-history').focus();
  showControls();
});
get('close-history').addEventListener('click', () => {
  setHistory(false);
  showControls();
  historyButton.focus();
});

for (const button of document.querySelectorAll('[data-settings]')) {
  button.addEventListener('click', () => {
    settings.showModal();
    showControls();
  });
}
settings.addEventListener('close', showControls);
for (const input of languageInputs) {
  input.addEventListener('change', () => {
    preferences.language = input.value;
    savePreferences();
  });
}
for (const input of sceneInputs) {
  input.addEventListener('change', () => {
    preferences.scene = input.value;
    savePreferences();
  });
}
opacityInput.addEventListener('input', () => {
  preferences.opacity = Number(opacityInput.value);
  savePreferences();
});
sizeInput.addEventListener('input', () => {
  preferences.size = Number(sizeInput.value);
  savePreferences();
});
function sendNative(action, id) {
  nativePort.postMessage(JSON.stringify({ action, id, scope: preferences.scope, mirror: mirrorInput.value.trim() }));
}

function formatBytes(bytes) {
  return bytes >= 1e9 ? (bytes / 1e9).toFixed(2) + ' GB' : Math.round(bytes / 1e6) + ' MB';
}

function canListen(state) {
  return state?.base.ready && state.active !== 'base' && (!state.bundled || state.police.ready);
}

window.renderPackState = state => {
  packState = state;
  const ready = canListen(state);
  get('pack-note').textContent = state.bundled
    ? (ready ? '全部字幕库已就绪，可以离线收音。' : '字幕库已内置，首次解压请保持应用开启。')
    : (ready ? '已下载的字幕库可以离线使用。' : '首次收音请先下载基础库。');
  get('packs-start').hidden = !ready;
  get('transfer-error').textContent = state.error;
  get('transfer-error').hidden = !state.error;
  mirrorInput.disabled = Boolean(state.active);
  mirrorInput.closest('.mirror').hidden = Boolean(state.bundled);
  let summary = ready ? (state.police.ready ? '全部就绪' : '基础库就绪') : '待下载';
  if (state.bundled && !ready) summary = state.error ? '解压失败' : '准备中';
  for (const button of document.querySelectorAll('[data-pack]')) {
    const id = button.dataset.pack;
    const pack = state[id];
    const current = state.active === id;
    const row = button.closest('.pack');
    const progress = row.querySelector('progress');
    progress.hidden = pack.ready || (!current && !pack.bytes);
    progress.value = pack.bytes / pack.size;
    let label = state.bundled ? '已内置' : formatBytes(pack.size) + (id === 'police' ? ' · 可选' : '');
    if (pack.ready) label = '已安装';
    else if (current || pack.bytes) {
      const phase = current ? state.phase : '已暂停';
      label = phase + ' · ' + formatBytes(pack.bytes) + ' / ' + formatBytes(pack.size);
      if (current) summary = phase + ' ' + Math.floor(progress.value * 100) + '%';
    }
    row.querySelector('small').textContent = label;
    if (state.bundled) {
      button.hidden = !state.error || pack.ready || (id === 'police' && !state.base.ready);
      button.textContent = '重新解压';
      continue;
    }
    button.disabled = Boolean(state.active) && (!current || state.phase !== '下载中');
    if (current) button.textContent = state.phase === '下载中' ? '暂停' : state.phase;
    else if (pack.ready) button.textContent = confirmRemoval === id ? '确认移除' : '移除';
    else button.textContent = pack.bytes ? '继续' : '下载';
  }
  get('pack-summary').textContent = summary;
};

window.renderGameSubtitle = state => {
  if (session?.mode !== 'native') return;
  setStatus(state.listening ? state.status : '收音已停止', state.locked ? 'pink' : 'muted');
  if (state.locked) session.hasMatch = true;
  get('input-meter').hidden = !state.listening || session.hasMatch;
  get('mic-level').value = Math.max(0, Math.min(1, (state.level + 70) / 65)) || 0;
  if (!state.listening) {
    if (scopes.open) scopes.close();
    scopeButton.hidden = true;
    showStandby('无法收音', state.source, true);
    return;
  }
  // A gap or a lost match updates the receiver status, not the last readable caption.
  if (!state.locked || !(state.zh?.trim() || state.en?.trim())) {
    if (!session.hasMatch && state.zh) showStandby(state.zh, state.source);
    else get('standby').hidden = true;
    return;
  }
  if (state.cueStart == null || state.cueStart !== session.lyricStart || state.source !== sourceLabel.textContent) {
    hostCaption.hidden = true;
  }
  session.lyricStart = state.cueStart;
  get('standby').hidden = true;
  caption.hidden = false;
  sourceLabel.hidden = false;
  sourceLabel.textContent = state.source;
  primary.textContent = state.zh || state.en;
  secondary.textContent = state.zh ? state.en : '';
  if (state.voice?.zh?.trim() || state.voice?.en?.trim()) {
    hostCaption.hidden = false;
    get('host-primary').textContent = state.voice.zh || state.voice.en;
    get('host-secondary').textContent = state.voice.zh ? state.voice.en : '';
    recordLiveCue(state.voice);
  }
  recordLiveCue(state);
};

function recordLiveCue(state) {
  const slot = state.cueStart == null ? 'lastCue' : 'lastLyric';
  const key = JSON.stringify([state.source, state.zh, state.en, state.cueStart]);
  if (session[slot] === key) return;
  session[slot] = key;
  historyList.querySelector('[aria-current]')?.removeAttribute('aria-current');
  const item = addHistoryCue(++activeCue, {
    start: (performance.now() - session.startedAt) / 1000,
    zh: state.zh || state.en, en: state.zh ? state.en : ''
  });
  item.setAttribute('aria-current', 'true');
  if (historyList.children.length > 150) historyList.firstElementChild.remove();
  if (!historyPanel.hidden) historyList.scrollTop = historyList.scrollHeight;
}

window.stopSubtitleSession = () => {
  if (session?.mode === 'native') closeReader();
  sample.pause();
};

window.subtitleBack = () => {
  if (scopes.open) scopes.close();
  else if (settings.open) settings.close();
  else if (packsDialog.open) packsDialog.close();
  else if (!historyPanel.hidden) setHistory(false);
  else if (session) closeReader();
  else return false;
  return true;
};

if (nativePort) {
  try { mirrorInput.value = localStorage.getItem('subtitle-mirror') || ''; } catch {}
  get('manage-packs').hidden = false;
  get('manage-packs').addEventListener('click', () => {
    packsDialog.showModal();
    sendNative('status');
  });
  get('packs-start').addEventListener('click', startMic);
  packsDialog.addEventListener('close', () => { confirmRemoval = null; });
  for (const button of document.querySelectorAll('[data-pack]')) {
    button.addEventListener('click', () => {
      if (!packState) return;
      const id = button.dataset.pack;
      if (packState.active === id) {
        sendNative('pause', id);
        return;
      }
      if (packState[id].ready && confirmRemoval !== id) {
        confirmRemoval = id;
        window.renderPackState(packState);
        return;
      }
      confirmRemoval = null;
      try { localStorage.setItem('subtitle-mirror', mirrorInput.value.trim()); } catch {}
      sendNative(packState[id].ready ? 'remove' : 'download', id);
    });
  }
  sendNative('status');
}

applyPreferences();
