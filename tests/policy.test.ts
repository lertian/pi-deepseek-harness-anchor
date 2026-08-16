import assert from "node:assert/strict";
import test from "node:test";
import {
  WEAK_FLASH,
  classifyModel,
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

test("Flash weak persona carries the w7 anchors", () => {
  assert.match(WEAK_FLASH, /decide the task type \(build or fix\)/);
  assert.match(WEAK_FLASH, /do not repeat completed steps/);
  assert.match(WEAK_FLASH, /Do not run environment checks/);
  assert.match(WEAK_FLASH, /Think deeply about the architecture/);
  assert.match(WEAK_FLASH, /end each reasoning block/);
});
