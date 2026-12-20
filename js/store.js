/* 免费收银系统自配版 · 数据层：localStorage 持久化 + 离线队列 + 同步模拟 */
window.Store = (function () {
  const KEY = 'tlpos_db_v1';
  let db = null;
  let saveTimer = null;
  const listeners = {};

  function uid(prefix) {
    return (prefix || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        db = JSON.parse(raw);
        ensureShape(db);
        return db;
      }
    } catch (e) { console.warn('[store] load failed', e); }
    db = JSON.parse(JSON.stringify(window.SEED));
    db.queue = [];      // 离线待同步队列
    db.holds = [];      // 挂单
    db.session = null;  // 当前登录
    db.currentShift = null;
    db.configDrafts = [];
    db.seq = { order: 4 };
    ensureShape(db);
    save(true);
    return db;
  }

  /* 新增集合/字段的向下兼容：排队号票、预定时间段、桌台二维码、审计日志字段 */
  function ensureShape(d) {
    if (!d.queue) d.queue = [];
    if (!d.holds) d.holds = [];
    if (!d.configDrafts) d.configDrafts = [];
    if (!d.reservations) d.reservations = [];
    if (!d.tickets) d.tickets = [];
    if (!d.queueMeta) d.queueMeta = { seq: {}, lastCall: null };
    if (!d.audit) d.audit = [];
    if (!d.settings) d.settings = {};
    if (d.settings.printers && d.settings.printers.receipt && d.settings.printers.receipt.deviceName === undefined) d.settings.printers.receipt.deviceName = '';
    if (!d.settings.storeCode) d.settings.storeCode = 'SL' + Math.random().toString(16).slice(2, 8).toUpperCase();
    if (!d.settings.syncPort) d.settings.syncPort = 8787;
    if (!d.settings.miniProgram) d.settings.miniProgram = { appId: '', path: 'pages/order/index' };
    (d.tables || []).forEach(t => { if (!t.qr) t.qr = d.settings.storeCode + '-' + Math.random().toString(16).slice(2, 10).toUpperCase(); });
    d.reservations.forEach(r => { if (!r.date && r.time) { r.date = nowStr().slice(0, 10); const m = /(\d{1,2}):(\d{2})/.exec(r.time); r.start = m ? m[1].padStart(2, '0') + ':' + m[2] : '18:00'; r.end = r.start; r.time = undefined; } if (!r.end || r.end <= r.start) { const [hh, mm] = (r.start || '18:00').split(':').map(Number); r.end = String(hh + 2).padStart(2, '0') + ':' + String(mm).padStart(2, '0'); } });
    /* 储值卡：档位 / 账户 / 流水 / 设置（本地库也需有默认档位，避免整库推送时把服务端档位当作"已删除"） */
    if (window.SharedOps && window.SharedOps.svEnsure) window.SharedOps.svEnsure(d);
    return d;
  }

  function persistLocal() {
    try {
      const clone = Object.assign({}, db);
      localStorage.setItem(KEY, JSON.stringify(clone));
    } catch (e) { console.warn('[store] save failed', e); }
  }

  function save(immediate) {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (immediate) persistLocal(); else saveTimer = setTimeout(persistLocal, 300);
    /* 实时同步层：本地任何修改 → 推送到门店服务（standalone 模式下自动忽略） */
    if (window.Sync) window.Sync.schedulePush();
  }

  /* 服务端下发整库 → 热替换本地数据（保留本终端的登录态与离线队列） */
  function replaceDb(newDb, opts) {
    if (!newDb) return;
    const keep = { session: db ? db.session : null, queue: db ? db.queue : [], configDrafts: db ? db.configDrafts : [] };
    /* 离线模拟开关属本机状态，不随服务端库覆盖 */
    const offlineMode = db && db.settings ? db.settings.offlineMode : undefined;
    db = Object.assign({}, newDb, keep);
    if (offlineMode !== undefined && db.settings) db.settings.offlineMode = offlineMode;
    ensureShape(db);
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    persistLocal();
    emit('change', Object.assign({ rev: newDb.rev, remote: true }, opts || {}));
  }

  function on(evt, fn) { (listeners[evt] = listeners[evt] || []).push(fn); }
  function off(evt, fn) { listeners[evt] = (listeners[evt] || []).filter(f => f !== fn); }
  function emit(evt, payload) { (listeners[evt] || []).slice().forEach(fn => { try { fn(payload); } catch (e) { console.error(e); } }); }

  /* 操作日志：操作人 / 角色 / 时间 / 内容 / 操作终端 / 终端类型；哈希链由服务端（或本机）统一接链，不可篡改 */
  function audit(action, detail) {
    const s = db.session || {};
    const entry = {
      id: uid('au'), time: nowStr(), user: s.name || '系统', role: s.role || '',
      terminal: (window.Sync && window.Sync.terminalName()) || (window.CLIENT_KIND || 'desktop'),
      client: window.CLIENT_KIND || 'desktop', action, detail: detail || ''
    };
    db.audit.push(entry);
    if (window.Sync && window.Sync.mode === 'standalone') window.Sync.finalizeLocalAudit();
    save();
  }

  function nowStr() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function timeStr() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  /* ---------- 网络/离线 ---------- */
  let online = navigator.onLine;
  function isOffline() { return db.settings.offlineMode || !online; }

  window.addEventListener('online', () => { online = true; emit('net', { offline: isOffline() }); trySync(); });
  window.addEventListener('offline', () => { online = false; emit('net', { offline: isOffline() }); });

  function setOffline(v) {
    db.settings.offlineMode = v;
    save();
    emit('net', { offline: isOffline() });
    if (!v) trySync();
  }

  function enqueue(type, payload) {
    const task = { id: uid('q'), type, payload, time: nowStr(), state: 'pending', tries: 0 };
    db.queue.push(task);
    save();
    emit('queue', db.queue);
    return task;
  }

  function trySync() {
    if (isOffline()) return;
    const pending = db.queue.filter(q => q.state === 'pending');
    if (!pending.length) return;
    pending.forEach(q => { q.state = 'syncing'; });
    emit('queue', db.queue);
    setTimeout(() => {
      pending.forEach(q => {
        q.state = 'synced';
        q.tries = (q.tries || 0) + 1;
        if (q.type === 'order' && q.payload && q.payload.orderId) {
          const o = db.orders.find(x => x.id === q.payload.orderId);
          if (o) o.syncState = 'synced';
        }
      });
      save();
      emit('queue', db.queue);
      emit('synced', pending.length);
    }, 900 + Math.random() * 800);
  }

  /* ---------- 业务方法 ---------- */
  function newOrderNo(table) {
    db.seq.order = (db.seq.order || 1) + 1;
    return table.name + '-' + String(db.seq.order).padStart(3, '0');
  }

  function openTable(tableId, guests) {
    const t = db.tables.find(x => x.id === tableId);
    if (!t) return null;
    if (t.status === 'dining') return db.orders.find(o => o.id === t.orderId);
    const o = {
      id: uid('o'), tableId, no: newOrderNo(t), status: 'dining', openTime: nowStr(),
      guests: guests || t.seats, items: [], discount: 0, coupon: 0, payments: [], syncState: 'synced', kotPrinted: false
    };
    db.orders.push(o);
    t.status = 'dining'; t.orderId = o.id;
    save();
    audit('开台', t.name + ' ' + o.guests + '位');
    if (isOffline()) { o.syncState = 'pending'; enqueue('order', { action: 'open', orderId: o.id, no: o.no }); }
    return o;
  }

  function getOrder(tableId) {
    const t = db.tables.find(x => x.id === tableId);
    return t && t.orderId ? db.orders.find(o => o.id === t.orderId) : null;
  }

  function orderTotal(o) {
    let sum = 0;
    (o.items || []).forEach(i => { sum += i.price * Math.max(0, i.qty - (i.returned || 0)); });
    return Math.max(0, sum - (o.discount || 0) - (o.coupon || 0));
  }

  function orderQty(o) { return (o.items || []).reduce((s, i) => s + Math.max(0, i.qty - (i.returned || 0)), 0); }

  function findDish(id) { return db.dishes.find(d => d.id === id); }

  function payOrder(orderId, payments, extra) {
    const o = db.orders.find(x => x.id === orderId);
    if (!o) return;
    o.payments = payments;
    o.status = 'paid';
    o.payTime = nowStr();
    if (extra) Object.assign(o, extra);
    const t = db.tables.find(x => x.id === o.tableId);
    if (t) { t.status = 'clearing'; }
    if (db.currentShift) {
      db.currentShift.orders = (db.currentShift.orders || 0) + 1;
      db.currentShift.turnover = (db.currentShift.turnover || 0) + orderTotal(o);
      (payments || []).forEach(p => {
        const k = p.method;
        db.currentShift.pay = db.currentShift.pay || {};
        db.currentShift.pay[k] = (db.currentShift.pay[k] || 0) + p.amount;
      });
    }
    save();
    audit('结账', o.no + ' 应收' + fmt(orderTotal(o)));
    if (isOffline()) { o.syncState = 'pending'; enqueue('order', { action: 'pay', orderId: o.id, amount: orderTotal(o) }); }
  }

  function clearTable(tableId) {
    const t = db.tables.find(x => x.id === tableId);
    if (!t) return;
    const o = t.orderId ? db.orders.find(x => x.id === t.orderId) : null;
    t.status = 'idle'; t.orderId = null;
    save();
    audit('清台', t.name);
    return o;
  }

  function holdOrder(orderId) {
    const o = db.orders.find(x => x.id === orderId);
    if (!o) return null;
    const t = db.tables.find(x => x.id === o.tableId);
    if (t) { t.status = 'idle'; t.orderId = null; }
    o.status = 'held';
    db.holds.push({ id: uid('h'), orderId: o.id, no: o.no, time: nowStr(), fromTable: t ? t.name : '-', guests: o.guests, total: orderTotal(o) });
    save(); audit('挂单', o.no);
    return o;
  }

  function resumeHold(holdId, tableId) {
    const h = db.holds.find(x => x.id === holdId);
    if (!h) return null;
    const o = db.orders.find(x => x.id === h.orderId);
    const t = db.tables.find(x => x.id === tableId);
    if (!o || !t) return null;
    if (t.status === 'dining') return { error: '该桌台正在用餐' };
    o.status = 'dining'; o.tableId = tableId; o.no = t.name + '-' + o.no.split('-')[1];
    t.status = 'dining'; t.orderId = o.id;
    db.holds = db.holds.filter(x => x.id !== holdId);
    save(); audit('取单', o.no + ' → ' + t.name);
    return o;
  }

  function transferTable(orderId, toTableId) {
    const o = db.orders.find(x => x.id === orderId);
    const nt = db.tables.find(x => x.id === toTableId);
    if (!o || !nt || nt.status === 'dining') return { error: '目标桌台不可用' };
    const ot = db.tables.find(x => x.id === o.tableId);
    if (ot) { ot.status = 'idle'; ot.orderId = null; }
    o.tableId = toTableId; o.no = nt.name + '-' + o.no.split('-')[1];
    nt.status = 'dining'; nt.orderId = o.id;
    save(); audit('转台', (ot ? ot.name : '-') + ' → ' + nt.name);
    return o;
  }

  function mergeTables(srcOrderId, toTableId) {
    const src = db.orders.find(x => x.id === srcOrderId);
    const dst = getOrder(toTableId);
    if (!src || !dst) return { error: '目标桌台没有进行中的订单' };
    const st = db.tables.find(x => x.id === src.tableId);
    src.items.forEach(i => dst.items.push(i));
    dst.guests += src.guests;
    src.status = 'merged'; src.mergedTo = dst.id;
    if (st) { st.status = 'idle'; st.orderId = null; }
    save(); audit('并台', src.no + ' → ' + dst.no);
    return dst;
  }

  function refund(orderId, amount, reason) {
    const o = db.orders.find(x => x.id === orderId);
    if (!o) return { error: '订单不存在' };
    o.status = 'refunded'; o.refund = { amount, reason, time: nowStr() };
    save(); audit('退款', o.no + ' ¥' + amount + ' ' + reason);
    return o;
  }

  function login(pin) {
    const s = db.staff.find(x => x.pin === pin);
    if (!s) return { error: 'PIN 错误，请重试' };
    db.session = { id: s.id, name: s.name, role: s.role, loginAt: nowStr() };
    if (!db.currentShift) {
      db.currentShift = { cashier: s.name, start: nowStr(), opening: 500, orders: 0, turnover: 0, pay: {} };
    }
    save(); audit('登录', s.name + ' (' + s.role + ')');
    return s;
  }

  function logout() {
    audit('退出登录', '');
    db.session = null;
    save();
  }

  function closeShift(counted) {
    const sh = db.currentShift;
    if (!sh) return null;
    const expected = (sh.opening || 0) + ((sh.pay && sh.pay['现金']) || 0);
    sh.end = nowStr();
    sh.expected = expected;
    sh.counted = counted;
    sh.diff = counted - expected;
    sh.id = uid('sh');
    db.shifts.push(sh);
    db.currentShift = { cashier: sh.cashier, start: nowStr(), opening: counted, orders: 0, turnover: 0, pay: {} };
    save(); audit('交班', '现金清点 ¥' + counted + ' 差异 ¥' + sh.diff);
    return sh;
  }

  function reset() {
    localStorage.removeItem(KEY);
    db = null;
    load();
    emit('reset', {});
  }

  /* ---------- 桌台/房间预定：新增 / 修改 / 取消 / 到店确认（冲突校验，全终端实时同步） ---------- */
  function validateReservation(r) {
    if (!r.name || !String(r.name).trim()) return { error: '请填写预定人姓名' };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date || '')) return { error: '预定日期格式应为 YYYY-MM-DD' };
    if (!/^\d{2}:\d{2}$/.test(r.start || '') || !/^\d{2}:\d{2}$/.test(r.end || '') || r.end <= r.start) return { error: '时间段无效（结束时间需晚于开始时间）' };
    if (!(+r.guests > 0)) return { error: '请填写预定人数' };
    const c = window.SharedOps.reservationConflict(db, r);
    if (c) return { error: (r.tableName || '该桌台') + ' 当天 ' + c.start + '-' + c.end + ' 已被「' + c.name + '」预定，请更换时段' };
    return null;
  }
  function addReservation(data) {
    const t = db.tables.find(x => x.id === data.tableId);
    if (!t) return { error: '桌台不存在' };
    const r = {
      id: uid('r'), tableId: t.id, tableName: t.name, area: t.area, date: data.date, start: data.start, end: data.end || data.start,
      name: String(data.name || '').trim(), phone: String(data.phone || '').trim(), guests: +data.guests || 1, note: data.note || '',
      status: 'booked', createdAt: nowStr(), createdBy: (db.session && db.session.name) || '-', updatedAt: Date.now()
    };
    const err = validateReservation(r); if (err) return err;
    db.reservations.push(r);
    save(); audit('新增预定', t.name + ' ' + r.date + ' ' + r.start + '-' + r.end + ' ' + r.name + ' ' + r.guests + '位' + (r.phone ? ' ' + r.phone : ''));
    return r;
  }
  function updateReservation(id, patch) {
    const r = db.reservations.find(x => x.id === id);
    if (!r) return { error: '预定不存在' };
    if (r.status !== 'booked') return { error: '仅「已预定」状态可修改' };
    const next = Object.assign({}, r, patch || {}, { id: r.id, updatedAt: Date.now() });
    if (patch && patch.tableId && patch.tableId !== r.tableId) { const t = db.tables.find(x => x.id === patch.tableId); if (!t) return { error: '桌台不存在' }; next.tableName = t.name; next.area = t.area; }
    const err = validateReservation(next); if (err) return err;
    const changed = [];
    ['date', 'start', 'end', 'name', 'phone', 'guests', 'note', 'tableName'].forEach(k => { if (String(r[k] || '') !== String(next[k] || '')) changed.push(k + ': ' + (r[k] || '-') + ' → ' + (next[k] || '-')); });
    Object.assign(r, next);
    save(); audit('修改预定', r.tableName + ' ' + r.name + ' ' + changed.join('，'));
    return r;
  }
  function cancelReservation(id, reason) {
    const r = db.reservations.find(x => x.id === id);
    if (!r) return { error: '预定不存在' };
    if (r.status !== 'booked') return { error: '该预定已处理，不可取消' };
    r.status = 'cancelled'; r.cancelledAt = nowStr(); r.cancelReason = reason || ''; r.updatedAt = Date.now();
    save(); audit('取消预定', r.tableName + ' ' + r.date + ' ' + r.start + ' ' + r.name + (reason ? '（' + reason + '）' : ''));
    return r;
  }
  function arriveReservation(id, andOpen) {
    const r = db.reservations.find(x => x.id === id);
    if (!r) return { error: '预定不存在' };
    if (r.status === 'cancelled') return { error: '已取消的预定不能到店确认' };
    r.status = 'arrived'; r.arrivedAt = nowStr(); r.updatedAt = Date.now();
    let order = null;
    const t = db.tables.find(x => x.id === r.tableId);
    if (andOpen && t && t.status !== 'dining') order = openTable(t.id, r.guests);
    save(); audit('预定到店', r.tableName + ' ' + r.name + ' ' + r.guests + '位' + (order ? '，已开台 ' + order.no : ''));
    return { reservation: r, order };
  }
  /* 指定日期的有效预定（桌台卡片标注用） */
  function bookingsForTable(tableId, dateStr) {
    const d = dateStr || nowStr().slice(0, 10);
    return db.reservations.filter(r => r.tableId === tableId && r.date === d && r.status === 'booked').sort((a, b) => a.start.localeCompare(b.start));
  }

  function fmt(n) { return '¥' + Number(n || 0).toFixed(2); }

  function get() { return db; }

  return {
    load, save, on, off, emit, uid, nowStr, timeStr, fmt, audit, replaceDb, ensureShape,
    isOffline, setOffline, enqueue, trySync,
    openTable, getOrder, orderTotal, orderQty, findDish,
    payOrder, clearTable, holdOrder, resumeHold, transferTable, mergeTables, refund,
    addReservation, updateReservation, cancelReservation, arriveReservation, bookingsForTable,
    login, logout, closeShift, reset, get
  };
})();
