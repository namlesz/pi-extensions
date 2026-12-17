import { getLanguageFromPath, highlightCode, type Theme } from "@earendil-works/pi-coding-agent";
import {
  backgroundAnsi,
  mixColors,
  parseColor,
  replaceControlCharacters,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

export const DEFAULT_DIFF_PREVIEW_ROWS = 30;
const MAX_LCS_TOKENS = 200;

export type DiffRowKind = "context" | "removed" | "added" | "omitted";

export interface DiffRow {
  kind: DiffRowKind;
  lineNumber?: number;
  anchor?: string;
  content: string;
}

export interface TextRange {
  start: number;
  end: number;
}

export interface RenderedDiff {
  lines: string[];
  hiddenLines: number;
  totalLines: number;
}

const ANSI_SGR_RE = /\x1b\[[0-9;]*m/g;
const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const NUMBERED_DIFF_RE = /^([+\- ])(\s*\d+)(?: (.*))?$/;
const HASHLINE_DIFF_RE = /^([+\- ])([a-z0-9]{5})│(.*)$/;
const DARK_BASE = parseColor("#000000");

const supportedLanguages = new Set<string>();

function cleanCode(line: string): string {
  return replaceControlCharacters(stripTerminalSequences(line).replaceAll("\t", "    "));
}

function isLanguageSupported(lang: string): boolean {
  if (supportedLanguages.has(lang)) return true;
  // highlightCode wraps unsupported languages in theme.fg("mdCodeBlock", ...), whereas
  // a supported grammar leaves a plain identifier unwrapped without ANSI escapes.
  const probe = highlightCode("plain_ident_probe", lang)[0] ?? "";
  if (!probe.includes("\x1b[")) {
    supportedLanguages.add(lang);
    return true;
  }
  return false;
}

function parseUnifiedPatch(patch: string): DiffRow[] | undefined {
  const lines = patch.replace(/\r\n/g, "\n").split("\n");
  const rows: DiffRow[] = [];
  let inHunk = false;
  let oldLine = 0;
  let newLine = 0;

  for (const raw of lines) {
    const hunk = raw.match(HUNK_HEADER_RE);
    if (hunk) {
      if (rows.length > 0 && rows.at(-1)?.kind !== "omitted") {
        rows.push({ kind: "omitted", content: "…" });
      }
      oldLine = Number.parseInt(hunk[1]!, 10);
      newLine = Number.parseInt(hunk[2]!, 10);
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (raw === "\\ No newline at end of file") continue;
    if (!raw) continue;

    const prefix = raw[0];
    const content = cleanCode(raw.slice(1));
    if (prefix === "+") {
      rows.push({ kind: "added", lineNumber: newLine++, content });
    } else if (prefix === "-") {
      rows.push({ kind: "removed", lineNumber: oldLine++, content });
    } else if (prefix === " ") {
      rows.push({ kind: "context", lineNumber: newLine++, content });
      oldLine++;
    }
  }

  return rows.some(row => row.kind !== "omitted") ? rows : undefined;
}

function parseDisplayDiff(diff: string): DiffRow[] {
  const normalized = diff.replace(/\r\n/g, "\n");
  const firstHunk = normalized.search(/^@@ /m);
  const body = firstHunk >= 0 ? normalized.slice(firstHunk) : normalized;
  const rawLines = body.split("\n");
  if (rawLines.at(-1) === "") rawLines.pop();

  const rows: DiffRow[] = [];
  let hasHunkNumbers = false;
  let oldLine = 0;
  let newLine = 0;

  for (const raw of rawLines) {
    if (!raw) continue;
    const hunk = raw.match(HUNK_HEADER_RE);
    if (hunk) {
      if (rows.length > 0 && rows.at(-1)?.kind !== "omitted") {
        rows.push({ kind: "omitted", content: "…" });
      }
      oldLine = Number.parseInt(hunk[1]!, 10);
      newLine = Number.parseInt(hunk[2]!, 10);
      hasHunkNumbers = true;
      continue;
    }
    if (raw === "\\ No newline at end of file") continue;
    if (/^\s*\.\.\.\s*$/.test(raw)) {
      if (rows.at(-1)?.kind !== "omitted") rows.push({ kind: "omitted", content: "…" });
      continue;
    }

    const numbered = raw.match(NUMBERED_DIFF_RE);
    if (numbered) {
      const sign = numbered[1]!;
      const lineNumber = Number.parseInt(numbered[2]!.trim(), 10);
      const content = cleanCode(numbered[3] ?? "");
      const kind: DiffRowKind = sign === "+" ? "added" : sign === "-" ? "removed" : "context";
      rows.push({ kind, lineNumber, content });
      continue;
    }

    const hashed = raw.match(HASHLINE_DIFF_RE);
    if (hashed) {
      const sign = hashed[1]!;
      const anchor = hashed[2]!;
      const content = cleanCode(hashed[3] ?? "");
      if (sign === "+") {
        rows.push({ kind: "added", lineNumber: hasHunkNumbers ? newLine++ : undefined, anchor, content });
      } else if (sign === "-") {
        rows.push({ kind: "removed", lineNumber: hasHunkNumbers ? oldLine++ : undefined, anchor, content });
      } else {
        rows.push({ kind: "context", lineNumber: hasHunkNumbers ? newLine++ : undefined, anchor, content });
        if (hasHunkNumbers) oldLine++;
      }
      continue;
    }

    const prefix = raw[0];
    if (prefix === "+" || prefix === "-" || prefix === " ") {
      const content = cleanCode(raw.slice(1));
      if (prefix === "+") {
        rows.push({ kind: "added", lineNumber: hasHunkNumbers ? newLine++ : undefined, content });
      } else if (prefix === "-") {
        rows.push({ kind: "removed", lineNumber: hasHunkNumbers ? oldLine++ : undefined, content });
      } else {
        rows.push({ kind: "context", lineNumber: hasHunkNumbers ? newLine++ : undefined, content });
        if (hasHunkNumbers) oldLine++;
      }
    } else {
      rows.push({ kind: "context", content: cleanCode(raw) });
    }
  }

  return rows;
}

export function parseWriteRows(content: string): DiffRow[] {
  const normalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!normalized) return [];
  const lines = normalized.split("\n");
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return lines.map((line, index) => ({
    kind: "added" as const,
    lineNumber: index + 1,
    content: cleanCode(line),
  }));
}

export function parseDiffRows(options: { diff?: string; patch?: string; writeContent?: string }): DiffRow[] {
  if (options.writeContent !== undefined) return parseWriteRows(options.writeContent);
  if (options.patch) {
    const parsed = parseUnifiedPatch(options.patch);
    if (parsed && parsed.length > 0) return parsed;
  }
  if (options.diff) return parseDisplayDiff(options.diff);
  return [];
}

interface Token {
  text: string;
  start: number;
  end: number;
}

function tokenizeLine(text: string): Token[] {
  const tokens: Token[] = [];
  const re = /\w+|\s+|[^\w\s]/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    tokens.push({ text: match[0], start: match.index, end: match.index + match[0].length });
  }
  return tokens;
}

function mergeRanges(ranges: TextRange[]): TextRange[] {
  if (ranges.length <= 1) return ranges;
  const merged: TextRange[] = [{ ...ranges[0]! }];
  for (let i = 1; i < ranges.length; i++) {
    const prev = merged.at(-1)!;
    const curr = ranges[i]!;
    if (curr.start <= prev.end) prev.end = Math.max(prev.end, curr.end);
    else merged.push({ ...curr });
  }
  return merged;
}

function diffLinePair(oldText: string, newText: string): { removed: TextRange[]; added: TextRange[] } | undefined {
  if (oldText === newText) return undefined;

  let indent = 0;
  while (indent < oldText.length && indent < newText.length && oldText[indent] === newText[indent] && /\s/.test(oldText[indent]!)) {
    indent++;
  }
  const oldRest = oldText.slice(indent);
  const newRest = newText.slice(indent);
  if (!oldRest || !newRest) return undefined;

  const oldTokens = tokenizeLine(oldRest);
  const newTokens = tokenizeLine(newRest);

  if (oldTokens.length > MAX_LCS_TOKENS || newTokens.length > MAX_LCS_TOKENS) {
    let prefix = 0;
    const minLen = Math.min(oldRest.length, newRest.length);
    while (prefix < minLen && oldRest[prefix] === newRest[prefix]) prefix++;
    let suffix = 0;
    while (
      suffix < minLen - prefix &&
      oldRest[oldRest.length - 1 - suffix] === newRest[newRest.length - 1 - suffix]
    ) {
      suffix++;
    }
    const common = prefix + suffix;
    if (common < Math.min(oldRest.length, newRest.length) * 0.25) return undefined;
    const removed: TextRange[] = oldRest.length - suffix > prefix
      ? [{ start: indent + prefix, end: indent + oldRest.length - suffix }]
      : [];
    const added: TextRange[] = newRest.length - suffix > prefix
      ? [{ start: indent + prefix, end: indent + newRest.length - suffix }]
      : [];
    return { removed, added };
  }

  const m = oldTokens.length;
  const n = newTokens.length;
  const dp = new Uint16Array((m + 1) * (n + 1));
  const stride = n + 1;

  for (let i = m - 1; i >= 0; i--) {
    const oldVal = oldTokens[i]!.text;
    const rowOffset = i * stride;
    const nextRowOffset = (i + 1) * stride;
    for (let j = n - 1; j >= 0; j--) {
      if (oldVal === newTokens[j]!.text) {
        dp[rowOffset + j] = dp[nextRowOffset + j + 1]! + 1;
      } else {
        const down = dp[nextRowOffset + j]!;
        const right = dp[rowOffset + j + 1]!;
        dp[rowOffset + j] = down >= right ? down : right;
      }
    }
  }

  const removed: TextRange[] = [];
  const added: TextRange[] = [];
  let commonNonWs = 0;
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldTokens[i]!.text === newTokens[j]!.text) {
      if (!/^\s+$/.test(oldTokens[i]!.text)) commonNonWs += oldTokens[i]!.text.length;
      i++;
      j++;
    } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + j + 1]!) {
      removed.push({ start: indent + oldTokens[i]!.start, end: indent + oldTokens[i]!.end });
      i++;
    } else {
      added.push({ start: indent + newTokens[j]!.start, end: indent + newTokens[j]!.end });
      j++;
    }
  }
  while (i < m) {
    removed.push({ start: indent + oldTokens[i]!.start, end: indent + oldTokens[i]!.end });
    i++;
  }
  while (j < n) {
    added.push({ start: indent + newTokens[j]!.start, end: indent + newTokens[j]!.end });
    j++;
  }

  const shorterNonWs = Math.min(oldRest.replace(/\s+/g, "").length, newRest.replace(/\s+/g, "").length);
  if (shorterNonWs === 0 || commonNonWs < Math.max(2, shorterNonWs * 0.25)) return undefined;

  return { removed: mergeRanges(removed), added: mergeRanges(added) };
}

export function computeIntraLineHighlights(rows: DiffRow[]): Map<number, TextRange[]> {
  const highlights = new Map<number, TextRange[]>();
  let i = 0;
  while (i < rows.length) {
    if (rows[i]!.kind !== "removed") {
      i++;
      continue;
    }
    const remStart = i;
    while (i < rows.length && rows[i]!.kind === "removed") i++;
    const remEnd = i;
    const addStart = i;
    while (i < rows.length && rows[i]!.kind === "added") i++;
    const addEnd = i;

    const remCount = remEnd - remStart;
    const addCount = addEnd - addStart;
    if (remCount > 0 && remCount === addCount) {
      for (let k = 0; k < remCount; k++) {
        const pair = diffLinePair(rows[remStart + k]!.content, rows[addStart + k]!.content);
        if (!pair) continue;
        if (pair.removed.length) highlights.set(remStart + k, pair.removed);
        if (pair.added.length) highlights.set(addStart + k, pair.added);
      }
    }
  }
  return highlights;
}

interface DiffPalette {
  addedBg: string;
  addedEmphBg: string;
  removedBg: string;
  removedEmphBg: string;
}

function computeDiffPalette(theme: Theme): DiffPalette {
  const mode = theme.getColorMode();
  const colors = theme.colors;
  const dark = theme.appearance === "dark";

  const addedBase = dark ? mixColors(colors.toolSuccessBg, DARK_BASE, 0.28) : colors.toolSuccessBg;
  const addedEmph = mixColors(colors.toolSuccessBg, colors.toolDiffAdded, dark ? 0.36 : 0.32);
  const removedBase = dark ? mixColors(colors.toolErrorBg, DARK_BASE, 0.28) : colors.toolErrorBg;
  const removedEmph = mixColors(colors.toolErrorBg, colors.toolDiffRemoved, dark ? 0.36 : 0.32);

  return {
    addedBg: backgroundAnsi(addedBase, mode),
    addedEmphBg: backgroundAnsi(addedEmph, mode),
    removedBg: backgroundAnsi(removedBase, mode),
    removedEmphBg: backgroundAnsi(removedEmph, mode),
  };
}

function highlightDiffRows(rows: DiffRow[], filePath: string | undefined, theme: Theme): string[] {
  const lang = filePath ? getLanguageFromPath(filePath) : undefined;
  const useSyntax = !!lang && isLanguageSupported(lang);

  if (!useSyntax) {
    return rows.map(row => {
      if (row.kind === "omitted") return theme.fg("dim", row.content);
      return row.kind === "context" ? theme.fg("toolOutput", row.content) : theme.fg("text", row.content);
    });
  }

  const oldIndices: number[] = [];
  const oldLines: string[] = [];
  const newIndices: number[] = [];
  const newLines: string[] = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.kind === "removed") {
      oldIndices.push(i);
      oldLines.push(row.content);
    } else if (row.kind === "added") {
      newIndices.push(i);
      newLines.push(row.content);
    } else if (row.kind === "context") {
      oldIndices.push(i);
      oldLines.push(row.content);
      newIndices.push(i);
      newLines.push(row.content);
    }
  }

  const result = new Array<string>(rows.length).fill("");
  if (oldLines.length > 0) {
    const highlightedOld = highlightCode(oldLines.join("\n"), lang);
    for (let k = 0; k < oldIndices.length; k++) {
      const idx = oldIndices[k]!;
      if (rows[idx]!.kind === "removed") {
        result[idx] = highlightedOld[k] ?? rows[idx]!.content;
      }
    }
  }
  if (newLines.length > 0) {
    const highlightedNew = highlightCode(newLines.join("\n"), lang);
    for (let k = 0; k < newIndices.length; k++) {
      const idx = newIndices[k]!;
      result[idx] = highlightedNew[k] ?? rows[idx]!.content;
    }
  }
  for (let i = 0; i < rows.length; i++) {
    if (rows[i]!.kind === "omitted") result[i] = theme.fg("dim", rows[i]!.content);
  }
  return result;
}

function applyBackgroundRanges(
  styled: string,
  ranges: TextRange[] | undefined,
  baseBg: string,
  emphBg: string,
): string {
  const hasRanges = !!ranges && ranges.length > 0;
  let out = baseBg;
  let plainIndex = 0;
  let rangeIdx = 0;
  let inEmph = false;

  ANSI_SGR_RE.lastIndex = 0;
  let cursor = 0;

  const emitPlain = (segment: string) => {
    if (!hasRanges) {
      out += segment;
      plainIndex += segment.length;
      return;
    }
    for (let k = 0; k < segment.length; k++) {
      while (rangeIdx < ranges!.length && plainIndex >= ranges![rangeIdx]!.end) rangeIdx++;
      const wantEmph = rangeIdx < ranges!.length && plainIndex >= ranges![rangeIdx]!.start && plainIndex < ranges![rangeIdx]!.end;
      if (wantEmph !== inEmph) {
        out += wantEmph ? emphBg : baseBg;
        inEmph = wantEmph;
      }
      out += segment[k]!;
      plainIndex++;
    }
  };

  let match: RegExpExecArray | null;
  while ((match = ANSI_SGR_RE.exec(styled)) !== null) {
    if (match.index > cursor) emitPlain(styled.slice(cursor, match.index));
    const code = match[0];
    out += code;
    if (code === "\x1b[0m" || code === "\x1b[m" || code === "\x1b[49m") {
      out += inEmph ? emphBg : baseBg;
    }
    cursor = match.index + code.length;
  }
  if (cursor < styled.length) emitPlain(styled.slice(cursor));
  if (inEmph) out += baseBg;
  return out;
}

function padFullLine(prefix: string, body: string, totalWidth: number, baseBg?: string): string {
  const line = prefix + body;
  const used = visibleWidth(line);
  if (baseBg) {
    const pad = used < totalWidth ? " ".repeat(totalWidth - used) : "";
    return `${line}\x1b[39m${baseBg}${pad}\x1b[0m`;
  }
  return line.includes("\x1b[") ? `${line}\x1b[0m` : line;
}

export function renderDiffBlock(options: {
  rows: DiffRow[];
  filePath?: string;
  width: number;
  theme: Theme;
  budget?: number;
}): RenderedDiff {
  const { rows, filePath, width, theme, budget } = options;
  if (!rows.length || width < 1) return { lines: [], hiddenLines: 0, totalLines: 0 };

  let maxLineNum = 0;
  let maxAnchorLen = 0;
  for (const row of rows) {
    if (row.lineNumber !== undefined && row.lineNumber > maxLineNum) maxLineNum = row.lineNumber;
    if (row.lineNumber === undefined && row.anchor && row.anchor.length > maxAnchorLen) maxAnchorLen = row.anchor.length;
  }

  const labelWidth = maxLineNum > 0 ? Math.max(2, String(maxLineNum).length) : maxAnchorLen;
  // Full gutter: "<label> <sign> " (e.g. " 59 - "), compact gutter: "<sign> "
  const fullGutterWidth = labelWidth > 0 ? labelWidth + 3 : 2;
  const useLabelGutter = labelWidth > 0 && width >= fullGutterWidth + 4;
  const useSignGutter = width >= 4;
  const gutterWidth = useLabelGutter ? fullGutterWidth : useSignGutter ? 2 : 0;
  const codeWidth = Math.max(1, width - gutterWidth);

  const palette = computeDiffPalette(theme);
  const intraLine = computeIntraLineHighlights(rows);
  const highlighted = highlightDiffRows(rows, filePath, theme);

  const allVisual: Array<{ text: string; isChange: boolean }> = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.kind === "omitted") {
      const marker = useLabelGutter ? `${" ".repeat(labelWidth)} ⋮` : "⋮";
      allVisual.push({
        text: theme.fg("dim", truncateToWidth(marker, width, "")),
        isChange: false,
      });
      continue;
    }

    const isAdded = row.kind === "added";
    const isRemoved = row.kind === "removed";
    const isChange = isAdded || isRemoved;
    const baseBg = isAdded ? palette.addedBg : isRemoved ? palette.removedBg : undefined;
    const emphBg = isAdded ? palette.addedEmphBg : isRemoved ? palette.removedEmphBg : undefined;
    const sign = isAdded ? "+" : isRemoved ? "-" : " ";
    const gutterColor = isAdded ? "toolDiffAdded" : isRemoved ? "toolDiffRemoved" : "dim";

    const rawLabel = row.lineNumber !== undefined
      ? String(row.lineNumber).padStart(labelWidth, " ")
      : row.anchor
        ? row.anchor.padStart(labelWidth, " ")
        : " ".repeat(labelWidth);

    const styledCode = baseBg && emphBg
      ? applyBackgroundRanges(highlighted[i]!, intraLine.get(i), baseBg, emphBg)
      : highlighted[i]!;

    const wrapped = wrapTextWithAnsi(styledCode, codeWidth);
    for (let partIdx = 0; partIdx < wrapped.length; partIdx++) {
      let chunk = wrapped[partIdx]!;
      if (visibleWidth(chunk) > codeWidth) chunk = truncateToWidth(chunk, codeWidth, "");

      let gutter = "";
      if (useLabelGutter) {
        const numText = partIdx === 0 ? rawLabel : " ".repeat(labelWidth);
        const gutterText = `${numText} ${sign} `;
        gutter = (baseBg ?? "") + theme.fg(gutterColor, gutterText);
      } else if (useSignGutter) {
        gutter = (baseBg ?? "") + theme.fg(gutterColor, `${sign} `);
      } else if (baseBg) {
        gutter = baseBg;
      }

      const body = baseBg ? `${baseBg}${chunk}` : chunk;
      allVisual.push({
        text: padFullLine(gutter, body, width, baseBg),
        isChange,
      });
    }
  }

  const totalLines = allVisual.length;
  if (budget !== undefined && totalLines > budget) {
    const shownCount = Math.max(0, budget - 1);
    const firstChange = allVisual.findIndex(line => line.isChange);
    // Keep leading context when the first change is already visible near the top;
    // only shift forward when a tight budget would otherwise hide the first change.
    const start = shownCount > 0 && firstChange >= 0 && firstChange >= shownCount
      ? Math.max(0, firstChange - Math.min(2, shownCount - 1))
      : 0;
    const slice = shownCount > 0 ? allVisual.slice(start, start + shownCount) : [];
    return {
      lines: slice.map(item => item.text),
      hiddenLines: totalLines - slice.length,
      totalLines,
    };
  }

  return {
    lines: allVisual.map(item => item.text),
    hiddenLines: 0,
    totalLines,
  };
}
