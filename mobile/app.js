/* 手机版员工端（核心框架 + 登录 + 桌台 + 点单 + 结账）
   与桌面收银端共用 Store / Sync 数据层：本地写 → 自动推送门店服务 → 广播全部终端；功能与桌面端对等并适配触屏。
   预定 / 排队 / 更多（挂单、交班、日志、同步）视图在 app-ext.js 中注册。 */
(function () {
  'use strict';
  const S = window.Store, Ops = window.SharedOps, Sync = window.Sync;
  const root = document.getElementById('m'), sheetEl = document.getElementById('mSheet'), toastEl = document.getElementById('mToast');
  const $ = (sel, el) => (el || root).querySelector(sel);
  const $$ = (sel, el) => Array.prototype.slice.call((el || root).querySelectorAll(sel));
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = n => '¥' + Number(n || 0).toFixed(2);
  const db = () => S.get();
  const me = () => db().session || {};
  const ROLE = { manager: '店长', cashier: '收银员', waiter: '服务员' };
  const TSTATUS = { idle: '空闲', dining: '用餐中', reserved: '已预订', clearing: '待清台' };
  const st = { tab: 'tables', area: '', cat: '', tableId: null, staffId: '', pin: '' };
  const MV = {};                 /* 视图注册表：tables / order 由本文件提供，res / queue / more 由 app-ext.js 提供 */
  window.MV = MV;

  /* ---------- 弹层栈：支持多层抽屉（如 加菜 → 规格） ---------- */
  const stack = [];
  function openSheet(builder, cls) { stack.push({ builder, cls }); drawSheet(); }
  function drawSheet() {
    const top = stack[stack.length - 1];
    if (!top) { sheetEl.classList.remove('show'); sheetEl.innerHTML = ''; return; }
    const el = document.createElement('div'); el.className = 'm-sheet ' + (top.cls || '');
    top.builder(el);
    sheetEl.innerHTML = ''; sheetEl.appendChild(el); sheetEl.classList.add('show');
    sheetEl.onclick = e => { if (e.target === sheetEl) closeSheet(); };
  }
  function closeSheet(all) { if (all) stack.length = 0; else stack.pop(); drawSheet(); }
  function redrawSheet() { drawSheet(); }

  /* ---------- 轻提示 / 语音 ---------- */
  let toastTimer;
  function toast(msg, type) {
    toastEl.textContent = msg; toastEl.className = 'm-toast show ' + (type || '');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastEl.classList.remove('show'); toastEl.textContent = ''; }, 2400);
  }
  function speak(text) {
    try { if (!('speechSynthesis' in window)) return; const u = new SpeechSynthesisUtterance(text); u.lang = 'zh-CN'; u.rate = 0.95; speechSynthesis.cancel(); speechSynthesis.speak(u); } catch (e) { /* 不支持语音则忽略 */ }
  }

  /* ---------- 同步状态文案 ---------- */
  function syncText(sy) {
    if (sy.mode !== 'server') return '单机模式';
    if (S.isOffline()) return '离线（待同步）';
    return sy.connected ? '在线 · ' + (sy.latency ? sy.latency + 'ms' : '已连接') : '连接中…';
  }
  function syncCls(sy) { return sy.mode !== 'server' ? 'off' : (S.isOffline() ? 'warn' : (sy.connected ? 'on' : 'warn')); }
  function updateSyncUI() {
    const sy = Sync.status(); const b = $('#mSyncBtn'); if (!b) return;
    b.className = 'm-sync ' + syncCls(sy); b.textContent = syncText(sy);
  }

  /* ================= 登录 ================= */
  function renderLogin() {
    const d = db(), sy = Sync.status();
    const staff = (d.staff || []).filter(s => s.active !== false);
    root.innerHTML = '<div class="m-login">' +
      '<div class="m-logo">' + esc((d.settings.storeName || '龙').slice(0, 1)) + '</div><h1>' + esc(d.settings.storeName) + '</h1><p class="m-sub">手机员工端 · 与收银台 / 后厨 / 大屏实时同步</p>' +
      '<button class="m-sync ' + syncCls(sy) + '" id="mSyncBtn">' + syncText(sy) + '</button>' +
      '<div class="m-staff">' + staff.map(s => '<button class="m-staff-btn' + (st.staffId === s.id ? ' on' : '') + '" data-staff="' + s.id + '"><i>' + esc(s.name.slice(-1)) + '</i><b>' + esc(s.name) + '</b><small>' + esc(ROLE[s.role] || s.role) + '</small></button>').join('') + '</div>' +
      '<div class="m-pin' + (st.pinErr ? ' err' : '') + '" id="mPin">' + (st.pinErr ? 'PIN 错误，请重试' : (st.pin ? '●'.repeat(st.pin.length) : (st.staffId ? '请输入 PIN' : '请选择员工并输入 PIN'))) + '</div>' +
      '<div class="m-pad">' + [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => '<button data-k="' + n + '">' + n + '</button>').join('') + '<button class="fn" data-k="C">清空</button><button data-k="0">0</button><button class="fn" data-k="B">⌫</button></div></div>';
    $('#mSyncBtn').onclick = () => MV.openSyncInfo && MV.openSyncInfo();
    $$('[data-staff]').forEach(b => b.onclick = () => { st.staffId = b.dataset.staff; st.pin = ''; st.pinErr = false; renderLogin(); });
    $$('[data-k]').forEach(b => b.onclick = () => {
      const k = b.dataset.k; st.pinErr = false;
      if (k === 'C') st.pin = ''; else if (k === 'B') st.pin = st.pin.slice(0, -1); else if (st.pin.length < 8) st.pin += k;
      const el = $('#mPin'); if (!el) return;
      el.className = 'm-pin'; el.textContent = st.pin ? '●'.repeat(st.pin.length) : '请输入 PIN';
      if (st.pin.length === 4) setTimeout(doLogin, 100);
    });
  }
  function doLogin() {
    if (!st.pin) return;
    const r = S.login(st.pin);
    if (!r || r.error) { st.pin = ''; st.pinErr = true; renderLogin(); return; }
    const name = r.name; st.pin = ''; st.pinErr = false;
    renderApp(); toast('欢迎，' + name + '（' + (ROLE[r.role] || '') + '）', 'ok');
  }

  /* ================= 应用框架 ================= */
  const TABS = [['tables', '🪑', '桌台'], ['order', '🍽', '点单'], ['res', '📅', '预定'], ['queue', '📢', '排队'], ['more', '⚙️', '更多']];
  function renderApp() {
    const d = db(), sy = Sync.status();
    root.innerHTML = '<div class="m-app">' +
      '<header class="m-head"><div class="m-title">' + esc(d.settings.storeName) + '</div><button class="m-sync ' + syncCls(sy) + '" id="mSyncBtn">' + syncText(sy) + '</button>' +
      '<div class="m-me">' + esc(me().name) + '<small>' + esc(ROLE[me().role] || '') + ' · ' + esc(S.nowStr().slice(5)) + '</small></div><button class="m-out" id="mLogout">退出</button></header>' +
      '<main class="m-body" id="mBody"></main>' +
      '<nav class="m-tabs">' + TABS.map(t => '<button class="' + (st.tab === t[0] ? 'on' : '') + '" data-tab="' + t[0] + '"><i>' + t[1] + '</i><span>' + t[2] + '</span>' + (t[0] === 'queue' ? '<b class="m-badge" id="mQBadge"></b>' : '') + (t[0] === 'res' ? '<b class="m-badge gold" id="mRBadge"></b>' : '') + '</button>').join('') + '</nav></div>';
    $('#mLogout').onclick = () => { if (confirm('退出登录 ' + me().name + '？')) { S.logout(); st.tableId = null; closeSheet(true); renderLogin(); } };
    $('#mSyncBtn').onclick = () => MV.openSyncInfo && MV.openSyncInfo();
    $$('[data-tab]').forEach(b => b.onclick = () => { st.tab = b.dataset.tab; renderApp(); });
    renderTab(); updateBadges();
  }
  function updateBadges() {
    const q = $('#mQBadge'), r = $('#mRBadge'); if (!q || !r) return;
    q.textContent = Ops.queueView(db()).waiting.length; r.textContent = MV.resBadge ? MV.resBadge() : '';
  }
  function renderTab() {
    const fn = MV[st.tab]; if (fn) fn();
    updateBadges();
    window.APP_READY = true;
  }
  let raf = 0;
  function scheduleRender() { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; if (me().id) renderTab(); else renderLogin(); }); }

  /* ================= 桌台 ================= */
  MV.tables = function () {
    const d = db(), body = $('#mBody');
    if (!d.areas.find(a => a.id === st.area)) st.area = d.areas[0] ? d.areas[0].id : '';
    const today = Ops.todayStr(), hm = Ops.nowStr().slice(11, 16);
    const list = d.tables.filter(t => !st.area || t.area === st.area);
    const holds = (d.holds || []).length;
    body.innerHTML = (holds ? '<button class="m-fab" id="mHolds">🔖 挂单 ' + holds + '</button>' : '') +
      '<div class="m-areas">' + d.areas.map(a => '<button class="' + (st.area === a.id ? 'on' : '') + '" data-area="' + a.id + '">' + esc(a.name) + '</button>').join('') + '</div>' +
      '<div class="m-grid">' + list.map(t => {
        const o = t.orderId ? d.orders.find(x => x.id === t.orderId) : null;
        const rs = S.bookingsForTable(t.id, today).filter(r => r.status === 'booked');
        const active = rs.find(r => r.start <= hm && r.end > hm);
        return '<button class="m-tbl ' + esc(t.status) + (o && o.source === 'scan' ? ' scan' : '') + (rs.length ? ' hasres' : '') + (st.tableId === t.id ? ' sel' : '') + '" data-t="' + t.id + '"><b>' + esc(t.name) + '</b><span>' + t.seats + '座 · ' + (TSTATUS[t.status] || t.status) + '</span>' +
          (o ? '<em>' + fmt(S.orderTotal(o)) + ' · ' + S.orderQty(o) + '件' + (o.source === 'scan' ? ' 📱扫码' : '') + (o.kotPrinted ? '' : ' · 未下厨单') + '</em>' : '') +
          (rs.length ? '<small>' + rs.map(r => (active && r.id === active.id ? '▶' : '') + r.start + '-' + r.end + ' ' + esc(r.name) + ' ' + r.guests + '位').join('<br>') + '</small>' : '') + '</button>';
      }).join('') + '</div>';
    $$('[data-area]').forEach(b => b.onclick = () => { st.area = b.dataset.area; MV.tables(); });
    $$('[data-t]').forEach(b => b.onclick = () => { const t = d.tables.find(x => x.id === b.dataset.t); st.tableId = t.id; if (t.status === 'dining') { st.tab = 'order'; renderApp(); } else openTableSheet(t); });
    const hb = $('#mHolds'); if (hb) hb.onclick = () => MV.openHolds && MV.openHolds();
  };

  /* 空闲 / 已预订 / 待清台桌台的操作抽屉 */
  function openTableSheet(t) {
    const guests = { v: t.seats };
    openSheet(el => {
      el.innerHTML = '<h3>' + esc(t.name) + ' <small>' + t.seats + ' 座 · ' + (TSTATUS[t.status] || '') + '</small></h3>' +
        '<div class="m-row"><span>用餐人数</span><div class="m-step"><button id="gm">−</button><b id="gn">' + guests.v + '</b><button id="gp">＋</button></div></div>' +
        (t.status === 'clearing' ? '<button class="m-btn" id="aClear">🧹 清台（恢复空闲）</button>' : '') +
        (t.status === 'reserved' ? '<button class="m-btn primary" id="aOpen">开台点餐（预定到店）</button>' : '<button class="m-btn primary" id="aOpen">开台点餐</button>') +
        '<button class="m-btn ghost" id="aRes">📅 新增预定 · ' + esc(t.name) + '</button>' +
        '<button class="m-btn ghost" id="aResList">查看本桌预定</button>';
      $('#gm', el).onclick = () => { guests.v = Math.max(1, guests.v - 1); $('#gn', el).textContent = guests.v; };
      $('#gp', el).onclick = () => { guests.v = Math.min(99, guests.v + 1); $('#gn', el).textContent = guests.v; };
      $('#aOpen', el).onclick = () => {
        const r = S.openTable(t.id, guests.v); if (!r) return toast('开台失败', 'err');
        r.source = 'mobile'; uniqNo(r); S.save(); closeSheet(true); st.tableId = t.id; st.tab = 'order'; renderApp(); toast(t.name + ' 已开台 · ' + guests.v + ' 位', 'ok');
      };
      $('#aRes', el).onclick = () => MV.openResForm && MV.openResForm(null, t.id);
      $('#aResList', el).onclick = () => { closeSheet(true); st.tab = 'res'; renderApp(); };
      const c = $('#aClear', el); if (c) c.onclick = () => { S.clearTable(t.id); closeSheet(true); MV.tables(); toast(t.name + ' 已清台', 'ok'); };
    });
  }
  /* 多终端同时开台时单号可能重复：检测到重复则追加随机后缀，保证单号可追溯 */
  function uniqNo(o) { if ((db().orders || []).filter(x => x.no === o.no).length > 1) o.no = o.no + '-' + Math.random().toString(36).slice(2, 5).toUpperCase(); }

  /* ================= 点单 ================= */
  function curOrder() {
    const d = db(); const t = d.tables.find(x => x.id === st.tableId);
    const o = t && t.orderId ? d.orders.find(x => x.id === t.orderId) : null;
    return o && o.status === 'dining' ? o : null;
  }
  MV.curOrder = curOrder;
  MV.order = function () {
    const body = $('#mBody'), d = db(), o = curOrder();
    if (!o) { st.tableId = null; body.innerHTML = '<div class="m-empty"><i>🍽</i><p>请先在「桌台」选择桌台开台，<br>或直接点下方按钮去选桌</p><button class="m-btn primary" id="goTables">去选桌台</button></div>'; $('#goTables').onclick = () => { st.tab = 'tables'; renderApp(); }; return; }
    const t = d.tables.find(x => x.id === o.tableId), total = S.orderTotal(o);
    body.innerHTML = '<div class="m-ocard"><div class="m-ohead"><div><b>' + esc(t.name) + '</b><span>' + esc(o.no) + ' · ' + ({ scan: '📱 顾客扫码下单', mobile: '📲 手机端开台', pos: '收银台开台' }[o.source] || '收银台开台') + '</span></div>' +
      '<div class="m-step sm"><button id="gm">−</button><b>' + o.guests + '</b><button id="gp">＋</button></div></div>' +
      (o.note ? '<div class="m-note">📝 ' + esc(o.note) + '</div>' : '') + '</div>' +
      '<div class="m-items">' + (o.items || []).map((i, idx) => { const q = i.qty - (i.returned || 0); return '<div class="m-item' + (i.cooked ? ' cooked' : '') + '"><div class="m-iinfo" data-it="' + idx + '"><b>' + esc(i.name) + (i.newLine ? ' <small style="display:inline;color:var(--gold)">加菜</small>' : '') + '</b><small>' + esc([i.spec, i.method, i.taboo ? '忌口:' + i.taboo : '', i.note ? '备注:' + i.note : ''].filter(Boolean).join(' / ')) + '</small>' + (i.returned ? '<span class="m-ret">已退 ' + i.returned + '</span>' : '') + '</div><div class="m-step sm"><button data-m="' + idx + '">−</button><b>' + q + '</b><button data-p="' + idx + '">＋</button></div><span class="m-iprice">' + fmt(i.price * q) + '</span></div>'; }).join('') + '</div>' +
      (!o.items.length ? '<div class="m-warn-tip">订单为空，请先加菜</div>' : (o.kotPrinted ? '' : '<div class="m-warn-tip">尚未下厨单：加完菜后点击「下厨单」，后厨将自动打印分单</div>')) +
      '<div class="m-osum"><div><span>菜品 ' + S.orderQty(o) + ' 件</span>' + (o.discount ? '<span>折扣 -' + fmt(o.discount) + '</span>' : '') + (o.coupon ? '<span>券 -' + fmt(o.coupon) + '</span>' : '') + '</div><b>' + fmt(total) + '</b></div>' +
      '<div class="m-oactions"><button class="m-btn" id="aAdd">＋ 加菜</button><button class="m-btn primary" id="aKot">🖨 下厨单</button><button class="m-btn ghost" id="aMore">更多…</button></div>' +
      '<div class="m-oactions single" style="margin-top:8px"><button class="m-btn primary big" id="aPay">结账 ' + fmt(total) + '</button></div>';
    $('#gm').onclick = () => { o.guests = Math.max(1, o.guests - 1); S.save(); MV.order(); };
    $('#gp').onclick = () => { o.guests = Math.min(99, o.guests + 1); S.save(); MV.order(); };
    $$('[data-p]').forEach(b => b.onclick = () => { const i = o.items[+b.dataset.p]; if (o.kotPrinted) o.items.push(Object.assign({}, i, { uid: S.uid('i'), qty: 1, returned: 0, addedAt: Date.now(), newLine: true, cooked: false })); else i.qty += 1; S.audit('加菜', i.name + ' ×1 → ' + o.no); MV.order(); });
    $$('[data-m]').forEach(b => b.onclick = () => {
      const i = o.items[+b.dataset.m];
      if (i.qty - (i.returned || 0) <= 1) { if (o.kotPrinted) return openReturnSheet(o, i); o.items.splice(o.items.indexOf(i), 1); S.audit('删菜', i.name + ' → ' + o.no); }
      else if (o.kotPrinted) { i.returned = (i.returned || 0) + 1; S.audit('退菜', i.name + ' ×1 → ' + o.no); }
      else { i.qty -= 1; S.audit('改数量', i.name + ' ×' + i.qty + ' → ' + o.no); }
      S.save(); MV.order();
    });
    $$('[data-it]').forEach(b => b.onclick = () => openItemSheet(o, o.items[+b.dataset.it]));
    $('#aAdd').onclick = () => openDishPicker();
    $('#aKot').onclick = () => doPrintKot(o);
    $('#aPay').onclick = () => openPaySheet(o);
    $('#aMore').onclick = () => openOrderMore(o);
  };

  /* 菜品行操作：划菜（与出品看板共用服务端原子操作）、退菜、改备注 */
  function openItemSheet(o, i) {
    openSheet(el => {
      const q = i.qty - (i.returned || 0);
      el.innerHTML = '<h3>' + esc(i.name) + ' <small>' + esc([i.spec, i.method, i.taboo, i.note].filter(Boolean).join(' / ')) + '</small></h3>' +
        '<div class="m-row"><span>数量</span><b>' + i.qty + (i.returned ? '（已退 ' + i.returned + '）' : '') + '</b></div>' +
        '<button class="m-btn" id="aCook">' + (i.cooked ? '↩ 取消划菜' : '✓ 已出品（划菜）') + '</button>' +
        (o.kotPrinted ? '<button class="m-btn danger" id="aRet">↩ 退菜 1 份' + (q <= 1 ? '（整行）' : '') + '</button>' : '') +
        '<button class="m-btn ghost" id="aNote">✎ 修改备注</button>';
      $('#aCook', el).onclick = async () => { closeSheet(true); await toggleCooked(o, i); MV.order(); };
      const r = $('#aRet', el); if (r) r.onclick = () => { closeSheet(true); openReturnSheet(o, i); };
      $('#aNote', el).onclick = () => { const v = prompt('菜品备注', i.note || ''); if (v == null) return; i.note = v.trim(); S.audit('改备注', i.name + ' ' + (i.note || '（清空）') + ' → ' + o.no); S.save(); MV.order(); };
    });
  }
  function openReturnSheet(o, i) {
    openSheet(el => {
      el.innerHTML = '<h3>退菜 <small>' + esc(i.name) + '</small></h3><div class="m-group"><label>退菜原因（写入日志）</label><input id="rReason" placeholder="如：客人不要了 / 做错菜"></div>' +
        '<button class="m-btn danger" id="rGo">确认退菜 1 份</button><button class="m-btn ghost" id="rAll">整行全部退掉（' + (i.qty - (i.returned || 0)) + ' 份）</button>';
      const doRet = n => { const reason = $('#rReason', el).value.trim() || '未填写'; i.returned = (i.returned || 0) + n; S.audit('退菜', i.name + ' ×' + n + ' ' + reason + ' → ' + o.no); S.save(); closeSheet(true); MV.order(); toast('已退 ' + i.name + ' ×' + n, 'ok'); };
      $('#rGo', el).onclick = () => doRet(1);
      $('#rAll', el).onclick = () => doRet(i.qty - (i.returned || 0));
    });
  }
  async function toggleCooked(o, i) {
    if (Sync.mode === 'server') {
      const r = await Sync.op('kot.marked', { orderId: o.id, itemId: i.uid, cooked: !i.cooked }).catch(e => ({ error: e.message }));
      if (r && r.error) toast('操作失败：' + r.error, 'err'); else toast(i.cooked ? '已取消划菜' : '已出品 ✓', 'ok');
    } else { i.cooked = !i.cooked; S.audit(i.cooked ? '划菜' : '取消划菜', o.no + ' ' + i.name + ' x' + i.qty); S.save(); }
  }

  /* 下厨单：server 模式由门店服务转发到桌面收银机打印（并标记整单已下厨单）；单机模式仅标记 */
  async function doPrintKot(o) {
    if (!o.items.length) return toast('订单为空', 'warn');
    if (Sync.mode === 'server') {
      const r = await Sync.op('print.kot', { orderId: o.id }).catch(e => ({ ok: false, error: e.message }));
      if (r && r.ok) { await Sync.op('kot.marked', { orderId: o.id }).catch(() => ({})); toast('后厨单已打印：' + ((r.depts || []).join(' / ') || '全部'), 'ok'); scheduleRender(); return; }
      toast('打印失败：' + ((r && r.error) || '打印机未响应'), 'err'); return;
    }
    o.kotPrinted = true; (o.items || []).forEach(i => { i.newLine = false; });
    S.audit('下厨单', o.no + '（单机模式，未打印）'); S.save(); toast('单机模式：已标记下厨单（无打印机）', 'warn');
  }

  /* 更多：挂单 / 转台 / 并台 / 整单备注 */
  function openOrderMore(o) {
    const d = db();
    openSheet(el => {
      el.innerHTML = '<h3>' + esc(o.no) + ' <small>更多操作</small></h3>' +
        '<button class="m-btn" id="aHold">🔖 挂单（释放桌台）</button>' +
        '<button class="m-btn" id="aTrans">↔ 转台</button>' +
        '<button class="m-btn" id="aMerge">⇉ 并台到其他用餐桌台</button>' +
        '<button class="m-btn ghost" id="aNote">✎ 整单备注</button>' +
        '<button class="m-btn ghost" id="aClose">关闭</button>';
      $('#aHold', el).onclick = () => { if (!o.items.length) return toast('空订单不能挂单', 'warn'); S.holdOrder(o.id); closeSheet(true); st.tableId = null; st.tab = 'tables'; renderApp(); toast(o.no + ' 已挂单', 'ok'); };
      $('#aTrans', el).onclick = () => pickTable('转台到', t => t.status !== 'dining' && t.id !== o.tableId, t => { const r = S.transferTable(o.id, t.id); if (r && r.error) return toast(r.error, 'err'); closeSheet(true); st.tableId = t.id; MV.order(); toast('已转到 ' + t.name, 'ok'); });
      $('#aMerge', el).onclick = () => pickTable('并台到（目标桌需有用餐订单）', t => t.status === 'dining' && t.id !== o.tableId, t => { if (!confirm('将 ' + o.no + ' 全部菜品并入 ' + t.name + '？不可撤销')) return; const r = S.mergeTables(o.id, t.id); if (r && r.error) return toast(r.error, 'err'); closeSheet(true); st.tableId = t.id; MV.order(); toast('并台完成 → ' + t.name, 'ok'); });
      $('#aNote', el).onclick = () => { const v = prompt('整单备注', o.note || ''); if (v == null) return; o.note = v.trim(); S.audit('整单备注', o.no + ' ' + (o.note || '（清空）')); S.save(); MV.order(); };
      $('#aClose', el).onclick = () => closeSheet();
    });
  }
  function pickTable(title, filter, onPick) {
    const d = db();
    openSheet(el => {
      const list = d.tables.filter(filter);
      el.innerHTML = '<h3>' + esc(title) + '</h3><div class="m-tlist">' + (list.length ? list.map(t => '<button data-id="' + t.id + '"><span>' + esc(t.name) + ' <small>' + t.seats + '座</small></span><small>' + (TSTATUS[t.status] || '') + (t.orderId ? ' · ' + esc((d.orders.find(x => x.id === t.orderId) || {}).no || '') : '') + '</small></button>').join('') : '<div class="m-empty">没有可选桌台</div>') + '</div>';
      $$('[data-id]', el).forEach(b => b.onclick = () => onPick(d.tables.find(t => t.id === b.dataset.id)));
    });
  }
  MV.pickTable = pickTable;

  /* ---------- 加菜：分类 → 菜品 → 规格 / 做法 / 忌口 / 备注 ---------- */
  function openDishPicker() {
    const d = db(); if (!d.cats.find(c => c.id === st.cat)) st.cat = d.cats[0].id;
    const draw = el => {
      const o = curOrder();
      el.innerHTML = '<div class="m-sheet-h"><h3>加菜 <small id="dpCount"></small></h3><button class="m-link" id="dpDone">完成</button></div><div class="m-cats" id="dpCats"></div><div class="m-dishes" id="dpList"></div>';
      $('#dpCats', el).innerHTML = d.cats.map(c => '<button class="' + (st.cat === c.id ? 'on' : '') + '" data-c="' + c.id + '">' + esc(c.name) + '</button>').join('');
      $('#dpList', el).innerHTML = d.dishes.filter(x => x.cat === st.cat).map(x => { const sold = x.stock !== undefined && x.stock <= 0; return '<button class="m-dish' + (sold ? ' sold' : '') + '" data-d="' + x.id + '"><i>' + esc(x.icon || '🍽') + '</i><div><b>' + esc(x.name) + '</b><small>' + esc([x.desc || '', (x.specs || []).length ? '规格' : '', (x.methods || []).length ? '做法' : '', (x.taboos || []).length ? '忌口' : ''].filter(Boolean).join(' · ')) + (sold ? ' · 已沽清' : '') + '</small></div><em>' + fmt(x.price) + '</em></button>'; }).join('');
      $('#dpCount', el).textContent = o ? S.orderQty(o) + ' 件 · ' + fmt(S.orderTotal(o)) : '';
      $$('[data-c]', el).forEach(b => b.onclick = () => { st.cat = b.dataset.c; draw(el); });
      $$('[data-d]', el).forEach(b => b.onclick = () => { const x = d.dishes.find(z => z.id === b.dataset.d); if (x.stock !== undefined && x.stock <= 0) return toast(x.name + ' 已沽清', 'warn'); if ((x.specs || []).length || (x.methods || []).length || (x.taboos || []).length) openSpecSheet(x); else { addLine(x, { spec: '', method: '', taboo: [], note: '', qty: 1 }); draw(el); } });
      $('#dpDone', el).onclick = () => { closeSheet(true); MV.order(); };
    };
    openSheet(draw);
  }
  /* 菜品规格组：与桌面端一致，取第一组规格（如 份量：例份 / 中份+18），价格增量由 specPrice 解析 */
  function specOpts(x) { return (x.specs && x.specs[0] && x.specs[0].opts && x.specs[0].opts.length) ? x.specs[0].opts : []; }
  function openSpecSheet(x) {
    const sel = { spec: specOpts(x)[0] || '', method: '', taboo: [], note: '', qty: 1 };
    const draw = el => {
      el.innerHTML = '<div class="m-sheet-h"><button class="m-link" id="ssBack">‹ 返回</button><h3>' + esc(x.name) + ' <small>' + fmt(x.price) + '</small></h3><span></span></div>' +
        (specOpts(x).length ? '<div class="m-group"><label>' + esc((x.specs[0] && x.specs[0].name) || '规格') + '</label><div class="m-opts" id="ssSpec">' + specOpts(x).map(s => '<button class="' + (s === sel.spec ? 'on' : '') + '" data-v="' + esc(s) + '">' + esc(s) + '</button>').join('') + '</div></div>' : '') +
        ((x.methods || []).length ? '<div class="m-group"><label>做法</label><div class="m-opts" id="ssMethod">' + x.methods.map(m => '<button class="' + (m === sel.method ? 'on' : '') + '" data-v="' + esc(m) + '">' + esc(m) + '</button>').join('') + '</div></div>' : '') +
        ((x.taboos || []).length ? '<div class="m-group"><label>忌口（可多选）</label><div class="m-opts" id="ssTaboo">' + x.taboos.map(t => '<button class="' + (sel.taboo.indexOf(t) >= 0 ? 'on' : '') + '" data-v="' + esc(t) + '">' + esc(t) + '</button>').join('') + '</div></div>' : '') +
        '<div class="m-group"><label>备注</label><input id="ssNote" value="' + esc(sel.note) + '" placeholder="选填，如：少辣、先上" maxlength="30"></div>' +
        '<div class="m-foot"><div class="m-step"><button id="sm">−</button><b id="sn">' + sel.qty + '</b><button id="sp">＋</button></div><button class="m-btn primary" id="ssOk">加入订单 · ' + fmt(Ops.specPrice(x.price, sel.spec) * sel.qty) + '</button></div>';
      const upd = () => { $('#sn', el).textContent = sel.qty; $('#ssOk', el).textContent = '加入订单 · ' + fmt(Ops.specPrice(x.price, sel.spec) * sel.qty); };
      const sp = $('#ssSpec', el); if (sp) $$('button', sp).forEach(b => b.onclick = () => { sel.note = $('#ssNote', el).value; sel.spec = b.dataset.v; draw(el); });
      const sm = $('#ssMethod', el); if (sm) $$('button', sm).forEach(b => b.onclick = () => { sel.note = $('#ssNote', el).value; sel.method = sel.method === b.dataset.v ? '' : b.dataset.v; draw(el); });
      const stb = $('#ssTaboo', el); if (stb) $$('button', stb).forEach(b => b.onclick = () => { sel.note = $('#ssNote', el).value; const v = b.dataset.v, i = sel.taboo.indexOf(v); i >= 0 ? sel.taboo.splice(i, 1) : sel.taboo.push(v); draw(el); });
      $('#sm', el).onclick = () => { sel.note = $('#ssNote', el).value; sel.qty = Math.max(1, sel.qty - 1); upd(); };
      $('#sp', el).onclick = () => { sel.note = $('#ssNote', el).value; sel.qty = Math.min(99, sel.qty + 1); upd(); };
      $('#ssBack', el).onclick = () => { closeSheet(); redrawSheet(); };
      $('#ssOk', el).onclick = () => { sel.note = $('#ssNote', el).value.trim(); addLine(x, sel); closeSheet(); redrawSheet(); };
    };
    openSheet(draw);
  }
  function addLine(x, sel) {
    const o = curOrder(); if (!o) return toast('请先开台', 'err');
    o.items.push({ uid: S.uid('i'), dishId: x.id, name: x.name, qty: sel.qty, spec: sel.spec || '', method: sel.method || '', taboo: (sel.taboo || []).join('/'), note: sel.note || '', price: Ops.specPrice(x.price, sel.spec), returned: 0, addedAt: Date.now(), newLine: !!o.kotPrinted, cooked: false });
    if (x.stock !== undefined && x.stock < 900) x.stock = Math.max(0, x.stock - sel.qty);
    S.audit('加菜', x.name + ' ' + [sel.spec, sel.method, sel.taboo.join('/')].filter(Boolean).join('/') + ' ×' + sel.qty + ' → ' + o.no); S.save();
    toast('已加入 ' + x.name + (o.kotPrinted ? '（加菜，需再下厨单）' : ''), 'ok');
  }

  /* ================= 结账 ================= */
  function gross(o) { return (o.items || []).reduce((s, i) => s + i.price * Math.max(0, i.qty - (i.returned || 0)), 0); }
  function openPaySheet(o) {
    if (!o.items.length) return toast('订单为空，无法结账', 'err');
    const ctx = { method: 'scan', discPct: 0, coupon: o.coupon || 0, cashIn: '', code: '', mixedCash: 0, creditNote: '' };
    const off = S.isOffline(); if (off) ctx.method = 'cash';
    const d = db();
    const METHODS = [['scan', '📱', '聚合扫码'], ['cash', '💵', '现金'], ['mixed', '🔀', '混合支付']].concat((d.settings.storedValue || {}).enabled === false ? [] : [['stored', '💳', '储值卡']]).concat([['credit', '📒', '挂账']]);
    openSheet(el => {
      const g = gross(o), final = Math.max(0, Math.round((g * (1 - ctx.discPct) - ctx.coupon) * 100) / 100);
      el.innerHTML = '<div class="m-sheet-h"><h3>结账 <small>' + esc(o.no) + '</small></h3><button class="m-link" id="pyClose">关闭</button></div>' +
        '<div class="m-pay-total"><small>应收金额 · 原价 ' + fmt(g) + '</small><b id="pyTotal">' + fmt(final) + '</b></div>' +
        '<div class="m-row2"><div class="m-group"><label>整单折扣（%）</label><input type="number" id="pyDisc" min="0" max="100" value="' + (100 - ctx.discPct * 100) + '"></div><div class="m-group"><label>优惠券 / 抹零（元）</label><input type="number" id="pyCoupon" min="0" step="0.01" value="' + ctx.coupon + '"></div></div>' +
        '<div class="m-group"><label>支付方式' + (off ? '（当前离线：仅现金 / 挂账）' : '') + '</label><div class="m-opts" id="pyMethods">' + METHODS.map(m => { const dis = off && m[0] !== 'cash' && m[0] !== 'credit'; return '<button class="' + (m[0] === ctx.method ? 'on' : '') + '"' + (dis ? ' disabled style="opacity:.4"' : '') + ' data-v="' + m[0] + '">' + m[1] + ' ' + m[2] + '</button>'; }).join('') + '</div></div>' +
        '<div id="pyExtra"></div>' +
        '<button class="m-btn primary big" id="pyGo">确认收款 <span id="pyGoAmt">' + fmt(final) + '</span></button>' +
        '<div class="m-note">通道：' + esc((d.settings.payChannel || {}).provider || '-') + ' ' + esc((d.settings.payChannel || {}).merchantNo || '') + (off ? ' · <b style="color:var(--red)">离线中，扫码支付不可用</b>' : '') + '</div>';
      const recalc = () => {
        ctx.discPct = Math.max(0, Math.min(100, +$('#pyDisc', el).value || 0)) / 100; ctx.discPct = 1 - ctx.discPct;
        ctx.coupon = Math.max(0, +$('#pyCoupon', el).value || 0);
        const f = Math.max(0, Math.round((gross(o) * (1 - ctx.discPct) - ctx.coupon) * 100) / 100);
        $('#pyTotal', el).textContent = fmt(f); $('#pyGoAmt', el).textContent = fmt(f); ctx.final = f;
      };
      $('#pyDisc', el).oninput = recalc; $('#pyCoupon', el).oninput = recalc;
      const renderExtra = () => {
        const ex = $('#pyExtra', el); const m = ctx.method;
        if (m === 'cash') { const pre = ctx.cashIn || ctx.final.toFixed(2); ex.innerHTML = '<div class="m-row2"><div class="m-group"><label>收款金额（默认应收，可改）</label><input type="number" id="cashIn" step="0.01" value="' + pre + '" placeholder="' + ctx.final.toFixed(2) + '"></div><div class="m-group"><label>找零</label><input disabled id="cashChange" value="' + fmt(Math.max(0, (+pre || 0) - ctx.final)) + '"></div></div>'; }
        else if (m === 'scan' || m === 'mixed') ex.innerHTML = (m === 'mixed' ? '<div class="m-group"><label>其中现金（元）</label><input type="number" id="mixCash" step="0.01" value="' + ctx.mixedCash + '"></div>' : '') + '<div class="m-group"><label>顾客付款码（扫码枪 / 手输）</label><input id="scanInput" value="' + esc(ctx.code) + '" placeholder="扫描或输入付款码" inputmode="numeric"></div><button class="m-btn sm ghost" id="mockScan" type="button">模拟扫码（测试）</button>';
        else if (m === 'credit') ex.innerHTML = '<div class="m-group"><label>挂账客户 / 事由（需店长权限）</label><input id="creditNote" value="' + esc(ctx.creditNote) + '" placeholder="如：老客户王总，月底结"></div><div class="m-note">挂账将记录应收；' + (me().role === 'manager' ? '当前为店长，可直接确认' : '需店长登录后操作') + '</div>';
        else if (m === 'stored') MV.svExtra(ex, ctx);   // 储值卡：手机号查询 → 余额校验 → 服务端原子抵扣结单
        else ex.innerHTML = '';
        const ci = $('#cashIn', el); if (ci) ci.oninput = () => { ctx.cashIn = ci.value; $('#cashChange', el).value = fmt(Math.max(0, (+ctx.cashIn || 0) - ctx.final)); };
        const mc = $('#mixCash', el); if (mc) mc.oninput = () => { ctx.mixedCash = Math.max(0, +mc.value || 0); };
        const si = $('#scanInput', el); if (si) { si.oninput = () => { ctx.code = si.value.trim(); }; si.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('#pyGo', el).click(); } }; }
        const ms = $('#mockScan', el); if (ms) ms.onclick = () => { ctx.code = '13' + String(Math.random()).slice(2, 16) + String(Math.random()).slice(2, 6); si.value = ctx.code; toast('已生成模拟付款码', 'ok'); };
        const cn = $('#creditNote', el); if (cn) cn.oninput = () => { ctx.creditNote = cn.value; };
      };
      recalc(); renderExtra();
      $$('#pyMethods button', el).forEach(b => b.onclick = () => { if (b.disabled) return; ctx.method = b.dataset.v; $$('#pyMethods button', el).forEach(z => z.classList.toggle('on', z === b)); ctx.code = ''; renderExtra(); });
      $('#pyClose', el).onclick = () => closeSheet(true);
      $('#pyGo', el).onclick = async () => {
        recalc(); const m = ctx.method, f = ctx.final; let pays = null;
        if (m === 'stored') {
          /* 储值卡抵扣：校验、扣款、结单、流水、审计在服务端同一事务完成，短信异步发送 */
          const cur = db().orders.find(x => x.id === o.id);
          if (!cur || cur.status !== 'dining') { closeSheet(true); return toast('订单状态已变化，请刷新后重试', 'err'); }
          return MV.svSubmit(ctx, cur, { done: async r => {
            closeSheet(true);
            const paid = db().orders.find(x => x.id === o.id) || cur;
            if (Sync.mode === 'server') { const p = await Sync.op('print.receipt', { orderId: paid.id }).catch(e => ({ ok: false, error: e.message })); if (!(p && p.ok)) toast('小票打印失败：' + ((p && p.error) || '未响应'), 'warn'); }
            else toast('单机模式：未打印小票', 'warn');
            openPaidSheet(paid, r.payments || []);
          } });
        }
        if (m === 'scan') { if (!ctx.code || ctx.code.length < 8) return toast('请扫描或输入付款码', 'warn'); pays = [{ method: '聚合扫码', amount: f, code: ctx.code.slice(0, 6) + '****' }]; }
        else if (m === 'cash') { const cash = +ctx.cashIn || 0; if (cash < f) return toast('收款金额不足', 'err'); pays = [{ method: '现金', amount: f, received: cash, change: +(cash - f).toFixed(2) }]; }
        else if (m === 'mixed') { if (!ctx.code || ctx.code.length < 8) return toast('请扫描付款码', 'warn'); const cash = Math.min(f, ctx.mixedCash); pays = []; if (cash > 0) pays.push({ method: '现金', amount: cash }); pays.push({ method: '聚合扫码', amount: +(f - cash).toFixed(2), code: ctx.code.slice(0, 6) + '****' }); }
        else if (m === 'credit') { if (!ctx.creditNote.trim()) return toast('请填写挂账事由', 'warn'); if (me().role !== 'manager') return toast('挂账需店长登录后操作', 'err'); pays = [{ method: '挂账', amount: f, note: ctx.creditNote.trim() }]; }
        if (!pays) return;
        /* 结账前重新取当前订单对象（抽屉打开期间可能已被其他终端同步更新，避免写到过期引用） */
        const cur = db().orders.find(x => x.id === o.id);
        if (!cur) return closeSheet(true), toast('订单已不存在', 'err');
        if (cur.status !== 'dining') return closeSheet(true), toast('订单状态已变化（' + cur.status + '），请刷新', 'err');
        if (Math.abs(gross(cur) - g) > 0.001) { toast('订单金额已被其他终端修改，请重新确认', 'warn'); o = cur; return redrawSheet(); }
        cur.discount = +(gross(cur) * ctx.discPct).toFixed(2); cur.coupon = ctx.coupon;
        S.payOrder(cur.id, pays, { discountPct: ctx.discPct, cashier: me().name, payTerminal: 'mobile' });
        closeSheet(true);
        if (Sync.mode === 'server') { const r = await Sync.op('print.receipt', { orderId: cur.id }).catch(e => ({ ok: false, error: e.message })); if (!(r && r.ok)) toast('小票打印失败：' + ((r && r.error) || '未响应'), 'warn'); }
        else toast('单机模式：未打印小票', 'warn');
        openPaidSheet(cur, pays);
      };
    });
  }
  function openPaidSheet(o, pays) {
    openSheet(el => {
      const t = db().tables.find(x => x.id === o.tableId);
      el.innerHTML = '<div class="m-pay-total"><small>已收款 · ' + esc(o.no) + '</small><b>' + fmt(S.orderTotal(o)) + '</b><p style="margin:4px 0 0;font-size:12px;color:var(--dim)">' + pays.map(p => esc(p.method) + ' ' + fmt(p.amount) + (p.change ? '（找零 ' + fmt(p.change) + '）' : '')).join(' · ') + '</p></div>' +
        '<button class="m-btn primary big" id="aClear">🧹 清台并继续（' + esc(t ? t.name : '') + '）</button><button class="m-btn ghost" id="aLater">稍后清台（桌台进入待清台）</button>';
      $('#aClear', el).onclick = () => { S.clearTable(o.tableId); closeSheet(true); st.tableId = null; st.tab = 'tables'; renderApp(); toast('已清台', 'ok'); };
      $('#aLater', el).onclick = () => { closeSheet(true); st.tableId = null; st.tab = 'tables'; renderApp(); };
    });
  }

  /* ================= 启动 ================= */
  MV.renderApp = renderApp; MV.renderLogin = renderLogin; MV.renderTab = renderTab; MV.toast = toast; MV.speak = speak; MV.openSheet = openSheet; MV.closeSheet = closeSheet; MV.redrawSheet = redrawSheet;
  MV.st = st; MV.esc = esc; MV.fmt = fmt; MV.db = db; MV.me = me; MV.ROLE = ROLE; MV.TSTATUS = TSTATUS; MV.curOrder = curOrder; MV.$ = $; MV.$$ = $$; MV.syncText = syncText; MV.gross = gross;

  S.load();
  renderLogin();
  window.APP_READY = true;
  S.on('change', () => scheduleRender());
  S.on('net', () => updateSyncUI());
  Sync.on('status', () => { updateSyncUI(); });
  Sync.on('remote', p => {
    const ev = p && p.event; if (!ev) return;
    if (ev.type === 'scan.order') toast(ev.append ? (ev.tableName + ' 扫码加菜 ' + ev.added + ' 项') : ('新扫码订单：' + ev.tableName + ' ' + ev.no), 'ok');
    else if (ev.type === 'queue.call' || ev.type === 'queue.recall') { const tk = ev.result && ev.result.ticket; if (tk) { if (st.tab !== 'queue') speak(Ops.speechFor(tk)); toast('叫号 ' + tk.no + (tk.name ? ' ' + tk.name : '') + (ev.by && ev.by.terminal !== Sync.terminalName() ? '（来自 ' + ev.by.terminal + '）' : ''), 'ok'); } }
    else if (ev.type === 'db:submit' || ev.type === 'kot.marked') { /* 数据已通过 change 事件刷新界面，无需提示 */ }
  });
  Sync.init().then(() => { if (me().id) renderApp(); else renderLogin(); });
})();
