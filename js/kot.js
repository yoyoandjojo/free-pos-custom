/* 免费收银系统自配版 · 后厨分单（KOT）内容构建：桌面端预览打印、服务端扫码订单自动打印共用同一格式 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Kot = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const pad = (n, w) => String(n).padStart(w || 2, '0');
  function nowStr() { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  /* 按出品部门分组，返回 [{dept, items, printer, lines}] */
  function build(db, o, opts) {
    opts = opts || {};
    const groups = {};
    (o.items || []).forEach(i => { if (i.qty - (i.returned || 0) <= 0) return; const dish = (db.dishes || []).find(d => d.id === i.dishId) || {}; const dept = dish.dept || i.dept || '其他'; (groups[dept] = groups[dept] || []).push(i); });
    const tableName = ((db.tables || []).find(t => t.id === o.tableId) || {}).name || '-';
    const orderNo = o.no || '-';
    return Object.keys(groups).map(dept => {
      const printer = ((db.settings || {}).printers || { kitchen: [] }).kitchen.find(p => p.dept === dept) || null;
      const lines = [
        { t: db.settings.storeName, a: 'c', big: true, b: true },
        { t: '【' + dept + '】后厨分单' + (opts.append || o.kotPrinted ? ' · 加菜' : ''), a: 'c', b: true },
        { l: '桌台：' + tableName, r: '单号：' + orderNo },
        { l: '时间：' + (opts.time || nowStr()), r: '人数：' + (o.guests || '-') + '位' },
        ...(o.source === 'scan' ? [{ l: '来源：顾客扫码点餐', r: (o.note ? '备注：' + o.note : '') }] : []),
        { hr: true }
      ];
      groups[dept].forEach(i => {
        const extra = [i.spec, i.method, i.taboo, i.note].filter(Boolean).join(' / ');
        lines.push({ l: i.name + (extra ? '(' + extra + ')' : ''), r: 'x' + (i.qty - (i.returned || 0)), b: !!i.newLine });
        if (i.newLine) lines.push({ t: '  ** 加菜 **', a: 'l', b: true });
      });
      lines.push({ hr: true }, { t: '下单：' + (opts.operator || (db.session && db.session.name) || (o.source === 'scan' ? '顾客扫码·自动' : '-')), a: 'l' });
      return { dept, items: groups[dept], printer, lines };
    });
  }
  return { build };
});
