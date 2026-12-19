# 钱塘化韵工作台 2.0 重构说明与 Agent Studio 指南

## 重构说明
工作台保持原生 ES 模块与零新增依赖。内容块定义在 BLOCK_DEFS，agent 元数据随块定义维护。管理端由 官网/admin/registry.js 输出动态 Schema。命令层统一经 官网/admin/commands.js 的 transact(doc,name,args,{version,expectedVersion,canWrite,source}) 执行并返回文档副本。官网/admin/app.js 的 dispatch 让手工操作与 agent 共用撤销和保存。受限工具集中在 官网/admin/tools.js，编排在 官网/admin/agent.js，每轮基于副本执行并在提交前检查版本，版本不符时不提交。官网/admin/runtime.js 负责 SSE 与 JSON 循环。官网/services.js 与 官网/server.js 为 /api/agent 和 `/api/skills/<slug>` 提供鉴权。试卷模板在 官网/admin/model.js 组装，角色名称由 registry.js 共享。模型接入使用 NEW_API_URL、NEW_API_MODEL、NEW_API_KEY，或原 MAGPIE_URL、MAGPIE_MODEL、MAGPIE_KEY，直连密钥仅驻内存。

## 开始使用

按 [启动说明](README.md) 登录测试工作台。优先在服务端配置兼容接口的基地址（例如带 /v1 的地址）、模型及密钥，配置后重启服务。模型需要支持 OpenAI Chat Completions 工具调用。全新本地联调可在 `官网` 目录运行 `npm run start:magpie`，默认使用回环 `127.0.0.1:3425/v1`，也可用 `MAGPIE_URL` 覆盖；`npm start` 保持原配置。可仅设置 `MAGPIE_URL` 或 `NEW_API_URL` 而不设服务端 `MODEL`，此时打开右栏「AI 助手」，点击模型名称进入管理员模型入口选择模型。服务器 `/api/models?provider=magpie|newapi` 只列出管理员已配置的模型，需从列表中发现并验证 `selectedModel`。直连入口填写基地址后刷新模型或手填，密钥仅驻内存；模型可搜索 ID 或 Magpie 显示名。打开右栏「AI 助手」，点击模型名称可切换服务或填写直连接口，切换直连地址时需重新输入密钥。

新建试卷分享，点「添加 PDF」并输入「按现有模板导入这份卷子，按原题号写考点简析，缺资料时提示我」。确认内容后可继续要求「把试题移到答案前」「把题图和答案图统一成单列，宽度 95%」「检查缺页并生成微信 HTML」。查看差异并下载结果。对话只在当前页面保留，切稿会清空。

## 公开工具清单
共 23 种工具。

- 读取与查询为 get_document({id?,offset?})、get_outline、get_selection、list_components、get_component_schema({type})、read_exam_pages。
- 编辑为 insert_block({type,props,index?})、update_block({id,props})、delete_block({id})、move_block({id,index})、batch_edit({edits:[{name,args}]})、update_meta({title?,author?,digest?})。
- 素材为 list_assets({offset?})、read_page({assetId,offset?})、insert_image({assetId,groupId?,index?,props?})、move_page({id,groupId,index})、import_pdf({assetId:'attachment',group?})。
- 检查与输出为 validate_document、get_document_diff、render_preview、export_wechat_html。
- 流程为 undo、load_skill({id})。

move_block 与 move_page 的 index 为零基最终位置。正文只允许纯文字与换行，禁止 HTML 与 CSS，不重复输出整文。附件仅上传到当前工作台。工具无权发布、上传第三方网盘、索要密钥或外访。删除或隐藏内容需用户确认。import_pdf 仅使用附件资产。

## Skills 清单
六项技能位于 官网/skills/ 各子目录，每项含 SKILL.md。侧栏可自动或手动选择，模型经 load_skill({id}) 载入。
- exam-article 用于试题类文章起草与改写。
- exam-analysis 用于试题分析与解析表达。
- article-layout 用于文章结构与版面编排。
- brand-review 用于品牌口径与风格审校。
- chemistry-proofreading 用于化学内容学科校对。
- wechat-export 用于微信公众号导出整理与检查。

具体步骤以各自 SKILL.md 为准。

## 使用例子
指令可写“把试题移到答案前，只润色前言，再检查缺页和题号”。典型路径是 load_skill、get_document 或 get_outline 读取，按需 get_component_schema、batch_edit 或 update_block 修改，再用 validate_document 与 get_document_diff 自查。素材流程先 list_assets 与 read_page，再 insert_image 或 move_page；分页试题文字可用 read_exam_pages 读取。图文正文与试题文字按需提供给模型，不传 PDF 原件或图片数据，图像识别沿用原有视觉简析。

## 真实模型选用与诊断
模型入口位于右栏「AI 助手」的模型名称。先确认服务端可用的模型列表，按服务商和完整模型 ID 选中目标模型。可搜索模型 ID 或 Magpie 显示名；直连入口可刷新列表或手填模型名，密钥只保存在内存。
选好后先执行「测试连接」，再执行「检测 Agent 工具调用」。后者会发出两次真实请求并校验随机回执，不传稿件，仍可能消耗少量模型额度。两项通过后再处理真实试卷。

## 治理边界与撤销
单轮最多 16 步，预算可选 64000、128000（默认）或 256000 token，无 usage 时估算，240 秒超时。工具 undo 仅撤销本轮一步。侧栏撤销回退本轮整体。手工修改后不能跨版本撤销。入口鉴权覆盖 /api/agent 与 `/api/skills/<slug>`，直连密钥只驻内存。维护者变更工具或提示词时需同步核对权限、预算与确认规则。

## 从旧版迁移与回滚

1. 保留 `公众号编辑器/js/20-model.js` 的 18 个组件和原有创建函数，就地添加语义、场景、位置、示例和品牌要求。注册表从创建结果推导可写字段，并为枚举、表格和尺寸增加约束。原渲染器、字体处理和独立 HTML 包装保持不变。
2. 将插入、移动、显隐、删除、图片样式和页序接入同一组命令。手工富文本、批量导入和历史恢复使用仅受信界面可调用的 `local_edit`，不会暴露给模型。数据库结构和原稿格式无需迁移。
3. Agent 调用在当前文档的副本上执行。侧栏实时显示工具反馈和差异，整轮成功后才更新画布、大纲及历史。版本变化会拒绝应用，保存时服务端仍核对草稿版本。若最后一次保存发生竞争，沿用原有冲突副本机制。若提交后保存异常，编辑器保留本地改动，可点保存重试。
4. 旧版选段排版和视觉简析仍可单独使用。整文任务走组件工具。服务器接入参数仅从环境读取，浏览器直连需服务支持跨域。服务端上游用 HTTPS，本机测试可使用回环 HTTP。
5. 本次基线为 `a88d461`，开发分支为 `codex/agent-studio-2`。回滚时先导出要保留的新稿，停止测试服务，再在独立工作树运行原版并使用独立数据目录。无需覆盖现有数据库或修改部署配置。

## 验收记录

在 `官网` 目录使用 Node.js 24、Chrome 和已有 Playwright。浏览器脚本使用临时数据库，测试剪贴板会改写系统剪贴板。下表记录自动化回归，真实模型验收单列。

| 测试 | 结果 |
| --- | --- |
| `npm test` | 67 项通过，0 失败，0 跳过。覆盖组件发现、越权与参数限制、原子批处理、版本、素材与差异、SSE、预算、超时、工具失败与恢复、网关及原有服务 |
| `npm run check:browser` | 7 组原有脚本和 3 组 Agent 脚本全通过。包含右键、拖动、切稿、导入恢复、备份、试卷库、复制与发布检查 |
| `npm run check:agent` | 已包含在浏览器回归内。主场景 30 次模拟模型请求、38 次工具调用。另测中断、拒绝 HTML、拒绝高风险操作、本地和远端编辑冲突 |
| 真实样稿 | 用本地浙江选考化学 9 页 PDF 和 Z20+ 第二次联考微信网页及资源，在临时库额外运行 `tests/flow.cjs`。通过导入、14 张剪贴板图片检查和 HTML、JSON、ZIP 导出。原件、试卷内容和导出物未加入 Git |

主场景通过兼容接口的脚本应答驱动实际浏览器和本地服务。九页 PDF 逐页读取后生成带品牌首尾、前言和考点的试卷稿。交换试题与答案后，仅改前言并逐块比较。一次批量排图加一次单组微调后，整轮撤销与修改前完整文档一致。移除一页并留出题号间断，同时检出缺页和漏号。下载的微信 HTML 内嵌全部图片，不含本机地址。最后手选化学校对、加载品牌检查、查询组件、试改并调用工具撤回，手机预览图片数一致，草稿内容未变化。

## 真实 Magpie 验收

2026-12-19，在隔离数据库中使用 Chrome、Magpie 和 Qoder CN DeepSeek-Flash 完成验收。只向兼容接口提供获准使用的试卷页文和必要稿件信息，不传 PDF 原件或图片。服务启动时未指定默认模型，浏览器发现 268 个候选，按显示名搜索并核对完整 ID 后选用 `qoder-cn/dfmodel`。基础连接和流式工具回执通过。刷新后同一标签页保留服务端模型 ID 和预算，密钥不持久化。

最终一轮使用 2026 年 6 月浙江选考化学排版稿。五轮对话合计 20 次模型请求、26 次工具调用，界面累计 110,907 Token，不含连接探测及排错。9 页导入后，逐题断言第 1–16 题和第 17–20 题归栏。仅替换前言后核对整稿，调序及批量修改两组图版式后整轮撤销。人为移除第 3 页并制造题号断档，工具同时返回 page-missing 与 number-gap，撤销后与原稿一致。微信 HTML 内嵌 14 张图片，含试卷及品牌图形。手机预览与导出图数一致。

本次修复包括批量读取页文、压缩已核验内容、工具参数格式错误最多两次重试，以及基于卷面大题标题校验分栏。仅当同一 PDF 的标题和首题号相符、本轮同时改写了两栏、全部题号连续唯一时才能自动重新分栏。否则提示人工检查。

复跑使用 `npm run check:magpie`，仅针对同版浙江试卷额外设置 `QTH_EXPECT_ZJ=1` 启用严格题号及缺页测试。可选 `QTH_MODEL_SEARCH` 测试按显示名搜索。默认清理临时库，`QTH_KEEP_TEST_DATA=1` 可在本机保留本次验收样稿及导出文件。

## 限制和待验证项

- 上述离线验收未使用真实模型密钥。New API 和自定义直连仅做模拟联调，学科结论仍需人工复核。`npm run check:magpie` 需在 `官网` 目录设置 `QTH_PDF`（试卷 PDF 绝对路径）、`MAGPIE_MODEL` 和 `MAGPIE_URL`，使用只有试题、无答案的浙江选考化学 PDF，会向真实模型发送页文本并可能消耗额度。长卷建议按题型分轮，工具结果有长度上限。扫描件没有可提取文字时需走原有视觉简析并人工核对。
- 蓝奏上传与微信托管需要原有服务配置和人工授权。Agent 生成兼容 HTML，手动复制、上传和官网上架仍由管理员控制。未连接真实网盘、微信后台或生产环境，不能保证客户端粘贴后保留所有图片及字体。
- 撤销与取消针对文档。导入中已暂存的素材不会随撤销立即清理。单轮从侧栏附加一份 PDF，可多轮补录，也可继续使用原有批量导入。
