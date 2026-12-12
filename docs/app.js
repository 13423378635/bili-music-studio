/* BiliMusic Studio 云端版 —— 纯静态前端，数据在 GitHub Pages / Actions 上 */
(function () {
  'use strict';
  var BASE = location.pathname.replace(/app\.html?$/, '');          // /bili-music-studio/
  var OWNER = '13423378635', REPO = 'bili-music-studio';
  var REPO_API = 'https://api.github.com/repos/' + OWNER + '/' + REPO;
  var NEW_ISSUE = 'https://github.com/' + OWNER + '/' + REPO + '/issues/new';
  var SITE = location.origin + BASE;
  var LIB_URL = BASE + 'cloud/library.json';
  var RUNS_API = REPO_API + '/actions/workflows/cloud.yml/runs?per_page=8';
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var fmt = function (s) { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + ('0' + s % 60).slice(-2); };
  var sizeof = function (n) { n = n || 0; return n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; };

  var S = { view: 'd', lib: [], cur: null, filter: 'all', lrc: [], lrcIdx: -1,
            shuffle: false, loop: false, showingVideo: false, lastCount: -1, runs: [] };
  var au = $('#au'), vi = $('#vi'), cv = $('#viz'), cx = cv.getContext('2d');

  function toast(t) { var e = $('#toast'); e.textContent = t; e.classList.add('on');
    clearTimeout(e._t); e._t = setTimeout(function () { e.classList.remove('on'); }, 2600); }
  function get(k, d) { try { return localStorage.getItem(k) || d; } catch (e) { return d; } }
  function set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function relative(u) { if (!u) return ''; return /^https?:/.test(u) ? u : BASE + u.replace(/^\//, ''); }

  /* ------------------------------------------------ 设备 / 视图 */
  function initView() {
    var q = new URLSearchParams(location.search);
    S.view = (q.get('v') === 'm' || q.get('v') === 'd') ? q.get('v') : get('bili_view', 'd');
    set('bili_view', S.view);
    document.body.className = 'v-' + S.view;
    $('#viewTag').textContent = (S.view === 'm' ? '手机版' : '电脑版') + ' · 云端';
    $('#curView').textContent = S.view === 'm' ? '手机版（触摸大按钮）' : '电脑版（宽屏多栏）';
    $('#siteUrl').textContent = SITE;
    $('#siteUrl').title = SITE;
  }
  function go(view) {
    $$('.page').forEach(function (p) { p.classList.remove('on'); });
    var p = $('#p-' + view); if (p) p.classList.add('on');
    $$('#tabs button,#bottom .nav').forEach(function (b) { b.classList.toggle('on', b.dataset.v === view); });
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (view === 'lib') renderLib();
    if (view === 'task') renderRuns();
  }
  $$('#tabs button,#bottom .nav').forEach(function (b) { b.onclick = function () { go(b.dataset.v); }; });

  /* ------------------------------------------------ 曲库 */
  function loadLib(quiet) {
    return fetch(LIB_URL + '?t=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) {
        S.lib = (d && d.items) || [];
        var fresh = S.lastCount >= 0 && S.lib.length > S.lastCount;
        S.lastCount = S.lib.length;
        $('#cloudDot').className = 'dot ok';
        $('#cloudTxt').textContent = '云端在线 · ' + S.lib.length + ' 首';
        renderLib(); renderStat(d);
        if (fresh) toast('☁️ 云端曲库已更新：' + S.lib.length + ' 首');
      }).catch(function (e) {
        $('#cloudDot').className = 'dot';
        $('#cloudTxt').textContent = '云端读取失败';
        $('#libEmpty').innerHTML = '⚠️<span>暂时读不到云端曲库（' + esc(e.message) + '）</span>';
      });
  }
  function renderStat(d) {
    var mp3 = S.lib.filter(function (x) { return x.kind === 'mp3'; }).length;
    var mp4 = S.lib.filter(function (x) { return x.kind === 'mp4'; }).length;
    var lyr = S.lib.filter(function (x) { return x.lyrics; }).length;
    var rows = [
      ['曲库更新', (d && d.updated ? esc(String(d.updated).slice(0, 16).replace('T', ' ')) + ' UTC' : '刚刚')],
      ['MP3 / MP4', mp3 + ' / ' + mp4],
      ['含同步歌词', lyr + ' 首'],
      ['托管位置', 'GitHub Pages（永不关机）']
    ];
    $('#stat').innerHTML = rows.map(function (r) {
      return '<div class="stat"><span>' + r[0] + '</span><span>' + r[1] + '</span></div>';
    }).join('');
  }
  function libFiltered() {
    var k = ($('#libq').value || '').toLowerCase().trim();
    return S.lib.filter(function (x) {
      return (S.filter === 'all' || x.kind === S.filter) &&
        (!k || ((x.title || '') + (x.author || '') + (x.song || '') + (x.singer || '')).toLowerCase().indexOf(k) >= 0);
    });
  }
  function renderLib() {
    var list = libFiltered();
    $('#libEmpty').hidden = list.length > 0;
    $('#liblist').innerHTML = list.map(function (x, i) {
      var cover = x.cover ? '<img src="' + esc(relative(x.cover)) + '" onerror="this.style.display=\'none\';this.nextElementSibling.style.display=\'block\'">' : '';
      return '<div class="track" data-i="' + S.lib.indexOf(x) + '">' +
        '<div class="ic">' + cover + '<span style="' + (x.cover ? 'display:none' : '') + '">' + (x.kind === 'mp4' ? '▣' : '♫') + '</span></div>' +
        '<div class="tx"><b>' + esc(x.title || x.song || x.name) + '</b><small>' + esc(x.author || x.singer || 'B 站') +
        (x.duration ? ' · ' + fmt(x.duration) : '') + '</small></div>' +
        (x.lyrics ? '<span class="tag" style="background:#2a6a5e;color:#c9fff0">词</span>' : '') +
        '<span class="tag ' + (x.kind === 'mp4' ? 'v' : '') + '">' + String(x.kind || '').toUpperCase() + '</span>' +
        '<span class="sz">' + sizeof(x.size) + '</span></div>';
    }).join('');
    $$('#liblist .track').forEach(function (el) {
      el.onclick = function () { play(S.lib[+el.dataset.i]); };
    });
  }
  $('#libq').oninput = renderLib;
  $$('#seg button').forEach(function (b) { b.onclick = function () {
    $$('#seg button').forEach(function (x) { x.classList.remove('on'); });
    b.classList.add('on'); S.filter = b.dataset.k; renderLib(); }; });
  $('#refreshLib').onclick = function () { loadLib(); toast('已刷新云端曲库'); };
  $('#refreshAll').onclick = function () { loadLib(); loadRuns(); };

  /* ------------------------------------------------ 播放 / 歌词 / 频谱 */
  var actx = null, analyser = null, srcNode = null;
  function ensureAudio() {
    if (actx) return;
    try {
      actx = new (window.AudioContext || window.webkitAudioContext)();
      srcNode = actx.createMediaElementSource(au);
      analyser = actx.createAnalyser(); analyser.fftSize = 128;
      srcNode.connect(analyser); analyser.connect(actx.destination);
    } catch (e) { analyser = null; }
  }
  function draw() {
    requestAnimationFrame(draw);
    cx.clearRect(0, 0, 600, 600);
    var n = 64, data = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;
    if (analyser) analyser.getByteFrequencyData(data);
    var mid = 300, base = 108;
    for (var i = 0; i < n; i++) {
      var v = data ? (data[i] || 0) / 255 : (au.paused ? .12 : .18 + Math.random() * .12);
      var h = 8 + v * 150, ang = (i / n) * Math.PI * 2;
      var x1 = mid + Math.cos(ang) * base, y1 = mid + Math.sin(ang) * base;
      var x2 = mid + Math.cos(ang) * (base + h), y2 = mid + Math.sin(ang) * (base + h);
      cx.strokeStyle = 'hsla(' + (215 + i * 1.6) + ',90%,' + (60 + v * 20) + '%,' + (.25 + v * .7) + ')';
      cx.lineWidth = 5; cx.lineCap = 'round';
      cx.beginPath(); cx.moveTo(x1, y1); cx.lineTo(x2, y2); cx.stroke();
    }
  }
  draw();
  function play(it) {
    if (!it) return;
    S.cur = it; S.showingVideo = it.kind === 'mp4';
    var url = relative(it.url);
    $('#nTitle').textContent = it.title || it.song || it.name;
    $('#nSub').textContent = (it.author || it.singer || 'B 站') + ' · ' + (it.kind === 'mp4' ? '视频' : '音频') + ' · 云端曲库';
    var c = $('#cover'); if (it.cover) { c.src = relative(it.cover); c.style.display = 'block'; $('#coverFb').style.display = 'none'; }
    else { c.removeAttribute('src'); c.style.display = 'none'; $('#coverFb').style.display = ''; }
    $('#stageTag').textContent = it.kind === 'mp4' ? '视频' : '音频可视化';
    vi.hidden = !(it.kind === 'mp4'); cv.style.opacity = it.kind === 'mp4' ? '.15' : '.75';
    if (it.kind === 'mp4') { au.pause(); vi.src = url; vi.play().catch(function () {}); }
    else { vi.pause(); vi.removeAttribute('src'); au.src = url; ensureAudio(); if (actx && actx.state === 'suspended') actx.resume(); au.play().catch(function () {}); }
    $('#play').textContent = '❚❚';
    var vid = S.lib.find(function (x) { return x.kind === 'mp4' && x.name === it.name; });
    $('#toggleVideo').hidden = !(it.kind === 'mp3' && vid);
    if (vid) $('#toggleVideo')._vid = vid;
    loadLyrics(it);
    if (S.view === 'm') go('play');
  }
  function loadLyrics(it) {
    S.lrc = []; S.lrcIdx = -1; $('#lrcSrc').textContent = '';
    $('#lrc').innerHTML = '<div class="lrc-empty">这首还没有同步歌词</div>';
    if (!it.lyrics) return;
    fetch(relative(it.lyrics) + '?t=' + Date.now()).then(function (r) { return r.ok ? r.text() : ''; })
      .then(function (txt) {
        var out = [];
        txt.split(/\r?\n/).forEach(function (line) {
          var m = line.match(/\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\](.*)/);
          if (m) { var t = +m[1] * 60 + +m[2] + (m[3] ? +('0.' + m[3]) : 0);
            var s = m[4].trim(); if (s) out.push({ t: t, s: s }); }
        });
        out.sort(function (a, b) { return a.t - b.t; });
        S.lrc = out;
        if (!out.length) return;
        $('#lrcSrc').textContent = '同步歌词 · ' + out.length + ' 行';
        $('#lrc').innerHTML = out.map(function (l, i) { return '<div data-i="' + i + '">' + esc(l.s) + '</div>'; }).join('');
      }).catch(function () {});
  }
  function syncLrc(t) {
    if (!S.lrc.length) return;
    var idx = -1;
    for (var i = 0; i < S.lrc.length; i++) if (S.lrc[i].t <= t + .25) idx = i; else break;
    if (idx === S.lrcIdx) return;
    S.lrcIdx = idx;
    $$('#lrc div[data-i]').forEach(function (e) { e.classList.toggle('cur', +e.dataset.i === idx); });
    var cur = $('#lrc .cur');
    if (cur) { var box = $('#lrc'); box.scrollTop = cur.offsetTop - box.offsetTop - box.clientHeight / 2 + 20; }
  }
  function curTime() { return S.cur && S.cur.kind === 'mp4' ? vi.currentTime : au.currentTime; }
  function curDur() { return S.cur && S.cur.kind === 'mp4' ? vi.duration : au.duration; }
  function bindMedia(m) {
    m.addEventListener('timeupdate', function () {
      var d = curDur() || 0, t = curTime() || 0;
      $('#tCur').textContent = fmt(t); $('#tTot').textContent = fmt(d);
      $('#seek').value = d ? Math.round(t / d * 1000) : 0;
      syncLrc(t);
    });
    m.addEventListener('ended', function () {
      if (S.loop) { m.currentTime = 0; m.play(); } else next(1);
    });
    m.addEventListener('play', function () { $('#play').textContent = '❚❚'; });
    m.addEventListener('pause', function () { $('#play').textContent = '▶'; });
  }
  bindMedia(au); bindMedia(vi);
  function next(step) {
    if (!S.lib.length) return;
    var pool = S.lib.filter(function (x) { return x.kind === (S.cur && S.cur.kind) || true; });
    var i = S.cur ? pool.indexOf(S.cur) : -1;
    if (S.shuffle) i = Math.floor(Math.random() * pool.length);
    else i = (i + step + pool.length) % pool.length;
    play(pool[i]);
  }
  $('#play').onclick = function () {
    if (!S.cur) { if (S.lib.length) play(S.lib[0]); else toast('曲库还是空的，先去「发现」下载'); return; }
    var m = S.cur.kind === 'mp4' ? vi : au;
    if (m.paused) { ensureAudio(); if (actx && actx.state === 'suspended') actx.resume(); m.play().catch(function () {}); } else m.pause();
  };
  $('#next').onclick = function () { next(1); };
  $('#prev').onclick = function () { next(-1); };
  $('#shuffle').onclick = function () { S.shuffle = !S.shuffle; this.classList.toggle('on', S.shuffle); toast(S.shuffle ? '随机播放开' : '随机播放关'); };
  $('#loop').onclick = function () { S.loop = !S.loop; this.classList.toggle('on', S.loop); toast(S.loop ? '单曲循环开' : '单曲循环关'); };
  $('#seek').oninput = function () { var d = curDur(); if (d) { var m = S.cur.kind === 'mp4' ? vi : au; m.currentTime = d * this.value / 1000; } };
  $('#toggleVideo').onclick = function () {
    var vid = this._vid; if (!vid || !S.cur) return;
    var pos = au.currentTime;
    if (!S.showingVideo) { au.pause(); vi.hidden = false; vi.src = relative(vid.url); vi.currentTime = pos;
      cv.style.opacity = '.15'; $('#stageTag').textContent = '视频'; vi.play().catch(function () {}); this.textContent = '♫ 只听音频'; }
    else { vi.pause(); vi.removeAttribute('src'); vi.hidden = true; au.src = relative(S.cur.url); au.currentTime = pos;
      cv.style.opacity = '.75'; $('#stageTag').textContent = '音频可视化'; ensureAudio(); au.play().catch(function () {}); this.textContent = '▣ 看视频'; }
    S.showingVideo = !S.showingVideo;
  };
  $('#copyLink').onclick = function () {
    if (!S.cur) { toast('先播一首'); return; }
    copy(location.origin + location.pathname + '?v=' + S.view + '#song=' + encodeURIComponent(S.cur.id));
    toast('已复制本曲链接');
  };

  /* ------------------------------------------------ 云端任务提交 */
  function kinds() {
    return ['mp3', 'mp4', 'visual', 'lyrics'].filter(function (k) { return $('#k-' + k).checked; });
  }
  $$('.chk input').forEach(function (i) { i.onchange = function () { i.closest('.chk').classList.toggle('on', i.checked); }; });
  var CHIPS = ['周杰伦 无损音质', 'Lo-fi 学习 BGM', '纯音乐 日推歌单', '古风 翻唱'];
  $('#chips').innerHTML = CHIPS.map(function (c) { return '<button>' + esc(c) + '</button>'; }).join('');
  $$('#chips button').forEach(function (b) { b.onclick = function () { $('#target').value = b.textContent; }; });

  function payload(target) {
    return { target: target, kinds: kinds(), limit: 3, ts: Date.now(), v: 1 };
  }
  function submit() {
    var target = ($('#target').value || '').trim();
    if (!target) { toast('先输入歌名或粘贴 B 站链接'); return; }
    if (!kinds().length) { toast('至少选一种格式'); return; }
    var p = payload(target), token = get('bili_pat', '').trim();
    remember(p);
    if (token) {
      fetch(REPO_API + '/actions/workflows/cloud.yml/dispatches', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + token, 'Accept': 'application/vnd.github+json',
                   'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28' },
        body: JSON.stringify({ ref: 'main', inputs: { target: p.target, kinds: p.kinds.join(','), limit: '3' } })
      }).then(function (r) {
        if (r.status === 204) { toast('☁️ 云端任务已提交，约 1–3 分钟出结果'); go('task'); setTimeout(loadRuns, 2500); }
        else return r.json().then(function (d) { throw new Error(d.message || ('HTTP ' + r.status)); });
      }).catch(function (e) { toast('提交失败：' + e.message + '（可改用确认页方式）'); fallbackIssue(p); });
    } else fallbackIssue(p);
  }
  function fallbackIssue(p) {
    var body = '云端下载任务（提交本 issue 即开始，处理完会自动关闭）\n\n' +
      '```\n' + JSON.stringify(p, null, 2) + '\n```\n\n<!--BILIMUSIC ' + JSON.stringify(p) + '-->\n\n' +
      '由 BiliMusic Studio 云端版自动创建。';
    var url = NEW_ISSUE + '?title=' + encodeURIComponent('[云端下载] ' + p.target.slice(0, 60)) +
              '&body=' + encodeURIComponent(body);
    toast('已打开 GitHub 确认页，点「Submit new issue」即可');
    var w = window.open(url, '_blank', 'noopener');
    if (!w) location.href = url;
    $('#submitNote').textContent = '若确认页没弹出，请允许弹出窗口；提交后回到这里，曲库会自动刷新。';
  }
  function remember(p) {
    var a = []; try { a = JSON.parse(get('bili_jobs', '[]')); } catch (e) {}
    a.unshift({ target: p.target, kinds: p.kinds, ts: p.ts });
    set('bili_jobs', JSON.stringify(a.slice(0, 10)));
  }
  $('#submitJob').onclick = submit;
  $('#target').addEventListener('keydown', function (e) { if (e.key === 'Enter') submit(); });

  /* ------------------------------------------------ 任务状态（匿名读 Actions runs） */
  function loadRuns() {
    fetch(RUNS_API, { headers: { 'Accept': 'application/vnd.github+json' } })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) { S.runs = (d && d.workflow_runs) || []; renderRuns(); })
      .catch(function () { renderRuns(); });
  }
  function renderRuns() {
    var html = S.runs.map(function (r) {
      var st = r.status === 'completed' ? r.conclusion : 'in_progress';
      var label = { success: '已完成', failure: '失败', in_progress: '云端处理中', queued: '排队中', cancelled: '已取消' }[st] || st;
      return '<div class="run"><span class="st ' + esc(st) + '"></span><div class="tx"><b>' +
        esc(r.display_title || r.name || '云端下载') + '</b><small>' + esc((r.created_at || '').replace('T', ' ').slice(0, 19)) +
        ' · ' + label + '</small></div><a href="' + esc(r.html_url) + '" target="_blank" rel="noopener">详情 ↗</a></div>';
    }).join('');
    var local = []; try { local = JSON.parse(get('bili_jobs', '[]')); } catch (e) {}
    var localHtml = local.slice(0, 5).map(function (j) {
      return '<div class="run"><span class="st"></span><div class="tx"><b>' + esc(j.target) + '</b><small>本机提交 · ' +
        esc(new Date(j.ts).toLocaleString()) + ' · ' + esc((j.kinds || []).join(' + ')) + '</small></div></div>';
    }).join('');
    $('#runs').innerHTML = html + localHtml || '<div class="empty">☁️<span>还没有云端任务，去「发现」提交一个</span></div>';
    var n = S.runs.filter(function (r) { return r.status !== 'completed'; }).length;
    $('#runBadge').hidden = !n; $('#runBadge').textContent = n;
  }
  $('#refreshRuns').onclick = function () { loadRuns(); toast('已刷新任务状态'); };

  /* ------------------------------------------------ 设置 */
  function copy(t) {
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).catch(function () {});
    else { var i = document.createElement('textarea'); i.value = t; document.body.appendChild(i); i.select();
      try { document.execCommand('copy'); } catch (e) {} i.remove(); }
  }
  $('#pat').value = get('bili_pat', '');
  $('#savePat').onclick = function () { set('bili_pat', $('#pat').value.trim()); toast('令牌只保存在这台设备，已生效'); };
  $('#clearPat').onclick = function () { set('bili_pat', ''); $('#pat').value = ''; toast('已清除'); };
  $('#copySite').onclick = function () { copy(SITE); toast('固定域名已复制：' + SITE); };
  $('#switchView').onclick = function () { var v = S.view === 'm' ? 'd' : 'm'; set('bili_view', v); location.href = BASE + 'app.html?v=' + v; };

  /* ------------------------------------------------ 启动 */
  initView();
  loadLib();
  loadRuns();
  setInterval(function () { loadLib(true); }, 30000);
  setInterval(loadRuns, 60000);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register(BASE + 'sw.js').catch(function () {});
  var hash = new URLSearchParams(location.hash.replace(/^#/, ''));
  if (hash.get('song')) setTimeout(function () {
    var it = S.lib.find(function (x) { return x.id === hash.get('song'); }); if (it) play(it);
  }, 800);
})();
