# 工作台稳定性与 Agent 工作流改造报告（2026-12-25）

## 结论

本轮已完成本地代码改造与服务端集成，保持模块化单体，不拆微服务。最终实测：

- `npm test`：**278 / 278 通过**。
- `npm run check:browser`：**15 / 15 通过**，完整汇总 `BROWSER_SUMMARY {ok:true,total:15,passed:15,failed:0}`。
- `pdfjs-dist`：**6.2.108**；三个 PDF 打开点均显式 `enableScripting:false`。
- 未部署线上、未重启真实服务、未操作真实蓝奏或公众号账号。

## 1. 认证与多人/多 Agent 使用

- 人类管理员继续使用固定口令文件，不因服务重启而轮换。
- `qts_session` 默认 12 小时，SQLite 只保存 token 哈希；重启后会话仍有效，支持注销和过期清理。
- Agent 使用独立 `qta_<id>.<secret>` Bearer 密钥；密钥库只存哈希，支持签发、列表、吊销和 0600 权限检查。
- scope：`draft:read`、`draft:write`、`bridge:call`、`lanzou:write`、`wechat:draft`。
- 官网上架始终只允许人类管理员；Agent 没有 publish scope。
- 独立审查发现的两个高危权限分类问题已修复并补回归：资料 `PATCH` 必须 `draft:write`；`export_wechat_html` / `render_preview` 归为 `draft:read`，write-only Agent 不能导出全文。
- 审查员随后读取实际代码复核，最终返回 `passed:true`、`blockers:[]`；主代理重跑 `server-auth-bridge.test.js` 9/9 和全量 Node 278/278 通过。
- 人类 cookie 与 Agent Bearer 均保留同源 Origin + X-Studio CSRF 约束。
- 密钥 CLI 与客户端默认路径统一为 `~/.config/qiantangchem/`，不写入项目数据备份目录。

主要文件：`auth.js`、`scripts/agent-keys.mjs`、`server.js`。

## 2. Bridge

- 每页独立 workerId、每次连接独立 connectionId，多标签页不再争抢一个全局 SSE。
- 同 worker 严格串行，不同 worker 可并行；pending 有上限。
- requestId + 请求指纹幂等；重放返回原回执，冲突 409。
- SQLite 持久 job/receipt，可跨重启查询。
- 超时为 `unknown`，断线/重启未完成任务为 `needs_reconciliation`，不自动重放。
- cancel 传播到 AbortController；迟到结果不把 unknown 改为成功。
- 保留旧 `/api/stream` 与 Pi `Bearer qth-studio` 兼容，同时不影响 Agent Bearer 鉴权。

主要文件：`bridge-hub.js`、`admin/bridge.js`、`server.js`。

## 3. 蓝奏双链路

### API 主链路

- `POST /api/lanzou/batch` 支持可选 operationId/draftId；旧请求保持兼容。
- 服务端按实际文件字节计算 size/SHA-256，建立冻结清单。
- 同 operationId 重放不重复上传；同进程并发共享 Promise。
- 返回完整 links、failures、unsharedFiles 和 verification。
- 部分上传失败保留已上传未分享文件，不创建不完整合并分享。
- 异常/中断进入需对账，不能补写成功结果。
- 调用方 AbortSignal 传到上游上传请求。

### Tabbit 浏览器备用链路

- 仅 API 失败或校验失败后显式进入 `browser_fallback_pending`。
- 浏览器读回 links 后，服务端用原冻结清单重新校验；调用方不能伪造 verification。
- 缺文件、多文件、大小/hash 不符、缺链接或缺 fileId 均不能通过。
- `lanzou-save` 只允许 `succeeded + verification.ok=true` 的任务写回原草稿。

主要文件：`lanzou-jobs.js`、`lanzou-adapter.js`、`services.js`、`admin/netdisk.js`、`admin/lanzou-verification.js`、`docs/LANZOU-BROWSER-FALLBACK.md`。

## 4. 内置工具与交付

- 修复 quote 默认 body 字段、局部采纳误带入未选重排、等价清空权限绕过、多链接预检遗漏、备份 links 丢失。
- 新增 `set_download_links`：原子写全部下载项并同步主链接；空列表彻底清空。
- 下载列表有独立 `doc:links` Diff，支持局部合入/撤销；清空已有下载项需权限确认。
- 旧 `update_download_card` 清空/改码也同步 `doc.links`，不再留下隐形旧链接。
- 恢复“发布与导出”中的 PDF 原件移除入口，保留已转图片并支持撤销。
- 导出器自动为重复 data 图片添加 PNG occurrence 元数据，像素和尺寸不变；不再要求技能临时 canvas 重画 Logo。
- ZIP 和微信图床上传可显式读取匿名 HTTPS 图片；公网图片失败立即报错。
- 公网资源基址必须显式配置，不再把需登录的当前工作台 `/media` 自动当公开资源。
- 导出生成 HTML + manifest，manifest 不含 data 图片正文。
- 蓝奏适配器常规日志不再输出分享 URL 和提取码。

## 5. 外部 Agent CLI 与微信任务

`scripts/qth_api.py` 支持：

- `status/state/doc/skills/call/receipt/export`；
- `lanzou/lanzou-job/lanzou-fallback/lanzou-browser-result/lanzou-save`；
- `mp-create/mp-state/mp-progress/mp-receipt/mp-verify`。

微信任务：

- 创建时绑定当前 draftId、rev、docHash 和 expected 清单；旧 rev/错误哈希/meta 不符会被拒绝。
- appmsgid 与任务绑定，保存回执幂等。
- `verified` 不能通过通用 state/receipt 端点直接设置。
- 只有重载后标题、作者、摘要、图片数与 expected 完全一致，且无 data 图、有封面、要求的署名存在，才进入 `verified`。
- 不匹配保存失败核验回执并进入 `needs_reconciliation`；verified 终态不能回退。
- 不发表、不群发、不删除既有微信草稿。

主要文件：`wechat-draft-jobs.js`、`server.js`、`scripts/qth_api.py`。

## 6. Harness 与文档

- 浏览器运行器不短路，单项失败仍执行其余脚本并汇总非零结果。
- 支持 `--group=base|agent` 和 `--only=<name>`。
- 15 个脚本统一覆盖基础编辑、导出、网盘、Agent、多模态与权限。
- 新增/更新：
  - `docs/EXTERNAL-AGENT-WORKFLOW.md`
  - `docs/AGENT-BRIDGE.md`
  - `docs/LANZOU-BROWSER-FALLBACK.md`
- Hermes 技能：
  - `wechat-mp-publish` v1.2.0：接入 Agent 密钥、双链路、manifest、微信任务与回执恢复。
  - `qiantangchem-workbench-ops` v1.1.0：更新持久会话、密钥与不短路 Harness 运维口径。

## 7. 尚未完成/部署前必须知道

1. **未操作真实蓝奏和真实公众号**：Tabbit 备用页面流程、真实上传、真实微信保存/重载需要另行授权试跑，不能由 mock 结果推断已成功。
2. **未部署线上**：本轮只改本地代码；线上文件、systemd、Cloudflare Tunnel 均未改变。
3. **未更改真实管理员口令或生成真实 Agent 密钥**：部署前应由管理员完成一次性口令重置（旧口令曾出现在部署文档），再按文档签发独立 Agent 密钥；不要在聊天中回显。
4. **当前 Git 仓库没有 commit 基线**：不能假设可用 `git reset` 安全回滚。部署前需先整理/确认版本基线。
5. 官网静态目录的既有内容组织方式未在本轮扩展；只修复了旧浏览器验收脚本与实际页面结构不一致的问题。
