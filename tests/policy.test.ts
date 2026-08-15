import assert from "node:assert/strict";
import test from "node:test";
import {
  FLASH_GUIDE_COMPLEX,
  FLASH_GUIDE_SIMPLE,
  classifyModel,
  classifyTask,
  flashGuideFor,
  mergeConfig,
} from "../extensions/deepseek-anchor/policy.js";

test("matches model IDs containing the configured Flash and Pro markers", () => {
  assert.equal(
    classifyModel({ provider: "opencode-go", id: "g-deepseek-v4-flash" }),
    "flash",
  );
  assert.equal(classifyModel({ provider: "deepseek", id: "v4-pro" }), "pro");
  assert.equal(
    classifyModel({ provider: "deepseek", id: "deepseek-chat" }),
    undefined,
  );
  assert.equal(
    classifyModel({ provider: "proxy", id: "acme-deepseek-v4-pro-2026" }),
    "pro",
  );
  assert.equal(classifyModel({ provider: "openai", id: "gpt-5" }), undefined);
});

test("supports explicit aliases for proxy model ids", () => {
  const config = mergeConfig({
    flashModelIds: ["company-flash"],
    proModelIds: ["company-pro"],
  });
  assert.equal(
    classifyModel({ provider: "proxy", id: "prefix-company-flash-v2" }, config),
    "flash",
  );
  assert.equal(
    classifyModel({ provider: "proxy", id: "prefix-company-pro-v2" }, config),
    "pro",
  );
});

test("classifies build, fix, and ambiguous tasks", () => {
  assert.equal(classifyTask("帮我写一个网页"), "build");
  assert.equal(classifyTask("修复登录报错"), "fix");
  assert.equal(classifyTask("开发并修复"), "weak");
});

test("only ambiguous Flash tasks receive near-field guidance", () => {
  assert.equal(flashGuideFor("帮我写一个网页"), undefined);
  assert.equal(flashGuideFor("解释一下这个选择"), FLASH_GUIDE_SIMPLE);
  assert.equal(
    flashGuideFor("请全面分析这个系统的架构与边界，然后说明选择"),
    FLASH_GUIDE_COMPLEX,
  );
});
