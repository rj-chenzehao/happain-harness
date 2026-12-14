# 输入框模板

[English](README.md) | 中文

这个独立的 DeepSeek Harness bundle 会在输入框上方添加一排模板按钮。插件只在 Client 运行，无 Host 行为和外部 npm 依赖，安装时无需修改 Harness 源码。

## 功能

- 在 `conversation.input.dock` slot 注册一个条目，位置是输入卡片正上方的通栏。
- 显示 **模板 A · 需求表单**、**模板 B · JSON 工单** 和 **模板 C · 验收清单** 三个按钮。每个按钮的提示说明会插入的格式。
- 点击按钮时，通过 slot props 调用当前会话的 `inputActions.setDraft(text)`，以预设表单替换整份输入草稿。
  - 模板 A 使用 Markdown 表格填写需求。
  - 模板 B 使用 JSON 对象填写工单。
  - 模板 C 使用 Markdown 任务列表记录验收项。
- 应用模板后，可继续编辑草稿，再用发送按钮或 Enter 发送。
- 草稿已有内容时需点击两次。第一次提示将丢失的内容，第二次应用模板。
- 发送消息期间输入框只读，模板按钮禁用。
- 状态提示显示确认请求或已应用的模板，数秒后消失。

## 实现方式

`package.json` 声明 `dsh.bundle.patch`（loader 条目）和 `dsh.client.platform: "web"`。Host 将 `client.js` 作为动态 Client 模块载入页面。模块注册延迟工厂，通过 Client 的 `locale` 服务注册词典，并在自己的 context 上通过 `ctx.slots.inject` 和 `ctx.slots.register` 注册组件。卸载插件会撤销注册。样式只使用宿主主题 token（`--dsw-alias-*`、`--dsw-radius-*`），通过模块的 `meta()` 声明包样式表。

插件无需自带 React 或从 CDN 加载脚本，也不会写入 `document.body` 或读取其他插件的 DOM。

## 安装

通过 **插件 → 添加插件** 将此目录安装为本地 bundle，也可以让 agent（智能体）用目录路径调用 `plugin_manager` 的 `install_bundle` 操作。条目 ID 为 `conversation-input-dock-templates`，包名为 `@local/dsh-conversation-input-dock`。

## 验证

1. 在 Web GUI 中打开会话，查看输入框正上方的通栏。三个按钮应与上方 dock 条目的横向范围对齐。
2. 输入框为空时点击 **模板 A · 需求表单**。草稿会填入 Markdown 需求表单，状态提示确认已应用。
3. 在输入框中增加文字后发送。发送的内容应包含编辑结果。
4. 草稿有内容时点击一次 **模板 B · JSON 工单**。状态提示要求确认，按钮显示描边。再次点击会应用 JSON 工单。如果改点 **模板 C · 验收清单**，确认状态会移到该按钮，草稿保持原样。

## 限制

- 应用模板会替换整份草稿，现有文字及其中的引用会随之移除。
- 应用模板后，点击输入框以继续键入。
- 表单正文与按钮共用 locale 命名空间。`zh` 使用中文，`en` 及回退到英语的 locale 使用英文。
