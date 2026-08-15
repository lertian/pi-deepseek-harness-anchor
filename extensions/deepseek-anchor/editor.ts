import type { Stats } from "node:fs";
import {
  mkdir,
  readFile,
  readdir,
  realpath,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import {
  withFileMutationQueue,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";

const MAX_OUTPUT_CHARS = 16_000;
const CLIPPED =
  "<response clipped><NOTE>To save on context only part of this file has been shown to you. " +
  "Retry after locating the needed line numbers.</NOTE>";

export const STR_REPLACE_EDITOR_NAME = "str_replace_editor";

export const STR_REPLACE_EDITOR_DESCRIPTION = `
Custom editing tool for viewing, creating and editing files
* State is persistent across command calls and discussions with the user
* If \`path\` is a file, \`view\` displays the result of applying \`cat -n\`. If \`path\` is a directory, \`view\` lists non-hidden files and directories up to 2 levels deep
* The \`create\` command cannot be used if the specified \`path\` already exists as a file
* If a \`command\` generates a long output, it will be truncated and marked with \`<response clipped>\`

Notes for using the \`str_replace\` command:
* The \`old_str\` parameter should match EXACTLY one or more consecutive lines from the original file. Be mindful of whitespaces!
* If the \`old_str\` parameter is not unique in the file, the replacement will not be performed. Make sure to include enough context in \`old_str\` to make it unique
* The \`new_str\` parameter should contain the edited lines that should replace the \`old_str\`
`.trim();

export const editorParameters = Type.Object(
  {
    command: StringEnum(["view", "create", "str_replace", "insert"] as const, {
      description:
        "The commands to run. Allowed options are: `view`, `create`, `str_replace`, `insert`.",
    }),
    path: Type.String({
      description:
        "Absolute path to file or directory, e.g. `/repo/file.py` or `/repo`.",
    }),
    file_text: Type.Optional(
      Type.String({
        description:
          "Required parameter of `create` command, with the content of the file to be created.",
      }),
    ),
    insert_line: Type.Optional(
      Type.Integer({
        description:
          "Required parameter of `insert` command. The `new_str` will be inserted AFTER the line `insert_line` of `path`.",
      }),
    ),
    new_str: Type.Optional(
      Type.String({
        description:
          "Optional parameter of `str_replace` command containing the new string (if not given, no string will be added). Required parameter of `insert` command containing the string to insert.",
      }),
    ),
    old_str: Type.Optional(
      Type.String({
        description:
          "Required parameter of `str_replace` command containing the string in `path` to replace.",
      }),
    ),
    view_range: Type.Optional(
      Type.Array(Type.Integer(), {
        description:
          "Optional parameter of `view` command when `path` points to a file. If none is given, the full file is shown. If provided, the file will be shown in the indicated line number range, e.g. [11, 12] will show lines 11 and 12. Indexing at 1 to start. Setting `[start_line, -1]` shows all lines from `start_line` to the end of the file.",
      }),
    ),
  },
  { additionalProperties: false },
);

export interface EditorArgs {
  command: "view" | "create" | "str_replace" | "insert";
  path: string;
  file_text?: string;
  insert_line?: number;
  new_str?: string;
  old_str?: string;
  view_range?: number[];
}

function requireAbsolute(path: string): void {
  if (!path.trim()) throw new Error("path must be a non-empty string");
  if (!isAbsolute(path))
    throw new Error(`The path ${path} is not an absolute path.`);
}

function checkAborted(signal: AbortSignal): void {
  signal.throwIfAborted();
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function statIfExists(path: string): Promise<Stats | undefined> {
  try {
    return await stat(path);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

function sameVersion(left: Stats, right: Stats): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs
  );
}

async function regularFile(
  path: string,
): Promise<{ canonical: string; info: Stats }> {
  const canonical = await realpath(path);
  const info = await stat(canonical);
  if (!info.isFile())
    throw new Error(`The path ${path} is not a regular file.`);
  return { canonical, info };
}

async function assertUnchanged(
  path: string,
  canonical: string,
  before: Stats,
): Promise<void> {
  const currentCanonical = await realpath(path);
  const current = await stat(currentCanonical);
  if (currentCanonical !== canonical || !sameVersion(before, current)) {
    throw new Error(
      `The file ${path} changed while it was being edited. Re-read it and retry.`,
    );
  }
}

function clip(value: string): string {
  return value.length <= MAX_OUTPUT_CHARS
    ? value
    : value.slice(0, MAX_OUTPUT_CHARS) + CLIPPED;
}

function required(
  value: string | undefined,
  parameter: string,
  command: string,
  allowEmpty = true,
): string {
  if (value === undefined)
    throw new Error(
      `Parameter \`${parameter}\` is required for command: ${command}`,
    );
  if (!allowEmpty && value.length === 0)
    throw new Error(
      `Parameter \`${parameter}\` is empty for command: ${command}`,
    );
  return value;
}

function entryKind(entry: { isDirectory(): boolean; isFile(): boolean }): "d" | "f" | "?" {
  if (entry.isDirectory()) return "d";
  if (entry.isFile()) return "f";
  return "?";
}

async function listDirectory(
  path: string,
  signal: AbortSignal,
): Promise<string> {
  const rows: string[] = [`d\t${path}`];
  async function visit(directory: string, depth: number): Promise<void> {
    checkAborted(signal);
    const entries = await readdir(directory, { withFileTypes: true });
    checkAborted(signal);
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (
        entry.name.startsWith(".") ||
        entry.name === "node_modules" ||
        entry.name === "__pycache__"
      )
        continue;
      const target = join(directory, entry.name);
      rows.push(`${entryKind(entry)}\t${target}`);
      if (entry.isDirectory() && depth < 2) await visit(target, depth + 1);
    }
  }
  await visit(path, 1);
  rows.sort((left, right) => left.slice(2).localeCompare(right.slice(2)));
  return `Here're the files and directories up to 2 levels deep in ${path}, excluding hidden items, node_modules, and Python cache directories:\n${clip(rows.join("\n") + "\n")}\n`;
}

function formatFile(path: string, content: string, range?: number[]): string {
  const allLines = content.split("\n");
  let start = 1;
  let end = allLines.length;
  let suffix = "";
  if (range !== undefined) {
    if (range.length !== 2 || !range.every(Number.isInteger)) {
      throw new Error(
        "Invalid `view_range`. It should be a list of two integers.",
      );
    }
    const [startLine, endLine] = range;
    if (startLine === undefined || endLine === undefined) {
      throw new Error("Invalid `view_range`. It should be a list of two integers.");
    }
    start = startLine;
    end = endLine === -1 ? allLines.length : endLine;
    if (
      start < 1 ||
      start > allLines.length ||
      end < start ||
      end > allLines.length
    ) {
      throw new Error(
        `Invalid \`view_range\`: [${range.join(", ")}]. File has ${allLines.length} lines.`,
      );
    }
    suffix = ` with view_range=[${range.join(", ")}]`;
  }
  const numbered = allLines
    .slice(start - 1, end)
    .map((line, index) => `${String(start + index).padStart(6, " ")}  ${line}`)
    .join("\n");
  return clip(
    `Here's the content of ${path} with line numbers (which has a total of ${allLines.length} lines)${suffix}:\n${numbered}\n`,
  );
}

async function view(args: EditorArgs, signal: AbortSignal): Promise<string> {
  checkAborted(signal);
  const info = await statIfExists(args.path);
  if (!info)
    throw new Error(
      `The path ${args.path} does not exist. Please provide a valid path.`,
    );
  if (info.isDirectory()) {
    if (args.view_range !== undefined)
      throw new Error(
        "The `view_range` parameter is not allowed for a directory.",
      );
    return listDirectory(args.path, signal);
  }
  if (!info.isFile())
    throw new Error(
      `Cannot view ${args.path}: not a regular file or directory.`,
    );
  const content = await readFile(args.path, { encoding: "utf8", signal });
  return formatFile(args.path, content, args.view_range);
}

async function create(args: EditorArgs, signal: AbortSignal): Promise<string> {
  const content = required(args.file_text, "file_text", "create");
  checkAborted(signal);
  return withFileMutationQueue(args.path, async () => {
    checkAborted(signal);
    if (await statIfExists(args.path)) {
      throw new Error(
        `File already exists at: ${args.path}. Cannot overwrite files using command \`create\`.`,
      );
    }
    await mkdir(dirname(args.path), { recursive: true });
    checkAborted(signal);
    await writeFile(args.path, content, {
      encoding: "utf8",
      flag: "wx",
      signal,
    });
    return `New file created successfully at: ${args.path}`;
  });
}

function matchOffsets(content: string, search: string): number[] {
  const offsets: number[] = [];
  let cursor = 0;
  while (cursor <= content.length) {
    const offset = content.indexOf(search, cursor);
    if (offset < 0) break;
    offsets.push(offset);
    cursor = offset + search.length;
  }
  return offsets;
}

function lineAt(content: string, offset: number): number {
  return content.slice(0, offset).split("\n").length;
}

async function replace(args: EditorArgs, signal: AbortSignal): Promise<string> {
  const oldValue = required(args.old_str, "old_str", "str_replace", false);
  const newValue = args.new_str ?? "";
  checkAborted(signal);
  return withFileMutationQueue(args.path, async () => {
    checkAborted(signal);
    const { canonical, info } = await regularFile(args.path);
    const before = await readFile(canonical, { encoding: "utf8", signal });
    const offsets = matchOffsets(before, oldValue);
    if (offsets.length === 0) {
      throw new Error(
        `No replacement was performed, old_str \`${oldValue}\` did not appear verbatim in ${args.path}.`,
      );
    }
    if (offsets.length > 1) {
      const lines = offsets.map((offset) => lineAt(before, offset)).join(", ");
      throw new Error(
        `No replacement was performed. Multiple occurrences of old_str \`${oldValue}\` in lines [${lines}]. Please ensure it is unique`,
      );
    }
    const offset = offsets[0];
    if (offset === undefined) throw new Error("Replacement offset was unexpectedly unavailable.");
    checkAborted(signal);
    await assertUnchanged(args.path, canonical, info);
    await writeFile(
      canonical,
      before.slice(0, offset) +
        newValue +
        before.slice(offset + oldValue.length),
      { encoding: "utf8", signal },
    );
    return `The file ${args.path} has been edited successfully.`;
  });
}

async function insert(args: EditorArgs, signal: AbortSignal): Promise<string> {
  const insertLine = args.insert_line;
  if (insertLine === undefined)
    throw new Error("Parameter `insert_line` is required for command: insert");
  const value = required(args.new_str, "new_str", "insert");
  checkAborted(signal);
  return withFileMutationQueue(args.path, async () => {
    checkAborted(signal);
    const { canonical, info } = await regularFile(args.path);
    const before = await readFile(canonical, { encoding: "utf8", signal });
    const lines = before.split("\n");
    if (
      !Number.isInteger(insertLine) ||
      insertLine < 0 ||
      insertLine > lines.length
    ) {
      throw new Error(
        `Invalid \`insert_line\`: ${args.insert_line}. Expected 0..${lines.length}.`,
      );
    }
    const boundary = insertLine;
    const after = [
      ...lines.slice(0, boundary),
      ...value.split("\n"),
      ...lines.slice(boundary),
    ].join("\n");
    checkAborted(signal);
    await assertUnchanged(args.path, canonical, info);
    await writeFile(canonical, after, { encoding: "utf8", signal });
    return `The file ${args.path} has been edited successfully.`;
  });
}

export async function executeEditor(
  args: EditorArgs,
  signal: AbortSignal = new AbortController().signal,
): Promise<string> {
  requireAbsolute(args.path);
  checkAborted(signal);
  switch (args.command) {
    case "view":
      return view(args, signal);
    case "create":
      return create(args, signal);
    case "str_replace":
      return replace(args, signal);
    case "insert":
      return insert(args, signal);
    default:
      throw new Error(`Unsupported editor command: ${String(args.command)}`);
  }
}

export function registerStrReplaceEditor(pi: ExtensionAPI): void {
  pi.registerTool({
    name: STR_REPLACE_EDITOR_NAME,
    label: "String Replace Editor",
    description: STR_REPLACE_EDITOR_DESCRIPTION,
    parameters: editorParameters,
    async execute(_toolCallId, args, signal) {
      const text = await executeEditor(args as EditorArgs, signal);
      return {
        content: [{ type: "text", text }],
        details: { command: args.command, path: args.path },
      };
    },
  });
}
