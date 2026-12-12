import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const HTML = path.join(ROOT, '20261204-dax-editor-初版.html');
const FIX = path.join(ROOT, 'tests/fixtures');
const OUT = path.join(ROOT, 'docs/shots');
fs.mkdirSync(OUT, { recursive: true });

const PORT = 9400 + (process.pid % 300);
const PROFILE = path.join(os.tmpdir(), 'dsh-edge-' + process.pid);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const failures = [];
function eq(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; console.log('  ok   ' + name); }
  else { fail++; failures.push(name + ' 期望 ' + e + ' 实际 ' + a); console.log('  FAIL ' + name + '\n       期望 ' + e + '\n       实际 ' + a); }
}
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; failures.push(name + ' ' + (detail || '')); console.log('  FAIL ' + name + ' ' + (detail || '')); }
}

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.handlers = [];
  }
  async open() {
    await new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = () => rej(new Error('ws error')); });
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id != null) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
      } else {
        this.handlers.forEach((h) => h(msg));
      }
    };
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  on(fn) { this.handlers.push(fn); }
  async eval(expression, timeout = 25000) {
    const pending = this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    const r = await Promise.race([
      pending,
      new Promise((_, rej) => setTimeout(() => rej(new Error('CDP eval 超时：' + String(expression).slice(0, 80))), timeout))
    ]);
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('页面异常: ' + ((d.exception && d.exception.description) || d.text));
    }
    return r.result ? r.result.value : undefined;
  }
}

async function waitFor(fn, timeout = 20000, label = '') {
  const t0 = Date.now();
  let lastErr = null;
  while (Date.now() - t0 < timeout) {
    try {
      if (await fn()) return true;
    } catch (e) { lastErr = e; }
    await sleep(120);
  }
  throw new Error('等待超时 ' + label + (lastErr ? ' / ' + lastErr.message : ''));
}

const base64Of = (p) => fs.readFileSync(p).toString('base64');

async function importFile(cdp, p, name) {
  const b64 = base64Of(p);
  await cdp.eval(`(async () => {
    const bin = atob(${JSON.stringify(b64)});
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const f = new File([u8], ${JSON.stringify(name)});
    const dt = new DataTransfer();
    dt.items.add(f);
    const input = document.getElementById('fileInput');
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
}

const child = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--allow-file-access-from-files', '--hide-scrollbars',
  '--disable-sync', '--no-service-autorun', '--disable-background-networking',
  '--disable-features=msEdgeSyncConfirmationDialog,msEdgeSyncPromo,EdgeSyncPromo',
  '--window-size=1686,1100',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + PROFILE,
  pathToFileURL(HTML).href
], { stdio: 'ignore' });

let cdp = null;
let errors = [];
const dialogs = [];

try {
  console.log('S1-S4 浏览器 E2E（Edge headless + CDP）');
  await waitFor(async () => {
    try {
      const r = await fetch('http://127.0.0.1:' + PORT + '/json/version');
      return r.ok;
    } catch { return false; }
  }, 20000, 'Edge 调试端口');

  const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json();
  const page = list.find((t) => t.type === 'page' && t.url.startsWith('file:'));
  if (!page) throw new Error('没有找到页面目标');

  cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Log.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1686, height: 1100, deviceScaleFactor: 1, mobile: false });

  cdp.on((msg) => {
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      errors.push('exception: ' + ((d.exception && d.exception.description) || d.text));
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push('console.error: ' + msg.params.args.map((a) => a.value || a.description).join(' '));
    }
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      errors.push('log: ' + msg.params.entry.text);
    }
    if (msg.method === 'Page.javascriptDialogOpening') {
      dialogs.push({ type: msg.params.type, message: msg.params.message });
      cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
    }
  });

  await waitFor(() => cdp.eval('typeof window.__test === "object"'), 20000, '页面脚本');
  await waitFor(() => cdp.eval('document.readyState === "complete"'), 15000, '页面就绪');
  await sleep(300);

  // A1 初始状态
  const init = await cdp.eval(`(() => ({
    tables: document.querySelectorAll('.titem').length,
    tabs: document.querySelectorAll('.tab').length,
    empty: !!document.querySelector('#previewBody .empty')
  }))()`);
  eq('A1 初始空状态', init, { tables: 0, tabs: 0, empty: true });

  // A2 导入 xlsx
  await importFile(cdp, path.join(FIX, '销售测试.xlsx'), '销售测试.xlsx');
  await waitFor(() => cdp.eval('document.querySelectorAll(".titem").length === 3'), 20000, 'xlsx 导入');
  const afterXlsx = await cdp.eval(`(() => ({
    tables: [...document.querySelectorAll('.titem .nm')].map(e => e.textContent),
    groups: [...document.querySelectorAll('.cgroup')].map(e => e.textContent),
    colCount: document.querySelectorAll('.citem').length,
    tabs: document.querySelectorAll('.tab').length,
    emptyText: document.querySelector('#previewBody .empty') ? document.querySelector('#previewBody .empty').textContent : ''
  }))()`);
  eq('A2 三张表', afterXlsx.tables, ['销售明细', '产品', '日期']);
  eq('A2 列按三张表分组', afterXlsx.groups, ['销售明细', '产品', '日期']);
  eq('A2 列总数 14', afterXlsx.colCount, 14);
  eq('导入后不自动预览（0 tab）', afterXlsx.tabs, 0);
  ok('空状态提示点查询', afterXlsx.emptyText.includes('查询'), afterXlsx.emptyText);

  const query = async (txt) => {
    await cdp.eval(`(() => {
      const ed = document.getElementById('editor');
      ed.value = ${JSON.stringify(txt)};
      ed.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('btnQuery').click();
      return true;
    })()`);
    await sleep(320);
  };

  await query(`EVALUATE '销售明细'`);
  const q1 = await cdp.eval(`(() => ({
    tabs: [...document.querySelectorAll('.tab')].map(e => e.textContent),
    rows: document.querySelectorAll('#previewBody tbody tr').length,
    foot: document.getElementById('previewFoot').textContent
  }))()`);
  eq('A4 查询出结果 tab', q1.tabs, ['查询结果']);
  eq('A5 首页 50 行', q1.rows, 50);
  ok('A5 行数统计', q1.foot.includes('1,000'), q1.foot);

  // A3 GBK CSV
  await importFile(cdp, path.join(FIX, '中文GBK.csv'), '中文GBK.csv');
  await waitFor(() => cdp.eval('document.querySelectorAll(".titem").length === 4'), 20000, 'GBK 导入');
  eq('A3 GBK 表名', await cdp.eval(`document.querySelectorAll('.titem .nm')[3].textContent`), '中文GBK');
  await query(`EVALUATE '中文GBK'`);
  const gbk = await cdp.eval(`(() => ({
    tabs: [...document.querySelectorAll('.tab')].map(e => e.textContent),
    gbkCols: [...document.querySelectorAll('.citem')].filter((e) => e.dataset.table === '中文GBK').map((e) => e.dataset.name),
    cells: [...document.querySelectorAll('#previewBody tbody tr')].slice(0, 3).map(tr => [...tr.children].map(td => td.textContent))
  }))()`);
  eq('A3 GBK 列名', gbk.gbkCols, ['姓名', '城市', '备注']);
  eq('A3 GBK 结果 tab', gbk.tabs, ['查询结果']);
  ok('A3 中文内容不乱码', JSON.stringify(gbk.cells).includes('张三') && JSON.stringify(gbk.cells).includes('多行\\n内容'), JSON.stringify(gbk.cells));

  // 聚合查询：SUMMARIZECOLUMNS
  await query(`EVALUATE SUMMARIZECOLUMNS('销售明细'[地区], "总金额", SUM('销售明细'[金额]))`);
  const agg = await cdp.eval(`(() => ({
    cols: [...document.querySelectorAll('#previewBody th[data-col]')].map((e) => e.textContent.replace(/[⇅▲▼]/g, '').trim()),
    rows: document.querySelectorAll('#previewBody tbody tr').length,
    foot: document.getElementById('previewFoot').textContent
  }))()`);
  eq('聚合查询列', agg.cols, ['地区', '总金额']);
  eq('聚合查询 5 行', agg.rows, 5);
  ok('聚合查询行数统计', agg.foot.includes('共 5 行'), agg.foot);

  // 回到销售明细做排序/筛选/分页
  await query(`EVALUATE '销售明细'`);
  eq('单表查询 1 个结果 tab', await cdp.eval(`[...document.querySelectorAll('.tab')].map(e => e.textContent)`), ['查询结果']);

  await cdp.eval(`document.querySelector('th[data-col="5"]').click()`);
  await sleep(200);
  eq('A5 金额升序首值', await cdp.eval(`document.querySelector('#previewBody tbody tr td:nth-child(6)').textContent`), '100');
  await cdp.eval(`document.querySelector('th[data-col="5"]').click()`);
  await sleep(200);
  eq('A5 金额降序首值', await cdp.eval(`document.querySelector('#previewBody tbody tr td:nth-child(6)').textContent`), String(Math.round((100 + 999 * 1.37) * 100) / 100));

  await cdp.eval(`(() => {
    const inp = document.querySelectorAll('tr.flt input')[3];
    inp.value = '北京';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(400);
  const filtered = await cdp.eval(`({
    foot: document.getElementById('previewFoot').textContent,
    rows: document.querySelectorAll('#previewBody tbody tr').length
  })`);
  ok('A5 筛选后 200 行', filtered.foot.includes('200'), filtered.foot);
  eq('A5 筛选后首页 50 行', filtered.rows, 50);

  await cdp.eval(`document.querySelector('button[data-pg="next"]').click()`);
  await sleep(200);
  ok('A5 翻页到第 2 页', (await cdp.eval(`document.getElementById('previewFoot').textContent`)).includes('第 2 / 4 页'));
  await cdp.eval(`(() => { const i = document.querySelectorAll('tr.flt input')[3]; i.value = ''; i.dispatchEvent(new Event('input', {bubbles:true})); })()`);
  await sleep(400);

  // A7 5 万行
  const t0 = Date.now();
  await importFile(cdp, path.join(FIX, '大文件50000.csv'), '大文件50000.csv');
  await waitFor(() => cdp.eval('document.querySelectorAll(".titem").length === 5'), 30000, '50k 导入');
  const bigMs = Date.now() - t0;
  await query(`EVALUATE '大文件50000'`);
  const bigInfo = await cdp.eval(`document.getElementById('previewFoot').textContent`);
  ok('A7 5 万行结果 2 万行', bigInfo.includes('20,000'), bigInfo);
  ok('A7 导入耗时 < 5s（实际 ' + bigMs + 'ms）', bigMs < 5000, bigMs + 'ms');

  // 无表头 CSV：拒绝导入
  const beforeReject = await cdp.eval(`document.querySelectorAll('.titem').length`);
  await importFile(cdp, path.join(FIX, '无表头.csv'), '无表头.csv');
  await sleep(800);
  eq('无表头 CSV 拒绝导入（表数不变）', await cdp.eval(`document.querySelectorAll('.titem').length`), beforeReject);
  const rejectToast = await cdp.eval(`document.getElementById('toast').textContent`);
  ok('无表头 CSV 提示原因', rejectToast.includes('表头'), rejectToast);

  // 勾选变化不触发实时预览，但列面板要跟着变
  const tabsBefore = await cdp.eval(`document.querySelectorAll('.tab').length`);
  const groupsBefore = await cdp.eval(`document.querySelectorAll('.cgroup').length`);
  await cdp.eval(`document.querySelectorAll('.tcheck')[0].click()`);
  await sleep(150);
  eq('勾选变化不改变结果', await cdp.eval(`document.querySelectorAll('.tab').length`), tabsBefore);
  eq('取消勾选后列面板少一组', await cdp.eval(`document.querySelectorAll('.cgroup').length`), groupsBefore - 1);
  eq('列面板标题同步表数', await cdp.eval(`document.getElementById('colTitle').textContent`), '· ' + (groupsBefore - 1) + ' 张表');
  eq('未勾选的表不出现在列面板', await cdp.eval(`[...document.querySelectorAll('.cgroup')].map((e) => e.dataset.table)`), ['产品', '日期', '中文GBK', '大文件50000']);

  const shotCols = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, 's6-cols-sync.png'), Buffer.from(shotCols.data, 'base64'));

  await cdp.eval(`document.querySelectorAll('.tcheck')[0].click()`);
  await sleep(150);
  eq('重新勾选后列面板恢复', await cdp.eval(`document.querySelectorAll('.cgroup').length`), groupsBefore);

  // 过期标记
  await cdp.eval(`(() => { const ed = document.getElementById('editor'); ed.value += ' '; ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(150);
  ok('修改 DAX 显示已修改标记', await cdp.eval(`!document.getElementById('staleTag').hidden`));
  await cdp.eval(`document.getElementById('btnQuery').click()`);
  await sleep(250);
  ok('重新查询后标记消失', await cdp.eval(`document.getElementById('staleTag').hidden`));

  // 度量值模式（无 EVALUATE）
  await query(`总金额 = SUM('销售明细'[金额])`);
  const meas = await cdp.eval(`(() => ({
    tab: document.querySelector('.tab') ? document.querySelector('.tab').textContent : '',
    rows: document.querySelectorAll('#previewBody tbody tr').length,
    cols: [...document.querySelectorAll('#previewBody th[data-col]')].map((e) => e.textContent.replace(/[⇅▲▼]/g, '').trim()),
    first: document.querySelector('#previewBody tbody tr td') ? document.querySelector('#previewBody tbody tr td').textContent : ''
  }))()`);
  eq('度量值结果 tab 名称', meas.tab, '总金额');
  eq('度量值结果列名', meas.cols, ['总金额']);
  eq('度量值结果 1 行', meas.rows, 1);
  ok('度量值结果有数值', /^[0-9]/.test(meas.first), meas.first);

  // ---------- S6 DEFINE MEASURE ----------
  const s6Ref = `EVALUATE SUMMARIZECOLUMNS('销售明细'[地区], "总金额", SUM('销售明细'[金额]), "平均", ROUND(AVERAGE('销售明细'[金额]), 2))`;
  await query(s6Ref);
  const s6RefCells = await cdp.eval(`[...document.querySelectorAll('#previewBody tbody tr')].map(tr => [...tr.children].map(td => td.textContent))`);

  await query(`DEFINE MEASURE '销售明细'[总金额] = SUM('销售明细'[金额])
MEASURE '销售明细'[平均金额] = AVERAGE('销售明细'[金额])
EVALUATE SUMMARIZECOLUMNS('销售明细'[地区], "总金额", [总金额], "平均", ROUND([平均金额], 2))`);
  const s6 = await cdp.eval(`(() => ({
    cols: [...document.querySelectorAll('#previewBody th[data-col]')].map((e) => e.textContent.replace(/[⇅▲▼]/g, '').trim()),
    cells: [...document.querySelectorAll('#previewBody tbody tr')].map(tr => [...tr.children].map(td => td.textContent)),
    foot: document.getElementById('previewFoot').textContent,
    kw: [...document.querySelectorAll('#hlPre .tok-kw')].map((e) => e.textContent)
  }))()`);
  eq('S6 DEFINE 度量列名', s6.cols, ['地区', '总金额', '平均']);
  eq('S6 DEFINE 结果 5 行', s6.cells.length, 5);
  eq('S6 DEFINE 结果与直接写表达式一致', s6.cells, s6RefCells);
  ok('S6 DEFINE 行数统计', s6.foot.includes('共 5 行'), s6.foot);
  ok('S6 DEFINE / MEASURE 关键字高亮', s6.kw.includes('DEFINE') && s6.kw.includes('MEASURE'), JSON.stringify(s6.kw));

  const shot6 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, 's6-define.png'), Buffer.from(shot6.data, 'base64'));

  await query(`DEFINE MEASURE '销售明细'[A] = [B]
MEASURE '销售明细'[B] = [A]
EVALUATE ROW("x", [A])`);
  const s6err = await cdp.eval(`document.getElementById('toast').textContent`);
  ok('S6 度量循环引用提示', s6err.includes('循环引用'), s6err);
  eq('S6 出错后保留上一版结果', await cdp.eval(`document.querySelectorAll('#previewBody tbody tr').length`), 5);

  await query(`DEFINE MEASURE '销售明细'[总金额] = SUM('销售明细'[金额])`);
  const s6err2 = await cdp.eval(`document.getElementById('toast').textContent`);
  ok('S6 DEFINE 缺 EVALUATE 提示', s6err2.includes('EVALUATE'), s6err2);

  // 截图 1
  const dax1 = `EVALUATE
SUMMARIZECOLUMNS(
    '销售明细'[地区],
    "总金额", SUM('销售明细'[金额])
)`;
  await cdp.eval(`document.querySelectorAll('.titem')[0].click()`);
  await query(dax1);
  await cdp.eval(`document.getElementById('toast').className = ''`);
  await sleep(350);
  const shot1 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, 's1-main.png'), Buffer.from(shot1.data, 'base64'));

  // ---------- S2 ----------
  eq('S2 函数库数量', await cdp.eval(`document.getElementById('funcCount').textContent`), '76 个');

  await cdp.eval(`(() => {
    const ed = document.getElementById('editor');
    ed.value = '';
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    const inp = document.getElementById('funcSearch');
    inp.focus();
    inp.value = ${JSON.stringify('计算')};
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(200);
  const panel = await cdp.eval(`(() => {
    const items = [...document.querySelectorAll('#funcList .fitem')];
    return {
      open: !document.getElementById('funcPanel').hidden,
      first: items[0] ? items[0].querySelector('code').textContent : '',
      firstDesc: items[0] ? items[0].querySelector('.fdesc').textContent : '',
      marks: document.querySelectorAll('#funcList mark').length
    };
  })()`);
  ok('S2 搜索「计算」打开面板', panel.open);
  eq('S2 首条 CALCULATE', panel.first, 'CALCULATE');
  ok('S2 卡片含一句话说明', panel.firstDesc.includes('筛选上下文'), panel.firstDesc);
  ok('S2 命中高亮', panel.marks > 0, String(panel.marks));

  await cdp.eval(`document.querySelectorAll('#funcList .fitem')[0].click()`);
  await sleep(150);
  const ins = await cdp.eval(`(() => {
    const ed = document.getElementById('editor');
    return { v: ed.value, sel: ed.value.slice(ed.selectionStart, ed.selectionEnd), closed: document.getElementById('funcPanel').hidden, q: document.getElementById('funcSearch').value };
  })()`);
  ok('插入 CALCULATE 多行示例', ins.v.startsWith('CALCULATE(\n    <表达式>,'), JSON.stringify(ins.v));
  eq('首个占位符被选中', ins.sel, '<表达式>');
  ok('插入后面板关闭并清空搜索', ins.closed === true && ins.q === '');

  // 时间类函数：搜「时间」能列出来
  await cdp.eval(`(() => {
    const i = document.getElementById('funcSearch');
    i.focus(); i.value = '时间'; i.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(200);
  const timeList = await cdp.eval(`[...document.querySelectorAll('#funcList .fitem code')].map((e) => e.textContent)`);
  ok('搜「时间」列出时间函数', ['NOW', 'TODAY', 'DATE', 'YEAR', 'DATEADD'].every((n) => timeList.includes(n)), timeList.slice(0, 10).join(','));
  eq('搜「时间」首条 NOW', timeList[0], 'NOW');
  const shotTime = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, 's8-time-search.png'), Buffer.from(shotTime.data, 'base64'));
  ok('NOW 有示例行', (await cdp.eval(`[...document.querySelectorAll('#funcList .fitem')].filter((li) => li.querySelector('code').textContent === 'NOW')[0].querySelector('.fex').textContent`)) === '例：NOW()');
  await cdp.eval(`(() => { const i = document.getElementById('funcSearch'); i.value = ''; i.blur(); return true; })()`);
  await sleep(120);

  await cdp.eval(`(() => {
    const ed = document.getElementById('editor');
    ed.value = '';
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    const inp = document.getElementById('funcSearch');
    inp.focus();
    inp.value = 'switch';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(150);
  await cdp.eval(`(() => {
    const item = [...document.querySelectorAll('#funcList .fitem')].find((li) => li.querySelector('code').textContent === 'SWITCH');
    item.click();
    return true;
  })()`);
  await sleep(250);
  const snip = await cdp.eval(`(() => {
    const ed = document.getElementById('editor');
    return {
      v: ed.value,
      sel: ed.value.slice(ed.selectionStart, ed.selectionEnd),
      phs: document.querySelectorAll('#hlPre .tok-ph').length,
      fns: document.querySelectorAll('#hlPre .tok-fn').length
    };
  })()`);
  ok('SWITCH 插入多行示例代码', snip.v === 'SWITCH(\n    <表达式>,\n    <值1>, <结果1>,\n    <值2>, <结果2>,\n    <默认值>\n)', JSON.stringify(snip.v));
  eq('SWITCH 首个占位符被选中', snip.sel, '<表达式>');
  eq('高亮层 6 个灰色占位符', snip.phs, 6);
  ok('高亮层函数着色', snip.fns >= 1, String(snip.fns));

  await cdp.send('Input.insertText', { text: 'X' });
  await sleep(200);
  ok('输入直接替换占位符', (await cdp.eval(`document.getElementById('editor').value`)).includes('    X,'));
  await cdp.eval(`document.getElementById('editor').dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))`);
  await sleep(150);
  eq('Tab 跳到下一个占位符', await cdp.eval(`(() => { const ed = document.getElementById('editor'); return ed.value.slice(ed.selectionStart, ed.selectionEnd); })()`), '<值1>');

  // 悬停提示
  const tip = await cdp.eval(`(() => {
    const el = document.querySelector('#hlPre .tok-ph');
    const r = el.getBoundingClientRect();
    document.getElementById('editor').dispatchEvent(new MouseEvent('mousemove', {
      clientX: Math.round(r.left + r.width / 2), clientY: Math.round(r.top + r.height / 2), bubbles: true
    }));
    const t = document.getElementById('phTip');
    return { hidden: t.hidden, text: t.textContent };
  })()`);
  ok('占位符悬停出现提示', tip.hidden === false, JSON.stringify(tip));
  ok('提示含参数含义与参考代码', tip.text.includes('要匹配的值') && tip.text.includes('"北京"'), tip.text);
  const shotTip = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, 's3-tooltip.png'), Buffer.from(shotTip.data, 'base64'));

  // ---------- 占位符：背景板行为 ----------
  const pressKey = async (k, code, vk) => {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  };
  const setEditor = async (v, s, e) => {
    await cdp.eval(`(() => {
      const ed = document.getElementById('editor');
      ed.value = ${JSON.stringify(v)};
      ed.dispatchEvent(new Event('input', { bubbles: true }));
      ed.focus();
      ed.selectionStart = ${s};
      ed.selectionEnd = ${e == null ? s : e};
      return true;
    })()`);
    await sleep(120);
  };

  await setEditor('SUM(<列>)', 5);
  await cdp.eval(`document.getElementById('editor').dispatchEvent(new Event('click', { bubbles: true }))`);
  eq('点击占位符整段选中', await cdp.eval(`(() => { const ed = document.getElementById('editor'); return ed.value.slice(ed.selectionStart, ed.selectionEnd); })()`), '<列>');

  await setEditor('SUM(<列>)', 5);
  await cdp.send('Input.insertText', { text: 'X' });
  await sleep(200);
  eq('光标在占位符里直接输入即覆盖', await cdp.eval(`document.getElementById('editor').value`), 'SUM(X)');

  await setEditor('SUM(<列>)', 7);
  await pressKey('Backspace', 'Backspace', 8);
  await sleep(150);
  eq('退格整块删掉占位符', await cdp.eval(`document.getElementById('editor').value`), 'SUM()');
  await sleep(250);
  eq('删掉的占位符不会自己回来', await cdp.eval(`document.getElementById('editor').value`), 'SUM()');
  await setEditor('SUM(<列>)', 4);
  await pressKey('Delete', 'Delete', 46);
  await sleep(150);
  eq('Delete 也整块删掉', await cdp.eval(`document.getElementById('editor').value`), 'SUM()');
  await setEditor('SUM(<列>)', 0, 9);
  await pressKey('Backspace', 'Backspace', 8);
  await sleep(150);
  eq('选中整段仍能删除', await cdp.eval(`document.getElementById('editor').value`), '');
  const swText = 'SWITCH(<表达式>, <值1>, <结果1>, <默认值>)';
  await setEditor(swText, swText.indexOf('<结果1>'));
  await pressKey('Delete', 'Delete', 46);
  await sleep(150);
  eq('删占位符顺带吞掉前面的逗号', await cdp.eval(`document.getElementById('editor').value`), 'SWITCH(<表达式>, <值1>, <默认值>)');
  await setEditor('SUM(<列>)', 5, 9);
  await pressKey('Backspace', 'Backspace', 8);
  await sleep(150);
  eq('只选占位符也能删掉', await cdp.eval(`document.getElementById('editor').value`), 'SUM(');
  await setEditor('SUM(<列>)', 5, 7);
  await pressKey('Backspace', 'Backspace', 8);
  await sleep(150);
  eq('只选占位符一半也按整块删，不留碎片', await cdp.eval(`document.getElementById('editor').value`), 'SUM()');
  await setEditor('SUM(<列>)', 7);
  await cdp.send('Input.insertText', { text: 'Y' });
  await sleep(200);
  eq('占位符末尾输入也覆盖', await cdp.eval(`document.getElementById('editor').value`), 'SUM(Y)');

  await setEditor('SUM(X)', 4, 5);
  await pressKey('Backspace', 'Backspace', 8);
  await sleep(200);
  eq('删掉填写的值后占位符复原', await cdp.eval(`document.getElementById('editor').value`), 'SUM(<列>)');
  eq('复原的占位符自动选中', await cdp.eval(`(() => { const ed = document.getElementById('editor'); return ed.value.slice(ed.selectionStart, ed.selectionEnd); })()`), '<列>');

  // 不同函数给出不同示例
  await setEditor('SUM(<列>)', 0);
  const sumTip = await cdp.eval(`(() => {
    const el = document.querySelector('#hlPre .tok-ph');
    const r = el.getBoundingClientRect();
    document.getElementById('editor').dispatchEvent(new MouseEvent('mousemove', { clientX: Math.round(r.left + r.width / 2), clientY: Math.round(r.top + r.height / 2), bubbles: true }));
    return document.getElementById('phTip').textContent;
  })()`);
  ok('SUM 占位符示例按函数变化', sumTip.includes("例：'销售明细'[金额]") && sumTip.includes("SUM('销售明细'[金额])"), sumTip);

  await setEditor('MAXX(<表>, <表达式>)', 0);
  const maxxTip = await cdp.eval(`(() => {
    const els = document.querySelectorAll('#hlPre .tok-ph');
    const el = els[1];
    const r = el.getBoundingClientRect();
    document.getElementById('editor').dispatchEvent(new MouseEvent('mousemove', { clientX: Math.round(r.left + r.width / 2), clientY: Math.round(r.top + r.height / 2), bubbles: true }));
    return document.getElementById('phTip').textContent;
  })()`);
  ok('MAXX 第二个参数示例不同', maxxTip.includes("例：'销售明细'[单价]") && maxxTip.includes('MAXX('), maxxTip);
  ok('两个函数的示例不相同', sumTip !== maxxTip);

  // 函数面板展示整例
  await cdp.eval(`(() => {
    const ed = document.getElementById('editor');
    ed.value = '';
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    const i = document.getElementById('funcSearch');
    i.focus(); i.value = 'sum'; i.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(200);
  ok('函数面板每个函数带示例', (await cdp.eval(`document.querySelector('#funcList .fitem .fex').textContent`)).startsWith('例：SUM('), await cdp.eval(`document.querySelector('#funcList .fitem .fex').textContent`));
  await cdp.eval(`(() => {
    const i = document.getElementById('funcSearch');
    i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    i.blur();
    return true;
  })()`);

  await setEditor("SUMMARIZECOLUMNS(\n    <分组列>,\n    \"总金额\", SUM(<列>)\n)", 0);
  const shotPh = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, 's7-placeholders.png'), Buffer.from(shotPh.data, 'base64'));

  // ---------- C8 中文 IME 组字 ----------
  await setEditor('SUM(', 4);
  await cdp.send('Input.imeSetComposition', { text: '中文', selectionStart: 2, selectionEnd: 2 });
  await sleep(150);
  ok('IME 组字期间进入 composing 态', await cdp.eval(`document.getElementById('editorBox').classList.contains('composing')`));
  await cdp.send('Input.insertText', { text: '中文' });
  await sleep(200);
  const ime = await cdp.eval(`(() => ({
    v: document.getElementById('editor').value,
    composing: document.getElementById('editorBox').classList.contains('composing'),
    fn: document.querySelectorAll('#hlPre .tok-fn').length
  }))()`);
  eq('IME 提交后文本正确', ime.v, 'SUM(中文');
  ok('IME 结束退出 composing 态', ime.composing === false);
  ok('IME 提交后高亮恢复', ime.fn >= 1, String(ime.fn));

  // ---------- S3 ----------
  await cdp.eval(`(() => {
    const ed = document.getElementById('editor');
    ed.value = 'SUM(1)';
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    ed.selectionStart = ed.selectionEnd = 4;
    ed.dispatchEvent(new Event('click', { bubbles: true }));
    return true;
  })()`);
  await sleep(150);
  eq('括号配对高亮 2 个', await cdp.eval(`document.querySelectorAll('#hlPre .br-match').length`), 2);

  await cdp.eval(`(() => {
    const ed = document.getElementById('editor');
    ed.value = 'SUM(1';
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(120);
  eq('未闭合括号标红 1 个', await cdp.eval(`document.querySelectorAll('#hlPre .tok-br.err').length`), 1);

  await cdp.eval(`(() => {
    const ed = document.getElementById('editor');
    ed.value = 'FOOBAR(1)';
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(120);
  eq('未知函数标红 1 个', await cdp.eval(`document.querySelectorAll('#hlPre .tok-fn.tok-err').length`), 1);

  await cdp.eval(`(() => {
    const ed = document.getElementById('editor');
    ed.value = 'CONTAINSSTRING([x], "a")';
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(120);
  eq('已知函数不标红', await cdp.eval(`document.querySelectorAll('#hlPre .tok-fn.tok-err').length`), 0);

  await cdp.eval(`(() => {
    const ed = document.getElementById('editor');
    ed.value = 'CALCULATE(';
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    ed.selectionStart = ed.selectionEnd = ed.value.length;
    ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    return true;
  })()`);
  await sleep(120);
  eq('回车在括号后自动缩进', await cdp.eval(`document.getElementById('editor').value`), 'CALCULATE(\n    ');

  await cdp.eval(`(() => {
    const ed = document.getElementById('editor');
    ed.value = 'X = ';
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    ed.selectionStart = ed.selectionEnd = 4;
    ed.focus();
    return true;
  })()`);
  await cdp.send('Input.insertText', { text: '[' });
  await sleep(250);
  const comp = await cdp.eval(`(() => ({
    open: !document.getElementById('colPanel').hidden,
    n: document.querySelectorAll('#colList li').length,
    first: document.querySelector('#colList li span') ? document.querySelector('#colList li span').textContent : ''
  }))()`);
  ok('输入 [ 弹出列补全', comp.open === true, JSON.stringify(comp));
  eq('补全列出 7 列', comp.n, 7);
  eq('首项为订单号', comp.first, '订单号');
  const shotCol = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, 's3-complete.png'), Buffer.from(shotCol.data, 'base64'));
  await cdp.eval(`document.getElementById('editor').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
  await sleep(150);
  eq('补全插入列名', await cdp.eval(`document.getElementById('editor').value`), "X = '销售明细'[订单号]");

  // ---------- S4 ----------
  await cdp.eval(`(() => { const ed = document.getElementById('editor'); ed.value = ''; ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(450);
  await cdp.eval(`(() => { const ed = document.getElementById('editor'); ed.value = 'A'; ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(450);
  await cdp.eval(`(() => { const ed = document.getElementById('editor'); ed.value = 'AB'; ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(450);
  ok('撤销按钮可用', await cdp.eval(`!document.getElementById('btnUndo').disabled`));
  await cdp.eval(`document.getElementById('btnUndo').click()`);
  await sleep(150);
  eq('撤销回到上一步', await cdp.eval(`document.getElementById('editor').value`), 'A');
  await cdp.eval(`document.getElementById('btnRedo').click()`);
  await sleep(150);
  eq('重做回到 AB', await cdp.eval(`document.getElementById('editor').value`), 'AB');

  eq('S12 旧 .dax 导出/打开入口已移除', await cdp.eval(`!document.getElementById('btnSave') && !document.getElementById('btnOpen') && !document.getElementById('daxInput')`), true);

  await cdp.eval(`(() => {
    const ed = document.getElementById('editor');
    ed.selectionStart = 0;
    ed.selectionEnd = 8;
    return true;
  })()`);
  await cdp.eval(`document.getElementById('btnCopy').click()`);
  await sleep(300);
  ok('复制按钮有反馈', /复制|剪贴板/.test(await cdp.eval(`document.getElementById('toast').textContent`)));

  // 表 / 列 复制按钮
  eq('表复制按钮数据', await cdp.eval(`document.querySelector('.titem .copybtn').dataset.copy`), "'销售明细'");
  eq('列复制按钮数据', await cdp.eval(`document.querySelector('.citem .copybtn').dataset.copy`), "'销售明细'[订单号]");
  await cdp.eval(`document.querySelector('.titem .copybtn').click()`);
  await sleep(250);
  ok('点击表复制有反馈', /已复制|复制失败/.test(await cdp.eval(`document.getElementById('toast').textContent`)));

  // Ctrl+V 粘贴（合成 paste 事件）
  const pasted = await cdp.eval(`(() => {
    const ed = document.getElementById('editor');
    ed.value = '';
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    ed.focus();
    ed.selectionStart = ed.selectionEnd = 0;
    const dt = new DataTransfer();
    dt.setData('text/plain', 'PASTED');
    ed.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    return ed.value;
  })()`);
  ok('粘贴进入编辑器', pasted.includes('PASTED'), pasted);

  await cdp.eval(`document.getElementById('btnPaste').click()`);
  await sleep(400);
  ok('粘贴按钮有反馈', /粘贴|剪贴板/.test(await cdp.eval(`document.getElementById('toast').textContent`)));

  await cdp.eval(`(() => {
    const ed = document.getElementById('editor');
    ed.value = 'SUM(1';
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('btnQuery').click();
    return true;
  })()`);
  await sleep(300);
  ok('查询校验未闭合括号', (await cdp.eval(`document.getElementById('toast').textContent`)).includes('括号'));

  // 键盘插入 / 符号面板
  await cdp.eval(`(() => {
    const ed = document.getElementById('editor');
    ed.value = 'X = ';
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    ed.selectionStart = ed.selectionEnd = 4;
    const inp = document.getElementById('funcSearch');
    inp.focus();
    inp.value = 'sum';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(150);
  await cdp.eval(`(() => {
    const inp = document.getElementById('funcSearch');
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    return true;
  })()`);
  await sleep(150);
  eq('S2 键盘 ↓ + Enter 插入 SUMX', await cdp.eval(`document.getElementById('editor').value`), 'X = SUMX(<表>, <表达式>)');

  await cdp.eval(`(() => {
    const i = document.getElementById('funcSearch');
    i.focus();
    i.value = 'a';
    i.dispatchEvent(new Event('input', { bubbles: true }));
    i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return true;
  })()`);
  ok('S2 Esc 关闭面板', await cdp.eval(`document.getElementById('funcPanel').hidden`));

  await cdp.eval(`(() => {
    const ed = document.getElementById('editor');
    ed.value = '';
    ed.focus();
    const chip = [...document.querySelectorAll('.chip')].find((c) => c.textContent === 'VAR');
    chip.click();
    return true;
  })()`);
  eq('S2 符号面板插入 VAR', await cdp.eval(`document.getElementById('editor').value`), 'VAR ');
  eq('符号按钮带工具提示', await cdp.eval(`document.querySelectorAll('.chip')[0].getAttribute('title')`), '插入括号，光标在中间');

  await cdp.eval(`(() => {
    const ed = document.getElementById('editor');
    ed.value = '';
    ed.focus();
    const chip = [...document.querySelectorAll('.chip')].find((c) => c.textContent === 'DEFINE');
    chip.click();
    return true;
  })()`);
  eq('S2 符号面板插入 DEFINE', await cdp.eval(`document.getElementById('editor').value`), 'DEFINE\n');

  // 行号
  await cdp.eval(`(() => {
    const ed = document.getElementById('editor');
    ed.value = 'a\\nb\\nc\\nd';
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  eq('S2 行号 1-4', await cdp.eval(`document.getElementById('gutterInner').textContent`), '1\n2\n3\n4');

  const lines200 = Array.from({ length: 200 }, (_, i) => 'line ' + i).join('\n');
  const sc = await cdp.eval(`(() => {
    const ed = document.getElementById('editor');
    ed.value = ${JSON.stringify(lines200)};
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    ed.scrollTop = 240;
    ed.dispatchEvent(new Event('scroll'));
    return { t: document.getElementById('gutterInner').style.transform, ws: getComputedStyle(ed).whiteSpace, n: document.getElementById('gutterInner').dataset.n };
  })()`);
  ok('S2 行号滚动同步', sc.t === 'translateY(-240px)', JSON.stringify(sc));
  ok('S2 编辑器不自动换行', sc.ws === 'pre', sc.ws);
  eq('S2 行号总数 200', sc.n, '200');

  eq('S2 面板标题灰底', await cdp.eval(`getComputedStyle(document.querySelector('.card>.hd')).backgroundColor`), 'rgb(245, 247, 250)');

  // 截图 2：先查询销售明细，再插入 SWITCH
  await cdp.eval(`document.querySelectorAll('.titem')[0].click()`);
  await query(dax1);
  await sleep(150);
  await cdp.eval(`(() => {
    const ed = document.getElementById('editor');
    ed.value = '';
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    const inp = document.getElementById('funcSearch');
    inp.focus();
    inp.value = 'switch';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(200);
  await cdp.eval(`(() => {
    const item = [...document.querySelectorAll('#funcList .fitem')].find((li) => li.querySelector('code').textContent === 'SWITCH');
    item.click();
    return true;
  })()`);
  await sleep(300);
  await cdp.eval(`document.getElementById('toast').className = ''`);
  await sleep(350);
  const shot2 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, 's2-main.png'), Buffer.from(shot2.data, 'base64'));

  // 截图 3：语法分色
  const dax3 = `SWITCH(
    TRUE(),
    CONTAINSSTRING(_tag, "brand"), [@kn],
    CONTAINSSTRING(_tag, "general"), [@gn],
    [@psname]
)`;
  await cdp.eval(`(() => {
    const ed = document.getElementById('editor');
    ed.value = ${JSON.stringify(dax3)};
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    ed.selectionStart = ed.selectionEnd = 0;
    ed.blur();
    return true;
  })()`);
  await sleep(250);
  const shot3 = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, 's2-colors.png'), Buffer.from(shot3.data, 'base64'));

  // A6 比例
  const widths = await cdp.eval(`[...document.querySelectorAll('.app > .col')].map(c => Math.round(c.getBoundingClientRect().width))`);
  const total = widths.reduce((a, b) => a + b, 0);
  const pct = widths.map((w) => Math.round((w / total) * 100));
  ok('A6 三栏比例 ≈ 22:50:28（实际 ' + pct.join(':') + '）', Math.abs(pct[0] - 22) <= 2 && Math.abs(pct[1] - 50) <= 2 && Math.abs(pct[2] - 28) <= 2, JSON.stringify(widths));
  ok('A6 无横向溢出', await cdp.eval('document.documentElement.scrollWidth <= window.innerWidth + 1'));

  // 窄屏单列
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 1000, deviceScaleFactor: 1, mobile: false });
  await sleep(250);
  eq('窄屏切换为单列', await cdp.eval(`getComputedStyle(document.querySelector('.app')).gridTemplateColumns.split(' ').length`), 1);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1686, height: 1100, deviceScaleFactor: 1, mobile: false });
  await sleep(200);

  // ---------- 移除表 ----------
  const tcount = () => cdp.eval(`document.querySelectorAll('.titem').length`);
  eq('移除表前 5 张', await tcount(), 5);

  await cdp.eval(`(() => { window.confirm = () => false; return true; })()`);
  await cdp.eval(`document.querySelectorAll('.titem')[0].querySelector('.delbtn').click()`);
  await sleep(150);
  eq('取消确认不移除', await tcount(), 5);

  const removedName = await cdp.eval(`document.querySelectorAll('.titem .nm')[0].textContent`);
  await cdp.eval(`(() => { window.confirm = () => true; return true; })()`);
  await cdp.eval(`document.querySelectorAll('.titem')[0].querySelector('.delbtn').click()`);
  await sleep(200);
  eq('确认后移除 1 张', await tcount(), 4);
  ok('被移除的表不在列表', !(await cdp.eval(`[...document.querySelectorAll('.titem .nm')].map((e) => e.textContent)`)).includes(removedName), removedName);
  eq('表数标题同步', await cdp.eval(`document.getElementById('tableCount').textContent`), '4');
  eq('状态栏统计同步', await cdp.eval(`document.getElementById('statusMeta').textContent`), '4 张表 · 20,045 行');
  eq('切换表下拉同步', await cdp.eval(`document.querySelectorAll('#tableSelect option').length`), 4);
  eq('列面板同步减少一组', await cdp.eval(`document.querySelectorAll('.cgroup').length`), 4);
  ok('移除有提示', (await cdp.eval(`document.getElementById('toast').textContent`)).includes('已移除'), await cdp.eval(`document.getElementById('toast').textContent`));

  const shotRemove = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, 's6-remove.png'), Buffer.from(shotRemove.data, 'base64'));

  // 删掉当前表 → 当前表自动切换
  await cdp.eval(`document.querySelectorAll('.titem')[1].click()`);
  await sleep(120);
  const curName = await cdp.eval(`document.querySelector('.titem.cur .nm').textContent`);
  await cdp.eval(`document.querySelectorAll('.titem')[1].querySelector('.delbtn').click()`);
  await sleep(200);
  const curAfter = await cdp.eval(`document.querySelector('.titem.cur .nm') ? document.querySelector('.titem.cur .nm').textContent : ''`);
  ok('删除当前表后自动切换', curAfter && curAfter !== curName, curName + ' → ' + curAfter);

  // 删到空
  const leftCount = await cdp.eval(`(() => {
    let guard = 0;
    while (document.querySelector('.delbtn') && guard++ < 20) document.querySelector('.delbtn').click();
    return document.querySelectorAll('.titem').length;
  })()`);
  eq('删到 0 张', leftCount, 0);
  eq('表数标题归零', await cdp.eval(`document.getElementById('tableCount').textContent`), '0');
  ok('空表提示', (await cdp.eval(`document.getElementById('tableList').textContent`)).includes('还没有表'));
  eq('无表时下拉禁用', await cdp.eval(`document.getElementById('tableSelect').disabled`), true);
  ok('列面板空提示', (await cdp.eval(`document.getElementById('columnList').textContent`)).includes('先导入并选择一张表'));

  // 清空后仍可重新导入并查询
  await importFile(cdp, path.join(FIX, '销售测试.xlsx'), '销售测试.xlsx');
  await waitFor(() => cdp.eval('document.querySelectorAll(".titem").length === 3'), 20000, '清空后重新导入');
  eq('清空后可重新导入', await cdp.eval(`[...document.querySelectorAll('.titem .nm')].map((e) => e.textContent)`), ['销售明细', '产品', '日期']);
  await query(`EVALUATE SUMMARIZECOLUMNS('销售明细'[地区], "行数", COUNTROWS('销售明细'))`);
  eq('重新导入后查询正常', await cdp.eval(`document.querySelectorAll('#previewBody tbody tr').length`), 5);

  // S10 函数库：入口 / 查 / 批量增 / 批量改 / 批量删 / 恢复内置 / 持久化
  await cdp.eval(`document.getElementById('btnLib').click()`);
  await waitFor(() => cdp.eval(`!document.getElementById('libMask').hidden`), 5000, '函数库弹窗');
  eq('S10 函数库默认 76 条', await cdp.eval(`document.getElementById('libCount').textContent`), '76 个');
  await cdp.eval(`(() => { const s = document.getElementById('libSearch'); s.value = '时间'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  eq('S10 弹窗内搜「时间」17 条', await cdp.eval(`document.querySelectorAll('#libRows .librow').length`), 17);
  await cdp.eval(`(() => { const s = document.getElementById('libSearch'); s.value = ''; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);

  await cdp.eval(`document.getElementById('libNew').click()`);
  await waitFor(() => cdp.eval(`!document.getElementById('libEditView').hidden`), 5000, '新增面板');
  const impText = [
    '名称：月差',
    '一句话说明：两个日期相差的月数',
    '函数：MONTHDIFF(<开始日期>, <结束日期>)',
    '分类：时间',
    '关键词：月份差',
    "示例：DATEDIFF(DATE(2026,1,1), DATE(2026,12,31), MONTH)",
    '',
    '名称：占比',
    '说明：当前值占合计的比例',
    '函数：RATIO(<分子>, <分母>)',
    '分类：数学'
  ].join('\n');
  await cdp.eval(`(() => { const t = document.getElementById('libText'); t.value = ${JSON.stringify(impText)}; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await waitFor(() => cdp.eval(`document.getElementById('libPrev').textContent.includes('解析到')`), 5000, '解析预览');
  eq('S10 预览解析到 2 条', await cdp.eval(`document.getElementById('libPrev').textContent.includes('解析到 2 条')`), true);
  eq('S10 预览无格式错误', await cdp.eval(`document.querySelectorAll('#libPrev .liberr').length`), 0);
  const impShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, 's10-import.png'), Buffer.from(impShot.data, 'base64'));
  await cdp.eval(`document.getElementById('libSave').click()`);
  await waitFor(() => cdp.eval(`document.getElementById('libListView').hidden === false`), 5000, '保存后回列表');
  eq('S10 批量新增后 78 条', await cdp.eval(`document.getElementById('libCount').textContent`), '78 个');
  const libShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, 's10-lib.png'), Buffer.from(libShot.data, 'base64'));

  const libRowCheck = async (name) => cdp.eval(`(() => {
    const rows = [...document.querySelectorAll('#libRows .librow')];
    for (const r of rows) {
      const c = r.querySelector('.libfn code');
      if (c && c.textContent === ${JSON.stringify(name)}) {
        const cb = r.querySelector('input[type=checkbox]');
        cb.checked = true;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
    }
    return false;
  })()`);
  ok('S10 勾选 MONTHDIFF', await libRowCheck('MONTHDIFF'));
  ok('S10 勾选 RATIO', await libRowCheck('RATIO'));
  eq('S10 已选 2 个', await cdp.eval(`document.getElementById('libSelInfo').textContent`), '已选 2 个');
  await cdp.eval(`document.getElementById('libBatch').click()`);
  await waitFor(() => cdp.eval(`document.getElementById('libText').value.includes('MONTHDIFF') && document.getElementById('libText').value.includes('RATIO')`), 5000, '批量编辑带上两条');
  eq('S10 批量编辑标题', await cdp.eval(`document.getElementById('libEditTitle').textContent`), '批量编辑 2 个');
  await cdp.eval(`(() => {
    const t = document.getElementById('libText');
    t.value = t.value.replace('说明：当前值占合计的比例', '说明：占比（批量改过）');
    t.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await cdp.eval(`document.getElementById('libSave').click()`);
  await waitFor(() => cdp.eval(`document.getElementById('libListView').hidden === false`), 5000, '批量保存');
  eq('S10 批量改后仍是 78 条', await cdp.eval(`document.getElementById('libCount').textContent`), '78 个');
  const ratioDesc = await cdp.eval(`(() => {
    const rows = [...document.querySelectorAll('#libRows .librow')];
    for (const r of rows) { const c = r.querySelector('.libfn code'); if (c && c.textContent === 'RATIO') return r.querySelector('.libdesc').textContent; }
    return '';
  })()`);
  eq('S10 批量改的说明已生效', ratioDesc, '占比（批量改过）');

  await cdp.eval(`document.getElementById('libClose').click()`);
  eq('S10 弹窗可关闭', await cdp.eval(`document.getElementById('libMask').hidden`), true);
  eq('S10 主面板计数跟着变', await cdp.eval(`document.getElementById('funcCount').textContent`), '78 个 · 自定义');
  await cdp.eval(`(() => { const s = document.getElementById('funcSearch'); s.value = '月差'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  eq('S10 主面板搜到新函数', await cdp.eval(`document.querySelector('#funcList .fitem code').textContent`), 'MONTHDIFF');
  ok('S10 新函数示例进面板', (await cdp.eval(`document.querySelector('#funcList .fex').textContent`)).includes('MONTHDIFF(DATEDIFF('));
  await cdp.eval(`document.querySelector('#funcList .fitem').click()`);
  ok('S10 新函数插入带占位符', (await cdp.eval(`document.getElementById('editor').value`)).includes('MONTHDIFF(<开始日期>, <结束日期>)'));

  await cdp.eval(`document.getElementById('btnLib').click()`);
  await waitFor(() => cdp.eval(`!document.getElementById('libMask').hidden`), 5000, '重开函数库');
  await cdp.eval(`(() => { const s = document.getElementById('libSearch'); s.value = 'MONTHDIFF'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await cdp.eval(`(() => { const rows = [...document.querySelectorAll('#libRows .librow')]; rows[0].querySelector('button[data-act=edit]').click(); })()`);
  await waitFor(() => cdp.eval(`document.getElementById('libText').value.includes('名称：月差')`), 5000, '单条编辑预填');
  eq('S10 单条编辑模式', await cdp.eval(`document.getElementById('libEditTitle').textContent`), '编辑 MONTHDIFF');
  await cdp.eval(`document.getElementById('libSave').click()`);
  await waitFor(() => cdp.eval(`document.getElementById('libListView').hidden === false`), 5000, '单条保存');

  // 格式错误：拦下保存并报错
  await cdp.eval(`document.getElementById('libNew').click()`);
  await waitFor(() => cdp.eval(`!document.getElementById('libEditView').hidden`), 5000, '错误用例编辑器');
  await cdp.eval(`(() => { const t = document.getElementById('libText'); t.value = '名称：坏例子\\n说明：没有函数行'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await cdp.eval(`document.getElementById('libSave').click()`);
  await waitFor(() => cdp.eval(`document.getElementById('toast').textContent.includes('格式')`), 5000, '格式错误提示');
  ok('S10 格式错误有行号提示', (await cdp.eval(`document.getElementById('libPrev').textContent`)).includes('第 1 行'));
  await cdp.eval(`document.getElementById('libEditBack').click()`);
  await cdp.eval(`(() => { const s = document.getElementById('libSearch'); s.value = ''; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await waitFor(() => cdp.eval(`document.getElementById('libCount').textContent === '78 个'`), 5000, '坏例子没入库');
  eq('S10 格式错误的条目没入库', await cdp.eval(`document.getElementById('libCount').textContent`), '78 个');

  await cdp.eval(`window.confirm = () => true`);
  await cdp.eval(`(() => { const s = document.getElementById('libSearch'); s.value = 'MONTHDIFF'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await cdp.eval(`document.getElementById('libAll').click()`);
  eq('S10 全选当前筛选 1 个', await cdp.eval(`document.getElementById('libSelInfo').textContent`), '已选 1 个');
  await cdp.eval(`document.getElementById('libDel').click()`);
  await sleep(200);
  await cdp.eval(`(() => { const s = document.getElementById('libSearch'); s.value = ''; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await waitFor(() => cdp.eval(`document.getElementById('libCount').textContent === '77 个'`), 5000, '删除后 77');
  eq('S10 删除后 77 条', await cdp.eval(`document.getElementById('libCount').textContent`), '77 个');

  // 持久化：新增 1 条 → 刷新 → 仍在
  await cdp.eval(`document.getElementById('libNew').click()`);
  await waitFor(() => cdp.eval(`!document.getElementById('libEditView').hidden`), 5000, '再开新增');
  await cdp.eval(`(() => {
    const t = document.getElementById('libText');
    t.value = '名称：测试函数\\n说明：刷新后应该还在\\n函数：TESTFN(<值>)';
    t.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor(() => cdp.eval(`document.getElementById('libSave').disabled === false`), 5000, '测试函数可保存');
  await cdp.eval(`document.getElementById('libSave').click()`);
  await waitFor(() => cdp.eval(`document.getElementById('libCount').textContent === '78 个'`), 5000, '存到 78');
  await cdp.send('Page.reload');
  await sleep(700);
  await waitFor(() => cdp.eval('typeof window.__test === "object"'), 15000, '刷新');
  await sleep(300);
  eq('S10 刷新后仍是 78 条', await cdp.eval(`document.getElementById('funcCount').textContent`), '78 个 · 自定义');
  await cdp.eval(`document.getElementById('btnLib').click()`);
  await waitFor(() => cdp.eval(`!document.getElementById('libMask').hidden`), 5000, '刷新后开库');
  eq('S10 刷新后自定义函数还在', await cdp.eval(`(() => {
    const s = document.getElementById('libSearch'); s.value = 'TESTFN'; s.dispatchEvent(new Event('input', { bubbles: true }));
    return document.querySelectorAll('#libRows .librow').length;
  })()`), 1);
  await cdp.eval(`window.confirm = () => true`);
  await cdp.eval(`document.getElementById('libReset').click()`);
  await sleep(150);
  await cdp.eval(`(() => { const s = document.getElementById('libSearch'); s.value = ''; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await waitFor(() => cdp.eval(`document.getElementById('libCount').textContent === '76 个'`), 5000, '恢复内置');
  eq('S10 恢复内置 76 条', await cdp.eval(`[...document.querySelectorAll('#libRows .libfn code')].length`), 76);
  await cdp.eval(`document.getElementById('libClose').click()`);
  eq('S10 恢复后计数去掉自定义', await cdp.eval(`document.getElementById('funcCount').textContent`), '76 个');

  // 自动保存 + 刷新恢复
  const mark = '// 自动保存测试';
  await cdp.eval(`(() => { const ed = document.getElementById('editor'); ed.value = ${JSON.stringify(mark)}; ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(900);
  await cdp.send('Page.reload');
  await sleep(600);
  await waitFor(() => cdp.eval('typeof window.__test === "object"'), 15000, '页面重载');
  await sleep(300);
  eq('刷新后自动恢复内容', await cdp.eval(`document.getElementById('editor').value`), mark);

  // S11 不加引号的 表[列]
  await cdp.eval(`(() => {
    window.__test.state.tables.push({ id: 't-uit', name: 'product_inventory_turnover',
      columns: [{ name: 'issueamount_hkd' }, { name: 'beginamount_hkd' }, { name: 'endamount_hkd' }],
      rows: [[100, 200, 300], [50, 60, 70]] });
    return true;
  })()`);
  await query(`EVALUATE ROW("v", SUM(product_inventory_turnover[issueamount_hkd]))`);
  eq('S11 不加引号的表[列] 能查询', await cdp.eval(`document.querySelector('#previewBody tbody tr td').textContent`), '150');
  await query(`庫存周轉次數 = VAR _HKD = DIVIDE(SUM(product_inventory_turnover[issueamount_hkd]), (SUM(product_inventory_turnover[beginamount_hkd]) + SUM(product_inventory_turnover[endamount_hkd])) / 2, 0) RETURN _HKD`);
  ok('S11 VAR + DIVIDE 完整度量能查询', (await cdp.eval(`document.querySelector('#previewBody tbody tr td').textContent`)).startsWith('0.476'));

  // ---------- S12 我的度量值 ----------
  await cdp.eval(`window.confirm = () => true`);
  eq('S12 工具栏有保存按钮', await cdp.eval(`!!document.getElementById('btnSaveMeas')`), true);
  eq('S12 旧的 .dax 按钮已移除', await cdp.eval(`!document.getElementById('btnSave') && !document.getElementById('btnOpen') && !document.getElementById('daxInput')`), true);
  ok('S12 左栏有我的度量值清单', await cdp.eval(`document.querySelector('.savedm .hd').textContent.includes('我的度量值')`));

  await cdp.eval(`(() => { const ed = document.getElementById('editor'); ed.value = ''; ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await cdp.eval(`document.getElementById('btnSaveMeas').click()`);
  await sleep(150);
  eq('S12 空编辑栏不弹保存框', await cdp.eval(`document.getElementById('measMask').hidden`), true);
  ok('S12 空编辑栏有提示', (await cdp.eval(`document.getElementById('toast').textContent`)).includes('空的'));

  const MEAS1 = `庫存周轉次數 =
VAR _HKD = DIVIDE(
    SUM(product_inventory_turnover[issueamount_hkd]),
    (SUM(product_inventory_turnover[beginamount_hkd]) + SUM(product_inventory_turnover[endamount_hkd])) / 2,
    0
)
RETURN _HKD`;
  await cdp.eval(`(() => { const ed = document.getElementById('editor'); ed.value = ${JSON.stringify(MEAS1)}; ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await cdp.eval(`document.getElementById('btnSaveMeas').click()`);
  await waitFor(() => cdp.eval(`!document.getElementById('measMask').hidden`), 5000, '保存弹窗');
  eq('S12 名称自动取自首行', await cdp.eval(`document.getElementById('measName').value`), '庫存周轉次數');
  ok('S12 弹窗里有 DAX 预览', (await cdp.eval(`document.getElementById('measPrev').textContent`)).includes('DIVIDE('));
  const shotA = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, 's12-save-dialog.png'), Buffer.from(shotA.data, 'base64'));
  await cdp.eval(`document.getElementById('measSave').click()`);
  await sleep(200);
  eq('S12 保存后计数 1', await cdp.eval(`document.getElementById('measCount').textContent`), '1');
  eq('S12 清单出现名称', await cdp.eval(`document.querySelector('#measList .mnm').textContent`), '庫存周轉次數');
  eq('S12 保存后弹窗关闭', await cdp.eval(`document.getElementById('measMask').hidden`), true);
  eq('S12 已写进 localStorage', await cdp.eval(`JSON.parse(localStorage.getItem('dax-editor:measures:v1')).length`), 1);

  // 没有名称行 → 必须手填
  await cdp.eval(`(() => { const ed = document.getElementById('editor'); ed.value = 'SUM(product_inventory_turnover[issueamount_hkd])'; ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await cdp.eval(`document.getElementById('btnSaveMeas').click()`);
  await waitFor(() => cdp.eval(`!document.getElementById('measMask').hidden`), 5000, '手填名称弹窗');
  eq('S12 无名表达式名称留空', await cdp.eval(`document.getElementById('measName').value`), '');
  await cdp.eval(`document.getElementById('measSave').click()`);
  await sleep(150);
  ok('S12 名称为空被拦下', (await cdp.eval(`document.getElementById('toast').textContent`)).includes('名称'));
  eq('S12 名称为空没入库', await cdp.eval(`document.getElementById('measCount').textContent`), '1');
  await cdp.eval(`(() => { const n = document.getElementById('measName'); n.value = '發貨金額'; n.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await waitFor(() => cdp.eval(`document.getElementById('measHint').textContent.includes('同名将覆盖') === false`), 3000, '非同名提示');
  await cdp.eval(`(() => { const n = document.getElementById('measName'); n.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  await sleep(200);
  eq('S12 手填名称后计数 2', await cdp.eval(`document.getElementById('measCount').textContent`), '2');
  eq('S12 最新的排最上', await cdp.eval(`document.querySelector('#measList .mnm').textContent`), '發貨金額');

  // 同名覆盖：再存一次同名
  await cdp.eval(`(() => { const ed = document.getElementById('editor'); ed.value = '發貨金額 = SUM(product_inventory_turnover[issueamount_hkd]) * 2'; ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await cdp.eval(`document.getElementById('btnSaveMeas').click()`);
  await waitFor(() => cdp.eval(`!document.getElementById('measMask').hidden`), 5000, '同名弹窗');
  ok('S12 同名提示覆盖', (await cdp.eval(`document.getElementById('measHint').textContent`)).includes('覆盖'));
  await cdp.eval(`document.getElementById('measSave').click()`);
  await sleep(200);
  eq('S12 同名覆盖不新增', await cdp.eval(`document.getElementById('measCount').textContent`), '2');
  ok('S12 覆盖后内容更新', (await cdp.eval(`window.__test.getMeasures()[0].dax`)).includes('* 2'));

  const shotB = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, 's12-measures.png'), Buffer.from(shotB.data, 'base64'));

  // 载入：点行回填编辑栏
  await cdp.eval(`(() => { const ed = document.getElementById('editor'); ed.value = '臨時內容'; ed.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await cdp.eval(`(() => {
    const rows = [...document.querySelectorAll('#measList .mrow')];
    const i = rows.findIndex((r) => r.querySelector('.mnm').textContent === '庫存周轉次數');
    rows[i].click();
  })()`);
  await sleep(200);
  ok('S12 点行载入回编辑栏', (await cdp.eval(`document.getElementById('editor').value`)).startsWith('庫存周轉次數 ='));
  ok('S12 载入后有提示', (await cdp.eval(`document.getElementById('toast').textContent`)).includes('已载入'));
  await cdp.eval(`document.getElementById('btnUndo').click()`);
  await sleep(150);
  eq('S12 载入可撤销', await cdp.eval(`document.getElementById('editor').value`), '臨時內容');

  // Ctrl+S 打开保存框
  await cdp.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }))`);
  await sleep(150);
  eq('S12 Ctrl+S 打开保存框', await cdp.eval(`!document.getElementById('measMask').hidden`), true);
  await cdp.eval(`document.getElementById('measCancel').click()`);
  await sleep(100);
  eq('S12 取消关闭保存框', await cdp.eval(`document.getElementById('measMask').hidden`), true);

  // 持久化：刷新后清单还在
  await cdp.send('Page.reload');
  await sleep(700);
  await waitFor(() => cdp.eval('typeof window.__test === "object"'), 15000, '刷新度量值');
  await sleep(300);
  eq('S12 刷新后计数 2', await cdp.eval(`document.getElementById('measCount').textContent`), '2');
  eq('S12 刷新后名称还在', await cdp.eval(`[...document.querySelectorAll('#measList .mnm')].map(e => e.textContent)`), ['發貨金額', '庫存周轉次數']);

  // 删除
  await cdp.eval(`window.confirm = () => true`);
  await cdp.eval(`document.querySelector('#measList [data-del]').click()`);
  await sleep(200);
  eq('S12 删除后计数 1', await cdp.eval(`document.getElementById('measCount').textContent`), '1');
  eq('S12 删除已落盘', await cdp.eval(`JSON.parse(localStorage.getItem('dax-editor:measures:v1')).length`), 1);
  await cdp.eval(`localStorage.removeItem('dax-editor:measures:v1')`);

  // ---------- S13 本机存储被拒 ----------
  // 先验：编辑页写了内容但没点保存，直接返回列表要拦一下
  dialogs.length = 0;
  await cdp.eval(`document.getElementById('btnLib').click()`);
  await waitFor(() => cdp.eval(`!document.getElementById('libMask').hidden`), 5000, '函数库弹窗');
  await cdp.eval(`document.getElementById('libNew').click()`);
  await waitFor(() => cdp.eval(`!document.getElementById('libEditView').hidden`), 5000, '新增页');
  await cdp.eval(`(() => { const t = document.getElementById('libText'); t.value = '名称：UNSAVED\\n说明：没点保存\\n函数：UNSAVED(<值>)'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await cdp.eval(`(() => { window.__lastConfirm = ''; window.confirm = (m) => { window.__lastConfirm = m; return false; }; return true; })()`);
  await cdp.eval(`document.getElementById('libEditBack').click()`);
  await sleep(250);
  ok('S13 没点保存就返回要拦一下', /还没点过/.test(await cdp.eval(`window.__lastConfirm`)), JSON.stringify(await cdp.eval(`window.__lastConfirm`)));
  eq('S13 选「取消」就留在编辑页', await cdp.eval(`document.getElementById('libEditView').hidden`), false);
  ok('S13 拦下后这条没进库', !(await cdp.eval(`window.__test.getFuncs().some(f => f.n === 'UNSAVED')`)));
  await cdp.eval(`window.confirm = () => true`);
  await cdp.eval(`document.getElementById('libEditBack').click()`);
  await sleep(200);
  eq('S13 确认放弃后回到列表', await cdp.eval(`document.getElementById('libEditView').hidden`), true);

  await cdp.eval(`document.getElementById('btnLib').click()`);
  await waitFor(() => cdp.eval(`!document.getElementById('libMask').hidden`), 5000, '函数库弹窗');
  await cdp.eval(`(() => { window.__origSetItem = Storage.prototype.setItem; Storage.prototype.setItem = function () { throw new DOMException('QuotaExceededError'); }; return true; })()`);
  await cdp.eval(`(() => { const t = document.getElementById('toast'); t.className = ''; t.textContent = ''; return true; })()`);
  await cdp.eval(`window.__test.libApply([{ n: 'NOSTORE', cn: '写不进去', d: '存储被拒测试', s: 'NOSTORE(<值>)' }], 'skip')`);
  await sleep(300);
  const storeState = await cdp.eval(`({
    toast: document.getElementById('toast').textContent,
    cls: document.getElementById('libStore').className,
    txt: document.getElementById('libStore').textContent
  })`);
  ok('S13 存不进去时必须报错而不是说已保存', /没存进去|存储/.test(storeState.toast), JSON.stringify(storeState.toast));
  eq('S13 页脚标红', /\bbad\b/.test(storeState.cls), true);
  ok('S13 页脚写明未写入', String(storeState.txt).includes('未写入'), storeState.txt);
  await cdp.eval(`(() => { Storage.prototype.setItem = window.__origSetItem; return true; })()`);
  await cdp.eval(`window.__test.libReset(false)`);
  await sleep(250);
  eq('S13 恢复内置后 76 条', await cdp.eval(`window.__test.getFuncs().length`), 76);
  await cdp.eval(`document.getElementById('libClose').click()`);
  await sleep(150);

  // ---------- S14 导入的 EOMONTH 真的能算 ----------
  await cdp.eval(`document.getElementById('btnLib').click()`);
  await waitFor(() => cdp.eval(`!document.getElementById('libMask').hidden`), 5000, '函数库弹窗');
  await cdp.eval(`document.getElementById('libNew').click()`);
  await waitFor(() => cdp.eval(`!document.getElementById('libEditView').hidden`), 5000, '新增页');
  await cdp.eval(`(() => {
    const t = document.getElementById('libText');
    t.value = '名称：EOMONTH\\n说明：返回指定月份最后一天的日期\\n函数：EOMONTH(<日期>, <月数>)\\n分类：时间';
    t.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitFor(() => cdp.eval(`document.getElementById('libSave').disabled === false`), 3000, '可保存');
  await cdp.eval(`document.getElementById('libSave').click()`);
  await sleep(400);
  ok('S14 按固定格式导入 EOMONTH 成功', await cdp.eval(`window.__test.getFuncs().some(f => f.n === 'EOMONTH')`));
  await cdp.eval(`document.getElementById('libClose').click()`);
  await sleep(150);
  await cdp.eval(`(() => {
    window.__test.state.tables.push({ id: 't-s14', name: '日期表', columns: [{ name: '日期' }], rows: [['2026-03-15']] });
    return true;
  })()`);

  await query(`EVALUATE ROW("月末", EOMONTH(DATE(2026, 3, 15), 0))`);
  eq('S14 EOMONTH 能查出来', await cdp.eval(`document.querySelector('#previewBody tbody tr td').textContent`), '2026-03-31');
  await query(`EVALUATE ROW("月初", STARTOFMONTH(DATE(2026, 3, 15)))`);
  eq('S14 STARTOFMONTH 能查出来', await cdp.eval(`document.querySelector('#previewBody tbody tr td').textContent`), '2026-03-01');

  // 导入但引擎不认识的函数：报错要说明「只是说明」
  await cdp.eval(`window.__test.libApply([{ n: 'BOGUS', cn: '假的', d: '引擎没有', s: 'BOGUS(<值>)' }], 'skip')`);
  await query(`EVALUATE ROW("x", BOGUS(1))`);
  ok('S14 引擎不支持的导入函数有明确说明', /库里这条只是说明/.test(await cdp.eval(`document.getElementById('toast').textContent`)), await cdp.eval(`document.getElementById('toast').textContent`));

  await cdp.eval(`window.confirm = () => true`);
  await cdp.eval(`window.__test.libReset(false)`);
  await sleep(200);

  eq('A1 控制台零报错', errors, []);
} catch (e) {
  fail++;
  failures.push('E2E 异常: ' + e.message);
  console.log('  FAIL E2E: ' + e.message);
  console.log('  控制台错误: ' + JSON.stringify(errors));
  try {
    console.log('  页面状态: ' + JSON.stringify(await cdp.eval(`({
      toast: document.getElementById('toast').textContent,
      status: document.getElementById('statusText').textContent,
      tables: document.querySelectorAll('.titem').length
    })`)));
  } catch {}
  try {
    if (cdp) {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(OUT, 's1-error.png'), Buffer.from(shot.data, 'base64'));
    }
  } catch {}
} finally {
  try { if (cdp) cdp.ws.close(); } catch {}
  try { child.kill(); } catch {}
  await sleep(500);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch {}
}

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
if (fail) { console.log(failures.join('\n')); process.exit(1); }
