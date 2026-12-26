# 外部 Agent 桥与 HTTP 接口（v2）

面向 Hermes 等外部 Agent。人类管理员与 Agent 使用不同身份；不再共享管理员口令。

## 1. 认证与 CSRF

- 人类：`POST /api/login` 成功后得到 `qts_session`，默认 12 小时；会话哈希存 SQLite，服务重启后仍有效。
- Agent：`Authorization: Bearer qta_<key-id>.<secret>`。密钥只从 600 权限文件读取，密钥库只保存 SHA-256 哈希。
- 非 GET/HEAD 仍需同源 `Origin` 和 `X-Studio: 1`；Bearer 没有绕过 CSRF 闸门。
- 密钥管理仅在受信任机器执行：

```bash
node scripts/agent-keys.mjs issue --name automation \
  --scopes draft:read,draft:write,bridge:call,lanzou:write,wechat:draft \
  --secret-out /absolute/600-permission/automation.secret
node scripts/agent-keys.mjs list
node scripts/agent-keys.mjs revoke --id '<KEY_ID>'
```

| scope | 用途 |
| --- | --- |
| `draft:read` | state、draft/media/skills/materials 读取及只读桥工具 |
| `draft:write` | draft/media 写入及编辑桥工具 |
| `bridge:call` | 调用页内工具；还需对应 draft scope |
| `lanzou:write` | 蓝奏上传与任务回执 |
| `wechat:draft` | 微信图片上传与草稿任务 |

`/api/publish/*` 永远只允许人类管理员，Agent 没有任何官网上架 scope。

## 2. 基础 HTTP 接口

| 接口 | 说明 |
| --- | --- |
| `GET /api/state` | 草稿 rev、更新时间及已配置能力 |
| `GET/PUT /api/draft/<id>` | 乐观 rev 并发控制；冲突 409 |
| `POST /api/media` | PDF/PNG/JPEG/WebP 裸二进制，返回内容寻址 key |
| `GET /api/skills[/<slug>]` | 内置业务技能 |
| `GET /api/materials*` | 统一资料库 |
| `POST /api/lanzou`、`/api/lanzou/batch` | 蓝奏上传；batch 支持 operationId 任务 |
| `POST /api/wechat` | 微信图床，不创建公众号草稿 |
| `POST /api/ai`、`/api/agent`、`/api/stream` | 已配置的模型服务 |

完整蓝奏双链路与微信任务命令见 `docs/EXTERNAL-AGENT-WORKFLOW.md`。

## 3. Bridge：多 worker、串行、持久回执

页内工具依赖真实浏览器渲染引擎，服务端不复制一套渲染器。`admin/bridge.js` 与 `BridgeHub` 协作：

1. 人类管理员打开 `/admin?bridge=1`。每个页面有稳定 workerId，每次 SSE 连接有新 connectionId。
2. `GET /api/bridge/events`（兼容 `/stream`）建立 SSE；页面用 `/announce` 报告 draftId/title/tools。
3. 外部 Agent 调 `/call`，同一 worker 严格串行，不同 worker 可并行。
4. 页面执行 `createSession/runJob`，编辑走同一事务、权限、保存和 Diff 逻辑，再回 `/result`。
5. `cancel` 传播到 AbortController；超时或断线不会把不确定结果写成成功。

### 状态与调用

```bash
python3 scripts/qth_api.py status
python3 scripts/qth_api.py call get_outline '{}' --draft-id '<DRAFT_ID>'
python3 scripts/qth_api.py call update_meta '{"title":"新标题"}' \
  --draft-id '<DRAFT_ID>' --worker-id '<WORKER_ID>' --request-id 'edit-001'
python3 scripts/qth_api.py receipt 'edit-001'
```

- `GET /api/bridge/status`：`{connected,workers,pending}`；多目标时必须指定 draftId 或 workerId。
- `POST /api/bridge/call`：`{requestId,tool,args,draftId?,workerId?,timeoutMs?}`。
- `GET /api/bridge/receipt/<requestId>`：SQLite 持久回执，重启后仍可查询。
- 相同 requestId + 相同规范化指纹：返回原回执，不重复执行；不同指纹：409。
- 无目标 503、目标不唯一 409、pending 超限 429。

| state | 含义 | 下一步 |
| --- | --- | --- |
| `succeeded` | 页面执行并返回成功 | 读取 result |
| `failed` | 工具明确失败 | 根据 error 修正 |
| `unknown` | 超时，实际副作用不确定 | 查页面与草稿，不盲目重试 |
| `needs_reconciliation` | 断线/重启/身份变化，结果需对账 | 人工或 Agent 核对后用新 requestId |

成功响应保留 `{id,requestId,state,ok:true,result}`；`result.result` 是工具返回，`result.output` 用于 HTML/预览。

## 4. 交付工具

- `export_wechat_html`：返回 HTML 与 manifest。manifest 含 docHash/htmlHash、元数据、图片序号与 srcHash、下载项，不包含 data 图片正文。
- `set_download_links`：原子替换全部下载项并同步主链接；输入每项必须有 HTTPS URL 和带 fileId 的文件清单。空数组同时清空列表/主链接并隐藏下载卡。
- 下载列表变化有独立 `doc:links` Diff，可局部合入/撤销；清空已有链接在协作模式下需要确认。

## 5. 边界

- 一次 call 是独立 session；不要用 `undo` 撤销另一次 call。
- `import_pdf` 没有桥附件对象；用资料库接口或页内真实文件输入。
- `ask_user` 没有外部交互通道。
- 页面必须保持连接；超时回执不会被迟到结果改成成功。
- 微信草稿保存由外部 Tabbit 执行器完成，Bridge 不会自动发表、群发或删除草稿。
