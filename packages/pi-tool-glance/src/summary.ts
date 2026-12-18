import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { parseDiffRows, type DiffRow } from "./diff.ts";

const labels = new Map(Object.entries({
  read: "Read", grep: "Search", bash: "Bash", codemode: "Codemode",
  write: "Write", find: "Find", ls: "List",
}));

export const editTools = new Set(["edit", "replace", "replace_match", "insert", "undo_last_change"]);
export const diffTools = new Set([...editTools, "write"]);
const builtInTools = new Set(["read", "grep", "find", "ls", "bash", "codemode", "write", ...editTools]);

const BOILERPLATE_EDIT_RESULT = /^(?:ok|updated\.?|successfully replaced .*|successfully wrote .*)$/i;
const HASHLINE_DIFF_LINE = /^(?:\s*[+\- ]|\s*)[a-z0-9]{5}│|^\s*[+\- ][a-z0-9]{5}\|/;
const DIFF_OMISSION_LINE = /^\s*(?:\.{3}|…)\s*$/;

function firstLine(value: string, max = 60) {
  const line = value.trim().split("\n", 1)[0]?.trim() ?? "";
  return line.length > max ? line.slice(0, max - 1) + "…" : line;
}

function summarizeListItems(items: unknown[]): string {
  const records = items.map(record).filter(item => Object.keys(item).length > 0);
  if (!records.length) return "";
  let done = 0;
  let active = "";
  for (const item of records) {
    const status = string(item.status).toLowerCase();
    if (status === "completed" || status === "done" || item.completed === true || item.done === true) {
      done++;
    } else if (!active && (status === "in_progress" || status === "active" || status === "working")) {
      active = firstLine(string(item.content) || string(item.text) || string(item.title) || string(item.task) || string(item.subject));
    }
  }
  const hasStatus = records.some(item => "status" in item || "completed" in item || "done" in item);
  const progress = hasStatus ? `${done}/${records.length} done` : count(records.length, "item");
  return active ? `${progress} · ${active}` : progress;
}

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function string(value: unknown) {
  return typeof value === "string" ? value : "";
}

export function label(name: string) {
  return labels.get(name) ?? name;
}

export function target(name: string, input: unknown) {
  const args = record(input);
  const filePath = string(args.path) || string(args.file_path);
  switch (name) {
    case "codemode": return "";
    case "bash": return string(args.command);
    case "insert": return filePath || string(args.anchor);
    case "replace_match": return filePath || string(args.replace_from);
    case "replace": {
      const from = string(args.remove_from);
      const to = string(args.remove_to);
      return filePath || (to && to !== from ? `${from}…${to}` : from);
    }
    case "grep": return args.pattern ? `"${string(args.pattern)}"` : "";
    case "find": return string(args.pattern);
    default: {
      const direct = filePath || string(args.package) || string(args.query) || string(args.command) || string(args.name);
      if (direct) return direct;
      const list = Array.isArray(args.todos) ? args.todos : Array.isArray(args.items) ? args.items : undefined;
      if (list) {
        const listSummary = summarizeListItems(list);
        if (listSummary) return listSummary;
      }
      const action = string(args.action) || string(args.op) || string(args.operation);
      const rawId = args.id;
      const id = typeof rawId === "number" || (typeof rawId === "string" && rawId.trim())
        ? `#${String(rawId).trim().replace(/^#/, "")}`
        : "";
      const item = firstLine(
        string(args.title) || string(args.task) || string(args.subject) || string(args.label) ||
        string(args.text) || string(args.url) || string(args.file),
      );
      return [action, id, item].filter(Boolean).join(" ");
    }
  }
}

export function editArguments(input: unknown, pathHint?: string) {
  const args = record(input);
  const fields: string[] = [];
  for (const key of ["path", "file_path", "anchor", "direction", "remove_from", "remove_to", "replace_from", "replace_to", "match"]) {
    if (typeof args[key] === "string") {
      const displayKey = key === "file_path" ? "path" : key;
      if (key === "file_path" && typeof args.path === "string") continue;
      fields.push(`${displayKey}: ${JSON.stringify(args[key].slice(0, 100))}`);
    }
  }
  if (!args.path && !args.file_path && pathHint) fields.push(`path: ${JSON.stringify(pathHint)}`);
  const edit = Array.isArray(args.edits) ? record(args.edits[0]) : args;
  const text = args.text ?? args.replacement ?? edit.newText;
  if (typeof text === "string") {
    const value = text.trimStart();
    const snippet = value.slice(0, 48).split("\n", 1)[0] ?? "";
    const key = typeof args.replacement === "string" ? "replacement" : "text";
    fields.push(`${key}: ${JSON.stringify(snippet + (snippet.length < value.length ? " …" : ""))}`);
  }
  return fields.join(", ");
}

function count(n: number, noun: string, limited = false) {
  return `${n}${limited ? "+" : ""} ${noun}${n === 1 && !limited ? "" : noun.endsWith("ch") ? "es" : "s"}`;
}

function nestedTarget(name: string, args: string) {
  if (!args) return "";
  try {
    return target(name, JSON.parse(args));
  } catch {
    // Pi clips long JSON previews. Keep only a recognizable leading target, never the payload.
    const first = args.match(/^\{"(path|file_path|command|pattern|anchor|remove_from|replace_from)":"([^"\\]*)/);
    return first ? target(name, { [first[1]!]: first[2] }) : "";
  }
}

function nestedCalls(details: Record<string, unknown>) {
  const calls: unknown[] = Array.isArray(details.calls) ? details.calls : [];
  return calls.map(record).filter(call => string(call.name)).map(call => {
    const name = string(call.name);
    const args = string(call.args);
    const failed = call.status === "error" || call.status === "cancelled";
    return {
      id: string(call.id),
      name, args, subject: nestedTarget(name, args), status: string(call.status),
      error: failed ? string(call.error) || string(call.status) : "",
      duration: typeof call.durationMs === "number" ? `${Math.round(call.durationMs)}ms` : "",
    };
  });
}

function oneLineSummary(text: string, hasSubject: boolean, subject: string) {
  const lines = stripTerminalSequences(text).split("\n").map(line => line.trim()).filter(Boolean);
  if (!lines.length) return "";
  const candidate = lines.length === 1 ? lines[0]! : !hasSubject ? lines[0]! : "";
  if (!candidate) return "";
  if (/^(?:ok|done|success|true|false|null|\{\}|\[\])$/i.test(candidate)) return "";
  if (candidate.startsWith("{") || candidate.startsWith("[")) return "";
  if (subject && candidate.toLowerCase() === subject.trim().toLowerCase()) return "";
  return candidate.length > 80 ? candidate.slice(0, 79) + "…" : candidate;
}

function resultSummary(name: string, text: string, details: Record<string, unknown>, diffRows: DiffRow[], subject: string) {
  const metrics = record(details.metrics);
  const limited = !!(metrics.truncated || details.matchLimitReached || record(details.truncation).truncated);
  if (name === "read") {
    const source = text.replace(/\n\n\[(?:Showing lines |\d+ more lines in file\.)[^\n]*\]\s*$/, "");
    if (!source || source.startsWith("Read image file [image/") || /^\[Line \d+ is .* exceeds /.test(source)) return "";
    const lines = source.replace(/\n$/, "").split("\n");
    const anchored = lines.filter(line => /^[a-z]{5}│/.test(line));
    return count(anchored.length && details.snapshotId ? anchored.length : lines.length, "line");
  }
  if (name === "write") {
    return diffRows.length ? `+${count(diffRows.length, "line")}` : "";
  }
  if (name === "grep") {
    if (typeof metrics.matches === "number") return count(metrics.matches, "match", limited);
    // Match the first location marker, not a second file:line: inside a context line.
    const matches = text.split("\n").filter(line => line.match(/:\d+:(?= |│)|-\d+-(?= |│)/)?.[0].startsWith(":")).length;
    return matches || /^No matches found\.?$/.test(text.trim()) ? count(matches, "match", limited) : "";
  }
  if (name === "find" || name === "ls") {
    if (!text || /^\(empty directory\)|^No files found matching pattern/.test(text)) return "";
    const entries = text.split("\n\n[")[0]!.trimEnd().split("\n").length;
    return count(entries, "result", limited || !!details.resultLimitReached || !!details.entryLimitReached);
  }
  if (typeof metrics.added_lines === "number" && typeof metrics.removed_lines === "number") {
    return `+${metrics.added_lines} −${metrics.removed_lines}`;
  }
  const added = diffRows.filter(row => row.kind === "added").length;
  const removed = diffRows.filter(row => row.kind === "removed").length;
  if (added === 0 && removed === 0) {
    return builtInTools.has(name) ? "" : oneLineSummary(text, !!subject, subject);
  }
  return `+${added} −${removed}`;
}

function extractExtraNotes(text: string, fullOutputPath: string, diff: string, patch: string): string[] {
  const renderedDiffLines = new Set<string>();
  for (const source of [diff, patch]) {
    if (!source) continue;
    for (const line of stripTerminalSequences(source).replace(/\r\n/g, "\n").split("\n")) {
      const trimmedEnd = line.trimEnd();
      if (trimmedEnd) renderedDiffLines.add(trimmedEnd);
    }
  }
  const notes = stripTerminalSequences(text)
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map(line => line.trimEnd())
    .filter(line => {
      const trimmed = line.trim();
      if (!trimmed) return false;
      if (BOILERPLATE_EDIT_RESULT.test(trimmed)) return false;
      if (DIFF_OMISSION_LINE.test(line)) return false;
      if (HASHLINE_DIFF_LINE.test(line)) return false;
      if (renderedDiffLines.has(line)) return false;
      return true;
    });
  if (fullOutputPath && !notes.some(line => line.includes(fullOutputPath))) {
    notes.push(`Full output: ${fullOutputPath}`);
  }
  return notes;
}

export function describe(
  name: string,
  text: string,
  metadata: unknown,
  partial: boolean,
  error: boolean,
  duration?: number,
  subject = "",
  args?: unknown,
) {
  const details = record(metadata);
  const inputArgs = record(args);
  const diff = editTools.has(name) ? string(details.diff) : "";
  const patch = editTools.has(name) ? string(details.patch) : "";
  const writeContent = name === "write" && typeof inputArgs.content === "string" ? inputArgs.content : undefined;
  const diffRows = diffTools.has(name) ? parseDiffRows({ diff, patch, writeContent }) : [];
  let summary = "";
  let diagnostic = "";
  // Hashline edits may carry only anchors in the arguments, but include a named unified patch.
  const pathHint = (diff || patch) ? patch.match(/^\+\+\+ ([^\t\r\n]+)/m)?.[1] : undefined;
  const filePath = string(inputArgs.path) || string(inputArgs.file_path) || pathHint || undefined;
  let body = [text, diff].filter(Boolean).join("\n");
  const calls = name === "codemode" ? nestedCalls(details) : [];
  if (name === "codemode") {
    const time = duration === undefined || partial ? "" : duration < 1000 ? `${Math.round(duration)}ms` : `${(duration / 1000).toFixed(1)}s`;
    const scriptOnly = !partial && Array.isArray(details.calls) && details.calls.length === 0;
    const label = calls.length ? count(calls.length, "call") : scriptOnly ? "Script only" : "";
    summary = [label, time].filter(Boolean).join(" · ");
    text = text.replace(/^Script (?:completed|failed)\nWall time [\d.]+ seconds\nOutput:\n\n?/, "").trimEnd();
    body = text;
  } else if (name === "bash" && !partial) {
    const exit = error ? text.match(/Command exited with code (\d+)\s*$/)?.[1] : "0";
    if (exit) summary = `exit ${exit}`;
  } else if (!partial && !error) {
    summary = resultSummary(name, text, details, diffRows, subject);
  }
  if (error) {
    const lines = stripTerminalSequences(text).split("\n").map(line => line.trim())
      .filter(line => line && !/^Command exited with code \d+$/.test(line));
    // Pi appends a call-status summary after the script error and its optional stack.
    const marker = name === "codemode" ? lines.lastIndexOf("Script error:") : -1;
    const cause = marker >= 0 ? lines[marker + 1] : undefined;
    const lastError = [...lines].reverse().find(line => /error|failed|denied|aborted|cancelled|timed out/i.test(line));
    diagnostic = cause || lastError || lines.at(-1) || diagnostic || "Failed";
    if (!summary) summary = "failed";
  }
  const fullOutputPath = string(details.fullOutputPath);
  if (fullOutputPath && !body.includes(fullOutputPath)) body += `\nFull output: ${fullOutputPath}`;
  const extraNotes = diffTools.has(name) && diffRows.length > 0
    ? extractExtraNotes(text, fullOutputPath, diff, patch)
    : [];
  return { summary, diagnostic, body, diffRows, filePath, pathHint, extraNotes, calls };
}
