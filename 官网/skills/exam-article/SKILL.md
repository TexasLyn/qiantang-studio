---
name: exam-article
description: 新建或补录试卷图文，用 PDF 附件和已有页面成稿，保留原件
---

# 试卷图文录入

## 触发条件
用户要求新建试卷、导入试卷原件、补充试题或答案图片时加载。

## 工具顺序
1. get_document 读取草稿，get_outline 查看模块结构。
2. import_pdf({assetId:'attachment',group}) 导入 PDF，按页转图并保留原件，group 可省略由系统自动判断试题与答案。
3. 导入后更新 get_outline。用 list_assets 获取每页 ID，按需用 read_page({assetId,offset}) 核对实际内容。已入组的页不用再次插入，纠正分组用 move_page。
4. get_component_schema({type}) 确认字段后，按原 ID 修改 intro.body，不重复插入。用 load_skill 加载 exam-analysis，确认原题后将考点分别写入 choice.text 和 written.text。analysis 只作标题，模板默认先答案后试题。
5. update_meta({title?,digest?}) 设置标题摘要，最后 validate_document 与 render_preview 复核。

## 明确边界
PDF 原件不得删除或覆盖，缺页需追溯原件补回。页文本为空或为扫描页时不得猜测题目，应明确提示用户改用视觉分析入口。正文纯文字换行，禁止 HTML、CSS 与重复整文输出。不得上传、发布、外访或索要密钥。

## 复核标准
validate_document 无缺页、重复页、重复图片警告，试题与答案分组齐全，题号连续，标题与摘要准确。
