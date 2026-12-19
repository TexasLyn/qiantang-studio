---
name: chemistry-proofreading
description: 校对化学试题与答案中的化学式、方程式、术语、配平与数值表述
---

# 化学内容校对

## 触发条件
用户要求校对化学试题、答案、解析或术语表述时加载。

## 工具顺序
1. get_document 与 get_outline 定位试题、答案与简析块。
2. 先用 list_assets 获取素材 ID，再用 read_page({assetId,offset}) 对照原始页文，或用 get_selection 读取选中文字。
3. 逐项核对化学式、离子符号、配平系数、反应条件、单位与上下标，纯文字以换行和普通符号表达。
4. 仅当用户要求改稿并确认有误时用 update_block({id,props}) 修改，多处同类问题用 batch_edit。
5. 修改后运行 validate_document，必要时 render_preview 确认排版未破坏。

## 明确边界
只在有页文或选区依据时修改，不确定处保留原文并标注待确认，不凭常识改写题干或答案，不编造选项与数据，不改动图片原件。正文纯文字换行，禁止 HTML、CSS 与重复整文输出。不得上传、发布、外访或索要密钥。

## 复核标准
所有改动均有页文或选区依据，化学式与方程式书写一致，未决项列成待确认清单，validate_document 无新增警告。
