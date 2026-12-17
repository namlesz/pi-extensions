import { wrapTextWithAnsi } from "@earendil-works/pi-tui";

export const CODEMODE_MAX_WIDTH = 120;
const EXPAND_SPAN = 80;

const REGEX_PREV_KEYWORDS = new Set([
  "return", "throw", "case", "in", "of", "typeof", "void",
  "delete", "new", "await", "yield", "else", "do",
]);

function skipQuoted(code: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < code.length) {
    const ch = code[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i++;
  }
  return code.length;
}

function skipRegex(code: string, start: number): number {
  let i = start + 1;
  let inClass = false;
  while (i < code.length) {
    const ch = code[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "\n") return start + 1;
    if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) {
      i++;
      while (i < code.length && /[a-z]/i.test(code[i]!)) i++;
      return i;
    }
    i++;
  }
  return start + 1;
}

function skipTemplate(code: string, start: number): number {
  let i = start + 1;
  while (i < code.length) {
    const ch = code[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") return i + 1;
    if (ch === "$" && code[i + 1] === "{") {
      i += 2;
      let depth = 1;
      while (i < code.length && depth > 0) {
        const c = code[i]!;
        if (c === "'" || c === '"') i = skipQuoted(code, i, c);
        else if (c === "`") i = skipTemplate(code, i);
        else if (c === "/" && code[i + 1] === "/") {
          const nl = code.indexOf("\n", i + 2);
          i = nl < 0 ? code.length : nl;
        } else if (c === "/" && code[i + 1] === "*") {
          const end = code.indexOf("*/", i + 2);
          i = end < 0 ? code.length : end + 2;
        } else {
          if (c === "{") depth++;
          else if (c === "}") depth--;
          i++;
        }
      }
      continue;
    }
    i++;
  }
  return code.length;
}

function allowsRegex(prevToken: string): boolean {
  if (!prevToken) return true;
  if (REGEX_PREV_KEYWORDS.has(prevToken)) return true;
  return /^[(\[{:;,=!?&|^~+\-*%<>]$/.test(prevToken);
}

type Frame = {
  char: "(" | "[" | "{";
  open: number;
  hasNewline: boolean;
  hasComma: boolean;
  hasSemicolon: boolean;
  hasMidSemicolon: boolean;
};

function scanScript(code: string) {
  const opaque = new Map<number, number>();
  const expanded = new Set<number>();
  const closeToOpen = new Map<number, number>();
  const stack: Frame[] = [];
  let prevToken = "";
  let i = 0;

  while (i < code.length) {
    const ch = code[i]!;
    if (ch === "'" || ch === '"') {
      const end = skipQuoted(code, i, ch);
      opaque.set(i, end);
      prevToken = "lit";
      i = end;
      continue;
    }
    if (ch === "`") {
      const end = skipTemplate(code, i);
      opaque.set(i, end);
      prevToken = "lit";
      i = end;
      continue;
    }
    if (ch === "/" && code[i + 1] === "/") {
      const nl = code.indexOf("\n", i + 2);
      const end = nl < 0 ? code.length : nl;
      opaque.set(i, end);
      i = end;
      continue;
    }
    if (ch === "/" && code[i + 1] === "*") {
      const endIdx = code.indexOf("*/", i + 2);
      const end = endIdx < 0 ? code.length : endIdx + 2;
      opaque.set(i, end);
      i = end;
      continue;
    }
    if (ch === "/" && allowsRegex(prevToken)) {
      const end = skipRegex(code, i);
      if (end > i + 1) {
        opaque.set(i, end);
        prevToken = "lit";
        i = end;
        continue;
      }
    }
    if (ch === "\n") {
      for (const frame of stack) frame.hasNewline = true;
      i++;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      i++;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") {
      stack.push({ char: ch, open: i, hasNewline: false, hasComma: false, hasSemicolon: false, hasMidSemicolon: false });
      prevToken = ch;
      i++;
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      const expected = ch === ")" ? "(" : ch === "]" ? "[" : "{";
      const top = stack.at(-1);
      if (top && top.char === expected) {
        stack.pop();
        const span = i - top.open;
        const shouldExpand = !top.hasNewline && (
          (top.char === "{" && (top.hasMidSemicolon || ((top.hasSemicolon || top.hasComma) && span > EXPAND_SPAN))) ||
          (top.char === "[" && top.hasComma && span > EXPAND_SPAN)
        );
        if (shouldExpand) {
          expanded.add(top.open);
          closeToOpen.set(i, top.open);
        }
      }
      prevToken = ch;
      i++;
      continue;
    }
    const top = stack.at(-1);
    if (ch === "," && top && (top.char === "{" || top.char === "[")) {
      top.hasComma = true;
      prevToken = ch;
      i++;
      continue;
    }
    if (ch === ";" && top && top.char === "{") {
      top.hasSemicolon = true;
      let j = i + 1;
      while (j < code.length && (code[j] === " " || code[j] === "\t")) j++;
      const next = code[j];
      if (next && next !== "}" && next !== "\n" && !(next === "/" && code[j + 1] === "/")) {
        top.hasMidSemicolon = true;
      }
      prevToken = ch;
      i++;
      continue;
    }
    if (/[A-Za-z0-9_$]/.test(ch)) {
      let end = i + 1;
      while (end < code.length && /[A-Za-z0-9_$]/.test(code[end]!)) end++;
      prevToken = code.slice(i, end);
      i = end;
      continue;
    }
    prevToken = ch;
    i++;
  }

  return { opaque, expanded, closeToOpen };
}

function skipHorizontalSpace(code: string, start: number): number {
  let i = start;
  while (i < code.length && (code[i] === " " || code[i] === "\t")) i++;
  return i;
}

function trimTrailingHorizontalSpace(text: string): string {
  return text.replace(/[ \t]+$/, "");
}

function currentLineLength(text: string): number {
  const nl = text.lastIndexOf("\n");
  return nl < 0 ? text.length : text.length - nl - 1;
}

function isMethodChainDot(code: string, dotIdx: number, out: string): boolean {
  const trimmed = trimTrailingHorizontalSpace(out);
  const prev = trimmed.at(-1);
  if (prev !== ")" && prev !== "]") return false;
  if (currentLineLength(out) < 55) return false;
  let j = dotIdx + 1;
  if (j >= code.length || !/[A-Za-z_$]/.test(code[j]!)) return false;
  while (j < code.length && /[A-Za-z0-9_$]/.test(code[j]!)) j++;
  return code[j] === "(";
}

export function formatScript(code: string): string {
  const { opaque, expanded, closeToOpen } = scanScript(code);
  const openStack: Array<{ char: "(" | "[" | "{"; expanded: boolean }> = [];
  let parenDepth = 0;
  let extraIndent = 0;
  let baseIndent = code.match(/^[ \t]*/)?.[0] ?? "";
  let out = "";
  let i = 0;

  const currentIndent = () => baseIndent + "  ".repeat(extraIndent);

  while (i < code.length) {
    const opaqueEnd = opaque.get(i);
    if (opaqueEnd !== undefined) {
      out += code.slice(i, opaqueEnd);
      i = opaqueEnd;
      continue;
    }

    const ch = code[i]!;
    if (ch === "\n") {
      out += "\n";
      i++;
      const leadEnd = skipHorizontalSpace(code, i);
      baseIndent = code.slice(i, leadEnd);
      continue;
    }

    if (ch === "(") {
      parenDepth++;
      openStack.push({ char: "(", expanded: false });
      out += ch;
      i++;
      continue;
    }
    if (ch === ")") {
      if (parenDepth > 0) parenDepth--;
      if (openStack.at(-1)?.char === "(") openStack.pop();
      out += ch;
      i++;
      continue;
    }

    if (ch === "{" || ch === "[") {
      const isExpanded = expanded.has(i);
      openStack.push({ char: ch, expanded: isExpanded });
      out += ch;
      i++;
      if (isExpanded) {
        extraIndent++;
        i = skipHorizontalSpace(code, i);
        out += "\n" + currentIndent();
      }
      continue;
    }

    if (ch === "}" || ch === "]") {
      const expected = ch === "}" ? "{" : "[";
      const isExpanded = closeToOpen.has(i);
      if (openStack.at(-1)?.char === expected) openStack.pop();
      if (isExpanded) {
        extraIndent = Math.max(0, extraIndent - 1);
        out = trimTrailingHorizontalSpace(out);
        out += (out.endsWith("\n") ? "" : "\n") + currentIndent();
      }
      out += ch;
      i++;
      continue;
    }

    const top = openStack.at(-1);
    if (ch === "," && top?.expanded) {
      out += ch;
      const nextIdx = skipHorizontalSpace(code, i + 1);
      const next = code[nextIdx];
      if (next && next !== "\n" && next !== "}" && next !== "]" && !(next === "/" && code[nextIdx + 1] === "/")) {
        out += "\n" + currentIndent();
        i = nextIdx;
        continue;
      }
      i++;
      continue;
    }

    if (ch === ";" && parenDepth === 0 && (!top || top.char === "{")) {
      out += ch;
      const nextIdx = skipHorizontalSpace(code, i + 1);
      const next = code[nextIdx];
      if (next && next !== "\n" && next !== "}" && !(next === "/" && code[nextIdx + 1] === "/")) {
        out += "\n" + currentIndent();
        i = nextIdx;
        continue;
      }
      i++;
      continue;
    }

    if (ch === "." && isMethodChainDot(code, i, out)) {
      out += "\n" + currentIndent() + "  .";
      i++;
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

function tryPrettyJson(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object") return JSON.stringify(parsed, null, 2);
  } catch {
    // Not valid JSON; keep original text.
  }
  return undefined;
}

export function formatOutputChunk(text: string): string {
  const trimmed = text.trimEnd();
  if (!trimmed) return "";
  const whole = trimmed.length > EXPAND_SPAN ? tryPrettyJson(trimmed) : undefined;
  if (whole !== undefined) return whole;

  const result: string[] = [];
  for (const line of trimmed.split("\n")) {
    const lead = line.match(/^[ \t]*/)?.[0] ?? "";
    const content = line.slice(lead.length).trimEnd();
    if (content.length > EXPAND_SPAN) {
      const pretty = tryPrettyJson(content);
      if (pretty !== undefined) {
        for (const formatted of pretty.split("\n")) result.push(lead + formatted);
        continue;
      }
    }
    result.push(line);
  }
  return result.join("\n");
}

export interface OutputLine {
  text: string;
  heading?: boolean;
}

const TEXT_MARKER = /^==> (text \d+\/\d+) <==$/;

export function formatCodemodeOutput(text: string): OutputLine[] {
  const rawLines = text.trimEnd().split("\n");
  const blocks: Array<{ heading?: string; lines: string[] }> = [];
  let current: { heading?: string; lines: string[] } = { lines: [] };

  for (const line of rawLines) {
    const marker = line.trim().match(TEXT_MARKER);
    if (marker) {
      if (current.heading || current.lines.length) blocks.push(current);
      current = { heading: marker[1], lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  if (current.heading || current.lines.length) blocks.push(current);

  const out: OutputLine[] = [];
  for (const [index, block] of blocks.entries()) {
    if (index > 0 && block.heading) out.push({ text: "" });
    if (block.heading) out.push({ text: `── ${block.heading} ──`, heading: true });
    const formatted = formatOutputChunk(block.lines.join("\n"));
    if (formatted) {
      for (const line of formatted.split("\n")) out.push({ text: line });
    }
  }
  return out;
}

export function wrapIndented(line: string, width: number): string[] {
  if (!line || width < 1) return [""];
  const leadMatch = line.match(/^ +/)?.[0] ?? "";
  const lead = leadMatch.length < width / 2 ? leadMatch : "";
  const rest = line.slice(lead.length);
  if (!rest) return [lead];
  const wrapped = wrapTextWithAnsi(rest, Math.max(1, width - lead.length));
  return wrapped.map(part => lead + part);
}
