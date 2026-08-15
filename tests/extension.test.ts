import assert from "node:assert/strict";
import test from "node:test";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import deepSeekAnchor from "../extensions/deepseek-anchor/index.js";
import { MINIMAL_PERSONA } from "../extensions/deepseek-anchor/policy.js";

type Handler = (event: any, ctx: ExtensionContext) => any;
type BranchEntry = Record<string, any>;

function identity(id: string, provider = "test") {
  return { provider, id, name: id };
}

function harness(modelId: string) {
  const handlers = new Map<string, Handler[]>();
  const tools = new Set([
    "read",
    "bash",
    "edit",
    "write",
    "grep",
    "find",
    "ls",
  ]);
  let active = [...tools];
  let model = identity(modelId);
  let branch: BranchEntry[] = [];

  const pi = {
    on(event: string, handler: Handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
    registerTool(tool: { name: string }) {
      tools.add(tool.name);
      active = [...new Set([...active, tool.name])];
    },
    registerCommand() {},
    getActiveTools() {
      return [...active];
    },
    getAllTools() {
      return [...tools].map((name) => ({ name }));
    },
    setActiveTools(names: string[]) {
      active = names.filter((name) => tools.has(name));
    },
    appendEntry(customType: string, data: unknown) {
      branch.push({ type: "custom", customType, data });
    },
  } as unknown as ExtensionAPI;

  const ctx = {
    cwd: "/tmp/pi-deepseek-anchor-test",
    get model() {
      return model;
    },
    isProjectTrusted: () => false,
    sessionManager: {
      getBranch: () => branch,
    },
    ui: {
      notify() {},
      setStatus() {},
    },
  } as unknown as ExtensionContext;

  deepSeekAnchor(pi);

  async function emit(event: string, payload: any = {}): Promise<any[]> {
    const results = [];
    for (const handler of handlers.get(event) ?? [])
      results.push(await handler(payload, ctx));
    return results;
  }

  return {
    emit,
    active: () => [...active],
    setActive(names: string[]) {
      active = names.filter((name) => tools.has(name));
    },
    addTool(name: string) {
      tools.add(name);
      active = [...new Set([...active, name])];
    },
    switchModel(id: string, provider = "test") {
      const previousModel = model;
      model = identity(id, provider);
      return { model, previousModel, source: "set" };
    },
    branch: () => structuredClone(branch),
    setBranch(entries: BranchEntry[]) {
      branch = structuredClone(entries);
    },
  };
}

const FULL_DEEPSEEK_TOOLS = [
  "bash",
  "edit",
  "find",
  "grep",
  "ls",
  "read",
  "str_replace_editor",
  "write",
];

test("Flash marker IDs start on the Minimal tool pair and promote only on a tool call", async () => {
  const run = harness("g-deepseek-v4-flash");
  await run.emit("session_start", { reason: "startup" });
  assert.deepEqual(run.active(), ["bash", "str_replace_editor"]);

  const [before] = await run.emit("before_agent_start", {
    prompt: "解释这个选择",
  });
  assert.equal(before.systemPrompt, MINIMAL_PERSONA);
  assert.equal(before.message.customType, "deepseek-anchor-guide");

  await run.emit("message_end", {
    message: { role: "assistant", stopReason: "stop" },
  });
  assert.deepEqual(run.active(), ["bash", "str_replace_editor"]);

  await run.emit("tool_call", { toolName: "bash", input: {} });
  assert.deepEqual(run.active().sort(), FULL_DEEPSEEK_TOOLS);
});

test("Pro marker IDs promote on a successful text response but not an error", async () => {
  const run = harness("g-deepseek-v4-pro");
  await run.emit("session_start", { reason: "startup" });
  assert.deepEqual(run.active(), ["bash", "str_replace_editor"]);

  await run.emit("message_end", {
    message: { role: "assistant", stopReason: "error" },
  });
  assert.deepEqual(run.active(), ["bash", "str_replace_editor"]);

  await run.emit("message_end", {
    message: { role: "assistant", stopReason: "stop" },
  });
  assert.deepEqual(run.active().sort(), FULL_DEEPSEEK_TOOLS);
});

test("tree navigation restores anchoring and promoted branch state", async () => {
  const run = harness("deepseek-v4-pro");
  await run.emit("session_start", { reason: "startup" });
  const anchoringBranch = run.branch();
  await run.emit("message_end", {
    message: { role: "assistant", stopReason: "stop" },
  });
  const promotedBranch = run.branch();

  run.setBranch(anchoringBranch);
  await run.emit("session_tree", {});
  assert.deepEqual(run.active(), ["bash", "str_replace_editor"]);

  run.setBranch(promotedBranch);
  await run.emit("session_tree", {});
  assert.deepEqual(run.active().sort(), FULL_DEEPSEEK_TOOLS);
});

test("non-target to non-target model changes do not overwrite active tools", async () => {
  const run = harness("gpt-5");
  await run.emit("session_start", { reason: "startup" });
  run.addTool("custom_tool");
  const event = run.switchModel("claude-sonnet-4");
  await run.emit("model_select", event);
  assert.ok(run.active().includes("custom_tool"));
  assert.ok(!run.active().includes("str_replace_editor"));
});

test("an empty pre-anchor tool set is restored when leaving DeepSeek", async () => {
  const run = harness("deepseek-v4-pro");
  run.setActive([]);
  await run.emit("session_start", { reason: "startup" });
  assert.deepEqual(run.active(), ["bash", "str_replace_editor"]);

  const event = run.switchModel("gpt-5");
  await run.emit("model_select", event);
  assert.deepEqual(run.active(), []);
});

test("overflow retry does not start a partial recovery anchor", async () => {
  const run = harness("deepseek-v4-pro");
  await run.emit("session_start", { reason: "startup" });
  await run.emit("message_end", {
    message: { role: "assistant", stopReason: "stop" },
  });

  await run.emit("session_compact", { willRetry: true });
  const [retry] = await run.emit("before_agent_start", { prompt: "continue" });
  assert.equal(retry, undefined);

  await run.emit("session_compact", { willRetry: false });
  const [nextTurn] = await run.emit("before_agent_start", {
    prompt: "continue",
  });
  assert.equal(nextTurn.systemPrompt, MINIMAL_PERSONA);
});
