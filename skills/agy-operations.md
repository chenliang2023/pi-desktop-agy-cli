---
name: agy-operations
description: Chat with local AGY in the side panel, run local AGY development tasks, read their streamed tool calls, timings and errors by job ID, and perform supported AGY operations.
---

# AGY 操作指南

先在本机登录 AGY。用 `ToolSearch` 激活 `plugin_local_agy_cli_agy`，通过 `action` 调用，不拼接 shell 命令。下表覆盖插件工具的全部动作及实际转发的参数，不代表 AGY 原生 CLI 的所有入口都适合无头调用。未使用的可选参数省略；不要填写占位值。侧栏对话是面板功能，不经过这个工具。

## 模型、权限与超时

- `model` 不传时采用插件设置；显式传入时仅覆盖本次。下拉列表中的模型标识优先，插件不会为这些模型再传 `effort`。例如选 `gemini-4-neon-high` 就请求 High，不会被 `effort: "medium"` 降档。`models` 返回账号当前可用列表，不代表每个模型都已实测。内置目录是 `agy models` 的快照，可能落后；需要确认当前账号可用模型时调 `models`，或在面板模型选择器里点刷新。
- `proxyUrl` 默认 `http://127.0.0.1:7897`，空字符串表示直连。不要把 token、密码或代理凭据放进调用参数、提示词或日志。
- Agent/ACP 默认自动批准 AGY 工具请求，可能读写文件或运行命令。确认任务、目录和交付物范围；单次传 `dangerouslySkipPermissions: false` 恢复 AGY 权限检查。无头调用不能弹窗时，未获许可的动作可能被拒绝。`mode: "auto"` 和自动批准是不同的控制。
- `timeoutSeconds` 控制子进程时限（1–3600 秒，`run` 默认 3600，其他命令默认 600）。`printTimeout` 控制 AGY 单轮时限（1–21600 秒，`run` 未指定时与 `timeoutSeconds` 一致）；先到的限制生效。其他同步命令仍受宿主约 110 秒预算约束。
- 同一插件实例一次只跑一个后台任务。侧栏对话是独立进程，可与后台任务同时进行。

## 流式任务事件

`run`、`continue`、`conversation`、`prompt-interactive` 默认加 `--output-format stream-json`，AGY 边跑边发事件，插件解析成时间线：

- 每条事件带 `kind`（`init` / `tool` / `message` / `error` / `stderr` / `result` / `exit` / `notice`）、`title`、`state`（`ACTIVE` / `DONE` / `ERROR`）、`seq` 和时间戳。工具事件另带 `args`（AGY 的工具参数）、`output`（工具返回）、`durationSeconds`（AGY 报告的该步耗时）。
- `status` 返回 `events`、`eventCount`、`toolCount`、`errorCount`、`usage`、`reported`，`text` 里附 `[events]` 摘要。传 `since: <上次最大 seq>` 只取新事件；不传则给完整时间线。
- 汇报进度时按事件说事实：调了哪个工具、参数是什么、耗时多少、哪一步报错。不要编百分比。同一步骤的多次增量会合并成一条，只保留最新状态。
- 事件日志上限 400 条，超出后丢弃最早的并累加 `droppedEvents`；工具输出和参数按长度截断并做凭据脱敏。
- 传 `outputFormat: "text"` 或 `"json"` 可关闭事件流，退回整段输出。`models`、`help` 等子命令不受影响，仍是原生输出。
- AGY 报告 `result.status = ERROR` 时任务判为 `failed`，即使进程退出码为 0。

## 查询后台任务

用户问“AGY 任务还在跑吗”“进度怎样”“结果出来了吗”时，先调用 `status` 读取实际状态。查询不会启动或停止任务。

- 已知 ID：`{"action":"status","jobId":"<run 返回的实际 jobId>"}`。启动后先把真实 `jobId` 告诉用户；`run` 返回 ID 不等于任务已完成。
- 没有 ID：`{"action":"status"}`，优先查当前会话正在运行的任务，否则查最近结束的任务。返回 `idle` 表示本会话没有任务记录；查不到指定 ID 时，不要猜测结果或重新提交。
- `starting`、`running`、`stopping` 都还没结束。按事件流报告实际进展：正在跑哪个工具、已完成哪些步骤、各步耗时、有没有报错；不编进度百分比，也不密集轮询。`succeeded` 后汇报结果，涉及文件时核对交付物；`failed`、`timed_out`、`stopped`、`aborted` 按实际状态汇报，必要时附退出码、错误事件或 `stderr`。`ok: true` 只表示查询成功。
- 用户明确要求停止时，用确切 ID 调 `stop`，再用同一 ID 查询是否真的停下。聊天只能查、停本会话任务；命令面板的 **AGY: Antigravity Chat & Tasks** 会打开右侧 **Antigravity** 页签，显示整个插件实例的任务。
- 关闭侧栏不会停任务。插件重载、卸载或退出 PI-Desktop 后不续跑；最近 20 条已结束任务只保留在内存中。

## 侧栏直接对话

右侧 **Antigravity** 面板的 **对话** 页签直接与本机 AGY 会话交流，走 `--input-format stream-json --output-format stream-json`，多轮共享上下文。用户说"在侧边栏和 AGY 聊"时，引导他打开该页签，不要改用 `run` 代替。

- 每条消息是一轮，回复按 AGY 的 `step_update` 增量流式显示，并展示用到的工具、耗时和 AGY 报告的 token 用量。
- 模型选择器切换模型会新建会话；点刷新从 AGY 拉取实时列表。会话空闲 15 分钟自动关闭，单轮上限 10 分钟。
- 对话固定自动批准工具请求，可能读写文件或执行命令。让用户确认任务与目录范围。
- **新会话** 清空记录并结束会话；停止按钮取消当前轮。记录不持久化，插件重载即丢失。
- Agent 侧要查面板对话内容时没有对应工具动作；请用户直接在面板查看，不要臆测对话内容。

## 动作索引

| `action` | 原生入口或用途 | 专用参数 |
| --- | --- | --- |
| `run` | `agy --print`，后台返回任务 ID，默认流式事件 | 必填 `prompt`；另见会话参数 |
| `prompt-interactive` | `agy --prompt-interactive` | 必填 `prompt`；另见会话参数；无交互终端时不要用它等待后续输入 |
| `continue` | `agy --continue` | 会话参数；不接收新 `prompt` |
| `conversation` | `agy --conversation` | 必填 `conversationId`；另见会话参数 |
| `models` | `agy models` | 无 |
| `agents` | `agy agent`（CLI 也支持 `agy agents`） | 无 |
| `help` | `agy help` | `topic`：子命令名 |
| `changelog` | `agy changelog` | 无 |
| `install` | `agy install`，修改本机 CLI 环境 | `installDir`、`skipAliases`、`skipPath` |
| `update` | `agy update` | 无 |
| `mcp-list` | `agy mcp list` | 无 |
| `mcp-add` | `agy mcp add` | 必填 `name`、`commandOrUrl`；可选 `type`（`stdio` / `http`）、`mcpArgs`、`env`、`headers`（后三项均为字符串数组；不要传凭据） |
| `mcp-remove` | `agy mcp remove` | 必填 `name` |
| `mcp-enable` | `agy mcp enable` | 必填 `name` |
| `mcp-disable` | `agy mcp disable` | 必填 `name` |
| `plugin-list` | `agy plugin list` | `json` |
| `plugin-import` | `agy plugin import` | `source`（当前实现把非 URL 值当工作区路径；原生来源别名请在终端使用） |
| `plugin-install` | `agy plugin install` | 必填 `target`（工作区路径或 URL；原生市场简写请在终端使用） |
| `plugin-uninstall` | `agy plugin uninstall` | 必填 `name` |
| `plugin-enable` | `agy plugin enable` | 必填 `name` |
| `plugin-disable` | `agy plugin disable` | 必填 `name` |
| `plugin-validate` | `agy plugin validate` | `target`（默认当前目录）、`strict`、`json` |
| `plugin-link` | `agy plugin link` | 必填 `marketplace`、`target` |
| `remote-status` | `agy remote-control status` | 无 |
| `remote-start` | `agy remote-control start` | `name`、`session` |
| `remote-stop` | `agy remote-control stop` | 无 |
| `mic-serve` | `agy mic-serve` | 无；涉及麦克风，不能作为常规诊断启动 |
| `acp` | `agy acp` | 见 ACP 参数；本工具不提供交互式 ACP stdin，登录和持久 ACP 客户端使用本机终端 |
| `status` | 插件任务状态、事件时间线及输出 | `jobId`（不传则查当前会话最近的任务）、`since`（只取该 seq 之后的新事件） |
| `stop` | 请求停止任务 | 必填 `jobId`；只停止获得授权的任务 |

所有启动进程的动作可用 `timeoutSeconds`。安装、更新、配置修改和远程服务操作须与用户明确授权的范围一致。路径参数以当前工作区为基准，插件检查路径是否在工作区内，但工作目录不是 AGY 的系统权限隔离边界。

## 会话参数

- 字符串：`model`、`agent`、`project`、`logFile`；`jsonSchema` 和 `settingsJson` 是合法 JSON 字符串，分别对应 `--json-schema` 和 `--settings`。
- 枚举：`effort`（`low` / `medium` / `high` / `xhigh` / `max`）、`mode`（`accept-edits` / `auto` / `plan`）、`outputFormat`（`text` / `json` / `stream-json`，打印类任务默认 `stream-json`）、`inputFormat`（`text` / `stream-json`）。插件不提供 NDJSON 输入流，不要用 `inputFormat: "stream-json"` 发普通任务。
- 路径数组：`addDir`。布尔值：`sandbox`、`remoteAgent`、`remoteControl`、`disableSlashCommands`、`dangerouslySkipPermissions`。代码还识别 `newProject`，但当前工具 schema 未声明它，不把它当作可用工具参数。
- 整数：`printTimeout`（秒）。

## ACP 参数

- 字符串：`agent`、`appDataDir`、`cliDirName`、`cliLogFile`、`cloudCodeEndpoint`、`geminiDir`、`overrideUserAgentName`。不要替换用户的登录端点或认证方式；通常保留默认值。
- 路径数组：`addDir`。整数：`ideMcpPort`（0–65535）。
- 布尔值：`login`、`dangerouslySkipPermissions`、`disableTelemetry`、`includeDefaultCustomizations`、`isGoogle3Workspace`、`processPerSession`、`sandbox`、`stdio`、`useStubbyAuth`、`worker`。`login` 需要终端交互；不在插件里代办账号登录。
