# 钱塘化韵 Agent Harness 第二阶段报告：实验驱动演进

2026-12-19 · 本地 `main` · 基线 `e965682`（`phase1-baseline`）→ 实测 `6005419`

## 验收总览

本轮在完全隔离的本机测试环境（零生产凭据、零自动部署）下完成 **128 次真实模型（`qoder-cn/dfmodel`）端到端评测**（80 次 10 类任务基线交错消融 + 40 次同路径候选对照 + 8 次 4 项未见过题材保留测试集），并达成全部第二阶段验收标准：

- **4 轮真实未知问题发现与研发闭环**（全部源自真实运行轨迹与独立审查，而非一期预注册的 `pair`/`undo` 故障契约）。
- **2 项真实浏览器 390px 渲染与微信 HTML 导出质量驱动的生产修复**（`$\ce{...}$` 泄露与 `table.rows` 富文本泄露）。
- **1 次以删除规则、减少默认工具与简化协议为核心的轻量候选 Harness 架构实验**（生产代码净删减 `+23/-29` 行），同路径全量 UI 均累计 Token 下降 **11.6%**、均工具调用减少 **13.7%**、9 层评分与通过率同步提升。
- **全量回归**：程序测试 **164/164**、`lab/browser.cjs` 3/3、`lab/restart.cjs` 1/1、`npm run lab:audit` 全部通过；完整保留所有失败样本与原始实测 JSON（[harness-phase2-results.json](harness-phase2-results.json)）。

---

## 一、A. 大规模交错消融与轻量候选对照（10 类业务任务 + 4 项保留集）

所有实验通过 [ablation-runner.cjs](../lab/ablation-runner.cjs) 与 [render-export-probe.cjs](../lab/render-export-probe.cjs) 按 `trial → task → variant` 交错执行，控制模型别名（`qoder-cn/dfmodel`）、全新临时服务与数据库、相同种子稿件与输入，并全部经 [quality-eval.js](../lab/quality-eval.js) 9 层评分体系验收。

| 组别（20 次 = 10 类 × 2 轮） | 通过 | 通过率 | 9层均分 | 均累计 Token | 均非缓存 Token | 均工具次数 | 无效工具 | 均耗时 | 渲染分 | 导出分 | 效率分 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 基线 `minimal` | 14/20 | 70.0% | 95.9 | 41,977 | 5,484 | 9.1 | 15 | 17.4s | 95.0 | 87.0 | 90.0 |
| 基线 `skill`（仅排版 Skill） | 11/20 | 55.0% | 95.2 | **29,206** | **5,100** | 8.3 | 12 | **16.8s** | 94.0 | 85.0 | 85.0 |
| 基线 `rules`（叠加原核心规则） | 8/20 | 40.0% | 93.7 | 46,404 | 6,577 | 9.4 | 12 | 20.0s | 91.0 | 83.0 | 77.5 |
| **轻量候选 `rules`** | **11/20** | **55.0%** | **94.5** | 48,499 | 6,637 | 9.6 | 21 | 21.4s | **94.0** | **86.0** | **82.5** |
| 基线 `ui`（完整系统） | 11/20 | 55.0% | 93.0 | 43,603 | 6,941 | 7.3 | 11 | 37.7s | 94.0 | 86.0 | 75.0 |
| **轻量候选 `ui`** | **12/20** | **60.0%** | **94.6** | **38,566** | **6,540** | **6.3** | 15 | 38.7s | **96.0** | **88.0** | **85.0** |
| 保留集 `minimal`（4 题 × 1） | 2/4 | 50.0% | 97.8 | 15,115 | 3,819 | 6.3 | 0 | 12.2s | 95.0 | 95.0 | 100.0 |
| **保留集 `ui`（4 题 × 1）** | **2/4** | **50.0%** | **97.5** | 22,491 | 6,491 | **4.5** | **0** | **11.7s** | **95.0** | **95.0** | **100.0** |

### 架构归因与简化结论

1. **应删除的 Prompt 规则**：基线中在 `minimal` 上叠加原 `CORE_SYSTEM_PROMPT` 反而将通过率从 70.0% 拉低至 40.0%，核心原因是「修改后强制自查 `validate_document` 与 `get_document_diff`」及冗长工具说教导致额外工具轮次与上下文放大。删除该强制规则并精简系统提示词、无选区延后 `get_selection`、移出 `undo` 至扩展组（提交 `2676069`，`+23/-29` 行）后，`rules` 通过率回升 **+15.0 pp**，`ui` 均累计 Token 下降 **11.6%**、均工具次数从 **7.3 降至 6.3（-13.7%）**、效率分提升 **+10.0**。
2. **应保留的安全边界**：不可信数据隔离、禁止提示词覆盖/外发发布、资料先读后引与权限网关在简化中 100% 保留。
3. **应从 Prompt 移交确定性程序的机制**：化学式上下标与 `\ce{...}` 渲染不应仅靠 Prompt 约束模型避开 `$\ce{...}$` 或表格富文本，而应由确定性解析器（`richtext.js` / `commands.js` / `30-render.js`）无损编译与白名单净化。

---

## 二、B. 四轮真实未知问题发现与研发闭环

所有未知问题均严格遵循 `Trace/实测异常 → 根因调查 → 独立复现 → 最小修复 → 回归与对照验证` 闭环，未经复现不改代码：

| 轮次 | 未知问题与发现来源 | 根因定位 | 最小修复与提交 | 实测验证结果 |
|---|---|---|---|---|
| **#1** | **真实渲染/导出故障**：`$\ce{N2 + 3H2 <=> 2NH3}$` 在 390px 预览和微信导出 HTML 中直接泄露原始 `\ce{` 与 `&lt;=&gt;`（`smoke-ablation-2` + 基线消融） | `admin/richtext.js` 的 `markupToRuns` 优先进入 `mathToRuns`，后者仅展开 `\mathrm{}`/`\text{}`，漏掉了嵌套 `\ce{...}` | 在 `mathToRuns` 按花括号深度拆出 `\ce{...}` 并复用 `chemToRuns`，处理 `\ ` / `\\`（`73b2628`） | `tests/richtext.test.js` 5/5 通过；`free_article_equilibrium` 渲染与导出分从 **95 → 100**（0 泄露） |
| **#2** | **工具协议盲重试**：空白自由稿 `[header(0), p(1), footer(2)]` 下 `batch_edit` 报「索引超出正文区域」，迫使回退重查大纲（`smoke-ablation-2` UI 轨迹） | `admin/commands.js:147-148` 越界报错未给出合法范围 `[first..bodyEnd]`，`tools.js` 未澄清 `header`/`footer` 占位 | 保留严格边界校验与原子回滚，报错补充合法范围 `[first..bodyEnd]` 并提示省略 `index` 默认插页脚前（`d56b49f`） | `tests/commands.test.js` 新增越界回滚与范围提示回归用例全过 |
| **#3** | **真实渲染/导出故障**：`table_comparison` 表格单元格写入 `\ce{}`、`_{}`、`**` 后原始标记泄露到 390px 预览与微信导出 HTML（80 次基线消融） | 双层遗漏：`commands.js:88-98` 未对 `table.rows` 调用 `richify`；`30-render.js:333` 用 `ctx.txt(c)` 而非经 `sanitizeRich` 净化的 `ctx.rich(c)` | `commands.js` 对 `table.rows` 编译富文本 + `30-render.js` 改用 `ctx.rich(c)`（`8ddd193` + `cf58f37`），`registry.js` 仍拦截原始 `<script>` | `table_comparison` 通过率从 **50% (4/8) → 100% (4/4)**，9 层均分 **100.0**，渲染/导出 **90 → 100**；保留集 `holdout_reaction_rate_table` 2/2 满分通过 |
| **#4** | **表格读写协议不对称**：`insert_block` 编译后的 `H<sub>2</sub>O` 被 `readBlock` 原样带标签读出，导致再次整表 `update_block` 被 `registry.js` 拒绝（**GPT-6.3 Astra 独立复审现场复现**） | `admin/tools.js` 的 `readBlock` 对 `RICH_KEYS` 与 `list.items` 做了 `richToMarkup`，漏掉了 `table.rows` | `readBlock` 对 `table.rows` 补齐 `markup`/`plain`/`runs` 反序列化与 `styledFields` 标记（`6005419`） | 全仓 `npm test` 164/164 + 浏览器回归全过 |

---

## 三、C & D. 9 层质量评测体系、通用发现引擎与研发治理

- **9 层产品质量评测（[quality-eval.js](../lab/quality-eval.js) + [task-suite.js](../lab/task-suite.js)）**：覆盖系统不变量、语义结构（修正了一期 `h1` 同名主标题与 `h2` 机械计数误判）、意图满足、化学知识与符号保真、篇章质量（检测内部块 ID 与工具术语泄露）、真实 390px 浏览器渲染、真实微信导出 HTML、交互负担与 Token/工具效率，并建立 10 类评测集与 4 项独立保留测试集（`tests/quality-eval.test.js` 24/24）。
- **通用未知问题发现与质疑 Harness（[trace-critic.js](../trace-critic.js) + [discovery.js](../lab/discovery.js)）**：Critic 区分 `confirmed` / `harness-suspect` / `heuristic`，支持质疑规则摩擦与后置检查开销；`discoverIssues` 实现跨 run 聚类、根因假设、脱敏复现规格、孤立异常保留 `unattributed` 以及未复现禁止改码门禁（`tests/discovery.test.js` 23/23）。
- **研发 Harness 自身治理与异构路由（[governance.js](../lab/governance.js) + [model-router.js](../lab/model-router.js) + [controller.js](../lab/controller.js)）**：原子持久化队列（`dedupeKey` 去重）、预算追踪、候选版本注册表、重启恢复、停止条件与人工升级；接入 Qoder CN（主力 `DeepSeek-Flash`，停用过时的 `DeepSeek-V4-Pro`）与受严格额度护栏保护的 **GPT-6.3 Astra**（本轮仅调用 1 次用于架构复审，直接捕获并闭环了第 4 个未知问题）；`tests/governance.test.js` 13/13（含 `lab/` 无循环依赖与无生产部署边界测试）与 `tests/controller-phase2.test.js` 3/3 全过。

---

## 四、保留的失败数据与剩余风险

- **所有失败样本完整保留**于 `output/lab/ablation-baseline-10tasks.json`、`output/lab/ablation-candidate-10tasks.json` 与 `output/lab/holdout-candidate-4tasks.json`。
- **待研究/未强行补丁的剩余问题**：
  1. `template_convert_free` 与 `exam_analysis_writing` 种子稿件使用了无实体的合成图页键 `synthetic-q-1`，导致真实导出探针报「原图无法读取」且含图页试卷触发安全拒绝转换（`ui` 侧在 `template_convert_free` 发生 240s 等待超时，需在下一轮单独复现并区分安全拒绝与 UI 等待态）。
  2. 保留集 `holdout_organic_synthesis` 出现偶发未闭合语法泄露，以及 Astra 提示的「跨 `\ce{}` 分数结构 `\frac{\ce{...}}{\ce{...}}`」待后续递归解析增强。
  3. 取消强制自查后，Astra 建议在事务提交前自动运行轻量确定性校验摘要，作为下一阶段「Prompt → 确定性程序」的优先演进项。
