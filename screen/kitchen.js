/* 出品看板：按部门分栏展示用餐中订单，点击菜品划菜（服务端原子操作，所有终端同步）；WebSocket 推送即刷新 */
(function () {
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const st = { db: null, dept: '', ws: null, timer: null };
  const DISH_DEPT = {};

  function depts() {
    const s = (st.db.settings || {}).printers || {};
    const list = ((s.kitchen || []).map(p => p.dept)).filter(Boolean);
    (st.db.orders || []).forEach(o => (o.items || []).forEach(i => { if (DISH_DEPT[i.dishId]) list.push(DISH_DEPT[i.dishId]); }));
    return Array.from(new Set(list.length ? list : ['热菜', '凉菜', '海鲜', '主食', '酒水']));
  }
  function deptOf(it) { return DISH_DEPT[it.dishId] || '其他'; }
  function minutesSince(t) { if (!t) return 0; const d = new Date(String(t).replace(' ', 'T')); return isNaN(d) ? 0 : Math.floor((Date.now() - d.getTime()) / 60000); }
  function render() {
    if (!st.db) return;
    const all = depts();
    if (st.dept && all.indexOf(st.dept) < 0) st.dept = '';
    $('kStore').textContent = ((st.db.settings || {}).storeName || '') + ' · 出品看板';
    $('kTabs').innerHTML = [''].concat(all).map(d => '<button class="kit-tab' + (st.dept === d ? ' on' : '') + '" data-dept="' + esc(d) + '">' + (d ? esc(d) : '全部') + '</button>').join('');
    $('kTabs').querySelectorAll('.kit-tab').forEach(b => b.onclick = () => { st.dept = b.dataset.dept; render(); });
    const orders = (st.db.orders || []).filter(o => o.status === 'dining');
    let pending = 0;
    const cards = orders.map(o => {
      const tbl = ((st.db.tables || []).find(t => t.id === o.tableId) || {}).name || '-';
      const items = (o.items || []).filter(i => (i.qty - (i.returned || 0)) > 0 && (!st.dept || deptOf(i) === st.dept));
      if (!items.length) return '';
      const min = minutesSince(o.openTime || o.kotTime);
      const uncooked = items.filter(i => !i.cooked).length; pending += uncooked;
      return '<div class="kit-card' + (min >= 20 ? ' old' : '') + (uncooked === 0 ? ' done' : '') + '" data-order="' + esc(o.id) + '">' +
        '<div class="kit-head"><b>' + esc(tbl) + (o.mergedTo ? ' → ' + esc((((st.db.tables || []).find(t => t.id === (st.db.orders.find(x => x.id === o.mergedTo) || {}).tableId)) || {}).name || '并台') : '') + '</b><span>' + esc(o.no) + ' · ' + (o.guests || '-') + '位' + (o.source === 'scan' ? ' 📱' : o.source === 'mobile' ? ' 📲' : '') + ' · <i class="kit-timer">' + min + ' 分钟</i></span></div>' +
        (o.note ? '<div class="kit-note">📝 ' + esc(o.note) + '</div>' : '') +
        '<ul class="kit-items">' + items.map(i => '<li data-item="' + esc(i.uid) + '" class="' + (i.cooked ? 'marked' : '') + '"><span>' + esc(i.name) + (i.newLine ? ' <em style="font-size:1.6vh;color:#ff9f9f">加菜</em>' : '') + (i.spec ? ' · ' + esc(i.spec) : '') + (i.method ? ' · ' + esc(i.method) : '') + (i.taboo ? ' · ' + esc(i.taboo) : '') + (i.note ? '<s>备注：' + esc(i.note) + '</s>' : '') + '</span><em>×' + (i.qty - (i.returned || 0)) + '</em></li>').join('') + '</ul></div>';
    }).join('');
    $('kGrid').innerHTML = cards || '<div class="scr-empty" style="grid-column:1/-1">暂无待出品的订单</div>';
    $('kOrders').textContent = orders.length; $('kItems').textContent = pending;
    $('kStat').textContent = '更新于 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
    $('kGrid').querySelectorAll('li[data-item]').forEach(li => li.onclick = () => mark(li.closest('[data-order]').dataset.order, li.dataset.item, li.classList.contains('marked')));
    window.APP_READY = true;
  }
  async function mark(orderId, itemId, cooked) {
    try {
      const r = await fetch('/api/op', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'kot.marked', payload: { orderId, itemId, cooked: !cooked, user: '出品看板', terminal: '大屏' } }) }).then(x => x.json());
      if (!r || r.ok === false) toast((r && r.error) || '划菜失败');
    } catch (e) { toast('网络异常，划菜未同步'); }
  }
  let toastTimer = null;
  function toast(msg) { const el = $('scrToast'); el.textContent = msg; el.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 2000); }
  function applyDb(db) {
    st.db = db;
    Object.keys(DISH_DEPT).forEach(k => delete DISH_DEPT[k]);
    (db.dishes || []).forEach(d => { DISH_DEPT[d.id] = d.dept; });
    render();
  }
  async function load() {
    try { const r = await fetch('/api/db', { cache: 'no-store' }).then(x => x.json()); if (!r || !r.db) throw new Error('no db'); applyDb(r.db); }
    catch (e) { $('kGrid').innerHTML = '<div class="scr-empty" style="grid-column:1/-1">门店服务未连接，正在重试…</div>'; window.APP_READY = true; }
  }
  function connect() {
    try {
      st.ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws?kind=screen&name=' + encodeURIComponent('出品看板') + '&terminal=' + encodeURIComponent('大屏'));
      st.ws.onmessage = ev => { try { const m = JSON.parse(ev.data); if (m.type === 'db:changed' && m.db) applyDb(m.db); } catch (e) { /* 忽略 */ } };
      st.ws.onclose = () => setTimeout(connect, 3000);
      st.ws.onerror = () => { st.ws.close(); };
    } catch (e) { setTimeout(connect, 3000); }
  }
  function clock() { const d = new Date(); $('kClock').textContent = [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':'); }
  setInterval(clock, 1000); clock();
  setInterval(() => { if (st.db) render(); }, 30000);   /* 刷新订单时长 */
  load(); connect();
})();
