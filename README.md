# dsh-context-trim

DeepSeek Harness（DSH）的「上下文裁剪」插件。每个会话只把最近 N 轮对话送入模型上下文；更早的轮次可以直接丢弃，也可以替换成一段紧凑的问题标题索引。

Context Trim is a DeepSeek Harness plugin that keeps only the latest N turns in model context. Older turns are either dropped or replaced by a compact index of earlier questions. Settings are stored per session.

## 功能

- 在 PTC 模式按钮旁提供「上下文裁剪」按钮，点击即可打开设置弹层。
- 只保留最近 N 轮完整对话，当前轮（包括工具调用链）始终保留。
- 两种裁剪策略：**标题索引**（默认）和 **不记忆**。
- 为每个会话单独保存一份 SystemPrompt，在下一次请求时注入。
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
2. 打开顶部开关，然后按需设置：
   - **会话 SystemPrompt**：只对当前会话生效，最多 20000 字符。
   - **保留最近轮数**：0–50，默认 1。设为 0 时不保留已完成的旧轮次，只保留当前轮（正在处理的问题与工具调用链）。
   - **更早轮次**：`标题索引` 或 `不记忆`。
   - **索引条数上限**：1–50，默认 10，仅在标题索引模式下生效。
3. 点击「保存」。设置会立即写入磁盘，并在下一次请求开始裁剪或注入。

说明：

- 关闭上下文裁剪只会停止后续裁剪，不会还原已经被裁剪掉的旧轮次；如需查阅旧内容，请查看原始会话记录（原始日志仍完整保留）。
- 当前轮（包括正在进行的工具调用链）始终保留；`keepTurns` 只控制当前轮之前保留多少个已完成的对话轮次。
- 标题索引是对原问题文本的机械截取（每条最多 48 字符），不是模型生成的摘要。
- 更多机制说明见 [docs/DETAIL.md](docs/DETAIL.md)。

## 数据与隐私

- 设置文件位置：`$DSH_HOME/dsh-context-trim/settings.json`；未设置 `DSH_HOME` 时使用 `~/.dsh/dsh-context-trim/settings.json`。
- 设置按 `sessionId` 保存，文件权限为 `0600`；写入采用临时文件加原子重命名。
- 设置文件无法读取、损坏或写入失败时会返回错误并保留原文件，不会覆盖损坏配置或假装保存成功。
- 插件不发起外部网络请求，不上传会话内容，也不包含遥测或 CDN 资源。
- 读写设置的路由复用 DSH WebServer 的 `auth: 'required'` 鉴权。

## 限制

- 只裁剪已经结束的完整对话轮次；当前轮和未配对的工具调用链不会被切断。
- 裁剪区间包含后续追加的系统指令增量时，插件会先追加一个空的 system 占位事件，触发下一次请求重建 SystemPrompt。
- 保留轮数、索引条数、SystemPrompt 长度和请求体大小都有上限；请求体最大 64 KiB。
- 裁剪只在 `agent/pre-step` 触发；遇到损坏或不一致的 surface 时会跳过本次裁剪并记录警告，不阻断请求。
- 目前没有模型生成的摘要；索引模式只保留问题标题，不保留旧回答正文。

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
index.js              Host 插件：裁剪逻辑、设置存储、HTTP 路由、SystemPrompt section
client.js             Web Client：按钮、设置弹层、三个会话槽位
cordis.patch.yml      DSH bundle 入口
locale/*.json         插件列表与详情页的中英文元数据
docs/DETAIL.md        机制与限制说明
test/test.mjs         回归测试
LICENSE               MIT 许可证
```

## 许可证

[MIT](LICENSE) © 2026 Liam1818
