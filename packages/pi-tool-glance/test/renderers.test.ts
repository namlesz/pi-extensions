import assert from "node:assert/strict";
import { test } from "node:test";
import { initTheme, ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth, type TUI } from "@earendil-works/pi-tui";
import { NestedResultCache } from "../src/cache.ts";
import { CODEMODE_MAX_WIDTH, formatCodemodeOutput, formatScript } from "../src/format.ts";
import { renderer } from "../src/index.ts";
import { fixtures } from "./fixtures.ts";

initTheme("dark", false);

function row(name: string, args: unknown, config?: unknown, nestedCache?: NestedResultCache) {
  const definition = renderer(config, nestedCache)(name, () => undefined);
  assert.equal(definition?.renderShell, "self");
  const ui = { requestRender() {} } as TUI;
  return new ToolExecutionComponent(name, "id", args, { outputPad: 1 }, definition, ui, process.cwd());
}

function lines(tool: ToolExecutionComponent, width = 90) {
  const output = tool.render(width);
  assert.equal(output.shift(), ""); // Pi owns one spacer before each tool.
  for (const line of output) assert.ok(visibleWidth(line) <= width);
  return output.map(line => {
    const plain = stripTerminalSequences(line).trimStart();
    if (width >= 4) assert.ok(plain.startsWith("▏"), plain);
    return plain.replace(/^▏/, "").trim();
  });
}

function click(tool: ToolExecutionComponent, y = 1, width = 90) {
  const height = lines(tool, width).length + 1;
  tool.handleMouse({
    type: "click", button: "left", x: 2, y, screenX: 2, screenY: y, width, height,
    shift: false, alt: false, ctrl: false,
  });
}

function result(text: string, details?: unknown, isError = false) {
  return { content: [{ type: "text", text }], details, isError };
}

for (const fixture of fixtures) {
  test(`${fixture.name}: one collapsed header and complete expanded result`, () => {
    const tool = row(fixture.name, fixture.args, { defaultView: "collapsed" });
    assert.match(lines(tool).join(""), /^⠋ /);
    tool.setArgsComplete();
    assert.match(lines(tool).join(""), /^… /);
    assert.doesNotMatch(lines(tool).join(""), /SCRIPT_SENTINEL/);
    tool.updateResult({
      ...fixture.result, content: [...fixture.result.content], isError: false,
      durationMs: "durationMs" in fixture ? fixture.durationMs : undefined,
    });
    const collapsed = ["● " + fixture.header, ...("children" in fixture ? fixture.children : [])];
    assert.deepEqual(lines(tool), collapsed);
    tool.setExpanded(true);
    const expanded = lines(tool);
    assert.equal(expanded[0], collapsed[0]);
    for (const part of fixture.expandedIncludes) assert.ok(expanded.join("\n").includes(part), part);
    if (fixture.name === "codemode") {
      assert.ok(expanded.some(line => line.startsWith("▾ Output")));
      assert.ok(expanded.includes("12 tests passed"));
      assert.ok(expanded.some(line => line.startsWith("▾ Script")));
      assert.equal(expanded.at(-1), fixture.args.code);
      assert.ok(expanded.includes('{"path":"a.ts"} · ok · 100ms'));
    }
    tool.setExpanded(false);
    assert.deepEqual(lines(tool), collapsed);
  });
}

test("errors surface a diagnostic, not just the trailing exit status", () => {
  const tool = row("bash", { command: "npm test" });
  tool.updateResult(result("running\nError: missing file\nstack\n\nCommand exited with code 2", undefined, true));
  assert.deepEqual(lines(tool), ["× Bash npm test · exit 2", "Error: missing file"]);
  click(tool);
  assert.ok(lines(tool).includes("stack"));
});

test("Codemode fallback keeps source out of the header and separates Output and Script sections", () => {
  const tool = row("codemode", { code: "SCRIPT_SENTINEL" });
  tool.updateResult(result("output"));
  assert.deepEqual(lines(tool), ["● Codemode"]);
  tool.updateResult(result("output", { calls: [] }));
  assert.deepEqual(lines(tool), ["● Codemode · Script only"]);
  tool.updateResult(result("output", { calls: [{ name: "grep", args: "{", status: "error", error: "denied" }] }));
  assert.deepEqual(lines(tool), ["× Codemode · 1 call", "▸ grep ×", "denied"]);
  // Clicking the Codemode header opens Output and shows collapsed Script without expanding children.
  click(tool);
  const afterHeader = lines(tool);
  assert.equal(afterHeader[1], "▸ grep ×");
  assert.equal(afterHeader[2], "denied");
  assert.equal(afterHeader[3], "");
  assert.match(afterHeader[4]!, /^▾ Output ─+/);
  assert.equal(afterHeader[5], "output");
  assert.equal(afterHeader[6], "");
  assert.match(afterHeader[7]!, /^▸ Script · 1 line ─+/);
  // Clicking Script opens its body independently.
  click(tool, 8);
  const afterScript = lines(tool);
  assert.match(afterScript[7]!, /^▾ Script ─+/);
  assert.equal(afterScript[8], "SCRIPT_SENTINEL");
  // Clicking the child row expands its fallback arguments.
  click(tool, 2);
  const afterChild = lines(tool);
  assert.equal(afterChild[1], "▾ grep ×");
  assert.equal(afterChild[2], "{ · error");
  assert.equal(afterChild[3], "denied");
});

test("Codemode rows toggle individually across streaming results, wrapping and group clicks", () => {
  const tool = row("codemode", { code: "// script\nreturn 42;" });
  const calls = [
    { name: "ls", args: '{"path":"src"}' },
    { name: "grep", args: '{"pattern":"port","path":"src","limit":25}' },
    { name: "edit", args: '{"path":"app.ts","edits":[...' },
    { name: "ls", args: '{"path":"test"}' },
  ];
  tool.updateResult(result("", { calls: calls.slice(0, 2) }), true);
  click(tool, 3);
  assert.deepEqual(lines(tool), ['… Codemode · 2 calls', '▸ ls src', '▾ grep "port"', calls[1]!.args]);
  tool.updateResult(result("42", { calls }));
  const compact = ['● Codemode · 4 calls', '▸ ls src', '▸ grep "port"', '▸ edit app.ts', '▸ ls test'];
  const narrow = lines(tool, 24);
  const editRow = narrow.indexOf("▸ edit app.ts");
  assert.ok(editRow > 3);
  click(tool, editRow + 1, 24);
  assert.deepEqual(lines(tool), [compact[0], compact[1], '▾ grep "port"', calls[1]!.args, '▾ edit app.ts', calls[2]!.args, compact[4]]);
  click(tool, 4);
  assert.ok(!lines(tool).includes(calls[1]!.args));
  assert.ok(lines(tool).includes(calls[2]!.args));
  // Clicking header opens Output and collapsed Script while preserving individually opened children.
  click(tool);
  const expanded = lines(tool);
  assert.ok(expanded.includes(calls[2]!.args));
  assert.ok(!expanded.includes(calls[0]!.args));
  const outputHeader = expanded.findIndex(line => line.startsWith("▾ Output"));
  const scriptHeader = expanded.findIndex(line => line.startsWith("▸ Script"));
  assert.ok(outputHeader > 0 && scriptHeader > outputHeader);
  assert.equal(expanded[outputHeader + 1], "42");
  // Click Script header to reveal script lines, then Output header to collapse Output.
  click(tool, scriptHeader + 1);
  assert.deepEqual(lines(tool).slice(-2), ["// script", "return 42;"]);
  click(tool, outputHeader + 1);
  assert.ok(lines(tool).some(line => line.startsWith("▸ Output")));
  assert.ok(!lines(tool).includes("42"));
  // Clicking Codemode header closes sections and resets children back to compact.
  click(tool);
  assert.deepEqual(lines(tool), compact);
});

test("standalone insert and replace show the first text line, anchors and full-width diff preview", () => {
  const tool = row("insert", { anchor: "baogr", direction: "after", text: "new line\nmore" });
  tool.updateResult(result("ok", { diff: " ...\n baogr│before\n+ptyud│new line\n+abcde│more" }));
  assert.deepEqual(lines(tool), [
    '● insert(anchor: "baogr", direction: "after", text: "new line …") · +2 −0',
    "⋮",
    "baogr   before",
    "ptyud + new line",
    "abcde + more",
  ]);
  const replace = row("replace", { remove_from: "abcde", remove_to: "vwxyz", text: "code" });
  replace.updateResult(result("ok", { diff: "-abcde│old\n+fgijk│code" }));
  assert.equal(lines(replace)[0], '● replace(remove_from: "abcde", remove_to: "vwxyz", text: "code") · +1 −1');
});

test("Codemode reports the script error rather than Pi's header or trailing call summary", () => {
  const tool = row("codemode", {});
  for (const trailer of ["No tool calls were made.", "Tool calls made before the failure (they are not undone): read (error)"]) {
    const output = `Script failed\nWall time 0.1 seconds\nOutput:\n\nScript error:\nbad config\n\n${trailer}`;
    tool.updateResult(result(output, undefined, true));
    assert.equal(lines(tool)[1], "bad config");
    tool.setExpanded(true);
    assert.ok(lines(tool).includes(trailer));
    tool.setExpanded(false);
  }
});

test("nested failures stay visible without marking a running script complete", () => {
  const tool = row("codemode", {});
  const update = result("", { calls: [{ name: "read", status: "error", error: "denied" }] });
  tool.updateResult(update, true);
  assert.deepEqual(lines(tool), ["… Codemode · 1 call", "▸ read ×", "denied"]);
  tool.updateResult(update);
  assert.deepEqual(lines(tool), ["× Codemode · 1 call", "▸ read ×", "denied"]);
});

test("ANSI-only lines cannot obscure the last useful diagnostic", () => {
  const tool = row("bash", { command: "lint" });
  tool.updateResult(result("3 lint violations\n\x1b[0m\n\nCommand exited with code 1", undefined, true));
  assert.deepEqual(lines(tool), ["× Bash lint · exit 1", "3 lint violations"]);
});

test("click is local, survives streaming, and global changes override default-open rows", () => {
  const tool = row("bash", { command: "build" }, { tools: { bash: "expanded" } });
  tool.updateResult(result("partial"), true);
  assert.deepEqual(lines(tool), ["… Bash build", "partial"]);
  click(tool);
  tool.updateResult(result("done"));
  assert.deepEqual(lines(tool), ["● Bash build · exit 0"]);
  tool.setExpanded(true);
  assert.equal(lines(tool)[1], "done");
  tool.setExpanded(false);
  assert.equal(lines(tool).length, 1);
  click(tool);
  assert.equal(lines(tool)[1], "done");
});

test("edit preview wraps long changes full-width, honors diffPreviewRows, expands fully and collapses on click", () => {
  const tool = row("replace", { path: "a.ts" }, { diffPreviewRows: 5 });
  const diff = ["--- a", "+++ b", "@@ -1 +2 @@", " context", "-" + "界".repeat(60), "+a", "+b", "+c", "+d", "+e"].join("\n");
  tool.updateResult(result("ok", { diff }));
  for (const width of [90, 34]) {
    const preview = lines(tool, width);
    assert.equal(preview.length, 6);
    assert.equal(preview[0], '● replace(path: "a.ts") · +5 −1');
    assert.equal(preview[1], "2   context");
    assert.match(preview.at(-1)!, /^… \+\d+ lines$/);
  }
  // 1st click expands truncated preview to full diff.
  click(tool);
  const expanded = lines(tool);
  assert.ok(expanded.some(line => line.endsWith("+ e")));
  assert.ok(!expanded.some(line => line.startsWith("… +")));
  // 2nd click collapses cleanly to header only.
  click(tool);
  assert.deepEqual(lines(tool), ['● replace(path: "a.ts") · +5 −1']);
  // 3rd click expands back to full diff.
  click(tool);
  assert.ok(lines(tool).some(line => line.endsWith("+ e")));
  // Global Ctrl+O toggle returns to compact preview.
  tool.setExpanded(true);
  tool.setExpanded(false);
  assert.equal(lines(tool).length, 6);
});

test("per-tool preview and budget override collapsed default; diagnostics override preview", () => {
  const tool = row("edit", {}, { defaultView: "collapsed", tools: { edit: "preview" }, diffPreviewRows: 2 });
  const details = { diff: "-old\n+new\n+extra" };
  tool.updateResult(result("ok", details));
  assert.deepEqual(lines(tool).slice(1), ["- old", "… +2 lines"]);
  tool.updateResult(result("Error: conflict", details, true));
  assert.deepEqual(lines(tool).slice(1), ["Error: conflict"]);
});

test("spinner advances only while Pi is writing arguments", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const tool = row("codemode", {});
  assert.deepEqual(lines(tool), ["⠋ Codemode"]);
  t.mock.timers.tick(80);
  assert.deepEqual(lines(tool), ["⠙ Codemode"]);
  tool.setArgsComplete();
  t.mock.timers.tick(80);
  assert.deepEqual(lines(tool), ["… Codemode"]);
});

test("unknown tools use compact rows with one-line results without dumping arbitrary arguments; native is opt-in", () => {
  const tool = row("npm_info", { package: "typescript", token: "hidden", code: "private" });
  tool.markExecutionStarted();
  assert.deepEqual(lines(tool), ["… npm_info typescript"]);
  tool.updateResult(result("5.9.3"));
  assert.deepEqual(lines(tool), ["● npm_info typescript · 5.9.3"]);
  click(tool);
  assert.deepEqual(lines(tool), ["● npm_info typescript · 5.9.3", "5.9.3"]);
  const other = { renderShell: "default" as const };
  assert.equal(renderer({ tools: { external: "native" } })("external", () => other), other);
});

test("ignore invalid settings", () => {
  const tool = row("read", { path: "config" }, { defaultView: "bad", tools: { read: "preview" } });
  tool.updateResult(result("one\ntwo\n\n[8 more lines in file. Use offset=3 to continue.]"));
  assert.deepEqual(lines(tool), ["● Read config · 2 lines"]);
});

test("grep excludes context and marks a limited result", () => {
  const tool = row("grep", { pattern: "init" });
  tool.updateResult(result("a.ts-1- see log:42: context\na.ts:2: init()", { matchLimitReached: 1 }));
  assert.deepEqual(lines(tool), ['● Search "init" · 1+ matches']);
});

test("Hashline metrics and patch path survive shortened output", () => {
  const edit = row("insert", { anchor: "abcde" });
  edit.updateResult(result("Updated.\nWarning: shortened", {
    patch: "--- src/a.ts\n+++ src/a.ts\t\n@@ -1 +2 @@", diff: "+abcde│hello",
    metrics: { added_lines: 20, removed_lines: 1 },
  }));
  assert.equal(lines(edit)[0], '● insert(anchor: "abcde", path: "src/a.ts") · +20 −1');
  click(edit);
  assert.ok(lines(edit).includes("Warning: shortened"));
  const grep = row("grep", { pattern: "hello" });
  grep.updateResult(result("1:│ abcde│hello", { metrics: { matches: 1, truncated: true } }));
  assert.equal(lines(grep)[0], '● Search "hello" · 1+ matches');
});

test("image read notes do not count as source lines", () => {
  const tool = row("read", { path: "logo.png" });
  tool.updateResult(result("Read image file [image/png]"));
  assert.deepEqual(lines(tool), ["● Read logo.png"]);
});

test("a changed line resembling a diff header is still part of the hunk", () => {
  const tool = row("edit", { path: "list.txt" });
  tool.updateResult(result("ok", { diff: "--- a\n+++ b\n@@ -1 +1 @@\n--- plain\n+++ plain" }));
  assert.deepEqual(lines(tool), ['● edit(path: "list.txt") · +1 −1', "1 - -- plain", "1 + ++ plain"]);
});

test("resize, wide characters, multiline arguments and terminal escapes", () => {
  const tool = row("bash", { command: "\x1b[2Jecho\n" + "界".repeat(100) });
  tool.updateResult(result("hello\x07\n\x1b[31mworld\x1b[0m", { fullOutputPath: "/tmp/out" }));
  for (const width of [1, 2, 8, 24, 80]) assert.equal(lines(tool, width).length, 1);
  assert.match(lines(tool, 24)[0]!, /echo.*exit 0$/);
  tool.setExpanded(true);
  assert.deepEqual(lines(tool).slice(1), ["hello", "world", "Full output: /tmp/out"]);
});

test("Codemode nested child output shows inline on click, caps at 25 lines and expands further on click", () => {
  const cache = new NestedResultCache();
  const manyLines = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n");
  cache.record({
    toolCallId: "cm/1",
    parentToolCallId: "cm",
    toolName: "read",
    input: { path: "src/app.ts" },
    content: [{ type: "text", text: manyLines }],
    isError: false,
  });
  const tool = row("codemode", { code: "tools.read({path:'src/app.ts'})" }, undefined, cache);
  tool.updateResult(result("done", {
    calls: [{ id: "cm/1", name: "read", args: '{"path":"src/app.ts"}', status: "ok", durationMs: 120 }],
  }));
  assert.deepEqual(lines(tool), ["● Codemode · 1 call", "▸ read src/app.ts"]);
  // Click child row -> shows first 25 lines + clickable more indicator, NOT Output section.
  click(tool, 2);
  const opened = lines(tool);
  assert.equal(opened[1], "▾ read src/app.ts · 40 lines · ok · 120ms");
  assert.ok(opened.includes("│ line 1"));
  assert.ok(opened.includes("│ line 25"));
  assert.ok(!opened.includes("│ line 26"));
  const moreRow = opened.findIndex(line => line.includes("… +15 lines (click for more)"));
  assert.ok(moreRow > 0);
  // Click "more" row -> reveals all 40 lines.
  click(tool, moreRow + 1);
  const full = lines(tool);
  assert.ok(full.includes("│ line 40"));
  assert.ok(!full.some(line => line.includes("click for more")));
  // Click child row again -> collapses cleanly.
  click(tool, 2);
  assert.deepEqual(lines(tool), ["● Codemode · 1 call", "▸ read src/app.ts"]);
});

test("NestedResultCache bounds memory per entry and evicts oldest entries", () => {
  const cache = new NestedResultCache(2, 30);
  cache.record({
    toolCallId: "cm/1", parentToolCallId: "cm", toolName: "bash", input: { command: "a" },
    content: [{ type: "text", text: "a".repeat(50) }], isError: false,
  });
  cache.record({
    toolCallId: "cm/2", parentToolCallId: "cm", toolName: "bash", input: { command: "b" },
    content: [{ type: "text", text: "second" }], isError: false,
  });
  cache.record({
    toolCallId: "cm/3", parentToolCallId: "cm", toolName: "bash", input: { command: "c" },
    content: [{ type: "text", text: "x".repeat(45) }], isError: false,
  });
  assert.equal(cache.get("cm/1"), undefined);
  assert.equal(cache.get("cm/2")?.text, "second");
  assert.equal(cache.get("cm/3")?.truncatedChars, 15);

  const tool = row("codemode", { code: "" }, undefined, cache);
  tool.updateResult(result("", {
    calls: [{ id: "cm/3", name: "bash", args: '{"command":"c"}', status: "ok", durationMs: 10 }],
  }));
  click(tool, 2);
  assert.ok(lines(tool).some(line => line.includes("cache limit reached, +15 chars omitted")));
});

test("Codemode nested replace/edit and write show path, diff counts and preview by default and expand full-width", () => {
  const cache = new NestedResultCache();
  const diff = [
    "--- a",
    "+++ b",
    "@@ -1 +1 @@",
    " nosff│context",
    "-abcde│old line 1",
    "+f1234│new line 1",
    "+f5678│new line 2",
    "+f9012│new line 3",
    "+f3456│new line 4",
    "+f7890│new line 5",
  ].join("\n");
  cache.record({
    toolCallId: "cm/1",
    parentToolCallId: "cm",
    toolName: "replace",
    input: { remove_from: "nosff", text: "new line 1\nnew line 2" },
    content: [{ type: "text", text: "Updated." }],
    details: {
      patch: "--- .claude/skills/cz-archive/SKILL.md\n+++ .claude/skills/cz-archive/SKILL.md\n@@ -1 +1 @@",
      diff,
      metrics: { added_lines: 5, removed_lines: 1 },
    },
    isError: false,
  });
  cache.record({
    toolCallId: "cm/3",
    parentToolCallId: "cm",
    toolName: "write",
    input: { path: "src/created.ts", content: "export const ok = true;\n" },
    content: [{ type: "text", text: "Successfully wrote to src/created.ts" }],
    isError: false,
  });

  const tool = row("codemode", { code: "tools.replace({remove_from:'nosff'})" }, { diffPreviewRows: 5 }, cache);
  tool.updateResult(result("", {
    calls: [
      { id: "cm/1", name: "replace", args: '{"remove_from":"nosff","text":"long...', status: "ok", durationMs: 42 },
      { id: "cm/2", name: "replace", args: '{"remove_from":"wyimp","text":"long...', status: "ok", durationMs: 15 },
      { id: "cm/3", name: "write", args: '{"path":"src/created.ts","content":"...', status: "ok", durationMs: 8 },
    ],
  }));

  const initial = lines(tool);
  // First replace has cached diff -> expanded preview by default with real path and +5 −1.
  assert.equal(initial[1], "▾ replace .claude/skills/cz-archive/SKILL.md · +5 −1 · 42ms");
  assert.ok(initial.some(line => line.includes("│  2 - old line 1")));
  assert.ok(initial.some(line => line.includes("│  2 + new line 1")));
  const moreRow = initial.findIndex(line => line.includes("… +3 lines (click for more)"));
  assert.ok(moreRow > 1);
  // Second replace has no cache -> fallback regex still extracts remove_from target instead of blank.
  assert.ok(initial.includes("▸ replace wyimp"));
  // Third call is nested write -> shows green preview by default with +1 line.
  assert.ok(initial.includes("▾ write src/created.ts · +1 line · 8ms"));
  assert.ok(initial.some(line => line.includes("│  1 + export const ok = true;")));

  // Click "more" -> reveals all remaining diff lines directly.
  click(tool, moreRow + 1);
  assert.ok(lines(tool).some(line => line.includes("│  6 + new line 5")));

  // Click header of first replace -> collapses it while preserving path and +5 −1.
  click(tool, 2);
  const collapsed = lines(tool);
  assert.equal(collapsed[1], "▸ replace .claude/skills/cz-archive/SKILL.md · +5 −1");
  assert.ok(!collapsed.some(line => line.includes("old line 1")));
});

test("Codemode formats long Output JSON, text N/M blocks and minified JS Script within 120 columns", () => {
  const longJson = JSON.stringify([
    "with the user's instruction (popraw i odpowiedz, zapytaj mnie, jeśli trzeba)",
    "## 1. The threads",
    "## 2. Where to work",
    "## 3. Assess every thread",
  ]);
  const output = `==> text 1/3 <==\n${"word ".repeat(35).trim()}\n==> text 2/3 <==\n${longJson}\n==> text 3/3 <==\n["ready"]`;
  const script = `let p=load('p');for(let i=0;i<2;i++){a();b();}const re=/a;b/g;text((await tools.read({path:"a.md"})).split("\\n").filter(l=>/foo|bar|baz|qux/.test(l)).slice(0,5));`;

  const formattedOut = formatCodemodeOutput(output);
  assert.ok(formattedOut.some(l => l.heading && l.text === "── text 1/3 ──"));
  assert.ok(formattedOut.some(l => l.heading && l.text === "── text 2/3 ──"));
  assert.ok(formattedOut.some(l => l.text === '  "## 1. The threads",'));
  assert.ok(formattedOut.some(l => l.text === '["ready"]'));

  const formattedScript = formatScript(script);
  assert.ok(formattedScript.includes("for(let i=0;i<2;i++){\n  a();\n  b();\n}"));
  assert.ok(formattedScript.includes("const re=/a;b/g;\n"));

  const tool = row("codemode", { code: script });
  tool.updateResult(result(`Script completed\nWall time 1.0 seconds\nOutput:\n\n${output}`));
  tool.setExpanded(true);
  // Even on an ultrawide 240-column terminal, Codemode Output/Script stay wrapped within ~120 cols.
  const wide = lines(tool, 240);
  for (const line of wide.slice(1)) assert.ok(line.length <= CODEMODE_MAX_WIDTH + 2, `line too wide (${line.length}): ${line}`);
  // Narrow terminal widths never overflow.
  for (const width of [1, 2, 4, 6, 8, 24]) lines(tool, width);
});

test("todo and custom tools show meaningful actions, list progress and concise one-line summaries", () => {
  const doneTodo = row("todo", { action: "done", id: 2, title: "Verify YAML front matter" });
  doneTodo.updateResult(result("Completed #2 (2/4 done)"));
  assert.deepEqual(lines(doneTodo), ["● todo done #2 Verify YAML front matter · Completed #2 (2/4 done)"]);

  const listTodo = row("todo", {
    todos: [
      { content: "Backup files", status: "completed" },
      { content: "Verify YAML front matter", status: "in_progress" },
    ],
  });
  listTodo.updateResult(result("ok"));
  assert.deepEqual(lines(listTodo), ["● todo 1/2 done · Verify YAML front matter"]);

  const opaqueTodo = row("todo", {});
  opaqueTodo.updateResult(result("Marked 'Verify content' as done"));
  assert.deepEqual(lines(opaqueTodo), ["● todo · Marked 'Verify content' as done"]);

  const multiLineTodo = row("todo", {});
  multiLineTodo.updateResult(result("Updated todos (2/4 done)\n[x] Step 1\n[ ] Step 2"));
  assert.deepEqual(lines(multiLineTodo), ["● todo · Updated todos (2/4 done)"]);

  const jsonTool = row("custom_api", { id: 7 });
  jsonTool.updateResult(result('{"status":"ok","items":[]}'));
  assert.deepEqual(lines(jsonTool), ["● custom_api #7"]);
});
