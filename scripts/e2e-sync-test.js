/* 全链路联调测试（跨终端数据一致性 / 并发合并 / 订单流转 / 排队叫号 / 扫码点餐 / 审计链 / 高并发 / 持久化）
   做法：以子进程启动独立门店同步服务（临时数据文件）→ 桌面端 / 手机端 / 大屏三个 WebSocket 终端接入 → 按真实客户端协议
   （HTTP POST /api/db 提交、WS op 原子操作、公开扫码接口）执行用例，逐项输出 PASS / FAIL，退出码非 0 表示存在失败。
   运行：node scripts/e2e-sync-test.js   （E2E_KEEP=1 可保留临时数据文件） */
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const { verifyAudit } = require('../electron/store-server.js');

const ROOT = path.join(__dirname, '..');
const PORT0 = 8799;
const dbFile = process.env.E2E_KEEP ? path.join(os.tmpdir(), 'freepos-e2e-keep.json') : path.join(os.tmpdir(), 'freepos-e2e-' + Date.now() + '.json');
try { fs.unlinkSync(dbFile); } catch (e) { /* 文件不存在属正常 */ }

/* ---------- 结果记录 ---------- */
const results = [];
let failures = 0;
function check(name, ok, detail) { results.push({ name, ok: !!ok, detail: detail || '' }); if (!ok) failures++; console.log((ok ? '  PASS ' : '  FAIL ') + name + (detail ? '  — ' + detail : '')); return !!ok; }
function section(t) { console.log('\n=== ' + t + ' ==='); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pad = (n, w) => String(n).padStart(w || 2, '0');
function nowStr() { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); }
const seed = require('../js/data.js');

/* ---------- HTTP 工具（不跟随 302，便于校验跳转） ---------- */
let port = PORT0;
function req(method, p, body) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: body ? { 'Content-Type': 'application/json' } : {} }, res => {
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => {
        const buf = Buffer.concat(chunks), text = buf.toString('utf8');
        let json = null; try { json = JSON.parse(text); } catch (e) { /* 非 JSON 响应 */ }
        resolve({ status: res.statusCode, headers: res.headers, buf, text, json });
      });
    });
    r.on('error', reject);
    if (body) r.write(JSON.stringify(body));
    r.end();
  });
}
const get = p => req('GET', p);
const post = (p, body) => req('POST', p, body);

/* ---------- 启动独立服务（端口占用自动顺延，从启动日志解析真实端口） ---------- */
function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'electron', 'server.js'), '--port=' + PORT0], { cwd: ROOT, windowsHide: true, env: Object.assign({}, process.env, { STORE_DB: dbFile }) });
    let out = '', done = false;
    const onData = d => { out += d.toString(); const m = /已启动：https?:\/\/[\d.]+:(\d+)/.exec(out); if (m && !done) { done = true; resolve({ child, port: +m[1] }); } };
    child.stdout.on('data', onData);
    child.stderr.on('data', d => process.stderr.write('[server] ' + d));
    child.on('exit', code => { if (!done) { done = true; reject(new Error('服务提前退出 code=' + code + '\n' + out)); } });
    setTimeout(() => { if (!done) { done = true; child.kill(); reject(new Error('服务启动超时\n' + out)); } }, 20000);
  });
}

/* ---------- 终端客户端（与 js/sync.js 行为一致：hello 全量、db:changed 替换、op 走 reqId） ---------- */
let reqSeq = 0;
class Client {
  constructor(kind, name, terminal, light) { this.kind = kind; this.name = name; this.terminal = terminal; this.light = !!light; this.ws = null; this.db = null; this.rev = 0; this.clients = []; this.events = []; this.dbChanged = 0; this.pending = new Map(); this.waiters = []; }
  connect() {
    return new Promise((resolve, reject) => {
      const ws = this.ws = new WebSocket('ws://127.0.0.1:' + port + '/ws?kind=' + this.kind + '&name=' + encodeURIComponent(this.name) + '&terminal=' + encodeURIComponent(this.terminal));
      const timer = setTimeout(() => reject(new Error('WS 连接超时')), 8000);
      ws.on('message', data => {
        const s = data.toString();
        if (s.charCodeAt(0) !== 123) return;
        /* 轻量客户端（压测用）只处理 op:result，跳过整库广播的解析 */
        if (s.startsWith('{"type":"db:changed"')) { this.dbChanged++; if (this.light) return; }
        let m; try { m = JSON.parse(s); } catch (e) { return; }
        if (m.type === 'hello') { this.db = m.db; this.rev = m.rev; this.id = m.id; this.clients = m.clients || []; clearTimeout(timer); return resolve(this); }
        if (m.type === 'db:changed') {
          this.db = m.db; this.rev = m.rev; if (m.clients) this.clients = m.clients; this.events.push(m);
          this.waiters = this.waiters.filter(w => { if (w.pred(m)) { w.resolve(m); return false; } return true; });
        } else if (m.type === 'clients') this.clients = m.clients || [];
        else if (m.type === 'op:result') { const p = this.pending.get(m.reqId); if (p) { this.pending.delete(m.reqId); (m.result && m.result.error) ? p.reject(Object.assign(new Error(m.result.error), m.result)) : p.resolve(m.result); } }
        else if (m.type === 'submitted') { const p = this.pending.get(m.reqId) || this.pending.get('s' + this.submitSeq); if (p) { this.pending.delete(m.reqId); this.pending.delete('s' + this.submitSeq); (m.result && m.result.error) ? p.reject(new Error(m.result.error)) : p.resolve(m); } }
      });
      ws.on('error', e => { clearTimeout(timer); reject(e); });
    });
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  /* 原子操作：排队叫号 / 划菜 / 远程打印 */
  op(name, payload) {
    const reqId = 't' + (++reqSeq);
    return new Promise((resolve, reject) => {
      this.pending.set(reqId, { resolve, reject });
      this.send({ type: 'op', name, payload: payload || {}, reqId });
      setTimeout(() => { if (this.pending.has(reqId)) { this.pending.delete(reqId); reject(new Error('操作超时 ' + name)); } }, 15000);
    });
  }
  /* WS 整库提交（基于本端当前 rev 作为 baseRev，服务端做三方合并） */
  submit(mutate) {
    const db = JSON.parse(JSON.stringify(this.db)); mutate(db); const baseRev = this.rev; const reqId = 's' + (this.submitSeq = (this.submitSeq || 0) + 1);
    return new Promise((resolve, reject) => {
      this.pending.set(reqId, { resolve, reject });
      this.send({ type: 'submit', baseRev, db, reqId });
      setTimeout(() => { if (this.pending.has(reqId)) { this.pending.delete(reqId); reject(new Error('提交超时')); } }, 15000);
    });
  }
  /* HTTP 整库提交（桌面端 / 手机端实际采用的通道） */
  httpSubmit(mutate) {
    const db = JSON.parse(JSON.stringify(this.db)); mutate(db);
    return post('/api/db', { baseRev: this.rev, db, clientId: this.kind }).then(r => {
      if (!r.json || !r.json.ok) throw new Error('HTTP 提交失败 ' + r.text.slice(0, 120));
      return this.waitRev(r.json.rev).then(() => r.json);
    });
  }
  waitEv(pred, timeout) { const hit = this.events.find(pred); if (hit) return Promise.resolve(hit); return new Promise((resolve, reject) => { const w = { pred, resolve }; this.waiters.push(w); setTimeout(() => { const i = this.waiters.indexOf(w); if (i >= 0) { this.waiters.splice(i, 1); reject(new Error('等待事件超时')); } }, timeout || 10000); }); }
  waitRev(rev, timeout) { return this.rev >= rev ? Promise.resolve() : this.waitEv(m => m.rev >= rev, timeout); }
  close() { try { this.ws.close(); } catch (e) { /* 忽略 */ } }
}

/* ---------- 主流程 ---------- */
(async () => {
  const t0 = Date.now();
  let srv = null, srv2 = null;
  const clients = [];
  try {
    section('0. 启动门店同步服务');
    const s = await startServer(); srv = s.child; port = s.port;
    const h = await get('/api/health');
    check('服务健康检查（端口 ' + port + '）', h.json && h.json.ok && h.json.initialized === true && h.json.rev === 1, 'rev=' + (h.json && h.json.rev));

    section('A. 静态资源与扫码入口');
    const desktop = await new Client('desktop', '王店长', '收银台-01').connect(); clients.push(desktop);
    const qr = (desktop.db.tables.find(t => t.id === 'l01') || {}).qr;
    const statics = ['/index.html', '/mobile/index.html', '/mobile/kind.js', '/mobile/app.js', '/mobile/app-ext.js', '/mobile/app.css', '/h5/index.html?t=' + encodeURIComponent(qr), '/h5/app.js', '/h5/app.css', '/screen/queue.html', '/screen/queue.js', '/screen/kitchen.html', '/screen/kitchen.js', '/js/data.js', '/js/shared-ops.js', '/js/store.js', '/js/sync.js'];
    let stOk = true, stDetail = [];
    for (const p of statics) { const r = await get(p); if (r.status !== 200 || !r.buf.length) { stOk = false; stDetail.push(p + '=' + r.status); } }
    check('桌面 / 手机 / H5 / 大屏 静态文件全部 200（' + statics.length + ' 个）', stOk, stOk ? '' : stDetail.join(', '));
    const png = await get('/api/qrcode?text=' + encodeURIComponent(qr) + '&size=200');
    check('二维码 PNG 生成', png.status === 200 && png.headers['content-type'] === 'image/png' && png.buf.slice(0, 4).toString('hex') === '89504e47');
    const redirects = [['/q/' + qr, '/h5/index.html?t=' + encodeURIComponent(qr)], ['/mobile', '/mobile/index.html'], ['/screen/queue', '/screen/queue.html'], ['/screen/kitchen', '/screen/kitchen.html']];
    let rdOk = true, rdDetail = [];
    for (const [p, loc] of redirects) { const r = await get(p); if (r.status !== 302 || r.headers.location !== loc) { rdOk = false; rdDetail.push(p + '→' + r.status + ' ' + r.headers.location); } }
    check('扫码入口 /q/<桌码> 与 /mobile /screen 快捷地址 302 跳转', rdOk, rdOk ? '' : rdDetail.join('; '));
    const badBooth = await get('/api/public/booth?code=BAD-CODE');
    check('无效桌码返回 404', badBooth.status === 404 && badBooth.json && badBooth.json.ok === false);

    section('B. 桌面端 / 手机端 / 大屏 三终端 WebSocket 接入');
    const mobile = await new Client('mobile', '张姐', '手机-张姐').connect(); clients.push(mobile);
    const screen = await new Client('screen', '', '叫号大屏').connect(); clients.push(screen);
    await Promise.all(clients.map(c => c.waitEv(m => (m.clients || []).length >= 3).catch(() => null)));
    check('每个终端收到 hello 全量库（rev=1，含桌台/菜品/订单）', clients.every(c => c.rev === 1 && c.db && c.db.tables.length === seed.tables.length && c.db.orders.length === seed.orders.length));
    /* 浏览器等其他终端可能同时在线，因此只断言测试自身的 3 个终端互相可见 */
    const ids = clients.map(c => c.id);
    check('每个终端在线列表看到本测试 3 个终端', ids.every(Boolean) && clients.every(c => ids.every(id => c.clients.some(x => x.id === id))), clients.map(c => c.clients.map(x => x.kind).join('/')).join(' | '));
    check('种子审计已接哈希链（序号连续、哈希可验）', verifyAudit(desktop.db.audit).ok === true, 'count=' + desktop.db.audit.length);

    section('C. 三终端并发新增预定（同一 baseRev）→ 全部保留、毫秒级同步');
    const date = (() => { const d = new Date(Date.now() + 864e5); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); })();
    const mkRes = (id, tableId, name, phone) => { const t = seed.tables.find(x => x.id === tableId); return { id, tableId, tableName: t.name, area: t.area, date, start: '15:00', end: '16:30', name, phone, guests: 4, note: '联调测试预定', status: 'booked', createdAt: nowStr(), createdBy: 'e2e', updatedAt: Date.now() }; };
    const resBefore = desktop.db.reservations.length;
    const subRes = await Promise.all([
      desktop.submit(db => db.reservations.push(mkRes('r_e2e_1', 't01', '张三', '13800000001'))),
      mobile.submit(db => db.reservations.push(mkRes('r_e2e_2', 't02', '李四', '13800000002'))),
      screen.submit(db => db.reservations.push(mkRes('r_e2e_3', 't06', '王五', '13800000003')))
    ]).then(rs => rs.map(r => r.result), e => [{ error: e.message }]);
    check('三次并发提交均 ok 且 rev 递增为 2/3/4', subRes.length === 3 && subRes.every(r => r && r.ok) && subRes.map(r => r.rev).sort().join(',') === '2,3,4', JSON.stringify(subRes.map(r => r && (r.rev || r.error))));
    await Promise.all(clients.map(c => c.waitRev(4)));
    const srvDb1 = (await get('/api/db')).json.db;
    const ids1 = srvDb1.reservations.map(r => r.id);
    check('服务端保留全部 3 条并发预定（无丢失）', ['r_e2e_1', 'r_e2e_2', 'r_e2e_3'].every(id => ids1.includes(id)) && srvDb1.reservations.length === resBefore + 3);
    check('三个终端均收到 3 次 db:changed 且本地库与服务端一致', clients.every(c => c.dbChanged === 3 && c.rev === 4 && c.db.reservations.length === resBefore + 3), clients.map(c => c.kind + ':' + c.dbChanged + '次/rev' + c.rev).join(' '));
    check('预定字段完整（日期/时段/姓名/电话/人数/备注/状态）', (() => { const r = srvDb1.reservations.find(x => x.id === 'r_e2e_2'); return r && r.date === date && r.start === '15:00' && r.end === '16:30' && r.name === '李四' && r.phone && r.guests === 4 && r.note && r.status === 'booked' && r.tableName === 'A02'; })());

    section('D. 三终端并发修改同一订单（人数 / 备注 / 加菜）→ 字段级合并，互不覆盖');
    const o1 = desktop.db.orders.find(o => o.id === 'o_demo1');
    const itemsBefore = o1.items.length, guestsBefore = o1.guests;
    const subD = await Promise.all([
      desktop.submit(db => { const o = db.orders.find(x => x.id === 'o_demo1'); o.guests = guestsBefore + 3; o.updatedAt = Date.now(); }),
      mobile.submit(db => { const o = db.orders.find(x => x.id === 'o_demo1'); o.note = '生日聚会，需蛋糕'; o.updatedAt = Date.now() + 1; }),
      screen.submit(db => { const o = db.orders.find(x => x.id === 'o_demo1'); o.items.push({ uid: 'i_e2e_add', dishId: 'd1002', name: db.dishes.find(d => d.id === 'd1002').name, qty: 1, spec: '', method: '', taboo: '', note: '联调加菜', price: db.dishes.find(d => d.id === 'd1002').price, returned: 0, addedAt: Date.now(), newLine: true }); o.updatedAt = Date.now() + 2; })
    ]).then(rs => rs.map(r => r.result), e => [{ error: e.message }]);
    check('三次并发提交均 ok（rev 5/6/7）', subD.length === 3 && subD.every(r => r && r.ok) && subD.map(r => r.rev).sort().join(',') === '5,6,7', JSON.stringify(subD.map(r => r && (r.rev || r.error))));
    await Promise.all(clients.map(c => c.waitRev(7)));
    const oD = (c) => c.db.orders.find(o => o.id === 'o_demo1');
    check('人数修改保留', oD(desktop).guests === guestsBefore + 3, 'guests=' + oD(desktop).guests);
    check('备注修改保留', oD(desktop).note === '生日聚会，需蛋糕');
    check('并发加菜保留（items ' + itemsBefore + ' → ' + oD(desktop).items.length + '，newLine=true）', oD(desktop).items.length === itemsBefore + 1 && oD(desktop).items.some(i => i.uid === 'i_e2e_add' && i.newLine === true));
    check('其它订单未被波及', JSON.stringify(desktop.db.orders.find(o => o.id === 'o_demo2')) === JSON.stringify(seed.orders.find(o => o.id === 'o_demo2')));
    check('三终端订单内容完全一致', ['guests', 'note'].every(k => oD(desktop)[k] === oD(mobile)[k] && oD(desktop)[k] === oD(screen)[k]) && oD(mobile).items.length === itemsBefore + 1 && oD(screen).items.length === itemsBefore + 1);

    section('E. 过期 / 未知 baseRev 提交（客户端长期离线后回传）→ 不崩溃、新增保留、新者胜');
    const staleDb = JSON.parse(JSON.stringify(desktop.db));
    staleDb.reservations.push(mkRes('r_e2e_stale', 't04', '离线客', '13800000009'));
    const r1 = staleDb.reservations.find(r => r.id === 'r_e2e_1'); r1.note = '离线期间修改'; r1.updatedAt = Date.now() + 5000;
    const stale = await post('/api/db', { baseRev: 9999, db: staleDb, clientId: 'e2e-stale' });
    const srvDb2 = (await get('/api/db')).json.db;
    check('未知 baseRev 提交返回 ok 且 rev=8', stale.json && stale.json.ok && stale.json.rev === 8, stale.text.slice(0, 80));
    check('离线新增的预定保留', srvDb2.reservations.some(r => r.id === 'r_e2e_stale'));
    check('离线修改（updatedAt 更新）按新者胜生效', (srvDb2.reservations.find(r => r.id === 'r_e2e_1') || {}).note === '离线期间修改');
    check('其他记录不受影响', srvDb2.orders.find(o => o.id === 'o_demo1').guests === guestsBefore + 3 && srvDb2.reservations.length === resBefore + 4);
    await Promise.all(clients.map(c => c.waitRev(8)));
    check('三终端同步到 rev 8', clients.every(c => c.rev === 8));

    section('F. 排队叫号全流程（取号 / 叫号 / 重叫 / 过号 / 重排 / 调序 / 入座 / 取消）全终端实时推送');
    const tk = async (c, guests, name) => { const r = await c.op('queue.take', { guests, name }); return r.ticket; };
    const A = await tk(mobile, 3, '赵一'), B = await tk(desktop, 6, '钱二'), C = await tk(screen, 10, '孙三');
    check('按人数自动分配餐型并生成号码（A001 / B001 / C001）', A.no === 'A001' && B.no === 'B001' && C.no === 'C001' && A.mealType === 'A' && B.mealType === 'B' && C.mealType === 'C', [A.no, B.no, C.no].join(' '));
    check('三终端均收到 3 次 queue.take 推送且号码一致', clients.every(c => c.events.filter(e => e.event && e.event.type === 'queue.take').length === 3 && [A, B, C].every(t => c.db.tickets.some(x => x.id === t.id && x.no === t.no))));
    const call1 = await desktop.op('queue.call', {});
    check('叫号默认叫等待队首 A001', call1.ticket && call1.ticket.no === 'A001' && call1.ticket.status === 'called', call1.ticket && call1.ticket.no);
    await Promise.all(clients.map(c => c.waitEv(e => e.event && e.event.type === 'queue.call')));
    check('大屏 / 手机端实时拿到 lastCall 与语音文案', clients.every(c => c.db.queueMeta.lastCall && c.db.queueMeta.lastCall.no === 'A001' && /小桌 0 0 1/.test(c.db.queueMeta.lastCall.speech)), mobile.db.queueMeta.lastCall.speech);
    const recall = await mobile.op('queue.recall', { id: A.id });
    check('重叫成功并刷新时间', recall.ticket && recall.ticket.no === 'A001');
    const call2 = await mobile.op('queue.call', { forceId: C.id });
    check('指定叫号 C001，前一个 A001 自动过号', call2.ticket.no === 'C001' && call2.passed && call2.passed.no === 'A001' && call2.passed.status === 'passed');
    const req1 = await screen.op('queue.requeue', { id: A.id });
    check('过号重排：A001 回到等待队列', req1.ticket.status === 'waiting' && req1.ticket.no === 'A001');
    await desktop.op('queue.reorder', { ids: [A.id, B.id] });
    const pv = (await get('/api/public/queue')).json;
    check('手动调序：等待顺序变为 A001 → B001，公开排队接口同步', pv.ok && pv.waiting.map(t => t.no).join(',') === 'A001,B001', pv.waiting.map(t => t.no).join(','));
    const seat = await desktop.op('queue.seat', { id: B.id, tableId: 't09', tableName: 'A09' });
    await Promise.all(clients.map(c => c.waitEv(e => e.event && e.event.type === 'queue.seat')));
    check('入座：B001 seated，桌台 A09 全终端变为 reserved，再开台不冲突', seat.ticket.status === 'seated' && seat.ticket.tableId === 't09' && clients.every(c => c.db.tables.find(t => t.id === 't09').status === 'reserved'));
    const pass = await mobile.op('queue.pass', { id: A.id });
    const cancel = await screen.op('queue.cancel', { id: C.id });
    check('过号 / 取消排队', pass.ticket.status === 'passed' && cancel.ticket.status === 'cancelled');
    const err1 = await desktop.op('queue.call', {}).then(() => '', e => e.message);
    const err2 = await mobile.op('queue.requeue', { id: 'no-such' }).then(() => '', e => e.message);
    check('无等待号叫号 / 不存在的号 → 返回业务错误且服务不崩溃', err1 === '当前没有等待中的号' && err2 === '号不存在' && (await get('/api/health')).json.ok, err1 + ' | ' + err2);
    const httpTake = await post('/api/op', { name: 'queue.take', payload: { guests: 2, name: 'HTTP客', user: '前台', terminal: 'HTTP-直连' } });
    await Promise.all(clients.map(c => c.waitRev(httpTake.json.rev)));
    check('HTTP /api/op 取号 A002 成功并广播（by.terminal=HTTP-直连）', httpTake.json.ok && httpTake.json.ticket.no === 'A002' && clients.every(c => c.db.tickets.some(t => t.no === 'A002')) && clients.some(c => c.events.some(e => e.event && e.event.type === 'queue.take' && e.event.by && e.event.by.terminal === 'HTTP-直连')));
    const auditTake = desktop.db.audit.filter(e => e.action === '取号');
    check('取号审计记录操作人 / 终端（手机端、HTTP 直连均留存）', auditTake.length === 4 && auditTake.some(e => e.client === 'mobile' && e.terminal === '手机-张姐') && auditTake.some(e => e.terminal === 'HTTP-直连'), auditTake.map(e => e.client + ':' + e.terminal).join(' '));
    const clear = await desktop.op('queue.clearDone', {});
    check('清理已完成号码（removed=' + clear.removed + '），保留等待/叫号中', desktop.db.tickets.every(t => t.status === 'waiting' || t.status === 'called') && clear.removed === 3);

    section('G. 扫码点餐（顾客免登录）→ 建单直达后厨，不经收银确认，全终端秒级同步');
    const tScan = desktop.db.tables.find(t => t.id === 'l02');
    const so = await post('/api/public/order', { code: tScan.qr, guests: 2, items: [{ dishId: 'd1001', qty: 2, spec: '中份+18', method: '微辣', taboo: '免葱', note: '' }], note: '不要香菜', name: '王先生', terminal: '微信扫码' });
    await Promise.all(clients.map(c => c.waitEv(e => e.event && e.event.type === 'scan.order' && e.event.orderId === (so.json && so.json.orderId))));
    const so1 = desktop.db.orders.find(o => o.id === so.json.orderId);
    check('提交成功返回单号/金额（规格加价 48+18=66 ×2=132）', so.json.ok && so.json.append === false && so.json.total === 132, so.json && (so.json.no + ' ¥' + so.json.total));
    check('订单 kotPrinted=true、source=scan，桌台 L02 全终端变为 dining', so1 && so1.kotPrinted === true && so1.source === 'scan' && clients.every(c => c.db.tables.find(t => t.id === 'l02').status === 'dining' && c.db.tables.find(t => t.id === 'l02').orderId === so.json.orderId));
    check('规格 / 做法 / 忌口 / 整单备注 / 人数完整落库', so1.items[0].spec === '中份+18' && so1.items[0].method === '微辣' && so1.items[0].taboo === '免葱' && so1.items[0].price === 66 && so1.items[0].qty === 2 && so1.note === '不要香菜' && so1.guests === 2 && so1.customer === '王先生');
    check('三终端均收到 scan.order 推送（含桌名）', clients.every(c => c.events.some(e => e.event && e.event.type === 'scan.order' && e.event.tableName === 'L02' && e.event.orderId === so.json.orderId)));
    const so2 = await post('/api/public/order', { code: tScan.qr, guests: 2, items: [{ dishId: 'd1005', qty: 1 }], note: '加菜', terminal: '微信扫码' });
    await Promise.all(clients.map(c => c.waitRev(so2.rev || c.rev)));
    const so1b = desktop.db.orders.find(o => o.id === so.json.orderId);
    check('已开台桌台再次提交 → 作为加菜追加（append=true，newLine=true）', so2.json.append === true && so2.json.added === 1 && so1b.items.length === 2 && so1b.items[1].newLine === true);
    const booth = await get('/api/public/booth?code=' + encodeURIComponent(tScan.qr));
    check('桌台接口返回当前用餐订单信息', booth.json.ok && booth.json.order && booth.json.order.no === so.json.no && booth.json.order.qty === 3);
    const pOrder = await get('/api/public/order?id=' + so.json.orderId);
    const empty = await post('/api/public/order', { code: tScan.qr, items: [] });
    check('订单查询接口 / 空菜品校验（400）', pOrder.json.ok && pOrder.json.no === so.json.no && empty.status === 400);
    check('扫码点餐审计留存（建单 + 加菜各 1 条，顾客身份 + 微信终端）', desktop.db.audit.filter(e => e.action === '扫码点餐').length === 1 && desktop.db.audit.filter(e => e.action === '扫码加菜').length === 1 && desktop.db.audit.some(e => e.action === '扫码点餐' && e.user === '扫码顾客' && e.terminal === '微信扫码' && e.client === 'h5'));

    section('H. 后厨划菜 / 下厨单标记 + 与手机端加菜并发 → 互不覆盖');
    const firstItem = so1b.items[0];
    const mark = await screen.op('kot.marked', { orderId: so.json.orderId, itemId: firstItem.uid, cooked: true, user: '后厨张', role: '后厨' });
    await Promise.all(clients.map(c => c.waitEv(e => e.event && e.event.type === 'kot.marked')));
    check('划菜后所有终端菜品 cooked=true，审计记录「划菜」(client=screen)', mark.ok && mark.cooked === true && clients.every(c => c.db.orders.find(o => o.id === so.json.orderId).items[0].cooked === true) && desktop.db.audit.some(e => e.action === '划菜' && e.client === 'screen' && e.user === '后厨张'));
    /* 手机端加菜（整库提交）与后厨整单下厨标记（原子操作）同一时刻发起 */
    const revBefore = desktop.rev;
    const [race] = await Promise.all([
      mobile.submit(db => { const o = db.orders.find(x => x.id === so.json.orderId); o.items.push({ uid: 'i_e2e_race', dishId: 'd1003', name: db.dishes.find(d => d.id === 'd1003').name, qty: 1, spec: '', method: '', taboo: '', note: '', price: db.dishes.find(d => d.id === 'd1003').price, returned: 0, addedAt: Date.now(), newLine: true }); o.updatedAt = Date.now(); }),
      screen.op('kot.marked', { orderId: so.json.orderId, user: '后厨张', role: '后厨' })
    ]);
    await Promise.all(clients.map(c => c.waitRev(Math.max(race.result.rev, revBefore + 2))));
    const oR = desktop.db.orders.find(o => o.id === so.json.orderId);
    check('并发结果：手机端新加菜保留 + 后厨 kotPrinted 标记 + 已划菜状态不丢失', oR.items.length === 3 && oR.items.some(i => i.uid === 'i_e2e_race') && oR.kotPrinted === true && oR.items[0].cooked === true, 'items=' + oR.items.length);
    check('三终端最终一致', ['mobile', 'screen'].map(k => clients.find(c => c.kind === k)).every(c => { const o = c.db.orders.find(x => x.id === so.json.orderId); return o.items.length === 3 && o.items[0].cooked === true && o.kotPrinted === true; }));
    check('审计新增「后厨下单」记录', desktop.db.audit.some(e => e.action === '后厨下单' && e.detail.indexOf(so.json.no) >= 0));

    section('I. 审计日志：哈希链校验 + 导出 + 篡改检测');
    const exp = await get('/api/audit/export?fmt=json');
    const list = exp.json.audit;
    const v1 = verifyAudit(list);
    check('JSON 导出 verified.ok 且独立校验通过', exp.json.ok && exp.json.verified.ok && v1.ok && v1.count === list.length && list.length === desktop.db.audit.length, 'count=' + list.length);
    check('审计条目含 seq/hash 且序号连续', list.every((e, i) => e.seq === i + 1 && /^[0-9a-f]{64}$/.test(e.hash)));
    const csv = await get('/api/audit/export?fmt=csv');
    const lines = csv.text.replace(/^\ufeff/, '').split('\n').filter(Boolean);
    check('CSV 导出含表头 + 全部条目（BOM、attachment）', csv.status === 200 && csv.text.charCodeAt(0) === 0xFEFF && /attachment/.test(csv.headers['content-disposition'] || '') && lines.length === list.length + 1, 'lines=' + lines.length);
    const tampered = JSON.parse(JSON.stringify(list)); tampered[5].detail = '被篡改的内容';
    const v2 = verifyAudit(tampered);
    check('篡改第 6 条 → 校验失败并定位', v2.ok === false && v2.at === 6, v2.reason);
    const kinds = Array.from(new Set(list.map(e => e.client)));
    check('审计覆盖各终端类型（桌面/手机/大屏/顾客H5）', ['desktop', 'mobile', 'screen', 'h5'].every(k => kinds.includes(k)), kinds.join(','));

    section('J. 高并发：10 个终端 × 20 次并发取号（200 次原子操作）');
    const revJ0 = desktop.rev, auditJ0 = desktop.db.audit.filter(e => e.action === '取号').length, waitingJ0 = desktop.db.tickets.filter(t => t.status === 'waiting').length;
    const load = [];
    for (let i = 0; i < 10; i++) load.push(await new Client('mobile', '压测' + i, '手机-压测' + i, true).connect());
    const tj0 = Date.now();
    const all = await Promise.all(load.flatMap((c, i) => Array.from({ length: 20 }, (_, j) => c.op('queue.take', { guests: 1 + ((i * 7 + j) % 12), name: '客' + i + '-' + j }).then(r => r.ticket, e => ({ error: e.message })))));
    const ms = Date.now() - tj0;
    const nos = all.map(t => t.no), uniq = Array.from(new Set(nos));
    check('200 次并发取号全部成功、号码无重复（耗时 ' + ms + 'ms，' + Math.round(200000 / ms) + ' 次/秒）', all.every(t => t && t.id) && uniq.length === 200, 'uniq=' + uniq.length);
    const revJ = (await get('/api/db')).json;
    const ticketsJ = revJ.db.tickets.filter(t => t.status === 'waiting');
    const auditJ = revJ.db.audit.filter(e => e.action === '取号');
    check('服务端 rev 精确 +200、等待号 +200、取号审计 +200（无丢失）', revJ.rev === revJ0 + 200 && ticketsJ.length === waitingJ0 + 200 && auditJ.length === auditJ0 + 200, 'rev ' + revJ0 + '→' + revJ.rev + ' waiting=' + waitingJ0 + '→' + ticketsJ.length + ' audit=' + auditJ0 + '→' + auditJ.length);
    const seqs = revJ.db.queueMeta.seq;
    check('号码序列连续（A/B/C 计数之和 = 200）', (seqs.A - 2) + (seqs.B - 1) + (seqs.C - 1) === 200 && ticketsJ.every(t => /^[ABC]\d{3}$/.test(t.no)), JSON.stringify(seqs));
    check('高并发后审计链仍完整', verifyAudit(revJ.db.audit).ok === true);
    const tSync0 = Date.now();
    await Promise.all(clients.map(c => c.waitRev(revJ.rev, 30000)));
    check('桌面/手机/大屏三端全部收敛到最新 rev（' + revJ.rev + '）', clients.every(c => c.rev === revJ.rev && c.db.tickets.filter(t => t.status === 'waiting').length === waitingJ0 + 200), '收敛 ' + (Date.now() - tSync0) + 'ms');
    load.forEach(c => c.close());

    section('K. 远程打印（无打印机环境）不崩溃');
    const pk = await desktop.op('print.kot', { orderId: so.json.orderId });
    const pr = await mobile.op('print.receipt', { orderId: so.json.orderId });
    const pe = await desktop.op('print.kot', { orderId: 'no-such-order' }).then(() => '', e => e.message);
    check('print.kot / print.receipt 返回 ok，无效订单返回「订单不存在」', pk && pk.ok === true && pr && pr.ok === true && pe === '订单不存在');

    section('L. 持久化与重启恢复（无数据丢失）');
    await sleep(700);
    const saved = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
    const finalRev = (await get('/api/db')).json.rev;
    check('数据文件已落盘且 rev 与服务端一致', saved.rev === finalRev && saved.db.tickets.filter(t => t.status === 'waiting').length === waitingJ0 + 200 && saved.db.reservations.length === resBefore + 4, 'file rev=' + saved.rev + ' server rev=' + finalRev);
    check('落盘审计链完整', verifyAudit(saved.db.audit).ok === true);
    const s2 = await startServer(); srv2 = s2.child; const port2 = s2.port;
    const oldPort = port; port = port2;
    const h2 = await get('/api/health');
    const db2 = (await get('/api/db')).json;
    check('重启后服务恢复全部数据（rev / 桌台 / 订单 / 排队 / 预定 / 审计）', h2.json.ok && h2.json.rev === finalRev && db2.db.tickets.filter(t => t.status === 'waiting').length === waitingJ0 + 200 && db2.db.orders.find(o => o.id === so.json.orderId).items.length === 3 && db2.db.tables.find(t => t.id === 'l02').status === 'dining' && verifyAudit(db2.db.audit).ok, 'port2=' + port2);
    port = oldPort;

    section('M. 储值卡：档位规则 / 开户充值 / 原子抵扣结单 / 短信通知 / 回充 / 防篡改（重启后的服务）');
    {
    port = port2;
    const svOp = (name, payload) => post('/api/op', { name, payload: Object.assign({ user: '王店长', role: 'manager', terminal: '测试台', client: 'desktop' }, payload || {}) });
    const errOf = r => (r.json && r.json.error) || '';
    const getDb = async () => (await get('/api/db')).json;
    let D = await getDb();
    const seedTiers = D.db.svTiers.map(t => t.amount + '/' + t.bonus).join(',');
    check('默认充值档位已初始化（100/10, 200/30, 500/100, 1000/260）且储值卡功能默认启用', seedTiers === '100/10,200/30,500/100,1000/260' && D.db.settings.storedValue.enabled === true && D.db.settings.storedValue.smsEnabled === true, seedTiers);
    /* 档位规则：新增 / 重复 / 删除后生效 */
    const tAdd = await svOp('sv.tier.save', { tier: { amount: 300, bonus: 50 } });
    const tDup = await svOp('sv.tier.save', { tier: { amount: 300, bonus: 60 } });
    check('新增档位 300/50 实时生效，重复金额档位被拒绝', tAdd.json.ok && tAdd.json.tier.amount === 300 && tAdd.json.tier.bonus === 50 && /已存在/.test(errOf(tDup)), errOf(tDup));
    const tDel = await svOp('sv.tier.delete', { id: tAdd.json.tier.id });
    D = await getDb();
    check('删除档位实时生效', tDel.json.ok && !D.db.svTiers.some(t => t.amount === 300), 'tiers=' + D.db.svTiers.length);
    /* 开户充值：新手机号自动开户，档位赠送 */
    const rc1 = await svOp('sv.recharge', { phone: '13900000001', name: '张会员', amount: 200, payMethod: '现金' });
    check('新手机号自动开户并充值 200 赠 30 → 余额 230，生成充值流水与待发送短信', rc1.json.ok && rc1.json.card.balance === 230 && rc1.json.bonus === 30 && rc1.json.card.status === 'active' && rc1.json.log.type === 'recharge' && rc1.json.log.sms.status === 'pending' && /充值200\.00元/.test(rc1.json.log.sms.content) && /230\.00元/.test(rc1.json.log.sms.content), rc1.json.log && rc1.json.log.sms.content);
    const cardId = rc1.json.card.id;
    const rcNoTier = await svOp('sv.recharge', { phone: '13900000001', amount: 300, payMethod: '现金' });
    const rcSmall = await svOp('sv.recharge', { phone: '13900000001', amount: 50, payMethod: '现金' });
    check('档位删除后实时生效：充值 300 按剩余最高档（200 赠 30）赠送、充值 50 无赠送（余额 610）', rcNoTier.json.ok && rcNoTier.json.bonus === 30 && rcNoTier.json.card.balance === 560 && rcSmall.json.ok && rcSmall.json.bonus === 0 && rcSmall.json.card.balance === 610, 'bonus=' + rcNoTier.json.bonus + ' balance=' + rcSmall.json.card.balance);
    await svOp('sv.tier.save', { tier: { amount: 300, bonus: 50 } });
    const rcTier = await svOp('sv.recharge', { phone: '13900000001', amount: 300, payMethod: '聚合扫码' });
    check('重新新增档位后 → 充值 300 赠 50（余额 960）', rcTier.json.ok && rcTier.json.bonus === 50 && rcTier.json.card.balance === 960, 'balance=' + (rcTier.json.card || {}).balance);
    /* 异常场景 */
    const payUnknown = await svOp('sv.pay', { orderId: 'o_demo1', phone: '13800000009', amount: 10, others: [] });
    const payBadPhone = await svOp('sv.pay', { orderId: 'o_demo1', phone: '139', amount: 10, others: [] });
    const payOver = await svOp('sv.pay', { orderId: 'o_demo1', phone: '13900000001', amount: 99999, others: [] });
    check('异常提示：手机号不存在 / 格式错误 / 抵扣超过应收', /未绑定储值卡/.test(errOf(payUnknown)) && /格式不正确/.test(errOf(payBadPhone)) && /不能超过订单应收/.test(errOf(payOver)), errOf(payUnknown) + ' | ' + errOf(payBadPhone) + ' | ' + errOf(payOver));
    /* 原子抵扣结单：扣款 + 订单 paid + 流水 + 审计在同一事务 */
    D = await getDb();
    const dining = D.db.orders.filter(o => o.status === 'dining').map(o => ({ o, tot: Math.round((o.items.reduce((s, i) => s + i.price * (i.qty - (i.returned || 0)), 0) - (o.discount || 0)) * 100) / 100 })).sort((a, b) => a.tot - b.tot);
    const target = dining[0];
    const auditBefore = D.db.audit.length;
    const balBefore = D.db.svCards.find(c => c.id === cardId).balance;
    check('抵扣前余额 960 ≥ 最小应收订单金额', balBefore === 960 && target.tot <= balBefore, target.o.no + ' ¥' + target.tot);
    const pay1 = await svOp('sv.pay', { orderId: target.o.id, phone: '13900000001', amount: target.tot, others: [], extra: { discount: target.o.discount || 0, discountPct: 1, coupon: 0 } });
    D = await getDb();
    const paid = D.db.orders.find(o => o.id === target.o.id);
    const cardAfter = D.db.svCards.find(c => c.id === cardId);
    const payLog = D.db.svLogs.find(l => l.orderId === target.o.id);
    check('储值卡全额抵扣结单：订单 paid、支付明细含储值卡、余额实时扣减、消费流水与审计同事务落库', pay1.json.ok && paid.status === 'paid' && paid.payments[0].method === '储值卡' && paid.payments[0].cardId === cardId && cardAfter.balance === Math.round((balBefore - target.tot) * 100) / 100 && payLog.type === 'pay' && payLog.amount === target.tot && payLog.balanceAfter === cardAfter.balance && payLog.operator === '王店长' && D.db.audit.length === auditBefore + 1, target.o.no + ' ¥' + target.tot + ' → 余额 ' + cardAfter.balance);
    await sleep(1500);
    D = await getDb();
    const payLog2 = D.db.svLogs.find(l => l.orderId === target.o.id);
    check('消费短信异步发送成功：含消费金额 / 剩余额度 / 消费时间，且网关幂等 msgId', payLog2.sms.status === 'sent' && payLog2.sms.provider === 'mock' && payLog2.sms.content.indexOf(target.tot.toFixed(2)) >= 0 && payLog2.sms.content.indexOf(cardAfter.balance.toFixed(2)) >= 0 && payLog2.sms.content.indexOf(payLog2.time) >= 0 && payLog2.sms.msgId === payLog2.id, payLog2.sms.content);
    const payAgain = await svOp('sv.pay', { orderId: target.o.id, phone: '13900000001', amount: 10, others: [] });
    check('重复结算被拒绝（订单已支付）', /已支付/.test(errOf(payAgain)), errOf(payAgain));
    /* 冻结账户 */
    await svOp('sv.updateCard', { cardId, patch: { status: 'frozen' } });
    const payFrozen = await svOp('sv.pay', { orderId: dining[1].o.id, phone: '13900000001', amount: 10, others: [{ method: '现金', amount: dining[1].tot - 10 }] });
    check('账户冻结后不可消费（友好提示）', /已冻结/.test(errOf(payFrozen)), errOf(payFrozen));
    await svOp('sv.updateCard', { cardId, patch: { status: 'active' } });
    /* 并发扣减：两单同时用同一账户抵扣全额余额，只允许一单成功，不透支 */
    const freeTables = D.db.tables.filter(t => t.status === 'idle' && t.qr).slice(0, 2);
    const mkOrder = t => post('/api/public/order', { code: t.qr, guests: 2, items: [{ dishId: 'd1001', qty: 20 }], terminal: '微信扫码' });
    const sc1 = await mkOrder(freeTables[0]), sc2 = await mkOrder(freeTables[1]);
    const balNow = (await getDb()).db.svCards.find(c => c.id === cardId).balance;
    const racePay = s => svOp('sv.pay', { orderId: s.json.orderId, phone: '13900000001', amount: balNow, others: [{ method: '现金', amount: Math.round((960 - balNow) * 100) / 100 }], extra: {} }).then(r => r.json, e => ({ error: e.message }));
    const race = await Promise.all([sc1, sc2].map(racePay));
    D = await getDb();
    const raceOk = race.filter(r => r.ok).length, raceFail = race.find(r => !r.ok);
    check('并发扣减不透支：两单并发抵扣 ' + balNow.toFixed(2) + ' → 仅一单成功，另一单提示余额不足，余额归零', raceOk === 1 && raceFail && /余额不足/.test(raceFail.error) && D.db.svCards.find(c => c.id === cardId).balance === 0, 'ok=' + raceOk + ' fail=' + (raceFail && raceFail.error));
    const winner = race.find(r => r.ok);
    /* 退款回充 + 幂等 */
    await svOp('sv.recharge', { phone: '13900000001', amount: 100, payMethod: '现金' });
    const rf1 = await svOp('sv.refund', { orderId: target.o.id, amount: target.tot });
    const rf2 = await svOp('sv.refund', { orderId: target.o.id, amount: target.tot });
    D = await getDb();
    const rfLog = D.db.svLogs.find(l => l.type === 'refund' && l.orderId === target.o.id);
    check('退款回充：原路回充 ' + target.tot.toFixed(2) + '，重复回充被拒绝，生成退款流水与通知', rf1.json.ok && rf1.json.card.balance === Math.round((110 + target.tot) * 100) / 100 && /请勿重复/.test(errOf(rf2)) && rfLog && rfLog.amount === target.tot && rfLog.sms.status !== 'skipped', 'balance=' + (rf1.json.card || {}).balance + ' | ' + errOf(rf2));
    /* 手动重发短信：新 msgId，不重复扣减 */
    const rs1 = await svOp('sv.resendSms', { logId: payLog.id });
    D = await getDb();
    const rsLog = D.db.svLogs.find(l => l.id === payLog.id);
    check('重发短信：状态重置为待发送并使用新 msgId，余额不变', rs1.json.ok && rsLog.sms.msgId !== payLog.id && rsLog.sms.msgId.indexOf(payLog.id) === 0 && D.db.svCards.find(c => c.id === cardId).balance === rf1.json.card.balance, 'msgId=' + rsLog.sms.msgId);
    /* 整库推送篡改余额 → 服务端忽略 */
    const tamper = JSON.parse(JSON.stringify(D.db)); tamper.svCards.find(c => c.id === cardId).balance = 99999; tamper.svTiers = [];
    const tp = await post('/api/db', { baseRev: D.rev, db: tamper, clientId: 'desktop' });
    D = await getDb();
    check('客户端整库推送篡改储值卡余额 / 清空档位 → 服务端自有数据不受影响', tp.json.ok && D.db.svCards.find(c => c.id === cardId).balance === rf1.json.card.balance && D.db.svTiers.length >= 5, 'balance=' + D.db.svCards.find(c => c.id === cardId).balance + ' tiers=' + D.db.svTiers.length);
    /* 短信失败 → 退避重试 → 恢复 */
    const cfgDb = JSON.parse(JSON.stringify(D.db)); cfgDb.settings.storedValue.sms.mockFailRate = 1;
    await post('/api/db', { baseRev: D.rev, db: cfgDb, clientId: 'desktop' });
    const rcFail = await svOp('sv.recharge', { phone: '13900000001', amount: 100, payMethod: '现金' });
    await sleep(1500);
    D = await getDb();
    const failLog = D.db.svLogs.find(l => l.id === rcFail.json.log.id);
    check('模拟网关故障：短信标记 failed（不回滚充值、不重复扣款）', failLog.sms.status === 'failed' && failLog.sms.attempts === 1 && failLog.sms.error && D.db.svCards.find(c => c.id === cardId).balance === Math.round((rf1.json.card.balance + 110) * 100) / 100, 'status=' + failLog.sms.status + ' error=' + failLog.sms.error);
    const cfgDb2 = JSON.parse(JSON.stringify(D.db)); cfgDb2.settings.storedValue.sms.mockFailRate = 0;
    await post('/api/db', { baseRev: D.rev, db: cfgDb2, clientId: 'desktop' });
    const retry = await svOp('sv.retrySms', {});
    await sleep(1500);
    D = await getDb();
    const retryLog = D.db.svLogs.find(l => l.id === rcFail.json.log.id);
    check('恢复网关后「重试通知」→ failed 转为 sent，流水 / 账户 / 档位完整留存', retry.json.ok && retry.json.count >= 1 && retryLog.sms.status === 'sent' && D.db.svLogs.length >= 8 && D.db.svCards.length === 1 && D.db.audit.filter(e => /储值卡|结账|充值/.test(e.action)).length >= 4, 'count=' + retry.json.count + ' logs=' + D.db.svLogs.length);
    check('储值卡流水审计链完整', verifyAudit(D.db.audit).ok === true);
    /* ====== N. 储值卡消费记录 / 实时余额 / 专项统计 / 数据校验与修复（v1.2.0） ====== */
    section('N. 储值卡消费记录字段 / 等级自动升级 / 专项统计（时间·门店·等级占比）/ 数据校验与修复');
    const Ops = require('../js/shared-ops.js');
    const cardNow = () => D.db.svCards.find(c => c.id === cardId);
    const logsOf = () => D.db.svLogs.filter(l => l.cardId === cardId);
    const payLogs0 = logsOf().filter(l => l.type === 'pay');
    check('消费流水字段完整：发生门店（编码/名称）、消费项目（名称×数量×金额）、桌台、订单应收，展示补全函数对完整流水原样返回', payLogs0.length >= 2 && payLogs0.every(l => l.storeId && l.storeName === D.db.settings.storeName && l.items && l.items.length && l.items.every(i => i.name && i.qty > 0 && i.amount > 0) && l.orderTotal > 0 && Ops.svDecorate(D.db, l) === l) && payLogs0.some(l => l.tableName), payLogs0.map(l => l.storeId + '/' + l.storeName + ' | ' + Ops.svItemsText(l.items) + ' | ' + l.tableName + ' | 应收 ' + l.orderTotal).join(' ; '));
    const lg0 = logsOf();
    check('账户累计字段与流水逐项一致（详情页实时 KPI 数据源）：累计充值 / 累计赠送 / 累计消费 / 消费笔数 / 充值笔数', Ops.svNear(cardNow().rechargeTotal, Ops.svRound(lg0.filter(l => l.type === 'recharge').reduce((s, l) => s + l.amount, 0))) && Ops.svNear(cardNow().bonusTotal, Ops.svRound(lg0.filter(l => l.type === 'recharge').reduce((s, l) => s + (l.bonus || 0), 0))) && Ops.svNear(cardNow().consumeTotal, Ops.svRound(payLogs0.reduce((s, l) => s + l.amount, 0))) && cardNow().consumeCount === payLogs0.length && cardNow().rechargeCount === lg0.filter(l => l.type === 'recharge').length, JSON.stringify({ rechargeTotal: cardNow().rechargeTotal, bonusTotal: cardNow().bonusTotal, consumeTotal: cardNow().consumeTotal, consumeCount: cardNow().consumeCount, rechargeCount: cardNow().rechargeCount }));
    /* 卡等级：按累计充值自动升级；等级门槛调整后全量重算 */
    const rcLv = await svOp('sv.recharge', { phone: '13900000001', amount: 5000, payMethod: '现金' });
    D = await getDb();
    const goldMin = +D.db.settings.storedValue.types.find(t => t.id === 'gold').min;
    const lvLog = D.db.svLogs.find(l => l.id === rcLv.json.log.id);
    check('累计充值达到金卡门槛（' + goldMin + '）→ 账户等级自动升级为金卡（返回 levelUp），充值流水记录发生时（升级前）等级', rcLv.json.ok && rcLv.json.card.typeId === 'gold' && /金卡/.test(rcLv.json.levelUp || '') && cardNow().typeId === 'gold' && cardNow().rechargeTotal >= goldMin && lvLog && lvLog.typeId === 'silver', 'rechargeTotal=' + cardNow().rechargeTotal + ' typeId=' + cardNow().typeId + ' log.typeId=' + (lvLog || {}).typeId + ' levelUp=' + rcLv.json.levelUp);
    const ts = await svOp('sv.type.save', { type: { name: '铂金卡', min: 6000 } });
    D = await getDb();
    const platId = ts.json.type && ts.json.type.id;
    const tsDup = await svOp('sv.type.save', { type: { name: '重复门槛', min: 6000 } });
    check('新增等级「铂金卡 · 累计充值满 6000」→ 门槛重算：账户等级即时变为铂金卡；重复门槛被拒绝', ts.json.ok && ts.json.retyped >= 1 && cardNow().typeId === platId && /已存在门槛/.test(errOf(tsDup)), 'retyped=' + ts.json.retyped + ' typeId=' + cardNow().typeId + ' | ' + errOf(tsDup));
    const td = await svOp('sv.type.delete', { id: platId });
    D = await getDb();
    const tdBase = await svOp('sv.type.delete', { id: D.db.settings.storedValue.types[0].id });
    check('删除等级铂金卡 → 账户等级回落为金卡；基础等级（门槛 0）不能删除', td.json.ok && cardNow().typeId === 'gold' && /基础等级/.test(errOf(tdBase)), 'typeId=' + cardNow().typeId + ' | ' + errOf(tdBase));
    /* 专项统计：总余额 = 正常账户余额合计；区间指标 = 流水合计；等级 / 门店 / 每日 三个维度合计 = 总计 */
    const st = (await svOp('sv.stats', {})).json;
    const L = D.db.svLogs, sumT = (t, f) => Ops.svRound(L.filter(l => l.type === t).reduce((s, l) => s + (f ? f(l) : +l.amount || 0), 0));
    const cardsBal = Ops.svRound(D.db.svCards.filter(c => c.status === 'active').reduce((s, c) => s + Ops.svRound(c.balance), 0));
    check('储值统计（全时间）：储值卡总余额 = 正常账户余额合计，新增储值 / 赠送 / 充值笔数 / 扣减 / 消费笔数 / 回充 = 流水合计，客单 = 扣减 ÷ 笔数', st.ok && st.cardCount === D.db.svCards.length && Ops.svNear(st.balanceTotal, cardsBal) && st.rechargeAmount === sumT('recharge') && st.bonusAmount === sumT('recharge', l => +l.bonus || 0) && st.rechargeCount === L.filter(l => l.type === 'recharge').length && st.deductAmount === sumT('pay') && st.consumeCount === L.filter(l => l.type === 'pay').length && st.refundAmount === sumT('refund') && Ops.svNear(st.avgConsume, st.consumeCount ? st.deductAmount / st.consumeCount : 0), JSON.stringify({ cardCount: st.cardCount, balanceTotal: st.balanceTotal, rechargeAmount: st.rechargeAmount, bonusAmount: st.bonusAmount, rechargeCount: st.rechargeCount, deductAmount: st.deductAmount, consumeCount: st.consumeCount, refundAmount: st.refundAmount, avgConsume: st.avgConsume }));
    const sumBy = (k) => Ops.svRound(st.byType.reduce((s, g) => s + g[k], 0));
    check('各类型储值卡占比：账户数占比合计 100%、余额占比合计 100%、各等级账户数 / 余额 / 充值 / 消费 / 笔数合计 = 总计，按门槛升序', st.byType.length >= 2 && Math.abs(sumBy('share') - 100) < 0.11 && Math.abs(sumBy('balanceShare') - 100) < 0.51 && sumBy('cardCount') === st.cardCount && Ops.svNear(sumBy('balance'), st.balanceTotal) && sumBy('recharge') === st.rechargeAmount && sumBy('deduct') === st.deductAmount && sumBy('count') === st.consumeCount && st.byType.every((g, i, a) => !i || a[i - 1].min <= g.min) && st.byType.every(g => Ops.svNear(g.share, Math.round(g.cardCount / st.cardCount * 1000) / 10) && g.typeName === Ops.svTypeName(D.db, g.typeId)), JSON.stringify(st.byType.map(g => [g.typeName, g.min, g.cardCount, g.share + '%', g.balance, g.balanceShare + '%', g.recharge, g.deduct, g.count])));
    const sumD = (k) => Ops.svRound(st.daily.reduce((s, x) => s + x[k], 0));
    check('门店维度 + 每日明细：单店流水门店 = 当前门店、门店合计 = 总计；每日充值 / 扣减 / 笔数合计 = 总计', st.storeId === '' && st.storeName === D.db.settings.storeName && st.byStore.length === 1 && st.byStore[0].storeId === Ops.svStoreOf(D.db).storeId && st.byStore[0].storeName === D.db.settings.storeName && st.byStore[0].recharge === st.rechargeAmount && st.byStore[0].deduct === st.deductAmount && st.byStore[0].count === st.consumeCount && st.byStore[0].refund === st.refundAmount && Ops.svNear(sumD('recharge'), st.rechargeAmount) && Ops.svNear(sumD('deduct'), st.deductAmount) && sumD('count') === st.consumeCount && st.stores.length >= 1 && st.stores[0].storeId === Ops.svStoreOf(D.db).storeId, JSON.stringify(st.byStore) + ' days=' + st.daily.length + ' stores=' + JSON.stringify(st.stores));
    const dstr = n => { const x = new Date(Date.now() + n * 864e5); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
    const stT = (await svOp('sv.stats', { from: dstr(0), to: dstr(0) })).json, stW = (await svOp('sv.stats', { from: dstr(-6), to: dstr(0) })).json, stN = (await svOp('sv.stats', { from: dstr(1), to: dstr(1) })).json, stB = (await svOp('sv.stats', { from: dstr(0), to: dstr(0), storeId: 'NOPE' })).json;
    check('按时间 / 门店筛选：今天 = 全量（流水均为今日，逐日补齐 1 天）；近 7 天逐日补齐 7 天合计 = 全量；明天全为 0（总余额为时点快照不变）；不存在的门店 → 指标 0', stT.rechargeAmount === st.rechargeAmount && stT.deductAmount === st.deductAmount && stT.daily.length === 1 && stT.daily[0].day === dstr(0) && stW.rechargeAmount === st.rechargeAmount && stW.daily.length === 7 && stW.daily[0].day === dstr(-6) && stN.rechargeAmount === 0 && stN.consumeCount === 0 && stN.daily.length === 1 && stN.daily[0].day === dstr(1) && stN.balanceTotal === st.balanceTotal && stB.rechargeAmount === 0 && stB.consumeCount === 0 && stB.byStore.length === 1 && stB.byStore[0].count === 0 && stB.storeId === 'NOPE' && stB.storeName === 'NOPE', JSON.stringify({ today: [stT.rechargeAmount, stT.daily.length], week: [stW.rechargeAmount, stW.daily.length], tomorrow: [stN.rechargeAmount, stN.daily.length], bogusStore: [stB.rechargeAmount, stB.storeName] }));
    const vf = (await svOp('sv.verify', {})).json;
    check('数据校验：报表合计 ≡ 流水合计 ≡ 账户累计 → 全部通过、无问题无告警，校验汇总与统计一致', vf.ok === true && !vf.issues.length && !vf.warnings.length && vf.cards === D.db.svCards.length && vf.logs === L.length && vf.totals.rechargeAmount === st.rechargeAmount && vf.totals.deductAmount === st.deductAmount && vf.totals.consumeCount === st.consumeCount && vf.totals.balanceTotal === st.balanceTotal, JSON.stringify({ ok: vf.ok, cards: vf.cards, logs: vf.logs, issues: vf.issues, warnings: vf.warnings }));
    /* 校验能发现问题、修复以流水为准重算（在本地副本上模拟账户被改坏，不触碰服务端） */
    const good = cardNow();
    const bad = JSON.parse(JSON.stringify(D.db)); const bc = bad.svCards.find(c => c.id === cardId); bc.balance = Ops.svRound(bc.balance + 1); bc.consumeCount += 1; bc.typeId = 'normal';
    const vb = Ops.svVerify(bad), rp = Ops.svOp(bad, 'sv.repair', { cardId, user: '测试', role: 'manager' });
    check('模拟账户被改坏（余额 +1、消费笔数 +1、等级错误）→ 校验列出 2 个问题 + 1 个告警；修复后按流水重算，余额 / 笔数 / 等级恢复与流水一致并写入审计', vb.ok === false && vb.issues.length === 2 && vb.issues.every(i => i.cardId === cardId && /余额|消费笔数/.test(i.msg)) && vb.warnings.length === 1 && rp.ok === true && rp.fixed === 2 && !rp.remaining.length && rp.card.balance === good.balance && rp.card.consumeCount === good.consumeCount && rp.card.typeId === good.typeId && bad.audit.filter(e => e.action === '储值数据修复').length === 1, 'issues=' + JSON.stringify(vb.issues) + ' warnings=' + JSON.stringify(vb.warnings) + ' repaired balance=' + rp.card.balance + ' good=' + good.balance);
    /* 新开户充值后统计即时更新（多账户占比） */
    const st0 = (await svOp('sv.stats', {})).json;
    const rcNew = await svOp('sv.recharge', { phone: '13900000002', name: '李会员', amount: 100, payMethod: '现金' });
    const st1 = (await svOp('sv.stats', {})).json;
    check('新开户充值后统计即时更新：账户数 +1、总余额 / 新增储值 / 赠送同步增加、各等级账户数合计 = 账户数、占比合计 100%', rcNew.json.ok && st1.cardCount === st0.cardCount + 1 && st1.balanceTotal === Ops.svRound(st0.balanceTotal + rcNew.json.card.balance) && st1.rechargeAmount === Ops.svRound(st0.rechargeAmount + 100) && st1.bonusAmount === Ops.svRound(st0.bonusAmount + rcNew.json.bonus) && st1.byType.reduce((s, g) => s + g.cardCount, 0) === st1.cardCount && Math.abs(st1.byType.reduce((s, g) => s + g.share, 0) - 100) < 0.11 && st1.byType.some(g => g.typeId === 'normal' && g.cardCount === 1), JSON.stringify({ before: [st0.cardCount, st0.balanceTotal], after: [st1.cardCount, st1.balanceTotal], byType: st1.byType.map(g => g.typeName + '×' + g.cardCount + ' ' + g.share + '%') }));
    const vf2 = (await svOp('sv.verify', {})).json;
    check('等级增删 + 多账户充值后再次校验通过', vf2.ok === true && vf2.cards === 2, 'cards=' + vf2.cards + ' issues=' + vf2.issues.length);
    port = oldPort;
    }
  } catch (e) {
    check('执行过程未捕获异常', false, e.stack || e.message);
  } finally {
    clients.forEach(c => c.close());
    if (srv2) { try { srv2.kill(); } catch (e) { /* 忽略 */ } }
    if (srv) { try { srv.kill(); } catch (e) { /* 忽略 */ } }
    if (!process.env.E2E_KEEP) { try { fs.unlinkSync(dbFile); } catch (e) { /* 忽略 */ } }
    const pass = results.filter(r => r.ok).length, total = results.length;
    console.log('\n' + '='.repeat(60) + '\n联调结果：' + pass + '/' + total + ' 通过' + (failures ? '，失败 ' + failures + ' 项' : '，全部通过') + '   总耗时 ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
    process.exit(failures ? 1 : 0);
  }
})();
