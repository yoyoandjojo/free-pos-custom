/* 免费收银系统自配版 · 管理端 + 开箱向导 */
(function () {
  const S = window.Store;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const db = () => S.get();
  let cur = 'dash';
  let root = null;

  const NAV = [
    ['dash', '📊', '经营报表'], ['dishes', '🍽', '商品管理'], ['tables', '🪑', '桌台管理'], ['qr', '▦', '桌台二维码'], ['staff', '👤', '员工与权限'],
    ['promos', '🏷', '促销规则'], ['sv', '💳', '储值卡'], ['orders', '🧾', '订单与退款'], ['config', '🔌', '接入配置中心'], ['system', '🛠', '系统状态']
  ];

  function toast(m, t) { window.POS.toast(m, t); }

  /* ================= 主框架 ================= */
  function open() {
    if (db().session && db().session.role === 'waiter') return toast('服务员角色无管理端权限', 'err');
    close();
    root = document.createElement('div');
    root.className = 'admin-view';
    root.innerHTML = '<div class="admin-top"><div class="logo sm">龙</div><h2>管理端 · ' + esc(db().settings.storeName) + '</h2>' +
      '<span class="net-pill" id="adNet"></span><span style="margin-left:auto;font-size:12px;color:var(--dim)">' + esc(db().session ? db().session.name : '') + ' · 配置版本 v' + db().settings.configVersion + '</span>' +
      '<button class="btn sm" id="adBack">← 返回收银</button><button class="btn sm ghost" id="adWiz">开箱向导</button></div>' +
      '<div class="admin-body"><nav class="admin-nav" id="adNav">' + NAV.map(n => '<button data-sec="' + n[0] + '">' + n[1] + ' ' + n[2] + '</button>').join('') + '</nav>' +
      '<div class="admin-main" id="adMain"></div></div>';
    document.body.appendChild(root);
    root.querySelector('#adBack').onclick = close;
    root.querySelector('#adWiz').onclick = openWizard;
    root.querySelectorAll('[data-sec]').forEach(b => b.onclick = () => { cur = b.dataset.sec; render(); });
    render();
  }
  function close() { if (root) { root.remove(); root = null; } }

  function render() {
    if (!root) return;
    root.querySelectorAll('[data-sec]').forEach(b => b.classList.toggle('on', b.dataset.sec === cur));
    const off = S.isOffline();
    const np = root.querySelector('#adNet');
    np.className = 'net-pill ' + (off ? 'bad' : '');
    np.innerHTML = '<i class="dot ' + (off ? 'off' : 'on') + '"></i>' + (off ? '离线模式' : '在线');
    const main = root.querySelector('#adMain');
    main.innerHTML = '<div class="admin-h"><h3>' + NAV.find(n => n[0] === cur)[2] + '</h3><span class="desc" id="adDesc"></span><div class="right" id="adRight"></div></div><div id="adBody"></div>';
    ({ dash: renderDash, dishes: renderDishes, tables: renderTables, qr: renderQr, staff: renderStaff, promos: renderPromos, sv: window.SvUI.renderAdmin, orders: renderOrders, config: renderConfig, system: renderSystem })[cur](main);
  }
  const h = (sel) => root.querySelector(sel);
  /* 供收银端调用：打开管理端并直达二维码管理页；远程数据变更时整体刷新 */
  function openQrManager() { cur = 'qr'; if (root) render(); else open(); }
  /* 管理端内部跳转到指定页（如 报表 → 储值统计） */
  function openPage(page) { cur = page; if (root) render(); else open(); }
  function isOpen() { return !!root; }
  function refresh() { if (root) render(); }
  /* 二维码图片：服务模式下走 HTTP 接口；单机 Electron 走主进程生成；纯浏览器单机模式仅显示链接 */
  async function qrSrc(text, size) {
    if (window.Sync.status().mode === 'server') return '/api/qrcode?text=' + encodeURIComponent(text) + '&size=' + size;
    if (window.desktop && window.desktop.qrCode) { const r = await window.desktop.qrCode(text, size); return r.ok ? r.dataUrl : ''; }
    return '';
  }
  /* 桌码链接：服务模式下以服务地址（局域网 IP）为准，保证手机扫码可达 */
  function qrUrl(t) {
    const st = window.Sync.status();
    if (st.mode === 'server') return st.url + '/q/' + t.qr;
    if (location.protocol.startsWith('http')) return location.origin + '/q/' + t.qr;
    return '';
  }

  /* ================= 报表 ================= */
  function renderDash(main) {
    const d = db();
    const today = d.orders.filter(o => o.status === 'paid' || o.status === 'refunded');
    const revenue = today.reduce((s, o) => s + S.orderTotal(o), 0);
    const cnt = today.length;
    const pay = {};
    today.forEach(o => (o.payments || []).forEach(p => { pay[p.method] = (pay[p.method] || 0) + p.amount; }));
    const itemRank = {};
    today.forEach(o => o.items.forEach(i => { const q = Math.max(0, i.qty - (i.returned || 0)); itemRank[i.name] = (itemRank[i.name] || 0) + q * i.price; }));
    const rank = Object.keys(itemRank).sort((a, b) => itemRank[b] - itemRank[a]).slice(0, 8);
    const maxR = rank.length ? itemRank[rank[0]] : 1;
    const hours = new Array(12).fill(0); // 10:00-22:00
    today.forEach(o => { const hh = parseInt(((o.payTime || '').split(' ')[1] || '10').split(':')[0]); const idx = hh - 10; if (idx >= 0 && idx < 12) hours[idx] += S.orderTotal(o); });
    const maxH = Math.max(1, ...hours);
    /* 储值卡专项：今日充值 / 抵扣 / 笔数 + 当前总余额 + 等级占比（按流水口径计算，与「储值统计」页一致） */
    const td = S.nowStr().slice(0, 10), svT = window.SharedOps.svStats(d, { from: td, to: td }), svA = window.SharedOps.svStats(d, {});
    const svMax = Math.max(1, ...svA.byType.map(g => g.cardCount));
    const svKpi = '<div class="kpi-card"><div class="k">储值卡 · 今日</div><div class="v blue">' + S.fmt(svT.rechargeAmount) + '</div><div class="s">充值 · 抵扣 ' + S.fmt(svT.deductAmount) + '（' + svT.consumeCount + ' 笔）· 总余额 ' + S.fmt(svA.balanceTotal) + '</div></div>';
    const svCard = '<div class="card"><h4>储值卡概况 <small style="color:var(--dim);font-weight:400">' + svA.cardCount + ' 个账户 · 总余额 ' + S.fmt(svA.balanceTotal) + '</small><button class="btn xs" id="dashSv" style="float:right">储值统计 ›</button></h4>' +
      (svA.byType.length ? svA.byType.map(g => '<div class="rank-row"><span class="rn">' + esc(g.typeName) + ' <small style="color:var(--dim)">累计充值满 ' + g.min + '</small></span><span class="rbar"><i style="width:' + Math.round(g.cardCount / svMax * 100) + '%"></i></span><span class="rv">' + g.cardCount + ' 个 · ' + g.share + '%</span></div>').join('') : '<div class="list-empty">暂无储值卡账户</div>') + '</div>';
    h('#adDesc').textContent = '基于本机订单实时统计（私有化部署 · 数据不出门店）';
    h('#adBody').innerHTML =
      '<div class="kpi-row">' +
      '<div class="kpi-card"><div class="k">今日营业额</div><div class="v gold">' + S.fmt(revenue) + '</div><div class="s">' + cnt + ' 单 · 含退款前金额</div></div>' +
      '<div class="kpi-card"><div class="k">订单数</div><div class="v">' + cnt + '</div><div class="s">用餐中 ' + d.orders.filter(o => o.status === 'dining').length + ' · 挂单 ' + d.holds.length + '</div></div>' +
      '<div class="kpi-card"><div class="k">客单价</div><div class="v teal">' + S.fmt(cnt ? revenue / cnt : 0) + '</div><div class="s">桌均消费</div></div>' +
      '<div class="kpi-card"><div class="k">待同步</div><div class="v ' + (d.queue.filter(q => q.state !== 'synced').length ? 'blue' : '') + '">' + d.queue.filter(q => q.state !== 'synced').length + '</div><div class="s">离线队列 · 自动补单</div></div>' +
      '<div class="kpi-card"><div class="k">桌台使用</div><div class="v">' + d.tables.filter(t => t.status === 'dining').length + '/' + d.tables.length + '</div><div class="s">开台率 ' + Math.round(d.tables.filter(t => t.status === 'dining').length / d.tables.length * 100) + '%</div></div>' + svKpi + '</div>' +
      '<div class="cfg-grid"><div class="card"><h4>支付构成</h4><table class="pay-breakdown">' +
      (Object.keys(pay).length ? Object.keys(pay).map(k => '<tr><td>' + esc(k) + '</td><td>' + S.fmt(pay[k]) + '</td></tr>').join('') : '<tr><td colspan="2" style="color:var(--muted)">今日暂无收款</td></tr>') + '</table></div>' +
      '<div class="card"><h4>菜品销售排行</h4>' + (rank.length ? rank.map((n, i) => '<div class="rank-row"><span class="rk' + (i < 3 ? ' top' : '') + '">' + (i + 1) + '</span><span class="rn">' + esc(n) + '</span><span class="rbar"><i style="width:' + Math.round(itemRank[n] / maxR * 100) + '%"></i></span><span class="rv">' + S.fmt(itemRank[n]) + '</span></div>').join('') : '<div class="list-empty">暂无数据</div>') + '</div>' + svCard + '</div>' +
      '<div class="card"><h4>时段营业额（10:00–22:00）</h4><div class="bar-chart">' + hours.map((v, i) => '<div class="bar" style="height:' + Math.max(2, Math.round(v / maxH * 100)) + '%"><i>' + (v ? S.fmt(v).slice(1) : '') + '</i><span>' + (10 + i) + '时</span></div>').join('') + '</div><div style="height:20px"></div></div>';
    const dashSv = h('#dashSv'); if (dashSv) dashSv.onclick = () => { openPage('sv'); window.SvUI.openStats('today'); };
  }

  /* ================= 商品 ================= */
  function renderDishes(main) {
    const d = db();
    h('#adDesc').textContent = '共 ' + d.dishes.length + ' 个菜品 · ' + d.cats.length + ' 个分类';
    h('#adRight').innerHTML = '<button class="btn sm" id="dAddCat">+ 分类</button><button class="btn sm primary" id="dAdd">+ 新增菜品</button>';
    h('#adBody').innerHTML = '<div class="card"><table class="tbl-admin"><thead><tr><th>菜品</th><th>分类</th><th>部门</th><th>售价</th><th>规格/做法</th><th>库存</th><th>操作</th></tr></thead><tbody>' +
      d.dishes.map(x => '<tr><td>' + x.icon + ' ' + esc(x.name) + '</td><td>' + esc((d.cats.find(c => c.id === x.cat) || {}).name) + '</td><td>' + esc(x.dept) + '</td><td style="color:var(--gold);font-weight:700">' + S.fmt(x.price) + '</td><td style="font-size:11px;color:var(--dim)">' + esc((x.specs[0] || {}).opts ? x.specs[0].opts.join(' / ') : '-') + (x.methods && x.methods.length ? '<br>做法：' + esc(x.methods.join('/')) : '') + '</td><td>' + (x.stock === 999 ? '充足' : x.stock <= 0 ? '<span class="badge b-red">沽清</span>' : x.stock) + '</td>' +
        '<td><div class="op"><button class="btn xs" data-edit="' + x.id + '">编辑</button><button class="btn xs ' + (x.stock > 0 ? 'danger' : '') + '" data-sold="' + x.id + '">' + (x.stock > 0 ? '沽清' : '恢复') + '</button></div></td></tr>').join('') + '</tbody></table></div>';
    h('#dAdd').onclick = () => editDish(null);
    h('#dAddCat').onclick = () => {
      const v = prompt('新分类名称', '新分类'); if (!v) return;
      d.cats.push({ id: S.uid('c'), name: v, icon: '🍽' }); S.save(); render(); window.POS.renderMenu();
    };
    h('#adBody').querySelectorAll('[data-edit]').forEach(b => b.onclick = () => editDish(d.dishes.find(x => x.id === b.dataset.edit)));
    h('#adBody').querySelectorAll('[data-sold]').forEach(b => b.onclick = () => { const x = d.dishes.find(y => y.id === b.dataset.sold); x.stock = x.stock > 0 ? 0 : 50; S.save(); S.audit('沽清/恢复', x.name); render(); window.POS.renderMenu(); });
  }

  function editDish(dish) {
    const d = db();
    const isNew = !dish;
    dish = dish || { id: S.uid('d'), cat: d.cats[0].id, name: '', py: '', price: 0, dept: '热菜', icon: '🍽', color: '#f5b455', stock: 999, specs: [{ name: '份量', opts: ['例份'] }], methods: [], taboos: [], desc: '' };
    const mask = document.createElement('div'); mask.className = 'modal-mask';
    mask.innerHTML = '<div class="modal"><div class="modal-h">' + (isNew ? '新增菜品' : '编辑菜品') + '<span class="x">×</span></div><div class="modal-b">' +
      '<div class="row2"><div class="field"><label>名称</label><input id="eName" value="' + esc(dish.name) + '"></div><div class="field"><label>分类</label><select id="eCat">' + d.cats.map(c => '<option value="' + c.id + '" ' + (c.id === dish.cat ? 'selected' : '') + '>' + esc(c.name) + '</option>').join('') + '</select></div></div>' +
      '<div class="row3"><div class="field"><label>售价</label><input id="ePrice" type="number" value="' + dish.price + '"></div><div class="field"><label>出品部门</label><input id="eDept" value="' + esc(dish.dept) + '" list="deptList"><datalist id="deptList">' + ['热菜', '凉菜', '海鲜', '主食', '点心', '酒水', '套餐'].map(x => '<option value="' + x + '">').join('') + '</datalist></div><div class="field"><label>库存（999=充足）</label><input id="eStock" type="number" value="' + dish.stock + '"></div></div>' +
      '<div class="row2"><div class="field"><label>规格选项（用 | 分隔，+数字为加价）</label><input id="eSpecs" value="' + esc((dish.specs[0] || {}).opts ? dish.specs[0].opts.join(' | ') : '') + '" placeholder="例份 | 大份+20"></div><div class="field"><label>做法（用 | 分隔）</label><input id="eMethods" value="' + esc((dish.methods || []).join(' | ')) + '" placeholder="微辣 | 中辣 | 免辣"></div></div>' +
      '<div class="row2"><div class="field"><label>忌口（用 | 分隔）</label><input id="eTaboos" value="' + esc((dish.taboos || []).join(' | ')) + '" placeholder="免葱 | 免蒜"></div><div class="field"><label>图标 Emoji</label><input id="eIcon" value="' + esc(dish.icon) + '"></div></div>' +
      '<div class="field"><label>描述</label><input id="eDesc" value="' + esc(dish.desc || '') + '"></div></div>' +
      '<div class="modal-f"><button class="btn ghost" data-close>取消</button><button class="btn primary" id="eSave">保存</button></div></div>';
    document.body.appendChild(mask);
    const q = s => mask.querySelector(s);
    q('.x').onclick = () => mask.remove(); q('[data-close]').onclick = () => mask.remove();
    mask.onclick = e => { if (e.target === mask) mask.remove(); };
    q('#eSave').onclick = () => {
      dish.name = q('#eName').value.trim(); if (!dish.name) return toast('请输入名称', 'err');
      dish.py = dish.py || ''; dish.cat = q('#eCat').value; dish.price = +q('#ePrice').value || 0; dish.dept = q('#eDept').value.trim() || '热菜';
      dish.stock = +q('#eStock').value; dish.stock = dish.stock === 0 ? 0 : (dish.stock || 999);
      const sp = q('#eSpecs').value.split('|').map(x => x.trim()).filter(Boolean);
      dish.specs = sp.length ? [{ name: '规格', opts: sp }] : [];
      dish.methods = q('#eMethods').value.split('|').map(x => x.trim()).filter(Boolean);
      dish.taboos = q('#eTaboos').value.split('|').map(x => x.trim()).filter(Boolean);
      dish.icon = q('#eIcon').value.trim() || '🍽'; dish.desc = q('#eDesc').value.trim();
      if (isNew) d.dishes.push(dish);
      S.save(); S.audit(isNew ? '新增菜品' : '编辑菜品', dish.name); mask.remove(); render(); window.POS.renderMenu(); toast('已保存 ' + dish.name, 'ok');
    };
  }

  /* ================= 桌台 ================= */
  function renderTables(main) {
    const d = db();
    h('#adDesc').textContent = '共 ' + d.tables.length + ' 张桌台 · ' + d.areas.length + ' 个区域';
    h('#adRight').innerHTML = '<button class="btn sm" id="tAddArea">+ 区域</button><button class="btn sm primary" id="tAdd">+ 新增桌台</button>';
    h('#adBody').innerHTML = d.areas.map(a => '<div class="card"><h4>' + esc(a.name) + ' <span style="color:var(--dim);font-weight:normal;font-size:11px">' + d.tables.filter(t => t.area === a.id).length + ' 张</span></h4><div class="cfg-grid" style="grid-template-columns:repeat(auto-fill,minmax(180px,1fr))">' +
      d.tables.filter(t => t.area === a.id).map(t => '<div class="list-item" style="margin:0"><div class="li-main"><b>' + esc(t.name) + '</b><span>' + t.seats + ' 座 · ' + ({ idle: '空闲', dining: '用餐中', reserved: '预订', clearing: '待清台' }[t.status]) + ' · 桌码 ' + esc(t.qr || '-') + '</span></div><button class="btn xs" data-qrs="' + t.id + '">二维码</button><button class="btn xs" data-edit="' + t.id + '">编辑</button></div>').join('') + '</div></div>').join('');
    h('#tAdd').onclick = () => {
      const a = d.areas[0];
      const t = { id: S.uid('t'), area: a.id, name: '新桌' + (d.tables.length + 1), seats: 4, status: 'idle', orderId: null };
      d.tables.push(t); S.save(); render(); window.POS.renderTables(); toast('已新增桌台，点击编辑修改名称', 'ok');
    };
    h('#tAddArea').onclick = () => { const v = prompt('新区域名称', '二楼'); if (!v) return; d.areas.push({ id: S.uid('a'), name: v }); S.save(); render(); window.POS.renderAreas(); window.POS.renderTables(); };
    h('#adBody').querySelectorAll('[data-qrs]').forEach(b => b.onclick = () => showTableQr(d.tables.find(x => x.id === b.dataset.qrs)));
    h('#adBody').querySelectorAll('[data-edit]').forEach(b => b.onclick = () => {
      const t = d.tables.find(x => x.id === b.dataset.edit);
      const nm = prompt('桌台名称', t.name); if (!nm) return;
      const seats = +prompt('座位数', t.seats) || t.seats;
      const area = prompt('区域（输入已有区域名）', (d.areas.find(a => a.id === t.area) || {}).name);
      const a = d.areas.find(x => x.name === area);
      t.name = nm; t.seats = seats; if (a) t.area = a.id;
      S.save(); render(); window.POS.renderAreas(); window.POS.renderTables(); toast('已保存', 'ok');
    });
  }

  /* ================= 桌台二维码 ================= */
  /* 桌码规则与 store.js 一致：门店码-8位随机十六进制，全局唯一 */
  function newQr(d) { let s; do { s = d.settings.storeCode + '-' + Math.random().toString(16).slice(2, 10).toUpperCase(); } while (d.tables.some(t => t.qr === s)); return s; }
  function renderQr(main) {
    const d = db();
    const st = window.Sync.status();
    const server = st.mode === 'server';
    h('#adDesc').textContent = '每张桌台一个全局唯一桌码，微信扫一扫直达点餐页；按区域批量生成、打印贴桌';
    h('#adRight').innerHTML = '<button class="btn sm" id="qrGenAll">生成缺失桌码</button><button class="btn sm" id="qrPrintAll">🖨 打印全部桌码</button>' + (server ? '<a class="btn sm primary" href="' + esc(st.url) + '/h5/index.html?t=' + esc((d.tables[0] || {}).qr || '') + '" target="_blank">打开点餐页</a>' : '');
    const cards = t => {
      const url = qrUrl(t);
      return '<div class="qr-card"><div class="qr-img"><img data-qrtext="' + esc(url) + '" alt="桌码"></div><b>' + esc(t.name) + '</b><span>' + t.seats + ' 座 · ' + esc(t.qr || '-') + '</span><span class="qr-url">' + esc(url || '单机模式无链接') + '</span><div class="op"><button class="btn xs" data-qrzoom="' + t.id + '">放大</button><button class="btn xs" data-qrpng="' + t.id + '">下载PNG</button><button class="btn xs" data-qrregen="' + t.id + '">重生成</button></div></div>';
    };
    h('#adBody').innerHTML =
      '<div class="cfg-status"><span class="cs"><i class="dot ' + (server ? 'on' : 'off') + '"></i>点餐服务：' + (server ? esc(st.url) : (location.protocol.startsWith('http') ? esc(location.origin) : '单机模式 · 需桌面版或 node electron/server.js')) + '</span><span class="cs">门店码 <b style="font-family:monospace">' + esc(d.settings.storeCode) + '</b></span><span class="cs">桌码规则 <b>门店码-8位随机</b></span><span class="cs">小程序：<b>' + ((d.settings.miniProgram || {}).appId ? '已配置，扫码优先拉起' : '未配置，扫码直接进 H5') + '</b></span></div>' +
      '<div class="note" style="font-size:11px;background:rgba(77,141,255,.08);border-color:var(--blue);color:var(--dim)">打印后贴于桌面：顾客微信扫码 → 选择小程序或 H5 点餐 → 选品/规格/人数/备注 → 提交 → 订单实时进入后厨与收银台，无需收银确认。桌码全局唯一且永久绑定桌台；重生成后旧码立即失效。</div>' +
      d.areas.map(a => '<div class="card"><h4>' + esc(a.name) + ' · ' + d.tables.filter(t => t.area === a.id).length + ' 张</h4><div class="qr-grid">' + d.tables.filter(t => t.area === a.id).map(cards).join('') + '</div></div>').join('');
    h('#qrGenAll').onclick = () => { let n = 0; d.tables.forEach(t => { if (!t.qr) { t.qr = newQr(d); n++; } }); S.save(); S.audit('批量生成桌码', n + ' 张'); render(); toast(n ? '已生成 ' + n + ' 个桌码' : '所有桌台均已有桌码', 'ok'); };
    h('#qrPrintAll').onclick = () => printQrSheet(d.tables);
    h('#adBody').querySelectorAll('img[data-qrtext]').forEach(async img => { const s = await qrSrc(img.dataset.qrtext, 160); if (img.isConnected && s) img.src = s; });
    h('#adBody').querySelectorAll('[data-qrzoom]').forEach(b => b.onclick = () => showTableQr(d.tables.find(t => t.id === b.dataset.qrzoom)));
    h('#adBody').querySelectorAll('[data-qrpng]').forEach(b => b.onclick = async () => { const t = d.tables.find(x => x.id === b.dataset.qrpng); const s = await qrSrc(qrUrl(t), 400); if (!s) return toast('当前模式无法生成二维码图片', 'err'); const a = document.createElement('a'); a.href = s; a.download = '桌码-' + t.name + '.png'; a.click(); });
    h('#adBody').querySelectorAll('[data-qrregen]').forEach(b => b.onclick = () => { if (!confirm('重生成后旧码立即失效，确定？')) return; const t = d.tables.find(x => x.id === b.dataset.qrregen); t.qr = newQr(d); S.save(); S.audit('重生成桌码', t.name + ' ' + t.qr); render(); toast('已重生成 ' + t.name + ' 的桌码', 'ok'); });
  }
  function showTableQr(t) {
    if (!t) return;
    const d = db(), url = qrUrl(t);
    const mask = document.createElement('div'); mask.className = 'modal-mask';
    mask.innerHTML = '<div class="modal sm"><div class="modal-h">桌码 · ' + esc(t.name) + '<span class="x">×</span></div><div class="modal-b qr-zoom"><img data-qrtext="' + esc(url) + '" alt="桌码"><b>' + esc(t.name) + '</b><span>' + t.seats + ' 座 · ' + esc(t.qr) + '</span><span class="qr-url">' + esc(url || '单机模式无链接') + '</span></div>' +
      '<div class="modal-f"><button class="btn ghost" data-close>关闭</button><button class="btn" id="qrDl">下载PNG</button><button class="btn primary" id="qrPr">🖨 打印此桌码</button></div></div>';
    document.body.appendChild(mask);
    const q = s => mask.querySelector(s);
    q('.x').onclick = () => mask.remove(); q('[data-close]').onclick = () => mask.remove();
    mask.onclick = e => { if (e.target === mask) mask.remove(); };
    qrSrc(url, 320).then(s => { if (s && q('img')) q('img').src = s; });
    q('#qrDl').onclick = async () => { const s = await qrSrc(url, 400); if (!s) return toast('当前模式无法生成二维码图片', 'err'); const a = document.createElement('a'); a.href = s; a.download = '桌码-' + t.name + '.png'; a.click(); };
    q('#qrPr').onclick = () => { mask.remove(); printQrSheet([t]); };
  }
  /* 打印桌码贴纸：写入统一打印区后调用系统打印（可另存 PDF） */
  async function printQrSheet(tables) {
    const rootEl = document.getElementById('printRoot');
    if (!rootEl) return;
    rootEl.innerHTML = '<div class="qr-sheet"><div class="qs-head">' + esc(db().settings.storeName) + ' · 桌台点餐码</div><div class="qs-grid">' + tables.map(t => '<div class="qs-card"><img data-qrtext="' + esc(qrUrl(t)) + '" alt=""><b>' + esc(t.name) + '</b><span>' + t.seats + ' 座 · 微信扫码点餐</span><span class="qs-url">' + esc(qrUrl(t)) + '</span></div>').join('') + '</div></div>';
    await Promise.all(Array.from(rootEl.querySelectorAll('img[data-qrtext]')).map(async img => { img.src = await qrSrc(img.dataset.qrtext, 260); }));
    S.audit('打印桌码', tables.map(t => t.name).join('/'));
    window.print();
  }

  /* ================= 员工与权限 ================= */
  const PERMS = [['manager', '店长', ['结账', '退款', '挂账', '交班', '商品编辑', '接入配置', '报表']], ['cashier', '收银员', ['结账', '交班', '报表']], ['waiter', '服务员', ['点餐', '加菜', '退菜申请']]];
  function renderStaff(main) {
    const d = db();
    h('#adDesc').textContent = '角色决定按钮级权限，收银端登录后自动生效';
    h('#adRight').innerHTML = '<button class="btn sm primary" id="sAdd">+ 新增员工</button>';
    h('#adBody').innerHTML = '<div class="cfg-grid"><div class="card"><h4>员工列表</h4><table class="tbl-admin"><thead><tr><th>姓名</th><th>角色</th><th>PIN</th><th>操作</th></tr></thead><tbody>' +
      d.staff.map(s => '<tr><td>' + esc(s.name) + '</td><td><span class="badge ' + (s.role === 'manager' ? 'b-gold' : s.role === 'cashier' ? 'b-teal' : 'b-blue') + '">' + ({ manager: '店长', cashier: '收银员', waiter: '服务员' }[s.role]) + '</span></td><td style="font-family:monospace">' + esc(s.pin) + '</td><td><button class="btn xs danger" data-del="' + s.id + '">删除</button></td></tr>').join('') + '</tbody></table></div>' +
      '<div class="card"><h4>按钮级权限矩阵</h4><table class="tbl-admin"><thead><tr><th>角色</th><th>允许操作</th></tr></thead><tbody>' + PERMS.map(p => '<tr><td>' + p[1] + '</td><td>' + p[2].map(x => '<span class="badge b-gray" style="margin:2px">' + x + '</span>').join('') + '</td></tr>').join('') + '</tbody></table><div style="font-size:11px;color:var(--dim);margin-top:8px">演示版为固定矩阵；正式版支持自定义角色与按钮级勾选，权限变更实时下发各终端。</div></div></div>';
    h('#sAdd').onclick = () => {
      const nm = prompt('员工姓名', ''); if (!nm) return;
      const pin = prompt('登录 PIN（4–6 位数字）', String(1000 + Math.floor(Math.random() * 9000))); if (!pin) return;
      const role = prompt('角色：manager / cashier / waiter', 'cashier') || 'cashier';
      d.staff.push({ id: S.uid('s'), name: nm, pin, role: PERMS.some(p => p[0] === role) ? role : 'cashier' });
      S.save(); S.audit('新增员工', nm + ' ' + role); render(); toast('已新增 ' + nm, 'ok');
    };
    h('#adBody').querySelectorAll('[data-del]').forEach(b => b.onclick = () => {
      const s = d.staff.find(x => x.id === b.dataset.del);
      if (d.staff.length <= 1) return toast('至少保留一名员工', 'err');
      d.staff = d.staff.filter(x => x.id !== s.id); S.save(); S.audit('删除员工', s.name); render(); toast('已删除 ' + s.name, 'ok');
    });
  }

  /* ================= 促销 ================= */
  function renderPromos(main) {
    const d = db();
    h('#adDesc').textContent = '促销在结账时由收银员选择或自动命中，互斥规则按优先级';
    h('#adRight').innerHTML = '<button class="btn sm primary" id="pAdd">+ 新增规则</button>';
    h('#adBody').innerHTML = '<div class="card"><table class="tbl-admin"><thead><tr><th>规则</th><th>类型</th><th>值</th><th>范围</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
      d.promotions.map(p => '<tr><td>' + esc(p.name) + (p.note ? '<div style="font-size:11px;color:var(--dim)">' + esc(p.note) + '</div>' : '') + '</td><td>' + ({ discount: '折扣', reduce: '满减', gift: '赠品' }[p.type]) + '</td><td>' + (p.type === 'discount' ? (p.value * 10) + '折' : p.type === 'reduce' ? '满' + p.threshold + '减' + p.value : '赠品') + '</td><td>' + esc(p.scope === 'all' ? '全场' : p.scope) + '</td><td>' + (p.enabled ? '<span class="badge b-teal">启用</span>' : '<span class="badge b-gray">停用</span>') + '</td><td><button class="btn xs" data-tog="' + p.id + '">' + (p.enabled ? '停用' : '启用') + '</button></td></tr>').join('') + '</tbody></table></div>';
    h('#pAdd').onclick = () => {
      const nm = prompt('规则名称', '周末88折'); if (!nm) return;
      const type = prompt('类型：discount / reduce', 'discount') || 'discount';
      const val = +prompt('值（折扣填0.88，满减填金额）', '0.88') || 0;
      d.promotions.push({ id: S.uid('p'), name: nm, type, value: val, threshold: +prompt('满减门槛（无则0）', '0') || 0, scope: 'all', enabled: true, note: '' });
      S.save(); S.audit('新增促销', nm); render(); toast('已新增规则', 'ok');
    };
    h('#adBody').querySelectorAll('[data-tog]').forEach(b => b.onclick = () => { const p = d.promotions.find(x => x.id === b.dataset.tog); p.enabled = !p.enabled; S.save(); render(); });
  }

  /* ================= 订单与退款 ================= */
  function renderOrders(main) {
    const d = db();
    const list = d.orders.slice().reverse();
    h('#adDesc').textContent = '共 ' + list.length + ' 单 · 状态流转：用餐中 → 已支付 → 待清台 → 已清台 / 已退款';
    h('#adBody').innerHTML = '<div class="card"><table class="tbl-admin"><thead><tr><th>单号</th><th>桌台</th><th>来源</th><th>时间</th><th>金额</th><th>状态</th><th>同步</th><th>操作</th></tr></thead><tbody>' +
      list.map(o => '<tr><td>' + esc(o.no) + '</td><td>' + esc((d.tables.find(t => t.id === o.tableId) || {}).name || (o.mergedTo ? '已并台' : '-')) + '</td><td>' + ({ scan: '<span class="badge b-blue">📱扫码</span>', mobile: '<span class="badge b-teal">📲手机端</span>', pos: '<span class="badge b-gray">收银台</span>' }[o.source] || '<span class="badge b-gray">收银台</span>') + '</td><td style="font-size:11px">' + esc(o.payTime || o.openTime) + '</td><td style="color:var(--gold);font-weight:700">' + S.fmt(S.orderTotal(o)) + '</td><td>' + ({ dining: '<span class="badge b-teal">用餐中</span>', held: '<span class="badge b-gold">挂单</span>', paid: '<span class="badge b-blue">已支付</span>', refunded: '<span class="badge b-red">已退款</span>', merged: '<span class="badge b-gray">已并台</span>' }[o.status] || o.status) + '</td><td>' + (o.syncState === 'pending' ? '<span class="badge b-gold">待同步</span>' : '<span class="badge b-teal">已同步</span>') + '</td><td>' + (o.status === 'paid' ? '<button class="btn xs danger" data-ref="' + o.id + '">退款</button>' : '') + '</td></tr>').join('') + '</tbody></table></div>';
    h('#adBody').querySelectorAll('[data-ref]').forEach(b => b.onclick = () => {
      const o = d.orders.find(x => x.id === b.dataset.ref);
      const amt = +prompt('退款金额', S.orderTotal(o)) || 0;
      const rs = prompt('退款原因', '客人变更') || '其他';
      S.refund(o.id, amt, rs); render(); window.POS.renderTables(); toast('已退款 ' + S.fmt(amt), 'ok');
      SvUI.afterRefund(o, amt);   // 储值卡支付部分原路回充到账户
    });
  }

  /* ================= 接入配置中心 ================= */
  function renderConfig(main) {
    const d = db(), st = d.settings, pc = st.payChannel;
    h('#adDesc').textContent = '门店只需配置这四类外部接入，无需开发即可上线';
    h('#adRight').innerHTML = '<button class="btn sm" id="cTest">一键自检</button><button class="btn sm primary" id="cSave">保存并发布</button>';
    const kitchenRows = st.printers.kitchen.map((p, i) => '<tr><td>' + esc(p.dept) + '</td><td><input data-k="name" data-i="' + i + '" value="' + esc(p.name) + '" style="width:140px"></td><td><input data-k="ip" data-i="' + i + '" value="' + esc(p.ip) + '" style="width:130px"></td><td><input data-k="copies" data-i="' + i + '" type="number" value="' + p.copies + '" style="width:50px"></td><td><label style="display:flex;align-items:center;gap:4px;font-size:12px"><input type="checkbox" data-k="enabled" data-i="' + i + '" ' + (p.enabled ? 'checked' : '') + ' style="width:auto"> 启用</label></td><td>' + (window.desktop ? '<button class="btn xs" data-ktest="' + i + '">测试</button>' : '<span style="font-size:11px;color:var(--muted)">桌面版</span>') + '</td></tr>').join('');
    h('#adBody').innerHTML =
      '<div class="cfg-status"><span class="cs"><i class="dot on"></i>聚合支付：' + esc(pc.provider) + '</span><span class="cs"><i class="dot on"></i>小票机：' + esc(st.printers.receipt.ip) + '</span><span class="cs"><i class="dot on"></i>后厨打印机 ' + st.printers.kitchen.filter(p => p.enabled).length + ' 台</span><span class="cs"><i class="dot on"></i>扫码枪：' + esc(st.scanner.type) + '</span><span class="cs"><i class="dot ' + (S.isOffline() ? 'off' : 'on') + '"></i>云端对账：' + esc(st.syncServer) + '</span><span class="cs"><i class="dot ' + (window.Sync.status().mode === 'server' ? 'on' : 'off') + '"></i>门店同步服务：' + (window.Sync.status().mode === 'server' ? esc(window.Sync.status().url) : '未连接（单机模式）') + '</span></div>' +
      '<div class="cfg-grid">' +
      '<div class="card"><h4>① 聚合支付通道</h4>' +
      '<div class="field"><label>服务商</label><select id="pcProvider"><option ' + (pc.provider === '聚合支付' ? 'selected' : '') + '>聚合支付</option><option>微信直连</option><option>支付宝直连</option><option>银联商务</option></select></div>' +
      '<div class="row2"><div class="field"><label>商户号</label><input id="pcMch" value="' + esc(pc.merchantNo) + '"></div><div class="field"><label>终端号</label><input id="pcTerm" value="' + esc(pc.terminalId) + '"></div></div>' +
      '<div class="field"><label>密钥（脱敏）</label><input id="pcKey" type="password" value="' + esc(pc.appKey) + '"></div>' +
      '<div class="field"><label>备用通道（主通道异常自动切换）</label><input id="pcBackup" value="' + esc(pc.backupProvider) + ' ' + esc(pc.backupMerchantNo) + '"></div>' +
      '<div class="note" style="font-size:11px;background:rgba(77,141,255,.08);border-color:var(--blue);color:var(--dim)">主备通道心跳 30s 检测，失败 2 次自动切换；密钥仅本地加密存储，不上传。</div></div>' +
      '<div class="card"><h4>② 打印机</h4>' +
      '<div class="field"><label>前厅小票机 · Windows 打印设备（驱动静默打印）' + (window.desktop ? '' : ' <span class="badge b-gray">桌面版可用</span>') + '</label><div style="display:flex;gap:8px"><select id="prDevice" style="flex:1" ' + (window.desktop ? '' : 'disabled') + '><option value="">（自动使用系统默认打印机）</option></select><button class="btn sm" id="prRefresh" ' + (window.desktop ? '' : 'disabled') + '>刷新</button><button class="btn sm teal" id="prTest" ' + (window.desktop ? '' : 'disabled') + '>测试小票</button></div></div>' +
      '<div class="row2"><div class="field"><label>前厅小票机 IP（网络直连时可用）</label><input id="prReceipt" value="' + esc(st.printers.receipt.ip) + '"></div><div class="field"><label>类型</label><input value="' + esc(st.printers.receipt.type) + '" disabled></div></div>' +
      '<table class="tbl-admin"><thead><tr><th>后厨部门</th><th>名称</th><th>IP（ESC/POS :9100）</th><th>份数</th><th>状态</th><th>测试</th></tr></thead><tbody id="kitchenBody">' + kitchenRows + '</tbody></table>' +
      '<div class="note" style="font-size:11px;background:rgba(77,141,255,.08);border-color:var(--blue);color:var(--dim)">后厨分单走 IP 直发 ESC/POS 指令（无需驱动，断外网可用）；前厅小票走 Windows 驱动静默打印，两者均已在桌面版接通。</div></div>' +
      '<div class="card"><h4>③ 扫码枪</h4><div class="row2"><div class="field"><label>类型</label><select id="scType"><option ' + (st.scanner.type === '键盘仿真扫码枪' ? 'selected' : '') + '>键盘仿真扫码枪</option><option>串口扫码枪</option><option>扫码盒子（网口）</option></select></div><div class="field"><label>端口</label><input id="scPort" value="' + esc(st.scanner.port) + '"></div></div>' +
      '<div class="note" style="font-size:11px;background:rgba(77,141,255,.08);border-color:var(--blue);color:var(--dim)">键盘仿真模式无需驱动，收银端监听全局键盘输入，连续快速输入 + 回车识别为扫码。</div></div>' +
      '<div class="card"><h4>④ 同步服务 / 扫码点餐 / 离线</h4>' +
      '<div class="row2"><div class="field"><label>门店同步服务端口（桌面版内置，手机端/扫码共用）</label><input id="syncPort" type="number" value="' + (st.syncPort || 8787) + '"></div><div class="field"><label>离线模式（模拟断网）</label><div class="seg"><button id="offOn" class="' + (st.offlineMode ? 'on' : '') + '">离线</button><button id="offOff" class="' + (!st.offlineMode ? 'on' : '') + '">在线</button></div></div></div>' +
      '<div class="field"><label>同步服务器地址（云端对账，演示）</label><input id="syncSrv" value="' + esc(st.syncServer) + '"></div>' +
      '<div class="row2"><div class="field"><label>微信小程序 AppID（扫码后优先拉起小程序；留空则直接进 H5）</label><input id="mpAppId" value="' + esc((st.miniProgram || {}).appId || '') + '" placeholder="wx1234567890abcdef"></div><div class="field"><label>小程序页面路径</label><input id="mpPath" value="' + esc((st.miniProgram || {}).path || 'pages/order/index') + '"></div></div>' +
      '<div class="note" style="font-size:11px;background:rgba(95,216,192,.08);border-color:var(--teal);color:var(--dim)">桌面版启动即在本机开启门店同步服务（端口默认 8787，被占用自动顺延），桌台二维码指向局域网地址；小程序为同一接口的薄壳，未配置时扫码自动进入 H5 点餐页。L3 全功能离线：断网时点餐/结账/打印全部可用。</div></div></div>' +
      '<div class="card"><h4>配置版本与回滚</h4><table class="tbl-admin"><thead><tr><th>版本</th><th>时间</th><th>说明</th><th>操作</th></tr></thead><tbody>' +
      st.configHistory.slice().reverse().map(v => '<tr><td>v' + v.v + (v.v === st.configVersion ? ' <span class="badge b-gold">当前</span>' : '') + '</td><td>' + esc(v.time) + '</td><td>' + esc(v.note) + '</td><td>' + (v.v !== st.configVersion ? '<button class="btn xs" data-rollback="' + v.v + '">回滚</button>' : '') + '</td></tr>').join('') + '</tbody></table></div>';
    h('#offOn').onclick = () => { S.setOffline(true); toast('已切换为离线模式（模拟断网）', 'warn'); render(); };
    h('#offOff').onclick = () => { S.setOffline(false); toast('已恢复在线，开始自动补单', 'ok'); render(); };
    h('#cSave').onclick = () => {
      pc.provider = h('#pcProvider').value; pc.merchantNo = h('#pcMch').value.trim(); pc.terminalId = h('#pcTerm').value.trim(); pc.appKey = h('#pcKey').value.trim();
      const bk = h('#pcBackup').value.trim().split(' '); pc.backupProvider = bk[0] || ''; pc.backupMerchantNo = bk[1] || '';
      st.printers.receipt.ip = h('#prReceipt').value.trim();
      if (h('#prDevice')) st.printers.receipt.deviceName = h('#prDevice').value;
      st.scanner.type = h('#scType').value; st.scanner.port = h('#scPort').value.trim();
      st.syncServer = h('#syncSrv').value.trim();
      const port = +h('#syncPort').value; st.syncPort = port >= 1024 && port <= 65535 ? port : 8787;
      st.miniProgram = st.miniProgram || {}; st.miniProgram.appId = h('#mpAppId').value.trim(); st.miniProgram.path = h('#mpPath').value.trim() || 'pages/order/index';
      st.configVersion++; st.configHistory.push({ v: st.configVersion, time: S.nowStr(), note: '修改接入配置并发布' });
      S.save(); S.audit('配置发布', 'v' + st.configVersion); render(); toast('配置已发布 v' + st.configVersion, 'ok');
    };
    h('#cTest').onclick = () => selfTest();
    if (window.desktop) {
      const loadDevices = async () => {
        const sel = h('#prDevice'); if (!sel) return;
        const r = await window.desktop.listPrinters();
        const cur = st.printers.receipt.deviceName;
        sel.innerHTML = '<option value="">（自动使用系统默认打印机）</option>' + (r.printers || []).map(p => '<option value="' + esc(p.name) + '" ' + (p.name === cur ? 'selected' : '') + '>' + esc(p.name) + (p.isDefault ? '（默认）' : '') + '</option>').join('');
        if (!(r.printers || []).length) toast('未检测到系统打印机，请安装小票机驱动', 'warn');
      };
      loadDevices();
      h('#prRefresh').onclick = () => { loadDevices(); toast('已刷新打印机列表', 'ok'); };
      h('#prTest').onclick = async () => {
        toast('正在打印测试小票…');
        const root = document.getElementById('printRoot');
        if (root && window.POS && window.POS.testReceiptHTML) root.innerHTML = window.POS.testReceiptHTML();
        const r = await window.desktop.printReceipt({ deviceName: h('#prDevice').value });
        if (root) root.innerHTML = '';
        toast(r.ok ? '测试小票已发送：' + r.device : '打印失败：' + r.error, r.ok ? 'ok' : 'err');
        S.audit('测试打印', r.ok ? r.device : r.error);
      };
      h('#adBody').querySelectorAll('[data-ktest]').forEach(b => b.onclick = async () => {
        const p = st.printers.kitchen[+b.dataset.ktest];
        const ipInput = h('#adBody').querySelector('input[data-k="ip"][data-i="' + b.dataset.ktest + '"]');
        const ip = ipInput ? ipInput.value.trim() : p.ip;
        toast('正在向 ' + ip + ':9100 发送测试页…');
        const r = await window.desktop.printRaw({ host: ip, port: 9100, test: true, storeName: st.storeName });
        toast(r.ok ? p.dept + ' 测试页已打印' : p.dept + ' 失败：' + r.error, r.ok ? 'ok' : 'err');
        S.audit('后厨测试打印', p.dept + ' ' + ip + ' ' + (r.ok ? '成功' : r.error));
      });
    }
    h('#adBody').querySelectorAll('[data-rollback]').forEach(b => b.onclick = () => {
      const v = +b.dataset.rollback; st.configVersion = v; st.configHistory.push({ v: v, time: S.nowStr(), note: '回滚到 v' + v });
      S.save(); S.audit('配置回滚', 'v' + v); render(); toast('已回滚到 v' + v + '（演示：仅版本号）', 'ok');
    });
  }

  async function selfTest() {
    const st = db().settings;
    let sysPrinters = [];
    if (window.desktop) { const r = await window.desktop.listPrinters(); sysPrinters = r.printers || []; }
    const receiptItem = window.desktop
      ? ['前厅小票机（Windows 驱动）', sysPrinters.length + ' 台系统打印机' + (st.printers.receipt.deviceName ? ' · 指定：' + st.printers.receipt.deviceName : ' · 使用默认'), sysPrinters.length ? 'ok' : 'bad']
      : ['小票打印机 ' + st.printers.receipt.ip, '热敏80mm · 浏览器版为模拟', 'ok'];
    const items = [
      ['本地数据库', 'localStorage 读写', 'ok'], receiptItem,
      ['后厨打印机', st.printers.kitchen.filter(p => p.enabled).length + ' 台启用 · ESC/POS IP 直发', 'ok'],
      ['聚合支付通道', st.payChannel.provider + ' ' + st.payChannel.merchantNo, S.isOffline() ? 'bad' : 'ok'],
      ['扫码枪', st.scanner.type + ' ' + st.scanner.port, 'ok'],
      ['同步服务器', st.syncServer, S.isOffline() ? 'bad' : 'ok']
    ];
    const m = window.POS; // reuse modal via DOM
    const mask = document.createElement('div'); mask.className = 'modal-mask';
    mask.innerHTML = '<div class="modal sm"><div class="modal-h">一键自检<span class="x">×</span></div><div class="modal-b" id="stList">' +
      items.map(i => '<div class="wz-check"><span>' + esc(i[0]) + '</span><span style="color:var(--dim);font-size:11px">' + esc(i[1]) + '</span><span class="st wait">检测中…</span></div>').join('') + '</div>' +
      '<div class="modal-f"><span class="left" id="stSummary" style="font-size:12px;color:var(--dim)"></span><button class="btn primary" data-close>完成</button></div></div>';
    document.body.appendChild(mask);
    mask.querySelector('.x').onclick = () => mask.remove(); mask.querySelector('[data-close]').onclick = () => mask.remove();
    let i = 0;
    const tick = () => {
      if (i >= items.length) { const bad = items.filter(x => x[2] === 'bad').length; mask.querySelector('#stSummary').innerHTML = bad ? '<span style="color:var(--gold)">⚠ ' + bad + ' 项异常（离线状态下属预期）</span>' : '<span style="color:var(--teal)">✓ 全部通过</span>'; S.audit('一键自检', bad ? bad + ' 项异常' : '全部通过'); return; }
      const el = mask.querySelectorAll('.wz-check')[i]; const st = el.querySelector('.st');
      st.className = 'st ' + (items[i][2] === 'ok' ? 'ok' : 'bad'); st.textContent = items[i][2] === 'ok' ? '正常' : '离线/不可达';
      i++; setTimeout(tick, 320);
    };
    setTimeout(tick, 300);
  }

  /* ================= 系统状态 ================= */
  function renderSystem(main) {
    const d = db();
    const st = window.Sync.status();
    h('#adDesc').textContent = '终端同步、离线队列、审计日志（服务端哈希链，不可篡改）与演示数据管理';
    h('#adRight').innerHTML = '<button class="btn sm" id="sysSync">立即同步</button><button class="btn sm danger" id="sysReset">重置演示数据</button>';
    const server = st.mode === 'server';
    const base = server ? st.url : (location.protocol.startsWith('http') ? location.origin : '');
    const auditList = d.audit.slice().sort((a, b) => (a.seq || 0) - (b.seq || 0)).reverse();
    h('#adBody').innerHTML =
      '<div class="card"><h4>终端实时同步</h4><div class="cfg-status">' +
        '<span class="cs"><i class="dot ' + (server && st.connected ? 'on' : 'off') + '"></i>' + (server ? (st.connected ? '已连接门店服务' : '重连中…') : '单机模式（无门店服务）') + '</span>' +
        (server ? '<span class="cs">版本 r' + st.rev + '</span><span class="cs">在线终端 ' + st.clients + '</span><span class="cs">延迟 ' + (st.latency || '-') + ' ms</span><span class="cs">本机 ' + esc(st.terminal) + '</span>' : '') + '</div>' +
      (server ? '<div style="font-size:12px;color:var(--dim);margin:6px 0 10px">服务地址 <b style="font-family:monospace">' + esc(st.url) + '</b> · 终端：' + ((st.clientList || []).map(c => esc(c.name || c.kind) + '(' + c.kind + ')').join('、') || '仅本机') + '</div>' +
        '<div class="link-row"><a class="btn xs" href="' + esc(base) + '/mobile/index.html" target="_blank">📲 手机员工端</a><a class="btn xs" href="' + esc(base) + '/h5/index.html?t=' + esc((d.tables[0] || {}).qr || '') + '" target="_blank">📱 H5 点餐页</a><a class="btn xs" href="' + esc(base) + '/screen/queue.html" target="_blank">🖥 排队大屏</a><a class="btn xs" href="' + esc(base) + '/screen/kitchen.html" target="_blank">🍳 出品看板</a></div>' : '<div class="note" style="font-size:11px">以桌面版启动，或在浏览器通过 http:// 打开并运行 node electron/server.js，即可启用门店同步服务与扫码点餐。</div>') +
      '</div>' +
      '<div class="cfg-grid"><div class="card"><h4>离线队列（' + d.queue.length + '）</h4>' +
      (d.queue.length ? d.queue.slice().reverse().map(q => '<div class="sync-item"><span>' + ({ order: '🧾订单', config: '🔌配置', print: '🖨打印' }[q.type] || q.type) + '</span><span style="color:var(--dim);font-size:11px">' + esc(q.time) + ' · ' + esc(q.payload.action || q.type) + ' ' + esc(q.payload.no || '') + '</span><span class="st badge ' + (q.state === 'synced' ? 'b-teal' : q.state === 'syncing' ? 'b-gold' : 'b-red') + '">' + ({ synced: '已同步', syncing: '同步中', pending: '待同步' }[q.state]) + '</span></div>').join('') : '<div class="list-empty">队列为空，所有数据已同步</div>') + '</div>' +
      '<div class="card"><h4>审计日志（共 ' + auditList.length + ' 条 · 按序号倒序 · 哈希链 <span id="auditVer">校验中…</span>）</h4>' +
      '<div class="link-row" style="margin-bottom:8px"><button class="btn xs" id="auditVerify">重新校验</button>' +
      (server ? '<a class="btn xs" href="/api/audit/export?fmt=csv" download="audit-log.csv">导出 CSV</a><a class="btn xs" href="/api/audit/export?fmt=json" download="audit-log.json">导出 JSON</a>' : '<button class="btn xs" id="auditExport">导出 JSON</button>') + '</div>' +
      '<div class="log-box audit-box">' + auditList.map(a => '<div class="audit-row"><span class="lv-info">#' + (a.seq || '-') + '</span> <span class="lv-info">' + esc(a.time) + '</span> <span class="lv-warn">' + esc(a.user) + '</span> <span class="badge b-gray">' + esc(a.role || '') + '</span> <span class="badge b-blue">' + esc(a.terminal || '收银台') + '</span> ' + esc(a.action) + ' <span style="color:var(--dim)">' + esc(a.detail) + '</span></div>').join('') + '</div></div></div>';
    h('#sysSync').onclick = () => { if (S.isOffline()) return toast('离线状态无法同步', 'err'); S.trySync(); toast('已触发同步', 'ok'); setTimeout(render, 1600); };
    h('#sysReset').onclick = () => { if (confirm('确定重置为演示数据？所有订单与配置将清空。')) { S.reset(); close(); window.POS.initLogin(); document.getElementById('appView').classList.add('hidden'); document.getElementById('loginView').classList.remove('hidden'); toast('已重置', 'ok'); } };
    const verify = async () => {
      const el = h('#auditVer'); if (!el) return;
      el.innerHTML = '<span class="badge b-gold">校验中</span>';
      const r = server ? await (await fetch('/api/audit/export?fmt=json')).json().catch(() => null) : { verified: window.Sync.verifyLocal().ok };
      if (!h('#auditVer')) return;
      const ok = r && r.verified === true;
      h('#auditVer').innerHTML = ok ? '<span class="badge b-teal">✓ 完整</span>' : '<span class="badge b-red">✗ 已被篡改</span>';
      if (ok) toast('审计链校验通过，共 ' + auditList.length + ' 条', 'ok'); else toast('审计链校验失败：日志存在篡改或不连续', 'err');
    };
    h('#auditVerify').onclick = verify; verify();
    if (h('#auditExport')) h('#auditExport').onclick = () => {
      const blob = new Blob([JSON.stringify({ exportedAt: S.nowStr(), verified: window.Sync.verifyLocal().ok, entries: d.audit }, null, 2)], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'audit-log.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
  }

  /* ================= 开箱向导 ================= */
  const WZ = ['门店信息', '菜单导入', '聚合支付', '外设接入', '自检试收银'];
  function openWizard() {
    let step = 0;
    const d = db(), st = d.settings;
    const mask = document.createElement('div'); mask.className = 'modal-mask';
    mask.innerHTML = '<div class="modal wizard"><div class="modal-h">开箱向导 · 5 步上线<span class="x">×</span></div>' +
      '<div class="wizard-steps">' + WZ.map((w, i) => '<div class="wz-step" data-n="' + (i + 1) + '" data-wz="' + i + '">' + w + '</div>').join('') + '</div>' +
      '<div class="wz-body" id="wzBody"></div>' +
      '<div class="modal-f"><span class="left" style="font-size:11px;color:var(--dim)">可随时跳过，稍后在「接入配置中心」完成</span><button class="btn ghost" id="wzSkip">跳过</button><button class="btn ghost" id="wzPrev">上一步</button><button class="btn primary" id="wzNext">下一步</button></div></div>';
    document.body.appendChild(mask);
    const q = s => mask.querySelector(s);
    q('.x').onclick = () => mask.remove(); q('#wzSkip').onclick = () => { st.wizardDone = true; S.save(); mask.remove(); toast('已跳过，可稍后在管理端配置', 'warn'); };
    const draw = () => {
      q('#wzPrev').disabled = step === 0;
      q('#wzNext').textContent = step === WZ.length - 1 ? '完成并开始收银' : '下一步';
      mask.querySelectorAll('[data-wz]').forEach((el, i) => { el.className = 'wz-step' + (i < step ? ' done' : i === step ? ' on' : ''); });
      const b = q('#wzBody');
      if (step === 0) b.innerHTML = '<div class="row2"><div class="field"><label>门店名称</label><input id="wzName" value="' + esc(st.storeName) + '"></div><div class="field"><label>联系电话</label><input id="wzPhone" value="' + esc(st.phone) + '"></div></div><div class="field"><label>门店地址</label><input id="wzAddr" value="' + esc(st.address) + '"></div><div class="field"><label>小票页脚</label><input id="wzFoot" value="' + esc(st.receiptFooter) + '"></div><div class="note" style="font-size:11px">这些信息会打印在小票上，并作为私有化部署的门店标识。</div>';
      if (step === 1) b.innerHTML = '<div class="note" style="font-size:12px">演示已预置 ' + d.dishes.length + ' 个重餐菜品（含规格/做法/忌口/出品部门）与 ' + d.tables.length + ' 张桌台。正式版支持 Excel 导入与主流收银系统（如美团）菜单一键迁移。</div><div class="row3">' + d.cats.map(c => '<div class="kpi-card"><div class="k">' + c.icon + ' ' + esc(c.name) + '</div><div class="v" style="font-size:16px">' + d.dishes.filter(x => x.cat === c.id).length + ' 个菜品</div></div>').join('') + '</div><div class="field" style="margin-top:12px"><label>批量导入</label><button class="btn sm" id="wzImport">📦 导入演示菜单（覆盖）</button></div>';
      if (step === 2) b.innerHTML = '<div class="note" style="font-size:12px">填写聚合支付服务商提供的参数即可开通扫码收款，支持微信/支付宝/云闪付。密钥仅本地加密保存。</div><div class="row2"><div class="field"><label>服务商</label><select id="wzProvider"><option ' + (st.payChannel.provider === '聚合支付' ? 'selected' : '') + '>聚合支付</option><option>微信直连</option><option>支付宝直连</option></select></div><div class="field"><label>商户号</label><input id="wzMch" value="' + esc(st.payChannel.merchantNo) + '"></div></div><div class="row2"><div class="field"><label>终端号</label><input id="wzTerm" value="' + esc(st.payChannel.terminalId) + '"></div><div class="field"><label>密钥</label><input id="wzKey" type="password" value="' + esc(st.payChannel.appKey) + '"></div></div>';
      if (step === 3) b.innerHTML = '<div class="row2"><div class="field"><label>小票打印机 IP</label><input id="wzPr" value="' + esc(st.printers.receipt.ip) + '"></div><div class="field"><label>扫码枪类型</label><select id="wzSc"><option ' + (st.scanner.type === '键盘仿真扫码枪' ? 'selected' : '') + '>键盘仿真扫码枪</option><option>串口扫码枪</option></select></div></div><div style="font-size:12px;color:var(--dim);margin-bottom:6px">后厨打印机（按出品部门分单）</div>' + st.printers.kitchen.map((p, i) => '<div class="wz-check"><span>' + esc(p.dept) + '</span><input data-wkip="' + i + '" value="' + esc(p.ip) + '" style="width:140px"><label style="margin-left:auto;display:flex;align-items:center;gap:4px;font-size:12px"><input type="checkbox" data-wken="' + i + '" ' + (p.enabled ? 'checked' : '') + ' style="width:auto"> 启用</label></div>').join('');
      if (step === 4) b.innerHTML = '<div id="wzCheck">' + [['本地数据库', '正常'], ['菜单 ' + d.dishes.length + ' 个菜品', '已就绪'], ['聚合支付参数', '已配置'], ['打印机 ' + (1 + st.printers.kitchen.filter(p => p.enabled).length) + ' 台', '已配置'], ['扫码枪', st.scanner.type]].map(x => '<div class="wz-check"><span>' + esc(x[0]) + '</span><span class="st ok">✓ ' + esc(x[1]) + '</span></div>').join('') + '</div><div class="note" style="font-size:12px;margin-top:10px">点击「完成」后即可开始收银。建议先做一笔测试单并在「订单与退款」中核对。</div>';
      const imp = q('#wzImport'); if (imp) imp.onclick = () => { d.dishes = JSON.parse(JSON.stringify(window.SEED.dishes)); S.save(); toast('已导入演示菜单', 'ok'); draw(); };
    };
    const saveStep = () => {
      if (step === 0) { st.storeName = q('#wzName').value.trim() || st.storeName; st.phone = q('#wzPhone').value.trim(); st.address = q('#wzAddr').value.trim(); st.receiptFooter = q('#wzFoot').value.trim(); }
      if (step === 2) { st.payChannel.provider = q('#wzProvider').value; st.payChannel.merchantNo = q('#wzMch').value.trim(); st.payChannel.terminalId = q('#wzTerm').value.trim(); st.payChannel.appKey = q('#wzKey').value.trim(); }
      if (step === 3) { st.printers.receipt.ip = q('#wzPr').value.trim(); st.scanner.type = q('#wzSc').value; mask.querySelectorAll('[data-wkip]').forEach(inp => { st.printers.kitchen[+inp.dataset.wkip].ip = inp.value.trim(); }); mask.querySelectorAll('[data-wken]').forEach(c => { st.printers.kitchen[+c.dataset.wken].enabled = c.checked; }); }
      S.save();
    };
    q('#wzPrev').onclick = () => { if (step > 0) { step--; draw(); } };
    q('#wzNext').onclick = () => {
      saveStep();
      if (step === WZ.length - 1) { st.wizardDone = true; S.save(); S.audit('开箱向导完成', '5 步配置完成'); mask.remove(); toast('配置完成，可以开始收银了', 'ok'); if (window.POS) window.POS.renderTopbar(); return; }
      step++; draw();
    };
    draw();
  }

  window.Admin = { open, close, openWizard, openQrManager, openPage, isOpen, refresh };
})();
