"use strict";
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { test } = require("node:test");
const { internals } = require("../main.js");

// Event shapes below are copied from a live `agy --output-format stream-json` run.
const toolStep = (index, state, extra = {}) => ({
  event: "step_update",
  step_update: { step_index: index, state, step_type: "tool", ...extra },
});

function blankJob() {
  return {
    action: "run", streaming: true, model: "gemini-4-hydrogen-high", status: "running",
    startedAt: Date.now(), finishedAt: null, exitCode: null, signal: null,
    stdout: "", stderr: "", error: "", outputRevision: 0, stopRequested: false,
    conversationId: null, usage: null, reported: null,
    events: [], steps: new Map(), eventSeq: 0, droppedEvents: 0, buffer: "", chatter: "",
  };
}

test("a run streams structured events instead of plain text", () => {
  const job = blankJob();
  const line = JSON.stringify(toolStep(2, "ACTIVE", {
    tool_name: "write_file",
    tool_info: { name: "write_file", parameters: { Path: "C:\\work\\note.txt" } },
  })) + "\n";
  // A single NDJSON line split across two chunks must still parse.
  internals.ndjson(job, line.slice(0, 40), event => internals.jobEvent(job, event));
  internals.ndjson(job, line.slice(40), event => internals.jobEvent(job, event));
  internals.jobEvent(job, toolStep(2, "DONE", {
    tool_name: "write_file", duration_seconds: 2.0588481,
    tool_info: { name: "write_file", parameters: { Path: "C:\\work\\note.txt" } },
  }));

  const entries = internals.eventsOf(job);
  assert.equal(entries.length, 1, "one timeline entry per step, not per delta");
  assert.equal(entries[0].kind, "tool");
  assert.equal(entries[0].title, "write_file");
  assert.equal(entries[0].state, "DONE");
  assert.equal(entries[0].args, "Path: C:\\work\\note.txt");
  assert.equal(entries[0].durationSeconds, 2.0588481);
  assert.ok(entries[0].finishedAt >= entries[0].startedAt);
  assert.equal(job.stdout, "", "tool events are not agent text");
});

test("agent text deltas accumulate and command output plus timings are kept", () => {
  const job = blankJob();
  const apply = event => internals.jobEvent(job, event);
  apply({ event: "init", conversation_id: "conv-9", init: { model: "gemini-4-neon-low", tools: ["view_file", "run_command"], permission_mode: "always-proceed" } });
  apply({ event: "step_update", step_update: { step_index: 6, state: "ACTIVE", step_type: "agent_response", text_delta: "Waiting " } });
  apply({ event: "step_update", step_update: { step_index: 6, state: "ACTIVE", step_type: "agent_response", text_delta: "for output." } });
  apply(toolStep(5, "DONE", {
    tool_name: "run_command", duration_seconds: 7.6315455,
    tool_info: { name: "run_command", parameters: { CommandLine: "node --version" }, output: "Command exited with code 0.\n\nv22.20.0\n" },
  }));
  apply({ event: "result", result: { status: "SUCCESS", response: "Waiting for output.\nDONE\n", duration_seconds: 21.4, num_turns: 1, usage: { total_tokens: 19556 } } });

  assert.equal(job.conversationId, "conv-9");
  assert.equal(job.model, "gemini-4-neon-low");
  assert.equal(job.stdout, "Waiting for output.\nDONE\n");
  assert.equal(job.usage.total_tokens, 19556);
  const entries = internals.eventsOf(job);
  const command = entries.find(entry => entry.title === "run_command");
  assert.match(command.output, /v22\.20\.0/);
  assert.equal(command.durationSeconds, 7.6315455);
  const message = entries.find(entry => entry.index === 6);
  assert.equal(message.text, "Waiting for output.");
  const result = entries.find(entry => entry.kind === "result");
  assert.equal(result.durationSeconds, 21.4);
  assert.equal(internals.classifyExit(job, 0), "succeeded");
});

test("errors, stderr and a failed result are reported as error events", () => {
  const job = blankJob();
  internals.jobEvent(job, toolStep(3, "ERROR", { tool_name: "run_command", tool_info: { name: "run_command", output: "permission denied" } }));
  internals.jobEvent(job, { event: "error", error: "stream broke" });
  internals.jobEvent(job, { event: "result", result: { status: "ERROR", error: "quota exhausted" } });

  const entries = internals.eventsOf(job);
  assert.equal(entries.filter(entry => entry.kind === "error" || entry.state === "ERROR").length, 3);
  assert.match(entries[0].error, /permission denied/);
  assert.equal(job.error, "quota exhausted");
  assert.equal(job.reported.status, "failed");
  // A zero exit code must not mask an error the stream already reported.
  assert.equal(internals.classifyExit(job, 0), "failed");
  const text = internals.timelineText(job);
  assert.match(text, /quota exhausted/);
  assert.match(text, /\[error\] run_command/);
});

test("secrets in tool arguments and output are redacted and bounded", () => {
  const job = blankJob();
  internals.jobEvent(job, toolStep(1, "DONE", {
    tool_name: "run_command",
    tool_info: { name: "run_command", parameters: { CommandLine: "curl -H 'authorization: Bearer super-secret'" }, output: "x".repeat(20000) },
  }));
  const entry = internals.eventsOf(job)[0];
  assert.match(entry.args, /\[redacted\]/);
  assert.ok(!entry.args.includes("super-secret"));
  assert.ok(entry.output.length <= 6001);
});

test("the event log stays bounded and reports how many entries were dropped", () => {
  const job = blankJob();
  for (let index = 0; index < 460; index += 1) {
    internals.jobEvent(job, { event: "step_update", step_update: { step_index: index, state: "DONE", step_type: "agent_response", text_delta: "x" } });
  }
  assert.ok(job.events.length <= 400);
  assert.ok(job.droppedEvents > 0);
  assert.match(internals.timelineText(job), /earlier events omitted/);
});

test("non-JSON chatter is preserved instead of silently discarded", () => {
  const job = blankJob();
  internals.ndjson(job, "Fetching available models...\n", event => internals.jobEvent(job, event));
  assert.equal(job.chatter, "Fetching available models...\n");
  assert.equal(job.events.length, 0);
});