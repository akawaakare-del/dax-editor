import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const HTML = path.join(ROOT, '20261204-dax-editor-初版.html');
const FIX = path.join(ROOT, 'tests/fixtures');

let pass = 0, fail = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    pass++;
    console.log('  ok   ' + name);
  } catch (e) {
    fail++;
    failures.push(name + ' :: ' + e.message);
    console.log('  FAIL ' + name + '\n       ' + (e && e.message ? e.message : e));
  }
}

const html = fs.readFileSync(HTML, 'utf8');
const m = html.match(/<script>([\s\S]*?)<\/script>/);
if (!m) throw new Error('未找到 <script> 块');
const sandbox = {
  console,
  TextDecoder,
  TextEncoder,
  Blob,
  Response,
  DecompressionStream,
  setTimeout,
  clearTimeout,
  URL
};
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(m[1], sandbox, { filename: 'dax-editor.js' });
const T = sandbox.__test;
if (!T) throw new Error('window.__test 未导出');

function fileLike(p) {
  const buf = fs.readFileSync(p);
  return {
    name: path.basename(p),
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
  };
}

console.log('S1 单元测试');
console.log('  node ' + process.version + ' | ' + HTML);

await check('A3-1 分隔符自动识别（, ; Tab）', () => {
  const eq = (a, b) => { if (a !== b) throw new Error('期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a)); };
  eq(T.detectDelimiter('a,b\n1,2'), ',');
  eq(T.detectDelimiter('a;b;c\n1;2;3'), ';');
  eq(T.detectDelimiter('a\tb\n1\t2'), '\t');
  eq(T.detectDelimiter('"姓名","城市"\n"张三","北京"'), ',');
});

await check('A3-2 CSV 引号、逗号、换行、双引号转义', () => {
  const rows = T.parseCsv('a,b,c\n"1,2",3,"x\ny"\n"say ""hi""",5,6\n');
  const got = JSON.stringify(rows);
  const want = JSON.stringify([['a', 'b', 'c'], ['1,2', '3', 'x\ny'], ['say "hi"', '5', '6']]);
  if (got !== want) throw new Error('实际 ' + got);
});

await check('A3-3 CRLF + BOM 处理', () => {
  const text = T.decodeBuffer(Buffer.from('\uFEFFa,b\r\n1,2\r\n', 'utf8'));
  if (text !== 'a,b\r\n1,2\r\n') throw new Error('实际 ' + JSON.stringify(text));
  const rows = T.parseCsv(text);
  if (rows.length !== 2 || rows[1][1] !== '2') throw new Error(JSON.stringify(rows));
});

await check('A3-4 GBK 解码中文', () => {
  const txt = T.decodeBuffer(fs.readFileSync(path.join(FIX, '中文GBK.csv')));
  if (!txt.includes('张三') || !txt.includes('成都')) throw new Error('解码结果：' + txt.slice(0, 40));
});

await check('类型推断：文本 / 数值 / 日期', () => {
  const t = T.makeTable('测试', [
    ['名称', '数量', '日期'],
    ['甲', '1', '2026-01-05'],
    ['乙', '2', '2026/2/1'],
    ['丙', '3', '2026年3月1日']
  ], 'x');
  const types = t.columns.map((c) => c.type).join(',');
  if (types !== 'text,number,date') throw new Error('实际类型 ' + types);
  if (t.rows[1][2] !== '2026-02-01') throw new Error('日期归一化失败：' + t.rows[1][2]);
});

await check('表头去重与空表头补位', () => {
  const t = T.makeTable('测试', [['a', 'a', ''], ['1', '2', '3']], 'x');
  const names = t.columns.map((c) => c.name).join(',');
  if (names !== 'a,a_2,列3') throw new Error('实际 ' + names);
});

await check('A2 XLSX 多 sheet 解析（3 表 / 列类型 / 日期）', async () => {
  const tables = await T.readXlsx(fileLike(path.join(FIX, '销售测试.xlsx')));
  const names = tables.map((t) => t.name).join(',');
  if (names !== '销售明细,产品,日期') throw new Error('表名 ' + names);
  const s = tables[0];
  const cols = s.columns.map((c) => c.name).join(',');
  if (cols !== '订单号,日期,产品,地区,数量,金额,备注') throw new Error('列名 ' + cols);
  const types = s.columns.map((c) => c.type).join(',');
  if (types !== 'text,date,text,text,number,number,text') throw new Error('列类型 ' + types);
  if (s.rows.length !== 1000) throw new Error('销售明细行数 ' + s.rows.length);
  const r0 = JSON.stringify(s.rows[0]);
  const want = JSON.stringify(['SO20260000', '2026-01-01', '笔记本电脑', '北京', 1, 100, '含,逗号与"引号"的备注']);
  if (r0 !== want) throw new Error('首行 ' + r0);
  if (tables[1].rows.length !== 5) throw new Error('产品行数 ' + tables[1].rows.length);
  if (tables[2].rows.length !== 36) throw new Error('日期行数 ' + tables[2].rows.length);
});

await check('A7 5 万行截断到 2 万行', () => {
  const rows = T.parseCsv(fs.readFileSync(path.join(FIX, '大文件50000.csv'), 'utf8'));
  if (rows.length !== 50001) throw new Error('CSV 行数 ' + rows.length);
  const t = T.makeTable('big', rows, 'big');
  if (t.rows.length !== 20000 || !t.truncated) throw new Error('rows=' + t.rows.length + ' truncated=' + t.truncated);
});

await check('损坏的 xlsx 报错而不是崩溃', async () => {
  try {
    await T.readXlsx({ name: 'bad.xlsx', arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer });
    throw new Error('没有抛错');
  } catch (e) {
    if (e.message === '没有抛错') throw e;
  }
});

await check('A1 工具函数：列号 / 序列号日期', () => {
  if (T.colIndex('A1') !== 0 || T.colIndex('Z9') !== 25 || T.colIndex('AA1') !== 26) throw new Error('colIndex 错误');
  if (T.serialToIso(46023) !== '2026-01-01') throw new Error('serialToIso=' + T.serialToIso(46023));
});

await check('B5 函数库 76 条、字段完整、无重名', () => {
  const F = T.FUNCS;
  if (F.length !== 76) throw new Error('条数 ' + F.length);
  const names = new Set();
  for (const f of F) {
    for (const key of ['n', 'cn', 's', 'd', 'c']) {
      if (!f[key]) throw new Error(f.n + ' 缺 ' + key);
    }
    if (!Array.isArray(f.k) || !f.k.length) throw new Error(f.n + ' 关键词为空');
    if (!Array.isArray(f.p)) throw new Error(f.n + ' 参数列表缺失');
    if (names.has(f.n)) throw new Error('重复 ' + f.n);
    names.add(f.n);
  }
  if (F.filter((f) => f.c === '时间').length < 10) throw new Error('时间类函数过少');
});

await check('B1 中文检索：计算 / 求和 / 筛选', () => {
  const top = (q) => T.searchFuncs(q)[0].f.n;
  if (top('计算') !== 'CALCULATE') throw new Error('计算 → ' + top('计算'));
  if (top('求和') !== 'SUM') throw new Error('求和 → ' + top('求和'));
  if (top('筛选') !== 'FILTER') throw new Error('筛选 → ' + top('筛选'));
  const dedup = T.searchFuncs('去重').slice(0, 2).map((r) => r.f.n);
  if (!(dedup.includes('DISTINCTCOUNT') && dedup.includes('DISTINCT'))) throw new Error('去重 → ' + dedup.join(','));
});

await check('B2 英文检索相关度：SUM > SUMX > SUMMARIZE', () => {
  const names = T.searchFuncs('sum').map((r) => r.f.n);
  const i = (n) => names.indexOf(n);
  if (!(i('SUM') === 0 && i('SUMX') > 0 && i('SUMMARIZE') > i('SUMX'))) throw new Error(names.slice(0, 5).join(','));
});

await check('B6 空查询返回常用 12 条', () => {
  const r = T.searchFuncs('');
  if (r.length !== 12) throw new Error('条数 ' + r.length);
});

await check('高亮：函数 / 字符串 / 注释 / 占位符', () => {
  const h = T.highlightDax('CALCULATE(<表达式>, "x") // c');
  for (const cls of ['tok-fn', 'tok-ph', 'tok-str', 'tok-cm']) {
    if (!h.includes(cls)) throw new Error('缺少 ' + cls);
  }
});

await check('高亮：HTML 转义', () => {
  const h = T.highlightDax('"<b>"');
  if (h.includes('<b>')) throw new Error('未转义: ' + h);
  if (!h.includes('&lt;b&gt;')) throw new Error(h);
});

await check('片段：SWITCH 多行 + 6 个占位符', () => {
  const f = T.FUNCS.find((x) => x.n === 'SWITCH');
  const s = T.snippetFor(f, 0);
  if (!s.startsWith('SWITCH(\n    <表达式>,')) throw new Error(JSON.stringify(s));
  if ((s.match(/<[^<>]+>/g) || []).length !== 6) throw new Error('占位符数 ' + s);
  if (!s.endsWith('\n)')) throw new Error('结尾 ' + JSON.stringify(s));
});

await check('片段：双参数保持单行', () => {
  const f = T.FUNCS.find((x) => x.n === 'CONCATENATE');
  const s = T.snippetFor(f, 0);
  if (s !== 'CONCATENATE(<文本1>, <文本2>)') throw new Error(s);
});

await check('无表头判定：首行为数字 → 拒绝依据', () => {
  const rows = [['1', '张三', '2026-01-05'], ['2', '李四', '2026-02-05'], ['3', '王五', '2026-03-05']];
  if (T.detectHeader(rows) !== false) throw new Error('detectHeader 应为 false');
});

await check('有表头判定：文本表头 + 正文数字', () => {
  const rows = [['姓名', '城市', '年龄'], ['张三', '北京', '20'], ['李四', '上海', '30']];
  if (T.detectHeader(rows) !== true) throw new Error('detectHeader 应为 true');
});

await check('无表头判定：首行值在正文重复', () => {
  const rows = [['张三', '北京'], ['李四', '北京'], ['王五', '上海']];
  if (T.detectHeader(rows) !== false) throw new Error('detectHeader 应为 false');
});

await check('makeTable 首行固定为表头', () => {
  const rows = [['姓名', '城市'], ['张三', '北京'], ['李四', '上海']];
  const t = T.makeTable('x', rows, 'x');
  if (t.columns.map((c) => c.name).join(',') !== '姓名,城市') throw new Error('列名错误');
  if (t.rows.length !== 2) throw new Error('行数 ' + t.rows.length);
  if (t.rows[0][0] !== '张三') throw new Error('首行应保留为数据');
});

await check('示例数据结构：100 行 8 列（内联）', () => {
  const rows = [['订单号', '日期', '产品', '地区', '销售员', '数量', '单价', '金额']];
  for (let i = 0; i < 100; i++) {
    rows.push(['SO' + i, '2026-01-01', 'P', '北京', '张', String((i % 5) + 1), '10.00', String(((i % 5) + 1) * 10)]);
  }
  const t = T.makeTable('示例', rows, '示例');
  if (t.rows.length !== 100) throw new Error('行数 ' + t.rows.length);
  if (t.columns.length !== 8) throw new Error('列数 ' + t.columns.length);
});

// ---- S5 迷你求值器 ----
T.state.tables.push({
  id: 't1',
  name: 'Sales',
  columns: [{ name: 'Region' }, { name: 'Amount' }, { name: 'Qty' }],
  rows: [['北京', 100, 2], ['上海', 200, 1], ['北京', 300, 3]]
});

await check('S5 EVALUATE 基础表', () => {
  const v = T.evalDaxQuery("EVALUATE 'Sales'");
  if (v.rows.length !== 3 || v.columns.length !== 3) throw new Error(JSON.stringify(v).slice(0, 120));
});

await check('S5 SUMMARIZECOLUMNS 分组求和', () => {
  const v = T.evalDaxQuery(`EVALUATE SUMMARIZECOLUMNS('Sales'[Region], "Total", SUM('Sales'[Amount]))`);
  const rows = v.rows.map((r) => r.join('|')).join(',');
  if (rows !== '北京|400,上海|200') throw new Error(rows);
});

await check('S5 FILTER 行过滤', () => {
  const v = T.evalDaxQuery(`EVALUATE FILTER('Sales', 'Sales'[Region] = "北京")`);
  if (v.rows.length !== 2) throw new Error('行数 ' + v.rows.length);
});

await check('S5 CALCULATE + ALL 清除筛选', () => {
  const v = T.evalDaxQuery(`EVALUATE SUMMARIZECOLUMNS('Sales'[Region], "AllTotal", CALCULATE(SUM('Sales'[Amount]), ALL('Sales')))`);
  const rows = v.rows.map((r) => r[1]).join(',');
  if (rows !== '600,600') throw new Error(rows);
});

await check('S5 SUMX 迭代计算', () => {
  const v = T.evalDaxQuery(`EVALUATE SUMMARIZECOLUMNS('Sales'[Region], "V", SUMX('Sales', 'Sales'[Qty] * 'Sales'[Amount]))`);
  const rows = v.rows.map((r) => r[1]).join(',');
  if (rows !== '1100,200') throw new Error(rows);
});

await check('S5 TOPN 取前 N 行', () => {
  const v = T.evalDaxQuery(`EVALUATE TOPN(2, 'Sales', 'Sales'[Amount])`);
  const vals = v.rows.map((r) => r[1]).join(',');
  if (vals !== '300,200') throw new Error(vals);
});

await check('S5 未知表 / 未知函数报错', () => {
  let m1 = '', m2 = '';
  try { T.evalDaxQuery(`EVALUATE 'Nope'`); } catch (e) { m1 = e.message; }
  try { T.evalDaxQuery(`EVALUATE RANKX('Sales', 'Sales'[Amount])`); } catch (e) { m2 = e.message; }
  if (!m1.includes('找不到表')) throw new Error('未知表未报错：' + m1);
  if (!m2.includes('RANKX')) throw new Error('未知函数未报错：' + m2);
});

await check('S5 占位符 / 缺少 EVALUATE 报错', () => {
  let m1 = '', m2 = '';
  try { T.evalDaxQuery(`EVALUATE SUMMARIZECOLUMNS(<表达式>)`); } catch (e) { m1 = e.message; }
  try { T.evalDaxQuery(`SUMMARIZECOLUMNS('Sales'[Region])`); } catch (e) { m2 = e.message; }
  if (!m1.includes('占位符')) throw new Error(m1);
  if (!m2.includes('EVALUATE')) throw new Error(m2);
});

await check('S5 ROW 返回单行表', () => {
  const v = T.evalDaxQuery(`EVALUATE ROW("总数量", SUMX('Sales', 'Sales'[Qty]))`);
  if (v.rows.length !== 1 || v.columns[0] !== '总数量') throw new Error(JSON.stringify(v));
  if (v.rows[0][0] !== 6) throw new Error('值 ' + v.rows[0][0]);
});

await check('S5 VAR / RETURN', () => {
  const v = T.evalDaxQuery(`EVALUATE
VAR total = SUMX('Sales', 'Sales'[Qty] * 'Sales'[Amount])
RETURN ROW("总计", total)`);
  if (v.rows[0][0] !== 1300) throw new Error('值 ' + v.rows[0][0]);
});

await check('S5 EVALUATE 后跟赋值语句会报错', () => {
  let m = '';
  try {
    T.evalDaxQuery(`EVALUATE
m = SUMX('Sales', [Qty])
RETURN m`);
  } catch (e) { m = e.message; }
  if (!m) throw new Error('应报错');
});

await check('S5 度量值表达式（带名称）', () => {
  const r = T.evalDaxInput(`总金额 = SUM('Sales'[Amount])`);
  if (r.name !== '总金额') throw new Error('名称 ' + r.name);
  if (r.table.rows.length !== 1 || r.table.rows[0][0] !== 600) throw new Error(JSON.stringify(r.table.rows));
});

await check('S5 裸表达式（无名称）', () => {
  const r = T.evalDaxInput(`SUMX('Sales', 'Sales'[Qty] * 'Sales'[Amount])`);
  if (r.table.rows[0][0] !== 1300) throw new Error(String(r.table.rows[0][0]));
});

await check('S5 度量值里的 VAR', () => {
  const r = T.evalDaxInput(`x = VAR a = 2 VAR b = 3 RETURN a * b`);
  if (r.table.rows[0][0] !== 6) throw new Error(String(r.table.rows[0][0]));
});

// ---- S6 DEFINE MEASURE ----
const S6 = (body) => `DEFINE MEASURE 'Sales'[总金额] = SUM('Sales'[Amount])\nMEASURE 'Sales'[总数量] = SUM('Sales'[Qty])\nEVALUATE\n${body}`;

await check('S6 DEFINE 单个度量 + 分组求值', () => {
  const v = T.evalDaxQuery(`DEFINE MEASURE 'Sales'[总金额] = SUM('Sales'[Amount])
EVALUATE SUMMARIZECOLUMNS('Sales'[Region], "T", [总金额])`);
  const rows = v.rows.map((r) => r.join('|')).join(',');
  if (rows !== '北京|400,上海|200') throw new Error(rows);
});

await check('S6 DEFINE 多个度量：SUMMARIZECOLUMNS 同时引用', () => {
  const v = T.evalDaxQuery(S6(`SUMMARIZECOLUMNS('Sales'[Region], "金额", [总金额], "数量", [总数量])`));
  const rows = v.rows.map((r) => r.join('|')).join(',');
  if (rows !== '北京|400|5,上海|200|1') throw new Error(rows);
});

await check('S6 度量引用带表名 \'Sales\'[总金额]', () => {
  const v = T.evalDaxQuery(S6(`ROW("合计", 'Sales'[总金额])`));
  if (v.rows[0][0] !== 600) throw new Error('值 ' + v.rows[0][0]);
});

await check('S6 度量可以引用另一个度量', () => {
  const v = T.evalDaxQuery(`DEFINE MEASURE 'Sales'[总额] = SUM('Sales'[Amount])
MEASURE 'Sales'[总额2] = [总额] * 2
EVALUATE ROW("x", [总额2])`);
  if (v.rows[0][0] !== 1200) throw new Error('值 ' + v.rows[0][0]);
});

await check('S6 度量 + EVALUATE 里的 VAR / RETURN', () => {
  const v = T.evalDaxQuery(`DEFINE MEASURE 'Sales'[总额] = SUM('Sales'[Amount])
EVALUATE
VAR k = 2
RETURN ROW("双倍", [总额] * k)`);
  if (v.rows[0][0] !== 1200) throw new Error('值 ' + v.rows[0][0]);
});

await check('S6 度量在 CALCULATE 筛选上下文中重算', () => {
  const v = T.evalDaxQuery(`DEFINE MEASURE 'Sales'[总额] = SUM('Sales'[Amount])
EVALUATE SUMMARIZECOLUMNS('Sales'[Region], "北京金额", CALCULATE([总额], 'Sales'[Region] = "北京"))`);
  const rows = v.rows.map((r) => r.join('|')).join(',');
  if (rows !== '北京|400,上海|400') throw new Error(rows);
});

await check('S6 DEFINE 缺少 EVALUATE / 空 DEFINE 报错', () => {
  let m1 = '', m2 = '';
  try { T.evalDaxQuery(`DEFINE MEASURE 'Sales'[总金额] = SUM('Sales'[Amount])`); } catch (e) { m1 = e.message; }
  try { T.evalDaxQuery(`DEFINE EVALUATE 'Sales'`); } catch (e) { m2 = e.message; }
  if (!m1.includes('EVALUATE')) throw new Error(m1);
  if (!m2.includes('MEASURE')) throw new Error(m2);
});

await check('S6 度量重复定义 / 未知表 报错', () => {
  let m1 = '', m2 = '';
  try {
    T.evalDaxQuery(`DEFINE MEASURE 'Sales'[X] = 1
MEASURE 'Sales'[X] = 2
EVALUATE 'Sales'`);
  } catch (e) { m1 = e.message; }
  try {
    T.evalDaxQuery(`DEFINE MEASURE 'Nope'[X] = 1
EVALUATE 'Sales'`);
  } catch (e) { m2 = e.message; }
  if (!m1.includes('重复')) throw new Error(m1);
  if (!m2.includes('找不到表')) throw new Error(m2);
});

await check('S6 度量循环引用报错', () => {
  let m = '';
  try {
    T.evalDaxQuery(`DEFINE MEASURE 'Sales'[A] = [B] + 1
MEASURE 'Sales'[B] = [A] + 1
EVALUATE ROW("x", [A])`);
  } catch (e) { m = e.message; }
  if (!m.includes('循环引用')) throw new Error(m);
});

await check('S6 度量不能当列用（SUM(\'Sales\'[总金额])）', () => {
  let m = '';
  try {
    T.evalDaxQuery(`DEFINE MEASURE 'Sales'[总金额] = SUM('Sales'[Amount])
EVALUATE SUMMARIZECOLUMNS('Sales'[Region], "T", SUM('Sales'[总金额]))`);
  } catch (e) { m = e.message; }
  if (!m.includes('度量值')) throw new Error(m);
});

await check('S6 DEFINE 结果走 evalDaxInput（查询结果表）', () => {
  const r = T.evalDaxInput(`DEFINE MEASURE 'Sales'[总额] = SUM('Sales'[Amount])
EVALUATE ROW("总额", [总额])`);
  if (r.name !== '查询结果') throw new Error('名称 ' + r.name);
  if (r.table.rows[0][0] !== 600) throw new Error('值 ' + r.table.rows[0][0]);
});

await check('S6 未知度量给出表名提示', () => {
  let m = '';
  try { T.evalDaxQuery(`EVALUATE ROW("x", [不存在])`); } catch (e) { m = e.message; }
  if (!m.includes('列引用需要表名')) throw new Error(m);
});

await check('S6 SUMMARIZE 里引用度量', () => {
  const v = T.evalDaxQuery(`DEFINE MEASURE 'Sales'[总额] = SUM('Sales'[Amount])
EVALUATE SUMMARIZE('Sales', 'Sales'[Region], "总额", [总额])`);
  const rows = v.rows.map((r) => r.join('|')).join(',');
  if (rows !== '北京|400,上海|200') throw new Error(rows);
});

// ---- S7 占位符背景板 + 分函数示例 ----
await check('S7 70 个函数都有逐参数示例', () => {
  for (const f of T.FUNCS) {
    const ex = T.FUNC_EXAMPLES[f.n];
    if (!Array.isArray(ex)) throw new Error(f.n + ' 缺示例');
    for (const s of ex) if (!s || typeof s !== 'string') throw new Error(f.n + ' 示例为空');
    const need = Math.min(2, f.p.length);
    if (ex.length < need) throw new Error(f.n + ' 示例数 ' + ex.length + ' < ' + need);
  }
});

await check('S7 示例按函数变化（SUM vs MAX vs TOPN）', () => {
  const full = (n) => T.funcFullExample(T.FUNCS.find((f) => f.n === n));
  if (full('SUM') !== "SUM('销售明细'[金额])") throw new Error(full('SUM'));
  if (full('MAX') === full('SUM')) throw new Error('MAX 与 SUM 示例相同');
  if (!full('TOPN').startsWith("TOPN(10, '销售明细'")) throw new Error(full('TOPN'));
  if (!full('SWITCH').includes('"北京"')) throw new Error(full('SWITCH'));
  const f = T.FUNCS.find((x) => x.n === 'MAXX');
  if (T.funcArgExample(f, 1) !== "'销售明细'[单价]") throw new Error(T.funcArgExample(f, 1));
});

await check('S7 占位符区间识别', () => {
  const rs = T.phRanges('SUM(<列>) + <表>');
  if (rs.length !== 2) throw new Error(JSON.stringify(rs));
  if (rs[0].label !== '列' || rs[1].label !== '表') throw new Error(JSON.stringify(rs));
});

await check('S7 参数区间定位（用于删空复原）', () => {
  const text = 'SUM(1, [金额])';
  const call = T.innermostCallAt(text, 8);
  if (!call || call.name !== 'SUM') throw new Error(JSON.stringify(call));
  const span = T.argSpanAt(text, call, 8);
  if (span.arg !== 1) throw new Error('arg=' + span.arg);
  if (text.slice(span.start, span.end).trim() !== '[金额]') throw new Error('区间=' + JSON.stringify(text.slice(span.start, span.end)));
  if (T.innermostCallAt('SUM(1)', 0)) throw new Error('括号外不应识别为调用内');
  if (!T.innermostCallAt('SUM(1)', 4)) throw new Error('括号内应识别为调用内');
});

await check('S8 搜「时间」能列出时间类函数', () => {
  const names = T.searchFuncs('时间').map((r) => r.f.n);
  for (const n of ['NOW', 'TODAY', 'DATE', 'YEAR', 'DATEADD', 'DATEDIFF']) {
    if (!names.includes(n)) throw new Error('缺 ' + n + '：' + names.slice(0, 12).join(','));
  }
  if (names[0] !== 'NOW') throw new Error('「时间」首条应为 NOW，实际 ' + names.slice(0, 5).join(','));
  if (T.searchFuncs('当前时间')[0].f.n !== 'NOW') throw new Error('当前时间 → ' + T.searchFuncs('当前时间')[0].f.n);
  if (T.searchFuncs('今天')[0].f.n !== 'TODAY') throw new Error('今天 → ' + T.searchFuncs('今天')[0].f.n);
});

await check('S8 时间函数求值：NOW / TODAY / DATE / DATEVALUE', () => {
  const pad = (n) => String(n).padStart(2, '0');
  const d = new Date();
  const today = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const now = T.evalDaxInput('NOW()').table.rows[0][0];
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(now)) throw new Error('NOW=' + now);
  if (!now.startsWith(today)) throw new Error('NOW 日期不是今天：' + now);
  if (T.evalDaxInput('TODAY()').table.rows[0][0] !== today) throw new Error('TODAY 错误');
  if (T.evalDaxInput('DATE(2026, 12, 31)').table.rows[0][0] !== '2026-12-31') throw new Error('DATE 错误');
  if (T.evalDaxInput('DATEVALUE("2026/1/5")').table.rows[0][0] !== '2026-01-05') throw new Error('DATEVALUE 错误');
});

await check('S8 时间函数求值：HOUR / MINUTE / SECOND', () => {
  const h = T.evalDaxInput('HOUR("2026-01-01 09:30:45")').table.rows[0][0];
  const m = T.evalDaxInput('MINUTE("2026-01-01 09:30:45")').table.rows[0][0];
  const s = T.evalDaxInput('SECOND("2026-01-01 09:30:45")').table.rows[0][0];
  if (h !== 9 || m !== 30 || s !== 45) throw new Error([h, m, s].join('/'));
  const q = T.evalDaxQuery('EVALUATE ROW("t", TODAY())');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(q.rows[0][0])) throw new Error('ROW+TODAY 错误');
});

await check('S9 逻辑 / 文本 / 数学函数求值', () => {
  const ev = (s) => T.evalDaxInput(s).table.rows[0][0];
  const eq = (got, want, label) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(label + '：' + JSON.stringify(got) + ' ≠ ' + JSON.stringify(want)); };
  eq(ev('AND(1 > 0, 2 > 1)'), true, 'AND');
  eq(ev('OR(1 > 0, 2 < 1)'), true, 'OR');
  eq(ev('NOT(1 > 0)'), false, 'NOT');
  eq(ev('MOD(7, 3)'), 1, 'MOD');
  eq(ev('MOD(-7, 3)'), 2, 'MOD 负数');
  eq(ev('CONCATENATE("北", "京")'), '北京', 'CONCATENATE');
  eq(ev('LEFT("北京欢迎你", 2)'), '北京', 'LEFT');
  eq(ev('RIGHT("北京欢迎你", 2)'), '迎你', 'RIGHT');
  eq(ev('MID("北京欢迎你", 2, 2)'), '京欢', 'MID');
  eq(ev('LEN("abc中文")'), 5, 'LEN');
  eq(ev('TRIM("  x  ")'), 'x', 'TRIM');
  eq(ev('SUBSTITUTE("a-b-c", "-", "/")'), 'a/b/c', 'SUBSTITUTE');
  eq(ev('SEARCH("b", "abc")'), 2, 'SEARCH');
  eq(ev('SEARCH("z", "abc")'), null, 'SEARCH 未命中');
  eq(ev('VALUE("1,234")'), 1234, 'VALUE');
  eq(ev('IFERROR(1/0, -1)'), -1, 'IFERROR');
});

await check('S9 日期函数：EDATE / DATEADD / DATEDIFF', () => {
  const ev = (s) => T.evalDaxInput(s).table.rows[0][0];
  const eq = (got, want, label) => { if (got !== want) throw new Error(label + '：' + JSON.stringify(got) + ' ≠ ' + JSON.stringify(want)); };
  eq(ev('EDATE("2026-01-31", 1)'), '2026-02-28', 'EDATE 月末');
  eq(ev('DATEADD("2026-01-31", 1, MONTH)'), '2026-02-28', 'DATEADD MONTH');
  eq(ev('DATEADD("2026-01-01", 10, DAY)'), '2026-01-11', 'DATEADD DAY');
  eq(ev('DATEADD("2026-01-01", 1, QUARTER)'), '2026-04-01', 'DATEADD QUARTER');
  eq(ev('DATEDIFF("2026-01-01", "2026-12-31", DAY)'), 364, 'DATEDIFF DAY');
  eq(ev('DATEDIFF("2026-01-01", "2027-03-01", MONTH)'), 14, 'DATEDIFF MONTH');
  eq(ev('DATEDIFF("2026-01-01", "2029-01-01", YEAR)'), 3, 'DATEDIFF YEAR');
});

await check('S9 SELECTEDVALUE / HASONEVALUE / CONCATENATEX', () => {
  const v = T.evalDaxQuery(`EVALUATE SUMMARIZECOLUMNS('Sales'[Region], "one", HASONEVALUE('Sales'[Region]), "sel", SELECTEDVALUE('Sales'[Region], "多"))`);
  const rows = v.rows.map((r) => r.join('|')).join(',');
  if (rows !== '北京|true|北京,上海|true|上海') throw new Error(rows);
  const c = T.evalDaxInput(`CONCATENATEX('Sales', 'Sales'[Region], "/")`);
  if (c.table.rows[0][0] !== '北京/上海/北京') throw new Error('CONCATENATEX ' + c.table.rows[0][0]);
  const d = T.evalDaxInput(`SELECTEDVALUE('Sales'[Region], "多")`);
  if (d.table.rows[0][0] !== '多') throw new Error('SELECTEDVALUE 默认 ' + d.table.rows[0][0]);
});

// ---- S11 不加引号的 表[列] ----
T.state.tables.push({
  id: 't-uit',
  name: 'product_inventory_turnover',
  columns: [{ name: 'issueamount_hkd' }, { name: 'beginamount_hkd' }, { name: 'endamount_hkd' }],
  rows: [[100, 200, 300], [50, 60, 70]]
});

await check('S11 不加引号的 表[列] 能解析求值', () => {
  const v = T.evalDaxInput('SUM(product_inventory_turnover[issueamount_hkd])');
  if (v.table.rows[0][0] !== 150) throw new Error(JSON.stringify(v.table.rows));
});

await check('S11 VAR + DIVIDE 完整度量（用户原式）', () => {
  const v = T.evalDaxInput([
    '庫存周轉次數 =',
    'VAR _HKD = DIVIDE(',
    '    SUM(product_inventory_turnover[issueamount_hkd]),',
    '    (SUM(product_inventory_turnover[beginamount_hkd]) + SUM(product_inventory_turnover[endamount_hkd])) / 2,',
    '    0',
    ')',
    'RETURN',
    '_HKD'
  ].join('\n'));
  const got = v.table.rows[0][0];
  if (Math.abs(got - 150 / 315) > 1e-9) throw new Error('结果 ' + got);
});

await check('S11 不加引号的表名也能当表用', () => {
  const v = T.evalDaxQuery('EVALUATE product_inventory_turnover');
  if (v.rows.length !== 2) throw new Error('行数 ' + v.rows.length);
  const c = T.evalDaxQuery('EVALUATE ROW("n", COUNTROWS(product_inventory_turnover))');
  if (c.rows[0][0] !== 2) throw new Error('COUNTROWS ' + c.rows[0][0]);
});

await check('S11 引用不存在的表仍给出清晰报错', () => {
  let msg = '';
  try { T.evalDaxInput('SUM(no_such_table[x])'); } catch (e) { msg = e.message; }
  if (!msg.includes('找不到表')) throw new Error('报错 ' + msg);
});

await check('S10 函数库来自数据：内置 76 条可重置', () => {
  T.libReset();
  if (T.FUNCS.length !== 76) throw new Error('数量 ' + T.FUNCS.length);
  for (const n of ['SUM', 'NOW', 'RANKX']) {
    if (!T.FUNCS.some((f) => f.n === n)) throw new Error('缺 ' + n);
  }
  T.libReset();
  if (T.FUNCS.length !== 76) throw new Error('重复重置后数量 ' + T.FUNCS.length);
});

await check('S10 固定格式解析：名称 / 一句话说明 / 函数（参数自动从 <…> 提取）', () => {
  const r = T.parseFuncText([
    '名称：月差',
    '一句话说明：两个日期相差的月数',
    '函数：MONTHDIFF(<开始日期>, <结束日期>)'
  ].join('\n'));
  if (r.errors.length) throw new Error(JSON.stringify(r.errors));
  if (r.entries.length !== 1) throw new Error('条数 ' + r.entries.length);
  const f = r.entries[0].f;
  if (f.n !== 'MONTHDIFF') throw new Error('函数名 ' + f.n);
  if (f.cn !== '月差') throw new Error('中文名 ' + f.cn);
  if (f.d !== '两个日期相差的月数') throw new Error('说明 ' + f.d);
  if (f.p.join('|') !== '开始日期|结束日期') throw new Error('参数 ' + f.p.join('|'));
  if (f.c !== '自定义') throw new Error('默认分类 ' + f.c);
});

await check('S10 批量解析：空行分隔 / 连续条目 / 可选字段', () => {
  const r = T.parseFuncText([
    '名称：月差',
    '说明：两个日期相差的月数',
    '函数：MONTHDIFF(<开始日期>, <结束日期>)',
    '分类：时间',
    '关键词：月份差、相差几个月',
    '示例：DATEDIFF(DATE(2026,1,1), DATE(2026,12,31), MONTH)',
    '',
    '名称：占比',
    '说明：当前值占合计的比例',
    '函数：RATIO(<分子>, <分母>)',
    '名称：环比',
    '说明：本期比上期',
    '函数：MOM(<本期>, <上期>)'
  ].join('\n'));
  if (r.errors.length) throw new Error(JSON.stringify(r.errors));
  if (r.entries.length !== 3) throw new Error('条数 ' + r.entries.length);
  const f = r.entries[0].f;
  if (f.c !== '时间') throw new Error('分类 ' + f.c);
  if (f.k.join('|') !== '月份差|相差几个月') throw new Error('关键词 ' + f.k.join('|'));
  if (f.ex.length !== 1 || !f.ex[0].startsWith('DATEDIFF')) throw new Error('示例 ' + JSON.stringify(f.ex));
});

await check('S10 一行写完一条也能解析', () => {
  const r = T.parseFuncText('名称：求和 一句话说明：对一列求和 函数：SUM(<列>)');
  if (r.errors.length) throw new Error(JSON.stringify(r.errors));
  if (r.entries.length !== 1) throw new Error('条数 ' + r.entries.length);
  const f = r.entries[0].f;
  if (f.n !== 'SUM' || f.cn !== '求和' || f.d !== '对一列求和') throw new Error(JSON.stringify(f));
  if (f.p.join('|') !== '列') throw new Error('参数 ' + f.p.join('|'));
});

await check('S10 解析报错：缺函数 / 重复 / 未知字段 / 乱行', () => {
  const e1 = T.parseFuncText('名称：没有函数\n说明：x');
  if (!e1.errors.some((e) => e.msg.includes('缺少「函数：」'))) throw new Error('缺函数未报错 ' + JSON.stringify(e1.errors));
  const e2 = T.parseFuncText('函数：A(<x>)\n\n函数：A(<y>)');
  if (!e2.errors.some((e) => e.msg.includes('重复'))) throw new Error('重复未报错');
  const e3 = T.parseFuncText('版本：1');
  if (!e3.errors.some((e) => e.msg.includes('未知字段'))) throw new Error('未知字段未报错');
  const e4 = T.parseFuncText('随便一行没有冒号');
  if (!e4.errors.some((e) => e.msg.includes('无法识别'))) throw new Error('乱行未报错');
});

await check('S10 序列化 ↔ 解析往返不丢字段', () => {
  T.libReset();
  const f = T.FUNCS.find((x) => x.n === 'SUM');
  const r = T.parseFuncText(T.funcToText(f));
  if (r.errors.length) throw new Error(JSON.stringify(r.errors));
  const g = r.entries[0].f;
  for (const k of ['n', 'cn', 'd', 'c']) if (g[k] !== f[k]) throw new Error(k + '：' + g[k] + ' ≠ ' + f[k]);
  if (g.p.join('|') !== f.p.join('|')) throw new Error('参数 ' + g.p.join('|') + ' ≠ ' + f.p.join('|'));
  if (g.ex.join('|') !== f.ex.join('|')) throw new Error('示例 ' + g.ex.join('|'));
});

await check('S10 新增 / 同名跳过 / 同名覆盖', () => {
  T.libReset();
  const a = T.libApply([{ n: 'monthdiff', cn: '月差', d: '两个日期相差的月数', s: 'MONTHDIFF(<开始日期>, <结束日期>)' }], 'skip');
  if (a.added !== 1) throw new Error('新增 ' + JSON.stringify(a));
  const f = T.getFuncs().find((x) => x.n === 'MONTHDIFF');
  if (!f) throw new Error('没进库');
  if (f.p.join('|') !== '开始日期|结束日期') throw new Error('参数 ' + f.p.join('|'));
  const b = T.libApply([{ n: 'MONTHDIFF', d: '覆盖后的说明' }], 'skip');
  if (b.skipped !== 1 || b.updated !== 0) throw new Error('跳过 ' + JSON.stringify(b));
  const c = T.libApply([{ n: 'MONTHDIFF', cn: '月差', d: '覆盖后的说明', s: 'MONTHDIFF(<开始日期>, <结束日期>)' }], 'over');
  if (c.updated !== 1) throw new Error('覆盖 ' + JSON.stringify(c));
  if (T.getFuncs().find((x) => x.n === 'MONTHDIFF').d !== '覆盖后的说明') throw new Error('说明没更新');
  T.libReset();
});

await check('S10 新增后：搜索 / 高亮 / 示例 / 删除都跟着走', () => {
  T.libReset();
  T.libApply([{
    n: 'MONTHDIFF', cn: '月差', d: '两个日期相差的月数', c: '时间',
    s: 'MONTHDIFF(<开始日期>, <结束日期>)', k: ['月份差'],
    ex: ['DATEDIFF(DATE(2026,1,1), DATE(2026,12,31), MONTH)']
  }], 'skip');
  const hit = T.searchFuncs('月差');
  if (!hit.length || hit[0].f.n !== 'MONTHDIFF') throw new Error('搜「月差」没命中 ' + JSON.stringify(hit.map((h) => h.f.n)));
  const code = T.highlightDax('MONTHDIFF(1)');
  if (!code.includes('tok-fn') || code.includes('tok-err')) throw new Error('高亮 ' + code);
  const ex = T.funcFullExample(T.getFuncs().find((x) => x.n === 'MONTHDIFF'));
  if (!ex.startsWith('MONTHDIFF(DATEDIFF(')) throw new Error('示例 ' + ex);
  if (T.FUNCS.length !== 77) throw new Error('总数 ' + T.FUNCS.length);
  T.libRemove(['MONTHDIFF']);
  if (T.FUNCS.length !== 76) throw new Error('删除后 ' + T.FUNCS.length);
  if (T.searchFuncs('月差').length) throw new Error('删除后还能搜到');
  T.libReset();
});

await check('S10 管理列表按固定分类顺序排', () => {
  T.libReset();
  const rows = T.filterLib();
  if (rows.length !== 76) throw new Error('行数 ' + rows.length);
  if (rows[0].c !== '聚合') throw new Error('首行分类 ' + rows[0].c);
  const idx = (n) => rows.findIndex((f) => f.n === n);
  if (!(idx('SUM') < idx('FILTER') && idx('FILTER') < idx('NOW') && idx('NOW') < idx('SUMMARIZE'))) {
    throw new Error('顺序 ' + ['SUM', 'FILTER', 'NOW', 'SUMMARIZE'].map((n) => n + ':' + idx(n)).join(' '));
  }
});

await check('S12 名称识别：首行 name = 才算，VAR/函数调用不算', () => {
  const eqs = (a, b) => { if (a !== b) throw new Error('期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a)); };
  eqs(T.detectMeasName('庫存周轉次數 =\nVAR _HKD = 1\nRETURN _HKD'), '庫存周轉次數');
  eqs(T.detectMeasName('\n\n  销售总额 = SUM(t[a])'), '销售总额');
  eqs(T.detectMeasName("'含空格的 表' = 1"), '含空格的 表');
  eqs(T.detectMeasName('VAR x = 1\nRETURN x'), '');
  eqs(T.detectMeasName('SUM(t[a])'), '');
  eqs(T.detectMeasName('EVALUATE t'), '');
  eqs(T.detectMeasName(''), '');
});

await check('S12 改名只改首行，正文与缩进不动', () => {
  const src = '旧名 =\nVAR _X = 1\n    RETURN _X';
  const got = T.rewriteMeasName(src, '新名');
  if (got !== '新名 =\nVAR _X = 1\n    RETURN _X') throw new Error(JSON.stringify(got));
  const one = T.rewriteMeasName('旧名 = SUM(t[a])', '新名');
  if (one !== '新名 = SUM(t[a])') throw new Error(JSON.stringify(one));
});

await check('S12 预览片段去掉名称行并折叠空白', () => {
  const s = T.measSnippet('名称 = VAR a = 1\n  RETURN   a');
  if (s !== 'VAR a = 1 RETURN a') throw new Error(JSON.stringify(s));
  const long = T.measSnippet('SUM(t[' + 'x'.repeat(300) + '])');
  if (long.length > 161 || !long.endsWith('…')) throw new Error('截断 ' + long.length);
});

await check('S12 度量值清单本地往返：坏条目被过滤', () => {
  const store = new Map();
  sandbox.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); }
  };
  T.setMeasures([{ name: '甲', dax: '甲 = 1', ts: 2 }, { name: '乙', dax: '乙 = 2', ts: 1 }]);
  T.saveMeasures();
  T.loadMeasures();
  const got = T.getMeasures();
  if (got.length !== 2 || got[0].name !== '甲') throw new Error(JSON.stringify(got));
  store.set(T.MEAS_KEY, JSON.stringify([{ name: '丙', dax: '丙 = 3' }, { name: '', dax: 'x' }, { nope: 1 }, null]));
  T.loadMeasures();
  if (T.getMeasures().length !== 1) throw new Error('过滤后 ' + JSON.stringify(T.getMeasures()));
  store.set(T.MEAS_KEY, 'not json');
  T.loadMeasures();
  if (T.getMeasures().length !== 0) throw new Error('坏 JSON 应清空');
});

await check('S13 本机存储被拒：不能谎报「已保存」', () => {
  const good = new Map();
  sandbox.localStorage = {
    getItem: (k) => (good.has(k) ? good.get(k) : null),
    setItem: (k, v) => { good.set(k, String(v)); },
    removeItem: (k) => { good.delete(k); }
  };
  T.libReset();
  if (T.getFuncs().length !== 76) throw new Error('初始 ' + T.getFuncs().length);
  if (T.saveFuncLib() !== true) throw new Error('正常写入应成功');
  if (T.commitFuncLib(null) !== true) throw new Error('正常提交应返回 true');
  if (T.getLibState().storeFailed) throw new Error('不该标记失败');
  if (T.storageProbe() !== true) throw new Error('探针应返回 true');

  sandbox.localStorage = {
    getItem: () => null,
    setItem: () => { throw new Error('QuotaExceededError'); },
    removeItem: () => {}
  };
  T.libReset();
  T.libApply([{ n: 'NOSTORE', d: '写不进去', s: 'NOSTORE(<值>)' }], 'skip');
  if (T.saveFuncLib() !== false) throw new Error('写入应失败');
  if (!T.getLibState().storeFailed) throw new Error('应标记 storeFailed');
  if (T.storageProbe() !== false) throw new Error('探针应返回 false');
  if (T.commitFuncLib(null) !== false) throw new Error('提交应返回 false（界面据此报错）');
  if (!T.getFuncs().some((f) => f.n === 'NOSTORE')) throw new Error('内存里应保留改动');
  T.libReset();
});

await check('S14 EOMONTH / STARTOFMONTH 真的能算（导入的词条不再只是说明）', () => {
  const val = (q) => {
    const r = T.evalDaxInput(q);
    return r && r.table && r.table.rows[0] ? r.table.rows[0][0] : undefined;
  };
  const eqs = (a, b) => { if (a !== b) throw new Error('期望 ' + b + '，实际 ' + a); };
  eqs(val('EOMONTH(DATE(2026, 3, 15), 0)'), '2026-03-31');
  eqs(val('EOMONTH(DATE(2026, 3, 15), -1)'), '2026-02-28');
  eqs(val('EOMONTH(DATE(2026, 1, 31), 1)'), '2026-02-28');
  eqs(val('EOMONTH(DATE(2024, 1, 31), 1)'), '2024-02-29');
  eqs(val('EOMONTH(DATE(2026, 12, 1), 1)'), '2027-01-31');
  eqs(val('STARTOFMONTH(DATE(2026, 3, 15))'), '2026-03-01');
});

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
if (fail) {
  console.log(failures.join('\n'));
  process.exit(1);
}
