# 外部 Agent 工作流契约（v2）

## 1. 权限边界

- 人类管理员使用固定口令登录；口令不随服务重启变化。`qts_session` 默认 12 小时，会话哈希持久化在 SQLite，重启后仍有效。
- 外部 Agent 使用独立 Bearer 密钥，不共享管理员口令。密钥可单独吊销，且永远没有官网上架权限。
- 官网上架 `/api/publish/*` 与微信公众号草稿任务完全分离。本工作流不发表、不群发、不删除已有微信草稿。
- 密钥只从 600 权限文件读取，禁止打印到聊天或日志。CLI 自动处理 `Origin` 与 `X-Studio: 1`。

### 一次性签发（由本机管理员执行）

```bash
cd ~/Documents/Codex的窝/钱塘化韵/官网
node scripts/agent-keys.mjs issue \
  --name external-publisher \
  --scopes draft:read,draft:write,bridge:call,lanzou:write,wechat:draft \
  --secret-out ~/.config/qiantangchem/external-publisher.secret
```

命令只输出 key id 和 secret 文件路径，不输出 token。默认密钥库为 `~/.config/qiantangchem/agent-keys.json`；可用 `QTH_AGENT_KEYS_FILE` 同时覆盖 CLI 与服务端路径。

```bash
node scripts/agent-keys.mjs list
node scripts/agent-keys.mjs revoke --id '<KEY_ID>'
```

外部 Agent 使用：

```bash
export QTH_AGENT_KEY_FILE="$HOME/.config/qiantangchem/external-publisher.secret"
export QTH_BASE="http://127.0.0.1:8260"
QTH_API="$HOME/Documents/Codex的窝/钱塘化韵/官网/scripts/qth_api.py"
```

人类管理员在工作台打开 `/admin?bridge=1`。每个页面有独立 workerId，每次连接有独立 connectionId；多页面不再互相抢一个全局 SSE。

## 2. 编辑与导出

```bash
python3 "$QTH_API" status
python3 "$QTH_API" state
python3 "$QTH_API" doc '<DRAFT_ID>'
python3 "$QTH_API" call get_outline '{}' --draft-id '<DRAFT_ID>'
python3 "$QTH_API" call update_meta '{"title":"试卷｜示例"}' \
  --draft-id '<DRAFT_ID>' --request-id 'edit-example-001'
python3 "$QTH_API" receipt 'edit-example-001'
python3 "$QTH_API" export '/absolute/path/article.html' --draft-id '<DRAFT_ID>'
```

- 改稿工具要求 `bridge:call + draft:write`；读取/导出要求 `bridge:call + draft:read`。
- 写操作由调用方提供固定 `requestId`。响应丢失先查 `receipt`，不要重新执行。
- `export` 同时生成 `article.html` 和 `article.html.manifest.json`。manifest 包含 draftId、rev、docHash、htmlHash、元数据、图片出现序号/哈希与下载项，不包含内嵌图片正文。
- `unknown` / `needs_reconciliation` 不是失败重试指令；必须先核对实际页面和稿件。

## 3. 蓝奏：API 主链路

```bash
python3 "$QTH_API" lanzou '<DRAFT_ID>' 'lz-example-001' \
  '/absolute/path/试题.pdf' '/absolute/path/答案.pdf' \
  --mode combine --code auto --term 0
python3 "$QTH_API" lanzou-job 'lz-example-001'
```

CLI 在本地计算每个文件的实际大小和 SHA-256。服务端重新计算并校验，不信任调用方填写的指纹。

- `succeeded` 且 `verification.ok=true`：可写入草稿。
- `partial` / `verification_failed` / `needs_reconciliation`：禁止写入草稿，禁止盲目重传。
- 同一 `operationId` 重放相同请求返回原回执，不重复上传；同一 ID 配不同清单返回 409。

写入原草稿：

```bash
python3 "$QTH_API" lanzou-save 'lz-example-001' --worker-id '<WORKER_ID>'
```

该命令调用 `set_download_links`，原子替换全部下载项并同步主链接。它拒绝 `partial`、校验失败和需对账任务。未指定 workerId 时，服务端要求目标唯一。

## 4. 蓝奏：Tabbit 浏览器备用链路

仅在 API 明确失败或清单校验失败后显式启用：

```bash
python3 "$QTH_API" lanzou-fallback 'lz-example-001' --reason 'API 返回清单不符'
```

然后按 `docs/LANZOU-BROWSER-FALLBACK.md` 在 Tabbit 操作蓝奏云优享版：

1. 核对冻结的文件清单、路径、大小和分享策略。
2. 遇登录、验证码或敏感确认交还用户。
3. 保存后从页面读回名称、大小、链接、提取码和页面实际提供的 fileId；不得从 URL 猜测 fileId。
4. 不匹配时保留 `needs_reconciliation`，不得写 doc。

提交浏览器读回结果：

```bash
python3 "$QTH_API" lanzou-browser-result 'lz-example-001' '{
  "links":[{
    "name":"示例资料",
    "url":"https://example.org/s/placeholder",
    "code":"ab12",
    "term":0,
    "files":[{"name":"试题.pdf","size":12345,"fileId":"PAGE_FILE_ID"}]
  }]
}'
```

服务端使用任务冻结清单重新执行校验；调用方不能自报 `verification.ok`。只有返回 `succeeded` 后才能执行 `lanzou-save`。

## 5. 微信公众号草稿任务

先完成最终编辑、下载链接写入和导出，再创建任务：

```bash
python3 "$QTH_API" mp-create '/absolute/path/article.html.manifest.json' --ownership user
# Wikimedia 等要求署名的封面另加 --attribution-required
```

服务端核对当前草稿 rev、docHash 和 meta；旧 rev、错误哈希或改名后的 manifest 不能用于创建任务。默认幂等键由 draftId/rev/docHash 派生。

用 Tabbit 按 `wechat-mp-publish` 技能执行：打开新编辑器、填写标题/作者/摘要、粘贴正文、等待全部图片转为 mmbiz、设置封面、保存为草稿。保存按钮点击本身不代表任务完成。

阶段推进示例：

```bash
python3 "$QTH_API" mp-progress '<JOB_ID>' editor_ready
python3 "$QTH_API" mp-progress '<JOB_ID>' content_pasted
python3 "$QTH_API" mp-receipt '<JOB_ID>' '{
  "commandId":"save-example-001",
  "step":"save_draft",
  "ok":true,
  "state":"saved_unverified",
  "remoteAppmsgId":"REMOTE_APPMSG_ID",
  "observed":{"imageCount":16,"dataImageCount":0}
}'
```

重载编辑器后读取实际值并核验：

```bash
python3 "$QTH_API" mp-verify '<JOB_ID>' '{
  "commandId":"verify-example-001",
  "observed":{
    "reloaded":true,
    "title":"实际标题",
    "author":"实际作者",
    "digest":"实际摘要",
    "imageCount":16,
    "dataImageCount":0,
    "coverPresent":true,
    "attributionPresent":true
  }
}'
```

只有标题、作者、摘要、图片数与导出 expected 清单完全一致，且无 data 图、有封面、要求的署名存在，任务才进入 `verified`。任何不匹配都会保存失败核验回执并进入 `needs_reconciliation`。`verified` 是终态，迟到回执不能使其回退。

查询：

```bash
python3 "$QTH_API" mp-state '<JOB_ID>'
```

## 6. 验证边界

- CLI、HTTP 路由和浏览器工具使用临时目录、随机端口、合成文件与 mock 上游测试。
- 本契约不提供发表、群发、删除草稿或自动绕过登录/验证码的能力。
- 真实蓝奏页面选择器和真实公众号端到端保存必须在单独授权试跑后，才能标记为“实测通过”。
