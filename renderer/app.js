"use strict";

const $ = id => document.getElementById(id);
const bridge = window.pluginBridge;
const markdown = window.markdownit?.({ html: false, breaks: true });
if (markdown) {
  // CLI output is untrusted; the preview never navigates or fetches resources.
  markdown.renderer.rules.link_open = () => '<span class="md-link">';
  markdown.renderer.rules.link_close = () => '</span>';
  markdown.renderer.rules.image = (tokens, index, options, env, self) =>
    markdown.utils.escapeHtml(self.renderInlineAsText(tokens[index].children, options, env));
  for (const rule of ["th_open", "td_open"]) {
    markdown.renderer.rules[rule] = (tokens, index) => `<${tokens[index].tag}>`;
  }
}
let raw = false, renderedOutput;
const copy = {
  zh: {title:"AGY 任务监控",recent:"最近任务",empty:"暂无 AGY 任务",stop:"停止",model:"模型",elapsed:"耗时",exit:"退出码",output:"任务输出",raw:"原文",diagnostics:"诊断 · stderr",refresh:"刷新",active:"运行中",idle:"空闲",waiting:"等待 AGY 输出…",noOutput:"没有输出。",offline:"无法连接 AGY 任务监控。",confirm:"停止任务 {id}？",run:"开发任务",starting:"启动中",running:"运行中",stopping:"正在停止",succeeded:"已完成",failed:"失败",timed_out:"超时",stopped:"已停止",aborted:"已取消"},
  en: {title:"AGY Task Monitor",recent:"Recent tasks",empty:"No AGY tasks yet",stop:"Stop",model:"Model",elapsed:"Elapsed",exit:"Exit code",output:"Task output",raw:"Raw",diagnostics:"Diagnostics · stderr",refresh:"Refresh",active:"Running",idle:"Idle",waiting:"Waiting for AGY output…",noOutput:"No output.",offline:"Could not connect to the AGY task monitor.",confirm:"Stop task {id}?",run:"Development task",starting:"Starting",running:"Running",stopping:"Stopping",succeeded:"Completed",failed:"Failed",timed_out:"Timed out",stopped:"Stopped",aborted:"Cancelled"},
};
let locale = "zh", labels = copy.zh, selectedId, jobs = [], detail, listKey, timer, pending = false;
const active = job => ["starting", "running", "stopping"].includes(job?.status);
const label = value => Object.hasOwn(labels, value) ? labels[value] : value;

function put(id, value) {
  const node = $(id);
  if (node.textContent !== String(value)) node.textContent = value;
}

function appearance(value) {
  locale = value?.locale?.startsWith("en") ? "en" : "zh";
  labels = copy[locale];
  document.documentElement.lang = locale === "en" ? "en" : "zh-CN";
  document.documentElement.dataset.base = value?.base ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  document.title = labels.title;
  document.querySelectorAll("[data-label]").forEach(node => { node.textContent = labels[node.dataset.label]; });
  $("refresh").title = labels.refresh;
  $("refresh").setAttribute("aria-label", labels.refresh);
  render();
}

function render() {
  const live = jobs.some(active);
  put("activity", live ? labels.active : labels.idle);
  $("activity").dataset.live = live;
  put("count", jobs.length);
  $("jobs").closest("section").hidden = !jobs.length;
  const key = JSON.stringify([locale, jobs.map(job => [job.jobId, job.status])]);
  if (key !== listKey) {
    listKey = key;
    const focus = document.activeElement?.dataset?.jobId;
    $("jobs").replaceChildren(...jobs.map(job => {
      const li = document.createElement("li"), button = document.createElement("button");
      const title = document.createElement("strong"), id = document.createElement("code"), state = document.createElement("b");
      button.type = "button";
      button.className = "job";
      button.dataset.jobId = job.jobId;
      title.textContent = label(job.action);
      id.textContent = job.jobId;
      state.textContent = label(job.status);
      state.dataset.state = job.status;
      button.append(title, id, state);
      button.addEventListener("click", () => {
        if (selectedId === job.jobId) return;
        selectedId = job.jobId;
        detail = undefined;
        $("diagnostics").open = false;
        $("stdout").scrollTop = 0;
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
  $("empty").hidden = !!job;
  if (!job) return;
  put("task-title", label(job.action));
  put("job-id", job.jobId);
  put("state", label(job.status));
  $("state").dataset.state = job.status;
  $("stop").hidden = !active(job);
  $("stop").disabled = job.status === "stopping" || pending;
  put("model", job.model ?? "—");
  const seconds = Math.max(0, Math.floor(((job.finishedAt ?? Date.now()) - job.startedAt) / 1000));
  put("elapsed", [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(n => String(n).padStart(2, "0")).join(":"));
  put("exit", job.exitCode ?? "—");
  $("error").hidden = !detail?.error;
  put("error", detail?.error ?? "");
  renderOutput(job);
  $("diagnostics").hidden = !detail?.stderr;
  put("stderr", detail?.stderr ?? "");
}

function renderOutput(job) {
  const stdout = $("stdout");
  const content = detail?.stdout || "";
  const text = content || (active(job) || !detail ? labels.waiting : labels.noOutput);
  const mode = raw || !markdown ? "raw" : "markdown";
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

function notice(message) {
  put("notice", message);
  $("notice").hidden = !message;
}

async function refresh() {
  if (!bridge?.invoke || pending) return;
  pending = true;
  clearTimeout(timer);
  try {
    ({ jobs } = await bridge.invoke("agy.jobs"));
    if (!jobs.some(job => job.jobId === selectedId)) {
      selectedId = jobs[0]?.jobId;
      detail = undefined;
    }
    const job = jobs.find(item => item.jobId === selectedId);
    if (job && (!detail || detail.jobId !== job.jobId || detail.outputRevision !== job.outputRevision || detail.status !== job.status)) {
      const result = await bridge.invoke("agy.status", { jobId: job.jobId });
      if (job.jobId !== selectedId) return;
      if (!result.ok) throw new Error(result.error);
      detail = result;
    }
    notice("");
  } catch (error) {
    notice(`${labels.offline} ${error.message ?? ""}`.trim());
  } finally {
    pending = false;
    render();
    timer = setTimeout(refresh, detail?.jobId !== selectedId && selectedId ? 300 : 2000);
  }
}

if (!markdown) {
  raw = true;
  $("preview").hidden = true;
  $("raw").setAttribute("aria-pressed", "true");
}
for (const id of ["preview", "raw"]) $(id).addEventListener("click", () => {
  raw = id === "raw";
  $("raw").setAttribute("aria-pressed", String(raw));
  $("preview").setAttribute("aria-pressed", String(!raw));
  render();
});
$("refresh").addEventListener("click", refresh);
$("stop").addEventListener("click", async () => {
  if (pending || !selectedId || !window.confirm(labels.confirm.replace("{id}", selectedId))) return;
  pending = true;
  $("stop").disabled = true;
  try {
    const result = await bridge.invoke("agy.stop", { jobId: selectedId });
    if (!result.ok) throw new Error(result.error);
    detail = undefined;
    pending = false;
    await refresh();
  } catch (error) {
    notice(error.message ?? labels.offline);
  } finally {
    pending = false;
    render();
  }
});

appearance();
if (bridge?.invoke) {
  bridge.on?.("appearance:changed", appearance);
  bridge.invoke("app.getAppearance").then(appearance).catch(() => {});
  void refresh();
} else {
  $("refresh").disabled = true;
  notice(labels.offline);
}
window.addEventListener("pagehide", () => clearTimeout(timer));
