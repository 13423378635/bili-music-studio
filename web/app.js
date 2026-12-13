/* BiliMusic Studio 前端：搜索 / 批量下载 / 播放器 / 同步歌词 / 音频可视化 */
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const S = {
  results: [], picked: new Set(), lib: [], libFilter: 'all', cur: null,
  lyrics: [], lyricIdx: -1, shuffle: false, loop: false,
  showingVideo: false, ctx: null, analyser: null, freq: null, doneCount: 0
};
const audioEl = $('#audioEl'), videoEl = $('#videoEl');

async function api(path, body) {
  const opt = body === undefined ? {} : {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)
  };
  const r = await fetch(path, opt);
  return r.json();
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function fmt(s) {
  s = Math.max(0, Math.floor(s || 0));
  const m = Math.floor(s / 60), q = s % 60;
  return m >= 60 ? `${Math.floor(m/60)}:${String(m%60).padStart(2,'0')}:${String(q).padStart(2,'0')}` : `${m}:${String(q).padStart(2,'0')}`;
}
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}
function loading(on, text) {
  $('#loading').hidden = !on;
  if (text) $('#loadingText').textContent = text;
}

/* ------------------------- 导航 ------------------------- */
$$('.tab').forEach(b => b.onclick = () => {
  $$('.tab').forEach(x => x.classList.remove('active'));
  $$('.page').forEach(x => x.classList.remove('active'));
  b.classList.add('active');
  $('#tab-' + b.dataset.tab).classList.add('active');
  if (b.dataset.tab === 'player') { refreshLib(); drawCover(); }
});
function go(tab) { $(`.tab[data-tab="${tab}"]`)?.click(); }

/* ------------------------- 发现 / 解析 ------------------------- */
const CHIPS = ['周杰伦 无损音质', '纯音乐 治愈', '古风 翻唱', '动态歌词 合集', '钢琴 轻音乐', 'Lo-Fi 学习', '粤语 金曲', '国风 音乐'];
$('#chips').innerHTML = CHIPS.map(c => `<button class="chip">${esc(c)}</button>`).join('');
$$('.chip').forEach(c => c.onclick = () => { $('#searchInput').value = c.textContent; doResolve(); });

async function doResolve() {
  const target = $('#searchInput').value.trim();
  if (!target) { toast('先输入关键词或粘贴 B 站链接'); return; }
  loading(true, '正在解析，合集 / UP 主列表会慢一点…');
  try {
    const d = await api('/api/resolve', { target });
    S.results = d.items || []; S.picked.clear();
    renderResults();
    if (!S.results.length) toast('没找到内容，换个关键词或检查链接');
    else toast(`找到 ${S.results.length} 条内容`);
    $('#resultInfo').textContent = `共 ${S.results.length} 条 · 已选 0 条`;
  } catch (e) { toast('解析失败：' + e.message); }
  finally { loading(false); }
}
$('#searchBtn').onclick = doResolve;
$('#searchInput').addEventListener('keydown', e => { if (e.key === 'Enter') doResolve(); });

function renderResults() {
  const box = $('#results');
  $('#emptyHint').style.display = S.results.length ? 'none' : '';
  box.innerHTML = S.results.map((it, i) => {
    const cover = it.cover ? `<img loading="lazy" src="/api/proxycover?u=${encodeURIComponent(it.cover)}" onerror="this.style.display='none';this.parentNode.querySelector('.fallback').style.display='grid'">` : '';
    return `<div class="vcard ${S.picked.has(i) ? 'picked' : ''}" data-i="${i}">
      <div class="thumb" data-act="pick" data-i="${i}">
        ${cover}<div class="fallback" style="display:${it.cover?'none':'grid'}">♫</div>
        <span class="dur">${esc(it.duration_text || '--:--')}</span>
        <span class="pick">${S.picked.has(i) ? '✓' : ''}</span>
      </div>
      <div class="vbody">
        <div class="vtitle" title="${esc(it.title)}">${esc(it.title)}</div>
        <div class="vmeta"><b>UP ${esc(it.author || '未知')}</b><span>${esc(it.bvid || (it.page ? 'P' + it.page : '列表'))}</span></div>
        <div class="vbtns">
          <button class="btn" data-act="dl" data-i="${i}" data-k="mp3">↓ MP3</button>
          <button class="btn" data-act="dl" data-i="${i}" data-k="mp4">↓ MP4</button>
          <button class="btn ghost" data-act="dl" data-i="${i}" data-k="visual" title="音频+封面+波形，生成带画面的视频">✦ 配画面</button>
        </div>
      </div></div>`;
  }).join('');
  box.querySelectorAll('[data-act]').forEach(el => el.onclick = e => {
    e.stopPropagation();
    const i = +el.dataset.i;
    if (el.dataset.act === 'pick') togglePick(i);
    else download([S.results[i]], [el.dataset.k]);
  });
}
function togglePick(i) {
  S.picked.has(i) ? S.picked.delete(i) : S.picked.add(i);
  const card = $(`.vcard[data-i="${i}"]`);
  card.classList.toggle('picked', S.picked.has(i));
  card.querySelector('.pick').textContent = S.picked.has(i) ? '✓' : '';
  $('#resultInfo').textContent = `共 ${S.results.length} 条 · 已选 ${S.picked.size} 条`;
}
$('#selectAll').onchange = e => {
  S.picked.clear();
  if (e.target.checked) S.results.forEach((_, i) => S.picked.add(i));
  renderResults();
  $('#resultInfo').textContent = `共 ${S.results.length} 条 · 已选 ${S.picked.size} 条`;
};
$$('[data-bulk]').forEach(b => b.onclick = () => {
  const items = [...S.picked].map(i => S.results[i]);
  if (!items.length) { toast('先勾选要下载的内容'); return; }
  download(items, [b.dataset.bulk]);
});

async function download(items, kinds) {
  if (!items.length) return;
  if (items.length > 8 && !confirm(`确定批量处理 ${items.length} 条内容？建议分批，避免触发 B 站风控。`)) return;
  const d = await api('/api/download', { items, kinds });
  if (d.error) { toast(d.error); return; }
  toast(`已加入 ${d.ids.length} 个任务，去「下载任务」看进度`);
  pollTasks();
  if ($('#cloudAlso')?.checked) cloudSubmit(items, kinds);
}
/* 同一份内容再给云端一份：本机存硬盘 + 固定域名曲库各有一份 */
async function cloudSubmit(items, kinds) {
  const t = items.length === 1 && items[0].bvid
    ? 'https://www.bilibili.com/video/' + items[0].bvid
    : ($('#searchInput').value || '').trim();
  if (!t) { toast('云端任务需要关键词或 BV 号'); return; }
  try {
    const r = await api('/api/cloud-submit', { target: t, kinds });
    toast(r.ok ? '☁️ 已同时提交云端下载，关机也能听' : ('云端失败：' + r.error));
  } catch (e) { toast('云端提交失败：' + e.message); }
}

/* ------------------------- 任务 ------------------------- */
let lastTaskSig = '';
async function pollTasks() {
  try {
    const d = await api('/api/tasks');
    const tasks = d.tasks || [];
    const active = tasks.filter(t => t.status === 'running' || t.status === 'queued').length;
    const done = tasks.filter(t => t.status === 'done').length;
    const badge = $('#taskBadge');
    badge.hidden = !active; badge.textContent = active;
    if (done > S.doneCount) { refreshLib(); toast('有任务完成，已加入曲库 ♫'); }
    S.doneCount = done;
    const sig = tasks.map(t => t.id + t.status + t.progress + t.message).join('|');
    if (sig !== lastTaskSig) { lastTaskSig = sig; renderTasks(tasks); }
  } catch (e) {}
}
function renderTasks(tasks) {
  const box = $('#taskList');
  if (!tasks.length) { box.innerHTML = '<div class="empty">还没有下载任务</div>'; return; }
  box.innerHTML = tasks.slice().reverse().map(t => {
    const label = {mp3:'MP3 音频', mp4:'MP4 视频', visual:'可视化视频', lyrics:'歌词'};
    const names = (t.kinds || []).map(k => label[k] || k).join(' + ');
    const st = {done:'完成', error:'失败', running:'进行中', queued:'排队中'}[t.status] || t.status;
    return `<div class="task"><div class="ti"><b>${esc(t.title || '未命名')}</b>
      <span>${esc(names)} · ${esc(t.message || '')}</span></div>
      <div class="bar"><i style="width:${t.progress || 0}%"></i></div>
      <div class="st ${t.status}">${st} ${t.status === 'running' ? (t.progress||0)+'%' : ''}</div></div>`;
  }).join('');
}
$('#clearDone').onclick = async () => {
  await api('/api/tasks/clear', {});
  S.doneCount = 0; lastTaskSig = ''; pollTasks(); toast('已清除完成的任务记录，文件不受影响');
};
setInterval(pollTasks, 1600);

/* ------------------------- 曲库 / 播放器 ------------------------- */
async function refreshLib() {
  try {
    const d = await api('/api/library');
    S.lib = d.items || []; renderPlaylist();
  } catch (e) {}
}
function filteredLib() {
  const kw = $('#libSearch').value.trim().toLowerCase();
  return S.lib.filter(x => (S.libFilter === 'all' || x.kind === S.libFilter) &&
    (!kw || (x.name + x.author + x.title).toLowerCase().includes(kw)));
}
function renderPlaylist() {
  const list = filteredLib(), box = $('#playlist');
  if (!list.length) { box.innerHTML = '<div class="empty" style="padding:30px 10px;font-size:12px">曲库还是空的<br>去「发现音乐」下载几首吧</div>'; return; }
  box.innerHTML = list.map(x => `<div class="pitem ${S.cur && S.cur.id === x.id ? 'on' : ''}" data-id="${esc(x.id)}">
    ${x.cover ? `<img src="${x.cover}" onerror="this.outerHTML='<div class=ph>♫</div>'">` : '<div class="ph">♫</div>'}
    <div class="txt"><b title="${esc(x.title)}">${esc(x.name)}</b><span>${esc(x.author || 'B 站音乐')} ${x.has_lyrics ? '· ♪' : ''}</span></div>
    <span class="tag ${x.kind === 'mp4' ? 'v' : ''}">${x.kind.toUpperCase()}</span></div>`).join('');
  box.querySelectorAll('.pitem').forEach(el => el.onclick = () => {
    const it = S.lib.find(x => x.id === el.dataset.id);
    if (it) playItem(it);
  });
}
$('#libSearch').oninput = renderPlaylist;
$$('#kindFilter button').forEach(b => b.onclick = () => {
  $$('#kindFilter button').forEach(x => x.classList.remove('on'));
  b.classList.add('on'); S.libFilter = b.dataset.k; renderPlaylist();
});
$('#refreshLib').onclick = () => { refreshLib(); toast('曲库已刷新'); };
$('#openDirBtn').onclick = () => api('/api/open', {});

function ensureAudio() {
  try {
    if (!S.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      S.ctx = new AC(); S.analyser = S.ctx.createAnalyser();
      S.analyser.fftSize = 256; S.freq = new Uint8Array(S.analyser.frequencyBinCount);
      S.ctx.createMediaElementSource(audioEl).connect(S.analyser);
      S.ctx.createMediaElementSource(videoEl).connect(S.analyser);
      S.analyser.connect(S.ctx.destination);
    }
    if (S.ctx.state === 'suspended') S.ctx.resume();
  } catch (e) { console.warn('visualizer init', e); }
}
function mediaEl() { return S.showingVideo ? videoEl : audioEl; }

async function playItem(item) {
  S.cur = item;
  S.showingVideo = item.kind === 'mp4';
  const showV = S.showingVideo;
  videoEl.hidden = !showV;
  $('.cover-wrap').style.display = showV ? 'none' : '';
  $('#stageTag').textContent = showV ? '视频画面' : '音频可视化';
  ensureAudio();
  if (showV) { audioEl.pause(); videoEl.src = item.url; }
  else { videoEl.pause(); videoEl.removeAttribute('src'); audioEl.src = item.url; }
  $('#nowTitle').textContent = item.name;
  $('#nowSub').textContent = `${item.author || '未知'} · ${item.song || ''} ${item.duration ? '· ' + fmt(item.duration) : ''}`;
  drawCover(item.cover);
  $('#toggleVideoBtn').hidden = !(item.kind === 'mp3' && S.lib.some(x => x.kind === 'mp4' && x.name === item.name));
  const b = $('#toggleVideoBtn'); b.textContent = '▣ 看视频'; b.classList.remove('primary');
  $('#playBtn').textContent = '❚❚';
  renderPlaylist(); loadLyrics(item);
  try { await mediaEl().play(); } catch (e) { toast('浏览器拦截了自动播放，再点一次播放键'); }
}

function drawCover(url) {
  const img = $('#cover'), fb = $('#coverFallback');
  if (url) { img.src = url; img.style.display = ''; fb.style.display = 'none'; }
  else { img.removeAttribute('src'); img.style.display = 'none'; fb.style.display = 'grid'; }
}
$('#cover').onerror = () => { $('#cover').style.display = 'none'; $('#coverFallback').style.display = 'grid'; };

$('#playBtn').onclick = async () => {
  if (!S.cur) { toast('先从左侧曲库选一首'); return; }
  const el = mediaEl();
  if (el.paused) { ensureAudio(); await el.play(); $('#playBtn').textContent = '❚❚'; }
  else { el.pause(); $('#playBtn').textContent = '▶'; }
};
function step(dir) {
  const list = filteredLib(); if (!list.length) return;
  let i = list.findIndex(x => x.id === (S.cur || {}).id);
  if (i < 0) i = 0;
  else if (S.shuffle) i = Math.floor(Math.random() * list.length);
  else i = (i + dir + list.length) % list.length;
  playItem(list[i]);
}
$('#prevBtn').onclick = () => step(-1);
$('#nextBtn').onclick = () => step(1);
$('#shuffleBtn').onclick = e => { S.shuffle = !S.shuffle; e.currentTarget.classList.toggle('on', S.shuffle); toast(S.shuffle ? '随机播放' : '顺序播放'); };
$('#loopBtn').onclick = e => { S.loop = !S.loop; e.currentTarget.classList.toggle('on', S.loop); audioEl.loop = videoEl.loop = S.loop; toast(S.loop ? '单曲循环' : '不循环'); };
$('#volume').oninput = e => { const v = +e.target.value / 100; audioEl.volume = videoEl.volume = v; };
audioEl.volume = videoEl.volume = 0.8;
$('#seek').oninput = e => { const el = mediaEl(); if (el.duration) el.currentTime = +e.target.value / 1000 * el.duration; };
[audioEl, videoEl].forEach(el => {
  el.addEventListener('timeupdate', () => {
    if (el !== mediaEl()) return;
    $('#curTime').textContent = fmt(el.currentTime);
    $('#totTime').textContent = fmt(el.duration);
    $('#seek').value = el.duration ? Math.floor(el.currentTime / el.duration * 1000) : 0;
    syncLyrics(el.currentTime);
  });
  el.addEventListener('ended', () => { if (!S.loop && el === mediaEl()) step(1); });
  el.addEventListener('play', () => $('#playBtn').textContent = '❚❚');
  el.addEventListener('pause', () => { if (el === mediaEl()) $('#playBtn').textContent = '▶'; });
});

$('#toggleVideoBtn').onclick = () => {
  if (!S.cur) return;
  S.showingVideo = !S.showingVideo;
  const v = S.showingVideo, el = mediaEl();
  const vid = S.lib.find(x => x.kind === 'mp4' && x.name === S.cur.name);
  const pos = (S.showingVideo ? audioEl.currentTime : videoEl.currentTime) || 0;
  videoEl.hidden = !v;
  $('.cover-wrap').style.display = v ? 'none' : '';
  $('#stageTag').textContent = v ? '视频画面' : '音频可视化';
  if (v && vid) {
    audioEl.pause(); videoEl.src = vid.url; videoEl.currentTime = pos; ensureAudio(); videoEl.play().catch(()=>{});
    $('#toggleVideoBtn').textContent = '♫ 只听音频';
  } else {
    videoEl.pause(); audioEl.src = S.cur.url; audioEl.currentTime = pos; audioEl.play().catch(()=>{});
    $('#toggleVideoBtn').textContent = '▣ 看视频';
  }
};
$('#visualBtn').onclick = () => {
  if (!S.cur) { toast('先选一首歌'); return; }
  download([itemForJob(S.cur)], ['visual']);
  go('tasks');
};
$('#lyricsBtn').onclick = async () => {
  if (!S.cur) return;
  loading(true, '正在找歌词…');
  await api('/api/download', {items:[itemForJob(S.cur)], kinds:['lyrics']});
  loading(false); loadLyrics(S.cur); toast('歌词已更新');
};
function itemForJob(lib) {
  return { title: lib.title || lib.name, bvid: lib.bvid || '', author: lib.author || '',
           cover: lib.cover || '', url: lib.bvid ? 'https://www.bilibili.com/video/' + lib.bvid : '' };
}

/* ------------------------- 歌词 ------------------------- */
async function loadLyrics(item) {
  let d = {lines: [], source: ''};
  try { d = await api(`/api/lyrics?kind=${encodeURIComponent(item.kind)}&file=${encodeURIComponent(item.file)}`); }
  catch (e) {}
  S.lyrics = d.lines || []; S.lyricIdx = -1;
  $('#lyricsSource').textContent = d.source ? '来源：' + d.source : '';
  const box = $('#lyrics');
  if (!S.lyrics.length) {
    box.innerHTML = '<div class="lyrics-empty">♪<br><span>暂时没找到歌词<br>点「♪ 找歌词」在线匹配，或把同名 .lrc 放到文件旁</span></div>';
    return;
  }
  box.innerHTML = S.lyrics.map((l, i) => `<div class="lrc-line" data-i="${i}" data-t="${l.time}">${esc(l.text)}</div>`).join('');
  box.querySelectorAll('.lrc-line').forEach(el => el.onclick = () => {
    const elm = mediaEl(); if (isFinite(elm.duration)) { elm.currentTime = +el.dataset.t; syncLyrics(+el.dataset.t); }
  });
  syncLyrics(mediaEl().currentTime || 0);
}
function syncLyrics(t) {
  if (!S.lyrics.length) return;
  let idx = -1;
  for (let i = 0; i < S.lyrics.length; i++) if (S.lyrics[i].time <= t + 0.25) idx = i; else break;
  if (idx === S.lyricIdx) return;
  S.lyricIdx = idx;
  const box = $('#lyrics'), lines = box.querySelectorAll('.lrc-line');
  lines.forEach((el, i) => el.classList.toggle('on', i === idx));
  if (idx >= 0 && lines[idx]) {
    const top = lines[idx].offsetTop - box.clientHeight / 2 + lines[idx].offsetHeight / 2;
    box.scrollTo({top, behavior: 'smooth'});
  }
}

/* ------------------------- 可视化画布 ------------------------- */
const cv = $('#viz'), cx = cv.getContext('2d');
let phase = 0;
function drawViz() {
  requestAnimationFrame(drawViz);
  const w = cv.width, h = cv.height;
  const g = cx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, '#171a3e'); g.addColorStop(.55, '#101733'); g.addColorStop(1, '#0d3038');
  cx.fillStyle = g; cx.fillRect(0, 0, w, h);
  if (S.analyser) S.analyser.getByteFrequencyData(S.freq);
  const n = 64, bw = w / n;
  phase += .012;
  for (let i = 0; i < n; i++) {
    let v = S.freq ? S.freq[Math.min(S.freq.length - 1, Math.floor(i * 1.6))] / 255 : 0;
    if (!S.freq || (mediaEl().paused)) v = (.06 + .05 * Math.sin(phase * 2 + i * .38)) * (1 - i / (n * 1.5));
    const bh = Math.max(2, v * h * .78);
    const grad = cx.createLinearGradient(0, h - bh, 0, h);
    grad.addColorStop(0, i % 2 ? 'rgba(61,218,215,.75)' : 'rgba(150,120,255,.8)');
    grad.addColorStop(1, 'rgba(90,90,220,.06)');
    cx.fillStyle = grad;
    cx.fillRect(i * bw + 2, h - bh, bw - 4, bh);
    cx.fillStyle = 'rgba(255,255,255,.35)';
    cx.fillRect(i * bw + 2, h - bh - 3, bw - 4, 2);
  }
  // 封面周围的呼吸光环
  const r = 118 + (S.freq && !mediaEl().paused ? Math.max(...S.freq) / 255 * 26 : 6 * Math.sin(phase));
  const rg = cx.createRadialGradient(w/2, h/2, r - 26, w/2, h/2, r + 30);
  rg.addColorStop(0, 'rgba(124,108,255,0)');
  rg.addColorStop(.65, 'rgba(124,108,255,.16)');
  rg.addColorStop(1, 'rgba(61,218,215,0)');
  cx.fillStyle = rg; cx.beginPath(); cx.arc(w/2, h/2, r + 30, 0, Math.PI*2); cx.fill();
}
drawViz();

/* ------------------------- 设置 / 自检 ------------------------- */
async function loadConfig() {
  const c = await api('/api/config');
  $('#cfgQuality').value = c.quality; $('#cfgBitrate').value = c.audio_bitrate;
  $('#cfgLyrics').checked = !!c.auto_lyrics; $('#cfgVisual').checked = !!c.auto_visual;
  $('#cfgDir').value = c.data_dir;
}
async function loadDoctor() {
  const d = await api('/api/doctor');
  const yn = (ok, good, bad) => ok ? `<span class="ok">${good}</span>` : `<span class="no">${bad}</span>`;
  $('#doctorBox').innerHTML =
    `<div>Python：<b>${esc(d.python)}</b>　下载引擎：<b>yt-dlp ${esc(d.yt_dlp || '未找到')}</b></div>
     <div>视频解码 / 合并：${yn(d.ffmpeg, '已就绪', '缺失')}　MP3 编码：${yn(d.mp3_encoder, '支持', '不支持')}　H.264：${yn(d.h264_encoder, '支持', '不支持')}</div>
     <div>文件目录：<b>${esc(d.data_dir)}</b></div>
     <div>整体状态：${yn(d.ok, '✔ 可以正常下载', '✘ 缺组件，首次下载会自动尝试补装')}</div>`;
  const dot = $('#engineDot');
  dot.className = 'dot ' + (d.ok ? 'ok' : 'bad');
  $('#engineText').textContent = d.ok ? '引擎就绪' : '引擎待补装';
}
async function loadLan() {
  const d = await api('/api/lan');
  $('#lanAddr').textContent = d.lan_enabled ? d.url : '当前为电脑版（仅本机），用「网页版.bat」启动后手机可访问';
  $('#qrImg').style.display = d.lan_enabled ? '' : 'none';
}
$('#qrImg').onerror = () => $('#qrImg').style.display = 'none';
$('#copyLan').onclick = () => {
  const t = $('#lanAddr').textContent;
  const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta);
  ta.select(); try { document.execCommand('copy'); toast('地址已复制'); } catch (e) { toast(t); }
  ta.remove();
};
$('#saveCfg').onclick = async () => {
  await api('/api/config', {
    quality: $('#cfgQuality').value, audio_bitrate: $('#cfgBitrate').value,
    auto_lyrics: $('#cfgLyrics').checked, auto_visual: $('#cfgVisual').checked,
    data_dir: $('#cfgDir').value.trim() || undefined
  });
  loadDoctor(); toast('设置已保存');
};
/* ------------------------- 云端曲库取回（软件内保存，不跳转） ------------------------- */
let lastCloudResult = null;
async function pollCloud() {
  let d;
  try { d = await api('/api/cloud-status'); } catch (e) { return; }
  $('#cloudAuto').checked = !!d.auto;
  const r = d.result || {};
  const msg = !d.ok ? ('云端读取失败：' + (d.error || '未知原因'))
    : (d.running ? '⏳ 正在把云端文件直接存进本机曲库…'
      : `云端共 ${d.total} 首 · 待取回 ${d.pending} 首 · 自动取回${d.auto ? '开' : '关'}`);
  const extra = r.pulled && r.pulled.length
    ? `<div>刚取回 ${r.pulled.length} 首：${esc(r.pulled.map(x => x.title).slice(0, 3).join('、'))}${r.pulled.length > 3 ? '…' : ''}</div>` : '';
  $('#cloudBox').innerHTML = `<div>${msg}</div>${extra}`;
  if (d.last && d.last !== lastCloudResult) {
    lastCloudResult = d.last;
    if (r.pulled && r.pulled.length) { refreshLib(); toast(`☁️ 已把 ${r.pulled.length} 首云端歌曲直接存进软件曲库`); }
  }
}
$('#cloudPull').onclick = async () => {
  const r = await api('/api/cloud-pull', { limit: 8 });
  toast(r.message || '开始取回');
  pollCloud();
};
$('#cloudAuto').onchange = async () => {
  await api('/api/config', { cloud_auto_pull: $('#cloudAuto').checked });
  toast($('#cloudAuto').checked ? '云端新歌会自动存进本机曲库' : '已关闭自动取回');
  pollCloud();
};

$('#openRoot').onclick = () => api('/api/open', {});
$('#shutdownBtn').onclick = async () => {
  if (!confirm('确定退出 BiliMusic Studio？网页将无法访问。')) return;
  await api('/api/shutdown', {});
  document.body.innerHTML = '<div class="empty" style="padding:120px">程序已退出，可关闭此页面</div>';
};
document.addEventListener('keydown', e => {
  if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
  if (e.code === 'Space') { e.preventDefault(); $('#playBtn').click(); }
  if (e.code === 'ArrowRight' && S.cur) mediaEl().currentTime += 5;
  if (e.code === 'ArrowLeft' && S.cur) mediaEl().currentTime -= 5;
});

/* ------------------------- 启动 ------------------------- */
(async function init() {
  await Promise.all([loadConfig(), loadDoctor(), loadLan(), refreshLib(), pollTasks(), pollCloud()]);
  renderTasks([]);
  setInterval(pollCloud, 5000);
})();
