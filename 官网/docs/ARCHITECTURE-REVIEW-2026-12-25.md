# 钱塘化韵公众号工作台：架构与稳定性审查

日期：2026-12-25
范围：`官网/`、`公众号编辑器/`、工作台技能接口及本地/生产部署约定。
方式：静态代码审查、依赖审计、现有测试、隔离浏览器故障复现；另由独立审查线复核后端、前端与发文工作流。
边界：未主动读取凭据文件；审查部署文档时发现一处明文口令，本文不复述。未操作真实公众号草稿，未上传蓝奏云，未修改线上服务，未改业务代码。

## 1. 结论

当前项目不是“缺少测试的单体脚本”，而是已经具备较完整的文档命令、权限、资料库、AI Agent、渲染导出和外部适配能力的**模块化单体雏形**。现有单元测试覆盖面较大，认证、CSRF、路径白名单、资料作用域、乐观锁和事务式编辑都有明确实现。

当前主要矛盾也不是单纯的文件过大，而是：

1. **源码基线分裂**：一个干净的历史仓库与当前无提交副本并存，后续变更无法可靠审查和回滚。
2. **交付正确性有实测缺陷**：多下载项恢复丢数据、公网资源模式与 ZIP 冲突、重复内嵌图片触发微信上传问题。
3. **桥不是可靠任务系统**：多标签页会争抢 SSE，调用没有调用方幂等键和持久回执，超时后不能安全重试。
4. **浏览器发布门禁失效**：180 项单元测试全绿，但浏览器脚本拆跑后为 7 过 6 失败；同时存在不可达功能、文档漂移和测试漂移。
5. **运维闭环不足**：无明文数据库迁移版本、结构化请求日志、健康/就绪检查、优雅停机、自动恢复演练和安全的媒体回收机制。

建议采用“**模块化单体 + 独立外部适配器 + Tabbit 微信侧执行器**”，不建议现在拆微服务，也不建议把微信公众号 UI 自动化直接堆进 `server.js`。

## 2. 实测基线

| 检查 | 结果 | 解释 |
|---|---:|---|
| `npm test` | 180/180 通过 | 仅代表现有 Node 断言通过；运行时出现无 `HEAD` 的 Git 警告 |
| `npm run check:browser` | 失败 | 首个 `flow.cjs` 等待旧 `#share`，后续脚本被短路 |
| 浏览器脚本拆分执行 | 7 通过、6 失败 | 失败包括旧定位器和不可达入口，不能视为有效发布门禁 |
| `npm audit --omit=dev` | 1 个 high | `pdfjs-dist` 落在 GHSA-hq66-cqwq-w95j 受影响范围 |
| 重复 Logo 探针 | 已复现 | 两个 `data:` URL 长度均为 34,242，字符串完全相同 |
| 多链接恢复探针 | 已复现 | 恢复后 `links` 字段消失，仅保留旧式主链接 |
| 公网资源 + ZIP 探针 | 已复现 | 9 张页面图变远程 URL，ZIP 抛出“无效的 data URI” |
| 双标签页桥探针 | 已复现 | 约 6 秒内出现 5 个不同 `connectedAt`，确认连接抢占 |
| 多链接 HTTP 预检探针 | 已复现 | `doc.links` 中 HTTP URL 未产生链接协议警告 |
| 局部重排探针 | 已复现 | 只选 A 的移动，结果从 A B C D 变为 B A D C，C/D 也被移动 |
| 等价清空权限探针 | 已复现 | `update_block` 为 high；另两个富文本写入口均为 low |
| 资料 PATCH 探针 | 已复现 | 无绑定 GET 为 403，无绑定 PATCH 为 200 且改名成功 |

通过的 7 个浏览器脚本：`interactions`、`backup`、`recovery`、`agent`、`agent-safety`、`model-picker`、`agent-p3-vision`。
失败的 6 个：`flow`、`wizard`、`partial`、`checks`、`agent-p1`、`agent-p2`。失败发生在业务断言之前，不能把这些功能判为通过。

## 3. 当前真实架构

```text
Hermes / qth_api.py / 其他已登录客户端
                  │ HTTP /api/bridge/call
                  ▼
server.js：路由、认证、CSRF、SQLite、媒体、官网上架、桥、外部服务入口
  ├── services.js ─────── Magpie / New API / 蓝奏 / 微信图片上传
  ├── pi-gateway.js ───── Agent 模型流
  ├── materials-service.js
  ├── trace-store.js / trace-critic.js
  ├── studio.sqlite ───── drafts / papers / audit / threads / materials
  └── files/ ──────────── 内容寻址 PDF 与图片
                  │ SSE job / HTTP result
                  ▼
admin/index.html
  ├── 8 个 legacy 经典脚本：全局工具、模型、品牌资源、渲染器
  ├── app.js：文档、选择、撤销、保存、渲染、材料和弹窗的中心状态
  ├── commands / registry / richtext / preflight / delivery
  ├── agent / tools / permissions / context / materials
  └── bridge.js：页面内工具执行器

独立进程：lanzou-adapter.js → 蓝奏网页接口与七牛上传
同服务公开面：website/ 与 /api/papers、/download/*
微信后台：仍由 Tabbit 操作，不在当前 Node 服务内
```

### 值得保留的设计

- `server.js:23-30` 使用 SQLite WAL；`server.js:343-355` 以 `rev` 做乐观锁。
- `admin/app.js:89-149` 有统一编辑入口、自动保存循环和冲突副本策略。
- `admin/commands.js` 与 `admin/registry.js` 已形成命令事务和组件属性校验基础。
- `admin/permissions.js` 用执行网关而不是仅靠提示词约束 Agent。
- `server.js:87-108` 有安全响应头、Host/Origin/X-Studio 检查、限流和安全 Cookie 属性。
- `materials-service.js:99-105` 有资料作用域隔离；文件键和魔数白名单较清晰。
- `admin/import.js:23`、`admin/materials.js:40-47,261-268` 都关闭了 PDF.js eval。
- 预览与导出共享 legacy 渲染器，避免两套版式长期分叉。

## 4. 分级问题清单

### P0：先处理暴露面

#### SEC-01：部署文档含明文管理员口令

证据：`官网/部署记录.md:79`。本文不复述该值。
风险：文档进入聊天、备份或首次 Git 提交后会扩大暴露面；若仍是线上口令，等同于管理入口凭据泄露。

策略：

1. 按已泄露处理，轮换线上管理员口令；不要只在文档里改字。
2. 部署记录只写“口令位于哪个 600 权限文件”，不写值。
3. 首次建立 Git 基线前加入脱敏检查；无需把业务数据目录纳入仓库。
4. 检查旧备份和部署包是否也含该文档，按实际分发范围处理。

本轮未轮换凭据、未重启服务。

### P1：会造成数据损失、错误交付或不可恢复操作

#### REL-01：当前源码没有可用 Git 基线，且存在第二个历史工作树

当前钱塘化韵根仓库无提交，文件全部未跟踪。与此同时，`qiantang-studio-neon` 是带多个分支的历史仓库，当前 HEAD 为 `1466403`；`官网/部署记录.md:76-80` 也记录了它曾是部署来源。当前副本自身无法证明后续修改对应哪个提交，必须与原仓库相关分支逐项对账。

风险：无法可靠生成差异、定位回归、验证部署版本或回滚；`git add -A` 还可能把无关文档、输出和凭据说明一起提交。

策略：先指定唯一源码真相。优先保留原仓库历史，把当前副本的后续差异逐项移入并提交；不要直接丢弃历史后在副本里制造孤立的首提交。建立基线前只做白名单暂存，不做全目录提交。

#### DATA-01：多下载项 JSON 备份恢复会丢第二条及以后记录

证据：

- `admin/delivery.js:112-150` 备份基于完整 `doc`，会包含 `links`。
- `admin/import.js:222-230` 恢复时只构造 `link/code`，没有恢复 `input.links`。
- `tests/backup.cjs:8,19-23` 只覆盖旧式单链接。

实测：两条下载项恢复后 `links === undefined`，只保留主链接。

修复：定义版本化备份包络和独立迁移器，显式恢复并校验 `links`，再同步第一条镜像；增加两条以上下载项的“备份→恢复→渲染→再备份”往返测试。

#### DEL-01：公网资源模式与 ZIP/微信交付模型冲突

证据：

- `admin/delivery.js:26-38` 自动采用公网源或 `publicAssetBase`。
- `admin/delivery.js:55-65` 对本地媒体改为公网 URL。
- `admin/delivery.js:78-99` ZIP 对所有图片无条件执行 `dataURLToBlob`。
- `admin/delivery.js:101-110` 微信图床路径同样最终执行 `dataURLToBlob`；legacy `rasterize()` 对远程 URL 原样返回（`公众号编辑器/js/10-brand.js:64-71`），所以也不能化解该冲突。
- `admin/delivery.js:57-59` 公网图片加载失败被忽略，仍可能写入 `ok:true`。
- `server.js:135,171` 表明 `/media` 位于管理员鉴权之后。

实测：配置公网资源域名后，9 张试卷页图成为远程 URL，ZIP 抛出“无效的 data URI”。
静态推导：在公网 HTTPS 源上，`publicBaseOf` 会自动走同一分支；微信抓取这些 `/media` URL 时也不应假定带管理员会话。此生产分支未做线上实测。

修复：把资源策略显式拆成 `inline`、`public`、`wechat-hosted` 三种产物，不再混用一个 `output.html`：

- `inline`：全部内嵌，供剪贴板和 ZIP；ZIP 只消费这种产物。
- `public`：仅指向真正无需登录、长期可读的公开资源，并做匿名访问检查。
- `wechat-hosted`：只使用微信返回的 URL。

每种产物有独立 manifest 和预检，禁止把管理员私有 URL 写入交付 HTML。

#### DEL-02：导出器确定性地生成重复内嵌图片字节

证据：

- 页眉 Logo：`公众号编辑器/js/30-render.js:198-216`。
- 页脚同一 Logo：`公众号编辑器/js/30-render.js:455-460`。
- `admin/delivery.js:47-67` 按不同渲染键分别内嵌，没有做跨出现次数的字节去重/重编码。

实测：页眉和页脚 Logo 的完整 `data:` 字符串相同。这正是 `wechat-mp-publish v1.0.0` 中需要手工 canvas 重编码的前置原因。

修复：在导出产物层增加“出现次数级”图片规范化，而不是只在素材层去重。检测所有内嵌图片 payload 哈希；重复出现需生成像素不变但字节不同的编码，并验证所有出现次数。不要把修复继续留在公众号后台操作手册里。

#### BRIDGE-01：多标签页会持续争抢唯一桥连接

证据：

- `server.js:152-160` 新 SSE 会直接结束旧客户端，只保留一个 `bridge.client`。
- `admin/bridge.js:37-54` 每个页面都自动重连并定时 announce。
- `server.js:226-233` announce 没有连接 ID，不能验证上报者是否当前连接。

实测：两个桥标签页在约 6 秒内形成 5 个连接代次。
风险：调用不稳定，状态中的草稿身份可能和实际执行页面不一致。

修复：每个页面生成持久 `workerId/connectionId`；服务端按 worker 注册，announce 和 result 必须绑定连接代次。调用按 `draftId + workerId` 路由，或明确选中唯一 worker；其他页面只读待命，不进行重连抢占。

#### BRIDGE-02：桥调用无调用方幂等键、持久回执和超时后对账

证据：`server.js:247-259` 只在服务端生成内部 ID，等待者存内存，超时即删除；`admin/bridge.js:28-35` 回执发送失败被静默忽略。文档只描述同步成功/失败，没有按 ID 查询接口（`docs/AGENT-BRIDGE.md:52-63`）。

风险：网络超时不代表工具未执行。调用方若重试，可能重复改稿；若不重试，又可能漏掉已执行结果。该问题不能直接照搬到蓝奏上传或公众号保存。

修复：调用方提供 `requestId`；同一 `requestId` 返回同一结果。变更任务持久化状态、草稿 rev、开始/结束时间和脱敏错误；提供回执查询。超时语义改成“结果未知，可对账”，而不是简单当失败重跑。

#### QA-01：浏览器总门禁失效，且部分功能不可达

证据：

- 旧选择器：`tests/flow.cjs:22-26`、`tests/checks.cjs:79-83`。
- 一键成稿文档仍在：`README.md:12-14`，实现仍在 `admin/wizard.js`，但现行 UI 没有可见 `wizard` 触发器。
- `removePdf` 位于 `admin/view.js:52-62` 的旧流程面板；部署记录说明右栏流程已移除（`官网/部署记录.md:78`）。
- Agent 模式处理仍在 `admin/agent.js:1129-1134,1402-1404`，但没有找到可见菜单触发器。
- 浏览器测试依赖来自用户主目录的 `/Users/texas/node_modules/playwright`，项目 `package.json` 未声明它。

策略：逐个做产品决策——恢复入口并修测试，或删除不可达实现、文档和测试。不能把失败脚本只改成“等待新选择器”就结束。将 Playwright 固定为开发依赖或明确隔离的测试工具链，并提供一个会运行全部脚本的统一门禁。

#### NET-01：网盘上传可跨草稿写入，保存失败仍可能提示成功

证据：`admin/netdisk.js:244-258` 对完成时的最新 `api.doc` 执行修改；`admin/netdisk.js:264-289` 上传未绑定启动 draft/version/signal；`persist()` 捕获保存异常但不重新抛出，随后仍执行“上传成功”提示。

可达路径：在 A 开始上传，关闭弹窗并切到 B，A 的返回结果可被追加到 B。该路径已由代码调用关系确认，本轮未做真实蓝奏上传复现。

修复：操作启动时固定 `{draftId, version, signal}`；完成时先检查当前草稿，再通过带 expected version 的事务写回原草稿。保存失败必须向上传播，UI 只能区分“远端已上传、草稿未保存”和“已完整保存”，不能统称成功。

#### ASYNC-01：超时/断连不等于取消，响应失败后仍可继续产生副作用

证据：`server.js:273-315` 与 `services.js:5-29` 没有把客户端断连传入旧 AI/蓝奏/微信路径；工作台 150 秒超时可能短于适配服务多文件串行上传和入库轮询（`lanzou-adapter.js:169-185,230-238,269-281`）。桥超时只删除 waiter，而页面使用新的不可外部取消 AbortController（`server.js:252-258`、`admin/bridge.js:82-87`）。

修复：统一传递取消信号，提交前再次检查取消；长批次改为 `202 + jobId + 状态查询`。客户端 504 后先对账，不得把超时自动等同于未执行。

#### STATE-01：冲突副本的 Agent 绑定顺序错误，rev=0 冲突不另存

证据：`admin/app.js:132-136` 先 `agent.reset()` 后更换草稿 ID，而 reset 默认读取旧 `api.id`（`admin/agent.js:355-370`）；正常切稿则显式调用 `onDraftChange(key)`（`admin/app.js:150-157`）。前端只有 `rev` 为真才自动另存，尚未首次保存的同 ID 窗口在 rev=0 冲突时可能持续失败。

修复：由 DocumentStore 的单一 `conflictFork()` 同时生成新 ID、迁移正文、重置 Agent 和资料上下文；覆盖 rev=0 与 rev>0 两类冲突。

#### TX-01：官网上架/下架与审计不是同一事务

证据：`server.js:357-364` 先改 `papers`，再插 `audit`。第二步失败时客户端可收到 500，但公开状态已经改变。

修复：事务内重读草稿和 rev，写公开快照与审计后一次提交；增加审计写入失败的回滚测试。

### P2：正确性、运维和演进能力需要补齐

#### SEC-02：PDF.js 高危依赖需要升级，当前缓解要固化为测试

当前版本 `5.6.205` 受影响；三个 `getDocument` 调用均设置 `isEvalSupported:false`，属于有效缓解，但不能替代升级。
策略：评估升级到修复版本，跑 PDF 导入、资料预览、扫描件、中文字体和浏览器全套回归；用包装函数统一创建 PDF 文档，禁止新调用点绕过安全配置。

#### MERGE-01：局部采纳会带入未勾选的重排

证据：`admin/commands.js:798-853` 只要选中一个 moved 项，就按 staged 的全量顺序重建公共块。
主分支 Node 实测：base 为 A B C D、staged 为 B A D C，只选 A，结果仍为 B A D C。

修复：把重排表示为可独立应用的相对位置约束，或使用三向合并；未选块必须保持原相对顺序。增加两个以上独立交换的局部采纳/撤销测试。

#### AUTH-01：资料 PATCH 的源作用域校验使用目标行自身作缺省凭据

证据：`materials-service.js:480-504` 在未传绑定时回退到 `row.draft_id/thread_id`，而 GET/DELETE 要求显式绑定。
主分支内存 SQLite 实测：无绑定 GET 为 403，PATCH 为 200 且改名成功。单管理员模型下这不是普通用户提权，但破坏了模块声明的资料作用域边界。

修复：非 public 资料必须显式提供匹配 binding，禁止回退到目标行；补 PATCH 负例和跨作用域移动测试。

#### RISK-01：等价清空操作在不同写入口的风险等级不一致

证据：`admin/permissions.js:82-109` 只对 `update_block` 计算正文缩水；`admin/permissions.js:161-184` 据此决定是否需要中途确认。
主分支 Node 实测：清空同一长正文时，`update_block` 为 high，`edit_text_range` 和 `set_rich_runs` 均为 low。

修复：权限判断基于“命令解析后的字段级前后差异”，而不是命令名称；所有写入口共享同一风险分类和字段 schema。

#### STATE-02：Agent 会话没有乐观锁，旧快照可覆盖新快照

证据：`server.js:326-340` 直接 `INSERT OR REPLACE`，`admin/agent-store.js:297-304` 不传 rev；`admin/agent.js:264-281` 的定时保存与 flush 可重叠且失败被吞掉。

修复：threads 增加 rev 和条件更新，客户端按 thread 串行写并处理 409；保存错误进入可见、可恢复状态。

#### CMD-01：富文本默认字段与字段约束不一致

证据：`admin/commands.js:11` 把 quote 默认字段写成 `text`，实际模型是 `body`（`公众号编辑器/js/20-model.js:128-136`），工具说明也同样写错（`admin/tools.js:72`）。另外 registry 的 h1 600 字限制与 `set_rich_runs` 的全局 20,000 字路径不一致。

修复：从组件 schema 推导默认富文本字段，所有写入口最终调用同一字段级校验；为 quote、h1 601 字和 set_rich_runs 补等价性测试。

#### ASYNC-02：补页、上架状态和打开发布窗后的导出未统一绑定启动快照

证据：补页从旧文档克隆（`admin/import.js:91-115`），完成时 `api.adoptImport(next)` 未传启动版本（`admin/dialogs.js:321-325`），默认 expected 又取完成时版本（`admin/app.js:213`）。上架 await 后用当前 `api.rev` 更新 live（`admin/dialogs.js:391-395`），发布窗持续复用首次生成的 `out`。

修复：所有异步操作携带启动 draft/version/rev；导出物随 rev 变化失效；上架 UI 使用服务端实际返回的 rev，而不是完成时全局状态。

#### RES-01：只有单请求大小限制，缺少全局资源预算和原子文件写入

证据：媒体和蓝奏批次可分别完整缓冲 80/110 MiB（`server.js:264-315`），无全局并发/在途字节/磁盘/付费上游预算；文件直接写最终 hash 路径（`server.js:269-270`、`materials-service.js:285-289`），中断后可留下被误认为完整的半文件。

修复：按路由设置并发与在途字节上限、磁盘和付费调用预算；大文件改临时文件/流式处理，校验后原子 rename；资料列表改摘要列和分页，搜索逐步迁移 FTS5。

#### VAL-01：多下载项预检没有逐项执行链接协议校验

证据：`admin/preflight.js:21-27,42-44` 允许 `http:`；`admin/preflight.js:146-177` 的协议与口令详细检查只针对旧 `doc.link/code`。
实测：唯一 `doc.links` 项为 HTTP 时，没有 `link-protocol` 警告。
修复：规范化后的每一条链接都执行相同规则，并校验主链接镜像与下载卡渲染源一致。

#### COVER-01：封面账本在“领图”时记为已用，且写入非原子

证据：`qth_cover.py` 的 `next_bing/next_wiki` 在下载后直接追加 `used`；`save_ledger` 直接覆盖文件。
风险：发文失败也会消耗封面；并发领取可能重复或写坏账本；部分下载文件可能被下次当成完整文件复用。

策略：采用 `reserved → attached → verified` 状态，绑定发文 job 和最终 appmsgid；只有重载验证成功才记为 used。账本写入采用临时文件 + 原子替换，下载同样处理，并记录许可、署名和文件哈希。

#### OPS-01：缺少版本化迁移、优雅停机和可观测性

证据：`server.js:23-30` 直接建表但无 `user_version`/迁移表；`server.js:368` 统一返回通用 500 且没有服务端错误日志；没有主服务健康/就绪和 SIGTERM 关闭流程。

策略：增加显式迁移、请求 ID、脱敏结构化日志、健康/就绪检查、连接排空和数据库关闭。备份策略必须包含恢复演练，而不只是“停服复制目录”。

#### OPS-02：外部上传缺少统一的并发、响应大小与部分成功对账

`services.js:5-41` 和 `lanzou-adapter.js:98-123` 存在多套超时/JSON 读取实现；批量上传会先逐个上传再建分享（`lanzou-adapter.js:260-284`）。中途失败可能留下已上传文件，调用方没有阶段回执。

策略：统一上游客户端的响应上限、错误码、日志脱敏和并发限制；批量任务保存每项 `fileId` 和分享结果，重试先对账，不盲目重传。清理孤儿文件必须是独立、可审阅动作。

#### ARCH-01：legacy 全局依赖使核心模型和导出无法独立运行

证据：`admin/index.html:14-15` 先加载全局脚本；`admin/registry.js:17-22` 从全局读取组件定义；`admin/delivery.js:40-70` 依赖全局渲染、字体和图像函数。`docs/AGENT-BRIDGE.md:31-38` 因此要求浏览器页面作为执行引擎。

策略：不是一次性重写，而是先定义接口：文档 schema/迁移、命令事务、渲染引擎、资源读取器、导出器。用适配器包住 legacy 全局，新增代码只依赖接口；待测试证明等价后再逐项替换实现。

#### SEC-03：恶意/损坏的服务端草稿存在条件性 DOM 属性注入缺口

证据：`admin/view.js:42,49-50` 将块 ID 直接拼入 HTML 属性，`admin/app.js:71` 通过 `innerHTML` 挂载；服务端保存只浅检 blocks 和标题（`server.js:353-354`）。正常 JSON 恢复会重建块和图页 ID（`admin/import.js:249-263`），因此这不是“任意备份文件即可 XSS”的结论。

修复：所有属性值统一转义，加载和服务端保存都执行完整文档 schema 校验；直接 PUT 的恶意 ID 也应作为不可信输入处理。

### P3：输入错误与生命周期清理

| 问题 | 证据与修复方向 |
|---|---|
| 旧 AI/蓝奏 JSON 解析和非法 provider 的错误映射不准确 | `services.js:44-59,92-113`；非法输入应稳定返回 400，而不是落入通用 500 |
| 非法 URI 编码文件名可变成 500 | `materials-service.js:280-284`；捕获 decode 错误并返回 400 |
| 资料 size/pageCount 约束不一致 | `materials-service.js:342-352,496-503`；size 以服务端 stat 为准，pageCount 拒绝负数 |
| trace 覆盖可能遗留陈旧 review | `trace-store.js:20-23`；同一 runId 不再是完成态时删除或重建旧 review |

## 5. 目标模块边界

建议保持单仓、单 Node 服务，先形成以下边界：

| 模块 | 责任 | 不应负责 |
|---|---|---|
| `document` | schema、迁移、命令、diff、校验、rev | 网络、DOM、外部上传 |
| `render-engine` | 组件定义、预览与导出渲染 | 草稿持久化、剪贴板 |
| `import` | PDF/图片/Office/JSON/微信网页导入 | 公众号保存、官网上架 |
| `delivery` | 不可变导出产物、资源策略、manifest、ZIP/备份 | 微信群发、官网上架 |
| `wechat-draft` | 草稿任务状态、回执、验证规则 | 公众号密码/Cookie 持久化 |
| `integrations` | Magpie、蓝奏、微信图床等 provider | 直接修改 DOM |
| `agent` | 可选 AI 编排和权限 | 成为核心保存/导出的唯一实现 |
| `platform` | auth、DB、storage、router、日志、健康检查 | 具体文章内容规则 |
| `website-publication` | 官网上架快照和撤回 | 公众号草稿任务 |

依赖方向保持：`features → core document/render interfaces ← legacy adapter`；平台服务通过依赖注入进入功能模块，不再让功能模块自行读取全局环境、全局 DOM 和单例数据库。

## 6. 推荐改造顺序

### 阶段 0：安全和可回滚

- 轮换文档中暴露的管理口令并脱敏。
- 合并双工作树，保留原 Git 历史，确认当前部署对应哪个提交。
- 对真实数据做停服备份并记录恢复方法。

### 阶段 1：锁住现有行为

- 修复/重建 6 个浏览器失败脚本，统一测试依赖。
- 为 DATA-01、DEL-01、DEL-02、BRIDGE-01、VAL-01、MERGE-01、AUTH-01、RISK-01、STATE-01/02 添加回归测试。
- 修复网盘跨草稿提交和保存异常吞没；为补页、上传、上架统一异步提交上下文。
- 让官网上架快照与审计同事务，并让 Agent 会话使用 rev。
- 决定一键成稿、PDF 移除、Agent 模式入口是恢复还是退役。
- 升级 PDF.js 并验证现有 `isEvalSupported:false` 防护不回归。

### 阶段 2：先修交付垂直链路

- 引入版本化备份 schema 与迁移。
- 分离 inline/public/wechat-hosted 产物。
- 导出 manifest 固定草稿 ID、rev、内容哈希、元数据、图片出现次数和下载项。
- 完成备份往返、ZIP、重复图片和公网资源匿名访问测试。

### 阶段 3：把桥变成可恢复执行层

- worker/connection 身份、按草稿路由、多标签页测试。
- 调用方 requestId、持久回执、未知结果对账。
- 对变更工具重新接入权限策略，不默认以 `preAuthorized` 跳过所有风险提示。

### 阶段 4：渐进模块化

- 先抽纯文档和备份/导出函数，再抽保存仓库和服务端路由。
- 用渲染引擎接口包住 legacy，新增功能不得新增隐式全局。
- AI Agent 改为可选加载；核心编辑、导出和微信草稿任务不依赖 Agent 可用。

### 阶段 5：运维闭环

- 迁移、日志、健康检查、优雅停机、备份恢复演练。
- 媒体引用清单和 dry-run GC；先出报告，再人工批准删除。

## 7. 完成判据

- 任一部署都能对应唯一 Git commit；线上与本地哈希可核对。
- 浏览器门禁完整运行并全绿，不再由首个旧选择器短路。
- 多下载项备份往返无字段丢失。
- 上传、补页和 Agent 任务不能跨草稿提交；保存失败不得显示完整成功。
- 局部采纳只应用勾选项，等价写命令具有一致权限判断和字段约束。
- 非公共资料 PATCH 无正确 binding 时必须拒绝；上架状态与审计原子提交。
- inline 导出和 ZIP 不出现远程私有媒体；public 产物可匿名读取。
- 所有重复内嵌图片出现次数都有确定、可测试的处理。
- 两个以上工作台标签页不会争抢桥；同一 requestId 不会重复执行。
- 公众号任务任何中断都能回答“执行到哪一步、远端 ID 是什么、下一步该对账还是重试”。
- 未获得明确授权时，系统不存在官网上架、公众号保存/删除或群发动作。
