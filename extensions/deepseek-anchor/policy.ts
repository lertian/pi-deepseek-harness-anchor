export const MINIMAL_PERSONA = "You are a helpful software engineer assistant.";

export const FLASH_GUIDE_SIMPLE =
  "Router: classify this task (build or fix) now, then adopt the matching style - " +
  "build: direct production; fix: inspect-first. Think deeply first, then commit and act.";

export const FLASH_GUIDE_COMPLEX =
  "Router: classify this task (build or fix) now, then adopt the matching style - " +
  "build: direct production; fix: inspect-first. Think deeply about the architecture, " +
  "edge cases, and integration points. Do not spend reasoning on the environment or tooling. " +
  "Produce when your information is complete. End each reasoning block with a decision or an information need.";

export type AnchorStrategy = "flash" | "pro";
export type TaskBand = "build" | "fix" | "weak";

export interface ModelIdentity {
  provider: string;
  id: string;
  name?: string;
}

export interface AnchorConfig {
  enabled: boolean;
  flashModelIds: string[];
  proModelIds: string[];
  flashNearFieldGuidance: boolean;
  reanchorProAfterCompaction: boolean;
}

export const DEFAULT_CONFIG: AnchorConfig = {
  enabled: true,
  flashModelIds: ["deepseek-v4-flash"],
  proModelIds: ["deepseek-v4-pro"],
  flashNearFieldGuidance: true,
  reanchorProAfterCompaction: true,
};

const BUILD_RE =
  /(开发|创建|写一个|生成|从零|做一个|游戏|网页|网站|构建|新项目|搭建|实现|做出|上线|落地|脚本|工具|应用|build|create|develop|generate|implement|make a|new project)/gi;
const FIX_RE =
  /(修复|修一下|调试|重构|维护|排查|报错|出错|崩溃|优化|审查|review|fix|debug|refactor|maintain|repair|broken|break|为什么|异常|故障|迁移|升级|兼容)/gi;
const COMPLEX_RE =
  /(重构|架构|全面|详细|设计|系统|优化|分析|survey|overview|architecture|refactor|comprehensive|detailed|design|system|optimize|analyze)/i;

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

function hitCount(pattern: RegExp, text: string): number {
  pattern.lastIndex = 0;
  return [...text.matchAll(pattern)].length;
}

export function classifyTask(text: string): TaskBand {
  const build = hitCount(BUILD_RE, text);
  const fix = hitCount(FIX_RE, text);
  if (build > fix) return "build";
  if (fix > build) return "fix";
  return "weak";
}

export function isComplexTask(text: string): boolean {
  return text.length > 120 || COMPLEX_RE.test(text);
}

export function flashGuideFor(text: string): string | undefined {
  if (classifyTask(text) !== "weak") return undefined;
  return isComplexTask(text) ? FLASH_GUIDE_COMPLEX : FLASH_GUIDE_SIMPLE;
}

export function mergeConfig(
  ...sources: Array<Partial<AnchorConfig> | undefined>
): AnchorConfig {
  const merged = Object.assign({}, DEFAULT_CONFIG, ...sources);
  return {
    enabled: merged.enabled === true,
    flashModelIds: validIds(merged.flashModelIds, DEFAULT_CONFIG.flashModelIds),
    proModelIds: validIds(merged.proModelIds, DEFAULT_CONFIG.proModelIds),
    flashNearFieldGuidance: merged.flashNearFieldGuidance !== false,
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
