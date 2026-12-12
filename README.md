# DAX 编辑器（离线单文件）

写给 Power BI 度量值调试用的**离线 DAX 编辑器**：导入自己的 CSV / Excel，在语法高亮、参数提示的编辑框里写 DAX，点一下就出结果。整个工具是**一个 HTML 文件**，双击打开即可，不装环境、不联网、不上传任何数据。

![主界面](docs/shots/s12-measures.png)

## 为什么做这个

Power BI Desktop 里调一个度量值，要改、保存、等刷新、看卡片，几十秒一回。这个工具把「改一行 → 看结果」压成一次点击，并补上 Desktop 里没有的东西：函数中文说明与逐参数示例、可编辑的函数库、可保存的度量值清单。

## 功能

| 模块 | 能力 |
|---|---|
| 导入数据 | CSV / TXT / XLSX；自动识别分隔符（`,` `;` Tab）、UTF-8 / GBK / BOM；表头必须有（无表头直接拒绝）；上限 2 万行，结果分页每页 50 行 |
| 表 / 列面板 | 多选表；列按表分组，点击插入 `'表'[列]`，一键复制表名 / 列名；可移除表（仅当前工作区） |
| 函数库 | 内置 76 个常用 DAX 函数，中英文关键词搜索，插入即带 `<参数>` 占位符与示例；面板里可增 / 删 / 改 / 批量导入导出，改动存本机，一键恢复内置 |
| 编辑器 | 语法高亮、占位符整块选中/覆盖/删除、悬停看参数含义与参考代码、括号配对与未闭合标红、回车自动缩进、输入 `[` 弹列名补全、中文输入法安全 |
| 查询 | 本地迷你求值器：`EVALUATE 表`、`SUMMARIZECOLUMNS`、`ROW`、`VAR/RETURN`、`DEFINE MEASURE … EVALUATE …` |
| 我的度量值 | 把写好的度量值存成清单（名称自动取自首行），点行载回编辑栏，可复制、删除；`Ctrl+S` 直接保存 |
| 其它 | 撤销 / 重做、粘贴、复制、编辑内容自动存本机，重开不丢 |

## 快速开始

1. 下载 `20261204-dax-editor-初版.html`
2. 双击用 Edge / Chrome 打开（`file://` 即可，无需服务器）
3. 点「导入表」选一个 CSV 或 XLSX
4. 在左栏选表 → 点列名插入引用，或在右栏搜函数插入
5. 写表达式，点「查询」看结果

示例数据：`20261204-示例数据-100行.csv`（100 行订单数据），导入后表名是 `20261204-示例数据-100行`（文件名去掉后缀），可以试：

```dax
EVALUATE SUMMARIZECOLUMNS('20261204-示例数据-100行'[地区], "总额", SUM('20261204-示例数据-100行'[金额]))

銷售額 = SUM('20261204-示例数据-100行'[金额])

平均訂單金額 =
VAR _amt = SUM('20261204-示例数据-100行'[金额])
VAR _cnt = COUNTROWS('20261204-示例数据-100行')
RETURN DIVIDE(_amt, _cnt, 0)
```

> 表名含中文或空格时要加单引号；纯英文标识符可省（`table[column]`）。

## 本地能算什么

`本地求值 · 支持常用子集`——这是和真实 Power BI 最大的差别，先说清楚：

- **可求值（59 / 76）**
  - 聚合：`SUM` `SUMX` `AVERAGE` `AVERAGEX` `COUNT` `COUNTA` `COUNTROWS` `DISTINCTCOUNT` `MIN` `MAX` `MINX` `MAXX`
  - 筛选与表：`CALCULATE` `FILTER` `ALL` `VALUES` `DISTINCT` `SELECTEDVALUE` `HASONEVALUE` `SUMMARIZE` `SUMMARIZECOLUMNS` `ADDCOLUMNS` `SELECTCOLUMNS` `TOPN`
  - 逻辑与数学：`IF` `SWITCH` `AND` `OR` `NOT` `IFERROR` `COALESCE` `ISBLANK` `DIVIDE` `ROUND` `INT` `ABS` `MOD`
  - 文本：`CONCATENATE` `CONCATENATEX` `LEFT` `RIGHT` `MID` `LEN` `TRIM` `SUBSTITUTE` `SEARCH` `VALUE`
  - 日期时间：`DATE` `YEAR` `MONTH` `DAY` `DATEVALUE` `NOW` `TODAY` `HOUR` `MINUTE` `SECOND` `DATEADD` `EDATE` `DATEDIFF` `EOMONTH` `STARTOFMONTH`
  - `EOMONTH` / `STARTOFMONTH` 是引擎内置的（函数库里默认没有词条，想要搜索提示就把词条自己导入一条，不影响计算）
- **明确不支持（报「暂不支持的函数」，不会给错数）**：`CALCULATETABLE` `ALLEXCEPT` `ALLSELECTED` `REMOVEFILTERS` `KEEPFILTERS` `ISFILTERED` `CROSSFILTER` `FORMAT` `SAMEPERIODLASTYEAR` `TOTALYTD` `DATESYTD` `PREVIOUSYEAR` `PREVIOUSMONTH` `RELATED` `RELATEDTABLE` `USERELATIONSHIP` `RANKX`
- 表名含中文 / 空格时用单引号 `'表名'[列]`；纯英文标识符可省略引号（`table[column]`）

## 快捷键

| 键 | 作用 |
|---|---|
| `Ctrl+S` | 保存当前 DAX 到「我的度量值」 |
| `Ctrl+Z` / `Ctrl+Y` | 撤销 / 重做 |
| `/` | 聚焦函数搜索 |
| `Tab` / `Shift+Tab` | 跳到下一个 / 上一个占位符，或缩进 |
| `Esc` | 关闭函数面板 / 列补全 / 弹窗 |
| 函数面板内 `↑↓` + `Enter` | 选择并插入函数 |

## 数据与隐私

- 没有后端、没有 CDN、没有统计打点，页面不发任何网络请求
- 导入的文件只在浏览器内存里；表名、列名不会上传
- 编辑器内容与函数库、度量值清单存在浏览器 `localStorage`（`dax-editor:v1` / `dax-editor:funcs:v1` / `dax-editor:measures:v1`）
- 换电脑 / 换浏览器：函数库走「导出 / 导入」，度量值需重新保存；清浏览器数据会一起清空
- **如果浏览器不允许写本机存储**（隐私 / InPrivate 窗口、企业策略禁止、超过配额），页面一打开就会红条提示，函数库底部也会显示「⚠ 未写入本机」——这时改动只在当前窗口有效，关掉就没了，请立刻用「导出」备份

## 项目结构

```
20261204-dax-editor-初版.html      # 交付物：整个应用（HTML + CSS + JS，零外链）
20261204-dax-editor-sprint.md     # 迭代记录：S1–S12 目标、验收项、变更记录
20261204-示例数据-100行.csv         # 示例数据
docs/shots/                       # 各阶段截图
tests/test-unit.mjs               # 单测：解析 / 求值 / 函数库 / 度量值清单（79 项）
tests/test-e2e.mjs                # E2E：Edge headless + CDP 驱动真实页面（203 项）
tests/fixtures/                   # 测试用 CSV / XLSX（GBK、分隔符、无表头、5 万行大文件）
scripts/make_sample.py            # 重新生成示例数据
scripts/make_fixtures.py          # 重新生成测试 fixture（需 openpyxl）
```

## 开发与测试

需要 Node 18+；E2E 需要本机有 Edge（Chromium），非默认安装路径时用 `EDGE_PATH` 指定。

```bash
node tests/test-unit.mjs       # 单测：不需要浏览器
node tests/test-e2e.mjs        # E2E：自动起 Edge headless，截图写到 docs/shots/
```

E2E 覆盖：导入与解析、聚合 / 度量值查询、占位符的覆盖与整块删除、中文输入法、高亮与括号、撤销重做、函数库增删改查与持久化、我的度量值清单、本机存储被拒时的报错。当前 **79 + 203 全通过**。

## 已知限制

- 求值器是**自写子集**，不是真实引擎：没有关系模型、时间智能、`CALCULATE` 的完整语义，聚合结果可能与 Power BI 有差别，只用于快速试算
- 表名含非 ASCII 字符时必须加单引号
- 导入上限 2 万行；超出会提示改用更小的文件
- 结果预览不支持导出
- 两个窗口同时开着同一个文件时，各自的函数库是独立的内存副本；重新打开「函数库」会自动载入另一个窗口保存的更新版本，但极端并发下仍可能互相覆盖，建议只开一个窗口

## 迭代记录

S1–S12 的目标、验收项与每次改动见 [20261204-dax-editor-sprint.md](20261204-dax-editor-sprint.md)。
