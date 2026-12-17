import assert from "node:assert/strict";
import { test } from "node:test";
import { initTheme, ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth, type TUI } from "@earendil-works/pi-tui";
import { renderer } from "../src/index.ts";
import { fixtures } from "./fixtures.ts";

initTheme("dark", false);

function row(name: string, args: unknown, config?: unknown) {
  const definition = renderer(config)(name, () => undefined);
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
      assert.deepEqual(expanded.slice(-4), ["Output:", "12 tests passed", "Script:", fixture.args.code]);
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

test("Codemode fallback keeps source out of the header and shows recorded partial arguments on click", () => {
  const tool = row("codemode", { code: "SCRIPT_SENTINEL" });
  tool.updateResult(result("output"));
  assert.deepEqual(lines(tool), ["● Codemode"]);
  tool.updateResult(result("output", { calls: [{ name: "grep", args: "{", status: "error", error: "denied" }] }));
  assert.deepEqual(lines(tool), ["× Codemode · 1 call", "▸ grep ×", "denied"]);
  click(tool);
  assert.deepEqual(lines(tool).slice(1), ["▾ grep ×", "{ · error", "denied", "Output:", "output", "Script:", "SCRIPT_SENTINEL"]);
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
  click(tool);
  const expanded = lines(tool);
  for (const call of calls) assert.ok(expanded.includes(call.args));
  assert.deepEqual(expanded.slice(-5), ["Output:", "42", "Script:", "// script", "return 42;"]);
  click(tool, 2);
  assert.ok(!lines(tool).includes(calls[0]!.args));
  assert.ok(lines(tool).includes(calls[3]!.args));
  click(tool);
  assert.deepEqual(lines(tool), compact);
});

test("standalone insert and replace show the first text line, anchors and a bounded preview", () => {
  const tool = row("insert", { anchor: "baogr", direction: "after", text: "new line\nmore" });
  tool.updateResult(result("ok", { diff: " ...\n baogr│before\n+ptyud│new line\n+abcde│more" }));
  assert.deepEqual(lines(tool), ['● insert(anchor: "baogr", direction: "after", text: "new line …") · +2 −0', '...', 'baogr│before', '+ptyud│new line', '+abcde│more']);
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

test("default edit preview clips long changes, ignores patch metadata and restores on click", () => {
  const tool = row("replace", { path: "a" });
  const diff = ["--- a", "+++ b", "@@ -1 +2 @@", " context", "-" + "界".repeat(200), "+a", "+b", "+c", "+d", "+e"].join("\n");
  tool.updateResult(result("ok", { diff }));
  for (const width of [90, 34]) {
    const preview = lines(tool, width);
    assert.equal(preview.length, 6);
    assert.equal(preview[0], '● replace(path: "a") · +5 −1');
    assert.equal(preview[1], "context");
    assert.equal(preview.at(-1), "… +3 lines");
  }
  click(tool);
  assert.ok(lines(tool).includes("+e"));
  click(tool);
  assert.equal(lines(tool).length, 6);
});

test("per-tool preview and budget override collapsed default; diagnostics override preview", () => {
  const tool = row("edit", {}, { defaultView: "collapsed", tools: { edit: "preview" }, diffPreviewRows: 2 });
  const details = { diff: "-old\n+new\n+extra" };
  tool.updateResult(result("ok", details));
  assert.deepEqual(lines(tool).slice(1), ["-old", "… +2 lines"]);
  tool.updateResult(result("Error: conflict", details, true));
  assert.deepEqual(lines(tool).slice(1), ["Error: conflict"]);
});

test("unknown tools use compact rows without dumping arbitrary arguments; native is opt-in", () => {
  const tool = row("npm_info", { package: "typescript", token: "hidden", code: "private" });
  assert.deepEqual(lines(tool), ["… npm_info typescript"]);
  tool.updateResult(result("5.9.3"));
  assert.deepEqual(lines(tool), ["● npm_info typescript"]);
  click(tool);
  assert.deepEqual(lines(tool), ["● npm_info typescript", "5.9.3"]);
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
  assert.deepEqual(lines(tool), ['● edit(path: "list.txt") · +1 −1', "--- plain", "+++ plain"]);
});

test("resize, wide characters, multiline arguments and terminal escapes", () => {
  const tool = row("bash", { command: "\x1b[2Jecho\n" + "界".repeat(100) });
  tool.updateResult(result("hello\x07\n\x1b[31mworld\x1b[0m", { fullOutputPath: "/tmp/out" }));
  for (const width of [1, 2, 8, 24, 80]) assert.equal(lines(tool, width).length, 1);
  assert.match(lines(tool, 24)[0]!, /echo.*exit 0$/);
  tool.setExpanded(true);
  assert.deepEqual(lines(tool).slice(1), ["hello", "world", "Full output: /tmp/out"]);
});
