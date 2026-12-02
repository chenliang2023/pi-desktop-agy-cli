"use strict";
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { test } = require("node:test");

// Drive the real plugin lifecycle against a deterministic AGY stream-json child.
test("side-panel chat streams a multi-turn session and coexists with background jobs", async t => {
  const children = [];
  t.mock.method(require("node:child_process"), "spawn", (_binary, args) => {
    const child = Object.assign(new EventEmitter(), {
      pid: 4242,
      args,
      signals: [],
      written: [],
      stdout: Object.assign(new EventEmitter(), { setEncoding() {} }),
      stderr: Object.assign(new EventEmitter(), { setEncoding() {} }),
      stdin: { write(line) { child.written.push(line); return true; }, end() { child.ended = true; } },
    });
    child.kill = (signal = "SIGTERM") => { child.signals.push(signal); return true; };
    children.push(child);
    return child;
  });
  let tool;
  global.pi = {
    plugin: { getSettings: async () => ({ model: "gemini-4-neon-medium" }) },
    workspace: { get: async () => ({ path: __dirname }) },
    agent: { registerTool: async descriptor => { tool = descriptor; }, unregisterTool: async () => {} },
    commands: { register: async () => {}, unregister: async () => {} },
    ui: { revealView: async () => {} },
  };
  const plugin = require("../main.js");
  t.after(async () => { await plugin.onUnload(); delete global.pi; });
  await plugin.onLoad();

  const idle = await plugin.onPanelInvoke("agy.chat.state");
  assert.equal(idle.status, "idle");
  assert.deepEqual(idle.turns, []);
  assert.equal(children.length, 0);

  // First message starts one persistent stream-json session.
  const first = await plugin.onPanelInvoke("agy.chat.send", { prompt: "Remember ORBIT-77" });
  assert.equal(first.ok, true);
  assert.equal(children.length, 1);
  const chatChild = children[0];
  assert.deepEqual(chatChild.args.slice(0, 5), ["--print=", "--input-format", "stream-json", "--output-format", "stream-json"]);
  assert.ok(chatChild.args.includes("--dangerously-skip-permissions"));
  assert.deepEqual(chatChild.args.slice(-2), ["--print-timeout", "0s"]);
  assert.deepEqual(JSON.parse(chatChild.written[0]), { event: "user", message: { content: "Remember ORBIT-77" } });
  assert.equal(first.turns.length, 2);
  assert.equal(first.turns[0].role, "user");
  assert.equal(first.turns[1].status, "streaming");

  // Feed the exact NDJSON shapes observed from the real CLI, split across chunks.
  const emit = (event, splitAt) => {
    const line = `${JSON.stringify(event)}\n`;
    if (splitAt) {
      chatChild.stdout.emit("data", line.slice(0, splitAt));
      chatChild.stdout.emit("data", line.slice(splitAt));
    } else chatChild.stdout.emit("data", line);
  };
  emit({ event: "init", conversation_id: "conv-1", init: { model: "gemini-4-neon-medium", tools: ["view_file"] } }, 30);
  emit({ event: "step_update", step_update: { step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: "ORBIT" } });
  emit({ event: "step_update", step_update: { step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: "-77" } });
  let state = await plugin.onPanelInvoke("agy.chat.state");
  assert.equal(state.conversationId, "conv-1");
  assert.equal(state.turns[1].text, "ORBIT-77");
  assert.equal(state.status, "working");
  emit({ event: "result", result: { status: "SUCCESS", response: "ORBIT-77\n", duration_seconds: 5, num_turns: 1, usage: { total_tokens: 11118 } } });
  state = await plugin.onPanelInvoke("agy.chat.state");
  assert.equal(state.turns[1].status, "succeeded");
  assert.equal(state.status, "ready");
  assert.equal(state.usage.total_tokens, 11118);

  // A second turn reuses the same process and conversation.
  const second = await plugin.onPanelInvoke("agy.chat.send", { prompt: "What was the codeword?" });
  assert.equal(second.ok, true);
  assert.equal(children.length, 1);
  assert.equal(chatChild.written.length, 2);
  assert.equal(second.turns.length, 4);
  await assert.rejects(plugin.onPanelInvoke("agy.chat.send", { prompt: "too soon" }).then(r => { if (!r.ok) throw new Error(r.error); }), /still answering/);
  emit({ event: "result", result: { status: "SUCCESS", response: "ORBIT-77", num_turns: 2, usage: { total_tokens: 13318 } } });
  state = await plugin.onPanelInvoke("agy.chat.state");
  assert.equal(state.turns[3].text, "ORBIT-77");

  // A background job runs alongside the chat session.
  const job = await tool.execute({ action: "run", prompt: "Background work" }, { sessionId: "s1" });
  assert.equal(job.status, "running");
  assert.equal(children.length, 2);
  assert.ok(children[1].args.includes("--print"));
  children[1].stdout.emit("data", Buffer.from('{"event":"step_update","step_update":{"step_index":1,"state":"DONE","step_type":"agent_response","text_delta":"done"}}\n'));
  children[1].emit("close", 0, null);
  assert.equal((await tool.execute({ action: "status", jobId: job.jobId }, { sessionId: "s1" })).status, "succeeded");
  assert.equal((await plugin.onPanelInvoke("agy.chat.state")).turns.length, 4);

  // Cancelling a turn ends the session; the next send starts a fresh one.
  await plugin.onPanelInvoke("agy.chat.send", { prompt: "cancel me" });
  const stopped = await plugin.onPanelInvoke("agy.chat.stop");
  assert.equal(stopped.status, "closed");
  assert.equal(stopped.turns[stopped.turns.length - 1].status, "stopped");
  assert.ok(chatChild.signals.includes("SIGTERM"));
  chatChild.emit("close", null, "SIGTERM");
  const revived = await plugin.onPanelInvoke("agy.chat.send", { prompt: "new session" });
  assert.equal(revived.ok, true);
  assert.equal(children.length, 3);

  // Switching model starts a new session rather than reusing the old one.
  await plugin.onPanelInvoke("agy.chat.send", { prompt: "x", model: "claude-opus-5-5-high" });
  assert.equal(children.length, 4);
  const modelIndex = children[3].args.indexOf("--model");
  assert.equal(children[3].args[modelIndex + 1], "claude-opus-5-5-high");

  // Reset clears the transcript.
  const reset = await plugin.onPanelInvoke("agy.chat.reset");
  assert.deepEqual(reset.turns, []);
  assert.equal(reset.status, "idle");

  // Invalid payloads are rejected without launching anything.
  const before = children.length;
  const bad = await plugin.onPanelInvoke("agy.chat.send", { prompt: "" });
  assert.equal(bad.ok, false);
  assert.equal(children.length, before);
});