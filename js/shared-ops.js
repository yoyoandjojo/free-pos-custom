/* 免费收银系统自配版 · 跨端共享业务操作（浏览器与 Node 服务端通用）
   用于：扫码点餐建单、排队叫号全流程。保证桌面端 / 手机端 / H5 / 大屏对同一份数据的规则一致。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SharedOps = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const MEALS = {
    A: { name: '小桌', desc: '1-4人' },
    B: { name: '大桌', desc: '5-8人' },
    C: { name: '包间', desc: '9人以上' },
    T: { name: '外卖', desc: '自取/外送' }
  };
  const pad = (n, w) => String(n).padStart(w || 2, '0');
  function nowStr() { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); }
  function todayStr() { return nowStr().slice(0, 10); }
  function uid(p) { return (p || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function specPrice(price, opt) {
    const m = /([+-]\d+(?:\.\d+)?)/.exec(opt || '');
    if (m) return price + (+m[1]);
    const x = /×(\d+)/.exec(opt || '');
    return x ? price * parseInt(x[1]) : price;
  }
  function total(o) { let s = 0; (o.items || []).forEach(i => { s += i.price * Math.max(0, i.qty - (i.returned || 0)); }); return Math.max(0, s - (o.discount || 0) - (o.coupon || 0)); }

  /* ---------- 预定 ---------- */
  function overlaps(a1, a2, b1, b2) { return a1 < b2 && b1 < a2; }
  function reservationConflict(db, r) {
    return (db.reservations || []).find(x => x.id !== r.id && x.tableId === r.tableId && x.date === r.date && x.status === 'booked' && overlaps(r.start, r.end, x.start, x.end)) || null;
  }
  function reservationsOfTable(db, tableId, date) {
    const d = date || todayStr();
    return (db.reservations || []).filter(r => r.tableId === tableId && r.date === d && r.status === 'booked').sort((a, b) => a.start.localeCompare(b.start));
  }

  /* ---------- 扫码点餐 ---------- */
  function createScanOrder(db, payload) {
    const t = (db.tables || []).find(x => x.qr === payload.code);
    if (!t) return { error: '桌台二维码无效' };
    if (t.status === 'clearing') return { error: '桌台正在清台，请稍后再试' };
    const items = (payload.items || []).map(it => {
      const dish = (db.dishes || []).find(d => d.id === it.dishId);
      if (!dish) return null;
      if (dish.stock !== undefined && dish.stock <= 0) return { error: dish.name + ' 已沽清' };
      const qty = Math.max(1, Math.min(99, +it.qty || 1));
      if (dish.stock !== undefined && dish.stock < 900) dish.stock = Math.max(0, dish.stock - qty);
      return { uid: uid('i'), dishId: dish.id, name: dish.name, qty, spec: it.spec || '', method: it.method || '', taboo: it.taboo || '', note: it.note || '', price: specPrice(dish.price, it.spec), returned: 0, addedAt: Date.now(), newLine: false };
    });
    const bad = items.find(i => i && i.error);
    if (bad) return { error: bad.error };
    if (!items.length) return { error: '请先选择菜品' };
    let o = t.orderId ? (db.orders || []).find(x => x.id === t.orderId) : null;
    const now = nowStr();
    if (o && o.status === 'dining') {
      /* 已有用餐订单 → 作为加菜追加 */
      items.forEach(i => { i.newLine = true; o.items.push(i); });
      o.note = [o.note, payload.note].filter(Boolean).join('；') || '';
      o.updatedAt = Date.now();
      db.audit = db.audit || [];
      db.audit.push({ id: uid('au'), time: now, user: '扫码顾客', role: '顾客', terminal: payload.terminal || '微信扫码', client: 'h5', action: '扫码加菜', detail: t.name + ' ' + o.no + ' 追加 ' + items.map(i => i.name + ' x' + i.qty).join('、') + ' ¥' + items.reduce((s, i) => s + i.price * i.qty, 0).toFixed(2) });
      return { order: o, added: items.length, append: true };
    }
    db.seq = db.seq || {}; db.seq.order = (db.seq.order || 0) + 1;
    o = {
      id: uid('o'), tableId: t.id, no: t.name + '-' + pad(db.seq.order, 3), status: 'dining', openTime: now,
      guests: Math.max(1, +payload.guests || t.seats || 1), items, discount: 0, coupon: 0, payments: [], syncState: 'synced',
      kotPrinted: true, source: 'scan', note: payload.note || '', customer: payload.name || '', scanAt: now, updatedAt: Date.now()
    };
    db.orders.push(o);
    t.status = 'dining'; t.orderId = o.id; t.updatedAt = Date.now();
    db.audit = db.audit || [];
    db.audit.push({ id: uid('au'), time: now, user: '扫码顾客', role: '顾客', terminal: payload.terminal || '微信扫码', client: 'h5', action: '扫码点餐', detail: t.name + ' ' + o.no + ' ' + o.guests + '位 ' + items.length + '项 ¥' + total(o).toFixed(2) });
    return { order: o, added: items.length, append: false };
  }

  /* ---------- 排队叫号 ---------- */
  function mealFor(guests) { return guests > 8 ? 'C' : guests >= 5 ? 'B' : 'A'; }
  function waiting(db, meal) {
    return (db.tickets || []).filter(x => x.status === 'waiting' && (!meal || x.mealType === meal))
      .sort((a, b) => ((a.priority == null ? 1e9 : a.priority) - (b.priority == null ? 1e9 : b.priority)) || (a.takenAt || '').localeCompare(b.takenAt || ''));
  }
  function speechFor(tk) {
    if (!tk) return '';
    const digits = String(tk.no).slice(-3).split('').join(' ');
    return '请' + (MEALS[tk.mealType] ? MEALS[tk.mealType].name : '') + ' ' + digits + ' 号' + (tk.name ? '，' + tk.name : '') + '，到前台入座';
  }
  function queueOp(db, name, p) {
    p = p || {};
    db.tickets = db.tickets || []; db.queueMeta = db.queueMeta || { seq: {} };
    const find = id => db.tickets.find(x => x.id === id);
    const audit = (action, detail) => { db.audit = db.audit || []; db.audit.push({ id: uid('au'), time: nowStr(), user: p.user || '员工', role: p.role || '', terminal: p.terminal || '', client: p.client || '', action, detail }); };
    const announce = tk => { db.queueMeta.lastCall = { id: tk.id, no: tk.no, mealType: tk.mealType, name: tk.name || '', guests: tk.guests, time: nowStr(), speech: speechFor(tk) }; return tk; };
    switch (name) {
      case 'queue.take': {
        const guests = Math.max(1, +p.guests || 1);
        const meal = (p.mealType && MEALS[p.mealType]) ? p.mealType : mealFor(guests);
        db.queueMeta.seq[meal] = (db.queueMeta.seq[meal] || 0) + 1;
        const tk = { id: uid('q'), no: meal + pad(db.queueMeta.seq[meal], 3), mealType: meal, guests, name: p.name || '', phone: p.phone || '', note: p.note || '', status: 'waiting', takenAt: nowStr(), priority: null, source: p.client || 'desktop' };
        db.tickets.push(tk); audit('取号', tk.no + ' ' + guests + '位 ' + (MEALS[meal].name));
        return { ticket: tk };
      }
      case 'queue.call': {
        const prev = db.tickets.find(x => x.status === 'called');
        if (prev) { prev.status = 'passed'; prev.passedAt = nowStr(); }
        const forced = p.forceId ? find(p.forceId) : null;
        const tk = (forced && forced.status === 'waiting') ? forced : waiting(db, p.mealType)[0];
        if (!tk) return { error: '当前没有等待中的号' };
        tk.status = 'called'; tk.calledAt = nowStr(); announce(tk);
        audit('叫号', tk.no + ' ' + (tk.name || '') + ' ' + tk.guests + '位');
        return { ticket: tk, passed: prev || null };
      }
      case 'queue.recall': {
        const tk = find(p.id); if (!tk || tk.status !== 'called') return { error: '该号不在叫号状态' };
        tk.calledAt = nowStr(); announce(tk); audit('重叫', tk.no);
        return { ticket: tk };
      }
      case 'queue.pass': {
        const tk = find(p.id); if (!tk) return { error: '号不存在' };
        tk.status = 'passed'; tk.passedAt = nowStr(); audit('过号', tk.no);
        return { ticket: tk };
      }
      case 'queue.requeue': {
        const tk = find(p.id); if (!tk) return { error: '号不存在' };
        tk.status = 'waiting'; tk.takenAt = nowStr(); tk.priority = null; tk.requeuedAt = nowStr(); audit('过号重排', tk.no);
        return { ticket: tk };
      }
      case 'queue.seat': {
        const tk = find(p.id); if (!tk) return { error: '号不存在' };
        tk.status = 'seated'; tk.seatedAt = nowStr(); tk.tableId = p.tableId || '';
        if (p.tableId) { const t = (db.tables || []).find(x => x.id === p.tableId); if (t && t.status === 'idle') { t.status = 'reserved'; t.updatedAt = Date.now(); } }
        audit('入座', tk.no + (p.tableName ? ' → ' + p.tableName : ''));
        return { ticket: tk };
      }
      case 'queue.cancel': {
        const tk = find(p.id); if (!tk) return { error: '号不存在' };
        tk.status = 'cancelled'; tk.cancelledAt = nowStr(); audit('取消排队', tk.no);
        return { ticket: tk };
      }
      case 'queue.reorder': {
        const ids = p.ids || [];
        ids.forEach((id, i) => { const tk = find(id); if (tk && tk.status === 'waiting') tk.priority = i; });
        audit('调整排队顺序', ids.map(id => (find(id) || {}).no).filter(Boolean).join(' > '));
        return { ok: true };
      }
      case 'queue.clearDone': {
        const before = db.tickets.length;
        db.tickets = db.tickets.filter(x => x.status === 'waiting' || x.status === 'called');
        audit('清理已完成号码', (before - db.tickets.length) + ' 条');
        return { removed: before - db.tickets.length };
      }
      default: return { error: '未知操作 ' + name };
    }
  }
  function queueView(db) {
    const list = db.tickets || [];
    const wait = list.filter(x => x.status === 'waiting');
    const byMeal = {};
    Object.keys(MEALS).forEach(k => { byMeal[k] = wait.filter(x => x.mealType === k).length; });
    const ordered = wait.slice().sort((a, b) => ((a.priority == null ? 1e9 : a.priority) - (b.priority == null ? 1e9 : b.priority)) || (a.takenAt || '').localeCompare(b.takenAt || ''));
    return { waiting: ordered, waitingByMeal: byMeal, called: list.filter(x => x.status === 'called'), lastCall: (db.queueMeta || {}).lastCall || null, meals: MEALS };
  }
  /* ================= 储值卡（充值档位 / 账户 / 抵扣结单 / 退款回充 / 短信通知） =================
     数据集合：db.svTiers 充值档位规则、db.svCards 账户（按手机号唯一）、db.svLogs 流水（含短信状态）
     约定：余额只经由 sv* 原子操作变更（服务端 mutate 内执行，单机模式在本地执行），客户端整库推送不会覆盖这些集合，
     从而保证充值 → 抵扣 → 通知在同一事务里落库，避免余额扣减失败、通知漏发或重复发送 */
  const SV_DEFAULT_TIERS = [
    { id: 'svt100', amount: 100, bonus: 10, enabled: true, note: '' },
    { id: 'svt200', amount: 200, bonus: 30, enabled: true, note: '' },
    { id: 'svt500', amount: 500, bonus: 100, enabled: true, note: '' },
    { id: 'svt1000', amount: 1000, bonus: 260, enabled: true, note: '' }
  ];
  const SV_STATUS = { active: '正常', frozen: '已冻结', disabled: '已停用' };
  const SV_TYPE = { recharge: '充值', pay: '消费抵扣', refund: '退款回充', adjust: '余额调整' };
  const SV_SMS_TYPES = ['pay', 'recharge', 'refund'];
  /* 储值卡等级（"卡类型"）：按累计充值金额达到门槛自动升级，报表按等级统计占比；名称/门槛可在 settings.storedValue.types 中配置 */
  const SV_DEFAULT_TYPES = [
    { id: 'normal', name: '普通卡', min: 0 },
    { id: 'silver', name: '银卡', min: 1000 },
    { id: 'gold', name: '金卡', min: 5000 },
    { id: 'diamond', name: '钻石卡', min: 20000 }
  ];
  const PHONE_RE = /^1\d{10}$/;
  const svRound = n => Math.round((+n || 0) * 100) / 100;
  function svEnsure(db) {
    db.svTiers = Array.isArray(db.svTiers) ? db.svTiers : JSON.parse(JSON.stringify(SV_DEFAULT_TIERS));
    db.svCards = db.svCards || [];
    db.svLogs = db.svLogs || [];
    db.settings = db.settings || {};
    const sv = db.settings.storedValue = db.settings.storedValue || {};
    if (sv.enabled == null) sv.enabled = true;
    if (sv.allowPartial == null) sv.allowPartial = true;     // 余额不足时允许储值卡抵扣一部分，其余用其它支付方式
    if (sv.smsEnabled == null) sv.smsEnabled = true;
    if (!Array.isArray(sv.types) || !sv.types.length) sv.types = JSON.parse(JSON.stringify(SV_DEFAULT_TYPES));
    /* 旧数据补全：消费笔数 / 卡等级只在缺失时按流水计算一次（之后由各原子操作同步维护） */
    if (db.svCards.some(c => c.consumeCount == null || !c.typeId)) {
      const cnt = {};
      db.svLogs.forEach(l => { if (l.type === 'pay') cnt[l.cardId] = (cnt[l.cardId] || 0) + 1; });
      db.svCards.forEach(c => { if (c.consumeCount == null) c.consumeCount = cnt[c.id] || 0; if (!c.typeId) c.typeId = svTypeFor(db, c).id; });
    }
    sv.sms = sv.sms || {};
    if (!sv.sms.provider) sv.sms.provider = 'mock';            // mock=模拟网关（只记录不真实发送）  aliyun=阿里云短信
    if (sv.sms.signName == null) sv.sms.signName = '免费收银系统自配版';
    if (sv.sms.mockFailRate == null) sv.sms.mockFailRate = 0;
    return db;
  }
  // 卡等级：取累计充值金额达到门槛的最高等级（门槛按 min 升序，相同门槛取后配置的）
  function svTypeFor(db, card) {
    const types = ((db.settings && db.settings.storedValue && db.settings.storedValue.types) || SV_DEFAULT_TYPES);
    const total = svRound((card && card.rechargeTotal) || 0);
    let hit = types[0] || SV_DEFAULT_TYPES[0];
    types.slice().sort((a, b) => (+a.min || 0) - (+b.min || 0)).forEach(t => { if (total >= (+t.min || 0)) hit = t; });
    return hit;
  }
  const svTypes = db => ((db.settings && db.settings.storedValue && db.settings.storedValue.types) || SV_DEFAULT_TYPES);
  const svTypeName = (db, id) => (svTypes(db).find(t => t.id === id) || {}).name || '未分级';
  // 重算全部账户等级（等级门槛调整后调用），返回等级发生变化的账户数
  function svRetypeAll(db) {
    let n = 0;
    db.svCards.forEach(c => { const id = svTypeFor(db, c).id; if (c.typeId !== id) { c.typeId = id; svTouch(c); n += 1; } });
    return n;
  }
  // 门店标识：每条流水记录发生时的门店编码/名称，供报表按门店维度筛选（多店数据汇总到同一服务时可区分）
  function svStoreOf(db) { const st = db.settings || {}; return { storeId: st.storeCode || 'S001', storeName: st.storeName || '' }; }
  // 满 X 元赠 Y 元：取满足条件的最高档位
  function svTierFor(db, amount) {
    const amt = svRound(amount);
    return (db.svTiers || []).filter(t => t.enabled !== false && amt >= +t.amount).sort((a, b) => (+b.amount) - (+a.amount))[0] || null;
  }
  function svFindCard(db, phone) { const p = String(phone || '').trim(); return (db.svCards || []).find(c => c.phone === p) || null; }
  // 查询账户并校验状态/余额：成功 { card }，失败 { card?, error }
  function svLookup(db, phone, amount) {
    const p = String(phone || '').trim();
    if (!p) return { error: '请输入手机号' };
    if (!PHONE_RE.test(p)) return { error: '手机号格式不正确，请输入 11 位手机号' };
    const card = svFindCard(db, p);
    if (!card) return { error: '该手机号未绑定储值卡，请先开户充值' };
    if (card.status !== 'active') return { card, error: '储值卡账户' + (SV_STATUS[card.status] || card.status) + '，暂不可使用' };
    if (amount != null && svRound(card.balance) < svRound(amount)) return { card, error: '储值卡余额不足（可用 ' + svRound(card.balance).toFixed(2) + ' 元）' };
    return { card };
  }
  function svNewCard(db, p, phone, name) {
    const n = (db.svCards || []).length + 1;
    const card = { id: uid('sv'), cardNo: '88' + String(100000000 + n).slice(-8) + (Math.floor(Math.random() * 90) + 10), phone, name: name || '', balance: 0, bonusTotal: 0, rechargeTotal: 0, consumeTotal: 0, consumeCount: 0, rechargeCount: 0, typeId: svTypeFor(db, { rechargeTotal: 0 }).id, status: 'active', createdAt: nowStr(), updatedAt: nowStr(), createdBy: p.user || '' };
    db.svCards.push(card);
    return card;
  }
  const svTouch = card => { card.updatedAt = nowStr(); };
  // 短信文案：消费金额 / 剩余额度 / 消费时间（可在 settings.storedValue.sms.template 自定义，支持 {store}{time}{amount}{balance}{bonus} 占位）
  function svSmsText(db, log) {
    const sv = (db.settings && db.settings.storedValue) || {};
    const store = (sv.sms && sv.sms.signName) || ((db.settings && db.settings.store) || {}).name || '门店';   // 短信【签名】优先取通知设置中的签名
    const map = { store, time: log.time, amount: log.amount.toFixed(2), balance: log.balanceAfter.toFixed(2), bonus: (log.bonus || 0).toFixed(2) };
    if (sv.sms && sv.sms.template) return sv.sms.template.replace(/\{(\w+)\}/g, (m, k) => (map[k] != null ? map[k] : m));
    if (log.type === 'recharge') return '【' + store + '】您于' + log.time + ' 成功充值' + map.amount + '元' + (log.bonus > 0 ? '，赠送' + map.bonus + '元' : '') + '，储值卡剩余可用额度' + map.balance + '元。感谢您的支持！';
    if (log.type === 'refund') return '【' + store + '】您于' + log.time + ' 有一笔储值卡消费退款回充' + map.amount + '元，储值卡剩余可用额度' + map.balance + '元。';
    return '【' + store + '】您于' + log.time + ' 使用储值卡消费' + map.amount + '元，储值卡剩余可用额度' + map.balance + '元。感谢惠顾，欢迎再次光临！';
  }
  function svLog(db, p, o) {
    const sv = (db.settings && db.settings.storedValue) || {};
    const store = svStoreOf(db);
    // 流水完整字段：除金额/余额外还记录发生门店（storeId/storeName）、消费项目（items）、桌台与订单应收，供明细与报表按门店维度统计
    const log = Object.assign({ id: uid('sl'), time: nowStr(), type: '', cardId: '', cardNo: '', typeId: '', phone: '', name: '', amount: 0, bonus: 0, balanceAfter: 0, orderId: '', orderNo: '', storeId: store.storeId, storeName: store.storeName, tableName: '', orderTotal: 0, items: [], operator: p.user || '', terminal: p.terminal || '', client: p.client || '' }, o);
    // 通知状态机：pending（待发）→ sent（已发）/ failed（失败，服务端按次数退避重试）；skipped 表示无需通知
    log.sms = (sv.smsEnabled !== false && SV_SMS_TYPES.indexOf(log.type) >= 0 && log.phone)
      ? { status: 'pending', attempts: 0, msgId: log.id, provider: '', at: '', error: '', content: svSmsText(db, log) }
      : { status: 'skipped', attempts: 0, msgId: log.id, provider: '', at: '', error: '' };
    db.svLogs.push(log);
    return log;
  }
  function svAudit(db, p, action, detail) {
    db.audit = db.audit || [];
    db.audit.push({ id: uid('au'), time: nowStr(), user: p.user || '员工', role: p.role || '', terminal: p.terminal || '', client: p.client || '', action, detail });
  }
  function orderTotalOf(o) {
    let sum = 0;
    (o.items || []).forEach(i => { sum += (+i.price || 0) * Math.max(0, i.qty - (i.returned || 0)); });
    return svRound(Math.max(0, sum - (+o.discount || 0) - (+o.coupon || 0)));
  }
  // 订单消费项目汇总（退菜不计）：[{ name, qty, amount }]
  function svItemsOf(o) {
    const m = new Map();
    (o.items || []).forEach(i => {
      const q = Math.max(0, (+i.qty || 0) - (+i.returned || 0)); if (!q) return;
      const k = i.name + '|' + (+i.price || 0);
      const cur = m.get(k) || { name: i.name, qty: 0, amount: 0 };
      cur.qty += q; cur.amount = svRound(cur.amount + q * (+i.price || 0)); m.set(k, cur);
    });
    return Array.from(m.values());
  }
  const svItemsText = items => ((items || []).map(i => i.name + '×' + i.qty).join('、'));
  // 流水展示补全（只读，不改库）：旧流水缺少门店/消费项目字段时，从关联订单与门店设置回填
  function svDecorate(db, l) {
    if (l.storeName && (l.type !== 'pay' || (l.items && l.items.length))) return l;
    const o = l.orderId ? (db.orders || []).find(x => x.id === l.orderId) : null;
    const store = svStoreOf(db);
    return Object.assign({}, l, {
      storeId: l.storeId || store.storeId, storeName: l.storeName || store.storeName,
      items: (l.items && l.items.length) ? l.items : (o ? svItemsOf(o) : []),
      tableName: l.tableName || (o ? (((db.tables || []).find(t => t.id === o.tableId) || {}).name || '') : ''),
      orderTotal: l.orderTotal || (o ? orderTotalOf(o) : 0)
    });
  }
  /* 账户事务：卡字段变更 + 追加流水先在副本上进行，随后按流水重算校验（余额/累计 = Σ流水），通过才保留，否则整体回滚并返回 error。
     订单/桌台/班次/审计等副作用必须在事务通过后再执行，保证"校验失败 = 什么都没发生" */
  function svTx(db, card, fn) {
    const bak = Object.assign({}, card), logsBak = db.svLogs;
    db.svLogs = logsBak.slice();
    let out;
    try { out = fn(card); } catch (e) { db.svLogs = logsBak; Object.assign(card, bak); throw e; }
    card.typeId = svTypeFor(db, card).id;   // 等级按累计充值自愈（非资金字段，不阻断交易）
    const v = svVerifyCard(db, card);
    if (!v.ok) { db.svLogs = logsBak; Object.assign(card, bak); return { error: '数据校验未通过，本次操作已取消：' + v.issues.join('；') }; }
    return { ok: true, out };
  }
  const svNear = (a, b) => Math.abs(svRound(a) - svRound(b)) < 0.005;
  // 单卡一致性：余额 / 累计充值 / 累计赠送 / 累计消费 / 消费笔数 与流水逐项对账（issues 阻断，warnings 仅提示）
  function svVerifyCard(db, card) {
    const issues = [], warnings = [];
    const logs = (db.svLogs || []).filter(l => l.cardId === card.id);
    const sum = (type, f) => svRound(logs.filter(l => l.type === type).reduce((s, l) => s + (f ? f(l) : +l.amount || 0), 0));
    const expect = svRound(sum('recharge') + sum('recharge', l => +l.bonus || 0) + sum('adjust') + sum('refund') - sum('pay'));
    const payCount = logs.filter(l => l.type === 'pay').length;
    if (!svNear(card.balance, expect)) issues.push('余额 ' + svRound(card.balance).toFixed(2) + ' ≠ 流水推算 ' + expect.toFixed(2));
    if (!svNear(card.rechargeTotal, sum('recharge'))) issues.push('累计充值 ' + svRound(card.rechargeTotal).toFixed(2) + ' ≠ 流水合计 ' + sum('recharge').toFixed(2));
    if (!svNear(card.bonusTotal, sum('recharge', l => +l.bonus || 0))) issues.push('累计赠送 ' + svRound(card.bonusTotal).toFixed(2) + ' ≠ 流水合计 ' + sum('recharge', l => +l.bonus || 0).toFixed(2));
    if (!svNear(card.consumeTotal, sum('pay'))) issues.push('累计消费 ' + svRound(card.consumeTotal).toFixed(2) + ' ≠ 流水合计 ' + sum('pay').toFixed(2));
    if ((card.consumeCount || 0) !== payCount) issues.push('消费笔数 ' + (card.consumeCount || 0) + ' ≠ 流水笔数 ' + payCount);
    const tid = svTypeFor(db, card).id;
    if (card.typeId !== tid) warnings.push('卡等级 ' + (card.typeId || '未设置') + ' ≠ 按累计充值应为 ' + svTypeName(db, tid));
    return { ok: !issues.length, issues, warnings };
  }
  /* 储值卡专项统计（from/to 为 YYYY-MM-DD 含当天；storeId 为空 = 全部门店）
     - 总余额为当前时点快照（不随时间范围变化），其余指标为区间内流水合计，与流水/账户同源，口径一致
     - byType 按卡等级统计账户数/余额占比及区间内充值、消费；byStore 按发生门店汇总；daily 为区间内每日明细 */
  function svStats(db, q) {
    q = q || {};
    const from = q.from || '', to = q.to || '';
    const store0 = svStoreOf(db);
    const sid = l => l.storeId || store0.storeId;
    const inRange = t => { const day = String(t || '').slice(0, 10); return (!from || day >= from) && (!to || day <= to); };
    const logs = (db.svLogs || []).filter(l => inRange(l.time) && (!q.storeId || sid(l) === q.storeId));
    const cards = db.svCards || [];
    const sum = (list, type, f) => svRound(list.filter(l => l.type === type).reduce((s, l) => s + (f ? f(l) : +l.amount || 0), 0));
    const active = cards.filter(c => c.status === 'active'), frozen = cards.filter(c => c.status !== 'active');
    const out = {
      from, to, storeId: q.storeId || '',
      storeName: q.storeId ? ((logs.concat((db.svLogs || [])).find(l => sid(l) === q.storeId) || {}).storeName || q.storeId) : store0.storeName,
      cardCount: cards.length, activeCount: active.length, frozenCount: frozen.length,
      balanceTotal: svRound(active.reduce((s, c) => s + svRound(c.balance), 0)),
      frozenBalance: svRound(frozen.reduce((s, c) => s + svRound(c.balance), 0)),
      rechargeAmount: sum(logs, 'recharge'), bonusAmount: sum(logs, 'recharge', l => +l.bonus || 0), rechargeCount: logs.filter(l => l.type === 'recharge').length,
      deductAmount: sum(logs, 'pay'), consumeCount: logs.filter(l => l.type === 'pay').length,
      refundAmount: sum(logs, 'refund'), adjustAmount: sum(logs, 'adjust'), adjustCount: logs.filter(l => l.type === 'adjust').length,
      avgConsume: 0, byType: [], byStore: [], daily: [], stores: []
    };
    out.avgConsume = out.consumeCount ? svRound(out.deductAmount / out.consumeCount) : 0;
    /* 等级占比：账户数占比（全部账户）/ 余额占比（正常账户余额）；区间流水按发生时等级（旧流水取账户当前等级） */
    const groups = {};
    svTypes(db).forEach(t => { groups[t.id] = { typeId: t.id, typeName: t.name, min: +t.min || 0, cardCount: 0, balance: 0, recharge: 0, deduct: 0, count: 0 }; });
    const groupOf = (tid) => groups[tid] || (groups[tid] = { typeId: tid, typeName: tid && tid !== 'none' ? svTypeName(db, tid) : '未分级', min: 0, cardCount: 0, balance: 0, recharge: 0, deduct: 0, count: 0 });
    cards.forEach(c => { const g = groupOf(c.typeId || 'none'); g.cardCount += 1; if (c.status === 'active') g.balance = svRound(g.balance + svRound(c.balance)); });
    logs.forEach(l => {
      const c = cards.find(x => x.id === l.cardId);
      const g = groupOf(l.typeId || (c && c.typeId) || 'none');
      if (l.type === 'recharge') g.recharge = svRound(g.recharge + (+l.amount || 0));
      if (l.type === 'pay') { g.deduct = svRound(g.deduct + (+l.amount || 0)); g.count += 1; }
    });
    out.byType = Object.keys(groups).map(k => groups[k]).filter(g => g.cardCount || g.recharge || g.deduct).sort((a, b) => a.min - b.min);
    out.byType.forEach(g => { g.share = out.cardCount ? Math.round(g.cardCount / out.cardCount * 1000) / 10 : 0; g.balanceShare = out.balanceTotal ? Math.round(g.balance / out.balanceTotal * 1000) / 10 : 0; });
    /* 门店维度：区间内各发生门店的充值 / 消费 / 回充合计 */
    const sg = {};
    logs.forEach(l => {
      const g = sg[sid(l)] || (sg[sid(l)] = { storeId: sid(l), storeName: l.storeName || store0.storeName, recharge: 0, deduct: 0, count: 0, refund: 0 });
      if (l.type === 'recharge') g.recharge = svRound(g.recharge + (+l.amount || 0));
      if (l.type === 'pay') { g.deduct = svRound(g.deduct + (+l.amount || 0)); g.count += 1; }
      if (l.type === 'refund') g.refund = svRound(g.refund + (+l.amount || 0));
    });
    out.byStore = Object.keys(sg).map(k => sg[k]).sort((a, b) => b.deduct - a.deduct);
    if (!out.byStore.length) out.byStore.push({ storeId: store0.storeId, storeName: store0.storeName, recharge: 0, deduct: 0, count: 0, refund: 0 });
    /* 每日明细：有明确起止日期时逐日补齐（上限 400 天），否则只列有流水的日期 */
    const dg = {};
    logs.forEach(l => {
      const k = String(l.time || '').slice(0, 10);
      const g = dg[k] || (dg[k] = { day: k, recharge: 0, deduct: 0, count: 0 });
      if (l.type === 'recharge') g.recharge = svRound(g.recharge + (+l.amount || 0));
      if (l.type === 'pay') { g.deduct = svRound(g.deduct + (+l.amount || 0)); g.count += 1; }
    });
    let days = Object.keys(dg).sort();
    if (from && to) {
      const all = []; const cur = new Date(from + 'T00:00:00'); const end = new Date(to + 'T00:00:00');
      for (; cur <= end && all.length < 400; cur.setDate(cur.getDate() + 1)) all.push(cur.getFullYear() + '-' + String(cur.getMonth() + 1).padStart(2, '0') + '-' + String(cur.getDate()).padStart(2, '0'));
      all.forEach(k => { if (!dg[k]) dg[k] = { day: k, recharge: 0, deduct: 0, count: 0 }; });
      days = all;
    }
    out.daily = days.map(k => dg[k]);
    /* 可选门店列表：全部流水中出现过的门店 + 当前门店 */
    const seen = {};
    (db.svLogs || []).forEach(l => { const k = sid(l); if (!seen[k]) seen[k] = { storeId: k, storeName: l.storeName || (k === store0.storeId ? store0.storeName : k) }; });
    if (!seen[store0.storeId]) seen[store0.storeId] = { storeId: store0.storeId, storeName: store0.storeName };
    out.stores = [seen[store0.storeId]].concat(Object.keys(seen).filter(k => k !== store0.storeId).map(k => seen[k]));
    return out;
  }
  // 全量校验（管理端"数据校验"调用，服务端权威库执行）：逐卡对账 + 孤儿流水 + 报表合计 ≡ 流水合计 ≡ 账户累计
  function svVerify(db) {
    const cards = db.svCards || [], logs = db.svLogs || [];
    const issues = [], warnings = [];
    cards.forEach(c => {
      const v = svVerifyCard(db, c);
      v.issues.forEach(m => issues.push({ cardId: c.id, cardNo: c.cardNo, phone: c.phone, msg: m }));
      v.warnings.forEach(m => warnings.push({ cardId: c.id, cardNo: c.cardNo, phone: c.phone, msg: m }));
    });
    logs.filter(l => l.cardId && !cards.some(c => c.id === l.cardId)).forEach(l => issues.push({ logId: l.id, msg: '流水 ' + l.id + '（' + (SV_TYPE[l.type] || l.type) + ' ' + svRound(l.amount).toFixed(2) + '）对应的储值卡账户不存在' }));
    const st = svStats(db, {});
    const sum = (type, f) => svRound(logs.filter(l => l.type === type).reduce((s, l) => s + (f ? f(l) : +l.amount || 0), 0));
    if (!svNear(st.rechargeAmount, sum('recharge'))) issues.push({ msg: '报表新增储值 ' + st.rechargeAmount.toFixed(2) + ' ≠ 流水合计 ' + sum('recharge').toFixed(2) });
    if (!svNear(st.deductAmount, sum('pay'))) issues.push({ msg: '报表扣减金额 ' + st.deductAmount.toFixed(2) + ' ≠ 流水合计 ' + sum('pay').toFixed(2) });
    if (st.consumeCount !== logs.filter(l => l.type === 'pay').length) issues.push({ msg: '报表消费笔数 ' + st.consumeCount + ' ≠ 流水笔数 ' + logs.filter(l => l.type === 'pay').length });
    if (!svNear(st.balanceTotal + st.frozenBalance, cards.reduce((s, c) => s + svRound(c.balance), 0))) issues.push({ msg: '报表总余额与账户余额合计不一致' });
    const totals = { balanceTotal: st.balanceTotal, frozenBalance: st.frozenBalance, rechargeAmount: st.rechargeAmount, bonusAmount: st.bonusAmount, deductAmount: st.deductAmount, consumeCount: st.consumeCount, refundAmount: st.refundAmount, adjustAmount: st.adjustAmount };
    return { ok: !issues.length, checkedAt: nowStr(), cards: cards.length, logs: logs.length, issues, warnings, totals };
  }
  function svRecharge(db, p) {
    const amt = svRound(p.amount);
    if (!(amt > 0)) return { error: '充值金额必须大于 0' };
    const phone = String(p.phone || '').trim();
    if (!PHONE_RE.test(phone)) return { error: '手机号格式不正确，请输入 11 位手机号' };
    let card = svFindCard(db, phone);
    const isNew = !card;
    if (!card) card = svNewCard(db, p, phone, p.name);
    else if (card.status !== 'active') return { card, error: '储值卡账户' + (SV_STATUS[card.status] || card.status) + '，不能充值' };
    const tier = p.tierId ? ((db.svTiers || []).find(t => t.id === p.tierId && t.enabled !== false) || null) : svTierFor(db, amt);
    const bonus = (tier && amt >= +tier.amount) ? svRound(tier.bonus) : 0;
    const before = card.typeId;
    // 账户事务：余额 / 累计充值 / 累计赠送 / 充值笔数与流水同事务变更，校验不通过整体回滚
    const tx = svTx(db, card, c => {
      c.balance = svRound(c.balance + amt + bonus);
      c.rechargeTotal = svRound((c.rechargeTotal || 0) + amt);
      c.bonusTotal = svRound((c.bonusTotal || 0) + bonus);
      c.rechargeCount = (c.rechargeCount || 0) + 1;
      c.lastRechargeAt = nowStr();
      if (p.name && !c.name) c.name = p.name;
      svTouch(c);
      return svLog(db, p, { type: 'recharge', cardId: c.id, cardNo: c.cardNo, typeId: c.typeId, phone: c.phone, name: c.name, amount: amt, bonus, balanceAfter: c.balance, payMethod: p.payMethod || '现金', tierId: tier ? tier.id : '' });
    });
    if (tx.error) { if (isNew) db.svCards.splice(db.svCards.indexOf(card), 1); return tx; }
    const log = tx.out;
    const levelUp = card.typeId !== before ? svTypeName(db, card.typeId) : '';
    svAudit(db, p, '储值充值', '尾号' + card.phone.slice(-4) + ' 充值' + amt.toFixed(2) + (bonus > 0 ? ' 赠' + bonus.toFixed(2) : '') + ' 余额' + card.balance.toFixed(2) + '（' + (p.payMethod || '现金') + '）' + (levelUp ? ' 升级为' + levelUp : ''));
    return { ok: true, card, log, bonus, levelUp };
  }
  // 储值卡抵扣并结单：校验 → 扣减余额 → 订单置为已支付 → 流水/审计 → 通知待发，全部在同一 mutate 内完成
  function svPay(db, p) {
    const o = (db.orders || []).find(x => x.id === p.orderId);
    if (!o) return { error: '订单不存在' };
    if (o.status !== 'dining') return { error: '订单当前为「' + ({ paid: '已支付', refunded: '已退款', merged: '已并台', held: '挂单' }[o.status] || o.status) + '」状态，不能重复结算' };
    const amt = svRound(p.amount);
    if (!(amt > 0)) return { error: '抵扣金额必须大于 0' };
    const lk = svLookup(db, p.phone);
    if (lk.error) return lk;   // 手机号不存在 / 账户冻结停用
    const others = (p.others || []).map(x => ({ method: x.method, amount: svRound(x.amount) })).filter(x => x.amount > 0);
    const extra = p.extra || {};
    const total = orderTotalOf(Object.assign({}, o, extra));
    if (amt > total) return { error: '抵扣金额不能超过订单应收 ' + total.toFixed(2) + ' 元' };
    if (svRound(amt + others.reduce((s, x) => s + x.amount, 0)) !== total) return { error: '支付金额合计与应收 ' + total.toFixed(2) + ' 元不符' };
    const bal = svLookup(db, p.phone, amt);
    if (bal.error) return bal; // 余额不足
    const card = lk.card;
    const tableName = ((db.tables || []).find(x => x.id === o.tableId) || {}).name || '';
    const items = svItemsOf(Object.assign({}, o, extra));
    // 账户事务：扣减余额 / 累计消费 / 消费笔数与流水同事务变更并通过校验后，才把订单置为已支付（订单、桌台、班次为事务后副作用）
    const tx = svTx(db, card, c => {
      c.balance = svRound(c.balance - amt);
      c.consumeTotal = svRound((c.consumeTotal || 0) + amt);
      c.consumeCount = (c.consumeCount || 0) + 1;
      c.lastConsumeAt = nowStr();
      svTouch(c);
      return svLog(db, p, { type: 'pay', cardId: c.id, cardNo: c.cardNo, typeId: c.typeId, phone: c.phone, name: c.name, amount: amt, bonus: 0, balanceAfter: c.balance, orderId: o.id, orderNo: o.no, tableId: o.tableId, tableName, orderTotal: total, items });
    });
    if (tx.error) return tx;
    const log = tx.out;
    Object.assign(o, extra);
    const payments = [{ method: '储值卡', amount: amt, cardId: card.id, cardNo: card.cardNo, phone: card.phone, svLogId: log.id }].concat(others);
    o.payments = payments; o.status = 'paid'; o.payTime = nowStr(); o.paidBy = p.user || '';
    const t = (db.tables || []).find(x => x.id === o.tableId);
    if (t && !(db.orders || []).some(x => x.id !== o.id && x.tableId === t.id && x.status === 'dining')) t.status = 'clearing';
    if (db.currentShift) {
      db.currentShift.orders = (db.currentShift.orders || 0) + 1;
      db.currentShift.turnover = svRound((db.currentShift.turnover || 0) + total);
      db.currentShift.pay = db.currentShift.pay || {};
      payments.forEach(x => { db.currentShift.pay[x.method] = svRound((db.currentShift.pay[x.method] || 0) + x.amount); });
    }
    svAudit(db, p, '结账', o.no + ' 应收' + total.toFixed(2) + '（储值卡抵扣' + amt.toFixed(2) + (others.length ? ' + 其它' + others.reduce((s, x) => s + x.amount, 0).toFixed(2) : '') + '）');
    return { ok: true, card, log, orderId: o.id, orderNo: o.no, total, payments: o.payments };
  }
  // 订单退款时把储值卡抵扣金额回充到账户（支持部分回充，幂等：重复回充直接拒绝）
  function svRefund(db, p) {
    const o = (db.orders || []).find(x => x.id === p.orderId);
    if (!o) return { error: '订单不存在' };
    const log = (db.svLogs || []).find(l => l.orderId === o.id && l.type === 'pay');
    if (!log) return { error: '该订单未使用储值卡支付' };
    const card = (db.svCards || []).find(c => c.id === log.cardId);
    if (!card) return { error: '储值卡账户不存在' };
    const left = svRound(svRound(log.amount) - svRound(log.refundedAmount || 0));
    const back = svRound(Math.min(left, svRound(p.amount || log.amount)));
    if (!(back > 0)) return { error: '该订单储值卡金额已全部回充，请勿重复操作' };
    const refBak = { refundedAmount: log.refundedAmount || 0, refunded: !!log.refunded, refundedAt: log.refundedAt || '' };
    // 账户事务：回充余额 + 追加回充流水；原消费流水的已回充金额一并更新，校验不通过时一并恢复
    const tx = svTx(db, card, c => {
      log.refundedAmount = svRound(refBak.refundedAmount + back);
      log.refunded = log.refundedAmount >= svRound(log.amount);
      log.refundedAt = nowStr();
      c.balance = svRound(c.balance + back);
      svTouch(c);
      return svLog(db, p, { type: 'refund', cardId: c.id, cardNo: c.cardNo, typeId: c.typeId, phone: c.phone, name: c.name, amount: back, bonus: 0, balanceAfter: c.balance, orderId: o.id, orderNo: o.no, tableName: log.tableName || '', orderTotal: log.orderTotal || 0, items: log.items || [] });
    });
    if (tx.error) { Object.assign(log, refBak); return tx; }
    const rlog = tx.out;
    svAudit(db, p, '储值退款回充', o.no + ' 回充' + back.toFixed(2) + ' 余额' + card.balance.toFixed(2));
    return { ok: true, card, log: rlog };
  }
  function svOp(db, name, p) {
    p = p || {};
    svEnsure(db);
    switch (name) {
      case 'sv.lookup': return svLookup(db, p.phone, p.amount);
      case 'sv.recharge': return svRecharge(db, p);
      case 'sv.pay': return svPay(db, p);
      case 'sv.refund': return svRefund(db, p);
      case 'sv.tier.save': {
        const t = p.tier || {};
        if (!(+t.amount > 0)) return { error: '档位充值金额必须大于 0' };
        if (+t.bonus < 0) return { error: '赠送金额不能为负数' };
        const dup = (db.svTiers || []).find(x => x.id !== t.id && +x.amount === +t.amount);
        if (dup) return { error: '已存在充值 ' + (+dup.amount).toFixed(0) + ' 元的档位' };
        const old = (db.svTiers || []).find(x => x.id === t.id);
        const tier = Object.assign({ id: uid('svt'), amount: 0, bonus: 0, enabled: true, note: '' }, old || {}, t, { amount: svRound(t.amount), bonus: svRound(t.bonus), updatedAt: nowStr() });
        if (old) Object.assign(old, tier); else db.svTiers.push(tier);
        db.svTiers.sort((a, b) => (+a.amount) - (+b.amount));
        svAudit(db, p, '储值档位' + (old ? '修改' : '新增'), '充值' + tier.amount.toFixed(0) + '赠' + tier.bonus.toFixed(0) + (tier.enabled === false ? '（停用）' : ''));
        return { ok: true, tier };
      }
      case 'sv.tier.delete': {
        const i = (db.svTiers || []).findIndex(x => x.id === p.id);
        if (i < 0) return { error: '档位不存在' };
        const t = db.svTiers.splice(i, 1)[0];
        svAudit(db, p, '储值档位删除', '充值' + (+t.amount).toFixed(0) + '赠' + (+t.bonus).toFixed(0));
        return { ok: true, removed: t.id };
      }
      case 'sv.updateCard': {
        const c = (db.svCards || []).find(x => x.id === p.cardId);
        if (!c) return { error: '储值卡账户不存在' };
        const patch = p.patch || {};
        if (patch.phone != null && patch.phone !== '' && !PHONE_RE.test(String(patch.phone).trim())) return { error: '手机号格式不正确' };
        const changes = [];
        ['name', 'status', 'phone'].forEach(k => {
          if (patch[k] == null || patch[k] === '' || patch[k] === c[k]) return;
          if (k === 'phone' && svFindCard(db, patch[k])) return;
          changes.push(({ name: '姓名', status: '状态', phone: '手机' })[k] + '→' + (k === 'status' ? (SV_STATUS[patch[k]] || patch[k]) : patch[k]));
          c[k] = k === 'phone' ? String(patch[k]).trim() : patch[k];
        });
        if (!SV_STATUS[c.status]) c.status = 'active';
        svTouch(c);
        svAudit(db, p, '储值账户修改', '尾号' + c.phone.slice(-4) + ' ' + changes.join(' '));
        return { ok: true, card: c };
      }
      case 'sv.adjust': {
        const lk = svLookup(db, p.phone);
        if (!lk.card) return lk;
        const c = lk.card;
        const amt = svRound(p.amount);
        if (!amt) return { error: '调整金额不能为 0' };
        if (svRound(c.balance + amt) < 0) return { error: '调整后余额不能为负数' };
        const tx = svTx(db, c, card => { card.balance = svRound(card.balance + amt); svTouch(card); return svLog(db, p, { type: 'adjust', cardId: card.id, cardNo: card.cardNo, typeId: card.typeId, phone: card.phone, name: card.name, amount: amt, bonus: 0, balanceAfter: card.balance, reason: p.reason || '' }); });
        if (tx.error) return tx;
        const log = tx.out;
        svAudit(db, p, '储值余额调整', '尾号' + c.phone.slice(-4) + ' ' + (amt > 0 ? '+' : '') + amt.toFixed(2) + ' 余额' + c.balance.toFixed(2) + (p.reason ? '（' + p.reason + '）' : ''));
        return { ok: true, card: c, log };
      }
      case 'sv.stats': return Object.assign({ ok: true }, svStats(db, p));
      case 'sv.verify': return svVerify(db);
      /* 数据修复：以流水为准重算账户余额与各项累计（校验发现不一致时使用），修复前后均写审计 */
      case 'sv.repair': {
        const c = (db.svCards || []).find(x => x.id === p.cardId);
        if (!c) return { error: '储值卡账户不存在' };
        const v0 = svVerifyCard(db, c);
        const logs = db.svLogs.filter(l => l.cardId === c.id);
        const sum = (type, f) => svRound(logs.filter(l => l.type === type).reduce((s, l) => s + (f ? f(l) : +l.amount || 0), 0));
        const before = { balance: svRound(c.balance), rechargeTotal: svRound(c.rechargeTotal), consumeTotal: svRound(c.consumeTotal) };
        c.rechargeTotal = sum('recharge'); c.bonusTotal = sum('recharge', l => +l.bonus || 0); c.consumeTotal = sum('pay');
        c.rechargeCount = logs.filter(l => l.type === 'recharge').length; c.consumeCount = logs.filter(l => l.type === 'pay').length;
        c.balance = svRound(c.rechargeTotal + c.bonusTotal + sum('adjust') + sum('refund') - sum('pay'));
        c.typeId = svTypeFor(db, c).id;
        svTouch(c);
        const v1 = svVerifyCard(db, c);
        svAudit(db, p, '储值数据修复', '尾号' + c.phone.slice(-4) + ' 余额' + before.balance.toFixed(2) + '→' + c.balance.toFixed(2) + ' 累计充值' + before.rechargeTotal.toFixed(2) + '→' + c.rechargeTotal.toFixed(2) + ' 累计消费' + before.consumeTotal.toFixed(2) + '→' + c.consumeTotal.toFixed(2) + '（按 ' + logs.length + ' 条流水重算，' + (v1.ok ? '校验通过' : '仍有异常') + '）');
        return { ok: v1.ok, card: c, fixed: v0.issues.length, remaining: v1.issues, warnings: v1.warnings };
      }
      /* 卡等级（类型）配置：名称 + 累计充值门槛；保存后按新门槛重算全部账户等级 */
      case 'sv.type.save': {
        const sv = db.settings.storedValue, t = p.type || {};
        const name = String(t.name || '').trim(), min = svRound(t.min != null ? t.min : 0);
        if (!name) return { error: '请填写等级名称' };
        if (min < 0) return { error: '门槛金额不能为负数' };
        if (sv.types.some(x => x.id !== t.id && svRound(x.min) === min)) return { error: '已存在门槛 ' + min.toFixed(0) + ' 元的等级' };
        const old = sv.types.find(x => x.id === t.id);
        const type = Object.assign(old ? {} : { id: uid('svl') }, { name, min });
        if (old) Object.assign(old, type); else sv.types.push(type);
        sv.types.sort((a, b) => (+a.min || 0) - (+b.min || 0));
        const retyped = svRetypeAll(db);
        svAudit(db, p, '储值卡等级' + (t.id ? '修改' : '新增'), name + ' 累计充值满' + min.toFixed(0) + '元' + (retyped ? '，' + retyped + ' 个账户等级已更新' : ''));
        return { ok: true, type: old || type, retyped };
      }
      case 'sv.type.delete': {
        const sv = db.settings.storedValue;
        const i = sv.types.findIndex(x => x.id === p.id);
        if (i < 0) return { error: '等级不存在' };
        if (sv.types.length <= 1 || +sv.types[i].min === 0) return { error: '基础等级不能删除' };
        const t = sv.types.splice(i, 1)[0];
        const retyped = svRetypeAll(db);
        svAudit(db, p, '储值卡等级删除', t.name + (retyped ? '，' + retyped + ' 个账户等级已重新计算' : ''));
        return { ok: true, removed: t.id, retyped };
      }
      case 'sv.resendSms': {
        const log = (db.svLogs || []).find(x => x.id === p.logId);
        if (!log) return { error: '流水不存在' };
        if (!log.phone) return { error: '该流水没有手机号，无法发送短信' };
        log.sms = { status: 'pending', attempts: 0, msgId: log.id + '-r' + Date.now(), provider: '', at: '', error: '', content: log.sms.content || svSmsText(db, log), manual: ((log.sms && log.sms.manual) || 0) + 1 };
        svAudit(db, p, '重发储值短信', (SV_TYPE[log.type] || log.type) + ' ' + svRound(log.amount).toFixed(2) + ' → 尾号' + log.phone.slice(-4));
        return { ok: true, log };
      }
      case 'sv.retrySms': {
        // 手动触发重试（清除退避等待时间，服务端随即立即扫描 pending/failed 的通知）
        const list = (db.svLogs || []).filter(l => l.sms && (l.sms.status === 'pending' || l.sms.status === 'failed'));
        list.forEach(l => { l.sms.nextAt = 0; });
        svAudit(db, p, '重试储值短信通知', list.length + ' 条待发送');
        return { ok: true, count: list.length };
      }
      default: return { error: '未知储值操作 ' + name };
    }
  }
  return { MEALS, specPrice, total, createScanOrder, reservationConflict, reservationsOfTable, queueOp, queueView, mealFor, speechFor, nowStr, todayStr, uid,
    svEnsure, svOp, svLookup, svTierFor, svSmsText, svFindCard, svRound, svNear, svTypeFor, svTypeName, svRetypeAll, svStoreOf, svItemsOf, svItemsText, svDecorate, svVerifyCard, svVerify, svStats, SV_STATUS, SV_TYPE, SV_SMS_TYPES, SV_DEFAULT_TYPES, PHONE_RE };
});
