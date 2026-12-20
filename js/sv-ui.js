/* 储值卡界面（桌面收银端 + 管理端共用）
   - 结账面板：手机号查询 → 校验账户状态/余额 → 抵扣（服务端原子结单，短信异步通知）
   - 开户/充值弹窗：按档位自动计算赠送金额
   - 管理页：充值档位规则 / 会员账户 / 操作流水（可导出 CSV）/ 通知设置
   - 退款回充：订单退款时储值卡支付部分原路回充
   所有余额变动均走 Sync.op('sv.*')，由服务端原子执行并广播，本文件不做本地余额修改 */
(function () {
  const SV = window.SharedOps, S = window.Store;
  let tab = 'tiers', logFilter = { type: '', phone: '', cardId: '' }, cardQuery = '';
  const esc = s => window.POS.esc(s);
  const fmt = n => '¥' + Number(n || 0).toFixed(2);
  const num = n => Number(n || 0).toFixed(2);
  const db = () => S.get();
  const cfg = () => { SV.svEnsure(db()); return db().settings.storedValue; };
  const who = () => { const s = db().session || {}; return { user: s.name || '员工', role: s.role || '', terminal: '收银台', client: 'desktop' }; };
  const toast = (m, t) => window.POS.toast(m, t);
  const run = (name, payload) => window.Sync.op(name, Object.assign(who(), payload || {}));
  const err = e => (e && e.message) || '操作失败';
  const badge = (ok, text, cls) => '<span class="badge ' + (cls || (ok ? 'b-teal' : 'b-gray')) + '">' + text + '</span>';
  const SMS_BADGE = { pending: ['b-gold', '待发送'], sent: ['b-teal', '已发送'], failed: ['b-red', '发送失败'], skipped: ['b-gray', '无需通知'] };
  const smsBadge = s => { const m = SMS_BADGE[(s && s.status) || 'skipped'] || SMS_BADGE.skipped; return '<span class="badge ' + m[0] + '">' + m[1] + (s && s.attempts ? ' · ' + s.attempts + '次' : '') + '</span>'; };
  const phoneMask = p => p ? String(p).replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2') : '-';
  const csvCell = v => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const dstr = dt => dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
  function today() { return dstr(new Date()); }
  function monthStart() { const n = new Date(); return n.getFullYear() + '-' + String(n.getMonth() + 1).padStart(2, '0') + '-01'; }
  function daysAgo(n) { const d = new Date(); d.setDate(d.getDate() - n); return dstr(d); }
  /* 储值卡详情（单卡消费明细）：cardId + 时间范围 + 类型 + 分页；储值统计：时间范围 + 门店。两者均为页面状态，
     远程数据变更触发 Admin.refresh() 时按当前状态重绘，保证展示的余额/累计/明细始终是最新数据 */
  const detail = { cardId: '', from: '', to: '', type: 'pay', page: 1, size: 12 };
  const statsFilter = { from: monthStart(), to: today(), storeId: '' };
  let verifyResult = null;   // 最近一次"数据校验"结果（服务端权威库返回）
  const LEVEL_CLS = ['b-gray', 'b-blue', 'b-gold', 'b-red'];
  const levelBadge = (d, typeId) => { const list = d.settings.storedValue.types; const i = Math.max(0, list.findIndex(t => t.id === typeId)); return badge(true, SV.svTypeName(d, typeId), LEVEL_CLS[Math.min(i, LEVEL_CLS.length - 1)]); };
  const TYPE_BADGE = { recharge: '<span class="badge b-blue">充值</span>', pay: '<span class="badge b-teal">消费抵扣</span>', refund: '<span class="badge b-gold">退款回充</span>', adjust: '<span class="badge b-gray">余额调整</span>' };
  const typeBadge = l => (TYPE_BADGE[l.type] || '<span class="badge b-gray">' + esc(l.type) + '</span>') + (l.refunded ? ' <span class="badge b-gold">已回充</span>' : '');
  const kpi = (k, v, cls, s) => '<div class="kpi-card"><div class="k">' + k + '</div><div class="v ' + (cls || '') + '">' + v + '</div><div class="s">' + s + '</div></div>';
  const rangeText = (from, to) => (from || to) ? ((from || '…') + ' ~ ' + (to || '…')) : '全部时间';
  /* 分页条：共 N 条 · 第 x / y 页 · 上一页 / 下一页 / 跳页（data-pg 为目标页，0=上一页，-1=下一页） */
  function pager(total, page, size, attr) {
    const pages = Math.max(1, Math.ceil(total / size));
    if (total <= size) return '<div style="padding:10px 14px;font-size:12px;color:var(--dim)">共 ' + total + ' 条</div>';
    return '<div class="pager"><span>共 ' + total + ' 条 · 第 ' + page + ' / ' + pages + ' 页</span><button class="btn xs" data-' + attr + '="1"' + (page <= 1 ? ' disabled' : '') + '>首页</button><button class="btn xs" data-' + attr + '="0"' + (page <= 1 ? ' disabled' : '') + '>上一页</button><button class="btn xs" data-' + attr + '="-1"' + (page >= pages ? ' disabled' : '') + '>下一页</button><button class="btn xs" data-' + attr + '="' + pages + '"' + (page >= pages ? ' disabled' : '') + '>末页</button><input type="number" min="1" max="' + pages + '" value="' + page + '" id="' + attr + 'Jump" style="width:56px"><span>页</span></div>';
  }
  function bindPager(box, attr, page, go) {
    box.querySelectorAll('[data-' + attr + ']').forEach(b => b.onclick = () => { const v = b.dataset[attr]; go(v === '0' ? page - 1 : v === '-1' ? page + 1 : +v); });
    const j = box.querySelector('#' + attr + 'Jump');
    if (j) j.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); go(+j.value || 1); } };
  }

  /* ================= 结账：储值卡抵扣面板 ================= */
  function checkoutPanel(area, ctx) {
    const d = db(); SV.svEnsure(d);
    const sv = ctx.sv = (ctx.sv && ctx.sv.phone) ? ctx.sv : { phone: '', card: null, amount: 0, otherMethod: '现金', error: '' };
    area.innerHTML = '<div class="field" style="margin-top:10px"><label>会员手机号（绑定储值卡）</label><div class="pay-scan-box"><input id="svPhone" maxlength="11" inputmode="numeric" placeholder="输入 11 位手机号后回车查询" value="' + esc(sv.phone) + '"><button class="btn sm" id="svLookup">查询</button><button class="btn sm" id="svRecharge">开户 / 充值</button></div></div>' +
      '<div id="svCard"></div><div id="svPay"></div>';
    const phoneInp = area.querySelector('#svPhone');
    const lookup = () => {
      sv.phone = phoneInp.value.trim();
      const r = SV.svLookup(d, sv.phone);      // 本地库已实时同步，先在前端校验；服务端结算时会再次原子校验
      sv.card = r.card || null; sv.error = r.error || '';
      if (sv.card) sv.amount = Math.min(ctx.final, SV.svRound(sv.card.balance));
      renderCard();
    };
    const renderCard = () => {
      const c = area.querySelector('#svCard'), box = area.querySelector('#svPay');
      if (!sv.phone) { c.innerHTML = ''; box.innerHTML = ''; return; }
      if (!sv.card) { c.innerHTML = '<div class="note" style="margin-top:10px;border-color:var(--red);color:var(--red)">✗ ' + esc(sv.error) + '</div>'; box.innerHTML = ''; return; }
      const card = sv.card;
      c.innerHTML = '<div class="card" style="margin-top:10px;display:flex;justify-content:space-between;align-items:center;gap:12px;padding:10px 14px"><div><b>' + esc(card.name || '未登记姓名') + '</b> <span style="color:var(--dim);font-size:12px">卡号 ' + esc(card.cardNo) + ' · ' + esc(phoneMask(card.phone)) + '</span> ' + badge(card.status === 'active', SV.SV_STATUS[card.status] || card.status) + '</div><div style="text-align:right"><div style="font-size:11px;color:var(--dim)">可用余额</div><div style="font-size:22px;font-weight:800;color:var(--gold)">' + fmt(card.balance) + '</div></div></div>';
      const allowPartial = cfg().allowPartial !== false;
      box.innerHTML = '<div class="row2" style="margin-top:10px"><div class="field"><label>本次抵扣金额（最多 ' + fmt(Math.min(ctx.final, card.balance)) + '）</label><input type="number" id="svAmt" step="0.01" min="0" value="' + (sv.amount || 0) + '"></div><div class="field"><label>&nbsp;</label><div id="svRemain" style="padding:9px 0;font-weight:700;color:var(--teal)"></div></div></div><div id="svOther"></div>' +
        '<div class="note" style="font-size:11px">抵扣与结单在服务端同一事务内完成；结算成功后自动向尾号 ' + esc(card.phone.slice(-4)) + ' 发送消费短信</div>';
      const amt = box.querySelector('#svAmt');
      const upd = () => {
        sv.amount = Math.max(0, Math.min(ctx.final, +amt.value || 0));
        const rm = SV.svRound(ctx.final - sv.amount);
        const o = box.querySelector('#svOther');
        if (o) o.innerHTML = (allowPartial && rm > 0) ? '<div class="field"><label>剩余 ' + fmt(rm) + ' 使用其它方式</label><div class="seg">' + ['现金', '聚合扫码'].map(m => '<button data-om="' + m + '" class="' + (sv.otherMethod === m ? 'on' : '') + '">' + m + '</button>').join('') + '</div></div>' : '';
        if (o && rm > 0) o.querySelectorAll('[data-om]').forEach(b => b.onclick = () => { sv.otherMethod = b.dataset.om; upd(); });
        box.querySelector('#svRemain').textContent = sv.amount >= ctx.final ? '✓ 储值卡全额抵扣' : (rm > 0 ? '剩余 ' + fmt(rm) + ' 用「' + sv.otherMethod + '」收取' : '');
        box.querySelector('#svRemain').style.color = sv.amount > card.balance ? 'var(--red)' : 'var(--teal)';
        if (sv.amount > card.balance) box.querySelector('#svRemain').textContent = '✗ 超过可用余额 ' + fmt(card.balance);
      };
      amt.oninput = upd; upd();
    };
    phoneInp.focus();
    phoneInp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); lookup(); } };
    area.querySelector('#svLookup').onclick = lookup;
    area.querySelector('#svRecharge').onclick = () => openRecharge(phoneInp.value.trim(), lookup);
    if (sv.phone) lookup();
  }
  function checkoutSubmit(ctx, o, hooks) {
    const sv = ctx.sv || {};
    if (!sv.card) return toast(sv.error || '请先查询储值卡', 'warn');
    if (!(sv.amount > 0)) return toast('请填写抵扣金额', 'warn');
    if (sv.amount > sv.card.balance) return toast('抵扣金额超过可用余额', 'err');
    const remain = SV.svRound(ctx.final - sv.amount);
    const others = remain > 0 ? [{ method: sv.otherMethod || '现金', amount: remain }] : [];
    const gross = (o.items || []).reduce((s, i) => s + (+i.price || 0) * Math.max(0, i.qty - (i.returned || 0)), 0);
    const extra = { discount: +(gross * (1 - (ctx.discPct || 0))).toFixed(2), discountPct: ctx.discPct || 0, coupon: ctx.coupon || 0 };
    run('sv.pay', { orderId: o.id, phone: sv.phone, amount: sv.amount, others, extra }).then(r => {
      toast('储值卡抵扣 ' + fmt(sv.amount) + ' 成功，余额 ' + fmt(r.card.balance) + ' · 短信通知已触发', 'ok');
      if (hooks && hooks.after) hooks.after(r);
    }).catch(e => toast(err(e), 'err'));
  }

  /* ================= 开户 / 充值弹窗 ================= */
  function openRecharge(phone, onDone) {
    const d = db(); SV.svEnsure(d);
    const tiers = (d.svTiers || []).slice().sort((a, b) => (+a.amount) - (+b.amount)).filter(t => t.enabled !== false);
    const card = SV.svFindCard(d, phone);
    let payMethod = '现金';
    const m = window.POS.modal('<div class="modal">' + window.POS.mHead('储值卡开户 / 充值', '档位赠送实时生效 · 余额即时同步到所有终端') +
      '<div class="modal-b"><div class="row2"><div class="field"><label>手机号 *</label><input id="rcPhone" maxlength="11" inputmode="numeric" placeholder="11 位手机号" value="' + esc(phone || '') + '"' + (card ? ' disabled' : '') + '></div><div class="field"><label>持卡人姓名</label><input id="rcName" placeholder="可选" value="' + esc(card ? card.name : '') + '"></div></div>' +
      '<div class="note" id="rcInfo"></div>' +
      '<div class="field"><label>充值档位（点击填入，赠送金额按档位规则自动计算）</label><div class="seg">' + tiers.map(t => '<button data-amt="' + t.amount + '">' + t.amount + '元' + (+t.bonus > 0 ? '<small> 赠' + t.bonus + '</small>' : '') + '</button>').join('') + '</div></div>' +
      '<div class="row2"><div class="field"><label>充值金额 *</label><input type="number" id="rcAmt" min="0" step="0.01" placeholder="可输入任意金额"></div><div class="field"><label>赠送金额（自动）</label><input id="rcBonus" disabled value="¥0.00"></div></div>' +
      '<div class="field"><label>收款方式</label><div class="seg">' + ['现金', '聚合扫码', '微信转账', '支付宝'].map((x, i) => '<button data-pm="' + x + '"' + (i === 0 ? ' class="on"' : '') + '>' + x + '</button>').join('') + '</div></div>' +
      '<div id="rcPreview" style="font-size:12px;color:var(--dim);min-height:18px"></div></div>' +
      '<div class="modal-f"><button class="btn ghost" data-close>取消</button><button class="btn primary" id="rcOk">' + (card ? '确认充值' : '开户并充值') + '</button></div></div>');
    const amt = m.el.querySelector('#rcAmt');
    const curCard = () => { const ph = m.el.querySelector('#rcPhone').value.trim(); return ph ? SV.svFindCard(db(), ph) : null; };
    const info = () => {
      const el = m.el.querySelector('#rcInfo'), ph = m.el.querySelector('#rcPhone').value.trim(), c = curCard();
      if (!ph) el.innerHTML = '请输入手机号；未开户的手机号将在确认充值后自动开户';
      else if (!c) el.innerHTML = '该手机号尚未开户，确认充值后将自动开户';
      else el.innerHTML = '卡号 ' + esc(c.cardNo) + ' · 当前余额 <b style="color:var(--gold)">' + fmt(c.balance) + '</b> · ' + badge(c.status === 'active', SV.SV_STATUS[c.status] || c.status) + (c.status !== 'active' ? ' · 账户异常，不能充值' : '');
      m.el.querySelector('#rcOk').disabled = !!(c && c.status !== 'active');
    };
    const upd = () => {
      const a = SV.svRound(amt.value), t = SV.svTierFor(d, a), c = curCard();
      m.el.querySelector('#rcBonus').value = fmt(t ? t.bonus : 0);
      m.el.querySelector('#rcPreview').textContent = a > 0 ? '到账：充值 ' + fmt(a) + (t && t.bonus > 0 ? ' + 赠送 ' + fmt(t.bonus) : '') + (c ? '，充值后余额 ' + fmt(SV.svRound(c.balance + a + (t ? +t.bonus : 0))) : '') : '';
      m.el.querySelectorAll('[data-amt]').forEach(b => b.classList.toggle('on', +b.dataset.amt === a));
    };
    amt.oninput = upd;
    m.el.querySelector('#rcPhone').oninput = info;
    info();
    m.el.querySelectorAll('[data-amt]').forEach(b => b.onclick = () => { amt.value = b.dataset.amt; upd(); });
    m.el.querySelectorAll('[data-pm]').forEach(b => b.onclick = () => { payMethod = b.dataset.pm; m.el.querySelectorAll('[data-pm]').forEach(x => x.classList.toggle('on', x === b)); });
    m.el.querySelector('#rcOk').onclick = () => {
      const ph = m.el.querySelector('#rcPhone').value.trim();
      const a = SV.svRound(amt.value);
      if (!a) return toast('请输入充值金额或选择档位', 'warn');
      m.el.querySelector('#rcOk').disabled = true;
      run('sv.recharge', { phone: ph, name: m.el.querySelector('#rcName').value.trim(), amount: a, payMethod }).then(r => {
        m.close();
        toast('充值成功：到账 ' + fmt(r.log.amount) + (r.bonus > 0 ? ' + 赠 ' + fmt(r.bonus) : '') + '，余额 ' + fmt(r.card.balance) + (r.log.sms && r.log.sms.status === 'sent' ? ' · 短信已发送' : ''), 'ok');
        if (onDone) onDone(r);
      }).catch(e => { m.el.querySelector('#rcOk').disabled = false; toast(err(e), 'err'); });
    };
    upd();
  }

  /* ================= 退款回充（订单退款后调用） ================= */
  function afterRefund(o, amt) {
    const p = (o.payments || []).find(x => x.method === '储值卡');
    if (!p) return;
    run('sv.refund', { orderId: o.id, amount: amt }).then(r => toast('储值卡已回充 ' + fmt(r.log.amount) + '，余额 ' + fmt(r.card.balance) + ' · 短信已触发', 'ok')).catch(e => toast('储值卡回充失败：' + err(e), 'warn'));
  }

  /* ================= 管理页 ================= */
  function renderAdmin() {
    const d = db(); SV.svEnsure(d);
    const h = s => document.querySelector(s);
    const c = cfg();
    const cards = d.svCards || [], logs = (d.svLogs || []).slice().reverse();
    const balanceSum = cards.filter(x => x.status === 'active').reduce((s, x) => s + SV.svRound(x.balance), 0);
    const pendingSms = (d.svLogs || []).filter(l => l.sms && (l.sms.status === 'pending' || l.sms.status === 'failed')).length;
    h('#adDesc').textContent = '档位规则实时生效 · 账户总额 ' + fmt(balanceSum) + ' · ' + cards.length + ' 个账户 · 待发送通知 ' + pendingSms + ' 条';
    h('#adRight').innerHTML = (detail.cardId ? '<button class="btn sm" id="svBack">← 返回账户列表</button>' : '') + '<button class="btn sm" id="svRetrySms">重试通知</button><button class="btn sm" id="svExport">' + (detail.cardId ? '导出该卡明细' : (tab === 'stats' ? '导出统计' : '导出流水')) + '</button><button class="btn sm primary" id="svNewCard">开户 / 充值</button>';
    h('#adBody').innerHTML = '<div class="seg" style="margin-bottom:12px">' + [['stats', '储值统计'], ['tiers', '充值档位规则'], ['cards', '会员账户'], ['logs', '操作流水'], ['sms', '通知设置']].map(x => '<button data-svt="' + x[0] + '" class="' + (tab === x[0] && !detail.cardId ? 'on' : '') + '">' + x[1] + '</button>').join('') + '</div><div id="svTab"></div>';
    h('#adBody').querySelectorAll('[data-svt]').forEach(b => b.onclick = () => { detail.cardId = ''; tab = b.dataset.svt; window.Admin.refresh(); });
    h('#svNewCard').onclick = () => openRecharge('', () => window.Admin.refresh());
    h('#svRetrySms').onclick = () => run('sv.retrySms', {}).then(r => { toast('已触发重试：' + r.count + ' 条待发送通知', 'ok'); setTimeout(() => window.Admin.refresh(), 1500); }).catch(e => toast(err(e), 'err'));
    h('#svExport').onclick = () => { if (detail.cardId) { const r = cardLogsFiltered(); exportLogs(r.all, '储值卡明细-' + ((r.card || {}).cardNo || '')); } else if (tab === 'stats') exportStats(); else exportLogs(logs); };
    const back = h('#svBack'); if (back) back.onclick = closeDetail;
    const box = h('#svTab');
    if (detail.cardId) renderDetail(box, d);
    else if (tab === 'tiers') renderTiers(box, d);
    else if (tab === 'cards') renderCards(box, d, cards);
    else if (tab === 'logs') renderLogs(box, d, logs);
    else if (tab === 'stats') renderStats(box, d);
    else renderSms(box, d, c);
  }
  /* 打开指定 tab（供经营报表跳转到"储值统计"），可选时间范围预设 */
  function openStats(range) {
    tab = 'stats'; detail.cardId = '';
    if (range === 'today') { statsFilter.from = today(); statsFilter.to = today(); }
    else if (range === 'month') { statsFilter.from = monthStart(); statsFilter.to = today(); }
    else if (range === 'all') { statsFilter.from = ''; statsFilter.to = ''; }
    /* 首次打开管理端时 open() 已按默认 tab 渲染，这里再刷一次保证落到"储值统计" */
    window.Admin.refresh();
  }
  function openDetail(cardId, type) { detail.cardId = cardId; detail.from = ''; detail.to = ''; detail.type = type == null ? 'pay' : type; detail.page = 1; window.Admin.refresh(); }
  function closeDetail() { detail.cardId = ''; tab = 'cards'; window.Admin.refresh(); }
  function renderTiers(box, d) {
    const tiers = (d.svTiers || []).slice().sort((a, b) => (+a.amount) - (+b.amount));
    box.innerHTML = '<div class="card"><table class="tbl-admin"><thead><tr><th>充值满（元）</th><th>赠送（元）</th><th>到账（元）</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
      tiers.map(t => '<tr><td><b>' + (+t.amount).toFixed(2) + '</b></td><td style="color:var(--gold);font-weight:700">+' + (+t.bonus).toFixed(2) + '</td><td>' + (+t.amount + +t.bonus).toFixed(2) + '</td><td>' + badge(t.enabled !== false, t.enabled !== false ? '启用' : '停用') + '</td><td><button class="btn xs" data-e="' + t.id + '">编辑</button> <button class="btn xs" data-t="' + t.id + '">' + (t.enabled !== false ? '停用' : '启用') + '</button> <button class="btn xs danger" data-d="' + t.id + '">删除</button></td></tr>').join('') +
      '</tbody></table><div style="padding:10px 14px;border-top:1px solid var(--line)"><button class="btn sm primary" id="tierAdd">+ 新增档位</button><span style="margin-left:10px;font-size:12px;color:var(--dim)">规则：充值金额达到某档位即赠送该档金额（取满足条件的最高档），保存后立即生效</span></div></div>';
    const edit = t => {
      const isNew = !t;
      const f = window.POS.modal('<div class="modal">' + window.POS.mHead(isNew ? '新增充值档位' : '编辑充值档位', '例如：充值 200 元赠送 30 元') +
        '<div class="modal-b"><div class="row2"><div class="field"><label>充值满（元）*</label><input type="number" id="tAmt" min="1" step="0.01" value="' + (t ? t.amount : '') + '"></div><div class="field"><label>赠送（元）</label><input type="number" id="tBonus" min="0" step="0.01" value="' + (t ? t.bonus : 0) + '"></div></div><div class="field"><label>备注</label><input id="tNote" value="' + esc(t ? t.note : '') + '" placeholder="可选"></div></div>' +
        '<div class="modal-f"><button class="btn ghost" data-close>取消</button><button class="btn primary" id="tSave">保存并生效</button></div></div>');
      f.el.querySelector('#tSave').onclick = () => {
        const tier = { id: t ? t.id : undefined, amount: +f.el.querySelector('#tAmt').value || 0, bonus: +f.el.querySelector('#tBonus').value || 0, note: f.el.querySelector('#tNote').value.trim(), enabled: t ? t.enabled !== false : true };
        run('sv.tier.save', { tier }).then(r => { f.close(); toast('档位已保存并生效：充值 ' + r.tier.amount + ' 赠 ' + r.tier.bonus, 'ok'); }).catch(e => toast(err(e), 'err'));
      };
    };
    box.querySelector('#tierAdd').onclick = () => edit(null);
    box.querySelectorAll('[data-e]').forEach(b => b.onclick = () => edit(d.svTiers.find(x => x.id === b.dataset.e)));
    box.querySelectorAll('[data-t]').forEach(b => b.onclick = () => { const t = d.svTiers.find(x => x.id === b.dataset.t); run('sv.tier.save', { tier: Object.assign({}, t, { enabled: t.enabled === false }) }).then(() => toast(t.enabled === false ? '档位已启用' : '档位已停用', 'ok')).catch(e => toast(err(e), 'err')); });
    box.querySelectorAll('[data-d]').forEach(b => b.onclick = () => { if (!confirm('删除该档位规则？已有账户余额不受影响')) return; run('sv.tier.delete', { id: b.dataset.d }).then(() => toast('档位已删除', 'ok')).catch(e => toast(err(e), 'err')); });
    renderLevels(box, d);
  }
  /* 卡等级（储值卡类型）：按累计充值金额自动升级，报表按等级统计账户数 / 余额占比 */
  function renderLevels(box, d) {
    const types = d.settings.storedValue.types.slice().sort((a, b) => (+a.min || 0) - (+b.min || 0));
    const cnt = {}; (d.svCards || []).forEach(c => { cnt[c.typeId || 'none'] = (cnt[c.typeId || 'none'] || 0) + 1; });
    box.insertAdjacentHTML('beforeend', '<div class="card" style="margin-top:12px"><table class="tbl-admin"><thead><tr><th>卡等级（类型）</th><th>升级门槛：累计充值满（元）</th><th>当前账户数</th><th>操作</th></tr></thead><tbody>' +
      types.map(t => '<tr><td>' + badge(true, esc(t.name), LEVEL_CLS[Math.min(types.indexOf(t), LEVEL_CLS.length - 1)]) + '</td><td><b>' + (+t.min).toFixed(2) + '</b></td><td>' + (cnt[t.id] || 0) + ' 个</td><td><button class="btn xs" data-le="' + t.id + '">编辑</button>' + (+t.min > 0 ? ' <button class="btn xs danger" data-ld="' + t.id + '">删除</button>' : '') + '</td></tr>').join('') +
      '</tbody></table><div style="padding:10px 14px;border-top:1px solid var(--line);display:flex;gap:10px;align-items:center;flex-wrap:wrap"><button class="btn sm primary" id="levelAdd">+ 新增等级</button><span style="font-size:12px;color:var(--dim)">账户按累计充值金额自动归入达到门槛的最高等级；保存后立即重算所有账户等级，并实时反映在储值统计的等级占比中</span></div></div>');
    const edit = t => {
      const isNew = !t;
      const f = window.POS.modal('<div class="modal">' + window.POS.mHead(isNew ? '新增卡等级' : '编辑卡等级', '等级 = 储值卡类型，按累计充值金额自动升级') +
        '<div class="modal-b"><div class="row2"><div class="field"><label>等级名称 *</label><input id="lvName" maxlength="8" value="' + esc(t ? t.name : '') + '" placeholder="如：金卡"></div><div class="field"><label>累计充值满（元）*</label><input type="number" id="lvMin" min="0" step="1" value="' + (t ? +t.min : '') + '"></div></div><div class="note">门槛相同的等级不能重复；基础等级（门槛 0）不可删除</div></div>' +
        '<div class="modal-f"><button class="btn ghost" data-close>取消</button><button class="btn primary" id="lvSave">保存并重算等级</button></div></div>');
      f.el.querySelector('#lvSave').onclick = () => {
        const type = { id: t ? t.id : undefined, name: f.el.querySelector('#lvName').value.trim(), min: +f.el.querySelector('#lvMin').value || 0 };
        if (!type.name) return toast('请填写等级名称', 'warn');
        run('sv.type.save', { type }).then(r => { f.close(); toast('等级已保存' + (r.retyped ? '，' + r.retyped + ' 个账户等级已更新' : ''), 'ok'); }).catch(e => toast(err(e), 'err'));
      };
    };
    box.querySelector('#levelAdd').onclick = () => edit(null);
    box.querySelectorAll('[data-le]').forEach(b => b.onclick = () => edit(types.find(x => x.id === b.dataset.le)));
    box.querySelectorAll('[data-ld]').forEach(b => b.onclick = () => { if (!confirm('删除该等级？相关账户将按剩余门槛重新归级')) return; run('sv.type.delete', { id: b.dataset.ld }).then(r => toast('等级已删除' + (r.retyped ? '，' + r.retyped + ' 个账户已重新归级' : ''), 'ok')).catch(e => toast(err(e), 'err')); });
  }
  function renderCards(box, d, cards) {
    const q = cardQuery.trim();
    const list = cards.filter(c => !q || (c.phone || '').includes(q) || (c.name || '').includes(q) || (c.cardNo || '').includes(q)).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    box.innerHTML = '<div class="card"><div class="row2" style="margin-bottom:10px"><div class="field"><label>搜索（手机号 / 姓名 / 卡号）</label><input id="svQ" value="' + esc(q) + '" placeholder="输入关键字"></div><div class="field"><label>&nbsp;</label><div style="padding:9px 0;font-size:12px;color:var(--dim)">共 ' + list.length + ' 个账户</div></div></div>' +
      '<table class="tbl-admin"><thead><tr><th>卡号 / 等级</th><th>手机号</th><th>姓名</th><th>可用余额</th><th>累计充值 / 赠送</th><th>累计消费</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
      (list.length ? list.map(c => '<tr><td><a href="javascript:;" data-dt="' + c.id + '" style="font-weight:700">' + esc(c.cardNo) + '</a><div style="margin-top:3px">' + levelBadge(d, c.typeId) + '</div></td><td>' + esc(phoneMask(c.phone)) + '</td><td>' + esc(c.name || '-') + '</td><td style="color:var(--gold);font-weight:800">' + fmt(c.balance) + '</td><td>' + fmt(c.rechargeTotal) + ' / ' + fmt(c.bonusTotal) + '</td><td>' + fmt(c.consumeTotal) + '<div style="font-size:11px;color:var(--dim)">' + (c.consumeCount || 0) + ' 笔</div></td><td>' + badge(c.status === 'active', SV.SV_STATUS[c.status] || c.status, c.status === 'active' ? 'b-teal' : 'b-red') + '</td><td><button class="btn xs" data-dt="' + c.id + '">消费记录</button> <button class="btn xs" data-rc="' + c.id + '">充值</button> <button class="btn xs" data-adj="' + c.id + '">调整</button> <button class="btn xs" data-st="' + c.id + '">' + (c.status === 'active' ? '冻结' : '恢复') + '</button> <button class="btn xs" data-lg="' + c.id + '">流水</button></td></tr>').join('') : '<tr><td colspan="8" style="color:var(--dim);text-align:center;padding:20px">暂无账户，点击右上角「开户 / 充值」创建</td></tr>') +
      '</tbody></table></div>';
    box.querySelector('#svQ').oninput = e => { cardQuery = e.target.value; const pos = e.target.selectionStart; renderCards(box, d, cards); const i = box.querySelector('#svQ'); i.focus(); i.setSelectionRange(pos, pos); };
    box.querySelectorAll('[data-rc]').forEach(b => b.onclick = () => { const c = cards.find(x => x.id === b.dataset.rc); openRecharge(c.phone, () => window.Admin.refresh()); });
    box.querySelectorAll('[data-st]').forEach(b => b.onclick = () => toggleCard(cards.find(x => x.id === b.dataset.st)));
    box.querySelectorAll('[data-adj]').forEach(b => b.onclick = () => adjustCard(cards.find(x => x.id === b.dataset.adj)));
    box.querySelectorAll('[data-dt]').forEach(b => b.onclick = () => openDetail(b.dataset.dt, 'pay'));
    box.querySelectorAll('[data-lg]').forEach(b => b.onclick = () => openDetail(b.dataset.lg, ''));
  }
  function toggleCard(c) {
    if (!c) return;
    run('sv.updateCard', { cardId: c.id, patch: { status: c.status === 'active' ? 'frozen' : 'active' } }).then(() => toast(c.status === 'active' ? '账户已冻结，结账时不可使用' : '账户已恢复', 'ok')).catch(e => toast(err(e), 'err'));
  }
  function adjustCard(c) {
    if (!c) return;
    const amt = prompt('余额调整（正数增加 / 负数扣减），当前余额 ' + (+c.balance).toFixed(2), '0'); if (amt == null) return;
    const reason = prompt('调整原因（必填，记入日志）', '门店补偿') || ''; if (!reason.trim()) return toast('请填写调整原因', 'warn');
    run('sv.adjust', { phone: c.phone, amount: +amt, reason: reason.trim() }).then(r => toast('已调整，余额 ' + fmt(r.card.balance), 'ok')).catch(e => toast(err(e), 'err'));
  }
  function renderLogs(box, d, logs) {
    const f = logFilter;
    const list = logs.filter(l => (!f.type || l.type === f.type) && (!f.phone || (l.phone || '').includes(f.phone))).slice(0, 300);
    box.innerHTML = '<div class="card"><div class="row2" style="margin-bottom:10px"><div class="field"><label>手机号筛选</label><input id="lfPhone" value="' + esc(f.phone) + '" placeholder="手机号（可模糊）"></div><div class="field"><label>类型</label><select id="lfType"><option value="">全部</option>' + Object.keys(SV.SV_TYPE).map(k => '<option value="' + k + '"' + (f.type === k ? ' selected' : '') + '>' + SV.SV_TYPE[k] + '</option>').join('') + '</select></div></div>' +
      '<table class="tbl-admin"><thead><tr><th>时间</th><th>类型</th><th>手机号 / 姓名</th><th>门店</th><th>金额</th><th>赠送</th><th>余额</th><th>消费项目</th><th>关联订单</th><th>操作人 / 终端</th><th>短信</th><th>操作</th></tr></thead><tbody>' +
      (list.length ? list.map(l => '<tr><td style="font-size:11px">' + esc(l.time) + '</td><td>' + typeBadge(l) + '</td><td>' + esc(phoneMask(l.phone)) + '<div style="font-size:11px;color:var(--dim)">' + esc(l.name || '') + (l.reason ? ' · ' + esc(l.reason) : '') + '</div></td><td style="font-size:11px">' + esc(SV.svDecorate(d, l).storeName || '-') + '</td><td style="font-weight:700">' + (l.type === 'adjust' ? ((l.amount > 0 ? '+' : '') + fmt(l.amount)) : fmt(l.amount)) + '</td><td>' + (l.bonus > 0 ? '+' + fmt(l.bonus) : '-') + '</td><td>' + fmt(l.balanceAfter) + '</td><td style="font-size:11px;max-width:220px">' + esc(SV.svItemsText(SV.svDecorate(d, l).items) || '-') + '</td><td>' + esc(l.orderNo || '-') + '</td>' + '</td><td style="font-size:11px">' + esc(l.operator || '-') + '<div style="color:var(--dim)">' + esc(l.terminal || '') + ' ' + esc(l.client || '') + '</div></td><td>' + smsBadge(l.sms) + (l.sms && l.sms.error ? '<div style="font-size:11px;color:var(--red)">' + esc(l.sms.error) + '</div>' : '') + '</td><td>' + (l.phone && l.sms && l.sms.status !== 'skipped' ? '<button class="btn xs" data-rs="' + l.id + '">重发短信</button>' : '') + '</td></tr>').join('') : '<tr><td colspan="12" style="color:var(--dim);text-align:center;padding:20px">暂无流水</td></tr>') +
      '</tbody></table><div style="padding:8px 14px;font-size:12px;color:var(--dim)">短信内容示例：' + esc((list.find(l => l.sms && l.sms.content) || { sms: { content: '消费后在流水中显示' } }).sms.content) + '</div></div>';
    box.querySelector('#lfPhone').oninput = e => { f.phone = e.target.value.trim(); const pos = e.target.selectionStart; renderLogs(box, d, logs); const i = box.querySelector('#lfPhone'); i.focus(); i.setSelectionRange(pos, pos); };
    box.querySelector('#lfType').onchange = e => { f.type = e.target.value; renderLogs(box, d, logs); };
    box.querySelectorAll('[data-rs]').forEach(b => b.onclick = () => run('sv.resendSms', { logId: b.dataset.rs }).then(() => { toast('已加入发送队列', 'ok'); setTimeout(() => window.Admin.refresh(), 1500); }).catch(e => toast(err(e), 'err')));
  }
  /* 导出流水 CSV（含门店 / 消费项目 / 桌台 / 订单应收；旧流水由 svDecorate 从关联订单回填） */
  function exportLogs(logs, title) {
    const d = db();
    const head = ['时间', '类型', '卡号', '手机号', '姓名', '门店', '金额', '赠送', '变动后余额', '消费项目', '关联订单', '桌台', '订单应收', '操作人', '终端', '客户端', '原因', '短信状态', '短信发送时间', '短信错误'];
    const rows = logs.map(l => { const x = SV.svDecorate(d, l); return [x.time, SV.SV_TYPE[x.type] || x.type, x.cardNo, x.phone, x.name, x.storeName, x.amount, x.bonus, x.balanceAfter, SV.svItemsText(x.items), x.orderNo, x.tableName, x.type === 'pay' ? x.orderTotal : '', x.operator, x.terminal, x.client, x.reason, x.sms && x.sms.status, x.sms && x.sms.at, x.sms && x.sms.error]; });
    const csv = '\ufeff' + [head].concat(rows).map(r => r.map(csvCell).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = (title || '储值卡流水') + '-' + S.nowStr().slice(0, 10) + '.csv';
    document.body.appendChild(a); a.click(); a.remove();
    toast('已导出 ' + rows.length + ' 条流水', 'ok');
  }
  /* 导出储值统计 CSV：指标 + 等级占比 + 门店 + 每日明细（与页面同口径） */
  function exportStats() {
    const st = SV.svStats(db(), statsFilter);
    const blk = (title, head, rows) => [[title], head].concat(rows.length ? rows : [['暂无数据']], [[]]);
    const rows = [].concat(
      blk('储值卡统计 ' + rangeText(st.from, st.to) + (st.storeId ? ' · 门店 ' + st.storeId : ''), ['指标', '数值', '说明'], [
        ['账户数', st.cardCount, '正常 ' + st.activeCount + ' · 冻结 ' + st.frozenCount], ['储值卡总余额（当前快照）', num(st.balanceTotal), '冻结账户余额 ' + num(st.frozenBalance)],
        ['新增储值金额', num(st.rechargeAmount), '含赠送 ' + num(st.bonusAmount) + ' · ' + st.rechargeCount + ' 笔'], ['储值卡扣减金额', num(st.deductAmount), st.consumeCount + ' 笔 · 客单 ' + num(st.avgConsume)],
        ['退款回充', num(st.refundAmount), ''], ['余额调整', num(st.adjustAmount), st.adjustCount + ' 笔']]),
      blk('各类型储值卡占比', ['卡类型/等级', '升级门槛（累计充值）', '账户数', '账户占比%', '余额', '余额占比%', '区间充值', '区间扣减', '区间消费笔数'], st.byType.map(g => [g.typeName, num(g.min), g.cardCount, g.share, num(g.balance), g.balanceShare, num(g.recharge), num(g.deduct), g.count])),
      blk('门店维度', ['门店', '充值', '扣减', '消费笔数', '回充'], st.byStore.map(s => [s.storeName || s.storeId, num(s.recharge), num(s.deduct), s.count, num(s.refund)])),
      blk('每日明细', ['日期', '充值', '扣减', '消费笔数'], st.daily.map(x => [x.day, num(x.recharge), num(x.deduct), x.count])));
    const csv = '\ufeff' + rows.map(r => r.map(csvCell).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = '储值卡统计-' + (st.from || '全部') + '-' + S.nowStr().slice(0, 10) + '.csv';
    document.body.appendChild(a); a.click(); a.remove();
    toast('储值统计已导出', 'ok');
  }
  function renderSms(box, d, c) {
    const s = c.sms || {};
    const stats = (d.svLogs || []).reduce((m, l) => { const k = (l.sms && l.sms.status) || 'skipped'; m[k] = (m[k] || 0) + 1; return m; }, {});
    box.innerHTML = '<div class="card" style="padding:14px"><div class="form-grid">' +
      '<div class="field"><label>储值卡功能</label><select id="cEnabled"><option value="1"' + (c.enabled !== false ? ' selected' : '') + '>启用</option><option value="0"' + (c.enabled === false ? ' selected' : '') + '>停用（结账页隐藏入口，账户保留）</option></select></div>' +
      '<div class="field"><label>余额不足时</label><select id="cPartial"><option value="1"' + (c.allowPartial !== false ? ' selected' : '') + '>允许储值卡抵扣一部分，其余用其它方式</option><option value="0"' + (c.allowPartial === false ? ' selected' : '') + '>仅支持全额抵扣</option></select></div>' +
      '<div class="field"><label>消费短信通知</label><select id="cSms"><option value="1"' + (c.smsEnabled !== false ? ' selected' : '') + '>开启（抵扣/充值/回充后发送）</option><option value="0"' + (c.smsEnabled === false ? ' selected' : '') + '>关闭</option></select></div>' +
      '<div class="field"><label>短信网关</label><select id="cProv"><option value="mock"' + (s.provider !== 'aliyun' ? ' selected' : '') + '>模拟网关（仅记录，不真实发送）</option><option value="aliyun"' + (s.provider === 'aliyun' ? ' selected' : '') + '>阿里云短信</option></select></div>' +
      '<div class="field"><label>短信签名</label><input id="cSign" value="' + esc(s.signName || '') + '"></div>' +
      '<div class="field"><label>阿里云模板 Code</label><input id="cTpl" value="' + esc(s.templateCode || '') + '" placeholder="含 amount/balance/time 变量"></div>' +
      '<div class="field"><label>AccessKeyId</label><input id="cAk" value="' + esc(s.accessKeyId || '') + '"></div>' +
      '<div class="field"><label>AccessKeySecret</label><input id="cSk" type="password" value="' + esc(s.accessKeySecret || '') + '"></div>' +
      '<div class="field"><label>模拟网关失败率（0~1，测试重试用）</label><input id="cFail" type="number" step="0.1" min="0" max="1" value="' + (+s.mockFailRate || 0) + '"></div>' +
      '<div class="field"><label>自定义短信模板（可选）</label><input id="cText" value="' + esc(s.template || '') + '" placeholder="占位符 {store} {time} {amount} {balance} {bonus}"></div>' +
      '</div><div class="note" style="margin-top:10px">发送统计：已发送 ' + (stats.sent || 0) + ' · 待发送 ' + (stats.pending || 0) + ' · 失败 ' + (stats.failed || 0) + '。失败的通知每 30 秒按次数退避重试（最多 5 次），同一通知网关侧只发送一次。</div>' +
      '<div style="margin-top:12px"><button class="btn primary" id="cSave">保存设置</button></div></div>';
    box.querySelector('#cSave').onclick = () => {
      const dd = db(); SV.svEnsure(dd);
      const sv = dd.settings.storedValue;
      sv.enabled = box.querySelector('#cEnabled').value === '1';
      sv.allowPartial = box.querySelector('#cPartial').value === '1';
      sv.smsEnabled = box.querySelector('#cSms').value === '1';
      sv.sms = Object.assign(sv.sms || {}, { provider: box.querySelector('#cProv').value, signName: box.querySelector('#cSign').value.trim(), templateCode: box.querySelector('#cTpl').value.trim(), accessKeyId: box.querySelector('#cAk').value.trim(), accessKeySecret: box.querySelector('#cSk').value.trim(), mockFailRate: Math.max(0, Math.min(1, +box.querySelector('#cFail').value || 0)), template: box.querySelector('#cText').value.trim() });
      S.save();
      S.audit('修改储值卡设置', '短信网关 ' + sv.sms.provider + (sv.smsEnabled ? ' 通知开启' : ' 通知关闭'));
      window.Sync.schedulePush();
      toast('储值卡设置已保存，实时生效', 'ok');
    };
  }

  /* 单卡明细：cardId + 时间范围 + 类型筛选，按时间倒序（最新在前）并补全门店 / 消费项目；list 为当前页切片，all 为全部筛选结果（供导出） */
  function cardLogsFiltered() {
    const d = db();
    const card = (d.svCards || []).find(x => x.id === detail.cardId);
    if (!card) return { card: null, all: [], list: [], total: 0 };
    const inRange = t => { const day = String(t || '').slice(0, 10); return (!detail.from || day >= detail.from) && (!detail.to || day <= detail.to); };
    const all = (d.svLogs || []).filter(l => l.cardId === card.id && (!detail.type || l.type === detail.type) && inRange(l.time)).reverse().map(l => SV.svDecorate(d, l));
    const pages = Math.max(1, Math.ceil(all.length / detail.size));
    if (detail.page > pages) detail.page = pages;
    const start = (detail.page - 1) * detail.size;
    return { card, all, list: all.slice(start, start + detail.size), total: all.length };
  }
  /* 储值卡详情页：顶部实时余额 / 累计充值 / 累计消费（服务端广播 → Admin.refresh 重绘，无延迟）+ 专属消费明细（时间范围 / 类型 / 分页） */
  function renderDetail(box, d) {
    const r = cardLogsFiltered();
    if (!r.card) { detail.cardId = ''; tab = 'cards'; return window.Admin.refresh(); }
    const c = r.card;
    const sums = r.all.reduce((m, l) => { if (l.type === 'pay') m.pay += +l.amount || 0; if (l.type === 'recharge') m.rc += +l.amount || 0; return m; }, { pay: 0, rc: 0 });
    const quick = detail.from === today() && detail.to === today() ? 'today' : detail.from === daysAgo(6) && detail.to === today() ? '7' : detail.from === daysAgo(29) && detail.to === today() ? '30' : !detail.from && !detail.to ? 'all' : '';
    const ck = (dt) => esc(String(dt || '-').slice(0, 16));
    box.innerHTML =
      '<div class="card sv-detail-h"><div><div><b style="font-size:16px">' + esc(c.name || '未登记姓名') + '</b> <span style="color:var(--dim);font-size:12px">卡号 ' + esc(c.cardNo) + ' · ' + esc(phoneMask(c.phone)) + '</span></div>' +
      '<div style="margin-top:6px">' + levelBadge(d, c.typeId) + ' ' + badge(c.status === 'active', SV.SV_STATUS[c.status] || c.status, c.status === 'active' ? 'b-teal' : 'b-red') + '<span style="margin-left:10px;font-size:11px;color:var(--dim)">开户 ' + ck(c.createdAt) + ' · 最近充值 ' + ck(c.lastRechargeAt) + ' · 最近消费 ' + ck(c.lastConsumeAt) + '</span></div></div>' +
      '<div style="display:flex;gap:8px"><button class="btn sm primary" id="dtRc">充值</button><button class="btn sm" id="dtAdj">调整余额</button><button class="btn sm" id="dtSt">' + (c.status === 'active' ? '冻结' : '恢复') + '</button></div></div>' +
      '<div class="kpi-row">' +
      kpi('可用余额（实时）', fmt(c.balance), 'gold', c.status === 'active' ? '与服务端同步 · 可正常消费' : '账户' + (SV.SV_STATUS[c.status] || c.status) + '，不可消费') +
      kpi('累计充值', fmt(c.rechargeTotal), '', '含赠送 ' + fmt(c.bonusTotal) + ' · ' + (c.rechargeCount || 0) + ' 笔') +
      kpi('累计消费', fmt(c.consumeTotal), 'teal', (c.consumeCount || 0) + ' 笔 · 客单 ' + fmt((c.consumeCount || 0) ? c.consumeTotal / c.consumeCount : 0)) +
      kpi('筛选结果', r.total + ' 条', 'blue', '消费抵扣 ' + fmt(sums.pay) + ' · 充值 ' + fmt(sums.rc)) + '</div>' +
      '<div class="card"><div class="sv-filter"><div class="seg">' + [['today', '今天'], ['7', '近7天'], ['30', '近30天'], ['all', '全部']].map(x => '<button data-dr="' + x[0] + '" class="' + (quick === x[0] ? 'on' : '') + '">' + x[1] + '</button>').join('') + '</div>' +
      '<label>从 <input type="date" id="dlFrom" value="' + detail.from + '"></label><label>至 <input type="date" id="dlTo" value="' + detail.to + '"></label>' +
      '<label>类型 <select id="dlType">' + [['pay', '消费抵扣'], ['recharge', '充值'], ['refund', '退款回充'], ['adjust', '余额调整'], ['', '全部类型']].map(x => '<option value="' + x[0] + '"' + (detail.type === x[0] ? ' selected' : '') + '>' + x[1] + '</option>').join('') + '</select></label>' +
      '<label>每页 <select id="dlSize">' + [12, 24, 48].map(n => '<option value="' + n + '"' + (detail.size === n ? ' selected' : '') + '>' + n + '</option>').join('') + '</select></label>' +
      '<span style="font-size:11px;color:var(--dim)">' + esc(rangeText(detail.from, detail.to)) + ' · 按时间倒序</span></div>' +
      '<table class="tbl-admin"><thead><tr><th>消费时间</th><th>类型</th><th>消费门店</th><th>消费项目</th><th>订单 / 桌台</th><th>订单应收</th><th>金额</th><th>剩余余额</th><th>操作人</th><th>短信</th></tr></thead><tbody>' +
      (r.list.length ? r.list.map(l => '<tr><td style="font-size:11px;white-space:nowrap">' + esc(l.time) + '</td><td>' + typeBadge(l) + '</td><td>' + esc(l.storeName || '-') + '</td><td style="font-size:11px;max-width:260px">' + esc(SV.svItemsText(l.items) || '-') + (l.reason ? '<div style="color:var(--dim)">' + esc(l.reason) + '</div>' : '') + '</td><td style="font-size:11px">' + esc(l.orderNo || '-') + (l.tableName ? '<div style="color:var(--dim)">' + esc(l.tableName) + '</div>' : '') + '</td><td>' + (l.type === 'pay' ? fmt(l.orderTotal) : '-') + '</td><td style="font-weight:700">' + (l.type === 'adjust' ? ((l.amount > 0 ? '+' : '') + fmt(l.amount)) : fmt(l.amount)) + (l.bonus > 0 ? '<div style="font-size:11px;color:var(--gold)">+ 赠送 ' + fmt(l.bonus) + '</div>' : '') + '</td><td>' + fmt(l.balanceAfter) + '</td><td style="font-size:11px">' + esc(l.operator || '-') + '<div style="color:var(--dim)">' + esc(l.terminal || '') + '</div></td><td>' + smsBadge(l.sms) + '</td></tr>').join('') : '<tr><td colspan="10" style="color:var(--dim);text-align:center;padding:20px">' + esc(rangeText(detail.from, detail.to)) + ' 内没有' + (detail.type ? SV.SV_TYPE[detail.type] : '') + '记录</td></tr>') +
      '</tbody></table>' + pager(r.total, detail.page, detail.size, 'dlpg') + '</div>';
    box.querySelectorAll('[data-dr]').forEach(b => b.onclick = () => {
      const k = b.dataset.dr;
      detail.from = k === 'today' ? today() : k === '7' ? daysAgo(6) : k === '30' ? daysAgo(29) : '';
      detail.to = k === 'all' ? '' : today(); detail.page = 1; window.Admin.refresh();
    });
    const setRange = () => {
      detail.from = box.querySelector('#dlFrom').value; detail.to = box.querySelector('#dlTo').value;
      if (detail.from && detail.to && detail.from > detail.to) { const t = detail.from; detail.from = detail.to; detail.to = t; }
      detail.page = 1; window.Admin.refresh();
    };
    box.querySelector('#dlFrom').onchange = setRange;
    box.querySelector('#dlTo').onchange = setRange;
    box.querySelector('#dlType').onchange = e => { detail.type = e.target.value; detail.page = 1; window.Admin.refresh(); };
    box.querySelector('#dlSize').onchange = e => { detail.size = +e.target.value || 12; detail.page = 1; window.Admin.refresh(); };
    bindPager(box, 'dlpg', detail.page, p => { detail.page = p; window.Admin.refresh(); });
    box.querySelector('#dtRc').onclick = () => openRecharge(c.phone, () => window.Admin.refresh());
    box.querySelector('#dtAdj').onclick = () => adjustCard(c);
    box.querySelector('#dtSt').onclick = () => toggleCard(c);
  }
  /* 储值统计：总余额（当前时点快照）+ 区间内新增储值 / 扣减 / 消费笔数 + 各类型占比 + 门店 + 每日明细。
     页面数值由本地已同步的账户与流水按统一口径（svStats）计算，与流水完全一致；「数据校验」则由服务端在权威库上执行
     报表 ≡ 流水 ≡ 账户 的全量对账，发现不一致可一键按流水修复 */
  function renderStats(box, d) {
    const st = SV.svStats(d, statsFilter), f = statsFilter, v = verifyResult;
    const preset = f.from === today() && f.to === today() ? 'today' : f.from === daysAgo(6) && f.to === today() ? '7' : f.from === daysAgo(29) && f.to === today() ? '30' : f.from === monthStart() && f.to === today() ? 'month' : (!f.from && !f.to) ? 'all' : '';
    const maxCount = Math.max(1, ...st.byType.map(g => g.cardCount));
    const days = st.daily.length > 62 ? st.daily.slice(-62) : st.daily;
    const maxDay = Math.max(1, ...days.map(x => Math.max(x.recharge, x.deduct)));
    const vBtn = v ? (v.ok ? ' teal' : ' danger') : '';
    box.innerHTML =
      '<div class="card" style="padding:12px"><div class="sv-filter"><div class="seg">' + [['today', '今天'], ['7', '近7天'], ['30', '近30天'], ['month', '本月'], ['all', '全部']].map(x => '<button data-sr="' + x[0] + '" class="' + (preset === x[0] ? 'on' : '') + '">' + x[1] + '</button>').join('') + '</div>' +
      '<label>从 <input type="date" id="stFrom" value="' + f.from + '"></label><label>至 <input type="date" id="stTo" value="' + f.to + '"></label>' +
      '<label>门店 <select id="stStore">' + (st.stores.length > 1 ? '<option value=""' + (f.storeId ? '' : ' selected') + '>全部门店</option>' : '') + st.stores.map(s => '<option value="' + esc(s.storeId) + '"' + (f.storeId === s.storeId ? ' selected' : '') + '>' + esc(s.storeName || s.storeId) + '</option>').join('') + '</select></label>' +
      '<button class="btn sm' + vBtn + '" id="stVerify">数据校验</button><span style="font-size:11px;color:var(--dim)">' + esc(rangeText(f.from, f.to)) + ' · ' + (f.storeId ? esc((st.storeName || f.storeId)) : (st.stores.length > 1 ? '全部门店' : esc(st.stores[0] ? st.stores[0].storeName : ''))) + '</span></div></div>' +
      '<div class="kpi-row">' +
      kpi('储值卡总余额', fmt(st.balanceTotal), 'gold', st.cardCount + ' 个账户 · 正常 ' + st.activeCount + (st.frozenCount ? ' · 冻结 ' + fmt(st.frozenBalance) : '') + ' · 当前时点快照') +
      kpi('新增储值金额', fmt(st.rechargeAmount), '', '含赠送 ' + fmt(st.bonusAmount) + ' · ' + st.rechargeCount + ' 笔') +
      kpi('储值卡扣减金额', fmt(st.deductAmount), 'teal', st.consumeCount + ' 笔 · 客单 ' + fmt(st.avgConsume)) +
      kpi('回充 / 调整', fmt(st.refundAmount), 'blue', '退款回充 · 调整 ' + fmt(st.adjustAmount) + '（' + st.adjustCount + ' 笔）') + '</div>' +
      '<div class="cfg-grid"><div class="card"><h4>各类型储值卡占比 <small style="color:var(--dim);font-weight:400">按累计充值自动升级的卡等级</small></h4>' +
      '<table class="tbl-admin"><thead><tr><th>卡类型 / 等级</th><th>升级门槛</th><th>账户数</th><th>账户占比</th><th>余额</th><th>余额占比</th><th>区间充值</th><th>区间消费</th></tr></thead><tbody>' +
      (st.byType.length ? st.byType.map(g => '<tr><td>' + levelBadge(d, g.typeId) + '</td><td style="font-size:11px">累计充值满 ' + num(g.min) + '</td><td>' + g.cardCount + '</td><td><div class="rank-row" style="border:0;padding:0;background:none"><span class="rbar"><i style="width:' + Math.round(g.cardCount / maxCount * 100) + '%"></i></span><span class="rv">' + g.share + '%</span></div></td><td>' + fmt(g.balance) + '</td><td>' + g.balanceShare + '%</td><td>' + fmt(g.recharge) + '</td><td>' + fmt(g.deduct) + ' <span style="color:var(--dim);font-size:11px">' + g.count + ' 笔</span></td></tr>').join('') : '<tr><td colspan="8" style="color:var(--dim);text-align:center;padding:16px">暂无账户</td></tr>') +
      '</tbody></table></div>' +
      '<div class="card"><h4>门店维度 <small style="color:var(--dim);font-weight:400">充值 / 扣减 / 笔数按流水发生门店统计</small></h4>' +
      '<table class="tbl-admin"><thead><tr><th>门店</th><th>充值</th><th>扣减</th><th>消费笔数</th><th>回充</th></tr></thead><tbody>' +
      (st.byStore.length ? st.byStore.map(s => '<tr><td>' + esc(s.storeName || s.storeId) + '</td><td>' + fmt(s.recharge) + '</td><td>' + fmt(s.deduct) + '</td><td>' + s.count + '</td><td>' + fmt(s.refund) + '</td></tr>').join('') : '<tr><td colspan="5" style="color:var(--dim);text-align:center;padding:16px">该范围内没有流水</td></tr>') +
      '</tbody></table></div></div>' +
      '<div class="card"><h4>每日明细 <small style="color:var(--dim);font-weight:400">' + (st.daily.length > 62 ? '范围较长，仅显示最近 62 天（导出含全部）' : '按自然日汇总') + '</small></h4>' +
      '<table class="tbl-admin"><thead><tr><th>日期</th><th>充值</th><th>扣减</th><th>消费笔数</th><th></th></tr></thead><tbody>' +
      (days.length ? days.slice().reverse().map(x => '<tr><td>' + esc(x.day) + '</td><td>' + fmt(x.recharge) + '</td><td>' + fmt(x.deduct) + '</td><td>' + x.count + '</td><td style="width:30%"><div class="rank-row" style="border:0;padding:0;background:none"><span class="rbar"><i style="width:' + Math.round(Math.max(x.recharge, x.deduct) / maxDay * 100) + '%"></i></span></div></td></tr>').join('') : '<tr><td colspan="5" style="color:var(--dim);text-align:center;padding:16px">该范围内没有流水</td></tr>') +
      '</tbody></table></div>' +
      '<div class="card"><h4>数据校验 <small style="color:var(--dim);font-weight:400">服务端权威库 · 报表 ≡ 流水 ≡ 账户</small></h4>' +
      (v ? (v.ok ? '<div class="note" style="border-color:var(--teal);color:var(--teal)">✓ 校验通过：' + v.cards + ' 个账户 · ' + v.logs + ' 条流水，余额 / 累计充值 / 累计赠送 / 累计消费 / 消费笔数均与流水一致，报表合计与流水合计一致（' + esc(v.checkedAt) + '）</div>'
        : '<div class="note" style="border-color:var(--red);color:var(--red)">✗ 发现 ' + v.issues.length + ' 项异常：以下账户字段与流水不符（此类账户的余额变动已被事务校验阻断，修复后恢复）</div><table class="tbl-admin"><thead><tr><th>卡号</th><th>手机号</th><th>异常项</th><th>操作</th></tr></thead><tbody>' + v.issues.map(i => '<tr><td>' + esc(i.cardNo || (i.logId ? '（孤儿流水）' : '（汇总）')) + '</td><td>' + esc(phoneMask(i.phone)) + '</td><td style="font-size:11px;color:var(--red)">' + esc(i.msg) + '</td><td>' + (i.cardId ? '<button class="btn xs" data-rp="' + esc(i.cardId) + '">按流水修复</button>' : '-') + '</td></tr>').join('') + '</tbody></table>')
        + (v.warnings && v.warnings.length ? '<div class="note" style="border-color:var(--gold);color:var(--gold)">提示 ' + v.warnings.length + ' 条：' + v.warnings.map(w => esc(w.cardNo || '') + ' ' + esc(w.msg)).join('；') + '</div>' : '')
        : '<div class="note">点击「数据校验」由服务端逐卡对账（余额 / 累计充值 / 累计赠送 / 累计消费 / 消费笔数 = 流水合计）并核对报表合计 ≡ 流水合计；发现不一致可一键按流水修复账户。每次充值 / 消费 / 回充 / 调整均已在事务内自校验，不通过则整体回滚。</div>') + '</div>';
    const apply = (patch) => { Object.assign(statsFilter, patch); verifyResult = null; window.Admin.refresh(); };
    box.querySelectorAll('[data-sr]').forEach(b => b.onclick = () => {
      const k = b.dataset.sr;
      apply({ from: k === 'today' ? today() : k === '7' ? daysAgo(6) : k === '30' ? daysAgo(29) : k === 'month' ? monthStart() : '', to: k === 'all' ? '' : today() });
    });
    const setRange = () => { const a = box.querySelector('#stFrom').value, b = box.querySelector('#stTo').value; apply({ from: a && b && a > b ? b : a, to: a && b && a > b ? a : b }); };
    box.querySelector('#stFrom').onchange = setRange;
    box.querySelector('#stTo').onchange = setRange;
    box.querySelector('#stStore').onchange = e => apply({ storeId: e.target.value });
    const doVerify = () => run('sv.verify').then(r => { verifyResult = r; window.Admin.refresh(); toast(r.ok ? '数据校验通过：账户与流水一致' : '发现 ' + r.issues.length + ' 项异常，请查看下方列表', r.ok ? 'ok' : 'warn'); }).catch(e => toast(err(e), 'err'));
    box.querySelector('#stVerify').onclick = doVerify;
    box.querySelectorAll('[data-rp]').forEach(b => b.onclick = () => {
      if (!confirm('将按该账户的流水合计重算余额与累计字段（覆盖当前值），是否继续？')) return;
      run('sv.repair', { cardId: b.dataset.rp }).then(r => { toast('已修复：余额 ' + fmt(r.card.balance) + ' · 累计消费 ' + fmt(r.card.consumeTotal), 'ok'); return doVerify(); }).catch(e => toast(err(e), 'err'));
    });
  }
  window.SvUI = { renderAdmin, checkoutPanel, checkoutSubmit, openRecharge, afterRefund, openStats, openDetail };
})();
