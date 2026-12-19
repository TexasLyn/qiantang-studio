---
name: article-layout
description: 调整试卷与文章的模块顺序、图片分组和版式层次，保持模板角色完整
---

# 文章排版布局

## 触发条件
用户要求调整模块顺序、拆分或合并分组、优化阅读层次时加载。只润色选中段落时不改其它组件或位置。

## 工具顺序
1. get_document 与 get_outline 获取块 id、类型与当前顺序。
2. list_components 与 get_component_schema({type}) 确认可用块类型和属性，不臆测字段。
3. 修改已有块用 update_block({id,props})，多处修改优先 batch_edit，均以原块 id 为准。
4. 批量图片样式应修改各 gallery 的 cols、gap、w 或 image 的 w、border、radius，严禁替换 items。调整位置用 move_block({id,index})，index 为最终零基位置。
5. render_preview 检查效果，需要时用 undo 回退本轮操作，再用 validate_document 复验。

## 明确边界
模板角色固定为 intro、analysis、choice、written、answers、questions、download，不随意删改原件与正文事实，不删除用户已有模块。正文纯文字换行，禁止 HTML、CSS 与重复整文输出。不得上传、发布、外访或索要密钥。

## 复核标准
尊重用户指定的分组顺序，未指定时保留原稿顺序。模板默认先答案后试题，下载块在页脚前，无空分组与重复块，validate_document 无结构警告，预览与预期一致。
