/* 手机版员工端扩展视图：桌台/房间预定、排队叫号、更多（挂单 / 交班 / 操作日志 / 同步状态）
   依赖 app.js 暴露的 window.MV（视图注册表 + 工具函数），所有写操作均通过 Store / Sync，自动同步全终端并写入操作日志 */
(function () {
  'use strict';
  const MV = window.MV, S = window.Store, Ops = window.SharedOps, Sync = window.Sync;
  const esc = MV.esc, fmt = MV.fmt, db = MV.db, me = MV.me, st = MV.st, toast = MV.toast, $ = MV.$, $$ = MV.$$;

  function pad2(n) { return String(n).padStart(2, '0'); }
  function addDays(n) { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  /* 原子排队操作：server 模式由门店服务执行并广播；单机模式本地执行 */
  async function qop(name, payload) {
    const r = await Sync.op(name, payload || {}).catch(e => ({ error: e.message }));
    if (r && r.error) toast(r.error, 'err');
    return r;
  }

  /* ================= 预定 ================= */
  const RES_FILTERS = [['today', '今天'], ['tomorrow', '明天'], ['all', '全部待来'], ['done', '已处理']];
  MV.resBadge = () => (db().reservations || []).filter(r => r.status === 'booked' && r.date === Ops.todayStr()).length;

  MV.res = function () {
    const d = db(), body = $('#mBody'); st.resFilter = st.resFilter || 'today';
    const today = Ops.todayStr(), tomorrow = addDays(1);
    let list = (d.reservations || []).slice();
    if (st.resFilter === 'today') list = list.filter(r => r.date === today && r.status !== 'cancelled');
    else if (st.resFilter === 'tomorrow') list = list.filter(r => r.date === tomorrow && r.status !== 'cancelled');
    else if (st.resFilter === 'all') list = list.filter(r => r.status === 'booked' && r.date >= today);
    else list = list.filter(r => r.status !== 'booked').slice(-60);
    list.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
    body.innerHTML = '<button class="m-fab" id="resAdd">＋ 新增预定</button>' +
      '<div class="m-areas">' + RES_FILTERS.map(f => '<button class="' + (st.resFilter === f[0] ? 'on' : '') + '" data-f="' + f[0] + '">' + f[1] + '</button>').join('') + '</div>' +
      (list.length ? list.map(resCard).join('') : '<div class="m-empty"><i>📅</i><p>暂无预定</p></div>');
    $('#resAdd').onclick = () => MV.openResForm(null, null);
    $$('[data-f]').forEach(b => b.onclick = () => { st.resFilter = b.dataset.f; MV.res(); });
    bindResCards(list);
  };
  const RES_TAG = { booked: '已预定', arrived: '已到店', cancelled: '已取消' };
  function resCard(r) {
    return '<div class="m-card ' + esc(r.status) + '" data-r="' + r.id + '"><div class="m-ch"><b>' + esc(r.tableName) + ' <small style="color:var(--dim);font-weight:400">' + esc(r.date.slice(5)) + ' ' + esc(r.start) + '-' + esc(r.end) + '</small></b><span class="m-tag ' + esc(r.status) + '">' + (RES_TAG[r.status] || esc(r.status)) + '</span></div>' +
      '<div class="m-cb">👤 ' + esc(r.name) + ' · ' + r.guests + '位' + (r.phone ? ' · <a href="tel:' + esc(r.phone) + '">' + esc(r.phone) + '</a>' : '') + (r.note ? '<br>📝 ' + esc(r.note) : '') + (r.cancelReason ? '<br>取消原因：' + esc(r.cancelReason) : '') + '<br><small style="color:var(--muted)">登记：' + esc(r.createdBy || '-') + '</small></div>' +
      (r.status === 'booked' ? '<div class="m-ca"><button class="m-btn primary sm" data-act="arrive">到店开台</button><button class="m-btn sm" data-act="arriveOnly">仅确认</button><button class="m-btn sm" data-act="edit">修改</button><button class="m-btn sm danger" data-act="cancel">取消</button></div>' : '') + '</div>';
  }
  function bindResCards(list) {
    $$('[data-r]').forEach(el => el.onclick = e => {
      const btn = e.target.closest('[data-act]'); const r = list.find(x => x.id === el.dataset.r); if (!r || !btn) return;
      const act = btn.dataset.act, t = db().tables.find(x => x.id === r.tableId);
      if (act === 'arrive' || act === 'arriveOnly') {
        if (act === 'arrive' && t && t.status === 'dining') return toast(t.name + ' 正在用餐，请先清台或仅确认到店', 'warn');
        const res = S.arriveReservation(r.id, act === 'arrive');
        if (!res || res.error) return toast((res && res.error) || '操作失败', 'err');
        toast((t ? t.name + ' ' : '') + r.name + (res.order ? ' 已开台 ' + res.order.no : ' 已确认到店'), 'ok');
        if (res.order) { st.tableId = t.id; st.tab = 'order'; MV.renderApp(); } else MV.res();
      } else if (act === 'edit') MV.openResForm(r, r.tableId);
      else if (act === 'cancel') { const reason = prompt('取消原因（写入操作日志）', ''); if (reason == null) return; const res = S.cancelReservation(r.id, reason.trim()); if (!res || res.error) return toast((res && res.error) || '操作失败', 'err'); toast('已取消 ' + r.name + ' 的预定', 'ok'); MV.res(); }
    });
  }

  /* 预定表单：日期 / 时间段 / 桌台 / 姓名 / 电话 / 人数 / 备注，提交前本地预检冲突，最终由 Store 校验 */
  MV.openResForm = function (r, tableId) {
    const d = db();
    const f = { tableId: tableId || (r ? r.tableId : (d.tables[0] ? d.tables[0].id : '')), date: r ? r.date : Ops.todayStr(), start: r ? r.start : Ops.nowStr().slice(11, 16), end: r ? r.end : '', name: r ? r.name : '', phone: r ? r.phone : '', guests: r ? r.guests : 2, note: r ? r.note : '' };
    if (!f.end) { const parts = f.start.split(':'); const h = (parseInt(parts[0], 10) + 2) % 24; f.end = pad2(h) + ':' + (parts[1] || '00'); }
    MV.openSheet(el => {
      el.innerHTML = '<div class="m-sheet-h"><button class="m-link" id="rfBack">‹ 返回</button><h3>' + (r ? '修改预定' : '新增预定') + '</h3><span></span></div>' +
        '<div class="m-row2"><div class="m-group"><label>日期</label><input type="date" id="rfDate" value="' + esc(f.date) + '"></div><div class="m-group"><label>桌台 / 房间</label><select id="rfTable">' + d.tables.map(t => '<option value="' + t.id + '"' + (t.id === f.tableId ? ' selected' : '') + '>' + esc(t.name) + '（' + t.seats + '座）</option>').join('') + '</select></div></div>' +
        '<div class="m-row2"><div class="m-group"><label>开始时间</label><input type="time" id="rfStart" value="' + esc(f.start) + '"></div><div class="m-group"><label>结束时间</label><input type="time" id="rfEnd" value="' + esc(f.end) + '"></div></div>' +
        '<div class="m-row2"><div class="m-group"><label>预定人姓名</label><input id="rfName" value="' + esc(f.name) + '" placeholder="必填"></div><div class="m-group"><label>联系电话</label><input id="rfPhone" type="tel" inputmode="tel" value="' + esc(f.phone) + '" placeholder="选填"></div></div>' +
        '<div class="m-row"><span>用餐人数</span><div class="m-step"><button id="rfGm">−</button><b id="rfGn">' + f.guests + '</b><button id="rfGp">＋</button></div></div>' +
        '<div class="m-group"><label>备注</label><input id="rfNote" value="' + esc(f.note) + '" placeholder="选填，如：生日、靠窗、儿童座椅"></div>' +
        '<div id="rfConflict" class="m-warn-tip" style="display:none"></div>' +
        '<div class="m-foot"><button class="m-btn ghost" id="rfCancel">取消</button><button class="m-btn primary" id="rfSave">' + (r ? '保存修改' : '确认预定') + '</button></div>';
      const read = () => ({ tableId: $('#rfTable', el).value, date: $('#rfDate', el).value, start: $('#rfStart', el).value, end: $('#rfEnd', el).value, name: $('#rfName', el).value.trim(), phone: $('#rfPhone', el).value.trim(), guests: f.guests, note: $('#rfNote', el).value.trim() });
      const check = () => {
        const v = read(); const t = d.tables.find(x => x.id === v.tableId);
        const c = Ops.reservationConflict(d, Object.assign({ id: r ? r.id : '', tableName: t ? t.name : '' }, v));
        const box = $('#rfConflict', el);
        if (c) { box.style.display = ''; box.textContent = '⚠ ' + (t ? t.name : '') + ' 该时段已被「' + c.name + '」预定（' + c.start + '-' + c.end + '），请更换时段或桌台'; } else box.style.display = 'none';
      };
      ['rfTable', 'rfDate', 'rfStart', 'rfEnd'].forEach(id => { $('#' + id, el).onchange = check; });
      $('#rfGm', el).onclick = () => { f.guests = Math.max(1, f.guests - 1); $('#rfGn', el).textContent = f.guests; };
      $('#rfGp', el).onclick = () => { f.guests = Math.min(99, f.guests + 1); $('#rfGn', el).textContent = f.guests; };
      $('#rfBack', el).onclick = () => MV.closeSheet();
      $('#rfCancel', el).onclick = () => MV.closeSheet(true);
      $('#rfSave', el).onclick = () => {
        const v = read();
        const res = r ? S.updateReservation(r.id, v) : S.addReservation(v);
        if (!res || res.error) return toast((res && res.error) || '操作失败', 'err');
        MV.closeSheet(true); toast(r ? '预定已修改：' + res.tableName + ' ' + res.date + ' ' + res.start : '已为 ' + res.name + ' 预定 ' + res.tableName + ' ' + res.date + ' ' + res.start, 'ok');
        if (st.tab === 'res') MV.res(); else MV.renderTab();
      };
    });
  };

  /* ================= 排队叫号 ================= */
  function qCard(t, i, total) {
    const meal = Ops.MEALS[t.mealType] ? Ops.MEALS[t.mealType].name : t.mealType;
    return '<div class="m-qcard"><span class="m-rank">' + (i + 1) + '</span><span class="m-qno">' + esc(t.no) + '</span><div class="m-qi"><b>' + esc(t.name || '散客') + '</b> · ' + t.guests + '位 <small>' + meal + ' · ' + esc((t.takenAt || '').slice(11, 16)) + (t.note ? ' · ' + esc(t.note) : '') + '</small></div>' +
      '<div class="m-qa">' + (i > 0 ? '<button data-up="' + t.id + '" title="提前">↑</button>' : '') + (i < total - 1 ? '<button data-down="' + t.id + '" title="后移">↓</button>' : '') + '<button data-pass="' + t.id + '" title="过号">过</button><button class="danger" data-cancel="' + t.id + '" title="取消">✕</button><button data-call="' + t.id + '" style="color:var(--gold);font-weight:700" title="叫号">叫</button></div></div>';
  }
  MV.queue = function () {
    const v = Ops.queueView(db()), body = $('#mBody'), lc = v.lastCall;
    const meals = [['', '全部']].concat(Object.keys(Ops.MEALS).map(k => [k, Ops.MEALS[k].name + ' ' + (v.waitingByMeal[k] || 0)]));
    const waiting = v.waiting.filter(t => !st.qMeal || t.mealType === st.qMeal);
    body.innerHTML = '<button class="m-fab" id="qTake">🎫 取号</button>' +
      (lc ? '<div class="m-qcall"><small>正在叫号' + (lc.time ? ' · ' + esc(lc.time.slice(11, 16)) : '') + '</small><b>' + esc(lc.no) + '</b><p>' + esc(Ops.speechFor(lc)) + '</p><div style="display:flex;gap:8px;margin-top:8px"><button class="m-btn sm" id="qRecall">🔊 重叫</button><button class="m-btn sm" id="qPass">过号</button><button class="m-btn sm primary" id="qSeat">入座</button></div></div>' : '') +
      '<div class="m-areas">' + meals.map(f => '<button class="' + (st.qMeal === f[0] ? 'on' : '') + '" data-m="' + f[0] + '">' + f[1] + '</button>').join('') + '</div>' +
      (v.waiting.length ? '<div class="m-section"><span>等待中 ' + v.waiting.length + ' 桌</span><span>↑↓ 调整顺序 · 点「叫」叫号</span></div>' + waiting.map((t, i) => qCard(t, i, waiting.length)).join('') : '<div class="m-empty"><i>📢</i><p>暂无排队</p></div>');
    $('#qTake').onclick = () => openTakeSheet();
    $$('[data-m]').forEach(b => b.onclick = () => { st.qMeal = b.dataset.m; MV.queue(); });
    $$('[data-call]').forEach(b => b.onclick = () => qop('queue.call', { forceId: b.dataset.call }));
    $$('[data-pass]').forEach(b => b.onclick = () => qop('queue.pass', { id: b.dataset.pass }));
    $$('[data-cancel]').forEach(b => b.onclick = () => { if (confirm('取消该排队号？')) qop('queue.cancel', { id: b.dataset.cancel }); });
    const move = (id, dir) => {
      const ids = waiting.map(t => t.id); const i = ids.indexOf(id), j = i + dir; if (i < 0 || j < 0 || j >= ids.length) return;
      const tmp = ids[i]; ids[i] = ids[j]; ids[j] = tmp; qop('queue.reorder', { ids: ids });
    };
    $$('[data-up]').forEach(b => b.onclick = () => move(b.dataset.up, -1));
    $$('[data-down]').forEach(b => b.onclick = () => move(b.dataset.down, 1));
    if (lc) {
      $('#qRecall').onclick = () => qop('queue.recall', { id: lc.id }).then(r => { if (r && r.ticket) { MV.speak(Ops.speechFor(r.ticket)); toast('已重叫 ' + r.ticket.no, 'ok'); } });
      $('#qPass').onclick = () => qop('queue.pass', { id: lc.id });
      $('#qSeat').onclick = () => MV.pickTable('安排入座（空闲桌台）', t => t.status === 'idle' || t.status === 'reserved', t => openSeatConfirm(lc, t));
    }
  };
  function openSeatConfirm(lc, t) {
    MV.openSheet(el => {
      el.innerHTML = '<h3>入座 <small>' + esc(lc.no) + ' → ' + esc(t.name) + '</small></h3>' +
        '<button class="m-btn primary" id="sOpen">入座并开台点餐（' + esc(t.name) + '）</button><button class="m-btn" id="sOnly">仅标记入座</button><button class="m-btn ghost" id="sBack">返回</button>';
      $('#sOpen', el).onclick = async () => { const r = await qop('queue.seat', { id: lc.id, tableId: t.id, tableName: t.name }); if (r && r.error) return; const o = S.openTable(t.id, lc.guests); if (o) { o.source = o.source || 'pos'; } MV.closeSheet(true); st.tableId = t.id; st.tab = 'order'; MV.renderApp(); toast(lc.no + ' 已入座 ' + t.name + (o ? ' · 开台 ' + o.no : ''), 'ok'); };
      $('#sOnly', el).onclick = async () => { const r = await qop('queue.seat', { id: lc.id, tableId: t.id, tableName: t.name }); if (r && r.error) return; MV.closeSheet(true); toast(lc.no + ' 已入座 ' + t.name, 'ok'); MV.queue(); };
      $('#sBack', el).onclick = () => MV.closeSheet();
    });
  }
  function openTakeSheet() {
    const f = { guests: 2, meal: '', name: '', phone: '', note: '' };
    MV.openSheet(el => {
      const draw = () => {
        const auto = Ops.mealFor(f.guests);
        el.innerHTML = '<h3>取号 <small>按餐型自动分配队列</small></h3>' +
          '<div class="m-row"><span>用餐人数</span><div class="m-step"><button id="tkm">−</button><b id="tkn">' + f.guests + '</b><button id="tkp">＋</button></div></div>' +
          '<div class="m-group"><label>餐型（按人数自动：' + (Ops.MEALS[auto].name) + ' ' + Ops.MEALS[auto].desc + '）</label><div class="m-opts" id="tkMeal">' + Object.keys(Ops.MEALS).map(k => '<button class="' + ((f.meal || auto) === k ? 'on' : '') + '" data-v="' + k + '">' + Ops.MEALS[k].name + '</button>').join('') + '</button></div></div>' +
          '<div class="m-row2"><div class="m-group"><label>顾客姓名 / 称呼</label><input id="tkName" value="' + esc(f.name) + '" placeholder="选填，叫号时播报"></div><div class="m-group"><label>联系电话</label><input id="tkPhone" type="tel" value="' + esc(f.phone) + '" placeholder="选填"></div></div>' +
          '<div class="m-group"><label>备注</label><input id="tkNote" value="' + esc(f.note) + '" placeholder="选填，如：婴儿椅、靠窗"></div>' +
          '<button class="m-btn primary big" id="tkGo">🎫 取号</button>';
        $('#tkm', el).onclick = () => { f.guests = Math.max(1, f.guests - 1); f.name = $('#tkName', el).value; f.phone = $('#tkPhone', el).value; f.note = $('#tkNote', el).value; draw(); };
        $('#tkp', el).onclick = () => { f.guests = Math.min(99, f.guests + 1); f.name = $('#tkName', el).value; f.phone = $('#tkPhone', el).value; f.note = $('#tkNote', el).value; draw(); };
        $$('#tkMeal button', el).forEach(b => b.onclick = () => { f.meal = f.meal === b.dataset.v ? '' : b.dataset.v; f.name = $('#tkName', el).value; f.phone = $('#tkPhone', el).value; f.note = $('#tkNote', el).value; draw(); });
        $('#tkGo', el).onclick = async () => {
          const r = await qop('queue.take', { guests: f.guests, mealType: f.meal || auto, name: $('#tkName', el).value.trim(), phone: $('#tkPhone', el).value.trim(), note: $('#tkNote', el).value.trim() });
          if (r && r.ticket) { MV.closeSheet(true); MV.speak(Ops.speechFor(r.ticket)); MV.queue(); toast('已取号 ' + r.ticket.no + (r.ticket.name ? ' · ' + r.ticket.name : ''), 'ok'); }
        };
      };
      draw();
    });
  }

  /* ================= 更多 ================= */
  MV.more = function () {
    const d = db(), sy = Sync.status(), body = $('#mBody');
    const shift = d.currentShift;
    const items = [
      ['holds', '🔖', '挂单列表', (d.holds || []).length + ' 单'],
      ['shift', '💱', '交班 / 清点现金', shift ? shift.orders + ' 单 · ¥' + Number(shift.turnover || 0).toFixed(0) : '-'],
      ['audit', '🧾', '操作日志（不可篡改）', (d.audit || []).length + ' 条'],
      ['sv', '💳', '储值卡', ((d.settings.storedValue || {}).enabled === false ? '已停用' : '查询余额 / 开户充值') + ' · ' + (d.svCards || []).length + ' 户'],
      ['sync', '🔄', '同步状态 / 离线模拟', MV.syncText(sy) + (sy.rev ? ' · rev ' + sy.rev : '')],
      ['res', '📅', '新增预定', ''],
      ['refresh', '⟳', '手动刷新（拉取服务端）', ''],
      ['logout', '⏻', '退出登录', me().name]
    ];
    body.innerHTML = '<div class="m-card"><div class="m-kv"><span>当前员工</span><b>' + esc(me().name) + ' · ' + esc(MV.ROLE[me().role] || '') + '</b></div>' +
      '<div class="m-kv"><span>终端</span><b>' + esc(sy.terminal) + '</b></div>' +
      '<div class="m-kv"><span>班次</span><b>' + (shift ? '收银 ' + esc(shift.cashier) + ' · ' + esc((shift.start || '').slice(5)) + ' 起' : '-') + '</b></div>' +
      '<div class="m-kv" style="border-bottom:0"><span>数据同步</span><b style="color:' + (sy.mode === 'server' && sy.connected ? 'var(--teal)' : 'var(--gold)') + '">' + esc(MV.syncText(sy)) + '</b></div></div>' +
      '<div class="m-menu">' + items.map(it => '<button data-mi="' + it[0] + '"><i>' + it[1] + '</i><b>' + it[2] + '</b><small>' + esc(it[3]) + '</small></button>').join('') + '</div>';
    $$('[data-mi]').forEach(b => b.onclick = () => {
      const k = b.dataset.mi;
      if (k === 'holds') openHolds(); else if (k === 'shift') openShift(); else if (k === 'audit') openAudit(); else if (k === 'sync') MV.openSyncInfo();
      else if (k === 'sv') MV.openSv('', () => MV.more());
      else if (k === 'res') MV.openResForm(null, null);
      else if (k === 'refresh') { Sync.push().then(() => { MV.renderTab(); toast('已同步', 'ok'); }); }
      else if (k === 'logout') { if (confirm('退出登录？')) { S.logout(); st.tableId = null; MV.closeSheet(true); MV.renderLogin(); } }
    });
  };

  /* 挂单列表：取单到空闲桌台 */
  MV.openHolds = openHolds;
  function openHolds() {
    MV.openSheet(el => {
      const holds = db().holds || [];
      el.innerHTML = '<div class="m-sheet-h"><h3>挂单列表 <small>' + holds.length + ' 单</small></h3><button class="m-link" id="hClose">关闭</button></div>' +
        (holds.length ? holds.map(h => '<div class="m-card"><div class="m-ch"><b>' + esc(h.no) + '</b><span class="m-tag">' + esc(h.time) + '</span></div><div class="m-cb">原桌台 ' + esc(h.fromTable) + ' · ' + h.guests + '位 · ' + fmt(h.total) + '</div><button class="m-btn primary sm" data-h="' + h.id + '">取单到桌台…</button></div>').join('') : '<div class="m-empty"><i>🔖</i><p>暂无挂单</p></div>');
      $('#hClose', el).onclick = () => MV.closeSheet(true);
      $$('[data-h]', el).forEach(b => b.onclick = () => { const h = holds.find(x => x.id === b.dataset.h); MV.closeSheet(); MV.pickTable('取单 ' + h.no + ' 到', t => t.status !== 'dining', t => { const o = S.resumeHold(h.id, t.id); if (!o || o.error) return toast((o && o.error) || '取单失败', 'err'); MV.closeSheet(true); st.tableId = t.id; st.tab = 'order'; MV.renderApp(); toast(h.no + ' 已取单到 ' + t.name, 'ok'); }); });
    });
  }

  /* 交班：清点现金 → 计算差异 → 归档班次 */
  function openShift() {
    const sh = db().currentShift;
    MV.openSheet(el => {
      if (!sh) { el.innerHTML = '<div class="m-empty"><i>💱</i><p>当前没有进行中的班次</p></div>'; return; }
      const expected = (sh.opening || 0) + ((sh.pay && sh.pay['现金']) || 0);
      el.innerHTML = '<h3>交班 <small>' + esc(sh.cashier) + ' · ' + esc((sh.start || '').slice(5)) + '</small></h3>' +
        '<div class="m-kv"><span>订单数</span><b>' + (sh.orders || 0) + '</b></div><div class="m-kv"><span>营业额</span><b>' + fmt(sh.turnover) + '</b></div>' +
        '<div class="m-kv"><span>期初现金</span><b>' + fmt(sh.opening) + '</b></div><div class="m-kv"><span>现金收款</span><b>' + fmt((sh.pay && sh.pay['现金']) || 0) + '</b></div><div class="m-kv"><span>应交现金</span><b style="color:var(--gold)">' + fmt(expected) + '</b></div>' +
        '<div class="m-group"><label>实点现金（元）</label><input type="number" id="shCounted" step="0.01" value="' + expected + '"></div>' +
        '<div class="m-foot"><button class="m-btn ghost" id="shCancel">取消</button><button class="m-btn primary" id="shGo">确认交班</button></div>';
      $('#shCancel', el).onclick = () => MV.closeSheet(true);
      $('#shGo', el).onclick = () => {
        const counted = +$('#shCounted', el).value || 0; const r = S.closeShift(+counted.toFixed(2)); if (!r) return;
        el.innerHTML = '<div class="m-pay-total"><small>交班完成 · 差异</small><b style="color:' + (r.diff < 0 ? 'var(--red)' : r.diff > 0 ? 'var(--gold)' : 'var(--teal)') + '">' + fmt(r.diff) + '</b><p>应交 ' + fmt(r.expected) + ' · 实点 ' + fmt(r.counted) + '</p></div><button class="m-btn primary" id="shOk">好的</button>';
        $('#shOk', el).onclick = () => { MV.closeSheet(true); MV.more(); };
      };
    });
  }

  /* 操作日志：按序号倒序展示 + 完整性校验（哈希链）+ 导出 CSV */
  function openAudit() {
    MV.openSheet(el => {
      const list = (db().audit || []).slice().sort((a, b) => (b.seq || 0) - (a.seq || 0) || String(b.time).localeCompare(String(a.time))).slice(0, 80);
      const v = Sync.verifyLocal();
      el.innerHTML = '<div class="m-sheet-h"><h3>操作日志 <small>最近 ' + list.length + ' 条</small></h3><button class="m-link" id="auClose">关闭</button></div>' +
        '<div class="m-kv"><span>完整性校验</span><b style="color:' + (v.ok ? 'var(--teal)' : 'var(--red)') + '">' + (v.ok ? '✓ 链完整 · ' + v.count + ' 条' : '✗ ' + v.reason + '（第 ' + v.at + ' 条）') + '</b></div>' +
        '<div class="m-row2" style="margin:8px 0"><button class="m-btn sm" id="auVerify">重新校验</button><button class="m-btn sm" id="auExport">导出 CSV</button></div>' +
        '<div style="max-height:50vh;overflow-y:auto">' + (list.length ? list.map(e => '<div class="m-log"><b>#' + (e.seq || '-') + ' ' + esc(e.time) + '</b>' + esc(e.user) + (e.role ? '（' + esc(MV.ROLE[e.role] || e.role) + '）' : '') + '<small>' + esc(e.action) + (e.detail ? ' · ' + esc(e.detail) : '') + ' · 📱 ' + esc(e.terminal || e.client || '-') + '</small></div>').join('') : '<div class="m-empty">暂无日志</div>') + '</div>';
      $('#auClose', el).onclick = () => MV.closeSheet(true);
      $('#auVerify', el).onclick = () => { const r = Sync.verifyLocal(); toast(r.ok ? '日志链完整，共 ' + r.count + ' 条' : '校验失败：' + r.reason, r.ok ? 'ok' : 'err'); openAudit(); };
      $('#auExport', el).onclick = () => exportAuditCsv();
    });
  }
  function exportAuditCsv() {
    const list = (db().audit || []).slice().sort((a, b) => (a.seq || 0) - (b.seq || 0));
    const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const rows = [['序号', '时间', '操作人', '角色', '终端', '终端类型', '操作', '内容', '哈希']].map(r => r.map(q).join(',')).concat(list.map(e => [e.seq, e.time, e.user, MV.ROLE[e.role] || e.role, e.terminal, e.client, e.action, e.detail, e.hash].map(q).join(',')));
    const blob = new Blob(['\ufeff' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = '操作日志_' + Ops.todayStr() + '.csv'; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    toast('已导出 ' + list.length + ' 条日志', 'ok');
  }

  /* 同步状态：连接信息 / 在线终端 / 推送次数 / 离线模拟 */
  MV.openSyncInfo = function () {
    MV.openSheet(el => {
      const sy = Sync.status(), d = db();
      const kindName = { desktop: '收银台', mobile: '手机端', screen: '大屏', kitchen: '出品看板', h5: '顾客扫码' };
      el.innerHTML = '<div class="m-sheet-h"><h3>同步状态</h3><button class="m-link" id="syClose">关闭</button></div>' +
        '<div class="m-kv"><span>模式</span><b>' + (sy.mode === 'server' ? '门店同步服务（实时）' : '单机模式（仅本机）') + '</b></div>' +
        '<div class="m-kv"><span>连接</span><b>' + (sy.connected ? '✓ 已连接 · 延迟 ' + (sy.latency || '-') + 'ms' : (sy.mode === 'server' ? '连接中…' : '-')) + '</b></div>' +
        (sy.url ? '<div class="m-kv"><span>服务地址</span><b style="font-size:11px">' + esc(sy.url) + '</b></div>' : '') +
        '<div class="m-kv"><span>数据版本 rev</span><b>' + (sy.rev || '-') + ' · 已推送 ' + (sy.pushes || 0) + ' 次</b></div>' +
        '<div class="m-kv"><span>本终端</span><b>' + esc(sy.terminal) + '</b></div>' +
        '<div class="m-kv"><span>离线模拟</span><b style="color:' + (S.isOffline() ? 'var(--gold)' : 'var(--teal)') + '">' + (S.isOffline() ? '已开启（修改将延迟同步）' : '关闭') + '</b></div>' +
        (sy.error ? '<div class="m-warn-tip">最近错误：' + esc(sy.error) + '</div>' : '') +
        '<div class="m-section">在线终端 ' + (sy.clientList || []).length + '</div><div class="m-clients">' + ((sy.clientList || []).map(c => '<span>' + esc(kindName[c.kind] || c.kind) + (c.name ? '·' + esc(c.name) : '') + (c.terminal && c.terminal !== c.name ? '·' + esc(c.terminal) : '') + '</span>').join('') || '<span>仅本机</span>') + '</div>' +
        '<div class="m-row2" style="margin-top:12px"><button class="m-btn" id="syPush">立即同步</button><button class="m-btn" id="syOffline">' + (S.isOffline() ? '关闭离线模拟' : '开启离线模拟') + '</button></div>';
      $('#syClose', el).onclick = () => MV.closeSheet(true);
      $('#syPush', el).onclick = async () => { await Sync.push(); toast(Sync.status().error ? '同步失败：' + Sync.status().error : '已同步到 rev ' + Sync.status().rev, Sync.status().error ? 'err' : 'ok'); MV.openSyncInfo(); MV.renderTab(); };
      $('#syOffline', el).onclick = () => { S.setOffline(!S.isOffline()); toast(S.isOffline() ? '离线模拟已开启：本机修改暂不上传' : '离线模拟已关闭：开始同步', 'warn'); MV.openSyncInfo(); };
    });
  };
})();
