export const MINIMAL_PERSONA = "You are a helpful software engineer assistant.";

/**
 * Weak-mode Flash persona (dsh-router-standard w7, measured optimal for
 * Flash). Ported verbatim from v4-flash-godmode-opencode-go
 * preset/router-core.mjs: classify instruction + recall/converge/anti-runaway
 * anchors + deep-think closing rule. The persona carries the near-field
 * guidance statically, so no dynamic guide injection is needed.
 */
export const WEAK_FLASH =
  "You are a helpful assistant.\n" +
  "Before acting, decide the task type (build or fix) and adopt the matching " +
  "style: build → hands-on production; fix → inspect-and-plan.\n" +
  "Before acting, briefly review what you have already done in this session " +
  "and continue from where you left off; do not repeat completed steps. " +
  "Do not run environment checks (echo, whoami, uname, node --version, date) " +
  "or exhaustive grep/glob scans.\n" +
  "Think deeply about the architecture, edge cases, and integration points " +
  "before writing. Do not spend reasoning on the environment or tooling. " +
  "Produce when your information is complete, and end each reasoning block " +
  "with a decision or an information need.";

export type AnchorStrategy = "flash" | "pro";

export interface ModelIdentity {
  provider: string;
  id: string;
  name?: string;
}

export interface AnchorConfig {
  enabled: boolean;
  flashModelIds: string[];
  proModelIds: string[];
  reanchorProAfterCompaction: boolean;
}

export const DEFAULT_CONFIG: AnchorConfig = {
  enabled: true,
  flashModelIds: ["deepseek-v4-flash"],
  proModelIds: ["deepseek-v4-pro"],
  reanchorProAfterCompaction: true,
};

export function normalizeModelId(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function matchesAlias(candidate: string, aliases: readonly string[]): boolean {
  const normalized = normalizeModelId(candidate);
  return aliases.some((alias) => {
    const expected = normalizeModelId(alias);
    return expected.length > 0 && normalized.includes(expected);
  });
}

export function classifyModel(
  model: ModelIdentity | undefined,
  config: Pick<AnchorConfig, "flashModelIds" | "proModelIds"> = DEFAULT_CONFIG,
): AnchorStrategy | undefined {
  if (!model) return undefined;
  const candidates = [
    model.id,
    model.name ?? "",
    `${model.provider}/${model.id}`,
  ].filter(Boolean);
  if (
    candidates.some((candidate) =>
      matchesAlias(candidate, config.flashModelIds),
    )
  )
    return "flash";
  if (
    candidates.some((candidate) => matchesAlias(candidate, config.proModelIds))
  )
    return "pro";
  return undefined;
}

export function modelKey(model: ModelIdentity): string {
  return `${normalizeModelId(model.provider)}/${normalizeModelId(model.id)}`;
}

export function mergeConfig(
  ...sources: Array<Partial<AnchorConfig> | undefined>
): AnchorConfig {
  const merged = Object.assign({}, DEFAULT_CONFIG, ...sources);
  return {
    enabled: merged.enabled === true,
    flashModelIds: validIds(merged.flashModelIds, DEFAULT_CONFIG.flashModelIds),
    proModelIds: validIds(merged.proModelIds, DEFAULT_CONFIG.proModelIds),
    reanchorProAfterCompaction: merged.reanchorProAfterCompaction !== false,
  };
}

function validIds(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return [...fallback];
  const ids = value.filter(
    (item): item is string =>
      typeof item === "string" && item.trim().length > 0,
  );
  return ids.length > 0 ? [...new Set(ids)] : [...fallback];
}
