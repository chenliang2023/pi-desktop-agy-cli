"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { internals } = require("../main.js");

const cwd = "C:\\Users\\Windows\\Desktop\\Task\\Pi-Plugin\\agy-cli";

function args(input) {
  return internals.buildAgyArgs(input, cwd);
}

test("automatic permission approval is on by default and supports explicit opt-out", () => {
  assert.deepEqual(args({ action: "run", prompt: "inspect the project" }), [
    "--model", "gemini-4-neon-medium", "--dangerously-skip-permissions", "--print", "inspect the project"
  ]);
  assert.deepEqual(args({ action: "run", prompt: "make the change", dangerouslySkipPermissions: false }), [
    "--model", "gemini-4-neon-medium", "--print", "make the change"
  ]);
  assert.deepEqual(internals.buildAcpArgs({}, cwd), ["acp", "--dangerously-skip-permissions"]);
  assert.deepEqual(internals.buildAcpArgs({ dangerouslySkipPermissions: false }, cwd), ["acp"]);
});

test("workspace paths cannot escape the project", () => {
  assert.throws(() => args({ action: "run", prompt: "x", addDir: ["..\\secrets"] }), /inside the current workspace/);
  assert.throws(() => args({ action: "plugin-validate", target: "C:\\Users\\Windows\\secret.zip" }), /inside the current workspace/);
});

test("MCP arguments stay argv items and flags precede the server name", () => {
  assert.deepEqual(args({
    action: "mcp-add",
    name: "local",
    commandOrUrl: "node",
    type: "stdio",
    env: ["TOKEN=not-a-shell-command"],
    mcpArgs: ["server.js", "--safe"]
  }), ["mcp", "add", "--type", "stdio", "--env", "TOKEN=not-a-shell-command", "local", "node", "server.js", "--safe"]);
});

test("model output parsing ignores status lines and deduplicates keys", () => {
  assert.deepEqual(internals.parseModels([
    "Fetching available models...",
    "gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)",
    "gemini-4-hydrogen-medium\tDuplicate",
    "claude-sonnet-4-6\tClaude Sonnet 4.6 (Thinking)",
    "Error: transient"
  ].join("\n")), [
    { key: "gemini-4-hydrogen-medium", name: "Gemini 4 Hydrogen (Medium)" },
    { key: "claude-sonnet-4-6", name: "Claude Sonnet 4.6 (Thinking)" }
  ]);
});

test("the single proxy setting validates and empty means direct", () => {
  assert.equal(internals.sanitizeSettings({}).proxyUrl, "http://127.0.0.1:7897");
  assert.equal(internals.sanitizeSettings({ proxyUrl: "" }).proxyUrl, "");
  assert.equal(internals.buildEnvironment({ proxyUrl: "" }).HTTP_PROXY, undefined);
  assert.equal(internals.buildEnvironment({ proxyUrl: "http://127.0.0.1:7897" }).HTTPS_PROXY, "http://127.0.0.1:7897");
  assert.throws(() => internals.sanitizeSettings({ proxyUrl: "file:///secret" }), /http, https, or socks5/);
});

test("tool input drops empty optional fields and keeps the selected model", () => {
  assert.deepEqual(internals.normalizeToolInput({ action: "run", prompt: "x", agent: "", project: "", outputFormat: "" }), { action: "run", prompt: "x" });
  assert.equal(internals.sanitizeSettings({ model: "claude-sonnet-4-6" }).model, "claude-sonnet-4-6");
  assert.deepEqual(internals.buildAgyArgs({ action: "run", prompt: "x", model: "claude-sonnet-4-6" }, cwd).slice(0, 2), ["--model", "claude-sonnet-4-6"]);
  assert.deepEqual(internals.buildAgyArgs({ action: "run", prompt: "x", model: "gemini-4-hydrogen-high", effort: "medium" }, cwd).slice(0, 2), ["--model", "gemini-4-hydrogen-high"]);
});

test("permission-denied empty runs are failures, not false successes", () => {
  assert.equal(internals.classifyExit({ action: "run", stopRequested: false, stdout: "", stderr: "no output produced — a tool required the command permission" }, 0), "failed");
  assert.equal(internals.classifyExit({ action: "run", stopRequested: false, stdout: "AGY_OK", stderr: "" }, 0), "succeeded");
});

test("sensitive-looking output is redacted and bounded", () => {
  const redacted = internals.safeError("Bearer super-secret access_token=abc123 https://user:pass@example.com sk-test");
  assert.match(redacted, /Bearer \[redacted\]/);
  assert.match(redacted, /access_token=\[redacted\]/);
  assert.match(redacted, /https:\/\/\[redacted\]@example\.com/);
  assert.match(redacted, /\[redacted\]/);
  assert.ok(redacted.length <= 4000);
});

test("all supported command families have an argv builder", () => {
  for (const action of internals.ACTIONS) {
    const input = action === "run" ? { action, prompt: "x" }
      : action === "conversation" ? { action, conversationId: "conversation-id" }
        : action === "prompt-interactive" ? { action, prompt: "x" }
          : action === "mcp-add" ? { action, name: "m", commandOrUrl: "node" }
            : action === "mcp-remove" || action === "mcp-enable" || action === "mcp-disable" ? { action, name: "m" }
              : action === "plugin-install" ? { action, target: "." }
                : action === "plugin-uninstall" || action === "plugin-enable" || action === "plugin-disable" ? { action, name: "plugin" }
                  : action === "plugin-link" ? { action, marketplace: "marketplace", target: "." }
                    : action === "remote-start" ? { action }
                      : action === "plugin-import" ? { action, source: "." }
                        : { action };
    assert.ok(Array.isArray(args(input)), action);
  }
});

test("the shipped model catalog matches the live AGY model list", () => {
  const keys = internals.MODEL_CATALOG.map(model => model.key);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(keys.includes("gemini-4-neon-high"));
  assert.ok(keys.includes("claude-opus-5-5-high"));
  assert.ok(keys.includes("gemini-pro-orchestrator-argon"));
  assert.equal(internals.DEFAULT_SETTINGS.model, "gemini-4-neon-medium");
  assert.ok(keys.includes(internals.DEFAULT_SETTINGS.model));
  for (const model of internals.MODEL_CATALOG) {
    assert.ok(model.name && model.family && model.tier, model.key);
  }
  // A catalog model keeps its own effort tier instead of receiving a conflicting --effort.
  assert.deepEqual(args({ action: "run", prompt: "x", model: "gemini-4-neon-high", effort: "low" }).slice(0, 2), ["--model", "gemini-4-neon-high"]);
});

test("chat stream events build turns from the verified AGY protocol", () => {
  const session = {
    status: "starting", revision: 0, conversationId: null, error: "", usage: null,
    turns: [{ id: "t2", role: "assistant", text: "", status: "streaming", tools: [], error: "" }],
    idleTimer: null, turnTimer: null,
  };
  const apply = event => internals.chatEvent(session, event);
  apply({ event: "init", conversation_id: "c-1", init: { model: "gemini-4-neon-low", tools: ["view_file", "run_command"] } });
  assert.equal(session.status, "ready");
  assert.equal(session.conversationId, "c-1");
  assert.equal(session.tools, 2);
  apply({ event: "step_update", step_update: { step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: "ORBIT" } });
  apply({ event: "step_update", step_update: { step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: "-77" } });
  assert.equal(session.turns[0].text, "ORBIT-77");
  apply({ event: "step_update", step_update: { step_index: 2, state: "ACTIVE", step_type: "view_file" } });
  apply({ event: "step_update", step_update: { step_index: 2, state: "DONE", step_type: "view_file" } });
  assert.deepEqual(session.turns[0].tools, [{ name: "view_file", state: "DONE" }]);
  apply({ event: "result", result: { status: "SUCCESS", response: "ORBIT-77\n", duration_seconds: 5, num_turns: 2, usage: { total_tokens: 100 } } });
  assert.equal(session.turns[0].status, "succeeded");
  assert.equal(session.turns[0].text, "ORBIT-77\n");
  assert.equal(session.status, "ready");
  assert.equal(session.usage.total_tokens, 100);

  session.turns.push({ id: "t4", role: "assistant", text: "", status: "streaming", tools: [], error: "" });
  apply({ event: "result", result: { status: "ERROR", response: "", error: "quota exhausted" } });
  assert.equal(session.turns[1].status, "failed");
  assert.equal(session.status, "error");
  assert.match(session.error, /quota exhausted/);
});
