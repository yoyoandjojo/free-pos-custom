/* 免费收银系统自配版 · 文档导出工具
   用法：npm run docs:pdf  → 把根目录 用户操作说明.md 渲染为 用户操作说明.pdf（A4，封面 + 目录 + 页码）
   说明：Markdown 仅使用本项目说明书所需的子集（标题 / 段落 / 表格 / 列表 / 代码块 / 引用 / 分隔线 / 行内格式） */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const mdPath = path.join(root, '用户操作说明.md');
const outPath = path.join(root, '用户操作说明.pdf');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const TITLE = pkg.productName + ' · 重餐版';
const VERSION = 'v' + pkg.version;
const DATE = new Date().toISOString().slice(0, 10);

/* ---------- 行内格式：转义 → 代码 → 占位保护 → 加粗 → 链接（PDF 中仅保留文字） ---------- */
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function inline(s) {
  const codes = [];
  let t = esc(s).replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return '\u0001' + (codes.length - 1) + '\u0001'; });
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  return t.replace(/\u0001(\d+)\u0001/g, (_, i) => '<code>' + codes[i] + '</code>');
}

/* ---------- 块级解析 ---------- */
function render(md) {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out = [], toc = [];
  let i = 0, h = 0, para = [], skipToc = false;
  const flush = () => { if (para.length) { out.push('<p>' + para.map(inline).join('\n') + '</p>'); para = []; } };
  // 列表：按缩进建树，支持嵌套
  const itemRe = /^(\s*)([-*+]|\d+\.)\s+(.*)$/;
  const isItem = l => itemRe.test(l);
  const buildTree = (items, pos, indent) => {
    const tag = items[pos].ordered ? 'ol' : 'ul';
    let inner = '';
    while (pos < items.length && items[pos].indent >= indent) {
      if (items[pos].indent > indent) {
        const [sub, np] = buildTree(items, pos, items[pos].indent);
        inner = inner.replace(/<\/li>$/, sub + '</li>');
        pos = np;
      } else { inner += '<li>' + inline(items[pos].text) + '</li>'; pos++; }
    }
    return ['<' + tag + '>' + inner + '</' + tag + '>', pos];
  };
  while (i < lines.length) {
    const line = lines[i];
    if (skipToc) { if (/^\s*-{3,}\s*$/.test(line)) skipToc = false; i++; continue; }
    if (!line.trim()) { flush(); i++; continue; }
    const mHead = line.match(/^(#{1,6})\s+(.*)$/);
    if (mHead) {
      flush();
      const lv = mHead[1].length;
      if (lv === 2 && mHead[2].trim() === '目录') { skipToc = true; i++; continue; }
      h++;
      if (lv === 2) toc.push({ id: 'h-' + h, text: mHead[2].trim() });
      out.push('<h' + lv + ' id="h-' + h + '">' + inline(mHead[2]) + '</h' + lv + '>');
      i++; continue;
    }
    if (/^```/.test(line)) {
      flush();
      const buf = [];
      while (++i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i]);
      i++;
      out.push('<pre><code>' + esc(buf.join('\n')) + '</code></pre>');
      continue;
    }
    if (/^\|/.test(line)) {
      flush();
      const cells = l => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
      const rows = [];
      while (i < lines.length && /^\|/.test(lines[i])) { if (!/^\|\s*-{3,}/.test(lines[i])) rows.push(cells(lines[i])); i++; }
      let t = '<table><thead><tr>' + rows[0].map(c => '<th>' + inline(c) + '</th>').join('') + '</tr></thead><tbody>';
      for (let r = 1; r < rows.length; r++) t += '<tr>' + rows[r].map(c => '<td>' + inline(c) + '</td>').join('') + '</tr>';
      out.push(t + '</tbody></table>');
      continue;
    }
    if (/^>\s?/.test(line)) {
      flush();
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) { buf.push('<p>' + inline(lines[i].replace(/^>\s?/, '')) + '</p>'); i++; }
      out.push('<blockquote>' + buf.join('') + '</blockquote>');
      continue;
    }
    if (/^\s*-{3,}\s*$/.test(line)) { flush(); out.push('<hr>'); i++; continue; }
    if (isItem(line)) {
      flush();
      const items = [];
      while (i < lines.length && (isItem(lines[i]) || /^\s{2,}\S/.test(lines[i]))) {
        const m = lines[i].match(itemRe);
        if (m) items.push({ indent: m[1].replace(/\t/g, '    ').length, ordered: /\d/.test(m[2][0]), text: m[3] });
        else if (items.length) items[items.length - 1].text += '\n' + lines[i].trim();
        i++;
      }
      out.push(buildTree(items, 0, items[0].indent)[0]);
      continue;
    }
    para.push(line.trim());
    i++;
  }
  flush();
  return { body: out.join('\n'), toc };
}

const { body, toc } = render(fs.readFileSync(mdPath, 'utf8'));

const css = `
  @page { size: A4; }
  * { box-sizing: border-box; }
  body { font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif; font-size: 10.5pt; line-height: 1.65; color: #222; }
  h1 { font-size: 22pt; margin: 0 0 12pt; } h2 { font-size: 16pt; margin: 0 0 10pt; padding-bottom: 6pt; border-bottom: 2px solid #2d6cdf; page-break-before: always; page-break-after: avoid; }
  h3 { font-size: 13pt; margin: 16pt 0 6pt; page-break-after: avoid; } h4 { font-size: 11.5pt; margin: 12pt 0 4pt; page-break-after: avoid; }
  p { margin: 0 0 6pt; white-space: pre-line; } code { font-family: Consolas, "Courier New", monospace; font-size: 9.5pt; background: #f1f3f6; padding: 1px 4px; border-radius: 3px; }
  pre { background: #f6f8fa; border: 1px solid #e3e6ea; border-radius: 4px; padding: 8pt 10pt; white-space: pre-wrap; word-break: break-all; page-break-inside: avoid; }
  pre code { background: none; padding: 0; }
  table { width: 100%; border-collapse: collapse; margin: 6pt 0 10pt; font-size: 9.5pt; }
  th, td { border: 1px solid #cfd4da; padding: 4pt 6pt; vertical-align: top; text-align: left; }
  th { background: #eef2f7; } th:first-child, td:first-child { min-width: 21mm; }
  tr { page-break-inside: avoid; } thead { display: table-header-group; }
  blockquote { margin: 6pt 0 10pt; padding: 6pt 10pt; border-left: 3px solid #2d6cdf; background: #f3f7ff; } blockquote p { margin: 0 0 3pt; }
  ul, ol { margin: 3pt 0 8pt; padding-left: 20pt; } li { margin: 2pt 0; }
  hr { border: 0; border-top: 1px solid #d0d4da; margin: 12pt 0; }
  .cover { height: 247mm; display: flex; flex-direction: column; justify-content: center; text-align: center; page-break-after: always; }
  .cover .brand { font-size: 30pt; font-weight: 700; color: #1f2d3d; letter-spacing: 2pt; }
  .cover .sub { font-size: 20pt; color: #2d6cdf; margin: 14pt 0 6pt; font-weight: 600; }
  .cover .en { font-size: 10pt; color: #8a94a3; letter-spacing: 3pt; }
  .cover .meta { margin-top: 40pt; font-size: 11pt; color: #444; line-height: 2; }
  .cover .rule { width: 60mm; height: 3px; background: #2d6cdf; margin: 0 auto 24pt; }
  .toc h2 { page-break-before: avoid; }
  .toc ol { columns: 2; column-gap: 16mm; font-size: 11pt; line-height: 2.1; padding-left: 20pt; margin-top: 8pt; }
`;

const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(TITLE)} 用户操作说明</title><style>${css}</style></head><body>
<div class="cover">
  <div class="brand">${esc(TITLE)}</div>
  <div class="sub">用户操作说明</div>
  <div class="en">FREEPOS CUSTOM EDITION · USER GUIDE</div>
  <div class="meta">${VERSION} · Windows 10 / 11 · ${DATE}<br>开源许可：MIT License</div>
</div>
<div class="toc"><h2 id="toc" style="page-break-before: avoid">目录</h2><ol>${toc.map(t => `<li>${inline(t.text)}</li>`).join('')}</ol></div>
${body}
</body></html>`;

app.whenReady().then(async () => {
  const tmpHtml = path.join(app.getPath('temp'), 'freepos-user-guide.html');
  fs.writeFileSync(tmpHtml, html, 'utf8');
  const win = new BrowserWindow({ show: false, width: 1200, height: 1600 });
  await win.loadFile(tmpHtml);
  await win.webContents.executeJavaScript('document.fonts.ready.then(() => true)');   // 等待系统字体就绪再排版
  const pdf = await win.webContents.printToPDF({
    pageSize: 'A4',
    printBackground: true,
    margins: { top: 0.7, bottom: 0.7, left: 0.63, right: 0.63 },   // 单位：英寸
    displayHeaderFooter: true,
    headerTemplate: '<span></span>',
    footerTemplate: `<div style="width:100%; font-size:8px; color:#8a94a3; padding:0 16mm; display:flex; justify-content:space-between; font-family:'Microsoft YaHei',sans-serif;"><span>${esc(TITLE)} · 用户操作说明 ${VERSION}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`
  });
  fs.writeFileSync(outPath, pdf);
  fs.unlinkSync(tmpHtml, () => {});
  console.log('已生成 ' + outPath + '（' + Math.round(pdf.length / 1024) + ' KB）');
  app.quit();
}).catch(e => { console.error(e); app.exit(1); });
