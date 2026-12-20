/* ESC/POS 热敏打印指令封装（GBK 编码，适用于网口/USB 转网口 80mm 热敏打印机） */
const net = require('net');
const iconv = require('iconv-lite');

const ESC = 0x1b, GS = 0x1d;
const COLS = 48; // 80mm 纸，Font A 12×24，每行 48 个半角字符

function init() { return Buffer.from([ESC, 0x40]); }
function align(a) { return Buffer.from([ESC, 0x61, a === 'c' ? 1 : a === 'r' ? 2 : 0]); }
function bold(on) { return Buffer.from([ESC, 0x45, on ? 1 : 0]); }
function size(big) { return Buffer.from([GS, 0x21, big ? 0x11 : 0x00]); }
function feed(n) { return Buffer.from([ESC, 0x64, n || 3]); }
function cut() { return Buffer.from([GS, 0x56, 0x42, 0x00]); }
function beep() { return Buffer.from([ESC, 0x42, 0x03, 0x02]); }
function text(str) { return iconv.encode(String(str == null ? '' : str), 'gbk'); }

function width(str) { let w = 0; for (const ch of String(str)) w += /[\u2e80-\uffff\uff61-\uff9f]/.test(ch) ? 2 : 1; return w; }
function pad(str, w) { const s = String(str == null ? '' : str); const d = w - width(s); return d > 0 ? s + ' '.repeat(d) : s; }

/* lines: [{t, a:'l'|'c'|'r', b, big}] 或 {l:'左', r:'右'} 两栏行 */
function build(lines) {
  const bufs = [init(), text('\n')];
  for (const ln of lines || []) {
    if (ln.l !== undefined || ln.r !== undefined) {
      bufs.push(align('l'), bold(!!ln.b), size(false));
      const l = ln.l || '', r = ln.r || '';
      bufs.push(text(width(l) + width(r) >= COLS ? pad(l, COLS - width(r)) + r : l + ' '.repeat(COLS - width(l) - width(r)) + r), text('\n'));
      continue;
    }
    if (ln.hr) { bufs.push(text('-'.repeat(COLS)), text('\n')); continue; }
    if (ln.feed) { bufs.push(feed(ln.feed)); continue; }
    bufs.push(align(ln.a || 'l'), bold(!!ln.b), size(!!ln.big), text(ln.t == null ? '' : ln.t), text('\n'));
  }
  bufs.push(feed(4), cut());
  return Buffer.concat(bufs);
}

/* 通过 TCP 9100 发送到网口打印机 */
function send(host, port, buf, timeoutMs) {
  return new Promise(resolve => {
    if (!host) return resolve({ ok: false, error: '未配置打印机 IP' });
    const sock = new net.Socket();
    const result = { ok: false, host, port: port || 9100, bytes: buf.length };
    let done = false;
    const finish = () => { if (!done) { done = true; clearTimeout(timer); resolve(result); } };
    const timer = setTimeout(() => { result.error = '连接超时（' + (timeoutMs || 3000) + 'ms），请检查打印机 IP 与网络'; sock.destroy(); }, timeoutMs || 3000);
    sock.on('connect', () => {
      /* 指令已交给系统网络栈即视为发送成功；打印机收到数据后通常不会主动断开，不能依赖对端关闭来判断 */
      sock.write(buf, () => { result.ok = true; sock.end(); finish(); });
    });
    sock.on('error', err => { result.error = err.code === 'ECONNREFUSED' ? '打印机拒绝连接（IP 被占用或非打印服务）' : '无法连接：' + err.message; finish(); });
    sock.on('close', finish);
    sock.connect(port || 9100, host);
  });
}

function ping(host, port, timeoutMs) {
  return send(host, port, Buffer.alloc(0), timeoutMs || 1500).then(r => ({ ok: r.ok, error: r.error }));
}

function testTicket(storeName) {
  return build([
    { t: storeName || '免费收银系统自配版', a: 'c', big: true, b: true },
    { t: '后厨打印机测试页', a: 'c', b: true }, { hr: true },
    { t: '时间：' + new Date().toLocaleString('zh-CN') },
    { t: '看到此页说明打印链路正常。' },
    { t: '中文测试：宫保鸡丁 / 微辣 / 免香菜' },
    { t: '规格加价：大份+36  ¥128.00', b: true }, { hr: true },
    { t: '免费收银系统自配版 · 重餐版', a: 'c' }, { t: 'ESC/POS over TCP :9100', a: 'c' }
  ]);
}

module.exports = { build, send, ping, testTicket, COLS };
