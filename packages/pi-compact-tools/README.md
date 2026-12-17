# pi-tool-glance

Compact tool results for Pi. Successful calls show one header, edits add a short diff preview, and failures show a diagnostic. No extra boxes or syntax panels.

```text
● Read src/config.ts · 40 lines
● Search "handleRequest" · 12 matches
● Bash npm test · exit 0
● Codemode · 3 calls · 1.4s
  ▸ ls src
  ▸ grep "handleRequest"
  ▸ edit src/server.ts
● edit(path: "src/server.ts", text: "const port = env.PORT ?? 3000; …") · +12 −2
  -42 const port = 3000;
  +42 const port = env.PORT ?? 3000;
  +43 log(port);
  +44 start(port);
  … +10 lines (ctrl+o to expand)
× Bash npm run build · exit 2
  Error: Cannot find module 'express'
```

## Install

```sh
pi install npm:pi-tool-glance
```

Run `/reload` in an existing Pi session. Do not load both the npm and local copies. The separate npm package `pi-compact-tools` uses the same settings filename with a different format.

To try this extension from a local checkout instead, run from the repository root:

```sh
pi -e ./packages/pi-compact-tools/src/index.ts
```

For persistent use add the absolute path to the extension entry in Pi's `extensions` list, then run `/reload`. With Zentui, load this renderer first or disable Zentui's Tool Display overrides if they win. The editor, footer and theme stay with Pi or Zentui.

- **Left-click** a result in fullscreen mode to toggle just that row. In regular mode the terminal owns mouse input.
- **Codemode** shows one row per recorded invocation in execution order. Nested edit tools (`edit`, `replace`, `replace_match`, `insert`, `undo_last_change`) start with a bounded diff preview showing the target path and `+N −M` summary. Click any child to inspect its captured output (up to 25 lines, with a clickable expand-more row). Click the group header to open the formatted `Output` section and a separately clickable `Script` section.
- **Ctrl+O** (Pi's configurable expand shortcut) shows all results. Collapsing globally returns to headers and compact previews, even for rows that started expanded.
- Expanded results show available output, not data Pi already truncated. Pi still owns images and the blank separator between tools.

## Settings

Optional `compact-tools.json` in Pi's agent directory (normally `~/.pi/agent/`). Run `/reload` after changing it. The extension never writes settings. Example:

```json
{
  "defaultView": "collapsed",
  "tools": {
    "bash": "expanded",
    "edit": "preview",
    "replace": "preview"
  },
  "diffPreviewRows": 5
}
```

A tool override wins over `defaultView`, then built-in defaults apply. Missing or malformed files use the defaults; invalid settings are ignored. These settings control the initial presentation, not what the model sees.

| View | Behavior |
| --- | --- |
| `collapsed` | Header on success. Codemode also lists tool names and short targets, not the script or full parameters. |
| `expanded` | Start with the available result open. |
| `preview` | Edit tools only. A compact invocation and a few diff lines with nearby context, clipped horizontally. |
| `native` | Per-tool opt-out. Pass the tool to the next renderer, for example `"tools": { "external": "native" }`. |

Without settings, `edit`, `replace`, `replace_match`, `insert` and `undo_last_change` use `preview`. Other supported tools (`read`, `grep`, `bash`, `codemode`, `write`, `find`, `ls`) use `collapsed`. Setting an explicit global default also overrides the edit defaults. Omit `defaultView` to keep previews for every edit tool.

`diffPreviewRows` is a positive integer (default 5), counting visual rows **below** the header including the omission indicator. With no available diff, only the header remains. The header uses reported totals when available, otherwise counts changes in the supplied diff.

## Rendering contract

Uses `registerToolRenderer` with `renderShell: "self"`, plus a read-only `tool_result` listener that caches bounded nested Codemode tool outputs in memory for live-session inspection. Other extensions' tools also get compact rows with a name, short target and concise one-line result summary instead of a raw argument dump. No tool replacements, result mutations, schema changes or prompt changes.

- Headers flatten inputs and fit the terminal width. Running calls are not marked successful. Errors take precedence over previews.
- Codemode rows come from `result.details.calls`, enriched with live-session nested outputs captured via `tool_result` (capped in memory; resumed historical sessions fall back to recorded argument previews). Missing records or durations are omitted.
- Summary counts depend on the result format. Hashline metrics are used where supplied. A trailing `+` on search counts denotes a lower bound.

## Verification

Run `npm run typecheck -w pi-tool-glance` and `npm test -w pi-tool-glance`. Tests use Pi's tool execution component with fixture results, not live tool execution.

For a terminal check, run `/reload`, inspect read, grep, successful and failing bash, Codemode and a disposable edit. Check child and group clicks, global expansion, mixed defaults, narrow widths and a large diff. Repeat with Zentui and confirm an explicitly opted-out tool retains its own renderer.
