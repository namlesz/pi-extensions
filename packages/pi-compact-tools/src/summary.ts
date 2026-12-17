import { stripTerminalSequences } from "@earendil-works/pi-tui";

const labels = new Map(Object.entries({
  read: "Read", grep: "Search", bash: "Bash", codemode: "Codemode",
  write: "Write", find: "Find", ls: "List",
  edit: "Updated", replace: "Updated", replace_match: "Updated", insert: "Updated", undo_last_change: "Updated",
}));

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function string(value: unknown) {
  return typeof value === "string" ? value : "";
}

export function label(name: string) {
  return labels.get(name);
}

export function target(name: string, input: unknown) {
  const args = record(input);
  switch (name) {
    case "codemode": return "";
    case "bash": return string(args.command);
    case "grep": return args.pattern ? `"${string(args.pattern)}"` : "";
    case "find": return string(args.pattern);
    default: return string(args.path);
  }
}

function count(n: number, noun: string, limited = false) {
  return `${n}${limited ? "+" : ""} ${noun}${n === 1 && !limited ? "" : noun.endsWith("ch") ? "es" : "s"}`;
}

function nestedTarget(name: string, args: unknown) {
  if (!label(name)) return "";
  try {
    return target(name, typeof args === "string" ? JSON.parse(args) : args);
  } catch {
    return ""; // Pi may truncate the JSON argument preview.
  }
}

function nestedCalls(details: Record<string, unknown>) {
  const calls = Array.isArray(details.calls) ? details.calls : [];
  const counts = new Map<string, number>();
  const lines: string[] = [];
  const failures: string[] = [];
  for (const raw of calls) {
    const call = record(raw);
    const name = string(call.name);
    if (!name) continue;
    const noun = name === "bash" ? "command" : name === "grep" ? "search" : name === "read" ? "read" : "call";
    counts.set(noun, (counts.get(noun) ?? 0) + 1);
    const action = [label(name) ?? name, nestedTarget(name, call.args)].filter(Boolean).join(" ");
    const failed = call.status === "error" || call.status === "cancelled";
    const line = failed ? `${action}: ${string(call.error) || call.status}` : action;
    if (failed) failures.push(line);
    lines.push(line);
  }
  return { summary: Array.from(counts, ([noun, n]) => count(n, noun)).join(", "), lines, failures };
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
  const diff = label(name) === "Updated" ? string(details.diff) : "";
  const firstHunk = diff.search(/^@@ /m);
  const changes = diff.slice(Math.max(0, firstHunk)).split("\n").filter(line => /^[+-]/.test(line));
  let summary = "";
  let diagnostic = "";
  // Hashline edits may carry only anchors in the arguments, but include a named unified patch.
  const pathHint = diff ? string(details.patch).match(/^\+\+\+ ([^\t\r\n]+)/m)?.[1] : undefined;
  let body = [text, diff].filter(Boolean).join("\n");
  if (name === "codemode") {
    const calls = nestedCalls(details);
    const time = duration === undefined || partial ? "" : duration < 1000 ? `${Math.round(duration)}ms` : `${(duration / 1000).toFixed(1)}s`;
    summary = [calls.summary, time].filter(Boolean).join(" · ");
    text = text.replace(/^Script (?:completed|failed)\nWall time [\d.]+ seconds\nOutput:\n\n?/, "");
    body = [calls.lines.join("\n"), text].filter(Boolean).join("\n");
    diagnostic = calls.failures[0] ?? "";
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
  return { summary, diagnostic, body, changes, pathHint };
}
