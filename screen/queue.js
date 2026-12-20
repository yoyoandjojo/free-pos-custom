/* 排队叫号大屏：轮询兜底 + WebSocket 实时刷新；新叫号时语音播报并放大号码 */
(function () {
  const Ops = window.SharedOps;
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const st = { lastNo: null, spoken: null };
  const mealName = k => ((Ops.MEALS || {})[k] || {}).name || '';

  async function load(speakIfNew) {
    try {
      const r = await fetch('/api/public/queue', { cache: 'no-store' }).then(x => x.json());
      if (!r || !r.ok) throw new Error('服务未响应');
      $('qStore').textContent = r.storeName + ' · 排队叫号';
      const c = (r.called || [])[0];
      const no = c ? c.no : '---';
      if (st.lastNo !== no) {
        st.lastNo = no;
        const el = $('qNo'); el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
        if (speakIfNew && c) speak(Ops.speechFor(c));
      }
      $('qNo').textContent = no;
      $('qMeta').innerHTML = c
        ? esc(mealName(c.mealType)) + ' · ' + c.guests + ' 位' + (c.name ? ' · ' + esc(c.name) : '') + '<small>请到前台，由服务员引导入座</small>'
        : '请到前台取号<small>等待中的客人将按取号顺序呼叫</small>';
      $('qNext').innerHTML = (r.waiting || []).slice(0, 8).map(t => '<div class="n"><b>' + esc(t.no) + '</b><span><i>' + esc(mealName(t.mealType)) + '</i>' + t.guests + ' 位' + (t.name ? ' · ' + esc(t.name) : '') + '</span></div>').join('') || '<div class="scr-empty">暂无等待叫号</div>';
      const mealKeys = Object.keys(Ops.MEALS || {});
      $('qFoot').innerHTML = mealKeys.map(k => '<div class="f">' + esc(mealName(k)) + ' 等待 <b>' + ((r.waitingByMeal || {})[k] || 0) + '</b></div>').join('') +
        '<div class="f">累计等待 <b>' + (r.waiting || []).length + '</b></div>' + (r.lastCall ? '<div class="f">上次叫号 <b>' + esc((r.lastCall.time || '').slice(11, 19)) + '</b></div>' : '');
      window.APP_READY = true;
    } catch (e) {
      $('qMeta').textContent = '门店服务未连接，正在重试…';
      window.APP_READY = true;
    }
  }
  /* 语音播报：Web Speech（中文），大屏浏览器需已启用语音合成 */
  function speak(text) {
    if (!text || st.spoken === text) return;
    st.spoken = text;
    try {
      if (!('speechSynthesis' in window)) return;
      const u = new SpeechSynthesisUtterance(text); u.lang = 'zh-CN'; u.rate = 0.95; u.volume = 1;
      speechSynthesis.cancel(); speechSynthesis.speak(u);
    } catch (e) { /* 不支持语音时静默 */ }
  }
  let ws = null;
  function connect() {
    try {
      ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws?kind=screen&name=' + encodeURIComponent('叫号大屏') + '&terminal=' + encodeURIComponent('大屏'));
      ws.onmessage = ev => { try { const m = JSON.parse(ev.data); if (m.type === 'db:changed') load(!!(m.event && /^queue\.(call|recall)$/.test(m.event.type || ''))); } catch (e) { /* 忽略 */ } };
      ws.onclose = () => setTimeout(connect, 3000);
      ws.onerror = () => { ws.close(); };
    } catch (e) { setTimeout(connect, 3000); }
  }
  function clock() { const d = new Date(); $('qClock').textContent = [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':'); }
  setInterval(clock, 1000); clock();
  load(false); setInterval(() => load(false), 5000); connect();
})();
