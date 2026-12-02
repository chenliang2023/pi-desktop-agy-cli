"use strict";
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { test } = require("node:test");

// Use the real plugin lifecycle with a deterministic AGY child process.
test("background submission, session ownership, history and termination", async t => {
  const children = [];
  t.mock.method(require("node:child_process"), "spawn", (_binary, args) => {
    const child = Object.assign(new EventEmitter(), { pid: 123, stdout: new EventEmitter(), stderr: new EventEmitter(), args, signals: [] });
    child.kill = (signal = "SIGTERM") => { child.signals.push(signal); return true; };
    children.push(child);
    return child;
  });
  let tool, command, revealed;
  global.pi = {
    plugin: { getSettings: async () => ({ model: "gemini-4-hydrogen-high" }) },
    workspace: { get: async () => ({ path: __dirname }) },
    agent: { registerTool: async descriptor => { tool = descriptor; }, unregisterTool: async () => {} },
    commands: { register: async descriptor => { command = descriptor; }, unregister: async () => {} },
    ui: { revealView: async options => { revealed = options; } },
  };
  const plugin = require("../main.js");
  t.after(async () => { await plugin.onUnload(); delete global.pi; });
  await plugin.onLoad();
  await command.run();
  const manifest = require("../manifest.json");
  assert.equal(command.id, manifest.contributes.commands[0].id);
  assert.deepEqual(revealed, { viewId: manifest.contributes.views[0].id });
  assert.ok(manifest.permissions.includes("ui.view"));
  const controller = new AbortController();
  const session = { sessionId: "a" };
  const execute = (args, context = session) => tool.execute(args, context);
  const status = jobId => execute({ action: "status", jobId });
  assert.equal((await status()).status, "idle");
  assert.equal(children.length, 0);

  const first = await execute({ action: "run", prompt: "Example" }, { ...session, signal: controller.signal });
  assert.equal(first.status, "running");
  assert.equal(first.model, "gemini-4-hydrogen-high");
  assert.deepEqual(children[0].args.slice(children[0].args.indexOf("--print-timeout"), -2), ["--print-timeout", "3600s"]);
  controller.abort();
  assert.deepEqual(children[0].signals, []);
  const step = (index, state, extra = {}) => JSON.stringify({ event: "step_update", step_update: { step_index: index, state, ...extra } }) + "\n";
  children[0].stdout.emit("data", step(1, "ACTIVE", { step_type: "agent_response", text_delta: "partial " }));
  children[0].stdout.emit("data", step(1, "ACTIVE", { step_type: "agent_response", text_delta: "output" }));
  assert.equal((await status(first.jobId)).stdout, "partial output");
  assert.equal((await status()).jobId, first.jobId);
  assert.equal((await execute({ action: "status", jobId: first.jobId }, { sessionId: "b" })).ok, false);
  assert.equal((await execute({ action: "stop" })).ok, false);
  await assert.rejects(execute({ action: "run", prompt: "Another job" }), /already running/);
  children[0].emit("close", 0, null);
  assert.equal((await status(first.jobId)).status, "succeeded");
  assert.equal((await status()).status, "succeeded");

  const second = await execute({ action: "run", prompt: "Stop this" });
  assert.equal((await status()).jobId, second.jobId);
  assert.equal((await plugin.onPanelInvoke("agy.stop", { jobId: first.jobId })).ok, false);
  assert.equal((await plugin.onPanelInvoke("agy.stop", { jobId: second.jobId })).status, "stopping");
  await assert.rejects(execute({ action: "run", prompt: "Still busy" }), /already running/);
  children[1].emit("close", null, "SIGTERM");
  assert.equal((await status(second.jobId)).status, "stopped");

  await assert.rejects(execute({ action: "run", prompt: "Invalid timeout", timeoutSeconds: 3601 }), /timeoutSeconds/);
  assert.equal(children.length, 2);
  const third = await execute({ action: "run", prompt: "Deadline", timeoutSeconds: 1 });
  for (let i = 0; i < 60 && children[2].signals.length === 0; i++) await delay(25);
  assert.deepEqual(children[2].signals, ["SIGTERM"]);
  children[2].emit("close", null, "SIGTERM");
  assert.equal((await status(third.jobId)).status, "timed_out");
  assert.deepEqual((await plugin.onPanelInvoke("agy.jobs")).jobs.map(item => item.jobId), [third.jobId, second.jobId, first.jobId]);
  await assert.rejects(plugin.onPanelInvoke("agy.run", {}), /Unknown/);
});
