# 钱塘化韵 · 公众号工作台

用一份试卷 PDF 制作公众号图文，并按需把原件上架到官网试卷库。工作台和试卷库使用同一套 Node.js 服务，草稿仅管理员可见。

[2.0 Agent 使用指南、编辑命令和业务技能](AGENT-STUDIO.md) · [Harness 运行与回归](官网/docs/HARNESS.md) · [研发报告](官网/docs/HARNESS-REPORT.md)

## 在本机启动

推荐 Node.js 24。保留仓库中两个中文目录的相对位置。

```sh
git clone https://github.com/TexasLyn/qiantang-studio.git
cd qiantang-studio/官网
npm ci --omit=optional --ignore-scripts
npm start
```

如需连接本机 Magpie 做真实模型联调，在 `官网` 目录运行 `npm run start:magpie`，默认使用回环 `127.0.0.1:3425/v1`，可用 `MAGPIE_URL` 覆盖；`npm start` 保持原有配置。若只设置 `MAGPIE_URL` 或 `NEW_API_URL` 而未配置服务端模型，需在管理员「AI 助手」的模型入口选择模型。

打开 [管理员入口](http://127.0.0.1:8260/admin)。第一次启动会在 `官网/.data/管理员口令.txt` 生成独立口令。也可以在启动前通过环境变量 `ADMIN_PASSWORD` 设置至少 12 位的口令。请勿把口令、密钥或数据目录提交到仓库。

## 做一篇试卷分享

1. 从「一键成稿」导入 PDF 或成组图片。检查答案和试题分组，拖动调整顺序。
2. 在画布编写前言和考点，或配置兼容接口生成建议，逐段核对后采用。
3. 粘贴网盘分享文本，检查提取码与二维码。运行「发布检查」核对遗漏的页码与题号，可从已附原件补回缺页。
4. 手机预览后复制图文到微信后台。若粘贴时图片被过滤，可从 ZIP 按顺序补传。最终预览和发布在微信后台完成。
5. 如需公开原件，单独确认并上架到 [试卷库](http://127.0.0.1:8260/papers)。上架会公开全部所附 PDF、分享地址和提取码。

默认服务只监听本机。AI、网盘自动上传和微信图床均为可选功能，需自行配置。详见[使用与配置指南](官网/README.md)。

## 验证

在 `官网` 目录运行 `npm test`。浏览器验收另需本机安装 Chrome，并使 Node.js 能解析 Playwright。运行 `npm run check:browser` 将使用临时数据库和自动生成的九页 PDF，测试会写入系统剪贴板。

真实模型使用前，先在管理员「AI 助手」模型入口按服务端列表或直连方式选择模型：先测试连接，再检测 Agent 工具调用（两次真实请求并校验随机回执，不传稿件）。`npm run check:magpie` 需设置 `QTH_PDF`（绝对路径）、`MAGPIE_MODEL`、`MAGPIE_URL`，仅用于只有试题、无答案的浙江选考化学 PDF，会向真实模型发送页文本并可能消耗额度。离线验证记录见 [Agent 指南](AGENT-STUDIO.md)。

## 仓库范围

- `官网/` 包含管理员工作台、公开试卷库、服务端与回归测试。
- `公众号编辑器/` 只包含工作台运行所需的渲染、导入模块与品牌素材。
- 字体子集来自 Source Han Serif、Source Serif 4 和 Inter。字体名称已调整，版权及 SIL OFL 1.1 文本见[字体目录](公众号编辑器/assets/fonts/)。

仓库不包含真实试卷、历史文章、草稿库或账号配置。
