/* 免费收银系统自配版 · 收银端 */
(function () {
  const S = window.Store;
  const $ = sel => document.querySelector(sel);
  const $$ = sel => Array.from(document.querySelectorAll(sel));
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const state = { area: null, tableId: null, cat: null, search: '', pin: '', shift: null };
  let scanBuffer = '';
  let checkoutCtx = null;

  /* ================= 工具 ================= */
  function toast(msg, type) {
    const el = document.createElement('div');
    el.className = 'toast ' + (type || '');
    el.textContent = msg;
    $('#toastRoot').appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transition = '.3s'; }, 2200);
    setTimeout(() => el.remove(), 2600);
  }

  function modal(html, opts) {
    const mask = document.createElement('div');
    mask.className = 'modal-mask';
    mask.innerHTML = html;
    document.getElementById('modalRoot').appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener('click', e => { if (e.target === mask) close(); });
    const x = mask.querySelector('.x'); if (x) x.onclick = close;
    const api = { el: mask, close };
    mask.querySelectorAll('[data-close]').forEach(b => b.onclick = close);
    return api;
  }
  function mHead(title, sub) { return '<div class="modal-h"><span>' + title + '</span>' + (sub ? '<small style="color:var(--dim);font-size:11px;font-weight:normal">' + sub + '</small>' : '') + '<span class="x">×</span></div>'; }

  function db() { return S.get(); }

  /* ================= 登录 ================= */
  function initLogin() {
    const pad = $('#pinPad');
    pad.innerHTML = '';
    [1, 2, 3, 4, 5, 6, 7, 8, 9].forEach(n => { const b = document.createElement('button'); b.textContent = n; b.dataset.pin = n; pad.appendChild(b); });
    const z = document.createElement('button'); z.textContent = '0'; z.dataset.pin = '0'; pad.appendChild(z);
    const ok = document.createElement('button'); ok.textContent = '登录'; ok.className = 'ok'; ok.dataset.pin = 'OK'; pad.appendChild(ok);

    pad.addEventListener('click', e => { const b = e.target.closest('button'); if (b) pressPin(b.dataset.pin); });
    $$('.login-foot button').forEach(b => b.onclick = () => pressPin(b.dataset.pin));
    document.addEventListener('keydown', e => {
      if (!$('#loginView').classList.contains('hidden')) {
        if (/^[0-9]$/.test(e.key)) pressPin(e.key);
        else if (e.key === 'Enter') pressPin('OK');
        else if (e.key === 'Backspace') pressPin('B');
      }
    });
    $('#loginStoreName').textContent = db().settings.storeName || '未配置门店';
    $('#loginNet').className = 'dot ' + (S.isOffline() ? 'off' : 'on');
    $('#loginNet').textContent = S.isOffline() ? '离线模式' : '在线';
    if (window.desktop) window.desktop.info().then(i => { $('#loginVer').textContent = '桌面版 v' + i.version + ' · 门店同步服务 ' + (i.syncUrl || '启动中…') + ' · Electron ' + i.electron; });
    /* 同步层就绪后：显示服务地址与在线终端；服务端下发数据后刷新登录页门店名 */
    window.Sync.on('status', () => renderSyncPill($('#loginNet')));
    window.Sync.on('remote', () => { if ($('#loginView') && !$('#loginView').classList.contains('hidden')) $('#loginStoreName').textContent = db().settings.storeName || '未配置门店'; });
  }

  /* 同步状态胶囊：桌面/浏览器统一显示 模式 · 版本号 · 在线终端数 */
  function renderSyncPill(el) {
    if (!el || !window.Sync) return;
    const s = window.Sync.status();
    if (s.mode === 'server') {
      el.className = 'dot-pill ' + (s.connected ? 'on' : 'bad');
      el.innerHTML = '<i class="dot ' + (s.connected ? 'on' : 'off') + '"></i>同步服务 ' + (s.connected ? '已连接' : '重连中') + ' · 版本 r' + s.rev + ' · 在线终端 ' + s.clients + (s.offline ? ' · 离线暂存 ' + (s.pendingPush ? 1 : 0) : '');
      el.title = s.url + '\n' + s.terminal;
    } else {
      el.className = 'dot-pill ' + (S.isOffline() ? 'bad' : '');
      el.innerHTML = '<i class="dot ' + (S.isOffline() ? 'off' : 'on') + '"></i>' + (S.isOffline() ? '离线模式' : '单机模式（本机数据）');
    }
  }

  function pressPin(k) {
    if (k === 'C') state.pin = '';
    else if (k === 'B') state.pin = state.pin.slice(0, -1);
    else if (k === 'OK') {
      const r = S.login(state.pin);
      if (r.error) { toast(r.error, 'err'); state.pin = ''; renderPin(); return; }
      enterApp(); return;
    } else if (state.pin.length < 6) state.pin += k;
    renderPin();
  }
  function renderPin() {
    $$('#pinDisplay i').forEach((i, idx) => i.className = idx < state.pin.length ? 'f' : '');
  }

  function enterApp() {
    $('#loginView').classList.add('hidden');
    $('#appView').classList.remove('hidden');
    renderTopbar(); renderAreas(); renderTables(); renderMenu(); renderOrder();
    if (!db().settings.wizardDone) setTimeout(() => window.Admin.openWizard(), 300);
  }

  /* ================= 顶栏 ================= */
  function renderTopbar() {
    const d = db();
    $('#tbStoreName').textContent = d.settings.storeName;
    const sh = d.currentShift;
    $('#tbShift').textContent = sh ? '班次 ' + sh.start.slice(11) : '班次 -';
    $('#tbCashier').textContent = d.session ? d.session.name + '·' + ({ manager: '店长', cashier: '收银员', waiter: '服务员' }[d.session.role] || '') : '-';
    const off = S.isOffline();
    $('#netPill').className = 'net-pill ' + (off ? 'bad' : '');
    $('#netPill').innerHTML = '<i class="dot ' + (off ? 'off' : 'on') + '"></i>' + (off ? '离线模式' : '在线');
    const pending = d.queue.filter(q => q.state === 'pending' || q.state === 'syncing').length;
    const sp = $('#syncPill');
    if (window.Sync && window.Sync.status().mode === 'server') {
      const s = window.Sync.status();
      sp.className = 'net-pill ' + (s.connected ? '' : 'bad');
      sp.innerHTML = '<i class="dot ' + (s.connected ? 'on' : 'off') + '"></i>' + (s.connected ? '实时同步 r' + s.rev : '同步重连中') + ' · 终端 ' + s.clients + (s.latency ? ' · ' + s.latency + 'ms' : '');
      sp.title = s.url;
    } else {
      sp.className = 'net-pill ' + (pending ? 'warn' : '');
      sp.textContent = '待同步 ' + pending;
    }
    $('#cntHold').textContent = d.holds.length;
    $('#cntReserve').textContent = d.reservations.filter(r => r.status === 'booked').length;
    $('#cntQueue').textContent = (d.tickets || []).filter(t => t.status === 'waiting').length;
  }

  /* ================= 区域与桌台 ================= */
  function renderAreas() {
    const d = db();
    if (!state.area || (state.area !== 'all' && !d.areas.find(a => a.id === state.area))) state.area = d.areas[0].id;
    const box = $('#areaTabs');
    box.innerHTML = '';
    d.areas.forEach(a => {
      const b = document.createElement('button');
      b.textContent = a.name;
      b.className = a.id === state.area ? 'on' : '';
      b.onclick = () => { state.area = a.id; renderAreas(); renderTables(); };
      box.appendChild(b);
    });
    const all = document.createElement('button');
    all.textContent = '全部';
    all.className = state.area === 'all' ? 'on' : '';
    all.onclick = () => { state.area = 'all'; renderAreas(); renderTables(); };
    box.appendChild(all);
  }

  function renderTables() {
    const d = db();
    const grid = $('#tableGrid');
    grid.innerHTML = '';
    const list = d.tables.filter(t => state.area === 'all' || t.area === state.area);
    list.forEach(t => {
      const o = t.orderId ? d.orders.find(x => x.id === t.orderId) : null;
      const el = document.createElement('div');
      el.className = 'tbl-card st-' + t.status + (t.id === state.tableId ? ' sel' : '');
      let sub = t.seats + '座';
      if (o) sub += ' · ' + o.guests + '位 · ' + S.fmt(S.orderTotal(o));
      const flag = { dining: o && o.source === 'scan' ? '📱' : '🍽️', reserved: '📌', clearing: '🧹' }[t.status] || '';
      /* 今日预定时间段标注：所有终端实时一致 */
      const bks = S.bookingsForTable(t.id);
      const nowHm = S.timeStr().slice(0, 5);
      const next = bks.find(b => b.end > nowHm) || bks[0];
      const resLine = next ? '<div class="tres"><span class="badge b-gold">预订 ' + esc(next.start + '-' + next.end) + '</span>' + esc(next.name) + ' · ' + next.guests + '位' + (bks.length > 1 ? ' <small>+' + (bks.length - 1) + '</small>' : '') + '</div>' : '';
      el.className += (next ? ' has-res' : '');
      el.innerHTML = '<div class="tflag">' + flag + '</div><div class="tname">' + esc(t.name) + '</div><div class="tsub">' + esc(sub) + '</div>' + resLine;
      if (next) el.title = bks.map(b => b.start + '-' + b.end + ' ' + b.name + ' ' + b.guests + '位 ' + (b.phone || '')).join('\n');
      el.onclick = () => selectTable(t.id);
      el.ondblclick = () => { if (t.status === 'idle') { S.openTable(t.id); selectTable(t.id); toast('已开台 ' + t.name, 'ok'); } };
      grid.appendChild(el);
    });
    if (!list.length) grid.innerHTML = '<div class="list-empty">该区域暂无桌台</div>';
  }

  function selectTable(id) {
    state.tableId = id;
    renderTables(); renderOrder();
  }

  /* ================= 订单面板 ================= */
  function currentOrder() { return state.tableId ? S.getOrder(state.tableId) : null; }

  function renderOrder() {
    const o = currentOrder();
    const head = $('#orderHead'), body = $('#orderItems');
    if (!o) {
      head.innerHTML = '<div class="oh-empty">请选择桌台，或点击「开台」开始新订单</div>';
      body.innerHTML = '<div class="order-empty"><div class="big">🍽️</div><div>选择左侧桌台开始点餐</div></div>';
    } else {
      const t = db().tables.find(x => x.id === o.tableId);
      head.innerHTML = '<div><div class="oh-title">' + esc(t ? t.name : o.no) + ' <small>' + esc(o.no) + ' · ' + esc(o.openTime) + '</small></div>' +
        '<div class="tb-sub">' + o.guests + ' 位 · ' + (o.syncState === 'pending' ? '<span style="color:var(--gold)">待同步</span>' : '已同步') + (o.kotPrinted ? ' · 已下单' : ' · 未下单') +
        (o.source === 'scan' ? ' · <span class="badge b-teal">📱 顾客扫码下单</span>' : '') + (o.source === 'mobile' ? ' · <span class="badge b-blue">📱 手机端</span>' : '') +
        (o.note ? ' · <span style="color:var(--gold)">整单备注：' + esc(o.note) + '</span>' : '') + '</div></div>' +
        '<div class="oh-right"><button class="btn ghost sm" id="ohGuests">人数 ' + o.guests + '</button></div>';
      const gb = head.querySelector('#ohGuests');
      if (gb) gb.onclick = () => editGuests(o);
      body.innerHTML = o.items.length ? o.items.map(i => itemRow(i, o)).join('') : '<div class="order-empty"><div class="big">📝</div><div>点击右侧菜品开始点餐</div></div>';
      bindItemEvents(o);
    }
    const total = o ? S.orderTotal(o) : 0, qty = o ? S.orderQty(o) : 0;
    $('#sumQty').textContent = qty;
    $('#sumDiscount').textContent = S.fmt(((o && o.discount) || 0) + ((o && o.coupon) || 0));
    $('#sumTotal').textContent = S.fmt(total);
    ['#btnAddMore', '#btnKot', '#btnCheckout'].forEach(s => $(s).disabled = !o);
    ['#btnTransfer', '#btnClearTable', '#btnHoldCurrent'].forEach(s => $(s).disabled = !o || !o.items.length);
    renderTopbar();
  }

  function itemRow(i, o) {
    const tags = [];
    if (i.spec) tags.push('<span class="tag">' + esc(i.spec) + '</span>');
    if (i.method) tags.push('<span class="tag warn">' + esc(i.method) + '</span>');
    if (i.taboo) tags.push('<span class="tag">' + esc(i.taboo) + '</span>');
    if (i.note) tags.push('<span class="tag">' + esc(i.note) + '</span>');
    if (i.returned) tags.push('<span class="tag ret">退' + i.returned + '</span>');
    const left = Math.max(0, i.qty - (i.returned || 0));
    return '<div class="oi' + (left === 0 ? ' returned' : '') + '" data-uid="' + i.uid + '">' +
      '<div><div class="nm">' + esc(i.name) + '</div><div class="tags">' + tags.join('') + '</div></div>' +
      '<div class="price">' + S.fmt(i.price) + ' × ' + left + '<br><b style="color:var(--gold)">' + S.fmt(i.price * left) + '</b></div>' +
      '<div class="ctrl"><button data-act="minus">−</button><span>' + i.qty + '</span><button data-act="plus">+</button><button class="del" data-act="del">退</button></div>' +
      '</div>';
  }

  function bindItemEvents(o) {
    $('#orderItems').querySelectorAll('.oi').forEach(row => {
      const uid = row.dataset.uid;
      const item = o.items.find(x => x.uid === uid);
      row.querySelectorAll('button').forEach(b => b.onclick = () => {
        const act = b.dataset.act;
        if (act === 'plus') { item.qty++; S.save(); renderOrder(); renderTables(); }
        else if (act === 'minus') {
          if (item.qty > 1) { item.qty--; S.save(); renderOrder(); renderTables(); }
          else askReturn(o, item);
        } else if (act === 'del') askReturn(o, item);
      });
    });
  }

  function askReturn(o, item) {
    const reasons = ['客人取消', '沽清/售罄', '出品问题', '点错菜', '其他'];
    const m = modal(mHead('退菜原因', esc(item.name)) +
      '<div class="modal-b"><div class="seg" style="flex-direction:column">' + reasons.map((r, i) => '<button data-r="' + r + '" style="text-align:left">' + (i + 1) + '. ' + r + '</button>').join('') + '</div>' +
      (o.kotPrinted ? '<div class="note" style="margin-top:12px;font-size:12px;color:var(--gold)">⚠ 该订单已打印后厨单，退菜将同步通知后厨并留痕</div>' : '') + '</div>');
    m.el.querySelectorAll('[data-r]').forEach(b => b.onclick = () => {
      item.returned = item.qty; item.returnReason = b.dataset.r;
      S.audit('退菜', o.no + ' ' + item.name + ' ×' + item.qty + '（' + b.dataset.r + '）');
      S.save(); m.close(); renderOrder(); renderTables(); toast('已退菜：' + item.name, 'warn');
    });
  }

  function editGuests(o) {
    const m = modal(mHead('修改用餐人数', esc(o.no)) +
      '<div class="modal-b"><div class="row3">' + [1, 2, 3, 4, 5, 6, 8, 10, 12].map(n => '<button class="btn ' + (o.guests === n ? 'primary' : 'ghost') + '" data-g="' + n + '">' + n + ' 位</button>').join('') + '</div>' +
      '<div class="field" style="margin-top:12px"><label>自定义人数</label><input type="number" id="gInput" value="' + o.guests + '" min="1"></div></div>' +
      '<div class="modal-f"><button class="btn primary" id="gOk">确定</button></div>');
    m.el.querySelectorAll('[data-g]').forEach(b => b.onclick = () => { o.guests = +b.dataset.g; S.save(); m.close(); renderOrder(); renderTables(); });
    m.el.querySelector('#gOk').onclick = () => { o.guests = Math.max(1, +m.el.querySelector('#gInput').value || 1); S.save(); m.close(); renderOrder(); renderTables(); };
  }

  /* ================= 菜单 ================= */
  function renderMenu() {
    const d = db();
    const cats = d.cats;
    if (!state.cat) state.cat = cats[0].id;
    const tabs = $('#catTabs');
    tabs.innerHTML = '';
    cats.forEach(c => { const b = document.createElement('button'); b.textContent = c.icon + ' ' + c.name; b.className = c.id === state.cat ? 'on' : ''; b.onclick = () => { state.cat = c.id; renderMenu(); }; tabs.appendChild(b); });

    const kw = state.search.trim().toLowerCase();
    let list = d.dishes.filter(x => x.cat === state.cat);
    if (kw) list = d.dishes.filter(x => (x.name + x.py + x.id).toLowerCase().includes(kw));
    const grid = $('#dishGrid');
    grid.innerHTML = '';
    list.forEach(dish => {
      const sold = dish.stock !== undefined && dish.stock <= 0;
      const el = document.createElement('div');
      el.className = 'dish-card' + (sold ? ' soldout' : '');
      el.innerHTML = '<div class="dicon" style="background:' + (dish.color || '#1b2a45') + '22;border:1px solid ' + (dish.color || '#2a3b5c') + '55">' + dish.icon + '</div>' +
        '<div class="dnm">' + esc(dish.name) + '</div><div class="dpr">' + S.fmt(dish.price) + '<small>/' + esc(dish.unit || '份') + '</small></div>' +
        (dish.stock < 20 && !sold ? '<div class="dpt">剩' + dish.stock + '</div>' : '') + (sold ? '<div class="dpt">沽清</div>' : '');
      el.onclick = () => { if (sold) return toast('该菜品已沽清', 'err'); openSpec(dish); };
      grid.appendChild(el);
    });
    if (!list.length) grid.innerHTML = '<div class="list-empty">未找到菜品</div>';
  }

  function openSpec(dish) {
    const o = currentOrder();
    if (!o) return toast('请先选择桌台或开台', 'warn');
    const spec = dish.specs && dish.specs[0] ? dish.specs[0] : { name: '规格', opts: ['标准'] };
    const sel = { spec: spec.opts[0], method: '', taboo: '', note: '', qty: 1 };
    const specPrice = opt => { const m = /([+-]\d+)/.exec(opt); return m ? dish.price + (+m[1]) : (opt.includes('×') ? dish.price * parseInt((/×(\d+)/.exec(opt) || [0, 1])[1]) : dish.price); };
    const body = '<div class="spec-dish"><div class="dicon" style="background:' + (dish.color || '#1b2a45') + '22;border:1px solid ' + (dish.color || '#2a3b5c') + '55">' + dish.icon + '</div><div><b>' + esc(dish.name) + '</b><div style="font-size:11px;color:var(--dim);margin-top:2px">' + esc(dish.dept) + ' · ' + esc(dish.desc || '') + '</div></div><div class="sp" id="spPrice">' + S.fmt(dish.price) + '</div></div>' +
      '<div class="field"><label>' + esc(spec.name) + '</label><div class="seg" id="segSpec">' + spec.opts.map((op, i) => '<button data-v="' + esc(op) + '" class="' + (i === 0 ? 'on' : '') + '">' + esc(op) + '</button>').join('') + '</div></div>' +
      (dish.methods && dish.methods.length ? '<div class="field"><label>做法</label><div class="seg teal" id="segMethod"><button data-v="" class="on">默认</button>' + dish.methods.map(mth => '<button data-v="' + esc(mth) + '">' + esc(mth) + '</button>').join('') + '</div></div>' : '') +
      (dish.taboos && dish.taboos.length ? '<div class="field"><label>忌口</label><div class="seg teal" id="segTaboo"><button data-v="" class="on">无</button>' + dish.taboos.map(tb => '<button data-v="' + esc(tb) + '">' + esc(tb) + '</button>').join('') + '</div></div>' : '') +
      '<div class="field"><label>备注</label><input id="specNote" placeholder="如：先上、宝宝份、生日面"></div>' +
      '<div class="field" style="margin-bottom:0"><label>数量</label><div style="display:flex;gap:10px;align-items:center"><button class="btn ghost" id="qMinus">−</button><b id="qVal" style="font-size:20px;min-width:30px;text-align:center">1</b><button class="btn ghost" id="qPlus">+</button></div></div>';
    const m = modal(mHead('选择规格 / 做法', esc(dish.name)) + '<div class="modal-b">' + body + '</div>' +
      '<div class="modal-f"><span class="left" style="color:var(--dim);font-size:12px" id="specTip">' + esc(o.no) + '</span><button class="btn ghost" data-close>取消</button><button class="btn primary" id="specOk">加入订单</button></div>');
    const priceOf = () => sel.method ? specPrice(sel.spec) : specPrice(sel.spec);
    const upd = () => { m.el.querySelector('#spPrice').textContent = S.fmt(specPrice(sel.spec)); m.el.querySelector('#qVal').textContent = sel.qty; };
    m.el.querySelector('#segSpec').querySelectorAll('button').forEach(b => b.onclick = () => { m.el.querySelector('#segSpec').querySelectorAll('button').forEach(x => x.classList.remove('on')); b.classList.add('on'); sel.spec = b.dataset.v; upd(); });
    const sm = m.el.querySelector('#segMethod'); if (sm) sm.querySelectorAll('button').forEach(b => b.onclick = () => { sm.querySelectorAll('button').forEach(x => x.classList.remove('on')); b.classList.add('on'); sel.method = b.dataset.v; });
    const st = m.el.querySelector('#segTaboo'); if (st) st.querySelectorAll('button').forEach(b => b.onclick = () => { st.querySelectorAll('button').forEach(x => x.classList.remove('on')); b.classList.add('on'); sel.taboo = b.dataset.v; });
    m.el.querySelector('#qMinus').onclick = () => { sel.qty = Math.max(1, sel.qty - 1); upd(); };
    m.el.querySelector('#qPlus').onclick = () => { sel.qty++; upd(); };
    m.el.querySelector('#specOk').onclick = () => {
      sel.note = m.el.querySelector('#specNote').value.trim();
      o.items.push({ uid: S.uid('i'), dishId: dish.id, name: dish.name, qty: sel.qty, spec: sel.spec, method: sel.method, taboo: sel.taboo, note: sel.note, price: specPrice(sel.spec), returned: 0, addedAt: Date.now(), newLine: o.kotPrinted });
      if (dish.stock !== undefined && dish.stock < 900) dish.stock = Math.max(0, dish.stock - sel.qty);
      S.save(); m.close(); renderOrder(); renderMenu(); renderTables();
      toast('已加入：' + dish.name + (sel.spec ? '（' + sel.spec + '）' : ''), 'ok');
    };
  }

  /* ================= 结账 ================= */
  function openCheckout(o) {
    if (!o.items.length) return toast('订单为空，无法结账', 'err');
    const total = S.orderTotal(o);
    checkoutCtx = { order: o, method: 'scan', cashIn: '', scanCode: '', discPct: 0, coupon: o.coupon || 0, mixedCash: 0 };
    const m = modal(mHead('结账', esc(o.no) + ' · ' + o.guests + ' 位') +
      '<div class="modal-b">' +
      '<div class="row2"><div class="field"><label>整单折扣（%）</label><input type="number" id="ckDisc" value="100" min="0" max="100"></div><div class="field"><label>优惠券 / 抹零（元）</label><input type="number" id="ckCoupon" value="' + (o.coupon || 0) + '" min="0"></div></div>' +
      '<div class="checkout-total"><div><div class="lb">应收金额</div><div class="amt" id="ckTotal">' + S.fmt(total) + '</div></div><div style="text-align:right;font-size:11px;color:var(--dim)">菜品 ' + S.orderQty(o) + ' 份<br>原价 <span id="ckOrig">' + S.fmt(gross(o)) + '</span></div></div>' +
      '<div class="pay-methods" id="payMethods">' +
      '<div class="pm on" data-m="scan"><div class="pi">📱</div><div class="pt">聚合扫码</div></div>' +
      '<div class="pm" data-m="cash"><div class="pi">💵</div><div class="pt">现金</div></div>' +
      '<div class="pm" data-m="mixed"><div class="pi">🔀</div><div class="pt">混合支付</div></div>' +
      ((db().settings.storedValue || {}).enabled === false ? '' : '<div class="pm" data-m="stored"><div class="pi">💳</div><div class="pt">储值卡</div></div>') +
      '<div class="pm" data-m="credit"><div class="pi">📒</div><div class="pt">挂账</div></div></div>' +
      '<div id="payArea"></div>' +
      '<div class="note" style="font-size:11px;margin:10px 0 0;background:rgba(77,141,255,.08);border-color:var(--blue);color:var(--dim)">通道：' + esc(db().settings.payChannel.provider) + ' ' + esc(db().settings.payChannel.merchantNo) + ' · 主备自动切换 · ' + (S.isOffline() ? '<b style="color:var(--red)">当前离线，扫码支付不可用，可现金/挂账并稍后补单</b>' : '在线') + '</div>' +
      '</div><div class="modal-f"><button class="btn ghost" data-close>取消</button><button class="btn primary" id="ckPay">确认收款</button></div>');

    const off = S.isOffline();
    if (off) { m.el.querySelectorAll('.pm').forEach(p => { if (p.dataset.m !== 'cash' && p.dataset.m !== 'credit') p.classList.add('disabled'); }); checkoutCtx.method = 'cash'; m.el.querySelectorAll('.pm').forEach(p => p.classList.toggle('on', p.dataset.m === 'cash')); }

    const recalc = () => {
      const disc = Math.max(0, Math.min(100, +m.el.querySelector('#ckDisc').value || 100)) / 100;
      const coupon = Math.max(0, +m.el.querySelector('#ckCoupon').value || 0);
      checkoutCtx.discPct = disc; checkoutCtx.coupon = coupon;
      const t = Math.max(0, gross(o) * disc - coupon);
      checkoutCtx.final = Math.round(t * 100) / 100;
      m.el.querySelector('#ckTotal').textContent = S.fmt(checkoutCtx.final);
      m.el.querySelector('#ckOrig').textContent = S.fmt(gross(o));
      renderPayArea();
    };
    m.el.querySelector('#ckDisc').oninput = recalc;
    m.el.querySelector('#ckCoupon').oninput = recalc;

    function renderPayArea() {
      const area = m.el.querySelector('#payArea');
      const ctx = checkoutCtx;
      if (ctx.method === 'scan') {
        area.innerHTML = '<div class="field" style="margin:10px 0 0"><label>付款码（扫码枪扫入或手输，回车确认）</label><div class="pay-scan-box"><input id="scanInput" placeholder="聚焦后用扫码枪扫描顾客付款码" autocomplete="off"><button class="btn sm" id="btnMockScan">模拟扫码</button></div>' +
          '<div style="font-size:11px;color:var(--dim)">微信 / 支付宝 / 云闪付 · 单笔限额 ¥50,000</div></div>';
        const inp = area.querySelector('#scanInput');
        inp.focus();
        inp.onkeydown = e => { if (e.key === 'Enter') doScanPay(inp.value.trim()); };
        area.querySelector('#btnMockScan').onclick = () => { const code = '13' + String(Math.random()).slice(2, 16) + String(Math.random()).slice(2, 6); inp.value = code; doScanPay(code); };
      } else if (ctx.method === 'cash') {
        area.innerHTML = '<div class="row2" style="margin-top:10px"><div class="field"><label>收款金额</label><input type="number" id="cashIn" value="' + ctx.final + '" step="0.01"></div><div class="field"><label>&nbsp;</label><div style="padding:9px 0;font-size:18px;font-weight:800;color:var(--teal)" id="changeBox">找零 ' + S.fmt(0) + '</div></div></div>' +
          '<div class="seg" style="margin-top:4px">' + [ctx.final, 100, 200, 500].map((v, i) => '<button data-cash="' + v + '">' + (i === 0 ? 'exact' : S.fmt(v)) + '</button>').join('') + '</div>';
        const ci = area.querySelector('#cashIn');
        const upd = () => { const c = (+ci.value || 0) - ctx.final; area.querySelector('#changeBox').textContent = c >= 0 ? '找零 ' + S.fmt(c) : '还差 ' + S.fmt(-c); area.querySelector('#changeBox').style.color = c >= 0 ? 'var(--teal)' : 'var(--red)'; };
        ci.oninput = upd; upd();
        area.querySelectorAll('[data-cash]').forEach(b => b.onclick = () => { ci.value = b.dataset.cash; upd(); });
      } else if (ctx.method === 'mixed') {
        area.innerHTML = '<div class="row2" style="margin-top:10px"><div class="field"><label>现金部分</label><input type="number" id="mixCash" value="0" min="0"></div><div class="field"><label>扫码部分（自动）</label><input id="mixScan" disabled value="' + S.fmt(ctx.final) + '"></div></div><div class="field"><label>扫码付款码</label><div class="pay-scan-box"><input id="scanInput" placeholder="扫描付款码"><button class="btn sm" id="btnMockScan">模拟扫码</button></div></div>';
        const mc = area.querySelector('#mixCash');
        const upd = () => { const c = Math.min(ctx.final, Math.max(0, +mc.value || 0)); area.querySelector('#mixScan').value = S.fmt(ctx.final - c); };
        mc.oninput = upd;
        const inp = area.querySelector('#scanInput');
        inp.onkeydown = e => { if (e.key === 'Enter') doMixedPay(inp.value.trim()); };
        area.querySelector('#btnMockScan').onclick = () => { doMixedPay('13' + String(Math.random()).slice(2, 16)); };
      } else if (ctx.method === 'stored') {
        SvUI.checkoutPanel(area, ctx);   // 储值卡：手机号查询 → 校验余额 → 抵扣（服务端原子结单）
      } else {
        area.innerHTML = '<div class="field" style="margin-top:10px"><label>挂账客户 / 事由（需店长权限）</label><input id="creditNote" placeholder="如：老客户王总，月底结"></div><div class="note" style="font-size:11px;background:rgba(255,107,107,.08);border-color:var(--red);color:var(--dim)">挂账将记录应收，' + (db().session.role === 'manager' ? '当前为店长，可直接确认' : '需店长 PIN 授权') + '</div>';
      }
    }

    function doScanPay(code) {
      if (!code || code.length < 8) return toast('付款码无效', 'err');
      if (S.isOffline()) return toast('离线状态无法扫码收款，请使用现金', 'err');
      finish([{ method: '聚合扫码', amount: checkoutCtx.final, code: code.slice(0, 6) + '****' }]);
    }
    function doMixedPay(code) {
      if (!code || code.length < 8) return toast('付款码无效', 'err');
      const cash = Math.min(checkoutCtx.final, Math.max(0, +m.el.querySelector('#mixCash').value || 0));
      const pays = [];
      if (cash > 0) pays.push({ method: '现金', amount: cash });
      pays.push({ method: '聚合扫码', amount: +(checkoutCtx.final - cash).toFixed(2), code: code.slice(0, 6) + '****' });
      finish(pays);
    }

    m.el.querySelectorAll('.pm').forEach(p => p.onclick = () => {
      if (p.classList.contains('disabled')) return;
      m.el.querySelectorAll('.pm').forEach(x => x.classList.remove('on')); p.classList.add('on');
      checkoutCtx.method = p.dataset.m; renderPayArea();
    });

    m.el.querySelector('#ckPay').onclick = () => {
      const ctx = checkoutCtx;
      if (ctx.method === 'scan') {
        const code = m.el.querySelector('#scanInput') && m.el.querySelector('#scanInput').value.trim();
        if (code && code.length >= 8) return doScanPay(code);
        return toast('请扫描或输入付款码', 'warn');
      }
      if (ctx.method === 'cash') {
        const cash = +m.el.querySelector('#cashIn').value || 0;
        if (cash < ctx.final) return toast('收款金额不足', 'err');
        return finish([{ method: '现金', amount: ctx.final, received: cash, change: +(cash - ctx.final).toFixed(2) }]);
      }
      if (ctx.method === 'mixed') {
        const code = m.el.querySelector('#scanInput').value.trim();
        if (!code || code.length < 8) return toast('请扫描付款码', 'warn');
        return doMixedPay(code);
      }
      if (ctx.method === 'stored') {
        /* 储值卡抵扣：扣款与结单在服务端同一事务完成，成功后由同步广播刷新订单/桌台 */
        return SvUI.checkoutSubmit(ctx, o, { after: () => { m.close(); state.tableId = o.tableId; renderOrder(); renderTables(); renderTopbar(); } });
      }
      if (ctx.method === 'credit') {
        const note = m.el.querySelector('#creditNote').value.trim();
        if (!note) return toast('请填写挂账事由', 'warn');
        if (db().session.role !== 'manager') return toast('挂账需店长登录后操作', 'err');
        return finish([{ method: '挂账', amount: ctx.final, note: note }]);
      }
    };

    function finish(payments) {
      const ctx = checkoutCtx;
      o.discount = +(gross(o) * (1 - ctx.discPct)).toFixed(2);
      o.coupon = ctx.coupon;
      S.payOrder(o.id, payments, { discountPct: ctx.discPct });
      m.close();
      showReceipt(o, payments);
      state.tableId = o.tableId;
      renderOrder(); renderTables();
    }
    recalc();
  }
  function gross(o) { return o.items.reduce((s, i) => s + i.price * Math.max(0, i.qty - (i.returned || 0)), 0); }

  function receiptHTML(o, payments, title) {
    const st = db().settings;
    const rows = o.items.map(i => '<tr><td>' + esc(i.name) + (i.spec ? '(' + esc(i.spec) + ')' : '') + (i.method ? '/' + esc(i.method) : '') + (i.returned ? '<span class="rc-tag">[退' + i.returned + ']</span>' : '') + '</td><td>×' + Math.max(0, i.qty - (i.returned || 0)) + '</td><td>' + S.fmt(i.price * Math.max(0, i.qty - (i.returned || 0))).slice(1) + '</td></tr>').join('');
    const pays = payments.map(p => '<tr><td>' + esc(p.method) + (p.code ? ' ' + p.code : '') + '</td><td></td><td>' + S.fmt(p.amount).slice(1) + '</td></tr>').join('');
    return '<div class="receipt"><h3>' + esc(st.storeName) + '</h3><div class="rc-sub">' + esc(st.address) + '<br>' + esc(st.phone) + '</div><hr>' +
      '<div>单号：' + esc(o.no) + (o.id.slice(-4)) + '<br>时间：' + esc(o.payTime || S.nowStr()) + '<br>桌台：' + esc((db().tables.find(t => t.id === o.tableId) || {}).name || '-') + ' · ' + o.guests + '位 · 收银员：' + esc(db().session ? db().session.name : '-') + '</div><hr>' +
      '<table>' + rows + '</table><hr>' +
      (o.discount ? '<div style="text-align:right">整单折扣：-' + S.fmt(o.discount).slice(1) + '</div>' : '') +
      (o.coupon ? '<div style="text-align:right">优惠/抹零：-' + S.fmt(o.coupon).slice(1) + '</div>' : '') +
      '<div class="rc-total">合计：' + S.fmt(S.orderTotal(o)) + '</div><hr>' +
      '<table>' + pays + '</table>' +
      (payments.some(p => p.change) ? '<div style="text-align:right">找零：' + S.fmt(payments.find(p => p.change).change) + '</div>' : '') + '<hr>' +
      '<div class="rc-foot">' + esc(st.receiptFooter) + '<br>' + (o.syncState === 'pending' ? '【离线补单中，稍后自动上传】' : '已上传云端') + '</div></div>';
  }

  /* 配置中心「测试小票」用：构造一张样例小票，走与真实结账完全相同的模板 */
  function testReceiptHTML() {
    const o = { id: 'test0001', no: 'TEST-' + Date.now().toString().slice(-6), tableId: db().tables[0] ? db().tables[0].id : '', guests: 2, payTime: S.nowStr(), syncState: 'ok',
      items: [{ name: '测试·宫保鸡丁', spec: '例', qty: 1, price: 38 }, { name: '测试·米饭', qty: 2, price: 3 }], discount: 0, coupon: 0 };
    return receiptHTML(o, [{ method: '现金', amount: 44 }]);
  }

  function showReceipt(o, payments) {
    const html = receiptHTML(o, payments);
    const m = modal(mHead('收款成功', esc(o.no) + ' · ' + S.fmt(S.orderTotal(o))) +
      '<div class="modal-b" style="background:#0f1a2f"><div id="rcPreview">' + html + '</div></div>' +
      '<div class="modal-f"><span class="left" style="color:var(--teal);font-size:12px">✓ 已收款 ' + S.fmt(S.orderTotal(o)) + '，桌台转为待清台</span>' +
      '<button class="btn ghost" id="rcPrint">🖨 打印小票</button><button class="btn teal" id="rcClear">清台并关闭</button><button class="btn primary" data-close>关闭</button></div>');
    m.el.querySelector('#rcPrint').onclick = () => {
      S.audit('打印小票', o.no);
      if (window.desktop) {
        window.desktop.printReceipt({ deviceName: db().settings.printers.receipt.deviceName, copies: 1 }).then(r => {
          toast(r.ok ? '已发送至打印机：' + r.device : '打印失败：' + r.error, r.ok ? 'ok' : 'err');
        });
      } else {
        $('#printRoot').innerHTML = html;
        window.print();
      }
    };
    m.el.querySelector('#rcClear').onclick = () => { S.clearTable(o.tableId); m.close(); state.tableId = null; renderOrder(); renderTables(); toast('已清台', 'ok'); };
  }

  /* ================= 挂单 / 预订 ================= */
  function openHolds() {
    const d = db();
    const m = modal(mHead('挂单列表', '共 ' + d.holds.length + ' 单') +
      '<div class="modal-b">' + (d.holds.length ? d.holds.map(h => '<div class="list-item"><div class="li-main"><b>' + esc(h.no) + '</b><span>' + esc(h.time) + ' · 来自 ' + esc(h.fromTable) + ' · ' + h.guests + '位</span></div><div style="color:var(--gold);font-weight:700">' + S.fmt(h.total) + '</div><button class="btn sm" data-resume="' + h.id + '">取单入桌</button></div>').join('') : '<div class="list-empty">暂无挂单</div>') + '</div>');
    m.el.querySelectorAll('[data-resume]').forEach(b => b.onclick = () => {
      m.close();
      pickTable('选择入桌桌台', t => t.status === 'idle', t => {
        const r = S.resumeHold(b.dataset.resume, t.id);
        if (r && r.error) return toast(r.error, 'err');
        state.tableId = t.id; renderOrder(); renderTables(); toast('已取单至 ' + t.name, 'ok');
      });
    });
  }

  /* ================= 预定：新增 / 修改 / 取消 / 到店确认（桌面端、手机端共用 Store 逻辑，实时同步） ================= */
  function nextDay(d) { const x = new Date(d + 'T00:00:00'); x.setDate(x.getDate() + 1); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); }

  function openReservations(focusTableId) {
    const m = modal('<div class="modal lg">' + mHead('桌台 / 房间预定', '全终端实时同步 · 时段冲突自动校验') +
      '<div class="modal-b"><div class="seg" id="resTabs" style="margin-bottom:10px"><button class="on" data-tab="today">今天</button><button data-tab="tomorrow">明天</button><button data-tab="future">以后</button><button data-tab="all">全部（含历史）</button></div><div id="resList"></div></div>' +
      '<div class="modal-f"><span class="left" style="font-size:11px;color:var(--dim)">预定后桌台卡片标注时间段；到店可一键开台</span><button class="btn ghost" id="resQr">📋 桌台二维码</button><button class="btn primary" id="resAdd">＋ 新增预定</button></div></div>');
    let tab = 'today';
    const today = S.nowStr().slice(0, 10);
    const render = () => {
      const list = db().reservations.filter(r => tab === 'all' ? true : tab === 'today' ? r.date === today : tab === 'tomorrow' ? r.date === nextDay(today) : r.date > nextDay(today))
        .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start) || a.tableName.localeCompare(b.tableName));
      const box = m.el.querySelector('#resList');
      box.innerHTML = list.length ? list.map(r => {
        const st = { booked: ['已预定', 'b-gold'], arrived: ['已到店', 'b-teal'], seated: ['已到店', 'b-teal'], cancelled: ['已取消', 'b-gray'] }[r.status] || [r.status, 'b-gray'];
        return '<div class="list-item res-item st-' + r.status + '"><div class="li-main"><b>' + esc(r.tableName) + ' · ' + esc(r.name) + ' · ' + r.guests + '位</b>' +
          '<span>' + esc(r.date) + ' ' + esc(r.start) + '-' + esc(r.end) + ' · ' + esc(r.phone || '未留电话') + (r.note ? ' · ' + esc(r.note) : '') + '</span>' +
          '<span style="color:var(--dim);font-size:11px">' + esc(r.createdBy || '-') + ' 创建 ' + esc(r.createdAt || '') + (r.arrivedAt ? ' · 到店 ' + esc(r.arrivedAt) : '') + (r.cancelledAt ? ' · 取消 ' + esc(r.cancelledAt) + (r.cancelReason ? '（' + esc(r.cancelReason) + '）' : '') : '') + '</span></div>' +
          '<span class="badge ' + st[1] + '">' + st[0] + '</span>' +
          (r.status === 'booked'
            ? '<button class="btn sm primary" data-arrive="' + r.id + '">到店开台</button><button class="btn sm teal" data-arrive-only="' + r.id + '" title="仅确认到店，不自动开台">仅确认</button><button class="btn sm ghost" data-edit="' + r.id + '">修改</button><button class="btn sm danger" data-cancel="' + r.id + '">取消</button>'
            : '') + '</div>';
      }).join('') : '<div class="list-empty">该时段暂无预定</div>';
      box.querySelectorAll('[data-arrive]').forEach(b => b.onclick = () => { const r = S.arriveReservation(b.dataset.arrive, true); if (r.error) return toast(r.error, 'err'); if (r.order) { state.tableId = r.order.tableId; renderOrder(); } renderTables(); renderTopbar(); toast(r.reservation.name + ' 已到店，' + r.reservation.tableName + ' 开台 ' + r.order.no, 'ok'); render(); });
      box.querySelectorAll('[data-arrive-only]').forEach(b => b.onclick = () => { const r = S.arriveReservation(b.dataset.arriveOnly, false); if (r.error) return toast(r.error, 'err'); toast('已确认到店', 'ok'); render(); });
      box.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => reservationForm(b.dataset.edit, null, render));
      box.querySelectorAll('[data-cancel]').forEach(b => b.onclick = () => { const r = db().reservations.find(x => x.id === b.dataset.cancel); const reason = prompt('取消预定原因（可留空）：', '客人取消'); if (reason === null) return; const out = S.cancelReservation(b.dataset.cancel, reason); if (out.error) return toast(out.error, 'err'); toast(r.tableName + ' ' + r.name + ' 的预定已取消', 'ok'); render(); renderTables(); });
    };
    m.el.querySelectorAll('#resTabs button').forEach(b => b.onclick = () => { tab = b.dataset.tab; m.el.querySelectorAll('#resTabs button').forEach(x => x.classList.toggle('on', x === b)); render(); });
    m.el.querySelector('#resAdd').onclick = () => reservationForm(null, focusTableId, render);
    m.el.querySelector('#resQr').onclick = () => window.Admin.openQrManager();
    render();
    /* 其他终端（手机端）修改预定时，弹窗内容实时刷新 */
    const h = p => { if (p && p.event && /^res\./.test(p.event.type || '')) render(); };
    S.on('change', h);
    const iv = setInterval(() => { if (!document.body.contains(m.el)) { clearInterval(iv); S.off('change', h); } }, 1000);
  }

  /* 预定表单：新增 / 修改 */
  function reservationForm(id, preTable, onDone) {
    const d = db();
    const r = id ? d.reservations.find(x => x.id === id) : null;
    const areas = d.areas;
    const tableOpts = areas.map(a => '<optgroup label="' + esc(a.name) + '">' + d.tables.filter(t => t.area === a.id).map(t => '<option value="' + t.id + '"' + ((r && r.tableId === t.id) || (!r && preTable === t.id) ? ' selected' : '') + '>' + esc(t.name) + '（' + t.seats + '座' + (S.bookingsForTable(t.id).length ? ' · 今日已订 ' + S.bookingsForTable(t.id).map(b => b.start + '-' + b.end).join('/') : '') + '）</option>').join('') + '</optgroup>').join('');
    const f = modal('<div class="modal">' + mHead(r ? '修改预定' : '新增预定', '带 * 为必填 · 系统自动检测同一桌台的时段冲突') +
      '<div class="modal-b"><div class="form-grid">' +
      '<div class="field"><label>桌台 / 房间 *</label><select id="rfTable">' + tableOpts + '</select></div>' +
      '<div class="field"><label>预定日期 *</label><input type="date" id="rfDate" value="' + esc(r ? r.date : S.nowStr().slice(0, 10)) + '"></div>' +
      '<div class="field"><label>开始时间 *</label><input type="time" id="rfStart" value="' + esc(r ? r.start : '18:00') + '"></div>' +
      '<div class="field"><label>结束时间 *</label><input type="time" id="rfEnd" value="' + esc(r ? r.end : '20:00') + '"></div>' +
      '<div class="field"><label>预定人姓名 *</label><input id="rfName" placeholder="如：陈先生" value="' + esc(r ? r.name : '') + '"></div>' +
      '<div class="field"><label>联系电话</label><input id="rfPhone" type="tel" placeholder="手机号" value="' + esc(r ? r.phone : '') + '"></div>' +
      '<div class="field"><label>预定人数 *</label><input id="rfGuests" type="number" min="1" max="99" value="' + (r ? r.guests : 2) + '"></div>' +
      '<div class="field"><label>备注</label><input id="rfNote" placeholder="靠窗 / 宝宝椅 / 生日布置…" value="' + esc(r ? r.note : '') + '"></div>' +
      '</div><div id="rfConflict" style="font-size:12px;min-height:18px"></div></div>' +
      '<div class="modal-f"><button class="btn ghost" data-close>取消</button><button class="btn primary" id="rfSave">' + (r ? '保存修改' : '确认预定') + '</button></div></div>');
    const val = () => ({ tableId: f.el.querySelector('#rfTable').value, date: f.el.querySelector('#rfDate').value, start: f.el.querySelector('#rfStart').value, end: f.el.querySelector('#rfEnd').value, name: f.el.querySelector('#rfName').value, phone: f.el.querySelector('#rfPhone').value, guests: +f.el.querySelector('#rfGuests').value || 0, note: f.el.querySelector('#rfNote').value });
    const check = () => { const v = val(); const t = d.tables.find(x => x.id === v.tableId); const c = window.SharedOps.reservationConflict(d, Object.assign({ id: r ? r.id : '_new', tableName: t ? t.name : '' }, v)); const el = f.el.querySelector('#rfConflict'); el.textContent = c ? '⚠ 冲突：' + t.name + ' 当天 ' + c.start + '-' + c.end + ' 已被「' + c.name + '」预定' : (t && t.seats < v.guests ? '提示：人数超过桌台座位数（' + t.seats + '座）' : '✓ 该时段可用'); el.style.color = c ? 'var(--red)' : 'var(--teal)'; return !c; };
    ['#rfTable', '#rfDate', '#rfStart', '#rfEnd'].forEach(s => f.el.querySelector(s).onchange = check); check();
    f.el.querySelector('#rfSave').onclick = () => {
      if (!check()) return toast('时段冲突，请调整', 'err');
      const out = r ? S.updateReservation(id, val()) : S.addReservation(val());
      if (out.error) return toast(out.error, 'err');
      const t = db().tables.find(x => x.id === out.tableId);
      f.close(); toast((r ? '已修改 ' : '已预定 ') + t.name + ' ' + out.date + ' ' + out.start + '-' + out.end, 'ok');
      renderTables(); renderTopbar(); if (onDone) onDone();
    };
  }

  /* ================= 排队叫号（桌面端） ================= */
  function speak(text) {
    try { if (!text || !window.speechSynthesis) return; const u = new SpeechSynthesisUtterance(text); u.lang = 'zh-CN'; u.rate = 0.95; window.speechSynthesis.cancel(); window.speechSynthesis.speak(u); } catch (e) { /* 忽略 */ }
  }
  let queueOpen = null;
  function openQueue() {
    if (queueOpen && document.body.contains(queueOpen.el)) { queueOpen.el.remove(); queueOpen = null; return; }
    const m = modal('<div class="modal xl">' + mHead('排队叫号', '取号 · 叫号 · 过号重排 · 手动排序 · 大屏与语音同步') +
      '<div class="modal-b"><div class="queue-wrap">' +
      '<div class="queue-left"><div class="seg" id="qTabs"></div><div id="qWaiting" class="q-list"></div></div>' +
      '<div class="queue-right"><div id="qCalled"></div><div class="q-actions"><button class="btn primary" id="qCall">📢 叫下一位 (F7)</button><button class="btn teal" id="qRecall">🔁 重叫</button><button class="btn ghost" id="qScreen">🖥 打开叫号大屏</button></div>' +
      '<div class="q-take"><div class="qt-title">现场取号</div><div class="qt-row"><label>人数</label><input type="number" id="qGuests" min="1" max="50" value="2"><span id="qAuto" class="badge b-gold">小桌</span></div>' +
      '<div class="qt-row"><label>餐型</label><select id="qMeal"><option value="">按人数自动</option><option value="A">A · 小桌(1-4人)</option><option value="B">B · 大桌(5-8人)</option><option value="C">C · 包间(9人以上)</option><option value="T">T · 外卖</option></select></div>' +
      '<div class="qt-row"><label>姓名</label><input id="qName" placeholder="可留空"></div><div class="qt-row"><label>电话</label><input id="qPhone" type="tel" placeholder="可留空"></div>' +
      '<button class="btn primary" id="qTake" style="width:100%">🎫 取号</button></div></div></div>' +
      '<div class="q-passed"><div class="qt-title">已过号 / 已入座 / 已取消 <span style="float:right"><button class="btn sm ghost" id="qClearDone">清理已完成</button></span></div><div id="qDone" class="q-list"></div></div></div></div>');
    queueOpen = m;
    const origClose = m.close; m.close = () => { queueOpen = null; origClose(); };
    let tab = '';
    const meals = window.SharedOps.MEALS;
    const render = () => {
      const d = db(); const v = window.SharedOps.queueView(d);
      const tabs = m.el.querySelector('#qTabs');
      tabs.innerHTML = '<button class="' + (!tab ? 'on' : '') + '" data-m="">全部</button>' + Object.keys(meals).map(k => '<button data-m="' + k + '" class="' + (tab === k ? 'on' : '') + '">' + k + ' ' + meals[k].name + ' <b>' + v.waitingByMeal[k] + '</b></button>').join('');
      tabs.querySelectorAll('button').forEach(b => b.onclick = () => { tab = b.dataset.m; render(); });
      const list = v.waiting.filter(t => !tab || t.mealType === tab);
      m.el.querySelector('#qWaiting').innerHTML = list.length ? list.map((t, i) => '<div class="list-item q-item"><div class="li-main"><b class="qno">' + esc(t.no) + '</b> <span class="badge b-blue">' + meals[t.mealType].name + '</span> ' + t.guests + '位 <span style="color:var(--dim);font-size:11px">' + esc(t.name || '') + ' ' + esc(t.phone || '') + ' · ' + esc(t.takenAt) + '</span></div>' +
        '<div class="q-btns"><button class="btn sm ghost" data-up="' + t.id + '" title="上移">↑</button><button class="btn sm ghost" data-down="' + t.id + '" title="下移">↓</button><button class="btn sm teal" data-call1="' + t.id + '">叫号</button><button class="btn sm ghost" data-skip="' + t.id + '">过号</button><button class="btn sm danger" data-qcancel="' + t.id + '">取消</button></div></div>').join('') : '<div class="list-empty">暂无等待</div>';
      const c = m.el.querySelector('#qCalled');
      const cur = v.called[0];
      c.innerHTML = (v.lastCall ? '<div class="q-last"><small>最近叫号</small><div class="q-no-big">' + esc(v.lastCall.no) + '</div><div>' + esc(v.lastCall.speech || '') + '</div></div>' : '') + (cur ? '<div class="q-current"><span class="badge b-gold">叫号中</span> <b class="qno">' + esc(cur.no) + '</b> ' + cur.guests + '位 ' + esc(cur.name || '') + '<div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap"><button class="btn sm teal" data-recall="' + cur.id + '">🔁 重叫</button><button class="btn sm primary" data-seat="' + cur.id + '">✅ 入座开台</button><button class="btn sm ghost" data-skip="' + cur.id + '">过号</button></div></div>' : '<div class="list-empty">尚未叫号</div>');
      const done = d.tickets.filter(t => t.status !== 'waiting' && t.status !== 'called').sort((a, b) => (b.takenAt || '').localeCompare(a.takenAt || '')).slice(0, 30);
      m.el.querySelector('#qDone').innerHTML = done.length ? done.map(t => '<div class="list-item"><div class="li-main"><b>' + esc(t.no) + '</b> <span class="badge ' + (t.status === 'passed' ? 'b-warn' : t.status === 'seated' ? 'b-teal' : 'b-gray') + '">' + ({ passed: '已过号', seated: '已入座', cancelled: '已取消' }[t.status] || t.status) + '</span> ' + t.guests + '位 ' + esc(t.name || '') + '</div>' + (t.status === 'passed' ? '<button class="btn sm primary" data-requeue="' + t.id + '">↩ 过号重排</button><button class="btn sm teal" data-seat="' + t.id + '">入座</button>' : '') + '</div>').join('') : '<div class="list-empty">无</div>';
      const q = (sel, fn) => m.el.querySelectorAll(sel).forEach(b => b.onclick = () => fn(b.dataset));
      const run = async (name, payload, okMsg) => { try { const r = await window.Sync.op(name, payload); if (r && r.ticket && r.ticket.status === 'called') speak(window.SharedOps.speechFor(r.ticket)); if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg, 'ok'); } catch (e) { toast(e.message, 'err'); } };
      q('[data-up]', ds => { const v2 = window.SharedOps.queueView(db()).waiting.filter(t => !tab || t.mealType === tab).map(t => t.id); const i = v2.indexOf(ds.up); if (i > 0) { [v2[i - 1], v2[i]] = [v2[i], v2[i - 1]]; run('queue.reorder', { ids: v2 }); } });
      q('[data-down]', ds => { const v2 = window.SharedOps.queueView(db()).waiting.filter(t => !tab || t.mealType === tab).map(t => t.id); const i = v2.indexOf(ds.down); if (i >= 0 && i < v2.length - 1) { [v2[i + 1], v2[i]] = [v2[i], v2[i + 1]]; run('queue.reorder', { ids: v2 }); } });
      m.el.querySelectorAll('[data-call1]').forEach(b => b.onclick = async () => { const cur2 = window.SharedOps.queueView(db()).called[0]; if (cur2) await window.Sync.op('queue.pass', { id: cur2.id }).catch(() => {}); const t = db().tickets.find(x => x.id === b.dataset.call1); try { const r = await window.Sync.op('queue.call', { mealType: t.mealType, forceId: t.id }); speak(window.SharedOps.speechFor(r.ticket)); toast('已叫号 ' + r.ticket.no, 'ok'); } catch (e) { toast(e.message, 'err'); } });
      q('[data-skip]', ds => run('queue.pass', { id: ds.skip }, r => '已过号 ' + r.ticket.no));
      q('[data-recall]', ds => run('queue.recall', { id: ds.recall }, r => '已重叫 ' + r.ticket.no));
      q('[data-requeue]', ds => run('queue.requeue', { id: ds.requeue }, r => r.ticket.no + ' 已重新排队'));
      q('[data-qcancel]', ds => { if (confirm('确认取消该号？')) run('queue.cancel', { id: ds.qcancel }, r => '已取消 ' + r.ticket.no); });
      m.el.querySelectorAll('[data-seat]').forEach(b => b.onclick = () => { m.el.querySelector('.queue-wrap').style.opacity = .5; pickTable('选择入座桌台（' + (db().tickets.find(x => x.id === b.dataset.seat) || {}).no + '）', t => t.status === 'idle', async t => { try { await window.Sync.op('queue.seat', { id: b.dataset.seat, tableId: t.id, tableName: t.name }); S.openTable(t.id, (db().tickets.find(x => x.id === b.dataset.seat) || {}).guests); state.tableId = t.id; renderOrder(); renderTables(); toast(t.name + ' 已入座开台', 'ok'); } catch (e) { toast(e.message, 'err'); } }); });
      m.el.querySelector('#qCall').onclick = async () => { try { const r = await window.Sync.op('queue.call', { mealType: tab || undefined }); speak(window.SharedOps.speechFor(r.ticket)); toast('已叫号 ' + r.ticket.no + (r.passed ? '，' + r.passed.no + ' 自动过号' : ''), 'ok'); } catch (e) { toast(e.message, 'warn'); } };
      m.el.querySelector('#qRecall').onclick = () => { const cur = window.SharedOps.queueView(db()).called[0]; if (cur) run('queue.recall', { id: cur.id }); else toast('当前没有叫号中的号码', 'warn'); };
      m.el.querySelector('#qScreen').onclick = () => { const s = window.Sync.status(); const u = s.mode === 'server' ? (s.url || location.origin) + '/screen/queue.html' : location.origin + '/screen/queue.html'; if (window.desktop) window.open(u, '_blank'); else window.open(u, '_blank'); };
      m.el.querySelector('#qClearDone').onclick = () => run('queue.clearDone', {}, r => '已清理 ' + r.removed + ' 条');
      m.el.querySelector('#qGuests').oninput = e => { const g = +e.target.value || 1; m.el.querySelector('#qAuto').textContent = meals[window.SharedOps.mealFor(g)].name; };
      m.el.querySelector('#qTake').onclick = () => run('queue.take', { guests: +m.el.querySelector('#qGuests').value || 1, mealType: m.el.querySelector('#qMeal').value || undefined, name: m.el.querySelector('#qName').value, phone: m.el.querySelector('#qPhone').value }, r => '已取号 ' + r.ticket.no + '，前方 ' + Math.max(0, window.SharedOps.queueView(db()).waiting.filter(t => t.mealType === r.ticket.mealType && t.takenAt < r.ticket.takenAt).length) + ' 桌');
    };
    render();
    const onRemote = p => { if (p && p.event && /^queue\./.test(p.event.type || '')) { render(); if (p.event.type === 'queue.call' || p.event.type === 'queue.recall') { const t = p.event.result && p.event.result.ticket; if (t) { speak(window.SharedOps.speechFor(t)); toast('📢 叫号：' + t.no + ' ' + (t.name || ''), 'ok'); } } } };
    const onChange = () => { if (queueOpen && document.body.contains(m.el)) render(); };
    S.on('change', onChange); window.Sync.on('remote', onRemote);
    const iv = setInterval(() => { if (!document.body.contains(m.el)) { clearInterval(iv); S.off('change', onChange); window.Sync.off('remote', onRemote); } }, 800);
  }

  function pickTable(title, filter, cb) {
    const d = db();
    const m = modal(mHead(title) + '<div class="modal-b"><div class="pick-grid">' + d.tables.map(t => {
      const ok = filter(t);
      return '<div class="tbl-card st-' + t.status + (ok ? '' : ' dis') + '" data-t="' + t.id + '"><div class="tname">' + esc(t.name) + '</div><div class="tsub">' + t.seats + '座 · ' + ({ idle: '空闲', dining: '用餐', reserved: '预订', clearing: '待清' }[t.status]) + '</div></div>';
    }).join('') + '</div></div>');
    m.el.querySelectorAll('[data-t]').forEach(el => el.onclick = () => { const t = d.tables.find(x => x.id === el.dataset.t); if (!filter(t)) return; m.close(); cb(t); });
  }

  /* ================= 转台 / 并台 ================= */
  function openTransfer(o) {
    let mode = 'move';
    const m = modal(mHead('转台 / 并台', esc(o.no)) +
      '<div class="modal-b"><div class="seg" style="margin-bottom:12px"><button class="on" data-mode="move">转台（整单换桌）</button><button data-mode="merge">并台（并入他桌）</button></div>' +
      '<div style="font-size:12px;color:var(--dim);margin-bottom:10px" id="tfTip">请选择目标桌台（仅空闲桌可转入）</div>' +
      '<div class="pick-grid" id="tfGrid"></div></div>');
    const render = () => {
      const filter = mode === 'move' ? (t => t.status === 'idle') : (t => t.status === 'dining' && t.id !== o.tableId);
      m.el.querySelector('#tfTip').textContent = mode === 'move' ? '请选择目标桌台（仅空闲桌可转入）' : '请选择要并入的目标桌台（需有用餐中订单）';
      const grid = m.el.querySelector('#tfGrid');
      grid.innerHTML = db().tables.map(t => '<div class="tbl-card st-' + t.status + (filter(t) ? '' : ' dis') + '" data-t="' + t.id + '"><div class="tname">' + esc(t.name) + '</div><div class="tsub">' + t.seats + '座 · ' + ({ idle: '空闲', dining: '用餐', reserved: '预订', clearing: '待清' }[t.status]) + '</div></div>').join('');
      grid.querySelectorAll('[data-t]').forEach(el => el.onclick = () => {
        const t = db().tables.find(x => x.id === el.dataset.t);
        if (!filter(t)) return;
        m.close();
        if (mode === 'move') { const r = S.transferTable(o.id, t.id); if (r && r.error) return toast(r.error, 'err'); state.tableId = t.id; toast('已转台至 ' + t.name, 'ok'); }
        else { const r = S.mergeTables(o.id, t.id); if (r && r.error) return toast(r.error, 'err'); state.tableId = t.id; toast('已并台至 ' + t.name, 'ok'); }
        renderOrder(); renderTables();
      });
    };
    m.el.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => {
      m.el.querySelectorAll('[data-mode]').forEach(x => x.classList.remove('on')); b.classList.add('on'); mode = b.dataset.mode; render();
    });
    render();
  }

  /* ================= 后厨分单 ================= */
  function openKot(o) {
    const groups = {};
    o.items.forEach(i => { if (i.qty - (i.returned || 0) <= 0) return; (groups[(S.findDish(i.dishId) || {}).dept || '其他'] = groups[(S.findDish(i.dishId) || {}).dept || '其他'] || []).push(i); });
    const html = Object.keys(groups).map(dept => {
      const printer = db().settings.printers.kitchen.find(p => p.dept === dept);
      return '<div class="card" style="background:#0f1a2f"><h4>🖨 ' + esc(dept) + ' · <span style="color:var(--dim);font-weight:normal;font-size:11px">' + (printer ? esc(printer.name) + ' ' + esc(printer.ip) + (printer.enabled ? '' : '（未启用）') : '未配置打印机') + '</span></h4>' +
        groups[dept].map(i => '<div style="display:flex;justify-content:space-between;font-size:12px;padding:4px 0;border-bottom:1px dashed rgba(42,59,92,.6)"><span>' + esc(i.name) + (i.spec ? ' / ' + esc(i.spec) : '') + (i.method ? ' / ' + esc(i.method) : '') + (i.taboo ? ' / ' + esc(i.taboo) : '') + (i.note ? ' / ' + esc(i.note) : '') + (i.newLine ? ' <span class="badge b-gold">加菜</span>' : '') + '</span><b>×' + (i.qty - (i.returned || 0)) + '</b></div>').join('') + '</div>';
    }).join('');
    const m = modal(mHead('后厨分单预览', esc(o.no) + ' · 按出品部门打印') + '<div class="modal-b">' + html + '</div>' +
      '<div class="modal-f"><span class="left" style="font-size:11px;color:var(--dim)">' + (window.desktop ? '桌面版：按部门 IP 直发 ESC/POS 指令，无需驱动，断网可用' : '浏览器版：仅模拟，桌面版可真实打印') + '</span><button class="btn ghost" data-close>关闭</button><button class="btn primary" id="kotPrint">🖨 打印并标记已下单</button></div>');
    m.el.querySelector('#kotPrint').onclick = async () => {
      const btn = m.el.querySelector('#kotPrint'); btn.disabled = true;
      const tableName = (db().tables.find(t => t.id === o.tableId) || {}).name || '-';
      const results = [];
      /* 分单内容与服务端扫码订单自动打印共用同一构建器，保证后厨格式一致 */
      for (const g of window.Kot.build(db(), o, { operator: db().session ? db().session.name : '-' })) {
        const dept = g.dept, printer = g.printer, lines = g.lines;
        if (window.desktop && printer && printer.enabled) {
          const r = await window.desktop.printRaw({ host: printer.ip, port: 9100, lines, copies: printer.copies || 1 });
          results.push({ dept, ip: printer.ip, ok: r.ok, error: r.error });
        } else {
          results.push({ dept, ip: printer ? printer.ip : '-', ok: !window.desktop, error: window.desktop ? (printer ? '该部门打印机未启用' : '未配置打印机') : '' });
        }
      }
      o.items.forEach(i => { i.newLine = false; });
      o.kotPrinted = true;
      const failed = results.filter(r => !r.ok);
      S.save(); S.audit('后厨下单', o.no + ' ' + Object.keys(groups).join('/') + (failed.length ? '（失败：' + failed.map(f => f.dept).join('/') + '）' : ''));
      m.close(); renderOrder();
      if (window.desktop) {
        if (!failed.length) toast('后厨分单已打印：' + results.map(r => r.dept).join(' / '), 'ok');
        else { toast('部分失败：' + failed.map(f => f.dept + '(' + (f.error || '') + ')').join('；'), 'err'); }
      } else toast('后厨分单已发送（浏览器版模拟）', 'ok');
    };
  }

  /* ================= 交班 ================= */
  function openShift() {
    const sh = db().currentShift;
    if (!sh) return;
    const cash = (sh.pay && sh.pay['现金']) || 0;
    const expected = (sh.opening || 0) + cash;
    const pays = sh.pay || {};
    /* 储值卡专项：本班（开班时间所在日 0 点起）充值 / 抵扣按流水统计，与储值统计页同口径；总余额为当前时点 */
    const svS = window.SharedOps.svStats(db(), { from: String(sh.start || '').slice(0, 10), to: S.nowStr().slice(0, 10) }), svA = window.SharedOps.svStats(db(), {});
    const m = modal(mHead('交班 / 日结', sh.cashier + ' · ' + sh.start) +
      '<div class="modal-b"><div class="shift-grid">' +
      '<div class="shift-kpi"><div class="k">营业额</div><div class="v gold">' + S.fmt(sh.turnover) + '</div></div>' +
      '<div class="shift-kpi"><div class="k">订单数 / 客单价</div><div class="v">' + sh.orders + ' / ' + S.fmt(sh.orders ? sh.turnover / sh.orders : 0) + '</div></div>' +
      '<div class="shift-kpi"><div class="k">现金应收（备用金+现金收款）</div><div class="v teal">' + S.fmt(expected) + '</div></div>' +
      '<div class="shift-kpi"><div class="k">现金实点</div><input type="number" id="shCount" value="' + expected + '" style="font-size:20px;font-weight:800"></div></div>' +
      '<table class="pay-breakdown">' + Object.keys(pays).map(k => '<tr><td>' + esc(k) + '</td><td>' + S.fmt(pays[k]) + '</td></tr>').join('') +
      '<tr><td style="color:var(--dim)">储值卡 · 本班充值 ' + svS.rechargeCount + ' 笔（含赠送 ' + S.fmt(svS.bonusAmount) + '）</td><td style="color:var(--dim)">' + S.fmt(svS.rechargeAmount) + '</td></tr><tr><td style="color:var(--dim)">储值卡 · 本班抵扣 ' + svS.consumeCount + ' 笔</td><td style="color:var(--dim)">' + S.fmt(svS.deductAmount) + '</td></tr><tr><td style="color:var(--dim)">储值卡 · 当前总余额（' + svA.cardCount + ' 个账户）</td><td style="color:var(--dim)">' + S.fmt(svA.balanceTotal) + '</td></tr></table>' +
      '<div id="shDiff" style="margin-top:10px;font-size:13px">差异：' + S.fmt(0) + '</div></div>' +
      '<div class="modal-f"><button class="btn ghost" data-close>取消</button><button class="btn primary" id="shOk">确认交班</button></div>');
    const upd = () => { const diff = (+m.el.querySelector('#shCount').value || 0) - expected; const el = m.el.querySelector('#shDiff'); el.textContent = '差异：' + S.fmt(diff) + (diff === 0 ? '（账实相符）' : '（请注意核查）'); el.style.color = diff === 0 ? 'var(--teal)' : 'var(--red)'; };
    m.el.querySelector('#shCount').oninput = upd; upd();
    m.el.querySelector('#shOk').onclick = () => {
      const r = S.closeShift(+m.el.querySelector('#shCount').value || 0);
      m.close(); renderTopbar(); toast('交班完成，差异 ' + S.fmt(r.diff), r.diff === 0 ? 'ok' : 'warn');
    };
  }

  /* ================= 开台 ================= */
  function openTableDialog() {
    const m = modal(mHead('开台', '选择桌台与人数') +
      '<div class="modal-b"><div class="field"><label>用餐人数</label><div class="seg" id="ogGuests">' + [1, 2, 3, 4, 5, 6, 8, 10, 12].map((n, i) => '<button data-g="' + n + '" class="' + (n === 2 ? 'on' : '') + '">' + n + '</button>').join('') + '</div></div>' +
      '<div style="font-size:12px;color:var(--dim);margin-bottom:8px">选择空闲桌台</div><div class="pick-grid">' + db().tables.filter(t => t.status === 'idle').map(t => '<div class="tbl-card st-idle" data-t="' + t.id + '"><div class="tname">' + esc(t.name) + '</div><div class="tsub">' + t.seats + '座</div></div>').join('') + '</div></div>');
    let guests = 2;
    m.el.querySelectorAll('[data-g]').forEach(b => b.onclick = () => { m.el.querySelectorAll('[data-g]').forEach(x => x.classList.remove('on')); b.classList.add('on'); guests = +b.dataset.g; });
    m.el.querySelectorAll('[data-t]').forEach(el => el.onclick = () => {
      const t = db().tables.find(x => x.id === el.dataset.t);
      S.openTable(t.id, guests); m.close(); state.tableId = t.id; renderOrder(); renderTables(); toast('已开台 ' + t.name + '（' + guests + '位）', 'ok');
    });
  }

  /* ================= 退款（已结账单） ================= */
  function openRefundList() {
    const paid = db().orders.filter(o => o.status === 'paid');
    const m = modal(mHead('退款', '需选择原因并留痕') +
      '<div class="modal-b">' + (paid.length ? paid.map(o => '<div class="list-item"><div class="li-main"><b>' + esc(o.no) + '</b><span>' + esc(o.payTime) + ' · ' + S.fmt(S.orderTotal(o)) + '</span></div><button class="btn sm danger" data-ref="' + o.id + '">退款</button></div>').join('') : '<div class="list-empty">暂无可退款订单</div>') + '</div>');
    m.el.querySelectorAll('[data-ref]').forEach(b => b.onclick = () => {
      const o = db().orders.find(x => x.id === b.dataset.ref);
      m.close();
      const r = modal(mHead('退款确认', esc(o.no)) + '<div class="modal-b"><div class="field"><label>退款金额</label><input type="number" id="rfAmt" value="' + S.orderTotal(o) + '"></div><div class="field"><label>退款原因</label><div class="seg" style="flex-direction:column" id="rfReasons">' + ['菜品质量问题', '服务问题', '重复收款', '客人变更', '其他'].map(x => '<button data-r="' + x + '" style="text-align:left">' + x + '</button>').join('') + '</div></div></div><div class="modal-f"><button class="btn danger" id="rfOk">确认退款</button></div>');
      let reason = '';
      r.el.querySelectorAll('[data-r]').forEach(bb => bb.onclick = () => { r.el.querySelectorAll('[data-r]').forEach(x => x.classList.remove('on')); bb.classList.add('on'); reason = bb.dataset.r; });
      r.el.querySelector('#rfOk').onclick = () => {
        if (!reason) return toast('请选择退款原因', 'warn');
        const rfAmt = +r.el.querySelector('#rfAmt').value || 0;
        S.refund(o.id, rfAmt, reason);
        r.close(); toast('退款已记录', 'ok'); renderTables();
        SvUI.afterRefund(o, rfAmt);   // 储值卡支付的订单：退款金额同步回充到账户
      };
    });
  }

  /* ================= 事件绑定 ================= */
  function bind() {
    $('#btnLogout').onclick = () => { S.logout(); location.reload(); };
    $('#btnAdmin').onclick = () => window.Admin.open();
    $('#btnHold').onclick = openHolds;
    $('#btnReserve').onclick = openReservations;
    $('#btnShift').onclick = openShift;
    $('#btnOpenTable').onclick = openTableDialog;
    $('#btnAddMore').onclick = () => { const o = currentOrder(); if (o) { toast('请点击右侧菜品加菜', 'ok'); $('#dishSearch').focus(); } };
    $('#btnKot').onclick = () => { const o = currentOrder(); if (o) openKot(o); };
    $('#btnCheckout').onclick = () => { const o = currentOrder(); if (o) openCheckout(o); };
    $('#btnTransfer').onclick = () => { const o = currentOrder(); if (o) openTransfer(o); };
    $('#btnHoldCurrent').onclick = () => {
      const o = currentOrder(); if (!o) return;
      if (!o.items.length) return toast('空订单无需挂单', 'warn');
      S.holdOrder(o.id); state.tableId = null; renderOrder(); renderTables(); toast('已挂单 ' + o.no + '，桌台已释放', 'ok');
    };
    $('#btnClearTable').onclick = () => { const t = db().tables.find(x => x.id === state.tableId); if (t) { S.clearTable(t.id); state.tableId = null; renderOrder(); renderTables(); toast('已清台 ' + t.name, 'ok'); } };
    $('#dishSearch').oninput = e => { state.search = e.target.value; renderMenu(); };

    document.addEventListener('keydown', e => {
      if ($('#appView').classList.contains('hidden')) return;
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        if (e.key === 'Escape') e.target.blur();
        return;
      }
      if (e.key === 'F9') { e.preventDefault(); $('#btnCheckout').click(); }
      else if (e.key === 'Escape') { const m = document.querySelector('.modal-mask'); if (m) m.remove(); }
      else if (e.key === 'F2') { e.preventDefault(); openHolds(); }
      else if (e.key === 'F4') { e.preventDefault(); openShift(); }
      else if (e.key === 'F7') { e.preventDefault(); window.Sync.op('queue.call', {}).then(r => { speak(window.SharedOps.speechFor(r.ticket)); toast('📢 已叫号 ' + r.ticket.no, 'ok'); }).catch(err => toast(err.message, 'warn')); }
      else if (e.key === 'F8') { e.preventDefault(); openQueue(); }
    });

    // 扫码枪键盘仿真：快速连续输入 + 回车 → 自动填入付款码输入框
    let buf = '', t0 = 0;
    document.addEventListener('keypress', e => {
      const inp = document.querySelector('#scanInput');
      if (!inp || document.activeElement === inp) return;
      const now = Date.now();
      if (now - t0 > 60) buf = '';
      t0 = now;
      buf += e.key;
      if (buf.length > 40) buf = buf.slice(-40);
    });
    document.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      const inp = document.querySelector('#scanInput');
      if (!inp || document.activeElement === inp) return;
      if (buf.length >= 8) { inp.value = buf; inp.focus(); buf = ''; inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); }
    });

    S.on('net', () => { renderTopbar(); });
    S.on('queue', () => { renderTopbar(); });
    S.on('synced', n => { toast('已同步 ' + n + ' 笔离线数据', 'ok'); renderOrder(); });
    $('#btnQueue').onclick = openQueue;

    /* ===== 实时同步：其他终端（手机端 / 扫码顾客 / 大屏）的数据变更即刻反映到界面 ===== */
    let lastScanSeen = null;
    S.on('change', p => {
      if (document.getElementById('appView').classList.contains('hidden')) return;
      renderTables(); renderOrder(); renderMenu(); renderTopbar();
      if (window.Admin && window.Admin.isOpen()) window.Admin.refresh();
    });
    window.Sync.on('remote', p => {
      if (window.Sync.status().mode !== 'server') return;
      renderSyncPill($('#loginNet'));
      const ev = p && p.event;
      if (!ev) return;
      if (ev.type === 'scan.order' && ev.orderId !== lastScanSeen) {
        lastScanSeen = ev.orderId;
        const o = db().orders.find(x => x.id === ev.orderId);
        toast('📱 扫码订单 ' + ev.tableName + ' ' + ev.no + (ev.append ? ' 加菜 ' + ev.added + ' 项' : ' ' + (o ? o.guests + '位 ' + S.fmt(S.orderTotal(o)) : '')) + (ev.printed && ev.printed.ok ? ' · 后厨已打印 ' + ev.printed.depts.join('/') : ' · 后厨打印失败'), ev.printed && ev.printed.ok ? 'ok' : 'warn');
        try { if (!window.desktop && window.navigator.vibrate) navigator.vibrate(0); } catch (e) { /* 桌面端无震动需求；浏览器内核会拦截未交互的震动调用并打印控制台错误 */ }
      }
      if (ev.type && /^res\./.test(ev.type)) renderTables();
    });
    window.Sync.on('status', () => { if (!$('#appView').classList.contains('hidden')) renderTopbar(); });
  }

  /* 手机端请求打印小票 → 主进程调用：用本窗口的系统打印管线出纸 */
  async function printOrderReceipt(orderId) {
    const o = db().orders.find(x => x.id === orderId);
    if (!o) return { ok: false, error: '订单不存在' };
    if (!window.desktop) return { ok: false, error: '非桌面版' };
    document.getElementById('printRoot').innerHTML = receiptHTML(o, o.payments && o.payments.length ? o.payments : [{ method: '现金', amount: S.orderTotal(o) }]);
    const r = await window.desktop.printReceipt({ deviceName: db().settings.printers.receipt.deviceName, copies: 1 });
    S.audit('打印小票', o.no + '（手机端请求）');
    return r;
  }

  function clock() { const el = $('#tbClock'); if (el) el.textContent = S.timeStr(); }

  window.POS = { toast, modal, mHead, esc, renderOrder, renderTables, renderMenu, renderTopbar, initLogin, bind, clock, openReservations, openHolds, openShift, openRefundList, openQueue, testReceiptHTML, printOrderReceipt, receiptHTML, speak, selectTable };
})();
