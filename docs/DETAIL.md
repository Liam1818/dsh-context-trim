# 上下文裁剪（Context Trim）

让会话保持无状态：每个会话只保留当前轮进入模型上下文；更早的已完成轮次可设为：

- **不记忆（仅计数提示）**：默认策略，直接从发给模型的历史中移除旧轮次，只留一条轮次计数提示；
- **标题索引**：每个被裁剪的轮次只留一条问题标题，滚动保留最近若干条（条数可设置）。

## 机制

- 在 `agent/pre-step` 钩子中对**会话 surface** 执行一次 replace：把要裁剪的连续区间替换为一条 `dsh-context-trim` 来源的 user 提示消息（计数 + 可选标题索引）；原始会话日志（`session.events`）完整保留，只是不再进入 `deriveMessages()` 的模型可见历史。
- 只裁剪已结束的完整对话轮次（用户消息 + 助手回复）；当前轮（包括工具调用链）始终完整保留，裁剪起点还会经过 `toolPairingBalancedBefore/After` 校验，避免切断未配对的 tool call。
- 保留轮数默认 0：所有已完成的旧轮次都会被裁剪，模型只会收到当前轮、SessionPrompt（若非空）和裁剪提示（计数提示或标题索引）。
- 默认设置为 `enabled: false`、`keepTurns: 0`、`mode: 'drop'`、`indexSize: 10`、`sessionPrompt: ''`。启用后即进入无状态裁剪；关闭只停止后续裁剪。
- 若裁剪区间内包含后续追加的非空 system 指令增量，会先追加一条空 `system/message` 占位事件，触发 systemPrompt 在下一次请求时重建，避免残留旧指令。
- 会话 **SessionPrompt（会话提示词）** 按会话保存，通过 `systemPrompt.section`（name `dsh-context-trim:session-prompt`）动态追加到 system prompt；只要 `sessionPrompt` 非空白就生效，**与 `enabled` 裁剪开关解耦**。它不是用户消息，不是 DSH 全局 SystemPrompt，也不进入自动审批（Auto review）上下文，不能授予工作区外写权限或替代 DSH 审批。
- 旧版配置字段 `systemPrompt` 在读取时保留为兼容回退并映射为 `sessionPrompt`；优先使用 `sessionPrompt`，下一次保存统一写入 `sessionPrompt`，不再写旧字段。
- 设置经 `/dsh-context-trim/state`（prefix 路由，`auth: 'required'`）读写，持久化到 `$DSH_HOME/dsh-context-trim/settings.json`（缺省 `~/.dsh`），键为 sessionId；原子写入（tmp + rename）。
- 裁剪是对模型可见历史的永久移除，不会自动恢复；关闭上下文裁剪只会停止后续裁剪，如需查阅旧内容请查看原始会话记录。

## 使用

1. 点击「PTC 模式」按钮右侧的「上下文裁剪」单按钮（新会话页位于输入区的 PTC 模式按钮之后；对话开始后随 PTC 模式标签一起显示在会话 Header，样式对齐 PTC 模式按钮）。
2. 点击后弹出设置弹层：顶部是启用开关，下方可填 SessionPrompt（如：答完把要点追加到 notes/ 目录）、保留轮数 N、裁剪策略与索引条数；点「保存」提交，点弹层外或按 Esc 关闭。
3. 设置按会话保存，开关与设置即时生效（下一次请求开始裁剪/注入）。

## 限制与边界

- 保留轮数 `keepTurns`：0–50（默认 0，0 表示只保留当前轮）；索引条数 `indexSize`：1–50（默认 10）；SessionPrompt 最长 20000 字符；请求体最大 64 KiB；sessionId 最长 512 字符。
- 「不记忆」模式仍会留下一条 `〔上下文裁剪〕已裁剪较早的 N 轮对话。` 计数提示，因此模型知道被裁剪轮数，但看不到旧轮次正文。
- 标题索引为机械截取的问题文本（每条上限 48 字符，超出截断加 `…`），同一会话多次裁剪会累计被裁剪轮数并滚动保留最新 N 条标题。
- 裁剪只在 `agent/pre-step` 触发，因此对已经被压缩/改写的 surface 也按当前 surface 节点计算；surface 数据不一致时跳过本次裁剪并记录 `trim skipped: ...` 警告，不影响正常请求。
- 裁剪只改变模型可见 surface，原始日志仍完整保留，**不是安全删除、隐私擦除或沙箱隔离**。旧用户授权若随旧轮次被裁掉，可能从模型可见历史中消失，从而影响 Auto review 的自动判断；工作区外写入仍受 DSH 沙箱与审批机制约束。
- 本插件不提供模型生成的摘要压缩，只做硬裁剪；若需要摘要式连续性，请使用 DSH 原生压缩能力。
