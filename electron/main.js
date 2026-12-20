/* 免费收银系统自配版 · Electron 主进程：窗口、系统打印机、ESC/POS 原始打印、门店同步服务、自检 */
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const escpos = require('./escpos');
const { startServer } = require('./server');
const Kot = require('../js/kot');

let mainWindow = null;
let sync = null;          // 门店同步服务句柄 { url, port, store, clients, server }
let printLog = [];        // 服务端触发打印的结果（自检用）

/* 自检模式：electron . --selftest[=输出json路径]  （可叠加 --raw-print=host[:port] / --print-receipt[=设备名]）
   使用临时数据目录，不影响正式数据，也便于在受限环境中运行 */
const selftestArg = process.argv.find(a => a === '--selftest' || a.startsWith('--selftest='));
const selftestFile = selftestArg ? (selftestArg.includes('=') ? selftestArg.split('=').slice(1).join('=') : path.join(app.getPath('temp'), 'freepos-selftest.json')) : null;
if (selftestArg) app.setPath('userData', path.join(app.getPath('temp'), 'freepos-selftest'));

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

function createWindow(opts) {
  const win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1024, minHeight: 680,
    show: opts.show !== false,
    autoHideMenuBar: true,
    title: '免费收银系统自配版 · 重餐版',
    backgroundColor: '#0d1424',
    icon: path.join(__dirname, '..', 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false
    }
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, '..', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  return win;
}

/* ---------- 后厨自动打印（扫码订单 / 手机端请求），不经收银确认 ---------- */
async function printKot(o, db, opts) {
  const groups = Kot.build(db, o, opts || {});
  const results = [];
  for (const g of groups) {
    const p = g.printer;
    if (p && p.enabled && p.ip) {
      const buf = escpos.build(g.lines);
      let last = { ok: false, error: '未发送' };
      for (let i = 0; i < (p.copies || 1); i++) last = await escpos.send(p.ip, 9100, buf, 3000);
      results.push({ dept: g.dept, ip: p.ip, ok: !!last.ok, error: last.error || '' });
    } else results.push({ dept: g.dept, ip: p ? p.ip : '-', ok: false, error: p ? '打印机未启用' : '未配置打印机' });
  }
  printLog.push({ time: new Date().toISOString(), no: o.no, results });
  if (printLog.length > 200) printLog.shift();
  const ok = results.filter(r => r.ok).length;
  return { ok: ok > 0, okCount: ok, total: results.length, results, depts: results.filter(r => r.ok).map(r => r.dept) };
}

/* ---------- IPC ---------- */
ipcMain.handle('app:info', () => ({ version: app.getVersion(), electron: process.versions.electron, platform: process.platform, isPackaged: app.isPackaged, syncUrl: sync ? sync.url : '', syncPort: sync ? sync.port : 0 }));

ipcMain.handle('sync:info', () => sync ? { ok: true, url: sync.url, localUrl: sync.localUrl, port: sync.port, lanIp: sync.lanIp, rev: sync.store.rev, clients: sync.clients() } : { ok: false, error: '同步服务未启动' });

/* 单机模式下桌台二维码由主进程生成（服务模式由 /api/qrcode 提供） */
ipcMain.handle('qr:png', async (e, text, size) => {
  try { return { ok: true, dataUrl: await require('qrcode').toDataURL(String(text || ''), { width: +size || 300, margin: 1 }) }; }
  catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.handle('print:list', async e => {
  try {
    const list = await e.sender.getPrintersAsync();
    return { ok: true, printers: list.map(p => ({ name: p.displayName || p.name, isDefault: p.isDefault })) };
  } catch (err) { return { ok: false, error: err.message, printers: [] }; }
});

/* 用系统打印驱动静默打印当前页面（小票机装了 Windows 驱动即可） */
ipcMain.handle('print:receipt', async (e, opts) => {
  const o = opts || {};
  try {
    const list = await e.sender.getPrintersAsync();
    let device = o.deviceName ? list.find(p => p.displayName === o.deviceName || p.name === o.deviceName) : null;
    if (!device) device = list.find(p => p.isDefault) || list[0];
    if (!device) return { ok: false, error: '未检测到任何打印机，请先在 Windows 中安装小票机驱动' };
    await new Promise((resolve, reject) => {
      e.sender.print({ silent: true, deviceName: device.displayName || device.name, copies: o.copies || 1, printBackground: true, margins: { marginType: 'none' } }, (ok, err) => ok ? resolve() : reject(err || new Error('打印失败')));
    });
    return { ok: true, device: device.displayName || device.name };
  } catch (err) { return { ok: false, error: err.message }; }
});

/* ESC/POS 原始指令 → 网口热敏打印机（后厨分单），无需驱动 */
ipcMain.handle('print:raw', async (e, opts) => {
  const o = opts || {};
  try {
    const buf = o.test ? escpos.testTicket(o.storeName) : escpos.build(o.lines);
    let last = { ok: false, error: '未配置打印机' };
    for (let i = 0; i < (o.copies || 1); i++) last = await escpos.send(o.host, o.port || 9100, buf, o.timeout || 3000);
    return last;
  } catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.handle('net:ping', async (e, o) => escpos.ping(o.host, o.port || 9100, o.timeout || 1500));

ipcMain.handle('app:reset', async () => { await mainWindow.webContents.session.clearStorageData(); return { ok: true }; });

/* 手机端请求：用收银主窗口的打印管线出小票（系统驱动） */
async function printReceiptViaRenderer(orderId) {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: '收银主窗口不可用' };
  const r = await mainWindow.webContents.executeJavaScript('window.POS && window.POS.printOrderReceipt ? window.POS.printOrderReceipt(' + JSON.stringify(orderId) + ') : { ok: false, error: "收银端未就绪" }');
  return r;
}

function httpJson(url, method, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(url, { method: method || 'GET', headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, res => {
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => { try { resolve({ status: res.statusCode, body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null }); } catch (e) { resolve({ status: res.statusCode, body: null, raw: Buffer.concat(chunks).toString('utf8').slice(0, 200) }); } });
    });
    req.on('error', reject); req.setTimeout(8000, () => req.destroy(new Error('timeout')));
    if (data) req.write(data); req.end();
  });
}
function httpGet(url) {
  return new Promise((resolve, reject) => {
    http.get(url, res => { const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, buf: Buffer.concat(chunks) })); }).on('error', reject);
  });
}

/* ---------- 启动门店同步服务（桌面端 = 服务端，手机/H5/大屏经局域网连接） ---------- */
async function startSyncService() {
  const file = path.join(app.getPath('userData'), 'store-db.json');
  let port = 8787;
  try { if (fs.existsSync(file)) { const saved = JSON.parse(fs.readFileSync(file, 'utf8')); port = (saved.db && saved.db.settings && saved.db.settings.syncPort) || 8787; } } catch (e) { /* 忽略 */ }
  const argPort = process.argv.find(a => a.startsWith('--port='));
  if (argPort) port = +argPort.split('=')[1] || 8787;
  if (selftestArg) port = 0; // 自检：随机端口，避免与正式实例冲突
  sync = await startServer({
    file, port,
    log: (...a) => console.log('[sync]', ...a),
    onScanOrder: (order, db) => printKot(order, db, { operator: '顾客扫码·自动' }),
    onPrintKot: (order, db) => printKot(order, db, {}),
    onPrintReceipt: order => printReceiptViaRenderer(order.id)
  });
  if (sync.ok) console.log('门店同步服务已启动：' + sync.url + '  （手机端 ' + sync.url + '/mobile ，大屏 ' + sync.url + '/screen/queue ）');
  else console.error('门店同步服务启动失败：' + sync.error);
  return sync;
}

/* ---------- 自检模式：electron . --selftest=<输出json路径> ---------- */
async function selfTest(outFile) {
  const result = { time: new Date().toISOString(), app: { version: app.getVersion(), electron: process.versions.electron, platform: process.platform, isPackaged: app.isPackaged }, checks: [] };
  const srv = await startSyncService();
  const win = createWindow({ show: false });
  const errs = [];
  win.webContents.on('console-message', (e, level, msg) => { if (level >= 2) errs.push(msg); });
  await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
  const check = (name, ok, detail, level) => result.checks.push({ name, ok: !!ok, level: level || 'fail', detail: detail || '' });
  check('页面加载', true, 'index.html did-finish-load');
  const info = await win.webContents.executeJavaScript('({ hasDesktop: !!(window.desktop && window.desktop.isDesktop), hasStore: !!(window.Store), title: document.title, loginVisible: !document.getElementById("loginView").classList.contains("hidden") })');
  check('渲染进程桥接(window.desktop)', info.hasDesktop, 'isDesktop=' + info.hasDesktop);
  check('数据层与登录页', info.hasStore && info.loginVisible, info.title);
  const printers = await win.webContents.getPrintersAsync().catch(() => []);
  check('系统打印机枚举', printers.length > 0, printers.length + ' 台：' + printers.map(p => p.displayName).join(' / '));
  result.printers = printers.map(p => p.displayName);
  /* 用打印渲染管线输出一张 80mm 样例小票 PDF（不耗纸），验证小票模板与打印样式 */
  try {
    await win.webContents.executeJavaScript('document.getElementById("printRoot").innerHTML = window.POS.testReceiptHTML()');
    const pdf = await win.webContents.printToPDF({ printBackground: true, margins: { marginType: 'none' }, pageSize: { width: 3.15, height: 8.5 } }); // 80mm 热敏纸宽，单位英寸
    const pdfPath = path.join(path.dirname(outFile), 'sl_receipt_preview.pdf');
    fs.writeFileSync(pdfPath, pdf);
    check('小票模板打印渲染(80mm PDF)', pdf.length > 1500, (pdf.length / 1024).toFixed(1) + ' KB → ' + pdfPath);
  } catch (err) { check('小票模板打印渲染(80mm PDF)', false, err.message); }
  const settings = await win.webContents.executeJavaScript('(function(){var d=JSON.parse(localStorage.getItem("tlpos_db_v1")||"null"); if(!d) return null; try{ return d.settings.printers; }catch(e){ return null; } })()');
  if (settings && settings.kitchen) {
    for (const k of settings.kitchen.filter(k => k.enabled)) {
      const r = await escpos.ping(k.ip, 9100, 1500);
      /* 后厨打印机不在当前局域网属于环境问题，记为警告而非失败 */
      check('后厨打印机 ' + k.dept + ' ' + k.ip + ':9100', r.ok, r.ok ? '可达' : r.error, r.ok ? 'fail' : 'warn');
    }
  }
  /* ---------- 门店同步服务链路自检 ---------- */
  if (srv.ok) {
    const base = srv.localUrl;
    try {
      const health = await httpJson(base + '/api/health');
      check('同步服务 HTTP 健康', health.status === 200 && health.body.ok, 'port ' + srv.port + ' lan ' + srv.lanIp);
      /* 渲染进程 → 服务端 WebSocket 已连接并完成首次库同步 */
      await new Promise(r => setTimeout(r, 1500));
      const syncInfo = await win.webContents.executeJavaScript('window.Sync ? window.Sync.status() : null');
      check('桌面端 WebSocket 实时同步', syncInfo && syncInfo.mode === 'server' && syncInfo.connected, JSON.stringify(syncInfo));
      check('服务端已持有门店数据', srv.store.db && (srv.store.db.tables || []).length > 0, 'tables=' + (srv.store.db && srv.store.db.tables.length));
      /* 自检数据目录会累积历次运行留下的自检订单（桌台一直被占着）：先清台，保证有空闲桌台建单，自检可重复执行 */
      srv.store.mutate(db => { (db.tables || []).forEach(t => { const o = t.orderId && (db.orders || []).find(x => x.id === t.orderId); if (o && o.status === 'dining' && /自检/.test(o.note || '')) { t.status = 'idle'; t.orderId = null; } }); });
      /* 扫码点餐：模拟微信 H5 提交一单 → 自动后厨打印 + 广播 */
      const tbl = (srv.store.db.tables || []).find(t => t.status === 'idle');
      const dish = (srv.store.db.dishes || []).find(d => d.stock > 0);
      const before = printLog.length;
      const order = await httpJson(base + '/api/public/order', 'POST', { code: tbl.qr, guests: 2, items: [{ dishId: dish.id, qty: 1, spec: (dish.specs[0] || {}).opts && dish.specs[0].opts[0], method: '', note: '' }], note: '自检订单', terminal: '自检脚本' });
      check('扫码点餐下单(H5→服务端)', order.status === 200 && order.body.ok, JSON.stringify(order.body));
      const sOrder = (srv.store.db.orders || []).find(o => o.id === (order.body || {}).orderId);
      check('扫码订单直入制作流程', sOrder && sOrder.kotPrinted === true && sOrder.status === 'dining', sOrder ? sOrder.no + ' kotPrinted=' + sOrder.kotPrinted : 'not found');
      check('扫码订单触发后厨自动打印', printLog.length > before, JSON.stringify((printLog[printLog.length - 1] || {}).results));
      await new Promise(r => setTimeout(r, 1200));
      const seen = await win.webContents.executeJavaScript('(function(){ var d=window.Store.get(); var o=d.orders.filter(function(x){return x.source==="scan"}); return { scanOrders:o.length, dining:d.tables.filter(function(t){return t.status==="dining"}).length, hasTbl: !!(d.tables||[]).find(function(t){return t.qr}) }; })()');
      check('扫码订单实时广播至收银端', seen.scanOrders > 0, JSON.stringify(seen));
      check('桌台专属二维码已生成', seen.hasTbl, 'tables=' + seen.hasTbl);
      /* 排队叫号：取号 → 叫号 → 过号重排 */
      const tk = await httpJson(base + '/api/op', 'POST', { name: 'queue.take', payload: { guests: 3, client: 'selftest', terminal: '自检脚本' } });
      const call = tk.body && tk.body.ticket ? await httpJson(base + '/api/op', 'POST', { name: 'queue.call', payload: { mealType: tk.body.ticket.mealType, client: 'selftest' } }) : { body: null };
      const re = call.body && call.body.ticket ? await httpJson(base + '/api/op', 'POST', { name: 'queue.requeue', payload: { id: call.body.ticket.id, client: 'selftest' } }) : { body: null };
      check('排队叫号全流程(取号/叫号/重排)', tk.body && tk.body.ok && call.body && call.body.ok && re.body && re.body.ok, (tk.body || {}).error || ((tk.body || {}).ticket || {}).no + ' → 叫号 ' + ((call.body || {}).ticket || {}).no + ' → 重排 ' + ((re.body || {}).ticket || {}).status);
      const qv = await httpJson(base + '/api/public/queue');
      check('大屏叫号数据接口', qv.status === 200 && qv.body.ok && qv.body.lastCall, ((qv.body || {}).lastCall || {}).speech);
      /* 储值卡：档位配置 → 开户充值（赠送到账）→ 抵扣结单（原子扣减）→ 短信通知（mock 网关）→ 退款回充 → 异常提示 */
      const svPhone = '13900000099';
      const svCall = async (name, payload) => (await httpJson(base + '/api/op', 'POST', { name, payload: Object.assign({ client: 'selftest', terminal: '自检脚本' }, payload) })).body;
      const svTiers = ((await httpJson(base + '/api/db')).body.db.svTiers) || [];
      const svTierSaved = await svCall('sv.tier.save', { tier: { amount: 300, bonus: 50 } });
      /* 自检数据目录可能残留上次运行的账户：以充值前余额为基线做增量断言，保证自检可重复执行 */
      const svTierOk = svTierSaved.ok || /已存在/.test(svTierSaved.error || '');   // 档位已存在时保存被拒绝，视为规则已生效
      const svPre = (((await httpJson(base + '/api/db')).body.db.svCards) || []).find(c => c.phone === svPhone);
      const svBase = Math.round(((svPre ? +svPre.balance : 0) + 350) * 100) / 100;
      const svRc = await svCall('sv.recharge', { phone: svPhone, amount: 300, payMethod: '现金', name: '自检客户' });
      check('储值卡档位规则配置与开户充值(赠送到账)', svTiers.length > 0 && svTierOk && svRc.ok && svRc.card && svRc.card.balance === svBase && svRc.bonus === 50, 'tiers=' + svTiers.length + (svTierSaved.ok ? '' : ' ' + svTierSaved.error) + ' bonus=' + (svRc || {}).bonus + ' balance=' + ((svRc || {}).card || {}).balance + '（充值前 ' + (svPre ? svPre.balance : '未开户') + '）');
      const svTbl = (srv.store.db.tables || []).find(t => t.status === 'idle');
      const svOrder = await httpJson(base + '/api/public/order', 'POST', { code: svTbl.qr, guests: 2, items: [{ dishId: dish.id, qty: 2, spec: (dish.specs[0] || {}).opts && dish.specs[0].opts[0], method: '', note: '' }], note: '储值卡自检', terminal: '自检脚本' });
      const svPay = await svCall('sv.pay', { orderId: svOrder.body.orderId, phone: svPhone, amount: svOrder.body.total, others: [], extra: {} });
      const svPaid = (srv.store.db.orders || []).find(o => o.id === svOrder.body.orderId);
      const svBal = svPay.card ? Math.round((svBase - svOrder.body.total) * 100) / 100 : -1;
      check('储值卡抵扣结单(原子扣减+支付明细+流水)', svPay.ok && svPaid && svPaid.status === 'paid' && svPaid.payments[0].method === '储值卡' && svPay.card.balance === svBal && !!svPay.log && svPay.log.balanceAfter === svBal, 'total=' + svOrder.body.total + ' balance=' + ((svPay || {}).card || {}).balance);
      const svText = (svPay.log && svPay.log.sms && svPay.log.sms.content) || '';
      check('消费短信文案(消费金额/剩余额度/时间)', svText.indexOf('消费' + svOrder.body.total.toFixed(2) + '元') >= 0 && svText.indexOf(svBal.toFixed(2) + '元') >= 0 && /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(svText), svText);
      await new Promise(r => setTimeout(r, 1500));
      const svLog = (((await httpJson(base + '/api/db')).body.db.svLogs) || []).find(l => l.id === (svPay.log || {}).id);
      check('短信通知已发送(mock 网关，与流水同库可追溯)', svLog && svLog.sms.status === 'sent' && !!svLog.sms.msgId, JSON.stringify(svLog && svLog.sms));
      const svDup = await svCall('sv.pay', { orderId: svOrder.body.orderId, phone: svPhone, amount: 1, others: [], extra: {} });
      const svMiss = await svCall('sv.lookup', { phone: '13800000000' });
      const svBad = await svCall('sv.recharge', { phone: '123', amount: 100 });
      const svRefund = await svCall('sv.refund', { orderId: svOrder.body.orderId });
      check('异常提示(重复结算/未开户/手机号格式)与退款回充', !svDup.ok && svDup.error.indexOf('不能重复结算') >= 0 && !svMiss.ok && svMiss.error.indexOf('未绑定储值卡') >= 0 && !svBad.ok && svBad.error.indexOf('手机号格式') >= 0 && svRefund.ok && svRefund.card.balance === svBase, [svDup.error, svMiss.error, svBad.error, 'balance=' + ((svRefund || {}).card || {}).balance].join(' | '));
      /* 储值卡专项统计 / 数据校验（v1.2.0）：报表合计 ≡ 流水合计 ≡ 账户累计；校验发现问题 → 按流水修复 */
      const svOps = require('../js/shared-ops.js');
      const svDb = srv.store.db;
      const svLg = t => svOps.svRound((svDb.svLogs || []).filter(l => l.type === t).reduce((s, l) => s + (+l.amount || 0), 0));
      const svDay = (() => { const x = new Date(); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); })();
      const svSt = await svCall('sv.stats', {});
      const svStT = await svCall('sv.stats', { from: svDay, to: svDay });
      const svStB = await svCall('sv.stats', { from: svDay, to: svDay, storeId: 'NOPE' });
      const svShare = svOps.svRound((svSt.byType || []).reduce((s, g) => s + g.share, 0));
      check('储值卡专项统计(总余额/新增储值/扣减/消费笔数/等级占比/门店维度)：合计与流水、账户一致，支持时间·门店筛选', svSt.ok && svSt.cardCount >= 1 && svSt.rechargeAmount === svLg('recharge') && svSt.deductAmount === svLg('pay') && svSt.consumeCount === (svDb.svLogs || []).filter(l => l.type === 'pay').length && svSt.balanceTotal === svOps.svRound(svDb.svCards.filter(c => c.status === 'active').reduce((s, c) => s + c.balance, 0)) && svSt.byType.length >= 1 && Math.abs(svShare - 100) < 0.11 && svSt.byStore.length === 1 && svStT.rechargeAmount === svSt.rechargeAmount && svStT.daily.length === 1 && svStB.rechargeAmount === 0 && svStB.consumeCount === 0, JSON.stringify({ cards: svSt.cardCount, balance: svSt.balanceTotal, recharge: svSt.rechargeAmount, deduct: svSt.deductAmount, consumes: svSt.consumeCount, share: svShare, byStore: svSt.byStore.length }));
      const svVf = await svCall('sv.verify', {});
      check('储值卡数据校验：账户累计 ≡ 流水合计 ≡ 报表合计，全部通过', svVf.ok === true && !svVf.issues.length && svVf.cards === svDb.svCards.length && svVf.logs === svDb.svLogs.length && svVf.totals.rechargeAmount === svSt.rechargeAmount && svVf.totals.deductAmount === svSt.deductAmount && svVf.totals.balanceTotal === svSt.balanceTotal, JSON.stringify({ ok: svVf.ok, cards: svVf.cards, logs: svVf.logs, issues: (svVf.issues || []).length }));
      const svBadDb = JSON.parse(JSON.stringify(svDb)); const svBadCard = svBadDb.svCards[0]; svBadCard.balance = svOps.svRound(svBadCard.balance + 1); svBadCard.consumeCount = (svBadCard.consumeCount || 0) + 1;
      const svVb = svOps.svVerify(svBadDb), svRp = svOps.svOp(svBadDb, 'sv.repair', { cardId: svBadCard.id, user: '自检', role: 'manager' });
      check('校验能发现问题并可修复(模拟账户被改坏→校验列出问题→修复按流水重算)', svVb.ok === false && svVb.issues.length === 2 && svRp.ok && svRp.fixed === 2 && svRp.card.balance === svDb.svCards[0].balance && svRp.card.consumeCount === svDb.svCards[0].consumeCount, 'issues=' + JSON.stringify(svVb.issues) + ' fixed=' + svRp.fixed);
      /* 二维码与静态页面 */
      const qr = await httpGet(base + '/api/qrcode?text=' + encodeURIComponent(srv.url + '/q/' + tbl.qr));
      check('桌台二维码生成(PNG)', qr.status === 200 && qr.buf.length > 500 && qr.buf[1] === 0x50, qr.buf.length + ' bytes');
      for (const pg of ['/h5/index.html', '/mobile/index.html', '/screen/queue.html', '/screen/kitchen.html', '/js/shared-ops.js']) {
        const r = await httpGet(base + pg);
        check('页面/资源可访问 ' + pg, r.status === 200 && r.buf.length > 200, r.status + ' ' + r.buf.length + ' bytes');
      }
      const redir = await new Promise(resolve => { http.get(base + '/q/' + tbl.qr, res => { res.resume(); resolve(res.statusCode); }).on('error', () => resolve(0)); });
      check('扫码入口 /q/<桌台码> 跳转', redir === 302, 'HTTP ' + redir);
      const audit = await httpJson(base + '/api/audit/export?fmt=json');
      check('审计日志哈希链校验', audit.body && audit.body.ok && audit.body.verified && audit.body.verified.ok, 'count=' + ((audit.body || {}).count) + ' ' + JSON.stringify((audit.body || {}).verified));
      /* 手机端 / H5 / 大屏：在隐藏窗口中加载，检查脚本无错误且应用就绪 */
      for (const pg of ['/mobile/index.html', '/h5/index.html?t=' + tbl.qr, '/screen/queue.html', '/screen/kitchen.html']) {
        const w = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: false } });
        const perrs = [];
        w.webContents.on('console-message', (e, level, msg) => { if (level >= 2) perrs.push(msg); });
        await w.loadURL(srv.localUrl + pg);
        await new Promise(r => setTimeout(r, 1500));
        const ready = await w.webContents.executeJavaScript('(window.APP_READY === true)').catch(() => false);
        check('页面运行无错误 ' + pg.split('?')[0], ready && perrs.filter(m => !/Electron Security Warning/.test(m)).length === 0, 'ready=' + ready + (perrs.length ? ' errors: ' + perrs.slice(0, 3).join(' | ') : ''));
        if (pg.startsWith('/mobile')) { const wsCount = srv.clients().length; check('手机端已接入 WebSocket', wsCount >= 2, '在线终端 ' + wsCount); }
        w.destroy();
      }
      result.sync = { url: srv.url, port: srv.port, lanIp: srv.lanIp, clients: srv.clients() };
    } catch (err) { check('同步服务链路自检', false, err.message); }
  } else check('门店同步服务启动', false, srv.error);
  const argPrint = process.argv.find(a => a.startsWith('--print-receipt'));
  if (argPrint) {
    const devName = argPrint.includes('=') ? argPrint.split('=')[1] : '';
    await win.webContents.executeJavaScript('document.getElementById("printRoot").innerHTML = window.POS.testReceiptHTML()');
    const r = await win.webContents.executeJavaScript('window.desktop.printReceipt({ deviceName: ' + JSON.stringify(devName) + ' })');
    check('真实小票打印（打印机驱动）', r && r.ok, JSON.stringify(r));
  }
  /* --raw-print=host[:port]：经渲染进程 IPC → 主进程 TCP 发送一张 ESC/POS 测试页 */
  const argRaw = process.argv.find(a => a.startsWith('--raw-print='));
  if (argRaw) {
    const parts = argRaw.split('=')[1].split(':');
    const r = await win.webContents.executeJavaScript('window.desktop.printRaw({ host: ' + JSON.stringify(parts[0]) + ', port: ' + (parts[1] || 9100) + ', test: true })');
    check('后厨 ESC/POS 发送（IPC→TCP）', r && r.ok, JSON.stringify(r));
  }
  await new Promise(r => setTimeout(r, 400));
  const realErrs = errs.filter(m => !/Electron Security Warning/.test(m));
  check('控制台无错误', realErrs.length === 0, realErrs.slice(0, 5).join(' | '));
  result.warnings = result.checks.filter(c => !c.ok && c.level === 'warn').map(c => c.name + '：' + c.detail);
  result.ok = result.checks.every(c => c.ok || c.level === 'warn');
  if (sync && sync.store && sync.store.persistNow) sync.store.persistNow();
  fs.writeFileSync(outFile, JSON.stringify(result, null, 2), 'utf8');
  /* 终端可直接阅读的结论 */
  for (const c of result.checks) console.log('[' + (c.ok ? 'PASS' : c.level === 'warn' ? 'WARN' : 'FAIL') + '] ' + c.name + (c.detail ? '  ::  ' + c.detail : ''));
  console.log((result.ok ? '自检通过' : '自检失败') + '，报告：' + outFile);
  win.destroy();
}

app.whenReady().then(async () => {
  if (selftestArg) {
    try { await selfTest(selftestFile); } catch (err) { try { fs.writeFileSync(selftestFile, JSON.stringify({ ok: false, fatal: err.message })); } catch (e) {} console.error('自检异常：' + err.message); }
    app.quit(); return;
  }
  mainWindow = createWindow({});
  await startSyncService();
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('second-instance', () => { if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); } });
app.on('before-quit', () => { if (sync && sync.store && sync.store.persistNow) { try { sync.store.persistNow(); } catch (e) { /* 忽略 */ } } });
