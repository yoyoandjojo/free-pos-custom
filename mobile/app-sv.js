/* 手机版储值卡：结账抽屉中的储值卡抵扣面板 + 「更多 → 储值卡」查询 / 开户 / 充值
   依赖 app.js 暴露的 window.MV；所有余额变动均走 Sync.op('sv.*')，由服务端原子执行并广播，本文件不直接改余额 */
(function () {
  'use strict';
  const MV = window.MV, S = window.Store, Ops = window.SharedOps, Sync = window.Sync;
  const esc = MV.esc, fmt = MV.fmt, db = MV.db, me = MV.me, toast = MV.toast, $ = MV.$, $$ = MV.$$;
  const ST = Ops.SV_STATUS;
  const mask = p => p ? String(p).replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2') : '-';
  const PM = ['现金', '聚合扫码', '微信转账', '支付宝'];

  /* ================= 结账：储值卡面板（渲染到支付抽屉 #pyExtra） ================= */
  MV.svExtra = function (ex, ctx) {
    const sv = ctx.sv = ctx.sv || { phone: '', card: null, amount: 0, otherMethod: '现金', error: '' };
    ex.innerHTML = '<div class="m-group"><label>会员手机号（绑定储值卡）</label><div style="display:flex;gap:8px"><input id="svPhone" maxlength="11" inputmode="numeric" placeholder="11 位手机号" value="' + esc(sv.phone) + '" style="flex:1"><button class="m-btn sm" id="svGo" type="button">查询</button><button class="m-btn sm ghost" id="svRc" type="button">充值</button></div></div><div id="svInfo"></div><div id="svForm"></div>';
    const info = $('#svInfo', ex), form = $('#svForm', ex);
    const render = () => {
      if (!sv.phone) { info.innerHTML = ''; form.innerHTML = ''; return; }
      if (!sv.card) { info.innerHTML = '<div class="m-note" style="color:var(--red);border-color:var(--red)">✗ ' + esc(sv.error) + '</div>'; form.innerHTML = ''; return; }
      const c = sv.card, allowPartial = (db().settings.storedValue || {}).allowPartial !== false;
      info.innerHTML = '<div class="m-card" style="margin:10px 0;padding:12px"><div class="m-kv"><span>持卡人</span><b>' + esc(c.name || '未登记') + ' · ' + esc(c.cardNo) + ' · ' + esc(mask(c.phone)) + '</b></div><div class="m-kv"><span>账户状态</span><b style="color:' + (c.status === 'active' ? 'var(--teal)' : 'var(--red)') + '">' + esc(ST[c.status] || c.status) + '</b></div><div class="m-kv" style="border-bottom:0"><span>可用余额</span><b style="color:var(--gold);font-size:18px">' + fmt(c.balance) + '</b></div></div>';
      form.innerHTML = '<div class="m-group"><label>本次抵扣金额（最多 ' + fmt(Math.min(ctx.final, c.balance)) + '）</label><input type="number" id="svAmt" step="0.01" min="0" value="' + (sv.amount || 0) + '"></div><div id="svOther"></div><div class="m-note">抵扣与结单由服务端同一事务完成；结算成功后短信通知尾号 ' + esc(c.phone.slice(-4)) + '</div>';
      const amt = $('#svAmt', form);
      const upd = () => {
        sv.amount = Math.max(0, Math.min(ctx.final, +amt.value || 0));
        const rm = Ops.svRound(ctx.final - sv.amount);
        $('#svOther', form).innerHTML = (allowPartial && rm > 0) ? '<div class="m-group"><label>剩余 ' + fmt(rm) + ' 用其它方式收取</label><div class="m-opts">' + ['现金', '聚合扫码'].map(m => '<button type="button" data-om="' + m + '" class="' + (sv.otherMethod === m ? 'on' : '') + '">' + m + '</button>').join('') + '</div></div>' : '';
        $$('[data-om]', form).forEach(b => b.onclick = () => { sv.otherMethod = b.dataset.om; upd(); });
      };
      amt.oninput = upd; upd();
    };
    const lookup = () => {
      sv.phone = $('#svPhone', ex).value.trim();
      const r = Ops.svLookup(db(), sv.phone);      // 前端预校验（本地库已同步），服务端结算时再次原子校验
      sv.card = r.card || null; sv.error = r.error || '';
      if (sv.card) sv.amount = Math.min(ctx.final, Ops.svRound(sv.card.balance));
      render();
    };
    $('#svGo', ex).onclick = lookup;
    $('#svPhone', ex).onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); lookup(); } };
    $('#svRc', ex).onclick = () => MV.openSv($('#svPhone', ex).value.trim(), lookup);
    if (sv.phone) lookup();
  };

  /* ================= 结账确认：服务端原子扣款 + 结单 ================= */
  MV.svSubmit = async function (ctx, o, hooks) {
    const sv = ctx.sv || {};
    if (!sv.card) return toast(sv.error || '请先查询储值卡', 'warn');
    if (!(sv.amount > 0)) return toast('请填写抵扣金额', 'warn');
    if (sv.amount > sv.card.balance) return toast('抵扣金额超过可用余额 ' + fmt(sv.card.balance), 'err');
    const remain = Ops.svRound(ctx.final - sv.amount);
    const others = remain > 0 ? [{ method: sv.otherMethod || '现金', amount: remain }] : [];
    const extra = { discount: +(MV.gross(o) * ctx.discPct).toFixed(2), discountPct: ctx.discPct, coupon: ctx.coupon || 0 };
    const s = me();
    const r = await Sync.op('sv.pay', Object.assign({ orderId: o.id, phone: sv.phone, amount: sv.amount, others, extra, cashier: s.name, payTerminal: 'mobile' })).catch(e => ({ error: e.message }));
    if (!r || r.error) return toast((r && r.error) || '储值卡结算失败', 'err');
    toast('储值卡抵扣 ' + fmt(sv.amount) + ' 成功，余额 ' + fmt(r.card.balance) + ' · 短信已触发', 'ok');
    hooks.done(r);
  };

  /* ================= 更多 → 储值卡：查询 / 开户 / 充值 ================= */
  MV.openSv = function (phone, onDone) {
    MV.openSheet(el => {
      const d = db(); Ops.svEnsure(d);
      const tiers = (d.svTiers || []).slice().sort((a, b) => (+a.amount) - (+b.amount)).filter(t => t.enabled !== false);
      let payMethod = PM[0];
      el.innerHTML = '<div class="m-sheet-h"><h3>储值卡 <small>查询 / 开户 / 充值</small></h3><button class="m-link" id="svClose">关闭</button></div>' +
        '<div class="m-group"><label>手机号</label><div style="display:flex;gap:8px"><input id="svP" maxlength="11" inputmode="numeric" placeholder="11 位手机号" value="' + esc(phone || '') + '" style="flex:1"><button class="m-btn sm" id="svQ" type="button">查询</button></div></div><div id="svRes"></div>';
      const res = $('#svRes', el);
      const show = () => {
        const ph = $('#svP', el).value.trim();
        const c = ph ? Ops.svFindCard(db(), ph) : null;
        const keep = $('#svA', res) ? $('#svA', res).value : '';
        if (!ph) { res.innerHTML = ''; return; }
        const dl = (ph && c) ? (d.svLogs || []).filter(l => l.cardId === c.id && l.type === 'pay').slice(-5).reverse().map(l => Ops.svDecorate(d, l)) : [];
        /* 账户头部：余额 / 累计充值 / 累计消费均直接取自已同步的账户字段（服务端广播后 onChange 重绘，实时无延迟） */
        const cardHtml = c ? '<div class="m-card"><div class="m-kv"><span>持卡人</span><b>' + esc(c.name || '-') + ' · ' + esc(c.cardNo) + ' · ' + esc(Ops.svTypeName(d, c.typeId)) + '</b></div><div class="m-kv"><span>状态</span><b style="color:' + (c.status === 'active' ? 'var(--teal)' : 'var(--red)') + '">' + esc(ST[c.status] || c.status) + '</b></div>' +
          '<div class="m-row3" style="margin:10px 0 0;padding:8px 4px;background:var(--panel2);border-radius:10px;text-align:center"><div><small style="color:var(--dim)">累计充值</small><div style="font-weight:700">' + fmt(c.rechargeTotal) + '</div><small style="color:var(--dim)">' + (c.rechargeCount || 0) + ' 笔 · 赠 ' + fmt(c.bonusTotal) + '</small></div><div><small style="color:var(--dim)">累计消费</small><div style="font-weight:700">' + fmt(c.consumeTotal) + '</div><small style="color:var(--dim)">' + (c.consumeCount || 0) + ' 笔</small></div><div><small style="color:var(--dim)">可用余额（实时）</small><div style="font-weight:800;color:var(--gold);font-size:18px">' + fmt(c.balance) + '</div><small style="color:var(--dim)">' + (c.lastConsumeAt ? '最近消费 ' + esc(String(c.lastConsumeAt).slice(5, 16)) : '暂无消费') + '</small></div></div>' +
          (dl.length ? '<div class="m-section" style="margin-top:10px">最近消费记录<button class="m-link" id="svAll" style="font-size:12px;padding:0 4px">查看全部 ›</button></div><div class="m-items" style="margin:0">' + dl.map(l => '<div class="m-item"><div class="m-iinfo"><b>' + esc(Ops.svItemsText(l.items) || '消费抵扣') + '</b><small>' + esc(l.time) + ' · ' + esc(l.storeName || '') + (l.tableName ? ' · ' + esc(l.tableName) : '') + '</small></div><div class="m-iprice" style="color:var(--ink)"><b>-' + fmt(l.amount) + '</b><small style="display:block;color:var(--dim)">余 ' + fmt(l.balanceAfter) + '</small></div></div>').join('') + '</div>' : '') + '</div>' : '';
        const canRc = !c || c.status === 'active';
        res.innerHTML = cardHtml + (canRc
          ? (c ? '' : '<div class="m-note">该手机号未绑定储值卡，充值后将自动开户</div>') +
            '<div class="m-group"><label>充值档位（赠送按档位自动计算）</label><div class="m-opts" id="svTiers">' + tiers.map(t => '<button type="button" data-a="' + t.amount + '">' + t.amount + '元' + (+t.bonus > 0 ? ' 赠' + t.bonus : '') + '</button>').join('') + '</div></div>' +
            '<div class="m-row2"><div class="m-group"><label>充值金额</label><input type="number" id="svA" step="0.01" min="0"></div><div class="m-group"><label>赠送金额</label><input disabled id="svB" value="' + fmt(0) + '"></div></div>' +
            (c ? '' : '<div class="m-group"><label>持卡人姓名（可选）</label><input id="svN" placeholder="可选"></div>') +
            '<div class="m-group"><label>收款方式</label><div class="m-opts" id="svPm">' + PM.map((x, i) => '<button type="button" data-pm="' + x + '" class="' + (x === payMethod ? 'on' : '') + '">' + x + '</button>').join('') + '</div></div>' +
            '<button class="m-btn primary big" id="svRcGo">' + (c ? '确认充值' : '开户并充值') + '</button><div class="m-note" id="svPrev"></div>'
          : '<div class="m-note" style="color:var(--red);border-color:var(--red)">账户「' + esc(ST[c.status] || c.status) + '」，不能充值或消费，请联系店长在管理后台恢复</div>');
        const allBtn = $('#svAll', res); if (allBtn) allBtn.onclick = () => MV.openSvLogs(c.id);
        if (!canRc) return;
        const a = $('#svA', res);
        const upd = () => {
          const amt = Ops.svRound(a.value), t = Ops.svTierFor(db(), amt);
          $('#svB', res).value = fmt(t ? t.bonus : 0);
          $('#svPrev', res).textContent = amt > 0 ? '到账：充值 ' + fmt(amt) + (t && t.bonus > 0 ? ' + 赠送 ' + fmt(t.bonus) : '') + (c ? '，充值后余额 ' + fmt(Ops.svRound(c.balance + amt + (t ? +t.bonus : 0))) : '') : '';
          $$('#svTiers button', res).forEach(b => b.classList.toggle('on', +b.dataset.a === amt));
        };
        a.oninput = upd;
        $$('#svTiers button', res).forEach(b => b.onclick = () => { a.value = b.dataset.a; upd(); });
        $$('#svPm button', res).forEach(b => b.onclick = () => { payMethod = b.dataset.pm; $$('#svPm button', res).forEach(x => x.classList.toggle('on', x === b)); });
        $('#svRcGo', res).onclick = async () => {
          const amt = Ops.svRound(a.value);
          if (!amt) return toast('请输入充值金额或选择档位', 'warn');
          $('#svRcGo', res).disabled = true;
          const s = me();
          const r = await Sync.op('sv.recharge', Object.assign({ phone: ph, amount: amt, name: c ? c.name : ($('#svN', res).value || '').trim(), payMethod }, { user: s.name, role: s.role, terminal: Sync.terminalName(), client: 'mobile' })).catch(e => ({ error: e.message }));
          if (!r || r.error) { $('#svRcGo', res).disabled = false; return toast((r && r.error) || '充值失败', 'err'); }
          toast('充值成功：到账 ' + fmt(r.log.amount) + (r.bonus > 0 ? ' + 赠 ' + fmt(r.bonus) : '') + '，余额 ' + fmt(r.card.balance), 'ok');
          show(); if (onDone) onDone(r);
        };
        upd();
        if (keep && $('#svA', res)) { a.value = keep; upd(); }   /* 远程变更触发重绘时保留正在输入的金额 */
      };
      $('#svQ', el).onclick = show;
      $('#svP', el).onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); show(); } };
      $('#svClose', el).onclick = () => MV.closeSheet();
      /* 远程变更（其它终端充值 / 消费 / 冻结）→ 服务端广播 → 本地库更新 → 重绘弹层，余额 / 累计 / 明细实时同步；弹层关闭后自动取消监听 */
      const onChange = () => { if (el.isConnected) show(); else S.off('change', onChange); };
      S.on('change', onChange);
      show();
    });
  };

  /* ================= 储值卡消费记录（手机端）：时间范围 + 类型 + 分页，明细补全门店 / 消费项目 / 剩余余额；随服务端广播实时刷新 ================= */
  MV.openSvLogs = function (cardId) {
    MV.openSheet(el => {
      const dstr = n => { const x = n ? new Date(Date.now() - n * 864e5) : new Date(); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
      const st = { from: '', to: '', type: 'pay', page: 1, size: 10 };
      el.innerHTML = '<div class="m-sheet-h"><h3>消费记录 <small id="lgSub"></small></h3><button class="m-link" id="lgClose">关闭</button></div><div class="m-opts" id="lgQuick"></div>' +
        '<div class="m-row2" style="margin-top:8px"><div class="m-group"><label>开始日期</label><input type="date" id="lgFrom"></div><div class="m-group"><label>结束日期</label><input type="date" id="lgTo"></div></div><div class="m-opts" id="lgType"></div><div id="lgSum" class="m-note"></div><div id="lgList"></div><div class="m-foot" id="lgPg"></div>';
      const list = $('#lgList', el), sum = $('#lgSum', el), pg = $('#lgPg', el), sub = $('#lgSub', el);
      const draw = () => {
        const d = db(); Ops.svEnsure(d);
        const c = (d.svCards || []).find(x => x.id === cardId);
        if (!c) { list.innerHTML = '<div class="m-note">账户不存在</div>'; return; }
        const inRange = t => { const day = String(t || '').slice(0, 10); return (!st.from || day >= st.from) && (!st.to || day <= st.to); };
        const all = (d.svLogs || []).filter(l => l.cardId === c.id && (!st.type || l.type === st.type) && inRange(l.time)).reverse();
        const pages = Math.max(1, Math.ceil(all.length / st.size)); if (st.page > pages) st.page = pages;
        const rows = all.slice((st.page - 1) * st.size, st.page * st.size).map(l => Ops.svDecorate(d, l));
        const tot = all.filter(l => l.type === 'pay').reduce((s, l) => s + (+l.amount || 0), 0);
        const quick = st.from === dstr(0) && st.to === dstr(0) ? 'today' : st.from === dstr(6) && st.to === dstr(0) ? '7' : st.from === dstr(29) && st.to === dstr(0) ? '30' : !st.from && !st.to ? '' : 'x';
        sub.textContent = c.cardNo + ' · 余额 ' + fmt(c.balance);
        $('#lgFrom', el).value = st.from; $('#lgTo', el).value = st.to;
        $('#lgQuick', el).innerHTML = [['', '全部'], ['today', '今天'], ['7', '近7天'], ['30', '近30天']].map(x => '<button type="button" data-q="' + x[0] + '" class="' + (quick === x[0] ? 'on' : '') + '">' + x[1] + '</button>').join('');
        $('#lgType', el).innerHTML = [['pay', '消费'], ['recharge', '充值'], ['refund', '回充'], ['', '全部类型']].map(x => '<button type="button" data-t="' + x[0] + '" class="' + (st.type === x[0] ? 'on' : '') + '">' + x[1] + '</button>').join('');
        sum.innerHTML = '范围 ' + (st.from || st.to ? (st.from || '…') + ' ~ ' + (st.to || '…') : '全部时间') + ' · 共 ' + all.length + ' 条 · 消费合计 <b>' + fmt(tot) + '</b>';
        list.innerHTML = rows.length ? '<div class="m-items" style="margin:0">' + rows.map(l => '<div class="m-item"><div class="m-iinfo"><b>' + esc(Ops.svItemsText(l.items) || (Ops.SV_TYPE[l.type] || l.type)) + '</b><small>' + esc(l.time) + ' · ' + esc(l.storeName || '-') + (l.tableName ? ' · ' + esc(l.tableName) : '') + (l.orderNo ? ' · ' + esc(l.orderNo) : '') + '</small></div><div class="m-iprice" style="color:var(--ink)"><b>' + (l.type === 'pay' || l.type === 'adjust' && l.amount < 0 ? '-' : '+') + fmt(l.amount) + '</b><small style="display:block;color:var(--dim)">余 ' + fmt(l.balanceAfter) + '</small></div></div>').join('') + '</div>' : '<div class="m-note">该范围内没有记录</div>';
        pg.innerHTML = '<span style="flex:1;font-size:12px;color:var(--dim)">第 ' + st.page + ' / ' + pages + ' 页 · 每页 ' + st.size + ' 条</span><button class="m-btn sm ghost" id="lgPrev" style="width:auto;min-height:36px"' + (st.page <= 1 ? ' disabled' : '') + '>上一页</button><button class="m-btn sm ghost" id="lgNext" style="width:auto;min-height:36px"' + (st.page >= pages ? ' disabled' : '') + '>下一页</button>';
        $$('#lgQuick button', el).forEach(b => b.onclick = () => { const q = b.dataset.q; st.from = q === 'today' ? dstr(0) : q === '7' ? dstr(6) : q === '30' ? dstr(29) : ''; st.to = q ? dstr(0) : ''; st.page = 1; draw(); });
        $$('#lgType button', el).forEach(b => b.onclick = () => { st.type = b.dataset.t; st.page = 1; draw(); });
        $('#lgFrom', el).onchange = e => { st.from = e.target.value; st.page = 1; draw(); };
        $('#lgTo', el).onchange = e => { st.to = e.target.value; st.page = 1; draw(); };
        $('#lgPrev', el).onclick = () => { st.page--; draw(); };
        $('#lgNext', el).onclick = () => { st.page++; draw(); };
      };
      $('#lgClose', el).onclick = () => MV.closeSheet();
      const onChange = () => { if (el.isConnected) draw(); else S.off('change', onChange); };
      S.on('change', onChange);
      draw();
    });
  };
})();
