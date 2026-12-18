// Expected text excludes theme styling, the status glyph and indentation.
export const fixtures = [
  {
    name: "read",
    args: { path: "src/config.ts" },
    result: { content: [{ type: "text", text: "export const port = 3000;\nexport const host = 'localhost';" }] },
    header: "Read src/config.ts · 2 lines",
    expandedIncludes: ["export const port = 3000;", "export const host = 'localhost';"],
  },
  {
    name: "grep",
    args: { pattern: "handleRequest", path: "src" },
    result: { content: [{ type: "text", text: "api.ts:12: handleRequest(req)\nserver.ts:7: handleRequest(req)" }] },
    header: 'Search "handleRequest" · 2 matches',
    expandedIncludes: ["api.ts:12: handleRequest(req)", "server.ts:7: handleRequest(req)"],
  },
  {
    name: "bash",
    args: { command: "npm test" },
    result: { content: [{ type: "text", text: "12 tests passed" }] },
    header: "Bash npm test · exit 0",
    expandedIncludes: ["12 tests passed"],
  },
  {
    name: "codemode",
    args: { code: 'const SCRIPT_SENTINEL = await tools.read({ path: "a.ts" });' },
    durationMs: 1400,
    result: {
      content: [
        { type: "text", text: "Script completed\nWall time 1.4 seconds\nOutput:\n" },
        { type: "text", text: "12 tests passed" },
      ],
      details: {
        calls: [
          { id: "c/1", name: "read", args: '{"path":"a.ts"}', status: "ok", durationMs: 100 },
          { id: "c/2", name: "read", args: '{"path":"b.ts"}', status: "ok", durationMs: 150 },
          { id: "c/3", name: "bash", args: '{"command":"npm test"}', status: "ok", durationMs: 1200 },
        ],
      },
    },
    header: "Codemode · 3 calls · 1.4s",
    children: ["▸ read a.ts", "▸ read b.ts", "▸ bash npm test"],
    expandedIncludes: ["a.ts", "b.ts", "npm test", "12 tests passed"],
  },
  {
    name: "edit",
    args: { path: "src/server.ts", edits: [{ oldText: "start();", newText: "init();\nserve();" }] },
    result: {
      content: [{ type: "text", text: "Successfully replaced text in src/server.ts." }],
      details: { diff: "-1 start();\n+1 init();\n+2 serve();", firstChangedLine: 1 },
    },
    header: 'edit(path: "src/server.ts", text: "init(); …") · +2 −1',
    expandedIncludes: ["1 - start();", "1 + init();", "2 + serve();"],
  },
  {
    name: "write",
    args: { path: "src/new.ts", content: "export const a = 1;\nexport const b = 2;\n" },
    result: {
      content: [{ type: "text", text: "Successfully wrote to src/new.ts" }],
    },
    header: "Write src/new.ts · +2 lines",
    expandedIncludes: ["1 + export const a = 1;", "2 + export const b = 2;"],
  },
] as const;
