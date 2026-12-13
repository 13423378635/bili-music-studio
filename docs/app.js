/* BiliMusic Studio 云端版 —— 纯静态前端，数据在 GitHub Pages / Actions 上 */
(function () {
  'use strict';
  var BASE = location.pathname.replace(/app\.html?$/, '');          // /bili-music-studio/
  var OWNER = '13423378635', REPO = 'bili-music-studio';
  var REPO_API = 'https://api.github.com/repos/' + OWNER + '/' + REPO;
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
            shuffle: false, loop: false, showingVideo: false, lastCount: -1, runs: [],
            dest: get('bili_dest', 'cloud'), known: {}, knownReady: false,
            preview: [], picked: new Set(), localOk: false, previewOrigin: 'local' };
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

  /* ------------------------------------------------ 下载到本机 / 设备 */
  function cleanName(it) {
    return String(it.song || it.title || it.name || 'song')
      .replace(/[\\/:*?"<>|\r\n]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 60) || 'song';
  }
  function saveToDevice(url, name) {
    return fetch(url, { cache: 'force-cache' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.blob();
    }).then(function (b) {
      var u = URL.createObjectURL(b), a = document.createElement('a');
      a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(u); }, 60000);
      return b.size;
    }).catch(function (e) { toast('下载失败：' + e.message); return 0; });
  }
  function downloadItem(it, withLyrics) {
    if (!it || !it.url) return Promise.resolve(0);
    var ext = String(it.url).split('.').pop().toLowerCase() || (it.kind === 'mp3' ? 'mp3' : 'mp4');
    var nm = cleanName(it) + '-' + (it.name || it.id) + '.' + ext;
    return saveToDevice(relative(it.url), nm).then(function (n) {
      if (n && withLyrics && it.lyrics)
        return saveToDevice(relative(it.lyrics), cleanName(it) + '-' + (it.name || it.id) + '.lrc');
      return n;
    });
  }
  function chainDownload(items) {
    var i = 0;
    function step() {
      if (i >= items.length) { toast('💾 已保存到本设备：' + items.length + ' 个文件'); return; }
      var it = items[i++];
      downloadItem(it, true).then(function () { setTimeout(step, 350); });
    }
    step();
  }
  function getPending() { try { return JSON.parse(get('bili_pending', '[]')); } catch (e) { return []; } }
  function setPending(a) { set('bili_pending', JSON.stringify(a.slice(-10))); }
  function flushPending() {
    // 本机一上线，把网页离线时排的队交给软件，之后软件自己补下，网页不用管
    var q = getPending();
    if (!q.length || !S.localOk) return;
    fetch(localBase() + '/api/cloud-queue', { method: 'POST', mode: 'cors',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: q.map(function (j) {
        return { target: j.target, kinds: j.kinds || ['mp3'], ts: j.ts };
      }) }) }).then(function () { setPending([]); }).catch(function () {});
  }
  /* 云端取回：优先让本机软件直接把文件存进 music/，全程不跳网页、不弹浏览器下载 */
  function pullToSoftware(items, quiet) {
    if (!items || !items.length) return;
    return fetch(localBase() + '/api/cloud-pull', {
      method: 'POST', mode: 'cors', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: items.map(function (x) { return x.id; }),
                             limit: Math.min(items.length, 8) })
    }).then(check).then(function () {
      toast('☁️ 已交给本机软件，直接存进曲库（不跳转）');
      return true;
    }).catch(function () {
      if (quiet) {
        toast('☁️ 已存云端；本机软件上线后会自动取回存进曲库');
        return false;
      }
      toast('本机软件不在线，改为在当前页面保存到设备');
      chainDownload(items);
      return false;
    });
  }

  function localBase() { return (get('bili_local', 'http://127.0.0.1:8777') || '').replace(/\/+$/, ''); }
  function localState(txt, ok) {
    ['#localState', '#localState2'].forEach(function (s) { if ($(s)) $(s).textContent = txt; });
  }
  function probeLocal() {
    var base = localBase();
    if (!/^https?:\/\//.test(base)) { localState('地址无效'); return Promise.resolve(false); }
    var ctl = new AbortController(), timer = setTimeout(function () { ctl.abort(); }, 2000);
    return fetch(base + '/api/ping?t=' + Date.now(), { signal: ctl.signal, mode: 'cors' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        clearTimeout(timer);
        var ok = !!(d && d.ok);
        localState(ok ? '在线 · 可直接存到电脑硬盘' : '未检测到（云端下好后软件自动取回）', ok);
        if (ok) flushPending();
        return ok;
      }).catch(function () {
        clearTimeout(timer);
        localState('未检测到（云端下好后软件自动取回）');
        return false;
      });
  }
  function check(r) { return r.json().then(function (d) {
    if (!r.ok || d.error) throw new Error(d.error || ('HTTP ' + r.status)); return d; }); }
  function localDownload(p) {
    var base = localBase(), hd = { 'Content-Type': 'application/json' };
    return fetch(base + '/api/resolve', { method: 'POST', headers: hd, mode: 'cors',
                 body: JSON.stringify({ target: p.target }) }).then(check)
      .then(function (d) {
        var items = (d.items || []).slice(0, 3);
        if (!items.length) throw new Error('本机没有解析到内容');
        return fetch(base + '/api/download', { method: 'POST', headers: hd, mode: 'cors',
          body: JSON.stringify({ items: items, kinds: p.kinds }) }).then(check);
      }).then(function (d) {
        toast('💾 已交给本机下载 ' + (d.ids || []).length + ' 个任务，文件会存到电脑硬盘');
        go('task');
        return true;
      });
  }

  /* ------------------------------------------------ 曲库 */
  function loadLib(quiet) {
    return fetch(LIB_URL + '?t=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) {
        S.lib = (d && d.items) || [];
        var freshIds = S.lib.map(function (x) { return x.id; }).filter(function (i) { return !S.known[i]; });
        var known = {}; S.lib.forEach(function (x) { known[x.id] = 1; }); S.known = known;
        if (S.knownReady && freshIds.length && getPending().length) {
          setPending([]);
          var adds = S.lib.filter(function (x) { return freshIds.indexOf(x.id) >= 0; });
          pullToSoftware(adds, true);
        }
        S.knownReady = true;
        var freshCount = S.lastCount >= 0 && S.lib.length > S.lastCount;
        S.lastCount = S.lib.length;
        $('#cloudDot').className = 'dot ok';
        $('#cloudTxt').textContent = '云端在线 · ' + S.lib.length + ' 首';
        renderLib(); renderStat(d); renderCovers();
        if (freshCount) toast('☁️ 云端曲库已更新：' + S.lib.length + ' 首');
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
        '<span class="sz">' + sizeof(x.size) + '</span>' +
        '<button class="dl" title="取回到本机软件曲库" data-dl="' + S.lib.indexOf(x) + '">⬇</button></div>';
    }).join('');
    $$('#liblist .track').forEach(function (el) {
      el.onclick = function () { play(S.lib[+el.dataset.i]); };
    });
    $$('#liblist .dl').forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        pullToSoftware([S.lib[+b.dataset.dl]]);
      };
    });
  }
  $('#dlAll').onclick = function () {
    var list = libFiltered();
    if (!list.length) { toast('当前列表是空的'); return; }
    if (list.length > 8) { toast('一次最多 8 个，请先用筛选缩小范围'); return; }
    pullToSoftware(list);
  };
  $('#dlCur').onclick = function () {
    if (!S.cur) { toast('先播一首'); return; }
    pullToSoftware([S.cur]);
  };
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

  /* ------------------------------------------------ 搜索预览：列出可下载的结果 */
  function showPreview(items, origin, err) {
    S.preview = (items || []).slice(0, 30);
    S.picked.clear();
    S.previewOrigin = origin || 'local';
    renderPreview();
    $('#previewLocal').hidden = $('#previewCloud').hidden = !S.preview.length;
    $('#previewInfo').textContent = err
      ? ('云端解析失败：' + err)
      : (S.preview.length
          ? ('找到 ' + S.preview.length + ' 条 · 点卡片勾选，再选下载方式')
          : '没找到内容，换个关键词试试');
  }
  function pollCloudSearch(id, target) {
    var tries = 0, max = 90;   // 最多约 4.5 分钟（Actions 冷启动 + Pages 发布）
    $('#previewInfo').textContent = '本机离线，已提交云端搜索 · 等待结果…';
    var timer = setInterval(function () {
      tries++;
      fetch(BASE + 'cloud/search/' + encodeURIComponent(id) + '.json?t=' + Date.now(),
            { cache: 'no-store' }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (d) {
        if (!d || !d.updated) throw new Error('尚未生成');
        clearInterval(timer);
        showPreview(d.items, 'cloud', d.error);
      }).catch(function () {
        if (tries >= max) {
          clearInterval(timer);
          $('#previewInfo').textContent = '云端搜索超时，请稍后重试或打开本机软件再搜';
        }
      });
    }, 3000);
  }
  function cloudSearch(t) {
    var token = get('bili_pat', '').trim();
    if (!token) {
      $('#previewInfo').textContent = '本机软件不在线；云端搜索需要在「设置」填一次 GitHub 令牌（只存本机浏览器，不跳转）。';
      toast('打开下面的「设置」填一次令牌即可离线搜索');
      return;
    }
    var id = 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    fetch(REPO_API + '/actions/workflows/cloud-search.yml/dispatches', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Accept': 'application/vnd.github+json',
                 'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28' },
      body: JSON.stringify({ ref: 'main', inputs: { query: t.slice(0, 200), token: id } })
    }).then(function (r) {
      if (r.status === 204) pollCloudSearch(id, t);
      else return r.json().then(function (d) { throw new Error(d.message || ('HTTP ' + r.status)); });
    }).catch(function (e) {
      $('#previewInfo').textContent = '云端搜索提交失败：' + e.message;
    });
  }
  function preview() {
    var t = ($('#target').value || '').trim();
    if (!t) { toast('先输入歌名或粘贴 B 站链接'); return; }
    $('#previewInfo').textContent = '正在解析…';
    probeLocal().then(function (ok) {
      S.localOk = ok;
      if (!ok) { cloudSearch(t); return; }
      return fetch(localBase() + '/api/resolve', {
        method: 'POST', mode: 'cors', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: t })
      }).then(check).then(function (d) {
        showPreview(d.items || [], 'local', '');
      }).catch(function (e) {
        $('#previewInfo').textContent = '本机解析失败：' + e.message + '，可尝试云端搜索';
      });
    });
  }
  function pvCoverUrl(it) {
    if (!it.cover) return '';
    return S.previewOrigin === 'local'
      ? localBase() + '/api/proxycover?u=' + encodeURIComponent(it.cover)
      : it.cover;   // 云端结果直接引用 B 站图床（https）
  }
  function renderPreview() {
    $('#previewList').innerHTML = S.preview.map(function (it, i) {
      var pic = it.cover
        ? '<img src="' + esc(pvCoverUrl(it)) + '" onerror="this.parentNode.textContent=\'♫\'">'
        : '♫';
      return '<div class="pvcard' + (S.picked.has(i) ? ' picked' : '') + '" data-i="' + i + '">' +
        '<div class="pvpic">' + pic + '</div>' +
        '<div class="pvtx"><b>' + esc(it.title || '') + '</b><small>' +
        esc(it.author || 'B 站') + ' · ' + esc(it.bvid || (it.page ? 'P' + it.page : '')) +
        ' · ' + esc(it.duration_text || fmt(it.duration || 0)) + '</small></div>' +
        '<span class="pvmk">✓</span>' +
        '<button class="pvgo" data-go="' + i + '" title="直接下载这一条">⬇</button></div>';
    }).join('');
    $$('#previewList .pvgo').forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        oneClick(S.preview[+b.dataset.go]);
      };
    });
    $$('#previewList .pvcard').forEach(function (el) {
      el.onclick = function () {
        var i = +el.dataset.i;
        if (S.picked.has(i)) S.picked.delete(i); else S.picked.add(i);
        el.classList.toggle('picked', S.picked.has(i));
        var n = S.picked.size;
        $('#previewLocal').hidden = !n || !S.localOk;
        $('#previewCloud').hidden = !n;
        $('#previewInfo').textContent = n ? ('已选 ' + n + ' 条 · 选下面的下载方式') : '点卡片勾选要下载的内容';
      };
    });
  }
  function selectedItems() { return S.preview.filter(function (_, i) { return S.picked.has(i); }); }
  /* 一键下载：不弹确认、不选目标 —— 本机在线直接存软件曲库，离线交云端再自动取回 */
  function oneClick(it) {
    if (!it) return;
    var p = { target: it.bvid ? ('https://www.bilibili.com/video/' + it.bvid) : it.url,
              kinds: kinds(), limit: 1, ts: Date.now(), v: 1 };
    remember(p);
    if (S.localOk) {
      fetch(localBase() + '/api/download', { method: 'POST', mode: 'cors',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: [it], kinds: kinds() }) })
        .then(check).then(function () { toast('⬇ 已开始下载，完成后自动进曲库'); })
        .catch(function (e) { cloudSubmit(p, true); toast('本机Download失败，已转云端：' + e.message); });
      return;
    }
    cloudSubmit(p, true);
  }
  function previewDownload(toCloud) {
    var items = selectedItems();
    if (!items.length) { toast('先点卡片勾选要下载的内容'); return; }
    if (!toCloud) {
      if (!S.localOk) { toast('本机软件不在线，请选「提交选中到云端」'); return; }
      // 精确下载勾选的条目，不重新按关键词解析，避免选的和下的不一致
      fetch(localBase() + '/api/download', { method: 'POST', mode: 'cors',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: items, kinds: kinds() }) })
        .then(check).then(function (d) {
          toast('💾 已把 ' + (d.ids || []).length + ' 个任务交给本机软件，直接存进曲库');
          go('task');
        }).catch(function (e) { toast('下载失败：' + e.message); });
      return;
    }
    var list = items.slice(0, 8);
    list.forEach(function (it, idx) {
      setTimeout(function () {
        var p = { target: it.bvid ? ('https://www.bilibili.com/video/' + it.bvid) : it.url,
                  kinds: kinds(), limit: 1, ts: Date.now(), v: 1 };
        remember(p);
        cloudSubmit(p, false);
        $('#previewInfo').textContent = '已提交 ' + (idx + 1) + '/' + list.length + ' 条到云端';
      }, idx * 900);
    });
    toast('正在逐条提交 ' + list.length + ' 条到云端');
  }
  $('#previewBtn').onclick = preview;
  $('#previewLocal').onclick = function () { previewDownload(false); };
  $('#previewCloud').onclick = function () { previewDownload(true); };
  $('#target').addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); preview(); }
  });

  /* ------------------------------------------------ 首页封面墙 */
  function renderCovers() {
    // 同一首歌的 MP3 / MP4 / 可视化会占满封面墙，按歌名去重
    var seen = {}, list = [];
    S.lib.filter(function (x) { return x.cover; }).forEach(function (x) {
      var key = String(x.song || x.title || x.name || '').toLowerCase();
      if (seen[key]) return;
      seen[key] = 1; list.push(x);
    });
    var items = list.slice(0, 8);
    $('#coverWall').innerHTML = items.map(function (x) {
      return '<button class="covtile" data-i="' + S.lib.indexOf(x) + '">' +
        '<img loading="lazy" src="' + esc(relative(x.cover)) + '" onerror="this.style.opacity=\'0\'">' +
        '<span>' + esc(x.song || x.title || x.name || '') + '</span></button>';
    }).join('') || '<div class="empty">☁️<span>还没有带封面的歌曲，下载后这里会自动显示</span></div>';
    $$('#coverWall .covtile').forEach(function (b) {
      b.onclick = function () { var it = S.lib[+b.dataset.i]; if (it) { play(it); go('play'); } };
    });
  }
  $('#refreshCovers').onclick = function () { loadLib(); toast('封面墙已刷新'); };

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
  function setDest(d) {
    S.dest = d === 'device' ? 'device' : 'cloud';
    set('bili_dest', S.dest);
    $$('#dest button').forEach(function (b) { b.classList.toggle('on', b.dataset.d === S.dest); });
    $('#submitJob').textContent = S.dest === 'cloud' ? '云端下载' : '下载到本机';
    $('#submitNote').textContent = S.dest === 'cloud'
      ? '云端任务约 1–3 分钟完成，提交与取回都在应用内进行，不会跳转网页。'
      : '优先直接存到运行 BiliMusic Studio 的电脑；电脑没开时先由云端下载，软件会自动把新歌取回并存进曲库。';
    if (S.dest === 'device') probeLocal();
  }
  $$('#dest button').forEach(function (b) { b.onclick = function () { setDest(b.dataset.d); }; });

  var submitting = false;
  function submit() {
    if (submitting) return;
    var target = ($('#target').value || '').trim();
    if (!target) { toast('先输入歌名或粘贴 B 站链接'); return; }
    // 一次点击只处理一次（防连点），不弹确认、不选目标
    var sig = target + '|' + Math.floor(Date.now() / 10000);
    if (get('bili_last_submit', '') === sig) return;
    set('bili_last_submit', sig);
    submitting = true;
    setTimeout(function () { submitting = false; }, 5000);
    var p = payload(target);
    remember(p);
    // 智能一键：本机在线就直接存进软件，离线则交云端，用户什么都不用选
    probeLocal().then(function (ok) {
      if (ok) return localDownload(p).then(function () { return true; });
      return false;
    }).then(function (done) {
      if (done) return;
      setPending(getPending().concat([{ ts: p.ts, target: p.target }]));
      cloudSubmit(p, true);
    }).catch(function (e) {
      setPending(getPending().concat([{ ts: p.ts, target: p.target }]));
      cloudSubmit(p, true);
    });
  }
  function submitViaLocal(p, okMsg) {
    // 本机软件里有令牌，由它代为提交：仍在应用内完成，不打开 GitHub 网页
    return fetch(localBase() + '/api/cloud-submit', {
      method: 'POST', mode: 'cors', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: p.target, kinds: p.kinds })
    }).then(check).then(function () {
      toast(okMsg); go('task'); setTimeout(loadRuns, 2500);
    });
  }
  function cloudSubmit(p, autoDevice) {
    var token = get('bili_pat', '').trim();
    var okMsg = autoDevice ? '☁️ 云端任务已提交，完成后由本机软件自动取回存进曲库'
                           : '☁️ 云端任务已提交，约 1–3 分钟出结果';
    if (!token) return submitViaLocal(p, okMsg).catch(function () { inAppAsk(p); });
    return fetch(REPO_API + '/actions/workflows/cloud.yml/dispatches', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Accept': 'application/vnd.github+json',
                 'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28' },
      body: JSON.stringify({ ref: 'main', inputs: { target: p.target, kinds: p.kinds.join(','), limit: '3' } })
    }).then(function (r) {
      if (r.status === 204) { toast(okMsg); go('task'); setTimeout(loadRuns, 2500); }
      else return r.json().then(function (d) { throw new Error(d.message || ('HTTP ' + r.status)); });
    }).catch(function (e) {
      toast('直接提交失败（' + e.message + '），尝试本机软件代提交');
      return submitViaLocal(p, okMsg).catch(function () { inAppAsk(p); });
    });
  }
  function inAppAsk(p) {
    // 不跳页、不弹窗、不要求输入：任务排到本机，软件上线后自动补下
    setPending(getPending().concat([{ ts: p.ts, target: p.target }]));
    toast('已排队，本机软件启动后会自动下载，无需操作');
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
    var pend = getPending().slice(-3).map(function (j) {
      return '<div class="run"><span class="st in_progress"></span><div class="tx"><b>💾 待存到本设备：' +
        esc(j.target) + '</b><small>云端完成后由本机软件自动取回，直接存进曲库</small></div></div>';
    }).join('');
    $('#runs').innerHTML = pend + html + localHtml || '<div class="empty">☁️<span>还没有云端任务，去「发现」提交一个</span></div>';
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
  $('#localUrl').value = localBase();
  $('#saveLocal').onclick = function () {
    var v = ($('#localUrl').value || '').trim().replace(/\/+$/, '');
    set('bili_local', v || 'http://127.0.0.1:8777');
    localState('检测中…');
    probeLocal().then(function (ok) { toast(ok ? '💾 本机服务在线，可以直接下载到电脑' : '没检测到本机服务，将自动走云端再存设备'); });
  };
  $('#switchView').onclick = function () { var v = S.view === 'm' ? 'd' : 'm'; set('bili_view', v); location.href = BASE + 'app.html?v=' + v; };

  /* ------------------------------------------------ 启动 */
  initView();
  setDest(S.dest);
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
