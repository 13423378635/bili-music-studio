/* BiliMusic 手机版：触摸优先，一套 API 与电脑版共用 */
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const S = { results: [], picked: new Set(), lib: [], filter: 'all', cur: null,
  lyrics: [], idx: -1, shuffle: false, loop: false, showingVideo: false,
  ctx: null, analyser: null, freq: null, done: 0, sig: '' };
const au = $('#au'), vi = $('#vi');

const api = async (p, b) => {
  const o = b === undefined ? {} : {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(b)};
  return (await fetch(p, o)).json();
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = s => { s = Math.max(0, Math.floor(s||0)); const m=Math.floor(s/60),q=s%60;
  return m>=60 ? `${Math.floor(m/60)}:${String(m%60).padStart(2,'0')}:${String(q).padStart(2,'0')}` : `${m}:${String(q).padStart(2,'0')}`; };
let tt;
const toast = m => { const t=$('#toast'); t.textContent=m; t.classList.add('show');
  clearTimeout(tt); tt=setTimeout(()=>t.classList.remove('show'),3000); };
const loading = (on, txt) => { $('#loading').hidden=!on; if(txt) $('#loadTxt').textContent=txt; };
const media = () => S.showingVideo ? vi : au;

/* ---------------- 导航 ---------------- */
const TITLES = {find:'找歌 / 下载', lib:'我的曲库', play:'正在播放', task:'下载任务'};
function nav(p) {
  $$('.nav').forEach(b => b.classList.toggle('on', b.dataset.p===p));
  $$('.mpage').forEach(s => s.classList.toggle('on', s.id==='p-'+p));
  $('#hdSub').textContent = TITLES[p];
  $('#scroll').scrollTop = 0;
  if (p==='lib') refreshLib();
  if (p==='task') pollTasks();
}
$$('.nav').forEach(b => b.onclick = () => nav(b.dataset.p));

/* ---------------- 发现 ---------------- */
const CHIPS = ['周杰伦 无损音质','纯音乐 治愈','古风 翻唱','动态歌词 合集','钢琴 轻音乐','Lo-Fi 学习','粤语 金曲'];
$('#chips').innerHTML = CHIPS.map(c=>`<button>${esc(c)}</button>`).join('');
$$('.chips button').forEach(b => b.onclick = () => { $('#q').value=b.textContent; resolve(); });
$('#goBtn').onclick = resolve;
$('#q').addEventListener('keydown', e => { if(e.key==='Enter'){ e.preventDefault(); $('#q').blur(); resolve(); } });

async function resolve() {
  const t = $('#q').value.trim();
  if (!t) { toast('输入关键词或粘贴 B 站链接'); return; }
  loading(true,'正在解析，合集会慢一点…');
  try {
    const d = await api('/api/resolve',{target:t});
    S.results = d.items||[]; S.picked.clear(); renderResults();
    toast(S.results.length ? `找到 ${S.results.length} 条` : '没找到，换个关键词');
  } catch(e) { toast('解析失败：'+e.message); }
  finally { loading(false); }
}
function renderResults() {
  $('#findEmpty').style.display = S.results.length ? 'none' : '';
  $('#rinfo').textContent = `共 ${S.results.length} 条 · 已选 ${S.picked.size}`;
  $('#results').innerHTML = S.results.map((it,i)=>{
    const pic = it.cover ? `<img loading="lazy" src="/api/proxycover?u=${encodeURIComponent(it.cover)}" onerror="this.style.display='none'">` : '';
    return `<div class="vcard ${S.picked.has(i)?'picked':''}" data-i="${i}">
      <div class="thumb" data-act="pick" data-i="${i}">${pic}<div class="fb" style="display:${it.cover?'none':'grid'}">♫</div>
        <span class="dur">${esc(it.duration_text||'--:--')}</span><span class="pick">${S.picked.has(i)?'✓':''}</span></div>
      <div class="vbody"><div class="vtitle">${esc(it.title)}</div>
        <div class="vmeta"><b>UP ${esc(it.author||'未知')}</b> · ${esc(it.bvid||(it.page?'P'+it.page:'列表'))}</div>
        <div class="vbtns"><button data-act="dl" data-i="${i}" data-k="mp3">↓ MP3</button>
          <button data-act="dl" data-i="${i}" data-k="mp4">↓ MP4</button>
          <button class="g" data-act="dl" data-i="${i}" data-k="visual">✦ 配画面</button></div>
      </div></div>`;
  }).join('');
  $$('#results [data-act]').forEach(el => el.onclick = () => {
    const i = +el.dataset.i;
    if (el.dataset.act==='pick') {
      S.picked.has(i)?S.picked.delete(i):S.picked.add(i);
      const c = $(`.vcard[data-i="${i}"]`);
      c.classList.toggle('picked',S.picked.has(i));
      c.querySelector('.pick').textContent = S.picked.has(i)?'✓':'';
      $('#rinfo').textContent = `共 ${S.results.length} 条 · 已选 ${S.picked.size}`;
    } else download([S.results[i]],[el.dataset.k]);
  });
}
$('#allChk').onchange = e => { S.picked.clear(); if(e.target.checked) S.results.forEach((_,i)=>S.picked.add(i)); renderResults(); };
$$('[data-bulk]').forEach(b => b.onclick = () => {
  const items=[...S.picked].map(i=>S.results[i]);
  if(!items.length){ toast('先点封面勾选要下载的内容'); return; }
  download(items,[b.dataset.bulk]);
});
async function download(items,kinds) {
  if(!items.length) return;
  if(items.length>8 && !confirm(`批量处理 ${items.length} 条？建议分批以免被 B 站限速`)) return;
  const d = await api('/api/download',{items,kinds});
  if(d.error){ toast(d.error); return; }
  toast(`已加入 ${d.ids.length} 个任务，点底部「任务」看进度`);
  pollTasks();
  if($('#cloudAlso')?.checked) cloudSubmit(items,kinds);
}
/* 本机存硬盘 + 云端曲库各一份 */
async function cloudSubmit(items,kinds) {
  const t = items.length===1 && items[0].bvid
    ? 'https://www.bilibili.com/video/'+items[0].bvid : ($('#q').value||'').trim();
  if(!t){ toast('云端任务需要关键词或 BV 号'); return; }
  try { const r = await api('/api/cloud-submit',{target:t,kinds});
    toast(r.ok ? '☁️ 已同时提交云端下载' : ('云端失败：'+r.error));
  } catch(e) { toast('云端提交失败：'+e.message); }
}

/* ---------------- 任务 ---------------- */
async function pollTasks() {
  try {
    const ts = (await api('/api/tasks')).tasks||[];
    const active = ts.filter(t=>t.status==='running'||t.status==='queued').length;
    const done = ts.filter(t=>t.status==='done').length;
    const b=$('#tBadge'); b.hidden=!active; b.textContent=active;
    if(done>S.done && S.done) { refreshLib(); toast('有任务完成，已进曲库 ♫'); }
    if(done>S.done && !S.done) S.done=done;
    S.done=done;
    const sig=ts.map(t=>t.id+t.status+t.progress+t.message).join('|');
    if(sig!==S.sig){ S.sig=sig; renderTasks(ts); }
  } catch(e){}
}
function renderTasks(ts){
  $('#tasks').innerHTML = ts.length ? ts.slice().reverse().map(t=>{
    const name={mp3:'MP3',mp4:'MP4',visual:'可视化视频',lyrics:'歌词'};
    const st={done:'完成',error:'失败',running:'进行中',queued:'排队中'}[t.status]||t.status;
    return `<div class="task"><div class="t1"><b>${esc(t.title||'未命名')}</b><span class="st ${t.status}">${st}</span></div>
      <small>${(t.kinds||[]).map(k=>name[k]||k).join(' + ')} · ${esc(t.message||'')}</small>
      <div class="bar"><i style="width:${t.progress||0}%"></i></div></div>`;
  }).join('') : '<div class="mempty" style="font-size:30px">↓<span>还没有下载任务</span></div>';
}
$('#clearDone').onclick = async () => { await api('/api/tasks/clear',{}); S.sig=''; pollTasks(); toast('已清除完成记录'); };
setInterval(pollTasks,1800);

/* ---------------- 曲库 ---------------- */
async function refreshLib(){
  try { S.lib=(await api('/api/library')).items||[]; renderLib(); } catch(e){}
}
function libFiltered(){
  const k=$('#libq').value.trim().toLowerCase();
  return S.lib.filter(x=>(S.filter==='all'||x.kind===S.filter)&&(!k||(x.name+x.author+x.title).toLowerCase().includes(k)));
}
function renderLib(){
  const l=libFiltered();
  $('#liblist').innerHTML = l.length ? l.map(x=>`<div class="litem ${S.cur&&S.cur.id===x.id?'on':''}" data-id="${esc(x.id)}">
    ${x.cover?`<img loading="lazy" src="${x.cover}" onerror="this.outerHTML='<div class=ph>♫</div>'">`:'<div class="ph">♫</div>'}
    <div class="tx"><b>${esc(x.name)}</b><span>${esc(x.author||'B站音乐')}${x.has_lyrics?' · ♪':''}</span></div>
    <span class="tag ${x.kind==='mp4'?'v':''}">${x.kind.toUpperCase()}</span></div>`).join('')
    : '<div class="mempty" style="font-size:30px">🎵<span>曲库空空的，去「发现」下载几首</span></div>';
  $$('.litem').forEach(el=>el.onclick=()=>{ const it=S.lib.find(x=>x.id===el.dataset.id); if(it) playItem(it); });
}
$('#libq').oninput = renderLib;
$$('#libseg button').forEach(b=>b.onclick=()=>{ $$('#libseg button').forEach(x=>x.classList.remove('on'));
  b.classList.add('on'); S.filter=b.dataset.k; renderLib(); });
$('#openDir').onclick = ()=>api('/api/open',{});

/* ---------------- 播放器 ---------------- */
function ensureAudio(){
  try {
    if(!S.ctx){
      const AC=window.AudioContext||window.webkitAudioContext;
      S.ctx=new AC(); S.analyser=S.ctx.createAnalyser(); S.analyser.fftSize=256;
      S.freq=new Uint8Array(S.analyser.frequencyBinCount);
      S.ctx.createMediaElementSource(au).connect(S.analyser);
      S.ctx.createMediaElementSource(vi).connect(S.analyser);
      S.analyser.connect(S.ctx.destination);
    }
    if(S.ctx.state==='suspended') S.ctx.resume();
  } catch(e){ console.warn(e); }
}
async function playItem(it){
  S.cur=it; S.showingVideo=it.kind==='mp4';
  const v=S.showingVideo;
  vi.hidden=!v; $('#coverBox').style.display=v?'none':'';
  $('#stageTag').textContent=v?'视频画面':'音频可视化';
  ensureAudio();
  if(v){ au.pause(); vi.src=it.url; } else { vi.pause(); vi.removeAttribute('src'); au.src=it.url; }
  $('#nTitle').textContent=it.name;
  $('#nSub').textContent=`${it.author||'B站音乐'} · ${it.song||''}`;
  const img=$('#cover');
  if(it.cover){ img.src=it.cover; img.style.display=''; $('#coverFb').style.display='none'; }
  else { img.removeAttribute('src'); img.style.display='none'; $('#coverFb').style.display='grid'; }
  $('#toggleVideo').hidden = !(it.kind==='mp3'&&S.lib.some(x=>x.kind==='mp4'&&x.name===it.name));
  $('#toggleVideo').textContent='▣ 看视频';
  renderLib(); loadLyrics(it); nav('play');
  $('#play').textContent='❚❚';
  try{ await media().play(); }catch(e){ toast('再点一下播放键'); }
}
$('#play').onclick = async () => {
  if(!S.cur){ toast('先去「曲库」选一首'); return; }
  ensureAudio();
  if(media().paused){ await media().play(); $('#play').textContent='❚❚'; }
  else { media().pause(); $('#play').textContent='▶'; }
};
function step(d){
  const l=libFiltered(); if(!l.length)return;
  let i=l.findIndex(x=>x.id===(S.cur||{}).id);
  i = i<0?0 : S.shuffle?Math.floor(Math.random()*l.length) : (i+d+l.length)%l.length;
  playItem(l[i]);
}
$('#prev').onclick=()=>step(-1); $('#next').onclick=()=>step(1);
$('#shuffle').onclick=e=>{ S.shuffle=!S.shuffle; e.currentTarget.classList.toggle('on',S.shuffle); toast(S.shuffle?'随机播放':'顺序播放'); };
$('#loop').onclick=e=>{ S.loop=!S.loop; e.currentTarget.classList.toggle('on',S.loop); au.loop=vi.loop=S.loop; toast(S.loop?'单曲循环':'不循环'); };
$('#seek').oninput=e=>{ const m=media(); if(m.duration) m.currentTime=+e.target.value/1000*m.duration; };
[au,vi].forEach(el=>{
  el.addEventListener('timeupdate',()=>{ if(el!==media())return;
    $('#tCur').textContent=fmt(el.currentTime); $('#tTot').textContent=fmt(el.duration);
    $('#seek').value=el.duration?Math.floor(el.currentTime/el.duration*1000):0; syncLrc(el.currentTime); });
  el.addEventListener('ended',()=>{ if(!S.loop&&el===media()) step(1); });
  el.addEventListener('play',()=>$('#play').textContent='❚❚');
  el.addEventListener('pause',()=>{ if(el===media())$('#play').textContent='▶'; });
});
$('#toggleVideo').onclick=()=>{
  if(!S.cur)return;
  const toV=!S.showingVideo, vid=S.lib.find(x=>x.kind==='mp4'&&x.name===S.cur.name);
  const pos=(toV?au.currentTime:vi.currentTime)||0;
  S.showingVideo=toV; vi.hidden=!toV; $('#coverBox').style.display=toV?'none':'';
  $('#stageTag').textContent=toV?'视频画面':'音频可视化';
  if(toV&&vid){ au.pause(); vi.src=vid.url; vi.currentTime=pos; ensureAudio(); vi.play().catch(()=>{}); $('#toggleVideo').textContent='♫ 只听音频'; }
  else { vi.pause(); au.src=S.cur.url; au.currentTime=pos; au.play().catch(()=>{}); $('#toggleVideo').textContent='▣ 看视频'; }
};
const jobItem = x => ({title:x.title||x.name, bvid:x.bvid||'', author:x.author||'', cover:x.cover||'',
  url:x.bvid?'https://www.bilibili.com/video/'+x.bvid:''});
$('#makeVisual').onclick=()=>{ if(!S.cur){toast('先选一首歌');return;} download([jobItem(S.cur)],['visual']); };
$('#findLyrics').onclick=async()=>{
  if(!S.cur)return;
  loading(true,'正在找歌词…');
  await api('/api/download',{items:[jobItem(S.cur)],kinds:['lyrics']});
  loading(false); loadLyrics(S.cur); toast('歌词已更新');
};

/* ---------------- 歌词 ---------------- */
async function loadLyrics(it){
  let d={lines:[],source:''};
  try{ d=await api(`/api/lyrics?kind=${encodeURIComponent(it.kind)}&file=${encodeURIComponent(it.file)}`); }catch(e){}
  S.lyrics=d.lines||[]; S.idx=-1;
  $('#lrcSrc').textContent=d.source?'来源 '+d.source:'';
  const box=$('#lrc');
  if(!S.lyrics.length){ box.innerHTML='<div class="lrc-empty">暂时没找到歌词，点「♪ 找歌词」在线匹配</div>'; return; }
  box.innerHTML=S.lyrics.map((l,i)=>`<div class="ll" data-t="${l.time}">${esc(l.text)}</div>`).join('');
  $$('.ll').forEach(el=>el.onclick=()=>{ const m=media(); if(isFinite(m.duration)){ m.currentTime=+el.dataset.t; syncLrc(+el.dataset.t); } });
  syncLrc(media().currentTime||0);
}
function syncLrc(t){
  if(!S.lyrics.length)return;
  let i=-1; for(let k=0;k<S.lyrics.length;k++) if(S.lyrics[k].time<=t+.25) i=k; else break;
  if(i===S.idx)return; S.idx=i;
  const box=$('#lrc'), ls=$$('.ll');
  ls.forEach((el,k)=>el.classList.toggle('on',k===i));
  if(i>=0&&ls[i]) box.scrollTo({top:ls[i].offsetTop-box.clientHeight/2,behavior:'smooth'});
}

/* ---------------- 可视化 ---------------- */
const cv=$('#viz'), cx=cv.getContext('2d'); let ph=0;
function draw(){
  requestAnimationFrame(draw);
  const w=cv.width,h=cv.height;
  const g=cx.createLinearGradient(0,0,w,h); g.addColorStop(0,'#171a3e'); g.addColorStop(.6,'#101733'); g.addColorStop(1,'#0d3038');
  cx.fillStyle=g; cx.fillRect(0,0,w,h);
  if(S.analyser) S.analyser.getByteFrequencyData(S.freq);
  const n=48,bw=w/n, idle=!S.freq||media().paused;
  ph+=.012;
  for(let i=0;i<n;i++){
    let v=idle?(.05+.04*Math.sin(ph*2+i*.4))*(1-i/(n*1.4)):S.freq[Math.min(S.freq.length-1,Math.floor(i*1.9))]/255;
    const bh=Math.max(2,v*h*.72);
    const gr=cx.createLinearGradient(0,h-bh,0,h);
    gr.addColorStop(0,i%2?'rgba(61,218,215,.7)':'rgba(150,120,255,.75)'); gr.addColorStop(1,'rgba(90,90,220,.05)');
    cx.fillStyle=gr; cx.fillRect(i*bw+2,h-bh,bw-4,bh);
  }
  const r=170+(S.freq&&!media().paused?Math.max(...S.freq)/255*34:6*Math.sin(ph));
  const rg=cx.createRadialGradient(w/2,h/2,r-30,w/2,h/2,r+36);
  rg.addColorStop(0,'rgba(124,108,255,0)'); rg.addColorStop(.65,'rgba(124,108,255,.2)'); rg.addColorStop(1,'rgba(61,218,215,0)');
  cx.fillStyle=rg; cx.beginPath(); cx.arc(w/2,h/2,r+36,0,Math.PI*2); cx.fill();
}
draw();

/* ---------------- 设置抽屉 ---------------- */
function openSheet(on){ $('#sheet').hidden=!on; $('#mask').hidden=!on; }
$('#gearBtn').onclick=()=>openSheet(true); $('#closeSheet').onclick=()=>openSheet(false);
$('#mask').onclick=()=>openSheet(false);
async function loadSettings(){
  const c=await api('/api/config');
  $('#cfgQ').value=c.quality; $('#cfgB').value=c.audio_bitrate;
  $('#cfgL').checked=!!c.auto_lyrics; $('#cfgV').checked=!!c.auto_visual;
  $('#cfgCloud').checked=!!c.cloud_auto_pull;
  const d=await api('/api/doctor');
  $('#doctor').innerHTML=`Python ${esc(d.python)} · yt-dlp ${esc(d.yt_dlp||'缺失')}<br>
    ffmpeg：${d.ffmpeg?'已就绪':'缺失'} · MP3 ${d.mp3_encoder?'支持':'不支持'} · H.264 ${d.h264_encoder?'支持':'不支持'}<br>
    目录：${esc(d.data_dir)}<br>状态：${d.ok?'✔ 可以正常下载':'✘ 缺组件，首次下载会自动补装'}`;
  $('#dot').className='dot '+(d.ok?'ok':'bad');
  const l=await api('/api/lan');
  $('#lanUrl').textContent=l.lan_enabled?l.url:'当前是本机模式，用「网页版.bat」启动后手机才能访问';
  $('#qr').style.display=l.lan_enabled?'':'none';
}
$('#saveCfg').onclick=async()=>{
  await api('/api/config',{quality:$('#cfgQ').value,audio_bitrate:$('#cfgB').value,
    auto_lyrics:$('#cfgL').checked,auto_visual:$('#cfgV').checked,
    cloud_auto_pull:$('#cfgCloud').checked});
  toast('设置已保存'); openSheet(false);
};
$('#copyUrl').onclick=()=>{
  const t=$('#lanUrl').textContent;
  const ta=document.createElement('textarea'); ta.value=t; document.body.appendChild(ta);
  ta.select(); try{document.execCommand('copy');toast('地址已复制');}catch(e){toast(t);} ta.remove();
};
$('#qr').onerror=()=>$('#qr').style.display='none';
$('#cover').onerror=()=>{ $('#cover').style.display='none'; $('#coverFb').style.display='grid'; };

/* ---------------- 云端曲库取回（软件内直接保存，不跳转） ---------------- */
let lastCloud='';
async function pollCloud(){
  let d; try{ d=await api('/api/cloud-status'); }catch(e){ return; }
  if($('#cfgCloud')) $('#cfgCloud').checked=!!d.auto;
  const r=d.result||{};
  $('#cloudInfo').textContent = !d.ok ? ('云端读取失败：'+(d.error||'未知原因'))
    : d.running ? '⏳ 正在把云端文件直接存进本机曲库…'
    : `云端 ${d.total} 首 · 待取回 ${d.pending} 首 · 自动取回${d.auto?'开':'关'}`;
  if(d.last && d.last!==lastCloud){ lastCloud=d.last;
    if(r.pulled && r.pulled.length){ refreshLib(); toast(`☁️ 已把 ${r.pulled.length} 首直接存进软件曲库`); } }
}
$('#cloudPullBtn').onclick=async()=>{
  const r=await api('/api/cloud-pull',{limit:8}); toast(r.message||'开始取回'); pollCloud();
};

(async()=>{ await Promise.all([loadSettings(),refreshLib(),pollTasks(),pollCloud()]); setInterval(pollCloud,5000); })();
