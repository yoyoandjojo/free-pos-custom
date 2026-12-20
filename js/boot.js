/* 免费收银系统自配版 · 启动入口 */
(function () {
  const S = window.Store;
  S.load();
  window.POS.initLogin();
  window.POS.bind();
  window.POS.clock();
  setInterval(window.POS.clock, 1000);
  setInterval(() => { if (!S.isOffline()) S.trySync(); }, 5000);
  /* 实时同步层：桌面版自动连接内嵌门店服务；浏览器经 http 打开时连接同源服务；file:// 直接打开为单机模式 */
  window.Sync.init().then(() => {
    window.POS.renderTopbar();
    /* 同步就绪后若已登录（上次会话），刷新一次全部视图 */
    if (S.get().session) window.POS.renderTables();
  });
})();
