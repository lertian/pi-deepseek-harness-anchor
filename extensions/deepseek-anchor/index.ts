import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CONFIG_DIR_NAME,
  getAgentDir,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { registerStrReplaceEditor, STR_REPLACE_EDITOR_NAME } from "./editor.js";
import {
  DEFAULT_CONFIG,
  MINIMAL_PERSONA,
  classifyModel,
  flashGuideFor,
  mergeConfig,
  modelKey,
  type AnchorConfig,
  type AnchorStrategy,
  type ModelIdentity,
} from "./policy.js";

const STATE_TYPE = "deepseek-anchor-state";
const GUIDE_TYPE = "deepseek-anchor-guide";
const STATUS_KEY = "deepseek-anchor";
const BOOTSTRAP_TOOLS = ["bash", STR_REPLACE_EDITOR_NAME];
const PRO_RECOVERY_TOOLS = [
  "bash",
  STR_REPLACE_EDITOR_NAME,
  "read",
  "write",
  "edit",
  "grep",
  "find",
  "ls",
];

type Phase = "anchoring" | "promoted" | "disabled";

interface StateEntry {
  version: 1;
  phase: Phase;
  strategy: AnchorStrategy;
  modelKey: string;
  epoch: number;
  mode: "initial" | "recovery";
  restoreTools: string[];
  reason: string;
}

function readJson(path: string): Partial<AnchorConfig> | undefined {
  if (!existsSync(path)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Partial<AnchorConfig>)
      : undefined;
  } catch (error) {
    throw new Error(`Could not parse DeepSeek anchor config at ${path}.`, { cause: error });
  }
}

function toModelIdentity(
  model: ExtensionContext["model"],
): ModelIdentity | undefined {
  if (!model) return undefined;
  return { provider: model.provider, id: model.id, name: model.name };
}

function hasConversation(ctx: ExtensionContext): boolean {
  return ctx.sessionManager
    .getBranch()
    .some(
      (entry) =>
        entry.type === "message" &&
        (entry.message.role === "user" || entry.message.role === "assistant"),
    );
}

function savedState(
  ctx: ExtensionContext,
  key: string,
): StateEntry | undefined {
  const states: StateEntry[] = [];
  for (const entry of ctx.sessionManager.getBranch()) {
    if (entry.type !== "custom" || entry.customType !== STATE_TYPE) continue;
    const data = entry.data as StateEntry | undefined;
    if (data?.version === 1 && data.modelKey === key) states.push(data);
  }
  return states.at(-1);
}

export default function deepSeekAnchor(pi: ExtensionAPI): void {
  registerStrReplaceEditor(pi);

  let config = DEFAULT_CONFIG;
  let state: StateEntry | undefined;
  let sessionReady = false;
  let restoreTools: string[] = [];
  const guided = new Set<string>();

  function activeWithoutEditor(): string[] {
    return pi
      .getActiveTools()
      .filter((name) => name !== STR_REPLACE_EDITOR_NAME);
  }

  function loadConfig(ctx: ExtensionContext): AnchorConfig {
    const globalPath = join(getAgentDir(), "deepseek-anchor.json");
    const projectPath = join(ctx.cwd, CONFIG_DIR_NAME, "deepseek-anchor.json");
    try {
      const global = readJson(globalPath);
      const project = ctx.isProjectTrusted()
        ? readJson(projectPath)
        : undefined;
      return mergeConfig(global, project);
    } catch (error) {
      ctx.ui.notify(
        `DeepSeek anchor config ignored: ${String(error)}`,
        "warning",
      );
      return DEFAULT_CONFIG;
    }
  }

  function targetFor(
    ctx: ExtensionContext,
  ):
    | { model: ModelIdentity; strategy: AnchorStrategy; key: string }
    | undefined {
    if (!config.enabled) return undefined;
    const model = toModelIdentity(ctx.model);
    const strategy = classifyModel(model, config);
    return model && strategy
      ? { model, strategy, key: modelKey(model) }
      : undefined;
  }

  function persist(next: StateEntry): void {
    state = next;
    pi.appendEntry(STATE_TYPE, next);
  }

  function updateStatus(ctx: ExtensionContext): void {
    if (!state || state.phase === "disabled") {
      ctx.ui.setStatus(STATUS_KEY, undefined);
      return;
    }
    ctx.ui.setStatus(STATUS_KEY, `anchor:${state.strategy}/${state.phase}`);
  }

  function promotedTools(): string[] {
    return [...new Set([...restoreTools, STR_REPLACE_EDITOR_NAME])];
  }

  function applyTools(ctx: ExtensionContext): void {
    if (!state || state.phase === "disabled") {
      pi.setActiveTools(restoreTools);
    } else if (state.phase === "promoted") {
      pi.setActiveTools(promotedTools());
    } else {
      const requested =
        state.mode === "recovery" ? PRO_RECOVERY_TOOLS : BOOTSTRAP_TOOLS;
      const available = new Set(pi.getAllTools().map((tool) => tool.name));
      const selected = requested.filter((name) => available.has(name));
      const missingRequired = BOOTSTRAP_TOOLS.filter(
        (name) => !available.has(name),
      );
      if (missingRequired.length > 0) {
        ctx.ui.notify(
          `DeepSeek anchor disabled; missing tools: ${missingRequired.join(", ")}`,
          "warning",
        );
        persist({
          ...state,
          phase: "promoted",
          reason: "missing-bootstrap-tool",
        });
        pi.setActiveTools(promotedTools());
      } else {
        pi.setActiveTools(selected);
      }
    }
    updateStatus(ctx);
  }

  function arm(
    ctx: ExtensionContext,
    target: { strategy: AnchorStrategy; key: string },
    mode: "initial" | "recovery",
    reason: string,
  ): void {
    const current = activeWithoutEditor();
    const currentlyNarrow =
      state?.phase === "anchoring" &&
      BOOTSTRAP_TOOLS.every((name) => pi.getActiveTools().includes(name));
    if (!currentlyNarrow) restoreTools = current;
    const next: StateEntry = {
      version: 1,
      phase: "anchoring",
      strategy: target.strategy,
      modelKey: target.key,
      epoch: (state?.epoch ?? 0) + 1,
      mode,
      restoreTools: [...restoreTools],
      reason,
    };
    persist(next);
    applyTools(ctx);
  }

  function promote(ctx: ExtensionContext, reason: string): void {
    if (!state || state.phase !== "anchoring") return;
    persist({ ...state, phase: "promoted", reason });
    applyTools(ctx);
  }

  function initialize(ctx: ExtensionContext): void {
    config = loadConfig(ctx);
    const current = activeWithoutEditor();
    restoreTools = current;
    const target = targetFor(ctx);
    if (!target) {
      state = undefined;
      pi.setActiveTools(restoreTools);
      updateStatus(ctx);
      return;
    }

    const restored = savedState(ctx, target.key);
    if (restored) {
      state = restored;
      restoreTools = restored.restoreTools;
      applyTools(ctx);
      return;
    }

    if (hasConversation(ctx)) {
      persist({
        version: 1,
        phase: "promoted",
        strategy: target.strategy,
        modelKey: target.key,
        epoch: 0,
        mode: "initial",
        restoreTools: [...restoreTools],
        reason: "existing-session",
      });
      applyTools(ctx);
      return;
    }

    arm(ctx, target, "initial", "session-start");
  }

  pi.on("session_start", (_event, ctx) => {
    sessionReady = true;
    initialize(ctx);
  });

  pi.on("model_select", (event, ctx) => {
    if (!sessionReady) return;
    config = loadConfig(ctx);
    const model = toModelIdentity(event.model);
    const strategy = classifyModel(model, config);
    if (!model || !strategy) {
      const previous = toModelIdentity(event.previousModel);
      const previousWasTarget =
        classifyModel(previous, config) !== undefined || state !== undefined;
      if (!previousWasTarget) return;
      state = undefined;
      pi.setActiveTools(restoreTools);
      updateStatus(ctx);
      return;
    }
    const key = modelKey(model);
    if (event.source === "restore") {
      initialize(ctx);
      return;
    }
    arm(ctx, { strategy, key }, "initial", "model-select");
  });

  pi.on("before_agent_start", (event, ctx) => {
    const target = targetFor(ctx);
    if (!target) return;
    if (!state || state.modelKey !== target.key)
      arm(ctx, target, "initial", "before-agent-start");
    if (!state || state.phase !== "anchoring") return;
    applyTools(ctx);

    if (state.strategy !== "flash" || !config.flashNearFieldGuidance) {
      return { systemPrompt: MINIMAL_PERSONA };
    }

    const guide = flashGuideFor(event.prompt);
    const guideKey = `${state.epoch}:${event.prompt}`;
    if (!guide || guided.has(guideKey))
      return { systemPrompt: MINIMAL_PERSONA };
    guided.add(guideKey);
    return {
      systemPrompt: MINIMAL_PERSONA,
      message: {
        customType: GUIDE_TYPE,
        content: guide,
        display: false,
        details: { epoch: state.epoch, strategy: state.strategy },
      },
    };
  });

  pi.on("tool_call", (_event, ctx) => {
    const target = targetFor(ctx);
    if (!target || state?.modelKey !== target.key) return;
    promote(ctx, "tool-call");
  });

  pi.on("message_end", (event, ctx) => {
    if (event.message.role !== "assistant" || state?.strategy !== "pro") return;
    if (
      event.message.stopReason === "error" ||
      event.message.stopReason === "aborted"
    )
      return;
    const target = targetFor(ctx);
    if (!target || state.modelKey !== target.key) return;
    promote(ctx, "assistant-message");
  });

  pi.on("session_compact", (event, ctx) => {
    const target = targetFor(ctx);
    if (
      event.willRetry ||
      !target ||
      target.strategy !== "pro" ||
      !config.reanchorProAfterCompaction
    )
      return;
    arm(ctx, target, "recovery", "compaction");
  });

  pi.on("session_tree", (_event, ctx) => {
    initialize(ctx);
  });

  pi.registerCommand("deepseek-anchor", {
    description:
      "Show or control DeepSeek anchoring: status | rearm | promote | off | on",
    handler: async (args, ctx) => {
      const action = args.trim().toLowerCase() || "status";
      const target = targetFor(ctx);
      if (action === "status") {
        const model = ctx.model
          ? `${ctx.model.provider}/${ctx.model.id}`
          : "none";
        const currentState = state
          ? `${state.strategy}/${state.phase}/${state.mode}`
          : "inactive";
        ctx.ui.notify(
          `DeepSeek anchor: model=${model}, state=${currentState}`,
          "info",
        );
        return;
      }
      if (action === "promote") {
        promote(ctx, "manual");
        return;
      }
      if (action === "off") {
        if (state) persist({ ...state, phase: "disabled", reason: "manual" });
        pi.setActiveTools(restoreTools);
        updateStatus(ctx);
        return;
      }
      if (action === "on" || action === "rearm") {
        if (!target) {
          ctx.ui.notify(
            "Current model is not a configured DeepSeek Pro or Flash model.",
            "warning",
          );
          return;
        }
        arm(ctx, target, "initial", `manual-${action}`);
        return;
      }
      ctx.ui.notify(
        "Usage: /deepseek-anchor [status|rearm|promote|off|on]",
        "warning",
      );
    },
  });
}
