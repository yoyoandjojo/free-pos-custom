/* 免费收银系统自配版 · 实时同步层：桌面端/手机端/H5 共用
   模式判定：桌面版(内嵌门店服务) 或 经 http 打开(同源服务可用) → server 模式；否则 standalone(仅 localStorage)。
   server 模式下：服务端是唯一数据源；本地 save() 触发整库提交(三方合并)，WS 收到 db:changed 后热更新界面。 */
window.Sync = (function () {
  const S = window.Store;
  const COLLECTIONS = ['orders', 'tables', 'holds', 'reservations', 'tickets', 'audit', 'shifts', 'dishes', 'cats', 'areas', 'staff', 'promotions'];
  const LOCAL_ONLY = ['session', 'queue', 'configDrafts'];
  const listeners = {};
  const st = { mode: 'standalone', baseUrl: '', lanUrl: '', connected: false, rev: 0, baseRev: 0, clients: [], lastError: '', lastLatency: 0, pushes: 0, lastEvent: null };
  let ws = null, reconnectTimer = null, pushTimer = null, pushing = false, pendingPush = false, queuedRemote = null, lastSynced = null, pushedSnap = null;
  const clientId = 'cl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const pending = new Map(); let reqSeq = 0;

  function emit(evt, payload) { (listeners[evt] || []).slice().forEach(fn => { try { fn(payload); } catch (e) { console.error(e); } }); }
  function on(evt, fn) { (listeners[evt] = listeners[evt] || []).push(fn); }
  function off(evt, fn) { listeners[evt] = (listeners[evt] || []).filter(f => f !== fn); }
  function kind() { return window.CLIENT_KIND || 'desktop'; }

  /* 终端指纹：写入每条操作日志（操作终端 + 终端类型） */
  function terminalName() {
    const ua = navigator.userAgent;
    const os = /Windows/.test(ua) ? 'Windows' : /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'macOS' : 'Linux';
    const label = kind() === 'mobile' ? '手机端' : kind() === 'desktop' ? '桌面端' : kind();
    return label + ' · ' + os + ' · ' + (window.CLIENT_NAME || '') + ' ' + screen.width + '×' + screen.height + ' · ' + clientId.slice(-4);
  }

  /* ---------- 纯 JS SHA-256（standalone 模式本机计算审计哈希链；server 模式由服务端计算） ---------- */
  const sha256 = (function () {
    const K = [], H0 = [];
    for (let i = 0; i < 64; i++) { const f = Math.floor(Math.pow(2, 32) / Math.pow(Math.sin(i + 1), 2)); K[i] = f | 0; }
    for (let i = 0; i < 8; i++) H0[i] = (Math.pow(2, 32) * Math.pow(2, -0.5 - i / 8)) | 0;
    function utf8(s) { return unescape(encodeURIComponent(s)); }
    function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }
    return function (str) {
      const msg = utf8(str), L = msg.length, bitLen = L * 8;
      const words = []; let i = 0;
      for (; i < L - (L % 4); i += 4) words.push((msg.charCodeAt(i) << 24) | (msg.charCodeAt(i + 1) << 16) | (msg.charCodeAt(i + 2) << 8) | msg.charCodeAt(i + 3));
      switch (L % 4) { case 3: words.push((msg.charCodeAt(i) << 24) | (msg.charCodeAt(i + 1) << 16) | (msg.charCodeAt(i + 2) << 8) | 0x800000); break; case 2: words.push((msg.charCodeAt(i) << 24) | (msg.charCodeAt(i + 1) << 16) | 0x800000); break; case 1: words.push((msg.charCodeAt(i) << 24) | 0x800000); break; default: words.push(0x800000); }
      while (words.length % 16 !== 14) words.push(0);
      words.push(Math.floor(bitLen / 0x100000000), bitLen | 0);
      let H = H0.slice();
      for (let j = 0; j < words.length; j += 16) {
        const W = words.slice(j, j + 16); const old = H.slice();
        for (let k = 16; k < 64; k++) { const s0 = rotr(W[k - 15], 7) ^ rotr(W[k - 15], 18) ^ (W[k - 15] >>> 3), s1 = rotr(W[k - 2], 17) ^ rotr(W[k - 2], 19) ^ (W[k - 2] >>> 10); W.push((W[k - 16] + s0 + W[k - 7] + s1) | 0); }
        for (let k = 0; k < 64; k++) { const S1 = rotr(H[4], 6) ^ rotr(H[4], 11) ^ rotr(H[4], 25), ch = (H[4] & H[5]) ^ (~H[4] & H[6]), t1 = (H[7] + S1 + ch + K[k] + W[k]) | 0, S0 = rotr(H[0], 2) ^ rotr(H[0], 13) ^ rotr(H[0], 22), maj = (H[0] & H[1]) ^ (H[0] & H[2]) ^ (H[1] & H[2]), t2 = (S0 + maj) | 0; H = [(t1 + t2) | 0, H[0], H[1], H[2], (H[3] + t1) | 0, H[4], H[5], H[6]]; }
        for (let k = 0; k < 8; k++) H[k] = (H[k] + old[k]) | 0;
      }
      return H.map(x => ('00000000' + ((x >>> 0).toString(16))).slice(-8)).join('');
    };
  })();

  /* 提交时剔除本机专属字段：会话、离线队列、配置草稿、离线模拟开关 */
  function stripLocal(db) { const out = JSON.parse(JSON.stringify(db)); LOCAL_ONLY.forEach(k => delete out[k]); delete out.rev; if (out.settings) delete out.settings.offlineMode; return out; }
  function byId(list) { const m = new Map(); (list || []).forEach(r => { if (r && r.id != null) m.set(r.id, r); }); return m; }
  function snapshotOf(db) { const s = {}; COLLECTIONS.forEach(k => { s[k] = db[k]; }); Object.keys(db).forEach(k => { if (!COLLECTIONS.includes(k)) s[k] = db[k]; }); return s; }

  /* 记录级 updatedAt：与上次同步快照不同的记录自动打时间戳（业务代码无需关心），供服务端三方合并取新 */
  function stamp() {
    const db = S.get(); if (!db) return;
    const now = Date.now();
    COLLECTIONS.forEach(k => {
      if (k === 'audit') return;
      const arr = db[k]; if (!Array.isArray(arr)) return;
      const prev = lastSynced && Array.isArray(lastSynced[k]) ? byId(lastSynced[k]) : null;
      arr.forEach(r => {
        if (!r || r.id == null) return;
        const p = prev ? prev.get(r.id) : undefined;
        if (!prev || JSON.stringify(p) !== JSON.stringify(r)) { if (!p || r.updatedAt === p.updatedAt) r.updatedAt = now; }
      });
    });
  }

  async function detectBaseUrl() {
    try {
      if (window.desktop && window.desktop.syncInfo) { const i = await window.desktop.syncInfo(); if (i && i.ok) { st.lanUrl = i.url || i.localUrl; return i.localUrl; } return null; }
    } catch (e) { return null; }
    if (location.protocol.startsWith('http')) {
      try { const r = await fetch('/api/health', { cache: 'no-store' }); if (r.ok) { const j = await r.json().catch(() => ({})); st.lanUrl = (j.lanIp && j.port) ? 'http://' + j.lanIp + ':' + j.port : location.origin; return ''; } } catch (e) { /* 无服务 */ }
    }
    return null;
  }

  async function init() {
    const base = await detectBaseUrl();
    if (base === null) { st.mode = 'standalone'; finalizeLocalAudit(); emit('status', status()); return; }
    st.mode = 'server'; st.baseUrl = base;
    try {
      const r = await fetch(base + '/api/db', { cache: 'no-store' }).then(x => x.json());
      if (r.db) applyServer(r.db, r.rev, { initial: true });
      else { /* 服务端空库：用本机数据初始化 */ await push(true); }
    } catch (e) { st.lastError = e.message; }
    connect();
    emit('status', status());
  }

  function connect() {
    if (st.mode !== 'server' || ws) return;
    const url = st.baseUrl.replace(/^http/, 'ws') + '/ws?kind=' + encodeURIComponent(kind()) + '&name=' + encodeURIComponent((S.get().session || {}).name || '') + '&terminal=' + encodeURIComponent(terminalName());
    try { ws = new WebSocket(url); } catch (e) { ws = null; setTimeout(connect, 2000); return; }
    ws.onopen = () => { st.connected = true; st.lastError = ''; emit('status', status()); };
    ws.onmessage = e => {
      let m; try { m = JSON.parse(e.data); } catch (err) { return; }
      if (m.type === 'hello') applyServer(m.db, m.rev, { hello: true });
      else if (m.type === 'db:changed') remoteChange(m);
      else if (m.type === 'clients') { st.clients = m.clients || []; emit('clients', st.clients); emit('status', status()); }
      else if (m.type === 'op:result') { const p = pending.get(m.reqId); if (p) { pending.delete(m.reqId); m.result && m.result.error ? p.reject(Object.assign(new Error(m.result.error), m.result)) : p.resolve(m.result); } }
      else if (m.type === 'pong') { st.lastLatency = Date.now() - m.t; }
    };
    ws.onclose = () => { st.connected = false; ws = null; emit('status', status()); clearTimeout(reconnectTimer); reconnectTimer = setTimeout(connect, 1500); };
    ws.onerror = () => { /* onclose 会处理重连 */ };
  }
  /* 单一心跳定时器：测延迟并保活（重连不会重复创建） */
  setInterval(() => { if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify({ type: 'ping', t: Date.now() })); } catch (e) { /* 忽略 */ } } }, 25000);

  function remoteChange(m) {
    if (pushing) { queuedRemote = m; return; }   // 提交中：等提交完成后再应用，避免覆盖本地未发送的编辑
    applyServer(m.db, m.rev, { event: m.event });
  }

  function applyServer(db, rev, opts) {
    if (!db) return;
    opts = opts || {};
    if (opts.event) st.lastEvent = opts.event;
    S.replaceDb(db, { silent: !!(opts.afterPush && !opts.event) });
    st.rev = rev; st.baseRev = rev; lastSynced = snapshotOf(db); pushedSnap = null;
    emit('remote', { rev, event: opts.event || null });
    emit('status', status());
  }

  function schedulePush(delay) {
    if (st.mode !== 'server') return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => push(), delay == null ? 120 : delay);
  }

  async function push(initial) {
    if (st.mode !== 'server') return;
    if (pushing) { pendingPush = true; return; }
    if (!initial && S.isOffline()) { pendingPush = true; return; }
    pushing = true;
    const t0 = Date.now();
    try {
      stamp();
      const payload = stripLocal(S.get());
      const body = JSON.stringify({ baseRev: initial ? 0 : st.baseRev, db: payload, clientId });
      pushedSnap = snapshotOf(payload);
      const r = await fetch(st.baseUrl + '/api/db', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }).then(x => x.json());
      if (r.ok) {
        st.pushes++; st.lastLatency = Date.now() - t0;
        st.baseRev = r.rev; st.rev = r.rev;
        const serverDb = r.db || payload;
        lastSynced = snapshotOf(serverDb);
        /* 提交期间本地若有新编辑 → 不用服务端库覆盖，直接再推一次 */
        const changedDuringPush = !initial && pushedSnap && JSON.stringify(snapshotOf(stripLocal(S.get()))) !== JSON.stringify(pushedSnap);
        if (!changedDuringPush) S.replaceDb(serverDb, { silent: true });
        else pendingPush = true;
      } else st.lastError = r.error || '提交失败';
    } catch (e) { st.lastError = e.message; pendingPush = true; }
    pushing = false; pushedSnap = null;
    if (pendingPush) { pendingPush = false; schedulePush(80); }
    else if (queuedRemote) { const m = queuedRemote; queuedRemote = null; applyServer(m.db, m.rev, { event: m.event }); }
    emit('status', status());
  }

  /* 原子操作（排队叫号/远程打印）：server 模式走服务端保证多端并发安全；standalone 本地执行 */
  function op(name, payload) {
    payload = Object.assign({}, payload || {}, { user: (S.get().session || {}).name || '员工', role: (S.get().session || {}).role || '', terminal: terminalName(), client: kind() });
    if (st.mode === 'server' && st.connected && ws && ws.readyState === 1) {
      return new Promise((resolve, reject) => { const reqId = 'r' + (++reqSeq); pending.set(reqId, { resolve, reject }); ws.send(JSON.stringify({ type: 'op', name, payload, reqId })); setTimeout(() => { if (pending.has(reqId)) { pending.delete(reqId); reject(new Error('操作超时')); } }, 8000); });
    }
    if (st.mode === 'server') return fetch(st.baseUrl + '/api/op', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, payload }) }).then(x => x.json()).then(r => { if (r.error) throw Object.assign(new Error(r.error), r); return r; });
    return Promise.resolve().then(() => {
      if (name === 'print.kot' || name === 'print.receipt') return { ok: false, error: '当前为单机模式，请在收银端打印' };
      if (String(name).startsWith('sv.')) {
        /* 单机模式：储值卡操作在本地原子执行；无短信网关，通知按模拟发送记录 */
        const r = window.SharedOps.svOp(S.get(), name, payload);
        if (r && r.error) throw Object.assign(new Error(r.error), r);
        if (r.log && r.log.sms && r.log.sms.status === 'pending') r.log.sms = Object.assign(r.log.sms, { status: 'sent', provider: 'mock-standalone', at: window.SharedOps.nowStr() });
        S.save(); S.emit('change', { local: true }); return r;
      }
      const r = window.SharedOps.queueOp(S.get(), name, payload); if (r && r.error) throw Object.assign(new Error(r.error), r); S.save(); return r;
    });
  }

  /* standalone 模式：本机计算审计哈希链 */
  function auditBody(e) { return [e.seq, e.time, e.user, e.role || '', e.terminal || '', e.client || '', e.action, e.detail || ''].join('|'); }
  function finalizeLocalAudit() {
    const db = S.get(); if (!db || !db.audit) return;
    const done = db.audit.filter(e => e.hash && e.seq).sort((a, b) => a.seq - b.seq);
    const fresh = db.audit.filter(e => !(e.hash && e.seq)).sort((a, b) => String(a.time).localeCompare(String(b.time)));
    let prev = done.length ? done[done.length - 1].hash : '', seq = done.length ? done[done.length - 1].seq : 0;
    fresh.forEach(e => { seq += 1; e.seq = seq; e.hash = sha256(prev + auditBody(e)); prev = e.hash; });
    db.audit = done.concat(fresh);
  }
  function verifyLocal(list) {
    const arr = list || (S.get().audit || []); const l = arr.slice().sort((a, b) => a.seq - b.seq);
    let prev = '', seq = 0;
    for (const e of l) { seq += 1; if (e.seq !== seq) return { ok: false, at: seq, reason: '序号断裂' }; const h = sha256(prev + auditBody(e)); if (e.hash !== h) return { ok: false, at: seq, reason: '哈希不匹配（记录被篡改）' }; prev = e.hash; }
    return { ok: true, count: seq };
  }

  function status() { return { mode: st.mode, connected: st.connected, rev: st.rev, clients: st.clients.length, clientList: st.clients, url: st.lanUrl || st.baseUrl, localUrl: st.baseUrl, pushes: st.pushes, latency: st.lastLatency, error: st.lastError, offline: S.isOffline(), pendingPush: pendingPush || pushing, terminal: terminalName(), lastEvent: st.lastEvent }; }

  S.on('net', () => { if (!S.isOffline()) schedulePush(100); });

  return { init, push, schedulePush, op, status, on, off, emit, kind, terminalName, clientId, sha256, verifyLocal, finalizeLocalAudit, get mode() { return st.mode; } };
})();
