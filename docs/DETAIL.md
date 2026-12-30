# 上下文折叠（Context Fold）

让长聊的上下文保持有界：每个会话只保留最近 N 轮对话进入模型上下文，更早的轮次可设为：

- **不记忆**：直接从发给模型的历史中移除；
- **标题索引**：每个被折叠的轮次只留一条问题标题，滚动保留最近若干条（条数可设置）。

## 机制

 - 在 `agent/pre-step` 钩子中对**会话 surface** 执行一次 replace：把要折叠的连续区间替换为一条 `dsh-context-fold` 来源的 user 提示消息（计数 + 可选标题索引）；原始会话日志（`session.events`）完整保留，只是不再进入 `deriveMessages()` 的模型可见历史。
- 只折叠已结束的完整对话轮次（用户消息 + 助手回复）；当前轮（包括工具调用链）始终完整保留，折叠起点还会经过 `toolPairingBalancedBefore/After` 校验，避免切断未配对的 tool call。
- 保留轮数设为 0 时，所有已完成的旧轮次都会被折叠，模型仍会收到当前轮、SystemPrompt 和折叠提示（标题索引或“不记忆”提示）。
- 若折叠区间内包含后续追加的非空 system 指令增量，会先追加一条空 `system/message` 占位事件，触发 systemPrompt 在下一次请求时重建，避免残留旧指令。
- 会话 SystemPrompt 通过 `systemPrompt.section`（name `dsh-context-fold:session-prompt`）按会话动态注入，只在「已开启且非空白」时生效。
 - 设置经 `/dsh-context-fold/state`（prefix 路由，`auth: 'required'`）读写，持久化到 `$DSH_HOME/dsh-context-fold/settings.json`（缺省 `~/.dsh`），键为 sessionId；原子写入（tmp + rename）。
- 折叠是对模型可见历史的永久移除，不会自动恢复；关闭上下文折叠只会停止后续折叠，如需查阅旧内容请查看原始会话记录。

## 使用

1. 点击「PTC 模式」按钮右侧的「上下文折叠」单按钮（新会话页位于输入区的 PTC 模式按钮之后；对话开始后随 PTC 模式标签一起显示在会话 Header，样式对齐 PTC 模式按钮）；
2. 点击后弹出设置弹层：顶部是启用开关，下方可填 SystemPrompt（如：答完把要点追加到 notes/ 目录）、保留轮数 N、折叠策略与索引条数；点「保存」提交，点弹层外或按 Esc 关闭；
3. 设置按会话保存，开关与设置即时生效（下一次请求开始折叠/注入）。

## 限制

- 保留轮数 `keepTurns`：0–50（默认 1，0 表示只保留当前轮）；索引条数 `indexSize`：1–50（默认 10）；SystemPrompt 最长 20000 字符；请求体最大 64 KiB；sessionId 最长 512 字符；
- 标题索引为机械截取的问题文本（每条上限 48 字符，超出截断加 `…`），同一会话多次折叠会累计被折叠轮数并滚动保留最新 N 条标题；
- 折叠只在 `agent/pre-step` 触发，因此对已经被压缩/改写的 surface 也按当前 surface 节点计算；surface 数据不一致时跳过本次折叠并记录 `fold skipped: ...` 警告，不影响正常请求；
- 模型撰写的摘要（而非机械标题）计划在后续版本提供。
