/* 顾客扫码点餐（H5）：微信扫码 → 入口（小程序 / H5）→ 选人数 · 选菜 · 规格 · 做法 · 忌口 · 备注 → 提交 → 直达后厨
   全程免注册；仅调用门店服务公开接口，不加载员工端数据层 */
(function () {
  const U = new URLSearchParams(location.search);
  const code = (U.get('t') || U.get('code') || '').trim();
  const root = document.getElementById('h5');
  const toastEl = document.getElementById('h5Toast');
  const sheetEl = document.getElementById('h5Sheet');
  const Ops = window.SharedOps;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = n => '¥' + Number(n || 0).toFixed(2);
  const st = { booth: null, menu: null, cart: [], guests: 1, cat: '', view: 'loading', lastOrder: null, submitting: false };
  let toastTimer = null, sheetOnClose = null;

  function toast(msg) { toastEl.textContent = msg; toastEl.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2200); }
  async function api(p, opt) {
    const r = await fetch(p, Object.assign({ cache: 'no-store' }, opt || {}));
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || j.ok === false) throw new Error((j && j.error) || ('请求失败（' + r.status + '），请刷新重试'));
    return j;
  }
  function ready() { window.APP_READY = true; }

  /* ---------- 入口 / 加载 / 错误 ---------- */
  async function boot() {
    if (!code) return renderMsg('🔗', '请扫描桌面上的点餐二维码进入点餐');
    try {
      const b = await api('/api/public/booth?code=' + encodeURIComponent(code));
      st.booth = b; st.guests = Math.max(1, (b.order && b.order.guests) || 1);
      st.menu = await api('/api/public/menu');
      if (b.miniProgram && b.miniProgram.appId) renderEntry(); else renderMenu();
    } catch (e) { renderMsg('⚠️', e.message || '加载失败，请稍后重试'); }
  }
  function renderMsg(ic, text) {
    st.view = 'msg'; root.innerHTML = '<div class="h5-msg"><div class="ic">' + ic + '</div><div>' + esc(text) + '</div></div>'; ready();
  }
  function renderEntry() {
    st.view = 'entry';
    root.innerHTML = '<div class="h5-entry"><div class="h5-logo">' + esc(st.booth.logoText || '龙') + '</div><h1>' + esc(st.booth.storeName) + '</h1><p>' + esc(st.booth.tableName) + ' · 微信扫码点餐 · 无需注册</p>' +
      '<button class="h5-btn primary" id="eMp">小程序点餐</button><button class="h5-btn ghost" id="eH5">H5 网页点餐</button><p style="margin-top:18px;font-size:11px">两种方式共用同一菜单与订单，提交后直达后厨</p></div>';
    document.getElementById('eH5').onclick = () => renderMenu();
    document.getElementById('eMp').onclick = openMiniProgram;
    ready();
  }
  /* 微信内通过 JS-SDK 拉起小程序（同接口薄壳）；非微信环境或失败自动回退 H5 */
  async function openMiniProgram() {
    const mp = st.booth.miniProgram || {};
    if (!/MicroMessenger/i.test(navigator.userAgent)) { toast('当前不在微信内，已为你进入 H5 点餐'); return renderMenu(); }
    try {
      if (!window.wx) await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://res.wx.qq.com/open/js/jweixin-1.6.0.js'; s.onload = res; s.onerror = () => rej(new Error('sdk load failed')); document.head.appendChild(s); });
      if (!window.wx || !window.wx.navigateToMiniProgram) throw new Error('navigateToMiniProgram unavailable');
      window.wx.navigateToMiniProgram({ appId: mp.appId, path: (mp.path || 'pages/order/index') + '?t=' + encodeURIComponent(code), fail: () => { toast('小程序未能打开，已切换到 H5 点餐'); renderMenu(); } });
      toast('正在打开小程序…');
    } catch (e) { toast('小程序暂不可用，已为你进入 H5 点餐'); renderMenu(); }
  }

  /* ---------- 菜单 ---------- */
  function cartCount() { return st.cart.reduce((s, c) => s + c.qty, 0); }
  function cartTotal() { return st.cart.reduce((s, c) => s + c.price * c.qty, 0); }
  function dishHTML(d) {
    const sold = d.stock !== undefined && d.stock !== null && d.stock <= 0;
    const tags = [];
    if (d.specs && d.specs[0] && d.specs[0].opts && d.specs[0].opts.length > 1) tags.push(d.specs[0].opts.length + ' 种' + (d.specs[0].name || '规格'));
    if (d.methods && d.methods.length) tags.push('可选做法');
    if (d.taboos && d.taboos.length) tags.push('可选忌口');
    return '<div class="h5-dish' + (sold ? ' soldout' : '') + '" data-dish="' + esc(d.id) + '"><div class="pic">' + esc(d.icon || '🍽') + '</div><div class="info"><div class="name">' + esc(d.name) + '</div>' + (d.desc ? '<div class="desc">' + esc(d.desc) + '</div>' : '') + (tags.length ? '<div class="tags">' + tags.map(t => '<span>' + t + '</span>').join('') + '</div>' : '') +
      '<div class="meta"><span class="price">' + fmt(d.price) + '<small>/' + esc(d.unit || '份') + '</small></span><button class="h5-add" data-add="' + esc(d.id) + '" ' + (sold ? 'disabled' : '') + '>' + (sold ? '<span style="font-size:10px;font-weight:700">沽清</span>' : '+') + '</button></div></div></div>';
  }
  function renderMenu() {
    st.view = 'menu';
    const cats = st.menu.cats || [];
    if (!st.cat || !cats.find(c => c.id === st.cat)) st.cat = cats.length ? cats[0].id : '';
    const dishes = st.menu.dishes.filter(d => d.cat === st.cat);
    root.innerHTML = '<div class="h5-wrap">' +
      '<div class="h5-head"><div class="row"><div><div class="store">' + esc(st.booth.storeName) + '</div><span class="table">🪑 ' + esc(st.booth.tableName) + ' · ' + st.booth.seats + '座</span></div>' +
      '<div class="h5-guests">用餐人数<div class="h5-stepper"><button id="gMinus" aria-label="减少">−</button><b id="gNum">' + st.guests + '</b><button id="gPlus" aria-label="增加">＋</button></div></div></div>' +
      (st.booth.order ? '<div class="h5-banner" style="margin:8px 0 0">本桌已开台（' + esc(st.booth.order.no) + '，已点 ' + st.booth.order.qty + ' 件），本次提交将作为加菜直接送往后厨</div>' : '') + '</div>' +
      '<div class="h5-cats">' + cats.map(c => '<button class="h5-cat' + (c.id === st.cat ? ' on' : '') + '" data-cat="' + esc(c.id) + '">' + esc(c.name) + '</button>').join('') + '</div>' +
      '<div class="h5-dishes" id="dishList">' + (dishes.length ? dishes.map(dishHTML).join('') : '<div class="h5-msg" style="min-height:120px;padding:30px">本分类暂无菜品</div>') + '</div></div>' +
      '<div class="h5-cartbar"><div class="bar"><span class="cnt" id="cartCnt"></span><div class="sum"><span id="cartSum">' + fmt(cartTotal()) + '</span><small id="cartHint">还未选菜，点击 + 添加</small></div><button class="h5-btn primary sm" id="goCart" style="padding:10px 18px">去下单</button></div></div>';
    document.getElementById('gMinus').onclick = () => { st.guests = Math.max(1, st.guests - 1); document.getElementById('gNum').textContent = st.guests; };
    document.getElementById('gPlus').onclick = () => { st.guests = Math.min(99, st.guests + 1); document.getElementById('gNum').textContent = st.guests; };
    root.querySelectorAll('[data-cat]').forEach(b => b.onclick = () => { st.cat = b.dataset.cat; renderMenu(); });
    root.querySelectorAll('[data-add]').forEach(b => b.onclick = () => addDish(st.menu.dishes.find(d => d.id === b.dataset.add)));
    document.getElementById('goCart').onclick = openCart;
    refreshCartbar();
    ready();
  }
  function refreshCartbar() {
    const c = document.getElementById('cartCnt'), s = document.getElementById('cartSum'), h = document.getElementById('cartHint'), go = document.getElementById('goCart');
    if (!c) return;
    const n = cartCount();
    c.textContent = n; c.classList.toggle('show', n > 0);
    s.textContent = fmt(cartTotal()); h.textContent = n ? '共 ' + n + ' 件 · ' + st.booth.tableName : '还未选菜，点击 + 添加';
    go.disabled = n === 0;
  }

  /* ---------- 规格 / 做法 / 忌口弹层 ---------- */
  function openSheet(html, onClose) {
    sheetEl.innerHTML = '<div class="h5-sheet">' + html + '</div>';
    sheetEl.classList.add('show');
    sheetEl.onclick = e => { if (e.target === sheetEl) closeSheet(); };
    sheetOnClose = onClose || null;
    return sheetEl.querySelector('.h5-sheet');
  }
  function closeSheet() { sheetEl.classList.remove('show'); sheetEl.innerHTML = ''; const f = sheetOnClose; sheetOnClose = null; if (f) f(); }
  function addDish(d) {
    if (!d) return;
    if (d.stock !== undefined && d.stock !== null && d.stock <= 0) return toast(d.name + ' 已沽清');
    const hasOpts = (d.specs && d.specs.length) || (d.methods && d.methods.length) || (d.taboos && d.taboos.length);
    if (!hasOpts) { pushCart({ dishId: d.id, name: d.name, price: d.price, qty: 1, spec: '', method: '', taboo: '', note: '' }); toast('已加入 ' + d.name); return; }
    /* 规格：取第一组规格的选项（与桌面端一致），如 份量：例份 / 中份+18 */
    const specOpts = d.specs && d.specs[0] && d.specs[0].opts ? d.specs[0].opts : [];
    const sel = { spec: specOpts[0] || '', method: '', taboo: [], note: '', qty: 1 };
    const sh = openSheet('<h3>' + esc(d.name) + '</h3><div class="sub">请选择规格、做法与忌口</div>' +
      (specOpts.length ? '<div class="h5-group"><div class="lbl">' + esc(d.specs[0].name || '规格') + '<em>必选</em></div><div class="h5-opts" id="optSpec">' + specOpts.map(s => '<button class="h5-opt' + (s === sel.spec ? ' on' : '') + '" data-v="' + esc(s) + '">' + esc(s) + '<small>' + priceHint(d, s) + '</small></button>').join('') + '</div></div>' : '') +
      (d.methods && d.methods.length ? '<div class="h5-group"><div class="lbl">做法<em>可选</em></div><div class="h5-opts" id="optMethod">' + d.methods.map(m => '<button class="h5-opt" data-v="' + esc(m) + '">' + esc(m) + '</button>').join('') + '</div></div>' : '') +
      (d.taboos && d.taboos.length ? '<div class="h5-group"><div class="lbl">忌口<em>可多选</em></div><div class="h5-opts" id="optTaboo">' + d.taboos.map(t => '<button class="h5-opt" data-v="' + esc(t) + '">' + esc(t) + '</button>').join('') + '</div></div>' : '') +
      '<div class="h5-group"><div class="lbl">菜品备注</div><input id="optNote" placeholder="如：少辣、不要香菜（选填）" maxlength="40"></div>' +
      '<div class="foot"><div class="h5-guests">数量<div class="h5-stepper"><button id="qMinus">−</button><b id="qNum">1</b><button id="qPlus">＋</button></div></div><button class="h5-btn primary" id="optOk" style="flex:1;margin-left:12px">加入购物车 · ' + fmt(d.price) + '</button></div>');
    const q = s => sh.querySelector(s);
    const upd = () => { q('#qNum').textContent = sel.qty; q('#optOk').textContent = '加入购物车 · ' + fmt(Ops.specPrice(d.price, sel.spec) * sel.qty); };
    if (q('#optSpec')) q('#optSpec').querySelectorAll('.h5-opt').forEach(b => b.onclick = () => { sel.spec = b.dataset.v; q('#optSpec').querySelectorAll('.h5-opt').forEach(x => x.classList.toggle('on', x === b)); upd(); });
    if (q('#optMethod')) q('#optMethod').querySelectorAll('.h5-opt').forEach(b => b.onclick = () => { sel.method = sel.method === b.dataset.v ? '' : b.dataset.v; q('#optMethod').querySelectorAll('.h5-opt').forEach(x => x.classList.toggle('on', x.dataset.v === sel.method)); });
    if (q('#optTaboo')) q('#optTaboo').querySelectorAll('.h5-opt').forEach(b => b.onclick = () => { const v = b.dataset.v; const i = sel.taboo.indexOf(v); if (i >= 0) sel.taboo.splice(i, 1); else sel.taboo.push(v); b.classList.toggle('on', sel.taboo.includes(v)); });
    q('#qMinus').onclick = () => { sel.qty = Math.max(1, sel.qty - 1); upd(); };
    q('#qPlus').onclick = () => { sel.qty = Math.min(99, sel.qty + 1); upd(); };
    q('#optOk').onclick = () => { sel.note = q('#optNote').value.trim(); pushCart({ dishId: d.id, name: d.name, price: Ops.specPrice(d.price, sel.spec), qty: sel.qty, spec: sel.spec, method: sel.method, taboo: sel.taboo.join('/'), note: sel.note }); closeSheet(); toast('已加入 ' + d.name); };
  }
  function priceHint(d, spec) { const p = Ops.specPrice(d.price, spec); return p === d.price ? '' : (p > d.price ? '+' : '') + (p - d.price).toFixed(0); }
  function pushCart(line) {
    const key = [line.dishId, line.spec, line.method, line.taboo, line.note].join('|');
    const ex = st.cart.find(c => c.key === key);
    if (ex) ex.qty = Math.min(99, ex.qty + line.qty); else st.cart.push(Object.assign({ key }, line));
    refreshCartbar();
  }

  /* ---------- 购物车 ---------- */
  function openCart() {
    if (!st.cart.length) return toast('请先选择菜品');
    const sh = openSheet('<h3>确认订单</h3><div class="sub">' + esc(st.booth.tableName) + ' · ' + st.guests + ' 位' + (st.booth.order ? ' · 本次为加菜' : '') + '</div><div id="cartList">' +
      st.cart.map((c, i) => '<div class="h5-cart-item"><button class="h5-del" data-del="' + i + '">✕</button><div class="n"><b>' + esc(c.name) + '</b><span>' + esc([c.spec, c.method, c.taboo ? '忌口:' + c.taboo : '', c.note ? '备注:' + c.note : ''].filter(Boolean).join(' / ') || '标准') + '</span></div><div class="h5-stepper"><button data-m="' + i + '">−</button><b>' + c.qty + '</b><button data-p="' + i + '">＋</button></div><span class="p">' + fmt(c.price * c.qty) + '</span></div>').join('') + '</div>' +
      '<div class="h5-group" style="margin-top:12px"><div class="lbl">整单备注</div><input id="orderNote" placeholder="如：小朋友在，少辣；生日聚会（选填）" maxlength="80"></div>' +
      '<div class="h5-group"><div class="lbl">称呼（选填）</div><input id="orderName" placeholder="如：王先生 / 李女士" maxlength="12"></div>' +
      '<div class="foot"><div><div style="font-size:12px;color:#9a8b72">合计 ' + cartCount() + ' 件</div><div style="font-size:22px;font-weight:800;color:#b06f12">' + fmt(cartTotal()) + '</div></div><button class="h5-btn primary" id="submitOrder" style="flex:1;margin-left:12px">' + (st.booth.order ? '提交加菜 → 后厨' : '提交订单 → 后厨') + '</button></div>');
    const q = s => sh.querySelector(s);
    const redraw = () => { q('#cartList').innerHTML = st.cart.map((c, i) => '<div class="h5-cart-item"><button class="h5-del" data-del="' + i + '">✕</button><div class="n"><b>' + esc(c.name) + '</b><span>' + esc([c.spec, c.method, c.taboo ? '忌口:' + c.taboo : '', c.note ? '备注:' + c.note : ''].filter(Boolean).join(' / ') || '标准') + '</span></div><div class="h5-stepper"><button data-m="' + i + '">−</button><b>' + c.qty + '</b><button data-p="' + i + '">＋</button></div><span class="p">' + fmt(c.price * c.qty) + '</span></div>').join(''); bindQty(); const f = sh.querySelector('.foot'); f.querySelector('div div:first-child').textContent = '合计 ' + cartCount() + ' 件'; f.querySelector('div div:last-child').textContent = fmt(cartTotal()); };
    const bindQty = () => {
      q('#cartList').querySelectorAll('[data-p]').forEach(b => b.onclick = () => { st.cart[+b.dataset.p].qty = Math.min(99, st.cart[+b.dataset.p].qty + 1); redraw(); });
      q('#cartList').querySelectorAll('[data-m]').forEach(b => b.onclick = () => { const c = st.cart[+b.dataset.m]; c.qty -= 1; if (c.qty <= 0) st.cart.splice(+b.dataset.m, 1); redraw(); });
      q('#cartList').querySelectorAll('[data-del]').forEach(b => b.onclick = () => { st.cart.splice(+b.dataset.del, 1); redraw(); });
    };
    bindQty();
    q('#submitOrder').onclick = submitOrder;
  }
  async function submitOrder() {
    if (st.submitting || !st.cart.length) return;
    st.submitting = true;
    const btn = document.getElementById('submitOrder'); if (btn) { btn.disabled = true; btn.textContent = '提交中…'; }
    const payload = { code, guests: st.guests, items: st.cart.map(c => ({ dishId: c.dishId, qty: c.qty, spec: c.spec, method: c.method, taboo: c.taboo, note: c.note })), note: (document.getElementById('orderNote') || {}).value || '', name: (document.getElementById('orderName') || {}).value || '', terminal: '微信扫码' };
    try {
      const r = await api('/api/public/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      st.lastOrder = Object.assign({ tableName: st.booth.tableName, guests: st.guests, count: cartCount(), orderNote: payload.note }, r);
      const submitted = st.cart.slice(); st.cart = []; closeSheet();
      renderDone(submitted);
    } catch (e) { toast(e.message || '提交失败，请重试'); if (btn) { btn.disabled = false; btn.textContent = '提交订单 → 后厨'; } }
    st.submitting = false;
  }
  function renderDone(items) {
    st.view = 'done';
    const r = st.lastOrder;
    /* 提交后重新拉取桌台状态：已开台则后续为加菜 */
    api('/api/public/booth?code=' + encodeURIComponent(code)).then(b => { st.booth = b; }).catch(() => {});
    root.innerHTML = '<div class="h5-done"><div class="ok">' + (r.append ? '➕' : '✓') + '</div><h2>' + (r.append ? '加菜已送达后厨' : '订单已送达后厨') + '</h2><p>' + (r.printed && r.printed.ok ? '后厨分单已打印（' + esc((r.printed.depts || []).join(' / ')) + '），无需到前台确认' : (r.printed && r.printed.error ? '后厨打印机未响应，前台已收到订单：' + esc(r.printed.error) : '前台与后厨终端已实时收到订单')) + '</p>' +
      '<div class="card"><div class="r"><span>订单号</span><b>' + esc(r.no) + '</b></div><div class="r"><span>桌台</span><b>' + esc(r.tableName) + ' · ' + r.guests + ' 位</b></div>' + items.map(c => '<div class="r"><span>' + esc(c.name) + (c.spec ? '(' + esc(c.spec) + ')' : '') + (c.method || c.taboo || c.note ? ' · ' + esc([c.method, c.taboo ? '忌口' + c.taboo : '', c.note].filter(Boolean).join(' ')) : '') + '</span><b>×' + c.qty + '</b></div>').join('') + (r.orderNote ? '<div class="r"><span>备注</span><b style="max-width:60%;text-align:right">' + esc(r.orderNote) + '</b></div>' : '') + '<div class="r big"><span>本单金额</span><b>' + fmt(r.total) + '</b></div></div>' +
      '<button class="h5-btn primary" id="again" style="width:100%;max-width:320px">再加点菜</button><button class="h5-btn ghost" id="status" style="width:100%;max-width:320px">查看本单状态</button></div>';
    document.getElementById('again').onclick = () => { renderMenu(); };
    document.getElementById('status').onclick = async () => { try { const o = await api('/api/public/order?id=' + encodeURIComponent(r.orderId)); toast(o.status === 'dining' ? o.no + ' 用餐中 · 共 ' + o.items + ' 项 · ' + fmt(o.total) : o.no + ' ' + ({ paid: '已结账', refunded: '已退款' }[o.status] || o.status)); } catch (e) { toast(e.message); } };
    ready();
  }

  boot();
})();
