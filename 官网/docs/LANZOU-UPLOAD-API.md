# 蓝奏云上传 / 资料下载改造规格（前端交给 coding agent 的接口与需求）

## 背景

工作台（`官网/admin/`）的「资料下载」目前很简陋：打开 `admin/dialogs.js` 的 `links()` 弹窗，只有一条 `doc.link` + `doc.code`；弹窗底部一排小文字按钮「上传并生成分享链接 · xxx.pdf」，一次只能点一个 PDF，点完整个弹窗内容被换成一条链接；没有多选、没有状态、不能传 docx/zip 等其它文件、不能把多个链接存下来。

后端（`server.js` / `services.js` / `lanzou-adapter.js`）已经升级好，支持多文件、任意文件类型、合并/分开分享、随机提取码。**本次只改前端（`官网/admin/` 下的文件），后端文件不要动**（`server.js`、`services.js`、`lanzou-adapter.js`、`multipart.js`、`tests/lanzou-*.test.js`、本文件、`README.md`、`部署记录.md`）。

## 产品要求（来自用户）

1. **什么文件都能传**：草稿里的 PDF 原件（`doc.pdfs`）和用户从本机临时选的任意文件（docx / zip / 图片 / 其它，不限类型）。
2. **打包方式自己选**：每次上传可选「合并成一个分享」（所选文件进同一个蓝奏分享，最多 5 个文件）或「每个文件单独一个分享」（每个文件各自一条链接）。
3. **提取码随机**：默认随机 4 位（后端 `code:"auto"`）；输入框里也可以填固定 4 位码或选择不需要（`code:"none"`），但默认必须是随机。
4. **有效期**：默认永久（`term:0`），可选 7 天 / 30 天。
5. **重新构思新界面**：保障稳定性、易用性、美观现代性。不要再是一排小文字按钮。

## 后端 API（已实现，有测试）

### 1) 批量上传：`POST /api/lanzou/batch`

- 需要登录 cookie + 现有 CSRF 头：`X-Studio: 1`，且 `Origin` 同源。
- 请求体：`multipart/form-data`
  - 字段 `payload`（JSON 字符串）：
    ```json
    {
      "mode": "combine",           // "combine" | "separate"，必填
      "code": "auto",              // "auto"（默认，随机 4 位）| "none" | 4 位字母数字固定码
      "term": 0,                   // 0 永久（默认）| 7 | 30（后端允许 0..365 整数）
      "name": "镇海最后一卷 试题",  // 可选，仅 combine 时用作这条链接的显示名；缺省由后端拼
      "items": [                   // 1..20 项；combine 最多 5 项
        { "name": "镇海最后一卷.pdf", "key": "a1b2…（64 位 hex）.pdf" }, // 草稿原件：doc.pdfs 里的 {key,name}
        { "name": "镇海最后一卷.docx" }                                 // 本机临时文件：不带 key
      ]
    }
    ```
  - 文件部分：字段名都叫 `file`，按 `items` 中**不带 `key` 的项**的先后顺序一一对应（`filename` 为文件名，浏览器 `FormData` 里直接 `form.append('file', fileObject)` / `new Blob` 即可）。带 `key` 的原件由服务端从 `data/files/` 读取，不用重复上传。
- 成功响应 `200`：
  ```json
  {
    "links": [
      {
        "name": "镇海最后一卷 试题",
        "url": "https://www.ilanzou.com/s/xxxx",
        "code": "ab12",          // 可为 ""（无提取码）
        "term": 0,
        "files": [
          { "name": "镇海最后一卷.pdf", "size": 2410000, "fileId": "435…" },
          { "name": "镇海最后一卷.docx", "size": 2900000, "fileId": "435…" }
        ]
      }
    ]
  }
  ```
  - `combine`：`links.length === 1`，`files` 是全部文件。
  - `separate`：`links.length === 文件数`，每条 `files` 一个文件，`name` 默认是该文件名；随机模式下每条链接的提取码各自随机，可能不同。
- 错误响应：`{"error":"中文提示"}`，HTTP 状态：
  - `400` 参数/校验错误（例如 `请选择打包方式`、`合并分享最多放 5 个文件，请少选一些或改为每个文件单独分享`、`原件不存在：xxx`、`缺少文件内容：xxx`）
  - `413` 单文件超过蓝奏免费账号上限 20MB（例如 `文件超出蓝奏云单文件上限 20MB：xxx.pdf`）
  - `502` 蓝奏云服务异常/超时（例如 `蓝奏云登录已失效…`、`蓝奏云上传超时或服务不可用`）
  - 把 `error` 原文展示给用户，不要吞掉。
- 限制：单文件 ≤ 20MB；一次请求 ≤ 20 个文件、总大小 ≤ 110MB；`combine` ≤ 5 个文件。前端应在发请求前就提示/拦截。

### 2) 旧单文件接口（保留兼容，不要用于新界面）

`POST /api/lanzou`（JSON `{key, name}`）→ `{url, code}`。只支持 `doc.pdfs` 里的 PDF，一次一个，结果只有 `{url, code}`。`admin/wizard.js` 目前用它；新代码请改用 `/api/lanzou/batch`（`mode:"separate"` 或 `"combine"`）。

### 3) 状态与发布

- `GET /api/state` 的 `lanzou: true` 表示蓝奏上传已配置（决定上传入口是否显示）。
- 草稿保存走现有 `PUT /api/draft/:id {rev, doc}`，任意 `doc` JSON 都存得下。
- 上架快照（`POST /api/publish/:id`）已支持 `doc.links`：快照里会多出 `links: [{name,url,code}]`（只取 https 链接），`url/code` 仍为第一条；`GET /api/papers` 会原样带出 `links`。所以草稿里请把 `doc.links` 维护好。

## 数据模型（草稿 `doc`）

新增 `doc.links`：下载项列表，每条对应下载卡里一项：

```js
doc.links = [
  {
    id: 'lnk-xxxx',            // 唯一字符串
    name: '试题 + 答案',        // 下载卡显示名，可编辑
    url: 'https://www.ilanzou.com/s/xxxx',
    code: 'ab12',              // 提取码，可为 ''
    term: 0,                   // 0/7/30
    files: [{ name: '试题.pdf', size: 123456, fileId: '435…' }],
    createdAt: 1700000000000
  }
]
```

兼容规则（必须遵守）：
- `doc.link` / `doc.code` 继续保留，并始终镜像 `doc.links[0]` 的 `url`/`code`（无链接时为空字符串）。旧稿只有 `doc.link`/`doc.code` → 读取时视为只有一条 `{name: doc.meta.title || '资料', url: doc.link, code: doc.code}` 的下载项。
- 手动粘贴整段分享文本/链接的入口保留：添加/编辑某一条链接（按 `parseLink()` 解析出 link/code，`model.js` 已有）。
- 下载卡渲染：`admin/model.js` 的 `assemble()` 里 `b.role === 'download'` 目前只把 `doc.link` 生成一条 item；要改成按 `doc.links` 生成 `items`（`items.length === 0` 时不输出该块）。旧渲染器（`公众号编辑器/js/30-render.js` 的 `RENDERERS.downloads`）本来就支持多条 `items`，每条 `{...newDownloadItem(), name, url, code, format}`（`newDownloadItem` 定义在 `公众号编辑器/js/20-model.js`，浏览器全局）。旧式 `downloads` 块（无 `role`）的 `oldDownloads` 逻辑不要动。
- 发布前检查 `admin/preflight.js` 里「缺链接」相关判断要考虑 `doc.links`（有任意有效 https 链接即不算缺链接）；不要破坏现有 `tests/preflight.test.js`。

## 需要改的前端交互（建议方案，可自行优化视觉与细节）

入口保持不变：「资料下载」流程步骤（`view.js` 的 `workflow` 第 3 步按钮 / 画布上 downloads 空块占位）点击后打开新面板（`dialogs.js` 里的 `links()` 重写成新的上传/下载管理面板；建议做成较宽的弹窗或右侧抽屉，可滚动、移动端可用）。

面板要包含：

1. **待上传文件区**
   - 自动列出本稿 `doc.pdfs`（PDF 原件）：每行 checkbox、文件名、大小、状态徽标（未上传 / 上传中 / 已上传 / 失败）。
     - 原件大小可从 `GET /media/<key>` HEAD/GET 或在 `doc.pdfs` 里无 size —— 可以用 `fetch('/media/'+key, {method:'HEAD'})` 或保存上次上传返回的 `files[].size`；拿不到就显示 `—`，不要卡住界面。
   - 「＋ 添加本机文件…」按钮（`<input type=file multiple>`，**不设 accept 限制**），选中的本机文件加入列表（只存在浏览器内存，随上传发给后端），可移除。
   - 已上传/已有 `doc.links` 的条目在下方「已生成的下载项」区显示：名称（可编辑）、链接、提取码、二维码（可用全局 `QRGen`/现有 `makeQRDataURL` 方式）、「复制链接」「复制提取码」「复制分享文本」「删除该项」。
   - 全选/反选；默认勾选未上传的文件。
2. **上传设置区**
   - 打包方式：两个清晰可点的选项卡片/分段控件——「合并成一个分享（最多 5 个文件）」/「每个文件单独一个分享」，**每次可选**（记住上次选择到 localStorage 即可）。
   - 提取码：默认「随机 4 位」；旁边可切到「不要提取码」或输入固定 4 位（只允许字母数字）。默认随机。
   - 有效期：永久 / 7 天 / 30 天，默认永久。
   - 合并时的链接名称输入框（默认取所选文件名去扩展名拼「 + 」，可改）。
   - 主按钮「上传所选（n）」：禁用条件 = 没勾选文件 / 正在上传 / 合并超过 5 个文件（给出原因提示）。
3. **上传过程与结果**
   - 顺序只发一个 `/api/lanzou/batch`（后端会逐个传）；上传期间显示进度状态（例如「正在上传并生成分享链接…」+ 已用时间；文件逐行显示状态即可）。**防重复提交**；失败时保留已选状态，展示后端 `error` 原文，可重试。
   - 成功后把返回的 `links` 追加进 `doc.links`（去重/ ids 用 `uid()`），同步 `doc.link=links[0].url`、`doc.code=links[0].code`，用现有 `api.mutate(...)` 保存草稿；关掉上传区、刷新已生成列表并 toast 成功。
   - 任何保存/放弃都要保证 `doc.link`/`doc.code` 与 `doc.links[0]` 一致。
4. **稳定性**
   - 所有网络请求 `try/catch`，错误信息用页面里已有的错误展示方式（`error(e)` / toast）；不出现未捕获 Promise。
   - 不破坏现有编辑、快捷键、右键菜单、导出、发布检查、AI 助手；`npm test` 179 项以上必须全过。
   - 新代码放 `admin/` 新文件（如 `admin/netdisk.js` + CSS 追加到 `admin/style.css`，或单独 `admin/netdisk.css` 并在 `admin/index.html` 引入）；沿用现有模块风格（原生 ES module、无框架、无构建步骤、无外部 CDN）。
5. **美观现代**
   - 跟随现有工作台视觉（看 `admin/style.css` 里的 CSS 变量/字体/圆角/主色——青绿色系、中文衬线标题等），做干净现代的卡片式文件列表、清晰的状态色、好的空状态与加载态、响应式（窄屏堆叠）。

## 其它相关文件

- `admin/dialogs.js`：`links(api, initial)` 现有实现（含 `parseLink`、`makeQRDataURL`、`busy`、`modal`、`on`、`closeDialog` 等上下文函数，注意这些是 dialogs.js 内部函数，重写时保持同样用法）。`oldDownloads` 是旧版 downloads 块编辑，不要动。
- `admin/view.js`：`workflow()` 第 3 步「资料下载」按钮；`body()` 里 downloads 块占位按钮。
- `admin/model.js`：`assemble()`（下载卡生成）、`parseLink()`、`fresh()`。
- `admin/wizard.js`：「一键成稿」的蓝奏勾选逻辑（目前只允许单份 PDF）。多份 PDF 时可逐个调用 `/api/lanzou/batch`（`mode:"separate"`）或给个小选项；不要回退现有单文件行为。
- `admin/preflight.js`、`admin/check-panel.js`：发布检查里对链接的判断。
- 现有测试：`tests/preflight.test.js`、`tests/commands.test.js`、`tests/interactions.test.js`、`tests/registry.test.js` 等会 import `admin/` 模块，务必 `npm test` 全过。

## 本地演示（供人工核对，不必依赖）

- 工作台本地演示地址 `http://127.0.0.1:8261/admin`（口令 `qiantang-demo`），后端适配服务在 `127.0.0.1:18266`。演示进程由父代理管理；你只改代码、跑测试即可，不要杀 8261/18266/local-magpie(8260) 进程。
