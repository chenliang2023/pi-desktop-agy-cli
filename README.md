# AGY CLI for PI-Desktop

`local.agy-cli` runs the local AGY executable from PI-Desktop. It provides a side-panel chat with AGY, an Agent tool, a background task monitor, model and proxy settings, and an operation skill.

## Before use

1. Log in to AGY locally in a terminal: `agy acp --login`.
2. Choose a default AGY model in PI-Desktop plugin settings.
3. Leave the proxy URL as `http://127.0.0.1:7897`, replace it with the proxy AGY should use, or set it to an empty string for direct connection.
4. Ask the Agent to use the `agy` tool for the requested task. The `agy-operations` skill covers actions and safety checks.

The plugin refreshes model and proxy settings before each tool call. It never reads or stores OAuth tokens; login remains inside AGY.

## Automatic permissions

Agent and ACP tasks pass `--dangerously-skip-permissions` by default so AGY does not pause for each tool approval. This automatically approves AGY tool requests, including file writes and commands. Use it only for work the user explicitly requested, in the intended workspace, and review the scope. Set `dangerouslySkipPermissions: false` on one call to restore AGY's normal permission prompts. Read-only CLI actions such as `models` do not need the permission-bypass flag.

## Supported actions

The `agy` Agent tool uses a validated action allowlist instead of a shell command string. It covers local prompts and sessions, model and agent listing, help/changelog/update/install, MCP and plugin management, ACP, microphone serving, and remote-control commands. Arguments are passed as separate `spawn` argv entries with `shell: false`.

`run` returns a `jobId` immediately. In the submitting session, use `{ "action": "status", "jobId": "…" }` to check that task, or `{ "action": "status" }` to check the latest one. Use `{ "action": "stop", "jobId": "…" }` to request cancellation. Open **AGY: Antigravity Chat & Tasks** from the command palette to reveal the **Antigravity** tab in the right work pane.

`run` defaults to a one-hour execution budget. Other commands remain synchronous and subject to the host's tool timeout. Only one background job runs at a time. Output is bounded, and the last 20 completed tasks are kept in memory. Closing the panel does not stop the job; reloading or unloading the plugin clears the monitor and does not resume tasks. A permission-denied or empty-output run is not a success, even if AGY exits with code 0.

## Streaming task events

Print-mode actions (`run`, `continue`, `conversation`, `prompt-interactive`) pass `--output-format stream-json`, so AGY reports progress while it works instead of only at the end. The plugin parses that NDJSON into a timeline:

- Each entry carries `kind` (`init`, `tool`, `message`, `error`, `stderr`, `result`, `exit`, `notice`), `title`, `state` (`ACTIVE` / `DONE` / `ERROR`), `seq` and a timestamp. Tool entries also carry `args` (the arguments AGY passed), `output` (what the tool returned) and `durationSeconds` as reported by AGY.
- `status` returns `events`, `eventCount`, `toolCount`, `errorCount`, `usage` and `reported`, plus an `[events]` digest in `text`. Pass `since: <last seq>` to fetch only new events. Repeated updates to one step collapse into a single entry with its latest state.
- The **Tasks** tab renders that timeline live: tool name, arguments, returned output, per-step duration, and error text, with counters for tool calls, events, errors and tokens. **MD** and **Raw** still show the plain task output.
- The event log keeps 400 entries and reports `droppedEvents` beyond that. Arguments and tool output are length-bounded and credential-redacted.
- Pass `outputFormat: "text"` or `"json"` to opt out of the event stream. Subcommands such as `models` and `help` keep their native output.
- An AGY `result.status` of `ERROR` marks the task failed even when the process exits with code 0.

## Side-panel chat

The **Chat** tab talks to a persistent local AGY session over `--input-format stream-json --output-format stream-json`. Each message is one turn in the same conversation, so follow-up questions keep context. Replies stream in as AGY emits `step_update` deltas, and the panel shows the tools AGY used, elapsed time, and token usage reported by AGY.

- The model picker lists the account's models. The shipped catalog is a snapshot of `agy models`; the refresh button pulls the live list and marks it as live. Selecting a model starts a fresh session with that model.
- Chat and background jobs are separate AGY processes and can run at the same time. The chat session is idle-closed after 15 minutes, and a single turn is capped at 10 minutes.
- Chat always passes `--dangerously-skip-permissions`, so AGY can act without pausing. Send only work you want it to perform in the current workspace.
- **New chat** clears the transcript and ends the session. The stop button cancels the current turn. Nothing is persisted: reloading or unloading the plugin discards the transcript.

The panel also offers compact density, Markdown or raw text, follow-newest, ambient motion, and a completion chime. All of them are local view preferences.

## Safety boundary

- The panel can chat with AGY, and inspect or stop tasks across sessions. The event timeline renders tool names, arguments and output as plain text; the Markdown preview escapes HTML, cannot open links, and does not load images. Diagnostics remain plain text. The plugin provides no HTTP API or reverse proxy.
- The plugin invokes only the local `agy` executable and does not expose the account to another client.
- The executable path is auto-detected; commands are spawned without a shell.
- Workspace paths passed through `addDir`, plugin targets, log paths, and ACP directories are confined to the current workspace.
- Output is length-limited and common tokens, API keys, and proxy credentials are redacted.
- The AGY process has the local account's capabilities. Automatic approval can allow AGY to change files or local configuration, so review prompts and workspace scope carefully.
- The proxy is an outbound setting for the local AGY process, not a reverse proxy.

## Development

```powershell
node --test agy-cli/tests/*.test.cjs
node --check agy-cli/main.js
```

Use PI-Desktop `PluginCheck` and `PluginPack` with `directory: "agy-cli"`. Version `0.5.0` requires PI-Desktop `>=0.22.0`. Permissions are unchanged from `0.3.0` (`agent.tool.register`, `agent.prompt.inject`, `ui.view`).

Markdown previews use `renderer/markdown.js`, a small renderer shipped with the panel. It escapes HTML before emitting its own tags, drops link targets and images, and needs no third-party package.
