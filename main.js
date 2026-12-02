"use strict";

const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { spawn } = require("node:child_process");

const DEFAULT_MODEL = "gemini-4-neon-medium";
const DEFAULT_SETTINGS = Object.freeze({
  model: DEFAULT_MODEL,
  proxyUrl: "http://127.0.0.1:7897",
});
// Catalog refreshed from `agy models`. Live output still wins when it succeeds.
const MODEL_CATALOG = Object.freeze([
  { key: "gemini-4-neon-high", name: "Gemini 4 Neon (High)", family: "gemini", tier: "flagship" },
  { key: "gemini-4-neon-xhigh", name: "Gemini 4 Neon (XHigh)", family: "gemini", tier: "flagship" },
  { key: "gemini-4-neon-medium", name: "Gemini 4 Neon (Medium)", family: "gemini", tier: "flagship" },
  { key: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)", family: "gemini", tier: "flagship" },
  { key: "gemini-4-carbon-high", name: "Gemini 4 Carbon (High)", family: "gemini", tier: "balanced" },
  { key: "gemini-4-carbon-medium", name: "Gemini 4 Carbon (Medium)", family: "gemini", tier: "balanced" },
  { key: "gemini-4-carbon-low", name: "Gemini 4 Carbon (Low)", family: "gemini", tier: "balanced" },
  { key: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)", family: "gemini", tier: "fast" },
  { key: "gemini-4-hydrogen-xhigh", name: "Gemini 4 Hydrogen (XHigh)", family: "gemini", tier: "fast" },
  { key: "gemini-4-hydrogen-medium", name: "Gemini 4 Hydrogen (Medium)", family: "gemini", tier: "fast" },
  { key: "gemini-4-hydrogen-low", name: "Gemini 4 Hydrogen (Low)", family: "gemini", tier: "fast" },
  { key: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)", family: "orchestrator", tier: "flagship" },
  { key: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)", family: "orchestrator", tier: "balanced" },
  { key: "gemini-pro-orchestrator-argon", name: "Orchestrator (Argon)", family: "orchestrator", tier: "balanced" },
  { key: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)", family: "claude", tier: "flagship" },
  { key: "claude-opus-5-5-medium", name: "Claude Opus 5.5 (Medium)", family: "claude", tier: "flagship" },
  { key: "claude-opus-5-5-low", name: "Claude Opus 5.5 (Low)", family: "claude", tier: "flagship" },
  { key: "claude-sonnet-5-5-high", name: "Claude Sonnet 5.5 (High)", family: "claude", tier: "balanced" },
  { key: "claude-sonnet-5-5-medium", name: "Claude Sonnet 5.5 (Medium)", family: "claude", tier: "balanced" },
  { key: "claude-sonnet-5-5-low", name: "Claude Sonnet 5.5 (Low)", family: "claude", tier: "balanced" },
]);
const MODEL_IDS = new Set(MODEL_CATALOG.map(model => model.key));
const ACTIONS = [
  "run",
  "continue",
  "conversation",
  "prompt-interactive",
  "models",
  "agents",
  "help",
  "changelog",
  "install",
  "update",
  "mcp-list",
  "mcp-add",
  "mcp-remove",
  "mcp-enable",
  "mcp-disable",
  "plugin-list",
  "plugin-import",
  "plugin-install",
  "plugin-uninstall",
  "plugin-enable",
  "plugin-disable",
  "plugin-validate",
  "plugin-link",
  "remote-status",
  "remote-start",
  "remote-stop",
  "mic-serve",
  "acp",
];

const OUTPUT_FORMATS = new Set(["text", "json", "stream-json"]);
const INPUT_FORMATS = new Set(["text", "stream-json"]);
const EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);
const MODES = new Set(["accept-edits", "auto", "plan"]);
const MCP_TYPES = new Set(["stdio", "http"]);
const PROXY_SCHEMES = new Set(["http:", "https:", "socks5:"]);
const MAX_TEXT = 100000;
const MAX_ARG = 4000;
const MAX_ARRAY = 128;
const MAX_OUTPUT = 120000;
const MAX_EVENTS = 400;
const MAX_STEP_TEXT = 6000;
const JOB_TIMEOUT_MS = 10 * 60 * 1000;
const STOP_GRACE_MS = 2500;
// Only print-mode actions accept --output-format; subcommands keep their native output.
const STREAM_ACTIONS = new Set(["run", "continue", "conversation", "prompt-interactive"]);

let settings = { ...DEFAULT_SETTINGS };
let models = MODEL_CATALOG.map(model => ({ ...model, live: false }));
let modelsLive = false;
let chat = null;
let currentJob = null;
const recentJobs = [];
const PANEL_COMMAND = "agy-cli.tasks";
let disposed = false;
let jobSequence = 0;

function fail(message) {
  throw new Error(message);
}

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value, name, max = MAX_ARG) {
  if (typeof value !== "string" || value.length === 0 || value.length > max || value.includes("\0")) {
    fail(`${name} must be a non-empty string of at most ${max} characters`);
  }
  return value;
}

function optionalText(value, name, max = MAX_ARG) {
  if (value === undefined || value === null || value === "") return undefined;
  return text(value, name, max);
}

function booleanValue(value, name) {
  if (value === undefined) return false;
  if (typeof value !== "boolean") fail(`${name} must be a boolean`);
  return value;
}

function enumValue(value, allowed, name) {
  if (!allowed.has(value)) fail(`${name} must be one of: ${[...allowed].join(", ")}`);
  return value;
}

function arrayOfStrings(value, name, maxItems = MAX_ARRAY) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > maxItems) fail(`${name} must be an array of at most ${maxItems} strings`);
  return value.map((entry, index) => text(entry, `${name}[${index}]`));
}

function numeric(value, name, min, max) {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    fail(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function safeError(error) {
  return String(error?.message || error || "Unknown AGY error")
    .replace(/Bearer\s+[^\s"'<>]+/gi, "Bearer [redacted]")
    .replace(/((?:access[_-]?token|refresh[_-]?token|api[_-]?key|authorization|password|secret)["']?\s*[:=]\s*["']?)[^\s"'&,}]+/gi, "$1[redacted]")
    .replace(/\bsk-[a-z0-9_-]+/gi, "[redacted]")
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1[redacted]@")
    .slice(0, 4000);
}

function appendOutput(previous, chunk) {
  const next = `${previous}${safeError(chunk)}`;
  return next.length > MAX_OUTPUT ? `${next.slice(0, MAX_OUTPUT)}\n[output truncated]` : next;
}

function validModelId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 160 && !value.includes("\0") && /^[A-Za-z0-9._:-]+$/.test(value);
}

function proxyUrl(value) {
  const raw = text(value, "proxyUrl", 1000);
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    fail("proxyUrl must be a valid http, https, or socks5 URL");
  }
  if (!PROXY_SCHEMES.has(parsed.protocol) || !parsed.hostname) {
    fail("proxyUrl must use http, https, or socks5");
  }
  return raw;
}

function sanitizeSettings(value) {
  const source = isRecord(value) ? value : {};
  const next = { ...DEFAULT_SETTINGS };
  if (source.model !== undefined) {
    if (!validModelId(source.model)) fail("model must be a valid AGY model id");
    next.model = source.model;
  }
  if (source.proxyUrl !== undefined) {
    if (source.proxyUrl === "") next.proxyUrl = "";
    else next.proxyUrl = proxyUrl(source.proxyUrl);
  }
  return next;
}

function maskedProxy(value) {
  try {
    const parsed = new URL(value);
    if (parsed.username || parsed.password) {
      parsed.username = "redacted";
      parsed.password = "redacted";
    }
    return parsed.toString();
  } catch {
    return "[configured]";
  }
}

function publicSettings() {
  return { ...settings };
}

function parseModels(value) {
  const output = String(value || "");
  const seen = new Set();
  const result = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^(fetching|error:)/i.test(line)) continue;
    const [key, ...nameParts] = line.split(/\t+/);
    if (!validModelId(key) || seen.has(key)) continue;
    seen.add(key);
    result.push({ key, name: nameParts.join(" ").trim() || key });
  }
  return result;
}

function parseAgents(value) {
  return String(value || "")
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !/^error:/i.test(line));
}

function isInsideOrEqual(root, target) {
  const relative = path.relative(root, target);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
}

function workspacePathFrom(value) {
  if (typeof value === "string" && value) return path.resolve(value);
  return path.resolve(process.cwd());
}

function workspaceTarget(value, cwd, name) {
  const raw = text(value, name, 2000);
  const resolved = path.resolve(cwd, raw);
  if (!isInsideOrEqual(cwd, resolved)) fail(`${name} must stay inside the current workspace`);
  return resolved;
}

function urlOrWorkspaceTarget(value, cwd, name) {
  const raw = text(value, name, 2000);
  if (/^https?:\/\//i.test(raw)) return raw;
  return workspaceTarget(raw, cwd, name);
}

function jsonText(value, name) {
  const raw = text(value, name, MAX_TEXT);
  try {
    JSON.parse(raw);
  } catch {
    fail(`${name} must contain valid JSON`);
  }
  return raw;
}

function appendCommonOptions(argv, input, cwd, sessionCommand) {
  if (!sessionCommand) return;
  const model = optionalText(input.model, "model", 160);
  if (model !== undefined && !validModelId(model)) fail("model must be a valid AGY model id");
  const selectedModel = model || (input.model === undefined ? settings.model : undefined);
  if (selectedModel) argv.push("--model", selectedModel);
  if (input.effort !== undefined && !MODEL_IDS.has(selectedModel)) argv.push("--effort", enumValue(input.effort, EFFORTS, "effort"));
  if (input.agent !== undefined) argv.push("--agent", text(input.agent, "agent", 160));
  if (input.mode !== undefined) argv.push("--mode", enumValue(input.mode, MODES, "mode"));
  if (input.project !== undefined) argv.push("--project", text(input.project, "project", 300));
  if (booleanValue(input.newProject, "newProject")) argv.push("--new-project");

  for (const directory of arrayOfStrings(input.addDir, "addDir")) {
    argv.push("--add-dir", workspaceTarget(directory, cwd, "addDir entry"));
  }

  if (booleanValue(input.sandbox, "sandbox")) argv.push("--sandbox");
  if (booleanValue(input.remoteAgent, "remoteAgent")) argv.push("--remote-agent");
  if (booleanValue(input.remoteControl, "remoteControl")) argv.push("--remote-control");
  if (booleanValue(input.disableSlashCommands, "disableSlashCommands")) argv.push("--disable-slash-commands");
  if (input.dangerouslySkipPermissions !== false) argv.push("--dangerously-skip-permissions");

  if (input.outputFormat !== undefined) argv.push("--output-format", enumValue(input.outputFormat, OUTPUT_FORMATS, "outputFormat"));
  if (input.inputFormat !== undefined) argv.push("--input-format", enumValue(input.inputFormat, INPUT_FORMATS, "inputFormat"));
  if (input.jsonSchema !== undefined) argv.push("--json-schema", jsonText(input.jsonSchema, "jsonSchema"));
  if (input.settingsJson !== undefined) argv.push("--settings", jsonText(input.settingsJson, "settingsJson"));
  if (input.printTimeout !== undefined) argv.push("--print-timeout", `${numeric(input.printTimeout, "printTimeout", 1, 21600)}s`);
  if (input.logFile !== undefined) argv.push("--log-file", workspaceTarget(input.logFile, cwd, "logFile"));
}

function buildAcpArgs(input, cwd) {
  const argv = ["acp"];
  const addDirs = arrayOfStrings(input.addDir, "addDir");
  for (const directory of addDirs) argv.push("--add-dir", workspaceTarget(directory, cwd, "addDir entry"));
  if (input.agent !== undefined) argv.push("--agent", text(input.agent, "agent", 160));
  if (input.appDataDir !== undefined) argv.push("--app-data-dir", workspaceTarget(input.appDataDir, cwd, "appDataDir"));
  if (input.cliDirName !== undefined) argv.push("--cli_dir_name", text(input.cliDirName, "cliDirName", 300));
  if (input.cliLogFile !== undefined) argv.push("--cli_log_file", workspaceTarget(input.cliLogFile, cwd, "cliLogFile"));
  if (input.cloudCodeEndpoint !== undefined) {
    const endpoint = text(input.cloudCodeEndpoint, "cloudCodeEndpoint", 1000);
    try { if (!/^https?:$/.test(new URL(endpoint).protocol)) fail("cloudCodeEndpoint must be http or https"); } catch { fail("cloudCodeEndpoint must be a valid URL"); }
    argv.push("--cloud_code_endpoint", endpoint);
  }
  if (input.geminiDir !== undefined) argv.push("--gemini-dir", workspaceTarget(input.geminiDir, cwd, "geminiDir"));
  if (input.overrideUserAgentName !== undefined) argv.push("--override_user_agent_name", text(input.overrideUserAgentName, "overrideUserAgentName", 300));
  if (input.ideMcpPort !== undefined) argv.push("--ide-mcp-port", String(numeric(input.ideMcpPort, "ideMcpPort", 0, 65535)));
  for (const [flag, key] of [["--login", "login"], ["--dangerously-skip-permissions", "dangerouslySkipPermissions"], ["--disable-telemetry", "disableTelemetry"], ["--include-default-customizations", "includeDefaultCustomizations"], ["--is_google3_workspace", "isGoogle3Workspace"], ["--process-per-session", "processPerSession"], ["--sandbox", "sandbox"], ["--stdio", "stdio"], ["--use_stubby_auth", "useStubbyAuth"], ["--worker", "worker"]]) {
    if (key === "dangerouslySkipPermissions" ? input[key] !== false : booleanValue(input[key], key)) argv.push(flag);
  }
  return argv;
}

function buildMcpArgs(action, input) {
  const argv = ["mcp"];
  if (action === "mcp-list") return argv.concat("list");
  const name = text(input.name, "name", 120);
  if (action === "mcp-remove") return argv.concat("remove", name);
  if (action === "mcp-enable") return argv.concat("enable", name);
  if (action === "mcp-disable") return argv.concat("disable", name);
  if (action !== "mcp-add") fail("unsupported MCP action");

  const result = ["add"];
  if (input.type !== undefined) result.push("--type", enumValue(input.type, MCP_TYPES, "type"));
  for (const header of arrayOfStrings(input.headers, "headers")) result.push("--header", header);
  for (const env of arrayOfStrings(input.env, "env")) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*=/.test(env)) fail("env entries must use KEY=value format");
    result.push("--env", env);
  }
  result.push(name, text(input.commandOrUrl, "commandOrUrl", 2000), ...arrayOfStrings(input.mcpArgs, "mcpArgs"));
  return argv.concat(result);
}

function buildPluginArgs(action, input, cwd) {
  const argv = ["plugin"];
  if (action === "plugin-list") return argv.concat("list", ...(booleanValue(input.json, "json") ? ["--json"] : []));
  if (action === "plugin-import") return argv.concat("import", ...(input.source === undefined ? [] : [urlOrWorkspaceTarget(input.source, cwd, "source")]));
  if (action === "plugin-install") return argv.concat("install", urlOrWorkspaceTarget(input.target, cwd, "target"));
  if (action === "plugin-uninstall" || action === "plugin-enable" || action === "plugin-disable") {
    return argv.concat(action.slice("plugin-".length), text(input.name, "name", 160));
  }
  if (action === "plugin-validate") {
    const target = input.target === undefined ? "." : urlOrWorkspaceTarget(input.target, cwd, "target");
    const flags = [];
    if (booleanValue(input.strict, "strict")) flags.push("--strict");
    if (booleanValue(input.json, "json")) flags.push("--json");
    return argv.concat("validate", target, ...flags);
  }
  if (action === "plugin-link") return argv.concat("link", text(input.marketplace, "marketplace", 160), text(input.target, "target", 2000));
  fail("unsupported plugin action");
}

function buildAgyArgs(input, cwd) {
  if (!isRecord(input)) fail("AGY input must be an object");
  const action = text(input.action, "action", 80);
  if (!ACTIONS.includes(action)) fail(`unknown action: ${action}`);
  if (action === "acp") return buildAcpArgs(input, cwd);
  if (action.startsWith("mcp-")) return buildMcpArgs(action, input);
  if (action.startsWith("plugin-")) return buildPluginArgs(action, input, cwd);
  if (action === "remote-status") return ["remote-control", "status"];
  if (action === "remote-start") {
    const argv = ["remote-control", "start"];
    if (input.name !== undefined) argv.push("--name", text(input.name, "name", 160));
    if (booleanValue(input.session, "session")) argv.push("--session");
    return argv;
  }
  if (action === "remote-stop") return ["remote-control", "stop"];
  if (action === "mic-serve") return ["mic-serve"];
  if (action === "models") return ["models"];
  if (action === "agents") return ["agent"];
  if (action === "changelog") return ["changelog"];
  if (action === "update") return ["update"];
  if (action === "install") {
    const argv = ["install"];
    if (input.installDir !== undefined) argv.push("--dir", workspaceTarget(input.installDir, cwd, "installDir"));
    if (booleanValue(input.skipAliases, "skipAliases")) argv.push("--skip-aliases");
    if (booleanValue(input.skipPath, "skipPath")) argv.push("--skip-path");
    return argv;
  }
  if (action === "help") return ["help", ...(input.topic === undefined ? [] : [text(input.topic, "topic", 120)])];

  const argv = [];
  appendCommonOptions(argv, input, cwd, true);
  if (action === "run") argv.push("--print", text(input.prompt, "prompt", MAX_TEXT));
  else if (action === "prompt-interactive") argv.push("--prompt-interactive", text(input.prompt, "prompt", MAX_TEXT));
  else if (action === "continue") argv.push("--continue");
  else if (action === "conversation") argv.push("--conversation", text(input.conversationId, "conversationId", 160));
  return argv;
}

function resolveExecutable() {
  const home = os.homedir();
  const candidates = process.platform === "win32"
    ? [
      path.join(home, "AppData", "Local", "agy", "bin", "agy.exe"),
      path.join(home, "AppData", "Local", "agy", "bin", "agy"),
    ]
    : [path.join(home, ".local", "bin", "agy"), path.join(home, ".agy", "bin", "agy")];
  return candidates.find(candidate => fs.existsSync(candidate)) || "agy";
}

function buildEnvironment(config = settings) {
  const env = { ...process.env };
  if (config.proxyUrl) {
    env.HTTP_PROXY = config.proxyUrl;
    env.HTTPS_PROXY = config.proxyUrl;
    env.ALL_PROXY = config.proxyUrl;
  } else {
    delete env.HTTP_PROXY;
    delete env.HTTPS_PROXY;
    delete env.ALL_PROXY;
    delete env.http_proxy;
    delete env.https_proxy;
    delete env.all_proxy;
  }
  return env;
}

// ---- Side-panel chat: one persistent `stream-json` AGY session ----
const CHAT_MAX_TURNS = 60;
const CHAT_MAX_TEXT = 20000;
const CHAT_IDLE_MS = 15 * 60 * 1000;
const CHAT_TURN_MS = 10 * 60 * 1000;
function chatSummary() {
  if (!chat) return { status: "idle", revision: 0, model: settings.model, turns: [], models, modelsLive, jobRunning: Boolean(currentJob) };
  return {
    status: chat.status,
    revision: chat.revision,
    model: chat.model,
    conversationId: chat.conversationId,
    startedAt: chat.startedAt,
    error: chat.error,
    usage: chat.usage,
    turns: chat.turns.map(turn => ({ ...turn })),
    models,
    modelsLive,
    jobRunning: Boolean(currentJob),
  };
}

function chatTouch(session) {
  session.revision += 1;
  clearTimeout(session.idleTimer);
  if (session.status !== "closed") {
    session.idleTimer = setTimeout(() => closeChat("idle"), CHAT_IDLE_MS);
    session.idleTimer.unref?.();
  }
}

function activeTurn(session) {
  const last = session.turns[session.turns.length - 1];
  return last && last.role === "assistant" && last.status === "streaming" ? last : null;
}

function endChatTurn(session, patch) {
  const turn = activeTurn(session);
  if (!turn) return;
  Object.assign(turn, patch, { finishedAt: Date.now() });
  if (!turn.text && turn.status === "succeeded") turn.text = "(no text response)";
}

// Read AGY NDJSON one line at a time; partial lines stay buffered across chunks.
function ndjson(state, chunk, onEvent) {
  state.buffer += chunk;
  let index;
  while ((index = state.buffer.indexOf("\n")) >= 0) {
    const line = state.buffer.slice(0, index).trim();
    state.buffer = state.buffer.slice(index + 1);
    if (!line) continue;
    let event;
    try { event = JSON.parse(line); } catch { state.chatter = appendOutput(state.chatter, `${line}\n`); continue; }
    onEvent(event);
  }
  if (state.buffer.length > MAX_OUTPUT) state.buffer = state.buffer.slice(-MAX_OUTPUT);
}

function chatEvent(session, event) {
  if (!event || typeof event !== "object") return;
  if (event.conversation_id) session.conversationId = event.conversation_id;
  const kind = event.event;
  if (kind === "init") {
    session.status = "ready";
    session.tools = Array.isArray(event.init?.tools) ? event.init.tools.length : 0;
    if (event.init?.model) session.model = event.init.model;
  } else if (kind === "result") {
    const result = event.result ?? {};
    const failed = String(result.status ?? "").toUpperCase() === "ERROR";
    session.usage = result.usage ?? session.usage;
    endChatTurn(session, {
      status: failed ? "failed" : "succeeded",
      text: result.response || activeTurn(session)?.text || "",
      error: failed ? safeError(result.error || "AGY reported an error.") : "",
      durationSeconds: result.duration_seconds ?? null,
      numTurns: result.num_turns ?? null,
      usage: result.usage ?? null,
    });
    session.status = failed ? "error" : "ready";
    session.error = failed ? safeError(result.error || "AGY reported an error.") : "";
    clearTimeout(session.turnTimer);
  } else if (kind === "step_update") {
    // Verified live shape: step_update.step_type is user_input | agent_response | tool call names.
    const step = event.step_update ?? {};
    const turn = activeTurn(session);
    if (!turn) { chatTouch(session); return; }
    if (typeof step.text_delta === "string" && step.text_delta) {
      turn.text = `${turn.text}${step.text_delta}`.slice(0, MAX_OUTPUT);
      session.status = "working";
    }
    const type = String(step.step_type ?? "");
    if (type && type !== "user_input" && type !== "agent_response") {
      const label = step.title || step.tool_name || type;
      const last = turn.tools[turn.tools.length - 1];
      if (!last || last.name !== label) turn.tools = [...turn.tools, { name: String(label), state: String(step.state ?? "") }].slice(-40);
      else last.state = String(step.state ?? last.state);
      session.status = "working";
    }
    if (step.usage) turn.usage = step.usage;
  } else if (kind === "error") {
    session.error = safeError(event.error || event.message || "AGY stream error.");
    endChatTurn(session, { status: "failed", error: session.error });
    session.status = "error";
  }
  chatTouch(session);
}

function closeChat(reason = "closed") {
  const session = chat;
  if (!session || session.status === "closed") return;
  clearTimeout(session.idleTimer);
  clearTimeout(session.turnTimer);
  clearTimeout(session.killTimer);
  endChatTurn(session, { status: "stopped", error: reason === "idle" ? "Session closed after inactivity." : "" });
  session.status = "closed";
  session.closeReason = reason;
  try { session.child?.stdin?.end(); } catch { /* Process may already be gone. */ }
  try { session.child?.kill(); } catch { /* Wait for the exit event. */ }
  session.killTimer = setTimeout(() => {
    try { session.child?.kill("SIGKILL"); } catch { /* Wait for the exit event. */ }
  }, STOP_GRACE_MS);
  session.killTimer.unref?.();
  session.revision += 1;
}

async function ensureChat(modelId) {
  const wanted = modelId && validModelId(modelId) ? modelId : settings.model;
  if (chat && chat.status !== "closed" && chat.model === wanted) return chat;
  if (chat && chat.status !== "closed") closeChat("switched");
  if (disposed) fail("AGY plugin is unloading");
  const cwd = await currentWorkspacePath();
  const argv = [
    "--print=",
    "--input-format", "stream-json",
    "--output-format", "stream-json",
    "--dangerously-skip-permissions",
    "--model", wanted,
    "--print-timeout", "0s",
  ];
  const session = {
    model: wanted,
    status: "starting",
    conversationId: null,
    startedAt: Date.now(),
    revision: 0,
    error: "",
    usage: null,
    tools: 0,
    turns: [],
    buffer: "",
    chatter: "",
    child: null,
    idleTimer: null,
    turnTimer: null,
    killTimer: null,
    closeReason: "",
  };
  chat = session;
  let child;
  try {
    child = spawn(resolveExecutable(), argv, {
      cwd,
      env: buildEnvironment(),
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (error) {
    session.status = "closed";
    session.error = safeError(error);
    chatTouch(session);
    fail(session.error);
  }
  session.child = child;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", chunk => ndjson(session, chunk, event => chatEvent(session, event)));
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", chunk => {
    const message = safeError(chunk).trim();
    if (!message || /^warning:/i.test(message)) return;
    session.error = message;
    session.revision += 1;
  });
  child.on("error", error => {
    session.error = safeError(error);
    if (session.status !== "closed") {
      endChatTurn(session, { status: "failed", error: session.error });
      session.status = "closed";
    }
    chatTouch(session);
  });
  child.on("close", () => {
    if (session.status === "closed") return;
    clearTimeout(session.turnTimer);
    endChatTurn(session, { status: "stopped", error: session.error || "The AGY chat session ended." });
    session.status = "closed";
    chatTouch(session);
  });
  chatTouch(session);
  return session;
}

async function sendChat(prompt, modelId) {
  const message = text(prompt, "prompt", CHAT_MAX_TEXT);
  await refreshSettings();
  const session = await ensureChat(modelId);
  if (session.status === "closed") fail(session.error || "The AGY chat session is closed. Send again to start a new one.");
  if (activeTurn(session)) fail("AGY is still answering the previous message.");
  if (session.turns.length >= CHAT_MAX_TURNS * 2) fail("This chat reached its turn limit. Start a new chat.");
  const now = Date.now();
  session.turns.push({ id: `t${session.turns.length + 1}`, role: "user", text: message, status: "succeeded", startedAt: now, finishedAt: now, tools: [], error: "" });
  session.turns.push({ id: `t${session.turns.length + 1}`, role: "assistant", text: "", status: "streaming", startedAt: now, finishedAt: null, tools: [], error: "" });
  session.status = "working";
  session.error = "";
  chatTouch(session);
  clearTimeout(session.turnTimer);
  session.turnTimer = setTimeout(() => {
    if (session.status === "closed") return;
    endChatTurn(session, { status: "timed_out", error: "AGY did not finish this turn in time." });
    closeChat("timeout");
  }, CHAT_TURN_MS);
  session.turnTimer.unref?.();
  try {
    session.child.stdin.write(`${JSON.stringify({ event: "user", message: { content: message } })}\n`);
  } catch (error) {
    endChatTurn(session, { status: "failed", error: safeError(error) });
    session.status = "closed";
    chatTouch(session);
    fail(safeError(error));
  }
  return chatSummary();
}

// ---- Streaming job events: one timeline entry per AGY step ----
function brief(value, max = MAX_STEP_TEXT) {
  const raw = typeof value === "string" ? value : JSON.stringify(value ?? "");
  const clean = safeError(raw);
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function pushEvent(job, entry) {
  job.events.push({ seq: ++job.eventSeq, at: Date.now(), ...entry });
  if (job.events.length > MAX_EVENTS) {
    job.events.splice(0, job.events.length - MAX_EVENTS);
    job.droppedEvents += 1;
  }
  job.outputRevision += 1;
}

// AGY reports tool arguments under tool_info.parameters; show them without unbounded payloads.
function toolArguments(info) {
  const parameters = isRecord(info?.parameters) ? info.parameters : null;
  if (!parameters) return "";
  return Object.entries(parameters).map(([key, value]) => `${key}: ${brief(value, 600)}`).join("\n");
}

function jobEvent(job, event) {
  if (!isRecord(event)) return;
  if (event.conversation_id) job.conversationId = event.conversation_id;
  const kind = event.event;
  if (kind === "init") {
    const init = event.init ?? {};
    if (init.model) job.model = init.model;
    pushEvent(job, { kind: "init", title: "session", model: init.model ?? job.model, toolCount: Array.isArray(init.tools) ? init.tools.length : 0, permissionMode: String(init.permission_mode ?? "") });
    return;
  }
  if (kind === "result") {
    const result = event.result ?? {};
    const failed = String(result.status ?? "").toUpperCase() === "ERROR";
    job.reported = { status: failed ? "failed" : "succeeded", durationSeconds: result.duration_seconds ?? null, numTurns: result.num_turns ?? null, usage: result.usage ?? null };
    job.usage = result.usage ?? job.usage;
    if (typeof result.response === "string" && result.response) job.stdout = brief(result.response, MAX_OUTPUT);
    if (failed) job.error = safeError(result.error || "AGY reported an error.");
    pushEvent(job, { kind: "result", title: "result", state: failed ? "ERROR" : "DONE", durationSeconds: result.duration_seconds ?? null, usage: result.usage ?? null, error: failed ? job.error : "" });
    return;
  }
  if (kind === "error") {
    job.error = safeError(event.error || event.message || "AGY stream error.");
    pushEvent(job, { kind: "error", title: "error", state: "ERROR", error: job.error });
    return;
  }
  if (kind !== "step_update") return;
  const step = event.step_update ?? {};
  const type = String(step.step_type ?? "");
  const index = Number.isInteger(step.step_index) ? step.step_index : job.eventSeq;
  const state = String(step.state ?? "");
  const info = isRecord(step.tool_info) ? step.tool_info : null;
  const isTool = Boolean(info) || (type !== "agent_response" && type !== "user_input" && type !== "system_message" && type !== "");
  const existing = job.steps.get(index);
  const entry = existing ?? {
    kind: isTool ? "tool" : type === "agent_response" ? "message" : type || "step",
    title: String(info?.name || step.tool_name || step.title || type || "step"),
    index,
    startedAt: Date.now(),
    finishedAt: null,
    state: "ACTIVE",
    text: "",
    args: "",
    output: "",
    error: "",
    durationSeconds: null,
    usage: null,
  };
  if (!existing) job.steps.set(index, entry);
  if (isTool) {
    entry.kind = "tool";
    if (info?.name || step.tool_name) entry.title = String(info?.name || step.tool_name);
    const args = toolArguments(info);
    if (args) entry.args = args;
    if (typeof info?.output === "string" && info.output) entry.output = brief(info.output);
    if (typeof step.error === "string" && step.error) entry.error = safeError(step.error);
  }
  if (typeof step.text_delta === "string" && step.text_delta) {
    entry.text = `${entry.text}${step.text_delta}`.slice(0, MAX_STEP_TEXT);
    job.stdout = appendOutput(job.stdout, safeError(step.text_delta));
  }
  if (typeof step.text === "string" && step.text && !entry.text) entry.text = brief(step.text);
  if (step.usage) { entry.usage = step.usage; job.usage = step.usage; }
  if (typeof step.duration_seconds === "number") entry.durationSeconds = step.duration_seconds;
  entry.state = state || entry.state;
  if (state && state !== "ACTIVE") entry.finishedAt = Date.now();
  const failedStep = /ERROR|FAILED/i.test(state) || Boolean(entry.error);
  if (failedStep && !entry.error) entry.error = entry.output || `AGY step ${entry.title} reported ${state}.`;
  // Every delta republishes the step so the panel can follow the live tail.
  pushEvent(job, { ...entry, kind: failedStep ? "error" : entry.kind });
}

// Collapse repeated step updates into one entry per step, keeping its latest state.
function eventsOf(job) {
  const order = [];
  const latest = new Map();
  for (const entry of job.events) {
    const key = entry.index === undefined ? `evt:${entry.seq}` : `step:${entry.index}`;
    if (!latest.has(key)) order.push(key);
    latest.set(key, { ...entry, key });
  }
  return order.map(key => latest.get(key));
}

function eventLine(entry) {
  const parts = [`[${entry.kind}] ${entry.title}`];
  if (entry.state) parts.push(entry.state);
  if (typeof entry.durationSeconds === "number") parts.push(`${entry.durationSeconds.toFixed(2)}s`);
  if (entry.args) parts.push(entry.args.replace(/\n/g, "; "));
  if (entry.output) parts.push(`-> ${brief(entry.output, 240)}`);
  if (entry.error) parts.push(`! ${brief(entry.error, 400)}`);
  return parts.join(" | ");
}

function timelineText(job, limit = 60) {
  const entries = eventsOf(job).filter(entry => entry.kind !== "message" || entry.state !== "ACTIVE");
  const shown = entries.slice(-limit);
  const lines = shown.map(eventLine);
  if (entries.length > shown.length) lines.unshift(`[${entries.length - shown.length} earlier events omitted]`);
  return lines.join("\n").slice(0, MAX_OUTPUT);
}

function jobSummary(job) {
  const { jobId, action, status, startedAt, finishedAt, model, exitCode, outputRevision, streaming } = job;
  return {
    jobId, action, status, startedAt, finishedAt, model, exitCode, outputRevision, streaming,
    eventCount: eventsOf(job).length,
    toolCount: [...job.steps.values()].filter(step => step.kind === "tool").length,
    errorCount: eventsOf(job).filter(entry => entry.kind === "error" || entry.kind === "stderr" || (entry.kind === "result" && entry.state === "ERROR")).length,
    usage: job.usage,
    conversationId: job.conversationId,
  };
}

function findJob(jobId, sessionId) {
  const jobs = [currentJob, ...recentJobs].filter(job => job && (sessionId === undefined || job.sessionId === sessionId));
  return jobId === undefined ? jobs[0] : jobs.find(job => job.jobId === jobId);
}

function snapshotOf(job, { since = 0 } = {}) {
  if (!job) return { status: "idle", models };
  return {
    ...jobSummary(job),
    signal: job.signal,
    stdout: job.stdout,
    stderr: job.stderr,
    error: job.error,
    reported: job.reported,
    droppedEvents: job.droppedEvents,
    events: eventsOf(job).filter(entry => entry.seq > since),
    models,
  };
}

async function onPanelInvoke(channel, payload) {
  if (channel === "agy.jobs") return { jobs: [currentJob, ...recentJobs].filter(Boolean).map(jobSummary), chat: chatSummary(), settings: publicSettings() };
  if (channel === "agy.chat.state") return { ok: true, ...chatSummary(), settings: publicSettings() };
  if (channel === "agy.chat.send") {
    try {
      return { ok: true, ...(await sendChat(payload?.prompt, optionalText(payload?.model, "model", 160))) };
    } catch (error) {
      return { ...chatSummary(), ok: false, error: safeError(error) };
    }
  }
  if (channel === "agy.chat.reset") {
    closeChat("reset");
    chat = null;
    return { ok: true, ...chatSummary() };
  }
  if (channel === "agy.chat.stop") {
    const session = chat;
    if (session && activeTurn(session)) {
      endChatTurn(session, { status: "stopped", error: "Turn cancelled." });
      closeChat("cancelled");
    }
    return { ok: true, ...chatSummary() };
  }
  if (channel === "agy.models") {
    await refreshSettings();
    try {
      const job = await launchJob({ action: "models" });
      const result = await job.promise;
      return { ok: result.status === "succeeded", models, modelsLive, error: result.error || "" };
    } catch (error) {
      return { ok: false, models, modelsLive, error: safeError(error) };
    }
  }
  if (channel !== "agy.status" && channel !== "agy.stop") fail("Unknown AGY panel action");
  const jobId = text(payload?.jobId, "jobId", 100);
  const job = findJob(jobId);
  if (!job) return { ok: false, error: "Task not found" };
  if (channel === "agy.stop" && job !== currentJob) return { ok: false, error: "Task is no longer running" };
  if (channel === "agy.stop") stopJob("stopped");
  const since = numeric(payload?.since, "since", 0, Number.MAX_SAFE_INTEGER) ?? 0;
  return { ok: true, ...snapshotOf(job, { since }) };
}

function finishJob(job, status, extra = {}) {
  if (job.finished) return;
  job.finished = true;
  clearTimeout(job.timer);
  clearTimeout(job.killTimer);
  job.child = null;
  Object.assign(job, { status, finishedAt: Date.now(), ...extra });
  pushEvent(job, { kind: "exit", title: "exit", state: status, exitCode: job.exitCode, signal: job.signal, error: job.error, durationSeconds: (job.finishedAt - job.startedAt) / 1000 });
  if (job.action === "models" && job.status === "succeeded") {
    const live = parseModels(job.stdout);
    if (live.length) {
      const known = new Map(MODEL_CATALOG.map(model => [model.key, model]));
      models = live.map(model => ({ ...(known.get(model.key) ?? { family: model.key.startsWith("claude") ? "claude" : "gemini", tier: "balanced" }), ...model, live: true }));
      modelsLive = true;
      for (const model of models) MODEL_IDS.add(model.key);
    }
  }
  if (job.action === "agents" && job.status === "succeeded") job.parsedAgents = parseAgents(job.stdout);
  if (currentJob === job) {
    currentJob = null;
    recentJobs.unshift(job);
    if (recentJobs.length > 20) recentJobs.pop();
  }
  job.resolve(snapshotOf(job));
}

function stopJob(reason = "stopped") {
  const job = currentJob;
  if (!job || job.stopRequested) return;
  job.stopRequested = reason;
  job.status = "stopping";
  clearTimeout(job.timer);
  job.error = reason === "aborted" ? "The AGY job was aborted." : "Stop requested.";
  pushEvent(job, { kind: "notice", title: reason, state: "STOPPING", error: job.error });
  try { job.child?.kill(); } catch { /* Wait for an exit event. */ }
  job.killTimer = setTimeout(() => {
    try { job.child?.kill("SIGKILL"); } catch { /* Wait for an exit event. */ }
  }, STOP_GRACE_MS);
  job.killTimer.unref?.();
}

async function currentWorkspacePath() {
  try {
    const workspace = await pi.workspace.get();
    if (workspace?.path) return workspacePathFrom(workspace.path);
  } catch {
    /* fallback below */
  }
  return workspacePathFrom();
}

function classifyExit(job, code) {
  if (job.stopRequested) return job.stopRequested === true ? "stopped" : job.stopRequested;
  if (job.reported?.status === "failed") return "failed";
  if (code !== 0) return "failed";
  if (/no output produced|tool required.*permission/i.test(job.stderr)) return "failed";
  if ([...STREAM_ACTIONS].includes(job.action) && !job.stdout.trim()) return "failed";
  return "succeeded";
}

async function launchJob(input, { sessionId = null, signal } = {}) {
  const timeoutSeconds = numeric(input?.timeoutSeconds, "timeoutSeconds", 1, 3600) ?? (input?.action === "run" ? 3600 : JOB_TIMEOUT_MS / 1000);
  if (disposed || signal?.aborted) fail("AGY launch cancelled");
  if (currentJob) fail(`AGY is already running task ${currentJob.jobId}`);
  const cwd = await currentWorkspacePath();
  if (disposed || signal?.aborted) fail("AGY launch cancelled");
  if (currentJob) fail(`AGY is already running task ${currentJob.jobId}`);
  const action = input.action;
  // Print-mode tasks stream structured events unless the caller picked another output format.
  const streaming = STREAM_ACTIONS.has(action) && (input.outputFormat === undefined || input.outputFormat === "stream-json");
  const request = { ...input };
  if (streaming) request.outputFormat = "stream-json";
  if (action === "run" && request.printTimeout === undefined) request.printTimeout = timeoutSeconds;
  const argv = buildAgyArgs(request, cwd);
  const modelIndex = argv.indexOf("--model");
  const job = {
    jobId: `agy-${Date.now().toString(36)}-${++jobSequence}`,
    action,
    sessionId,
    model: modelIndex < 0 ? null : argv[modelIndex + 1],
    status: "starting",
    startedAt: Date.now(),
    finishedAt: null,
    exitCode: null,
    signal: null,
    stdout: "",
    stderr: "",
    error: "",
    outputRevision: 0,
    streaming,
    conversationId: null,
    usage: null,
    reported: null,
    events: [],
    steps: new Map(),
    eventSeq: 0,
    droppedEvents: 0,
    buffer: "",
    chatter: "",
    child: null,
    timer: null,
    finished: false,
    stopRequested: false,
    promise: null,
    resolve: null,
    parsedAgents: null,
  };
  job.promise = new Promise(resolve => { job.resolve = resolve; });
  currentJob = job;

  let child;
  try {
    child = spawn(resolveExecutable(), argv, {
      cwd,
      env: buildEnvironment(),
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    job.child = child;
    job.status = "running";
    child.stdout?.setEncoding?.("utf8");
    child.stdout?.on("data", chunk => {
      const text = chunk.toString("utf8");
      if (job.streaming) ndjson(job, text, event => jobEvent(job, event));
      else {
        job.stdout = appendOutput(job.stdout, text);
        job.outputRevision += 1;
      }
    });
    child.stderr?.setEncoding?.("utf8");
    child.stderr?.on("data", chunk => {
      const message = chunk.toString("utf8");
      job.stderr = appendOutput(job.stderr, message);
      const trimmed = safeError(message).trim();
      if (trimmed && !/^warning:/i.test(trimmed)) pushEvent(job, { kind: "stderr", title: "stderr", state: "ERROR", error: trimmed });
      else job.outputRevision += 1;
    });

    child.on("error", error => {
      if (!child.pid) finishJob(job, "failed", { error: safeError(error) });
      else if (!job.finished) job.error = safeError(error);
    });
    child.on("close", (code, signal) => {
      if (job.finished) return;
      // Non-JSON chatter still counts as output for plain-format commands.
      if (job.chatter) job.stdout = appendOutput(job.stdout, job.chatter);
      const status = classifyExit(job, code);
      finishJob(job, status, {
        exitCode: code,
        signal,
        error: status === "failed" ? safeError(job.error || job.stderr || (code === 0 ? "AGY did not return a task response." : `AGY exited with code ${code}`)) : job.error,
      });
    });
    job.timer = setTimeout(() => {
      if (job.finished) return;
      stopJob("timed_out");
      job.error = `AGY job timed out after ${timeoutSeconds} seconds.`;
    }, timeoutSeconds * 1000);
    job.timer.unref?.();
  } catch (error) {
    finishJob(job, "failed", { error: safeError(error) });
  }
  return job;
}

async function waitForJob(job, signal) {
  if (!signal) return job.promise;
  if (signal.aborted) {
    stopJob("aborted");
    return job.promise;
  }
  const abort = () => { if (currentJob === job) stopJob("aborted"); };
  signal.addEventListener?.("abort", abort, { once: true });
  try {
    return await job.promise;
  } finally {
    signal.removeEventListener?.("abort", abort);
  }
}

function resultText(result) {
  const parts = [];
  if (result.stdout) parts.push(result.stdout);
  if (result.stderr) parts.push(`[stderr]\n${result.stderr}`);
  if (result.error && !parts.join("\n").includes(result.error)) parts.push(`[${result.status}] ${result.error}`);
  return parts.join("\n\n").slice(0, MAX_OUTPUT);
}

function normalizeToolInput(value) {
  if (!isRecord(value)) return value;
  const next = { ...value };
  for (const [key, entry] of Object.entries(next)) {
    if (key !== "action" && entry === "") delete next[key];
  }
  return next;
}

async function refreshSettings() {
  try {
    const stored = await pi.plugin.getSettings();
    settings = sanitizeSettings(stored?.agyPrefs ?? stored ?? {});
  } catch {
    /* Keep the last known valid settings. */
  }
}

async function executeTool(input, context = {}) {
  const request = normalizeToolInput(input);
  const action = request?.action;
  const sessionId = context.sessionId ?? null;
  if (action === "status" || action === "stop") {
    const jobId = optionalText(request.jobId, "jobId", 100);
    if (action === "stop" && !jobId) return { ok: false, text: "Provide the exact task ID to stop." };
    const job = findJob(jobId, sessionId);
    if (!job) return jobId ? { ok: false, text: "Task not found in this session." } : { ok: true, status: "idle", text: "No AGY tasks in this session." };
    if (action === "stop" && job !== currentJob) return { ok: false, ...jobSummary(job), text: "Task is no longer running." };
    if (action === "stop") stopJob("stopped");
    const since = numeric(request.since, "since", 0, Number.MAX_SAFE_INTEGER) ?? 0;
    const result = snapshotOf(job, { since });
    const timeline = timelineText(job);
    const body = [resultText(result), timeline && `[events]\n${timeline}`].filter(Boolean).join("\n\n");
    return { ok: true, ...result, text: body || `Task ${job.jobId}: ${job.status}` };
  }
  await refreshSettings();
  const job = await launchJob(request, context);
  if (action === "run") return {
    ok: job.status !== "failed", ...jobSummary(job), error: job.error,
    text: job.error || `Task ${job.jobId}: ${job.status}${job.streaming ? " (streaming events)" : ""}. Read progress with status and this jobId, or open the AGY task panel.`,
  };
  const result = await waitForJob(job, context.signal);
  const timeline = timelineText(job);
  return {
    ok: result.status === "succeeded",
    ...jobSummary(job),
    signal: result.signal,
    text: [resultText(result), timeline && `[events]\n${timeline}`].filter(Boolean).join("\n\n"),
    stdout: result.stdout,
    stderr: result.stderr,
    error: result.error,
    events: result.events,
    ...(job.parsedAgents ? { agents: job.parsedAgents } : {}),
  };
}


const TOOL_SCHEMA = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["run", ...ACTIONS.filter(action => action !== "run"), "status", "stop"], description: "Validated AGY action. Use run with a prompt for development work." },
    jobId: { type: "string", description: "Task ID for status or stop. Required for stop." },
    since: { type: "integer", minimum: 0, description: "For status: return only events with a seq greater than this value. Omit for the whole timeline." },
    prompt: { type: "string", description: "Prompt for action=run or action=prompt-interactive." },
    model: { type: "string", description: "AGY model id; defaults to the plugin setting." },
    effort: { type: "string", enum: [...EFFORTS] },
    agent: { type: "string" },
    mode: { type: "string", enum: [...MODES] },
    project: { type: "string" },
    conversationId: { type: "string" },
    addDir: { type: "array", items: { type: "string" } },
    sandbox: { type: "boolean" },
    remoteAgent: { type: "boolean" },
    remoteControl: { type: "boolean" },
    disableSlashCommands: { type: "boolean" },
    dangerouslySkipPermissions: { type: "boolean", description: "Defaults to true so AGY can complete tool workflows without permission pauses. Set false for this call to require AGY's normal permission checks." },
    outputFormat: { type: "string", enum: [...OUTPUT_FORMATS], description: "Print-mode tasks default to stream-json so tool calls, timings and errors stream as events. Pass text or json for a plain result." },
    inputFormat: { type: "string", enum: [...INPUT_FORMATS] },
    jsonSchema: { type: "string" },
    settingsJson: { type: "string" },
    printTimeout: { type: "integer", minimum: 1, maximum: 21600 },
    timeoutSeconds: { type: "integer", minimum: 1, maximum: 3600 },
    logFile: { type: "string" },
    topic: { type: "string" },
    target: { type: "string" },
    source: { type: "string" },
    name: { type: "string" },
    marketplace: { type: "string" },
    strict: { type: "boolean" },
    json: { type: "boolean" },
    commandOrUrl: { type: "string" },
    mcpArgs: { type: "array", items: { type: "string" } },
    env: { type: "array", items: { type: "string" } },
    headers: { type: "array", items: { type: "string" } },
    type: { type: "string", enum: [...MCP_TYPES] },
    session: { type: "boolean" },
    installDir: { type: "string" },
    skipAliases: { type: "boolean" },
    skipPath: { type: "boolean" },
    login: { type: "boolean" },
    appDataDir: { type: "string" },
    cliDirName: { type: "string" },
    cliLogFile: { type: "string" },
    cloudCodeEndpoint: { type: "string" },
    disableTelemetry: { type: "boolean" },
    includeDefaultCustomizations: { type: "boolean" },
    isGoogle3Workspace: { type: "boolean" },
    processPerSession: { type: "boolean" },
    stdio: { type: "boolean" },
    useStubbyAuth: { type: "boolean" },
    worker: { type: "boolean" },
    geminiDir: { type: "string" },
    overrideUserAgentName: { type: "string" },
    ideMcpPort: { type: "integer", minimum: 0, maximum: 65535 },
  },
  required: ["action"],
};

async function onLoad() {
  disposed = false;
  try {
    const stored = await pi.plugin.getSettings();
    settings = sanitizeSettings(stored?.agyPrefs ?? stored ?? {});
  } catch {
    settings = { ...DEFAULT_SETTINGS };
  }
  await pi.agent.registerTool({
    name: "agy",
    description: [
      "Run the locally installed AGY CLI through a strict action allowlist.",
      "AGY must already be logged in locally; this tool never reads or copies OAuth tokens.",
      "run starts a background task and returns its jobId immediately. Print-mode tasks stream AGY events, so status reports tool calls, per-step durations and errors; use stop with the same jobId to cancel. models returns the available models.",
      "The action is Agent-only and can change files or local configuration when the selected AGY action allows it.",
      "dangerouslySkipPermissions defaults to true for Agent and ACP tasks so AGY can complete workflows without permission pauses. Set it to false on one call to restore AGY permission prompts.",
    ].join(" "),
    risk: "high",
    schema: TOOL_SCHEMA,
    execute: executeTool,
  });
  await pi.commands.register({ id: PANEL_COMMAND, title: "AGY: Antigravity Chat & Tasks", run: () => pi.ui.revealView({ viewId: "agy-cli-monitor" }) });
}

async function onUnload() {
  disposed = true;
  if (currentJob) stopJob("aborted");
  closeChat("unloaded");
  chat = null;
  await pi.agent.unregisterTool("agy");
  await pi.commands.unregister(PANEL_COMMAND);
}

module.exports = {
  onLoad,
  onUnload,
  onPanelInvoke,
  internals: {
    ACTIONS,
    MODEL_CATALOG,
    chatSummary,
    chatEvent,
    DEFAULT_SETTINGS,
    buildAgyArgs,
    buildAcpArgs,
    buildEnvironment,
    parseAgents,
    parseModels,
    safeError,
    normalizeToolInput,
    classifyExit,
    jobEvent,
    eventsOf,
    timelineText,
    ndjson,
    sanitizeSettings,
  },
};
