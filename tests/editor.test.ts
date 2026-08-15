import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  editorParameters,
  executeEditor,
} from "../extensions/deepseek-anchor/editor.js";

test("publishes the canonical string-enum command schema", () => {
  const command = editorParameters.properties.command as {
    type?: string;
    enum?: string[];
  };
  assert.equal(command.type, "string");
  assert.deepEqual(command.enum, ["view", "create", "str_replace", "insert"]);
});

test("creates, views, replaces, and inserts using the DSH-compatible surface", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-deepseek-anchor-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "sample.txt");

  assert.equal(
    await executeEditor({
      command: "create",
      path,
      file_text: "one\ntwo\nthree",
    }),
    `New file created successfully at: ${path}`,
  );
  assert.match(
    await executeEditor({ command: "view", path, view_range: [2, -1] }),
    / {5}2 {2}two\n {5}3 {2}three/,
  );
  await executeEditor({
    command: "str_replace",
    path,
    old_str: "two",
    new_str: "TWO",
  });
  await executeEditor({
    command: "insert",
    path,
    insert_line: 1,
    new_str: "between",
  });
  assert.equal(await readFile(path, "utf8"), "one\nbetween\nTWO\nthree");
});

test("rejects missing and ambiguous literal replacements", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-deepseek-anchor-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "sample.txt");
  await writeFile(path, "same\nother\nsame", "utf8");

  await assert.rejects(
    executeEditor({
      command: "str_replace",
      path,
      old_str: "absent",
      new_str: "x",
    }),
    /did not appear verbatim/,
  );
  await assert.rejects(
    executeEditor({
      command: "str_replace",
      path,
      old_str: "same",
      new_str: "x",
    }),
    /lines \[1, 3\]/,
  );
  assert.equal(await readFile(path, "utf8"), "same\nother\nsame");
});

test("rejects non-regular mutation targets before reading them", async (t) => {
  if (process.platform === "win32")
    return t.skip("mkfifo is unavailable on Windows");
  const root = await mkdtemp(join(tmpdir(), "pi-deepseek-anchor-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "pipe");
  execFileSync("mkfifo", [path]);

  await assert.rejects(
    executeEditor({ command: "str_replace", path, old_str: "x", new_str: "y" }),
    /not a regular file/,
  );
});

test("preserves filesystem errors instead of reporting every failure as missing", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-deepseek-anchor-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "loop");
  await symlink(path, path);

  await assert.rejects(
    executeEditor({ command: "view", path }),
    (error: NodeJS.ErrnoException) => error.code === "ELOOP",
  );
});

test("honors cancellation before a queued mutation", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-deepseek-anchor-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "sample.txt");
  await writeFile(path, "before", "utf8");
  const controller = new AbortController();
  controller.abort();

  await assert.rejects(
    executeEditor(
      { command: "str_replace", path, old_str: "before", new_str: "after" },
      controller.signal,
    ),
    { name: "AbortError" },
  );
  assert.equal(await readFile(path, "utf8"), "before");
});

test("uses a stable create error for existing paths", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-deepseek-anchor-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "sample.txt");
  await writeFile(path, "before", "utf8");

  await assert.rejects(
    executeEditor({ command: "create", path, file_text: "after" }),
    /File already exists.*Cannot overwrite/,
  );
});

test("requires absolute paths", async () => {
  await assert.rejects(
    executeEditor({ command: "view", path: "relative.txt" }),
    /not an absolute path/,
  );
});
