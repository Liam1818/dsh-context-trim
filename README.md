# dsh-context-trim

DeepSeek Harness（DSH）的「上下文裁剪」插件，面向无状态会话：默认只把当前轮送入模型上下文，更早的轮次直接丢弃（仅留一条轮次计数提示），也可替换为问题标题索引。支持为每个会话保存一份 SessionPrompt（会话提示词），每轮显式注入。

Context Trim is a stateless-session plugin for DeepSeek Harness. By default it keeps only the current turn in model context; older turns are dropped (leaving only a turn-count notice) or replaced by a title index. Each session can also store a SessionPrompt that is injected on every request.

## 功能

- 在 PTC 模式按钮旁提供「上下文裁剪」按钮，点击即可打开设置弹层。
- 当前轮（包括工具调用链）始终保留；默认不保留任何已完成的旧轮次。
- 两种策略：**不记忆（仅计数提示）**（默认）和 **标题索引**。
- 为每个会话单独保存一份 **SessionPrompt（会话提示词）**，内容非空时每轮通过 system prompt section 注入，且与裁剪开关解耦（关闭裁剪时仍生效）。
- 设置保存在 DSH 主目录，不依赖额外服务或构建步骤。
- 原始会话日志仍完整保留；裁剪只影响发送给模型的历史。

## 环境要求

- DSH Web UI，`engines.dsh` 为 `^0.4.0-rc.1`；当前已在 **0.4.0-rc.1** 上验证。
- 无需安装依赖、无需编译；插件由纯 ESM 的 Host 模块和浏览器 Client 模块组成。

## 安装

1. 下载本仓库的 ZIP 并解压，或把仓库克隆到本地。
2. 打开 DSH 的「插件」页面，选择「添加插件」，指向包含 `package.json` 的目录。
3. 启用「上下文裁剪 Context Trim」，然后打开或新建一个会话。

按钮应出现在「PTC 模式」按钮右侧；新会话在输入区，会话开始后随 PTC 模式标签显示在会话 Header。

## 使用

1. 点击「上下文裁剪」按钮打开设置弹层。
2. 按需设置：
   - **启用上下文裁剪**：开启后按下方策略裁剪后续轮次；默认关闭。
   - **SessionPrompt（会话提示词）**：只对当前会话生效，最多 20000 字符；内容非空时每轮注入，**不依赖启用开关**。
   - **保留最近轮数**：0–50，默认 0。设为 0 时不保留已完成的旧轮次，只保留当前轮（正在处理的问题与工具调用链）。
   - **更早轮次**：`不记忆（仅计数提示）`（默认）或 `标题索引`。
   - **索引条数上限**：1–50，默认 10，仅在标题索引模式下生效。
3. 点击「保存」。设置会立即写入磁盘，并在下一次请求开始裁剪或注入。

说明：

- 关闭上下文裁剪只会停止后续裁剪，不会还原已经被裁剪掉的旧轮次；SessionPrompt 仍会继续注入。如需查阅旧内容，请查看原始会话记录（原始日志仍完整保留）。
- 当前轮（包括正在进行的工具调用链）始终保留；`keepTurns` 只控制当前轮之前保留多少个已完成的对话轮次。
- 「不记忆」模式仍会留下一条 `〔上下文裁剪〕已裁剪较早的 N 轮对话。` 计数提示，模型知道旧轮次数量，但看不到旧轮次内容。
- 标题索引是对原问题文本的机械截取（每条最多 48 字符），会向模型透露旧问题标题，不是模型生成的摘要。
- SessionPrompt 是每轮追加的 system prompt section，不是 DSH 全局 SystemPrompt，也不会进入自动审批（Auto review）的上下文或改变沙箱/审批结果。
- 更多机制说明见 [docs/DETAIL.md](docs/DETAIL.md)。

## 数据与隐私

- 设置文件位置：`$DSH_HOME/dsh-context-trim/settings.json`；未设置 `DSH_HOME` 时使用 `~/.dsh/dsh-context-trim/settings.json`。
- 设置按 `sessionId` 保存，文件权限为 `0600`；写入采用临时文件加原子重命名。
- 旧版配置里的 `systemPrompt` 字段在读取时兼容映射为 `sessionPrompt`；下一次保存时写入新字段。
- 设置文件无法读取、损坏或写入失败时会返回错误并保留原文件，不会覆盖损坏配置或假装保存成功。
- 插件不发起外部网络请求，不上传会话内容，也不包含遥测或 CDN 资源。
- 读写设置的路由复用 DSH WebServer 的 `auth: 'required'` 鉴权。
- 裁剪只改变模型可见的会话 surface；原始会话事件仍完整保留，因此**不是安全删除、隐私擦除或沙箱隔离**。它也可能让旧的用户授权从模型可见历史中消失，从而影响 Auto review 的自动判断；工作区外写入仍需通过 DSH 自身的沙箱/审批机制，SessionPrompt 不能授予权限或跳过审批。

## 限制

- 只裁剪已经结束的完整对话轮次；当前轮和未配对的工具调用链不会被切断。
- 裁剪区间包含后续追加的系统指令增量时，插件会先追加一个空的 system 占位事件，触发下一次请求重建 SystemPrompt。
- 保留轮数、索引条数、SessionPrompt 长度和请求体大小都有上限；请求体最大 64 KiB。
- 裁剪只在 `agent/pre-step` 触发；遇到损坏或不一致的 surface 时会跳过本次裁剪并记录警告，不阻断请求。
- 本插件提供的是硬裁剪，不提供模型生成的摘要压缩；若需要摘要式连续性，应使用 DSH 原生压缩能力。索引模式只保留问题标题，不保留旧回答正文。

## 开发与测试

项目没有运行时依赖，也不需要构建：

```bash
node --check index.js
node --check client.js
npm test
```

测试使用临时目录，不会写入真实 DSH 配置。

## 目录结构

```text
index.js              Host 插件：裁剪逻辑、设置存储、HTTP 路由、SessionPrompt section
client.js             Web Client：按钮、设置弹层、三个会话槽位
cordis.patch.yml      DSH bundle 入口
locale/*.json         插件列表与详情页的中英文元数据
docs/DETAIL.md        机制与限制说明
test/test.mjs         回归测试
LICENSE               MIT 许可证
```

## 许可证

[MIT](LICENSE) © 2026 Liam1818
