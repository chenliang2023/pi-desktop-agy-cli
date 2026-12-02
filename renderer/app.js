"use strict";

const $ = id => document.getElementById(id);
const bridge = window.pluginBridge;
const markdown = window.markdownit?.({ html: false, breaks: true, linkify: false });
if (markdown) {
  // CLI output is untrusted: never navigate, never fetch remote resources.
  markdown.renderer.rules.link_open = () => '<span class="md-link">';
  markdown.renderer.rules.link_close = () => "</span>";
  markdown.renderer.rules.image = (tokens, index, options, env, self) =>
    markdown.utils.escapeHtml(self.renderInlineAsText(tokens[index].children, options, env));
  for (const rule of ["th_open", "td_open"]) markdown.renderer.rules[rule] = (tokens, index) => `<${tokens[index].tag}>`;
}

const copy = {
  zh: {
    chat: "对话", tasks: "任务", new: "新会话", recent: "最近任务", empty: "暂无 AGY 任务",
    noJobs: "还没有后台任务。用 Agent 工具提交 run，任务会出现在这里。",
    stop: "停止", model: "模型", elapsed: "耗时", exit: "退出码", output: "任务输出", raw: "原文",
    timeline: "事件流", tools: "工具调用", events: "事件", errors: "错误", args: "参数", result: "结果",
    session: "会话已建立", exitEvent: "进程结束", noticeEvent: "控制", dropped: "已省略 {n} 条较早事件",
    noEvents: "还没有事件。任务启动后，工具调用、耗时和错误会实时出现在这里。",
    diagnostics: "诊断输出 · stderr", refresh: "刷新", hint: "Enter 发送 · Shift+Enter 换行",
    welcomeTitle: "直接与本机 AGY 对话", welcomeBody: "消息走本机 AGY 会话，支持多轮上下文。工具请求默认自动批准，请确认任务范围。",
    ask: "问 AGY 点什么…  Enter 发送", filter: "筛选模型…", you: "我", agy: "AGY", copy: "复制", copied: "已复制",
    idle: "空闲", starting: "启动中", ready: "就绪", working: "思考中", error: "出错", closed: "已结束",
    running: "运行中", stopping: "正在停止", succeeded: "已完成", failed: "失败", timed_out: "超时", stopped: "已停止", aborted: "已取消", streaming: "生成中",
    run: "开发任务", offline: "无法连接 AGY 面板。", confirmStop: "停止任务 {id}？", confirmNew: "开始新会话？当前对话记录会被清空。",
    waiting: "等待 AGY 输出…", noOutput: "没有输出。", pickModel: "选择模型", noMatch: "没有匹配的模型",
    live: "来自 AGY 实时列表", catalog: "内置目录 · 点刷新可拉取实时列表", sending: "发送中", cancelled: "已取消本轮",
    sound: "提示音", motion: "背景动效", density: "紧凑排版", follow: "自动跟随最新消息", mdOn: "Markdown 渲染",
    newChat: "开始新会话", pull: "从 AGY 拉取最新模型", send: "发送 (Enter)", cancel: "取消本轮",
    tokens: "tokens", turns: "轮", session: "会话", thinking: "AGY 正在处理",
    seeds: ["用一句话说明你能做什么", "列出当前目录的文件", "解释这个项目的结构", "写一个防抖函数并说明思路"],
  },
  en: {
    chat: "Chat", tasks: "Tasks", new: "New", recent: "Recent tasks", empty: "No AGY tasks yet",
    noJobs: "No background tasks yet. Submit a run through the Agent tool and it will appear here.",
    stop: "Stop", model: "Model", elapsed: "Elapsed", exit: "Exit code", output: "Task output", raw: "Raw",
    timeline: "Events", tools: "tool calls", events: "events", errors: "errors", args: "Arguments", result: "Output",
    session: "Session started", exitEvent: "Process exit", noticeEvent: "Control", dropped: "{n} earlier events omitted",
    noEvents: "No events yet. Tool calls, timings and errors appear here as the task runs.",
    diagnostics: "Diagnostics · stderr", refresh: "Refresh", hint: "Enter to send · Shift+Enter for a new line",
    welcomeTitle: "Talk to your local AGY", welcomeBody: "Messages run in a local AGY session with multi-turn context. Tool requests are auto-approved by default — confirm the scope of your task.",
    ask: "Ask AGY anything…  Enter to send", filter: "Filter models…", you: "You", agy: "AGY", copy: "Copy", copied: "Copied",
    idle: "Idle", starting: "Starting", ready: "Ready", working: "Thinking", error: "Error", closed: "Closed",
    running: "Running", stopping: "Stopping", succeeded: "Completed", failed: "Failed", timed_out: "Timed out", stopped: "Stopped", aborted: "Cancelled", streaming: "Streaming",
    run: "Development task", offline: "Could not reach the AGY panel.", confirmStop: "Stop task {id}?", confirmNew: "Start a new chat? The current transcript will be cleared.",
    waiting: "Waiting for AGY output…", noOutput: "No output.", pickModel: "Select a model", noMatch: "No matching models",
    live: "Live list from AGY", catalog: "Built-in catalog · refresh to pull the live list", sending: "Sending", cancelled: "Turn cancelled",
    sound: "Chime", motion: "Ambient motion", density: "Compact layout", follow: "Follow newest message", mdOn: "Markdown rendering",
    newChat: "Start a new chat", pull: "Pull the latest models from AGY", send: "Send (Enter)", cancel: "Cancel this turn",
    tokens: "tokens", turns: "turns", session: "session", thinking: "AGY is working",
    seeds: ["Summarise what you can do", "List the files in this directory", "Explain this project's structure", "Write a debounce helper and explain it"],
  },
};

let locale = "zh", labels = copy.zh;
let tab = "chat";
let chat = { status: "idle", revision: 0, turns: [], model: "", models: [], modelsLive: false, jobRunning: false };
let selectedModel = "";
let jobs = [], selectedId, detail, listKey, renderedOutput;
let timer, pending = false, sending = false, modelsBusy = false;
let soundOn = true, motionOn = true, compact = false, followOn = true, mdOn = Boolean(markdown);
let outputView = "events";
// Timeline entries accumulate per job so an incremental poll never loses earlier steps.
let timeline = { jobId: null, entries: new Map(), order: [], seq: 0, stamps: new Map(), dropped: 0 };
let pickerOpen = false, pickerQuery = "", lastTurnCount = 0, announcedDone = false;
let streamSignature = "";

const activeJob = job => ["starting", "running", "stopping"].includes(job?.status);
const chatBusy = () => chat.status === "working" || chat.status === "starting" || sending;
const label = value => Object.hasOwn(labels, value) ? labels[value] : value;
const modelInfo = id => chat.models?.find(model => model.key === id) ?? { key: id, name: id, family: "other", tier: "balanced" };

function put(id, value) {
  const node = $(id);
  const next = String(value ?? "");
  if (node && node.textContent !== next) node.textContent = next;
}

/* ---------------- audio: one short chime per real completion ---------------- */
let audioCtx = null;
function chime(kind) {
  if (!soundOn) return;
  try {
    audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") void audioCtx.resume();
    const now = audioCtx.currentTime;
    const notes = kind === "error" ? [330, 220] : kind === "send" ? [520] : [660, 880];
    notes.forEach((freq, index) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const start = now + index * 0.085;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(kind === "send" ? 0.035 : 0.05, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.3);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(start);
      osc.stop(start + 0.32);
    });
  } catch { /* Audio is optional; never block the UI. */ }
}

/* ---------------- appearance & labels ---------------- */
function appearance(value) {
  locale = value?.locale?.startsWith("en") ? "en" : "zh";
  labels = copy[locale];
  document.documentElement.lang = locale === "en" ? "en" : "zh-CN";
  document.documentElement.dataset.base = value?.base ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  document.title = "Antigravity";
  document.querySelectorAll("[data-label]").forEach(node => { node.textContent = labels[node.dataset.label]; });
  document.querySelectorAll("[data-placeholder]").forEach(node => { node.placeholder = labels[node.dataset.placeholder]; });
  const tips = { refresh: "refresh", sound: "sound", motion: "motion", density: "density", follow: "follow", md: "mdOn", "new-chat": "newChat", "models-refresh": "pull" };
  for (const [id, key] of Object.entries(tips)) $(id).dataset.tip = labels[key];
  $("stream").setAttribute("aria-label", labels.chat);
  buildSeeds();
  streamSignature = "";
  listKey = undefined;
  render();
}

function buildSeeds() {
  $("seeds").replaceChildren(...labels.seeds.map(text => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "seed";
    button.textContent = text;
    button.addEventListener("click", () => {
      $("prompt").value = text;
      syncComposer();
      $("prompt").focus();
    });
    return button;
  }));
}

/* ---------------- model picker ---------------- */
function renderPicker() {
  const info = modelInfo(selectedModel);
  put("picker-name", selectedModel ? info.name : labels.pickModel);
  put("picker-meta", selectedModel || "—");
  $("picker-dot").dataset.family = info.family ?? "other";
  put("picker-source", chat.modelsLive ? labels.live : labels.catalog);

  const list = $("picker-list");
  const query = pickerQuery.trim().toLowerCase();
  const shown = (chat.models ?? []).filter(model =>
    !query || model.key.toLowerCase().includes(query) || String(model.name).toLowerCase().includes(query));
  const signature = JSON.stringify([locale, selectedModel, query, shown.map(model => [model.key, model.name, model.tier])]);
  if (list.dataset.signature === signature) return;
  list.dataset.signature = signature;
  if (!shown.length) {
    const empty = document.createElement("li");
    empty.className = "picker-empty";
    empty.textContent = labels.noMatch;
    list.replaceChildren(empty);
    return;
  }
  list.replaceChildren(...shown.map(model => {
    const li = document.createElement("li");
    li.setAttribute("role", "none");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "opt";
    button.setAttribute("role", "option");
    button.setAttribute("aria-selected", String(model.key === selectedModel));
    button.dataset.model = model.key;
    const dot = document.createElement("span");
    dot.className = "fam-dot";
    dot.dataset.family = model.family ?? "other";
    const name = document.createElement("span");
    name.className = "opt-name";
    const strong = document.createElement("b");
    strong.textContent = model.name;
    const small = document.createElement("small");
    small.textContent = model.key;
    name.append(strong, small);
    const tier = document.createElement("span");
    tier.className = "tier";
    tier.dataset.tier = model.tier ?? "balanced";
    tier.textContent = model.tier ?? "balanced";
    button.append(dot, name, tier);
    button.addEventListener("click", () => {
      selectedModel = model.key;
      closePicker();
      render();
      $("prompt").focus();
    });
    li.append(button);
    return li;
  }));
}

function openPicker() {
  pickerOpen = true;
  $("picker-pop").hidden = false;
  $("picker-btn").setAttribute("aria-expanded", "true");
  $("picker-filter").value = pickerQuery;
  renderPicker();
  $("picker-filter").focus();
}
function closePicker() {
  pickerOpen = false;
  $("picker-pop").hidden = true;
  $("picker-btn").setAttribute("aria-expanded", "false");
}

/* ---------------- chat transcript ---------------- */
function turnNode(turn) {
  const wrap = document.createElement("article");
  wrap.className = "turn";
  wrap.dataset.role = turn.role;
  wrap.dataset.status = turn.status;
  wrap.dataset.turnId = turn.id;

  const head = document.createElement("div");
  head.className = "turn-head";
  const who = document.createElement("span");
  who.className = "who";
  const avatar = document.createElement("span");
  avatar.className = "avatar";
  avatar.textContent = turn.role === "user" ? (locale === "en" ? "Y" : "我") : "A";
  who.append(avatar, document.createTextNode(locale === "en" ? (turn.role === "user" ? labels.you : labels.agy) : ""));
  const time = document.createElement("time");
  time.textContent = new Date(turn.startedAt).toLocaleTimeString(locale === "en" ? "en-GB" : "zh-CN", { hour12: false });
  const grow = document.createElement("span");
  grow.className = "grow";
  head.append(who, time, grow);
  if (turn.status !== "streaming") {
    const state = document.createElement("span");
    state.dataset.state = turn.status;
    state.textContent = label(turn.status);
    head.append(state);
  }
  if (turn.text) {
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "copy-btn";
    copyBtn.textContent = labels.copy;
    copyBtn.addEventListener("click", async () => {
      try {
        await bridge?.invoke("clipboard.writeText", { text: turn.text });
        copyBtn.textContent = labels.copied;
        setTimeout(() => { copyBtn.textContent = labels.copy; }, 1400);
      } catch { copyBtn.textContent = labels.copy; }
    });
    head.append(copyBtn);
  }

  const bubble = document.createElement("div");
  const useMd = mdOn && markdown && turn.role === "assistant";
  bubble.className = useMd ? "bubble markdown" : "bubble raw";
  if (turn.status === "streaming" && !turn.text) {
    const typing = document.createElement("span");
    typing.className = "typing";
    typing.setAttribute("aria-label", labels.thinking);
    typing.append(document.createElement("i"), document.createElement("i"), document.createElement("i"));
    bubble.append(typing);
  } else if (useMd) {
    bubble.innerHTML = markdown.render(turn.text || "");
  } else {
    bubble.textContent = turn.text || (turn.status === "streaming" ? labels.thinking : "");
  }

  wrap.append(head, bubble);

  if (turn.tools?.length) {
    const tools = document.createElement("div");
    tools.className = "tools-used";
    for (const tool of turn.tools) {
      const tag = document.createElement("span");
      tag.className = "tool-tag";
      tag.dataset.state = tool.state ?? "";
      tag.textContent = tool.name;
      tools.append(tag);
    }
    wrap.append(tools);
  }
  if (turn.error) {
    const error = document.createElement("p");
    error.className = "turn-error";
    error.textContent = turn.error;
    wrap.append(error);
  }
  const usage = turn.usage;
  if (usage && turn.status !== "streaming") {
    const line = document.createElement("div");
    line.className = "usage";
    const parts = [];
    if (usage.total_tokens) parts.push(`${usage.total_tokens.toLocaleString()} ${labels.tokens}`);
    if (turn.durationSeconds) parts.push(`${Number(turn.durationSeconds).toFixed(1)}s`);
    if (usage.cache_read_tokens) parts.push(`cache ${usage.cache_read_tokens.toLocaleString()}`);
    for (const part of parts) {
      const b = document.createElement("b");
      b.textContent = part;
      line.append(b);
    }
    if (parts.length) wrap.append(line);
  }
  return wrap;
}

function renderStream() {
  const turns = chat.turns ?? [];
  const stream = $("stream");
  $("welcome").hidden = turns.length > 0;
  const signature = JSON.stringify([locale, mdOn, turns.map(turn => [turn.id, turn.status, turn.text.length, turn.error, turn.tools?.length, turn.usage?.total_tokens])]);
  if (signature === streamSignature) return;
  const nearBottom = stream.scrollHeight - stream.clientHeight - stream.scrollTop < 60;
  const keepTop = stream.scrollTop;
  streamSignature = signature;

  // Reconcile by position so a rebuilt node can never leave a stale sibling behind.
  const welcome = $("welcome");
  const nodes = [...stream.querySelectorAll(".turn")];
  turns.forEach((turn, index) => {
    const stamp = `${turn.id}|${turn.status}|${turn.text.length}|${turn.error}|${turn.tools?.length ?? 0}|${mdOn}|${locale}`;
    const current = nodes[index];
    const node = current?.dataset.stamp === stamp ? current : turnNode(turn);
    if (node !== current) {
      node.dataset.stamp = stamp;
      if (current) current.replaceWith(node);
      else stream.append(node);
    }
    nodes[index] = node;
  });
  for (let index = turns.length; index < nodes.length; index += 1) nodes[index]?.remove();
  // Keep the welcome block first, then the transcript in order.
  let cursor = welcome;
  for (let index = 0; index < turns.length; index += 1) {
    const node = nodes[index];
    if (cursor.nextSibling !== node) stream.insertBefore(node, cursor.nextSibling);
    cursor = node;
  }
  if (followOn && nearBottom) stream.scrollTop = stream.scrollHeight;
  else stream.scrollTop = keepTop;
}

/* ---------------- render ---------------- */
function render() {
  const busy = chatBusy();
  $("orb").dataset.state = chat.status;
  put("state-label", label(chat.status));
  put("model-label", modelInfo(selectedModel).name || "—");
  document.querySelector(".tabs").dataset.tab = tab;
  $("tab-chat").setAttribute("aria-selected", String(tab === "chat"));
  $("tab-tasks").setAttribute("aria-selected", String(tab === "tasks"));
  $("view-chat").hidden = tab !== "chat";
  $("view-tasks").hidden = tab !== "tasks";

  const liveJobs = jobs.filter(activeJob).length;
  $("task-count").hidden = !jobs.length;
  put("task-count", liveJobs || jobs.length);

  renderPicker();
  renderStream();

  const send = $("send");
  send.dataset.mode = busy ? "stop" : "send";
  send.dataset.tip = busy ? labels.cancel : labels.send;
  send.setAttribute("aria-label", busy ? labels.cancel : labels.send);
  send.disabled = !bridge?.invoke || (!busy && !$("prompt").value.trim());
  $("prompt").disabled = !bridge?.invoke;

  const turns = chat.turns ?? [];
  const pairs = Math.ceil(turns.length / 2);
  const usage = chat.usage;
  const meta = [];
  if (pairs) meta.push(`${pairs} ${labels.turns}`);
  if (usage?.total_tokens) meta.push(`${usage.total_tokens.toLocaleString()} ${labels.tokens}`);
  if (sending) meta.push(labels.sending);
  put("turn-meta", meta.join(" · "));
  put("session-tag", chat.conversationId ? `${labels.session} ${chat.conversationId.slice(0, 8)}` : "");

  renderJobs();
}

function renderJobs() {
  put("count", jobs.length);
  $("jobs-empty").hidden = jobs.length > 0;
  $("jobs").hidden = !jobs.length;
  const key = JSON.stringify([locale, jobs.map(job => [job.jobId, job.status])]);
  if (key !== listKey) {
    listKey = key;
    const focus = document.activeElement?.dataset?.jobId;
    $("jobs").replaceChildren(...jobs.map(job => {
      const li = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "job";
      button.dataset.jobId = job.jobId;
      const title = document.createElement("strong");
      title.textContent = label(job.action);
      const id = document.createElement("code");
      id.textContent = job.jobId;
      const state = document.createElement("b");
      state.textContent = label(job.status);
      state.dataset.state = job.status;
      button.append(title, id, state);
      button.addEventListener("click", () => {
        if (selectedId === job.jobId) return;
        selectedId = job.jobId;
        detail = undefined;
        renderedOutput = undefined;
        $("diagnostics").open = false;
        $("stdout").scrollTop = 0;
        $("timeline").scrollTop = 0;
        render();
        void refresh();
      });
      li.append(button);
      return li;
    }));
    if (focus) [...$("jobs").querySelectorAll("button")].find(node => node.dataset.jobId === focus)?.focus({ preventScroll: true });
  }
  $("jobs").querySelectorAll("button").forEach(node => node.setAttribute("aria-pressed", String(node.dataset.jobId === selectedId)));

  const job = jobs.find(item => item.jobId === selectedId);
  $("selected").hidden = !job;
  $("empty").hidden = Boolean(job);
  if (!job) return;
  put("task-title", label(job.action));
  put("job-id", job.jobId);
  put("state", label(job.status));
  $("state").dataset.state = job.status;
  $("stop").hidden = !activeJob(job);
  $("stop").disabled = job.status === "stopping" || pending;
  put("model", job.model ?? "—");
  const seconds = Math.max(0, Math.floor(((job.finishedAt ?? Date.now()) - job.startedAt) / 1000));
  put("elapsed", [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(n => String(n).padStart(2, "0")).join(":"));
  put("exit", job.exitCode ?? "—");
  $("error").hidden = !detail?.error;
  put("error", detail?.error ?? "");
  renderStats(job);
  renderTimeline(job);
  renderOutput(job);
  $("diagnostics").hidden = !detail?.stderr;
  put("stderr", detail?.stderr ?? "");
}

function renderStats(job) {
  const summary = detail?.jobId === job.jobId ? detail : job;
  put("stat-tools", summary.toolCount ?? 0);
  put("stat-events", summary.eventCount ?? 0);
  const errors = summary.errorCount ?? 0;
  $("stat-errors-wrap").hidden = !errors;
  $("stat-errors-wrap").dataset.bad = String(errors > 0);
  put("stat-errors", errors);
  const tokens = summary.usage?.total_tokens;
  $("stat-tokens-wrap").hidden = !tokens;
  put("stat-tokens", tokens ? tokens.toLocaleString() : 0);
  $("stat-live").hidden = !activeJob(job) || !summary.streaming;
}

/* ---------------- event timeline ---------------- */
const EVENT_ICON = {
  tool: "M4 7h16M4 12h10M4 17h7",
  message: "M20 15a3 3 0 0 1-3 3H8l-4 3V6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3z",
  error: "M12 8v5m0 3.5v.5M10.3 3.9 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0z",
  stderr: "M12 8v5m0 3.5v.5M10.3 3.9 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0z",
  init: "M12 3v3m0 12v3M3 12h3m12 0h3",
  result: "m5 13 4 4L19 7",
  exit: "M9 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h3m5-16 5 8-5 8",
  notice: "M12 8v4l3 2",
  user_input: "M4 12h13m0 0-5-5m5 5-5 5",
  system_message: "M12 16v-4m0-4h.01M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z",
};

function eventTitle(entry) {
  if (entry.kind === "init") return labels.session;
  if (entry.kind === "exit") return labels.exitEvent;
  if (entry.kind === "notice") return label(entry.title);
  if (entry.kind === "message") return labels.agy;
  return entry.title;
}

function duration(entry, job) {
  if (typeof entry.durationSeconds === "number") return `${entry.durationSeconds.toFixed(entry.durationSeconds < 10 ? 2 : 1)}s`;
  if (entry.finishedAt) return `${((entry.finishedAt - entry.startedAt) / 1000).toFixed(1)}s`;
  if (entry.state === "ACTIVE" && activeJob(job)) return `${Math.max(0, (Date.now() - entry.startedAt) / 1000).toFixed(0)}s`;
  return "";
}

function block(className, title, body) {
  const wrap = document.createElement("div");
  wrap.className = className;
  const head = document.createElement("span");
  head.className = "block-title";
  head.textContent = title;
  const pre = document.createElement("pre");
  pre.textContent = body;
  wrap.append(head, pre);
  return wrap;
}

function eventNode(entry, job) {
  const li = document.createElement("li");
  li.className = "event";
  li.dataset.kind = entry.kind;
  li.dataset.state = entry.state ?? "";
  li.dataset.key = entry.key;

  const rail = document.createElement("span");
  rail.className = "event-rail";
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("fill", "none");
  icon.setAttribute("stroke", "currentColor");
  icon.setAttribute("stroke-width", "2");
  icon.setAttribute("stroke-linecap", "round");
  icon.setAttribute("stroke-linejoin", "round");
  icon.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", EVENT_ICON[entry.kind] ?? EVENT_ICON.notice);
  icon.append(path);
  rail.append(icon);

  const body = document.createElement("div");
  body.className = "event-body";
  const head = document.createElement("div");
  head.className = "event-head";
  const name = document.createElement("b");
  name.textContent = eventTitle(entry);
  head.append(name);
  if (entry.kind === "tool") {
    const kind = document.createElement("span");
    kind.className = "event-kind";
    kind.textContent = "tool";
    head.append(kind);
  }
  const grow = document.createElement("span");
  grow.className = "grow";
  head.append(grow);
  const took = duration(entry, job);
  if (took) {
    const time = document.createElement("span");
    time.className = "event-time";
    time.textContent = took;
    head.append(time);
  }
  const state = document.createElement("span");
  state.className = "event-state";
  state.dataset.state = entry.state ?? "";
  state.textContent = entry.state === "ACTIVE" ? labels.running : (entry.state || "");
  if (state.textContent) head.append(state);
  body.append(head);

  if (entry.kind === "init") {
    const meta = document.createElement("p");
    meta.className = "event-meta";
    meta.textContent = [entry.model, entry.toolCount ? `${entry.toolCount} tools` : "", entry.permissionMode].filter(Boolean).join(" · ");
    body.append(meta);
  }
  if (entry.text) body.append(block("event-text", labels.agy, entry.text));
  if (entry.args) body.append(block("event-args", labels.args, entry.args));
  if (entry.output) body.append(block("event-out", labels.result, entry.output));
  if (entry.error) {
    const error = document.createElement("p");
    error.className = "event-error";
    error.textContent = entry.error;
    body.append(error);
  }
  if (entry.kind === "exit") {
    const meta = document.createElement("p");
    meta.className = "event-meta";
    meta.textContent = [`${labels.exit} ${entry.exitCode ?? "—"}`, entry.signal, label(entry.state)].filter(Boolean).join(" · ");
    body.append(meta);
  }
  if (entry.usage?.total_tokens) {
    const meta = document.createElement("p");
    meta.className = "event-meta";
    meta.textContent = `${entry.usage.total_tokens.toLocaleString()} ${labels.tokens}`;
    body.append(meta);
  }
  li.append(rail, body);
  return li;
}

function absorbEvents(job) {
  if (timeline.jobId !== job.jobId) {
    timeline = { jobId: job.jobId, entries: new Map(), order: [], seq: 0, stamps: new Map(), dropped: 0 };
    $("timeline").replaceChildren();
  }
  for (const entry of detail?.events ?? []) {
    const key = entry.key ?? `seq:${entry.seq}`;
    if (!timeline.entries.has(key)) timeline.order.push(key);
    timeline.entries.set(key, entry);
    timeline.seq = Math.max(timeline.seq, entry.seq ?? 0);
  }
  timeline.dropped = detail?.droppedEvents ?? timeline.dropped;
}

function renderTimeline(job) {
  const list = $("timeline");
  const showEvents = outputView === "events";
  list.hidden = !showEvents;
  $("stdout").hidden = showEvents;
  if (!showEvents) return;
  absorbEvents(job);
  const nearBottom = list.scrollHeight - list.clientHeight - list.scrollTop < 40;
  const top = list.scrollTop;
  const nodes = new Map([...list.children].map(node => [node.dataset.key, node]));
  for (const key of timeline.order) {
    const entry = timeline.entries.get(key);
    const stamp = `${locale}|${entry.seq}|${entry.state}|${entry.text?.length ?? 0}|${entry.output?.length ?? 0}|${entry.error ?? ""}|${entry.durationSeconds ?? ""}|${entry.state === "ACTIVE" && activeJob(job) ? Math.floor(Date.now() / 1000) : ""}`;
    const current = nodes.get(key);
    if (current?.dataset.stamp === stamp) continue;
    const node = eventNode(entry, job);
    node.dataset.stamp = stamp;
    if (current) current.replaceWith(node);
    else list.append(node);
  }
  const empty = list.querySelector(".timeline-empty");
  if (!timeline.order.length) {
    if (!empty) {
      const li = document.createElement("li");
      li.className = "timeline-empty";
      li.textContent = activeJob(job) ? labels.waiting : labels.noEvents;
      list.append(li);
    }
  } else empty?.remove();
  $("dropped").hidden = !timeline.dropped;
  put("dropped", labels.dropped.replace("{n}", String(timeline.dropped)));
  list.scrollTop = followOn && nearBottom ? list.scrollHeight : top;
}

function renderOutput(job) {
  const stdout = $("stdout");
  if (outputView === "events") return;
  const content = detail?.stdout || "";
  const text = content || (activeJob(job) || !detail ? labels.waiting : labels.noOutput);
  const mode = outputView === "raw" || !markdown ? "raw" : "markdown";
  const previous = renderedOutput;
  if (previous?.jobId === job.jobId && previous.mode === mode && previous.text === text && previous.content === content) return;
  const keepPosition = previous?.jobId === job.jobId && previous.mode === mode && previous.content;
  const top = stdout.scrollTop;
  const follow = keepPosition && stdout.scrollHeight - stdout.clientHeight - top < 12;
  renderedOutput = { jobId: job.jobId, mode, text, content };
  stdout.className = mode;
  if (mode === "markdown" && content) stdout.innerHTML = markdown.render(content);
  else stdout.textContent = text;
  stdout.scrollTop = follow ? stdout.scrollHeight : keepPosition ? top : 0;
  if (!keepPosition) stdout.scrollLeft = 0;
}

// Action errors stay until the user acts again; only the poll's own health clears them.
let stickyNotice = "";
function notice(message, sticky = false) {
  if (sticky) stickyNotice = message;
  else if (!message && stickyNotice) return;
  else stickyNotice = "";
  const shown = message || stickyNotice;
  put("notice", shown);
  $("notice").hidden = !shown;
}
function clearNotice() {
  stickyNotice = "";
  put("notice", "");
  $("notice").hidden = true;
}

/* ---------------- data ---------------- */
function absorbChat(next) {
  if (!next) return;
  const before = chat;
  chat = { ...chat, ...next };
  if (!selectedModel || !chat.models?.some(model => model.key === selectedModel)) {
    selectedModel = chat.model || chat.models?.[0]?.key || "";
  }
  const turns = chat.turns ?? [];
  const last = turns[turns.length - 1];
  if (turns.length > lastTurnCount && last?.role === "assistant" && last.status === "succeeded" && !announcedDone) {
    announcedDone = true;
    chime("done");
  }
  if (last?.status === "failed" && before.turns?.[before.turns.length - 1]?.status === "streaming") chime("error");
  if (!last || last.status !== "streaming") announcedDone = false;
  lastTurnCount = turns.length;
}

async function refresh() {
  if (!bridge?.invoke || pending) return;
  pending = true;
  clearTimeout(timer);
  try {
    const result = await bridge.invoke("agy.jobs");
    jobs = result.jobs ?? [];
    absorbChat(result.chat);
    if (!jobs.some(job => job.jobId === selectedId)) {
      selectedId = jobs[0]?.jobId;
      detail = undefined;
    }
    const job = jobs.find(item => item.jobId === selectedId);
    if (job && (!detail || detail.jobId !== job.jobId || detail.outputRevision !== job.outputRevision || detail.status !== job.status)) {
      // Ask only for events newer than the ones already rendered.
      const since = detail?.jobId === job.jobId ? timeline.seq : 0;
      const status = await bridge.invoke("agy.status", { jobId: job.jobId, since });
      if (job.jobId === selectedId && status.ok) detail = { ...status, events: [...(since ? detail?.events ?? [] : []), ...(status.events ?? [])] };
    }
    notice("");
  } catch (error) {
    notice(`${labels.offline} ${error?.message ?? ""}`.trim());
  } finally {
    pending = false;
    render();
    const fast = chatBusy() || jobs.some(activeJob);
    timer = setTimeout(refresh, fast ? 700 : 2200);
  }
}

/* ---------------- composer ---------------- */
function syncComposer() {
  const field = $("prompt");
  field.style.height = "auto";
  field.style.height = `${Math.min(field.scrollHeight, 148)}px`;
  const length = field.value.length;
  put("counter", length ? `${length}` : "0");
  $("counter").dataset.over = String(length > 18000);
  render();
}

async function submitPrompt(event) {
  event?.preventDefault();
  if (!bridge?.invoke) return;
  if (chatBusy()) {
    try {
      const result = await bridge.invoke("agy.chat.stop");
      absorbChat(result);
      clearNotice();
    } catch (error) { notice(error?.message ?? labels.offline, true); }
    render();
    void refresh();
    return;
  }
  const prompt = $("prompt").value.trim();
  if (!prompt) return;
  sending = true;
  render();
  try {
    const result = await bridge.invoke("agy.chat.send", { prompt, model: selectedModel });
    if (!result.ok) throw new Error(result.error || labels.offline);
    absorbChat(result);
    $("prompt").value = "";
    clearNotice();
    chime("send");
    followOn = true;
    $("follow").setAttribute("aria-pressed", "true");
    $("stream").scrollTop = $("stream").scrollHeight;
  } catch (error) {
    notice(error?.message ?? labels.offline, true);
    chime("error");
  } finally {
    sending = false;
    syncComposer();
    void refresh();
  }
}

/* ---------------- wiring ---------------- */
$("tab-chat").addEventListener("click", () => { tab = "chat"; render(); });
$("tab-tasks").addEventListener("click", () => { tab = "tasks"; render(); void refresh(); });
$("refresh").addEventListener("click", () => { void refresh(); });

$("sound").addEventListener("click", () => {
  soundOn = !soundOn;
  $("sound").setAttribute("aria-pressed", String(soundOn));
  if (soundOn) chime("send");
});
$("motion").addEventListener("click", () => {
  motionOn = !motionOn;
  $("motion").setAttribute("aria-pressed", String(motionOn));
  document.documentElement.dataset.motion = motionOn ? "on" : "off";
});
$("density").addEventListener("click", () => {
  compact = !compact;
  $("density").setAttribute("aria-pressed", String(compact));
  document.documentElement.dataset.density = compact ? "compact" : "cosy";
});
$("follow").addEventListener("click", () => {
  followOn = !followOn;
  $("follow").setAttribute("aria-pressed", String(followOn));
  if (followOn) $("stream").scrollTop = $("stream").scrollHeight;
});
$("md").addEventListener("click", () => {
  mdOn = !mdOn;
  $("md").setAttribute("aria-pressed", String(mdOn));
  render();
});
$("new-chat").addEventListener("click", async () => {
  if ((chat.turns?.length ?? 0) > 0 && !window.confirm(labels.confirmNew)) return;
  try {
    absorbChat(await bridge.invoke("agy.chat.reset"));
    lastTurnCount = 0;
    streamSignature = "";
    clearNotice();
  } catch (error) { notice(error?.message ?? labels.offline, true); }
  render();
  $("prompt").focus();
});

$("picker-btn").addEventListener("click", () => { pickerOpen ? closePicker() : openPicker(); });
$("picker-filter").addEventListener("input", event => { pickerQuery = event.target.value; renderPicker(); });
$("picker-filter").addEventListener("keydown", event => {
  if (event.key === "Escape") { closePicker(); $("picker-btn").focus(); }
  if (event.key === "Enter") {
    event.preventDefault();
    $("picker-list").querySelector(".opt")?.click();
  }
  if (event.key === "ArrowDown") { event.preventDefault(); $("picker-list").querySelector(".opt")?.focus(); }
});
$("picker-list").addEventListener("keydown", event => {
  const options = [...$("picker-list").querySelectorAll(".opt")];
  const index = options.indexOf(document.activeElement);
  if (event.key === "ArrowDown") { event.preventDefault(); options[Math.min(index + 1, options.length - 1)]?.focus(); }
  if (event.key === "ArrowUp") { event.preventDefault(); (index <= 0 ? $("picker-filter") : options[index - 1]).focus(); }
  if (event.key === "Escape") { closePicker(); $("picker-btn").focus(); }
});
$("models-refresh").addEventListener("click", async () => {
  if (modelsBusy) return;
  modelsBusy = true;
  $("models-refresh").dataset.busy = "true";
  try {
    const result = await bridge.invoke("agy.models");
    if (result.models) absorbChat({ models: result.models, modelsLive: result.modelsLive });
    if (!result.ok) notice(result.error || labels.offline, true);
    else clearNotice();
  } catch (error) { notice(error?.message ?? labels.offline, true); }
  finally {
    modelsBusy = false;
    delete $("models-refresh").dataset.busy;
    $("picker-list").dataset.signature = "";
    render();
  }
});
document.addEventListener("pointerdown", event => {
  if (pickerOpen && !$("picker").contains(event.target)) closePicker();
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && pickerOpen) { closePicker(); $("picker-btn").focus(); }
});

$("composer").addEventListener("submit", submitPrompt);
$("prompt").addEventListener("input", syncComposer);
$("prompt").addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    void submitPrompt();
  }
});
$("stream").addEventListener("scroll", () => {
  const stream = $("stream");
  const atBottom = stream.scrollHeight - stream.clientHeight - stream.scrollTop < 60;
  if (!atBottom && followOn && chatBusy()) {
    followOn = false;
    $("follow").setAttribute("aria-pressed", "false");
  }
});

for (const [id, view] of [["view-events", "events"], ["preview", "markdown"], ["raw", "raw"]]) {
  $(id).addEventListener("click", () => {
    outputView = view;
    for (const [other, value] of [["view-events", "events"], ["preview", "markdown"], ["raw", "raw"]]) {
      $(other).setAttribute("aria-pressed", String(value === view));
    }
    renderedOutput = undefined;
    render();
  });
}
$("stop").addEventListener("click", async () => {
  if (pending || !selectedId || !window.confirm(labels.confirmStop.replace("{id}", selectedId))) return;
  pending = true;
  $("stop").disabled = true;
  try {
    const result = await bridge.invoke("agy.stop", { jobId: selectedId });
    if (!result.ok) throw new Error(result.error);
    detail = undefined;
    pending = false;
    await refresh();
  } catch (error) {
    notice(error?.message ?? labels.offline, true);
  } finally {
    pending = false;
    render();
  }
});

if (!markdown) {
  mdOn = false;
  $("md").hidden = true;
  $("preview").hidden = true;
}
if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
  motionOn = false;
  $("motion").setAttribute("aria-pressed", "false");
  document.documentElement.dataset.motion = "off";
}

appearance();
syncComposer();
if (bridge?.invoke) {
  bridge.on?.("appearance:changed", appearance);
  bridge.invoke("app.getAppearance").then(appearance).catch(() => {});
  void refresh();
} else {
  notice(labels.offline);
  render();
}
window.addEventListener("pagehide", () => {
  clearTimeout(timer);
  try { void audioCtx?.close(); } catch { /* Already closed. */ }
});