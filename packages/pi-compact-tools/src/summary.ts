import { stripTerminalSequences } from "@earendil-works/pi-tui";

const labels = new Map(Object.entries({
  read: "Read", grep: "Search", bash: "Bash", codemode: "Codemode",
  write: "Write", find: "Find", ls: "List",
}));

export const editTools = new Set(["edit", "replace", "replace_match", "insert", "undo_last_change"]);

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
  switch (name) {
    case "codemode": return "";
    case "bash": return string(args.command);
    case "insert": return string(args.path) || string(args.anchor);
    case "replace_match": return string(args.path) || string(args.replace_from);
    case "replace": {
      const from = string(args.remove_from);
      const to = string(args.remove_to);
      return string(args.path) || (to && to !== from ? `${from}…${to}` : from);
    }
    case "grep": return args.pattern ? `"${string(args.pattern)}"` : "";
    case "find": return string(args.pattern);
    default: return string(args.path) || string(args.package) || string(args.query) || string(args.command) || string(args.name);
  }
}

export function editArguments(input: unknown, pathHint?: string) {
  const args = record(input);
  const fields: string[] = [];
  for (const key of ["path", "anchor", "direction", "remove_from", "remove_to", "replace_from", "replace_to", "match"]) {
    if (typeof args[key] === "string") fields.push(`${key}: ${JSON.stringify(args[key].slice(0, 100))}`);
  }
  if (!args.path && pathHint) fields.push(`path: ${JSON.stringify(pathHint)}`);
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
    const first = args.match(/^\{"(path|command|pattern)":"([^"\\]*)/);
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
      name, args, subject: nestedTarget(name, args), status: string(call.status),
      error: failed ? string(call.error) || string(call.status) : "",
      duration: typeof call.durationMs === "number" ? `${Math.round(call.durationMs)}ms` : "",
    };
  });
}

function resultSummary(name: string, text: string, details: Record<string, unknown>, changes: string[]) {
  const metrics = record(details.metrics);
  const limited = !!(metrics.truncated || details.matchLimitReached || record(details.truncation).truncated);
  if (name === "read") {
    const source = text.replace(/\n\n\[(?:Showing lines |\d+ more lines in file\.)[^\n]*\]\s*$/, "");
    if (!source || source.startsWith("Read image file [image/") || /^\[Line \d+ is .* exceeds /.test(source)) return "";
    const lines = source.replace(/\n$/, "").split("\n");
    const anchored = lines.filter(line => /^[a-z]{5}│/.test(line));
    return count(anchored.length && details.snapshotId ? anchored.length : lines.length, "line");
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
  if (!changes.length) return "";
  const added = changes.filter(line => line.startsWith("+")).length;
  return `+${added} −${changes.length - added}`;
}

export function describe(name: string, text: string, metadata: unknown, partial: boolean, error: boolean, duration?: number) {
  const details = record(metadata);
  const diff = editTools.has(name) ? string(details.diff) : "";
  const firstHunk = diff.search(/^@@ /m);
  const diffLines = diff.slice(Math.max(0, firstHunk)).split("\n").filter(line => line && !line.startsWith("@@ "));
  const changes = diffLines.filter(line => /^[+-]/.test(line));
  let summary = "";
  let diagnostic = "";
  // Hashline edits may carry only anchors in the arguments, but include a named unified patch.
  const pathHint = diff ? string(details.patch).match(/^\+\+\+ ([^\t\r\n]+)/m)?.[1] : undefined;
  let body = [text, diff].filter(Boolean).join("\n");
  const calls = name === "codemode" ? nestedCalls(details) : [];
  if (name === "codemode") {
    const time = duration === undefined || partial ? "" : duration < 1000 ? `${Math.round(duration)}ms` : `${(duration / 1000).toFixed(1)}s`;
    summary = [calls.length ? count(calls.length, "call") : "", time].filter(Boolean).join(" · ");
    text = text.replace(/^Script (?:completed|failed)\nWall time [\d.]+ seconds\nOutput:\n\n?/, "");
    body = text ? `Output:\n${text}` : "";
  } else if (name === "bash" && !partial) {
    const exit = error ? text.match(/Command exited with code (\d+)\s*$/)?.[1] : "0";
    if (exit) summary = `exit ${exit}`;
  } else if (!partial && !error) {
    summary = resultSummary(name, text, details, changes);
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
  const path = string(details.fullOutputPath);
  if (path && !body.includes(path)) body += `\nFull output: ${path}`;
  return { summary, diagnostic, body, diffLines, pathHint, calls };
}
