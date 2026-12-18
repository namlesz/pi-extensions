import assert from "node:assert/strict";
import { test } from "node:test";
import { initTheme, ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth, type TUI } from "@earendil-works/pi-tui";
import { NestedResultCache } from "../src/cache.ts";
import { computeIntraLineHighlights, DEFAULT_DIFF_PREVIEW_ROWS, parseDiffRows } from "../src/diff.ts";
import { renderer } from "../src/index.ts";

initTheme("dark", false);

function row(name: string, args: unknown, config?: unknown, nestedCache?: NestedResultCache) {
  const definition = renderer(config, nestedCache)(name, () => undefined);
  assert.equal(definition?.renderShell, "self");
  const ui = { requestRender() {} } as TUI;
  return new ToolExecutionComponent(name, "id", args, { outputPad: 1 }, definition, ui, process.cwd());
}

function click(tool: ToolExecutionComponent, y = 1, width = 100) {
  const height = tool.render(width).length;
  tool.handleMouse({
    type: "click", button: "left", x: 2, y, screenX: 2, screenY: y, width, height,
    shift: false, alt: false, ctrl: false,
  });
}

test("parseDiffRows prefers full unified patch, handles multi-hunk separators and falls back to display/hashline diff", () => {
  const patch = [
    "--- src/app.ts",
    "+++ src/app.ts",
    "@@ -10,3 +10,3 @@",
    " const a = 1;",
    "-const b = 2;",
    "+const b = 3;",
    " const c = 4;",
    "@@ -40,2 +40,2 @@",
    "-old();",
    "+newCall();",
  ].join("\n");
  const rows = parseDiffRows({ patch, diff: "-abcde│ignored" });
  assert.equal(rows[0]!.lineNumber, 10);
  assert.equal(rows[1]!.kind, "removed");
  assert.equal(rows[1]!.lineNumber, 11);
  assert.equal(rows[2]!.kind, "added");
  assert.equal(rows[2]!.lineNumber, 11);
  assert.equal(rows[4]!.kind, "omitted");
  assert.equal(rows[5]!.lineNumber, 40);
  assert.equal(rows[6]!.lineNumber, 40);

  // Header-only patch falls back to display diff.
  const fallback = parseDiffRows({
    patch: "--- src/a.ts\n+++ src/a.ts\n@@ -1 +1 @@",
    diff: "-12 old line\n+12 new line",
  });
  assert.deepEqual(fallback, [
    { kind: "removed", lineNumber: 12, content: "old line" },
    { kind: "added", lineNumber: 12, content: "new line" },
  ]);
});

test("computeIntraLineHighlights pinpoints changed words while preserving common indentation", () => {
  const rows = parseDiffRows({
    diff: [
      "-65     await session.ExecuteAsync(InsertEntry, Entry(now, 1, 1));",
      "+67     await session.ExecuteAsync(InsertEntry, Entry(laterMonth, 1, 1));",
    ].join("\n"),
  });
  const highlights = computeIntraLineHighlights(rows);
  const rem = highlights.get(0);
  const add = highlights.get(1);
  assert.ok(rem && rem.length === 1);
  assert.ok(add && add.length === 1);
  assert.equal(rows[0]!.content.slice(rem[0]!.start, rem[0]!.end), "now");
  assert.equal(rows[1]!.content.slice(add[0]!.start, add[0]!.end), "laterMonth");
});

test("edit renders full-width diff backgrounds, syntax colors, intra-line emphasis and wrapped continuation markers", () => {
  const tool = row("edit", { path: "AuditEvidenceTests.cs" });
  const patch = [
    "--- AuditEvidenceTests.cs",
    "+++ AuditEvidenceTests.cs",
    "@@ -58,5 +58,5 @@",
    "     {",
    "-        // persistence: keeps an earlier month's row in its own partition after now of the current month",
    "+        // persistence: keeps an earlier month's row in its own partition after month's row, on any day of the month",
    "         var now = TimeProvider.System.GetUtcNow();",
    "-        await session.ExecuteAsync(InsertEntry, Entry(now, 1, 1));",
    "+        await session.ExecuteAsync(InsertEntry, Entry(laterMonth, 1, 1));",
  ].join("\n");
  tool.updateResult({ content: [{ type: "text", text: "Successfully replaced 1 block(s)." }], details: { patch }, isError: false });

  const width = 90;
  const rawLines = tool.render(width).slice(1);
  assert.ok(rawLines.length > 7, "long diff lines should wrap cleanly");
  for (const line of rawLines) {
    assert.ok(visibleWidth(line) <= width, `overflowed ${width}: ${visibleWidth(line)}`);
    const plain = stripTerminalSequences(line).trimStart();
    assert.ok(plain.startsWith("▏"), `missing left border: ${plain}`);
  }

  // Every added/removed row (including wrapped continuation rows) fills the entire terminal width with background ANSI.
  const diffLines = rawLines.slice(1);
  const addedOrRemoved = diffLines.filter(line => {
    const plain = stripTerminalSequences(line).replace(/^\s*▏\s*/, "");
    return /^\s*\d*\s*[+-]\s/.test(plain);
  });
  assert.ok(addedOrRemoved.length >= 6);
  for (const line of addedOrRemoved) {
    assert.equal(visibleWidth(line), width);
    assert.ok(line.includes("\x1b[48;"), "expected background fill");
    assert.ok(line.endsWith("\x1b[0m"), "expected clean ANSI reset at EOL");
  }

  // Intra-line modified line has two distinct background colors (base + word emphasis) plus syntax fg colors.
  const replacedLine = addedOrRemoved.find(line => stripTerminalSequences(line).includes("laterMonth"));
  assert.ok(replacedLine);
  const bgs = new Set(replacedLine.match(/\x1b\[48;[^m]+m/g) ?? []);
  const fgs = new Set(replacedLine.match(/\x1b\[38;[^m]+m/g) ?? []);
  assert.equal(bgs.size, 2, "expected base and intra-line emphasis background");
  assert.ok(fgs.size >= 3, "expected syntax foreground colors on top of diff background");

  // Wrapped continuation line carries the - / + marker in the sign column.
  const wrappedCont = diffLines.find(line => {
    const plain = stripTerminalSequences(line).replace(/^\s*▏ /, "");
    return /^\s+[+-]\s+\S/.test(plain);
  });
  assert.ok(wrappedCont, "expected wrapped continuation line with sign marker");

  // Light theme and very narrow widths never overflow or throw.
  initTheme("light", false);
  for (const narrow of [1, 2, 4, 8, 16, 24, 200]) {
    for (const line of tool.render(narrow).slice(1)) {
      assert.ok(visibleWidth(line) <= narrow);
    }
  }
  initTheme("dark", false);
});

test("default edit preview uses Claude-like 30-row window and allows full expand and collapse", () => {
  const manyLines = Array.from({ length: 45 }, (_, i) => `+${i + 1} const line${i + 1} = ${i + 1};`).join("\n");
  const tool = row("edit", { path: "big.ts" });
  tool.updateResult({ content: [{ type: "text", text: "ok" }], details: { diff: manyLines }, isError: false });

  const preview = tool.render(100).slice(1);
  // Header + DEFAULT_DIFF_PREVIEW_ROWS (29 diff lines + 1 omission line)
  assert.equal(preview.length, 1 + DEFAULT_DIFF_PREVIEW_ROWS);
  assert.match(stripTerminalSequences(preview.at(-1)!), /… \+16 lines/);

  // Click expands to all 45 lines (header + 45 lines).
  click(tool, 1, 100);
  const expanded = tool.render(100).slice(1);
  assert.equal(expanded.length, 46);
  assert.ok(stripTerminalSequences(expanded.at(-1)!).includes("45 + const line45 = 45;"));

  // Click again collapses to header only.
  click(tool, 1, 100);
  const collapsed = tool.render(100).slice(1);
  assert.equal(collapsed.length, 1);

  // Small edit (<= 30 lines) collapses on first click and re-expands on second click.
  const small = row("edit", { path: "small.ts" });
  small.updateResult({ content: [{ type: "text", text: "ok" }], details: { diff: "-1 a\n+1 b" }, isError: false });
  assert.equal(small.render(80).slice(1).length, 3);
  click(small, 1, 80);
  assert.equal(small.render(80).slice(1).length, 1);
  click(small, 1, 80);
  assert.equal(small.render(80).slice(1).length, 3);
});

test("standalone write renders Claude-style green full-width preview, expands fully and collapses cleanly", () => {
  const content = Array.from({ length: 40 }, (_, i) => `export const v${i + 1} = ${i + 1};`).join("\n") + "\n";
  const tool = row("write", { path: "src/generated.ts", content });
  tool.updateResult({ content: [{ type: "text", text: "Successfully wrote to src/generated.ts" }], isError: false });

  const width = 100;
  const preview = tool.render(width).slice(1);
  assert.equal(preview.length, 1 + DEFAULT_DIFF_PREVIEW_ROWS);
  assert.ok(stripTerminalSequences(preview[0]!).includes("● Write src/generated.ts · +40 lines"));
  assert.equal(visibleWidth(preview[1]!), width);
  assert.ok(preview[1]!.includes("\x1b[48;"));
  assert.match(stripTerminalSequences(preview.at(-1)!), /… \+11 lines/);

  // Clicking the "… +11 lines" row expands to all 40 lines.
  click(tool, preview.length, width);
  const expanded = tool.render(width).slice(1);
  assert.equal(expanded.length, 41);
  assert.ok(stripTerminalSequences(expanded.at(-1)!).includes("40 + export const v40 = 40;"));

  // Clicking header collapses to 1 line.
  click(tool, 1, width);
  assert.equal(tool.render(width).slice(1).length, 1);

  // Errors override write preview.
  tool.updateResult({ content: [{ type: "text", text: "Error: EACCES permission denied" }], isError: true });
  const errored = tool.render(width).slice(1).map(l => stripTerminalSequences(l).replace(/^\s*▏\s*/, "").trim());
  assert.deepEqual(errored, ["× Write src/generated.ts · failed", "Error: EACCES permission denied"]);
});

test("Codemode nested edits span full ultrawide terminal without 120-column cap and bound cached write content", () => {
  const cache = new NestedResultCache(10, 40);
  const longLine = "const value = " + `"${"x".repeat(150)}";`;
  cache.record({
    toolCallId: "cm/1",
    parentToolCallId: "cm",
    toolName: "edit",
    input: { path: "src/wide.ts" },
    content: [{ type: "text", text: "ok" }],
    details: { diff: `+1 ${longLine}` },
    isError: false,
  });
  cache.record({
    toolCallId: "cm/2",
    parentToolCallId: "cm",
    toolName: "write",
    input: { path: "src/huge.ts", content: "a".repeat(80) },
    content: [{ type: "text", text: "ok" }],
    isError: false,
  });

  const tool = row("codemode", { code: "" }, undefined, cache);
  tool.updateResult({
    content: [{ type: "text", text: "" }],
    details: {
      calls: [
        { id: "cm/1", name: "edit", args: '{"path":"src/wide.ts"}', status: "ok", durationMs: 12 },
        { id: "cm/2", name: "write", args: '{"path":"src/huge.ts"}', status: "ok", durationMs: 5 },
      ],
    },
    isError: false,
  });

  const width = 200;
  const rendered = tool.render(width).slice(1);
  const wideDiffLine = rendered.find(line => stripTerminalSequences(line).includes("const value ="));
  assert.ok(wideDiffLine);
  // Full terminal width (not capped at 120 cols) and kept on one line at width 200!
  assert.equal(visibleWidth(wideDiffLine), width);
  assert.ok(stripTerminalSequences(wideDiffLine).includes("x".repeat(150)));

  // Nested write content was clipped to cache maxChars (40), and expanding shows the cache-limit notice.
  assert.equal(cache.get("cm/2")?.truncatedChars, 40);
  tool.setExpanded(true);
  const full = tool.render(width).slice(1).map(l => stripTerminalSequences(l));
  assert.ok(full.some(l => l.includes("cache limit reached, +40 chars omitted")));
});

test("replace hides duplicate hashline diff text below the colored diff while keeping genuine warnings", () => {
  const patch = [
    "--- docs/KATEGORIE.md",
    "+++ docs/KATEGORIE.md",
    "@@ -128,3 +128,3 @@",
    " * KONIK MORSKI",
    "-* BIAŁY NIEDŹWIEDŹ",
    "+* CZERWONY PANDA",
    " * PANDA WIELKA",
  ].join("\n");

  for (const sep of ["│", "|"]) {
    const hashlineText = [
      " ...",
      ` aelvd${sep}* KONIK MORSKI`,
      `-ornms${sep}* BIAŁY NIEDŹWIEDŹ`,
      `+jduni${sep}* CZERWONY PANDA`,
      ` evaea${sep}* PANDA WIELKA`,
      " ...",
    ].join("\n");

    const tool = row("replace", { remove_from: "ornms", remove_to: "ornms", text: "* CZERWONY PANDA" });
    tool.updateResult({ content: [{ type: "text", text: hashlineText }], details: { patch }, isError: false });

    // Expanded view shows only the colored diff (header + 4 diff rows), no duplicate muted hashline lines.
    tool.setExpanded(true);
    const expanded = tool.render(100).slice(1).map(l => stripTerminalSequences(l));
    assert.equal(expanded.length, 5);
    assert.ok(expanded.some(l => l.includes("129 - * BIAŁY NIEDŹWIEDŹ")));
    assert.ok(expanded.some(l => l.includes("129 + * CZERWONY PANDA")));
    assert.ok(!expanded.some(l => /aelvd|ornms[│|]|jduni|evaea|\.\.\./.test(l)));

    // Untruncated preview collapses cleanly on first click instead of expanding redundant notes.
    tool.setExpanded(false);
    assert.equal(tool.render(100).slice(1).length, 5);
    click(tool, 1, 100);
    assert.equal(tool.render(100).slice(1).length, 1);
  }

  // Genuine warnings mixed with a hashline snippet are still kept when expanded.
  const withWarning = row("replace", { remove_from: "ornms", remove_to: "ornms", text: "* CZERWONY PANDA" });
  withWarning.updateResult({
    content: [{ type: "text", text: " ...\n-ornms│* BIAŁY NIEDŹWIEDŹ\n+jduni│* CZERWONY PANDA\nWarning: shortened" }],
    details: { patch },
    isError: false,
  });
  withWarning.setExpanded(true);
  const linesWithWarning = withWarning.render(100).slice(1).map(l => stripTerminalSequences(l));
  assert.ok(linesWithWarning.some(l => l.includes("Warning: shortened")));
  assert.ok(!linesWithWarning.some(l => /ornms│|jduni│/.test(l)));
});
