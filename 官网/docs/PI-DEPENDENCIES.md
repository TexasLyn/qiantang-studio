# Pi 基础设施依赖与构建说明

钱塘化韵 Studio 采用 **方案 3A（服务端 `pi-ai` + 浏览器端 `pi-agent-core` + `streamProxy`）** 作为底层 Agent Runtime，通过薄适配层隔离上游 API 变化，保留全部钱塘化韵领域业务能力。

## 1. 固定依赖清单

| 包名 | 固定版本 | 许可证 | 作用域 | 用途 |
| :--- | :---: | :---: | :---: | :--- |
| `@earendil-works/pi-ai` | `1.10.0` | MIT | 服务端运行依赖（`dependencies`） | 服务端 `/api/stream` 统一 LLM 协议调用、多厂商 `compat`、流式事件归一化、多模态 `ImageContent` 适配与 Token/Cache 统计 |
| `@earendil-works/pi-agent-core` | `1.10.0` | MIT | 浏览器端构建源（`dependencies`） | 浏览器端 `Agent` 状态机循环、并发/串行工具调度、`beforeToolCall`/`transformContext` 钩子与 `streamProxy` |
| `esbuild` | `0.25.12` | MIT | 开发构建依赖（`devDependencies`） | 仅用于 `npm run build:vendor`，将浏览器安全子集打包为单文件 `vendor/pi-agent-core.js` |

- **来源仓库**：`https://github.com/badlogic/pi-mono`（发布于 npm `@earendil-works/*`）。
- **明确不引入**：`@earendil-works/pi-coding-agent`（不引入其 Bash、任意文件系统读写、JSONL SessionManager 或 TUI）。

## 2. 可复现浏览器构建

运行以下命令可完全复现 `官网/vendor/pi-agent-core.js` 及溯源清单 `官网/vendor/pi-agent-core.manifest.json`：

```bash
cd 官网
npm run build:vendor
```

构建脚本 `scripts/build-vendor.mjs` 内置硬性拦截插件 `forbid-node-and-provider-sdks`：
- 一旦有任何 `node:*` 模块或云厂商 SDK（`openai`、`@anthropic-ai/sdk`、`@google/genai`、`@aws-sdk/*`）意外进入浏览器构建图，构建直接失败。
- 严禁手工修改 `vendor/pi-agent-core.js`。

## 3. 适配层架构边界

除以下两个薄适配层文件外，钱塘化韵业务代码不得直接引用 `@earendil-works/*` 或 `vendor/pi-agent-core.js`：
- **服务端网关适配层**：`官网/pi-gateway.js`（唯一直接 `import '@earendil-works/pi-ai/*'` 的运行文件）
- **浏览器端运行时适配层**：`官网/admin/pi-adapter.js`（唯一直接 `import '../vendor/pi-agent-core.js'` 的前端文件）

## 4. 升级与回归测试要求

升级 `@earendil-works/pi-ai` 或 `@earendil-works/pi-agent-core` 时必须按序执行：
1. 在 `官网/package.json` 中更新精确版本号并重新生成 `package-lock.json`；
2. 执行 `npm run build:vendor` 并确认 `vendor/pi-agent-core.manifest.json` 的体积与 SHA-256 正常更新；
3. 运行全量单元测试：`npm test`（含 `tests/pi-gateway.test.js`、`tests/pi-adapter.test.js`、`tests/agent-gateway.test.js` 等）；
4. 运行全量 Playwright 浏览器回归：`npm run check:browser`；
5. 使用真实 Magpie 或兼容模型完成至少一次多轮编辑 + 权限拦截 + 撤销联调验收。
