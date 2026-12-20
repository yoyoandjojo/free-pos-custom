/* 门店同步服务：内嵌于 Electron 主进程（也可单独 node 启动做测试）
   - HTTP：/api/db 整库读写、/api/op 原子操作（排队/打印）、/api/qrcode 二维码、/api/audit/export 审计导出、
           /api/public/* 扫码点餐（免登录）、/q/<桌台码> 扫码入口、静态页面 /h5 /mobile /screen
   - WebSocket：连接即推送全量库；任何变更广播 db:changed，所有终端毫秒级一致 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');
const { StoreServer, verifyAudit } = require('./store-server.js');
const Ops = require('../js/shared-ops.js');
const Sms = require('./sms.js');

const ROOT = path.join(__dirname, '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.json': 'application/json; charset=utf-8' };

function lanIp() {
  const ifaces = os.networkInterfaces();
  for (const k of Object.keys(ifaces)) for (const it of ifaces[k] || []) if (it.family === 'IPv4' && !it.internal) return it.address;
  return '127.0.0.1';
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > (limit || 20 * 1024 * 1024)) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(new Error('invalid json')); } });
    req.on('error', reject);
  });
}
function json(res, code, obj) { const s = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(s); }
function csvCell(v) { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }

function startServer(opts) {
  opts = opts || {};
  const log = opts.log || ((...a) => console.log('[sync-server]', ...a));
  const store = new StoreServer(opts.file, opts.seed);
  const clients = new Map();
  let seq = 0;
  const wss = new WebSocketServer({ noServer: true });

  function clientList() { return Array.from(clients.values()).map(c => ({ id: c.id, kind: c.kind, name: c.name, terminal: c.terminal, at: c.at })); }
  function broadcast(msg, except) {
    const s = JSON.stringify(msg);
    wss.clients.forEach(ws => { if (ws !== except && ws.readyState === 1) { try { ws.send(s); } catch (e) { /* 忽略 */ } } });
  }
  function announce(event) {
    broadcast({ type: 'db:changed', rev: store.rev, db: store.publicDb(), clients: clientList(), event: event || null });
  }
  function auditEntry(payload, defUser) {
    return { user: (payload && payload.user) || defUser || '员工', role: (payload && payload.role) || '', terminal: (payload && payload.terminal) || '', client: (payload && payload.client) || '' };
  }
  /* 后厨划菜 / 手机端后厨单标记：带 itemId 时切换单品 cooked（划菜/取消划菜），否则标记整单已下厨单 */
  function markKot(payload, who) {
    const r = store.mutate(db => {
      const o = (db.orders || []).find(x => x.id === payload.orderId); if (!o) return { error: '订单不存在' };
      o.updatedAt = Date.now();
      if (payload.itemId) {
        const it = (o.items || []).find(i => i.uid === payload.itemId);
        if (!it) return { error: '菜品不存在' };
        it.cooked = payload.cooked !== false;
        db.audit.push(Object.assign({ id: Ops.uid('au'), time: Ops.nowStr(), action: it.cooked ? '划菜' : '取消划菜', detail: o.no + ' ' + it.name + ' x' + it.qty }, who));
        return { ok: true, cooked: it.cooked };
      }
      o.kotPrinted = true; (o.items || []).forEach(i => { i.newLine = false; });
      db.audit.push(Object.assign({ id: Ops.uid('au'), time: Ops.nowStr(), action: '后厨下单', detail: o.no + '（' + (who.client || who.terminal || '手机端') + ' 打印）' }, who));
      return { ok: true };
    });
    announce({ type: 'kot.marked', orderId: payload.orderId, itemId: payload.itemId || null });
    return r;
  }

  /* 储值卡短信通知：抵扣/充值/回充落库后异步发送 pending 的通知，结果回写流水并广播到所有终端。
     可靠性：① 发送在事务提交后触发，失败不会影响余额与订单；② 同一 msgId 网关侧只发一次，重试不会重复发送；
             ③ 失败按 30s × 次数退避重试（最多 5 次），服务启动时再扫描一次，重启不漏发；④ 后台可手动重发/重试 */
  let smsTimer = null, smsBusy = false;
  function scheduleSmsFlush() { clearTimeout(smsTimer); smsTimer = setTimeout(flushSms, 150); if (smsTimer.unref) smsTimer.unref(); }
  async function flushSms() {
    if (smsBusy || !store.db || !store.db.svLogs) return;
    const sv = (store.db.settings || {}).storedValue || {};
    if (sv.smsEnabled === false) return;
    const cfg = sv.sms || { provider: 'mock' };
    const now = Date.now();
    const list = store.db.svLogs.filter(l => l.sms && (l.sms.status === 'pending' || l.sms.status === 'failed') && (l.sms.attempts || 0) < 5 && (l.sms.status === 'pending' || !l.sms.nextAt || now >= l.sms.nextAt));
    if (!list.length) return;
    smsBusy = true;
    try {
      const storeName = ((store.db.settings || {}).store || {}).name || '';
      const results = await Promise.all(list.map(l => Sms.sendSms(cfg, { phone: l.phone, content: l.sms.content, msgId: l.sms.msgId, params: { amount: Ops.svRound(l.amount).toFixed(2), balance: Ops.svRound(l.balanceAfter).toFixed(2), time: l.time, store: storeName } }).then(r => Object.assign({ logId: l.id, msgId: l.sms.msgId }, r))));
      const r = store.mutate(db => {
        results.forEach(r => {
          const l = (db.svLogs || []).find(x => x.id === r.logId);
          if (!l || !l.sms || l.sms.msgId !== r.msgId) return;   // 期间已被手动重发（新 msgId）替换，丢弃过期结果
          if (r.ok) { l.sms.status = 'sent'; l.sms.provider = r.provider; l.sms.at = Ops.nowStr(); l.sms.error = ''; }
          else { l.sms.status = 'failed'; l.sms.attempts = (l.sms.attempts || 0) + 1; l.sms.provider = r.provider; l.sms.error = r.error || '发送失败'; l.sms.nextAt = Date.now() + 30000 * l.sms.attempts; }
        });
      });
      if (r) announce({ type: 'sv.sms', results: results.map(x => ({ logId: x.logId, ok: !!x.ok })) });   // 发送结果实时同步到各终端的流水页
    } catch (e) { log('sms flush error', e.message); }
    finally { smsBusy = false; }
  }
  const smsLoop = setInterval(flushSms, 30000); if (smsLoop.unref) smsLoop.unref();
  flushSms();

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const p = decodeURIComponent(u.pathname);
    try {
      /* ---------- API ---------- */
      if (p === '/api/health') return json(res, 200, { ok: true, rev: store.rev, initialized: !!store.db, clients: clients.size, port: server.address().port, lanIp: lanIp() });
      if (p === '/api/db' && req.method === 'GET') return json(res, 200, { rev: store.rev, db: store.publicDb(), serverTime: Date.now() });
      if (p === '/api/db' && req.method === 'POST') {
        const body = await readBody(req);
        const r = store.submit(body.db, body.baseRev, body.clientId);
        announce({ type: 'db:submit', clientId: body.clientId || null });
        return json(res, 200, Object.assign({ db: store.publicDb() }, r));
      }
      if (p === '/api/op' && req.method === 'POST') {
        const body = await readBody(req);
        const name = body.name, payload = Object.assign({}, body.payload || {});
        if (name === 'print.kot' || name === 'print.receipt') {
          const o = store.db && (store.db.orders || []).find(x => x.id === payload.orderId);
          if (!o) return json(res, 404, { ok: false, error: '订单不存在' });
          const r = name === 'print.kot' ? await (opts.onPrintKot && opts.onPrintKot(o, store.db)) : await (opts.onPrintReceipt && opts.onPrintReceipt(o, store.db));
          return json(res, 200, Object.assign({ ok: true }, r || {}));
        }
        if (name === 'kot.marked') {
          /* 出品看板划菜 / 手机端已自行打印后厨单，仅需标记 */
          const r = markKot(payload, Object.assign(auditEntry(payload, '后厨'), { client: (payload.client || 'api') }));
          return json(res, 200, Object.assign({ ok: true, rev: r ? r.rev : store.rev }, (r && r.result) || {}));
        }
        if (String(name).startsWith('sv.') || name === 'queue.take' || name === 'queue.call' || name === 'queue.recall' || name === 'queue.pass' || name === 'queue.requeue' || name === 'queue.seat' || name === 'queue.cancel' || name === 'queue.reorder' || name === 'queue.clearDone') {
          const who = auditEntry(payload, '员工');
          const isSv = String(name).startsWith('sv.');
          const r = store.mutate(db => (isSv ? Ops.svOp(db, name, Object.assign({}, payload, who)) : Ops.queueOp(db, name, Object.assign({}, payload, who))));
          if (r && r.result && r.result.error) return json(res, 400, r.result);
          announce({ type: name, result: r ? r.result : null, by: who });
          if (isSv) scheduleSmsFlush();
          return json(res, 200, Object.assign({ ok: true, rev: r ? r.rev : store.rev, db: store.publicDb() }, r ? r.result : { error: '服务端数据未初始化' }));
        }
        return json(res, 400, { ok: false, error: '未知操作 ' + name });
      }
      if (p === '/api/qrcode') {
        const text = u.searchParams.get('text') || '';
        if (!text) return json(res, 400, { error: 'missing text' });
        const buf = await QRCode.toBuffer(text, { type: 'png', width: Math.min(1200, +u.searchParams.get('size') || 320), margin: 1, errorCorrectionLevel: 'M' });
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }); return res.end(buf);
      }
      if (p === '/api/audit/export') {
        if (!store.db) return json(res, 400, { ok: false, error: '数据未初始化' });
        const list = (store.db.audit || []).slice().sort((a, b) => a.seq - b.seq);
        const verify = verifyAudit(list);
        const fmt = u.searchParams.get('fmt') || 'json';
        if (fmt === 'csv') {
          const head = ['序号', '时间', '操作人', '角色', '操作终端', '终端类型', '操作', '内容', '哈希'];
          const rows = list.map(e => [e.seq, e.time, e.user, e.role, e.terminal, e.client, e.action, e.detail, e.hash].map(csvCell).join(','));
          const csv = '\ufeff' + head.join(',') + '\n' + rows.join('\n') + '\n';
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="audit-' + Ops.todayStr() + '.csv"' }); return res.end(csv);
        }
        return json(res, 200, { ok: true, verified: verify, count: list.length, exportedAt: new Date().toISOString(), audit: list });
      }
      /* ---------- 扫码点餐（顾客侧，免登录） ---------- */
      if (p === '/api/public/booth') {
        if (!store.db) return json(res, 503, { ok: false, error: '门店服务尚未就绪，请稍后重试' });
        const code = u.searchParams.get('code') || '';
        const t = (store.db.tables || []).find(x => x.qr === code);
        if (!t) return json(res, 404, { ok: false, error: '二维码无效' });
        const o = t.orderId ? (store.db.orders || []).find(x => x.id === t.orderId && x.status === 'dining') : null;
        const store2 = store.db;
        return json(res, 200, { ok: true, storeName: store2.settings.storeName, tableName: t.name, seats: t.seats, code, logoText: (store2.settings.storeName || '龙').slice(0, 1),
          order: o ? { id: o.id, no: o.no, guests: o.guests, total: Ops.total(o), qty: (o.items || []).reduce((s, i) => s + Math.max(0, i.qty - (i.returned || 0)), 0) } : null,
          miniProgram: store2.settings.miniProgram || null });
      }
      if (p === '/api/public/menu') {
        if (!store.db) return json(res, 503, { ok: false, error: '门店服务尚未就绪' });
        const dishes = (store.db.dishes || []).map(d => ({ id: d.id, cat: d.cat, name: d.name, price: d.price, icon: d.icon, color: d.color, desc: d.desc, unit: d.unit || '份', stock: d.stock, specs: d.specs || [], methods: d.methods || [], taboos: d.taboos || [], dept: d.dept, combo: d.combo }));
        return json(res, 200, { ok: true, cats: store.db.cats || [], dishes, storeName: store.db.settings.storeName });
      }
      if (p === '/api/public/order' && req.method === 'POST') {
        if (!store.db) return json(res, 503, { ok: false, error: '门店服务尚未就绪' });
        const body = await readBody(req);
        let created = null, added = 0, append = false, err = null;
        const r = store.mutate(db => {
          const out = Ops.createScanOrder(db, { code: body.code, guests: body.guests, items: body.items, note: body.note, name: body.name, terminal: body.terminal || '微信扫码' });
          if (out.error) { err = out.error; return null; }
          created = out.order; added = out.added; append = out.append; return { orderId: out.order.id, no: out.order.no, added: out.added, append: out.append };
        });
        if (err) return json(res, 400, { ok: false, error: err });
        /* 自动同步后厨：主进程按部门直发 ESC/POS（不经过收银确认） */
        let printed = null;
        if (opts.onScanOrder) { try { printed = await opts.onScanOrder(created, store.db); } catch (e) { printed = { ok: false, error: e.message }; } }
        announce({ type: 'scan.order', orderId: created.id, no: created.no, tableName: (store.db.tables || []).find(t => t.id === created.tableId).name, added, append, printed });
        return json(res, 200, { ok: true, orderId: created.id, no: created.no, added, append, total: Ops.total(created), printed });
      }
      if (p === '/api/public/order' && req.method === 'GET') {
        const o = store.db && (store.db.orders || []).find(x => x.id === u.searchParams.get('id'));
        if (!o) return json(res, 404, { ok: false });
        return json(res, 200, { ok: true, id: o.id, no: o.no, status: o.status, total: Ops.total(o), payTime: o.payTime || '', items: (o.items || []).length });
      }
      if (p === '/api/public/queue') {
        if (!store.db) return json(res, 503, { ok: false });
        return json(res, 200, Object.assign({ ok: true, storeName: store.db.settings.storeName }, Ops.queueView(store.db)));
      }
      /* ---------- 扫码入口 ---------- */
      if (p.startsWith('/q/')) {
        const code = p.slice(3);
        res.writeHead(302, { Location: '/h5/index.html?t=' + encodeURIComponent(code) }); return res.end();
      }
      if (p === '/mobile') { res.writeHead(302, { Location: '/mobile/index.html' }); return res.end(); }
      if (p === '/screen/queue') { res.writeHead(302, { Location: '/screen/queue.html' }); return res.end(); }
      if (p === '/screen/kitchen') { res.writeHead(302, { Location: '/screen/kitchen.html' }); return res.end(); }

      /* ---------- 静态文件 ---------- */
      let file = path.join(ROOT, p === '/' ? 'index.html' : p);
      if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end('forbidden'); }
      if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
      if (!fs.existsSync(file)) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('404 ' + p); }
      const buf = fs.readFileSync(file);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      return res.end(buf);
    } catch (e) {
      log('request error', p, e.message);
      if (!res.headersSent) json(res, 500, { ok: false, error: e.message }); else res.end();
    }
  });

  server.on('upgrade', (req, socket, head) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname !== '/ws') { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, ws => {
      const c = { id: 'c' + (++seq), kind: u.searchParams.get('kind') || 'desktop', name: u.searchParams.get('name') || '', terminal: u.searchParams.get('terminal') || '', at: Ops.nowStr(), ws };
      clients.set(ws, c);
      ws.send(JSON.stringify({ type: 'hello', id: c.id, rev: store.rev, db: store.publicDb(), clients: clientList(), serverTime: Date.now() }));
      broadcast({ type: 'clients', clients: clientList() }, ws);
      log('client connected', c.id, c.kind, c.terminal);
      ws.on('message', async data => {
        try {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'ping') { ws.send(JSON.stringify({ type: 'pong', rev: store.rev, t: Date.now() })); return; }
          if (msg.type === 'submit') {
            const r = store.submit(msg.db, msg.baseRev, c.id);
            announce({ type: 'db:submit', clientId: c.id });
            ws.send(JSON.stringify({ type: 'submitted', reqId: msg.reqId, rev: store.rev, result: r }));
          }
          if (msg.type === 'op') {
            const payload = msg.payload || {};
            if (msg.name === 'print.kot' || msg.name === 'print.receipt') {
              const o = store.db && (store.db.orders || []).find(x => x.id === payload.orderId);
              const r = !o ? { ok: false, error: '订单不存在' } : (msg.name === 'print.kot' ? await (opts.onPrintKot && opts.onPrintKot(o, store.db)) : await (opts.onPrintReceipt && opts.onPrintReceipt(o, store.db)));
              ws.send(JSON.stringify({ type: 'op:result', name: msg.name, reqId: msg.reqId, result: r || { ok: true } }));
              return;
            }
            if (msg.name === 'kot.marked') {
              const r = markKot(payload, { user: payload.user, role: payload.role, terminal: c.terminal || payload.terminal, client: c.kind });
              ws.send(JSON.stringify({ type: 'op:result', name: msg.name, reqId: msg.reqId, result: Object.assign({ ok: true }, (r && r.result) || {}) }));
              return;
            }
            if (String(msg.name).startsWith('queue.')) {
              const who = { user: payload.user, role: payload.role, terminal: c.terminal || payload.terminal, client: c.kind };
              const r = store.mutate(db => Ops.queueOp(db, msg.name, Object.assign({}, payload, who)));
              announce({ type: msg.name, result: r ? r.result : null, by: who });
              ws.send(JSON.stringify({ type: 'op:result', name: msg.name, reqId: msg.reqId, result: (r && r.result) || { error: '服务端数据未初始化' } }));
            }
            /* 储值卡：充值 / 抵扣结单 / 退款回充 / 档位与账户维护，全部在服务端原子执行；完成后异步发送短信通知 */
            if (String(msg.name).startsWith('sv.')) {
              const who = { user: payload.user, role: payload.role, terminal: c.terminal || payload.terminal, client: c.kind };
              const r = store.mutate(db => Ops.svOp(db, msg.name, Object.assign({}, payload, who)));
              const result = (r && r.result) || { error: '服务端数据未初始化' };
              announce({ type: msg.name, result, by: who });
              ws.send(JSON.stringify({ type: 'op:result', name: msg.name, reqId: msg.reqId, result }));
              scheduleSmsFlush();
            }
          }
        } catch (e) { log('ws message error', e.message); }
      });
      ws.on('close', () => { clients.delete(ws); broadcast({ type: 'clients', clients: clientList() }); });
      ws.on('error', () => { clients.delete(ws); });
    });
  });

  /* 监听：默认 0.0.0.0 以便手机/大屏通过局域网访问；端口占用自动顺延 */
  return new Promise(resolve => {
    const tryListen = (port, left) => {
      server.once('error', err => {
        if (err.code === 'EADDRINUSE' && left > 0) { log('port', port, 'busy, trying', port + 1); tryListen(port + 1, left - 1); }
        else resolve({ ok: false, error: err.message });
      });
      server.listen(port, opts.host || '0.0.0.0', () => {
        const actual = server.address().port;
        const ip = lanIp();
        resolve({ ok: true, port: actual, host: opts.host || '0.0.0.0', url: 'http://' + ip + ':' + actual, localUrl: 'http://127.0.0.1:' + actual, lanIp: ip, clients: clientList, store, server });
      });
    };
    tryListen(opts.port || 8787, 10);
  });
}

module.exports = { startServer, lanIp };

/* 独立启动：node electron/server.js [--port=8787]（无 Electron 时用 Temp 下的数据文件，便于浏览器联调） */
if (require.main === module) {
  const portArg = (process.argv.find(a => a.startsWith('--port=')) || '').split('=')[1];
  let seed = null;
  try { seed = require('../js/data.js'); } catch (e) { console.error('读取种子数据失败', e.message); }
  const file = process.env.STORE_DB || path.join(os.tmpdir(), 'freepos-store-server', 'store-db.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  startServer({ file, seed, port: +portArg || 8787, log: (...a) => console.log(...a) }).then(r => {
    console.log('门店同步服务已启动：' + r.url + '   （手机员工端 ' + r.url + '/mobile/index.html ，H5 点餐 ' + r.url + '/h5/index.html）');
  }).catch(err => { console.error('启动失败', err); process.exit(1); });
}
