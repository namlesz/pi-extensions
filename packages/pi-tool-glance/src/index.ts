import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, type ExtensionAPI, type Theme, type ToolRendererResolver } from "@earendil-works/pi-coding-agent";
import { replaceControlCharacters, stripTerminalSequences, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { NestedResultCache, type NestedResult } from "./cache.ts";
import { DEFAULT_DIFF_PREVIEW_ROWS, renderDiffBlock } from "./diff.ts";
import { CODEMODE_MAX_WIDTH, formatCodemodeOutput, formatOutputChunk, formatScript, wrapIndented } from "./format.ts";
import { describe, diffTools, editArguments, editTools, label, record, target } from "./summary.ts";

const CHILD_LINE_LIMIT = 25;

type View = "collapsed" | "expanded" | "preview";
type ChildMode = "collapsed" | "preview" | "open" | "full";
type ClickAction =
  | { kind: "header" }
  | { kind: "diffBody" }
  | { kind: "diffMore" }
  | { kind: "child"; index: number }
  | { kind: "childMore"; index: number; hasMoreBeyondOpen: boolean }
  | { kind: "output" }
  | { kind: "script" };

type Row = {
  hasResult?: boolean;
  frame?: number;
  redraw?: ReturnType<typeof setTimeout>;
  global?: boolean;
  open?: boolean;
  diffView?: View;
  outputOpen?: boolean;
  scriptOpen?: boolean;
  childModes?: Map<number, ChildMode>;
};

function view(value: unknown, supportsPreview: boolean): View | undefined {
  if (value === "collapsed" || value === "expanded" || (value === "preview" && supportsPreview)) return value;
}

function clean(line: string) {
  return replaceControlCharacters(stripTerminalSequences(line).replaceAll("\t", "    "));
}

function toolMargin(theme: Theme, width: number, outputPad: number) {
  if (width < 4) return "";
  return " ".repeat(Math.min(outputPad ?? 0, width - 3)) + theme.fg("border", "▏") + " ";
}

const frames = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";

function header(theme: Theme, width: number, title: string, subject: string, summary: string, running: boolean, failed: boolean, frame?: number) {
  const icon = frame !== undefined ? theme.fg("accent", frames.charAt(frame))
    : running ? theme.fg("warning", "…") : failed ? theme.fg("error", "×") : theme.fg("success", "●");
  const prefix = icon + " " + theme.fg("toolTitle", theme.bold(title));
  const suffix = summary ? theme.fg("muted", " · " + summary) : "";
  const room = width - visibleWidth(prefix + suffix);
  let middle = "";
  if (subject && room > 2) {
    middle = editTools.has(title)
      ? theme.fg("muted", "(" + truncateToWidth(subject, room - 2, "…") + ")")
      : " " + truncateToWidth(subject, room - 1, "…");
  }
  return truncateToWidth(prefix + middle + suffix, width);
}

function sectionRule(theme: Theme, open: boolean, title: string, meta: string, width: number) {
  const arrow = theme.fg("muted", open ? "▾" : "▸");
  const metaText = meta ? theme.fg("muted", " · " + meta) : "";
  const head = arrow + " " + theme.fg("toolTitle", theme.bold(title)) + metaText;
  const ruleCount = Math.max(0, width - visibleWidth(head) - 1);
  const rule = ruleCount > 1 ? " " + theme.fg("borderMuted", "─".repeat(ruleCount)) : "";
  return truncateToWidth(head + rule, width);
}

function defaultChildMode(state: Row, hasDiffPreview: boolean): ChildMode {
  if (state.global) return hasDiffPreview ? "full" : "open";
  return hasDiffPreview ? "preview" : "collapsed";
}

function renderNestedChildBody(
  call: ReturnType<typeof describe>["calls"][number],
  index: number,
  mode: Exclude<ChildMode, "collapsed">,
  cached: NestedResult | undefined,
  info: ReturnType<typeof describe> | undefined,
  isDiffTool: boolean,
  budget: number,
  theme: Theme,
  width: number,
  indent: string,
  lines: string[],
  actions: Array<ClickAction | undefined>,
) {
  const available = width - visibleWidth(indent);
  const gutter = available >= 6 ? indent + "  " + theme.fg("borderMuted", "│") + " " : available >= 3 ? indent + "  " : indent;
  const bodyRoom = Math.max(1, width - visibleWidth(gutter));
  const wrapWidth = Math.min(bodyRoom, CODEMODE_MAX_WIDTH);

  if (cached && info) {
    if (isDiffTool && info.diffRows.length) {
      const rendered = renderDiffBlock({
        rows: info.diffRows,
        filePath: info.filePath,
        width: bodyRoom,
        theme,
        budget: mode === "preview" ? budget : undefined,
      });
      for (const line of rendered.lines) {
        lines.push(gutter + line);
        actions.push({ kind: "child", index });
      }
      if (rendered.hiddenLines > 0) {
        lines.push(gutter + theme.fg("muted", truncateToWidth(`… +${rendered.hiddenLines} lines (click for more)`, bodyRoom)));
        actions.push({ kind: "childMore", index, hasMoreBeyondOpen: false });
      } else if (mode !== "preview" && cached.truncatedChars > 0) {
        lines.push(gutter + theme.fg("muted", truncateToWidth(`… (cache limit reached, +${cached.truncatedChars} chars omitted)`, bodyRoom)));
        actions.push({ kind: "child", index });
      }
      return;
    }

    const formatted = formatOutputChunk(info.body);
    if (formatted) {
      const visual: string[] = [];
      for (const raw of formatted.split("\n")) {
        for (const part of wrapIndented(clean(raw), wrapWidth)) visual.push(part);
      }
      const capped = mode === "open" && visual.length > CHILD_LINE_LIMIT;
      const shown = capped ? visual.slice(0, CHILD_LINE_LIMIT) : visual;
      for (const line of shown) {
        lines.push(gutter + theme.fg("toolOutput", truncateToWidth(line, bodyRoom)));
        actions.push({ kind: "child", index });
      }
      if (capped) {
        const remaining = visual.length - CHILD_LINE_LIMIT;
        lines.push(gutter + theme.fg("muted", truncateToWidth(`… +${remaining} lines (click for more)`, bodyRoom)));
        actions.push({ kind: "childMore", index, hasMoreBeyondOpen: false });
      } else if (cached.truncatedChars > 0) {
        lines.push(gutter + theme.fg("muted", truncateToWidth(`… (cache limit reached, +${cached.truncatedChars} chars omitted)`, bodyRoom)));
        actions.push({ kind: "child", index });
      }
      return;
    }
  }

  const details = [call.args, call.status, call.duration].filter(Boolean).join(" · ") || "—";
  for (const line of wrapTextWithAnsi(clean(details), Math.max(1, available - 2))) {
    lines.push(indent + theme.fg("muted", truncateToWidth("  " + line, available)));
    actions.push({ kind: "child", index });
  }
}

function renderCalls(
  calls: ReturnType<typeof describe>["calls"],
  state: Row,
  cache: NestedResultCache | undefined,
  budget: number,
  theme: Theme,
  width: number,
  indent: string,
  lines: string[],
  actions: Array<ClickAction | undefined>,
) {
  // Pi appends records in execution order; running calls can share a placeholder id.
  const available = width - visibleWidth(indent);
  const modes = new Map<number, ChildMode>();

  for (const [index, call] of calls.entries()) {
    const cached = cache?.get(call.id);
    const isDiffTool = diffTools.has(call.name);
    const rawSubject = cached ? target(call.name, cached.input) : "";
    const info = cached
      ? describe(call.name, cached.text, cached.details, false, cached.isError, undefined, rawSubject, cached.input)
      : undefined;
    const hasDiffPreview = isDiffTool && !call.error && call.status !== "running" && !!info?.diffRows.length;
    const mode = state.childModes?.get(index) ?? defaultChildMode(state, hasDiffPreview);
    modes.set(index, mode);

    const open = mode !== "collapsed";
    const arrow = theme.fg("muted", open ? "▾" : "▸");
    const status = call.error ? theme.fg("error", " ×") : call.status === "running" ? " …" : "";
    const inputPath = cached
      ? (typeof cached.input.path === "string"
        ? cached.input.path
        : typeof cached.input.file_path === "string"
          ? cached.input.file_path
          : "")
      : "";
    const subject = isDiffTool
      ? (inputPath || info?.pathHint || call.subject)
      : (call.subject || rawSubject);
    const subjectText = subject ? " " + clean(subject) : "";
    const metaParts: string[] = [];
    if (info?.summary && (isDiffTool || open)) metaParts.push(clean(info.summary));
    if (open && cached) {
      if (call.status && !call.error && !isDiffTool) metaParts.push(call.status);
      if (call.duration) metaParts.push(call.duration);
    }
    const meta = metaParts.length ? theme.fg("muted", " · " + metaParts.join(" · ")) : "";
    const title = arrow + " " + theme.bold(clean(call.name)) + status + subjectText + meta;
    lines.push(indent + truncateToWidth(title, available));
    actions.push({ kind: "child", index });

    if (open) {
      renderNestedChildBody(call, index, mode, cached, info, isDiffTool, budget, theme, width, indent, lines, actions);
    }
    if (call.error) {
      lines.push(indent + theme.fg("error", truncateToWidth(clean(call.error), available)));
      actions.push({ kind: "child", index });
    }
  }

  return modes;
}

function renderCodemodeSections(
  body: string,
  code: string | undefined,
  state: Row,
  theme: Theme,
  pad: string,
  indent: string,
  available: number,
  lines: string[],
  actions: Array<ClickAction | undefined>,
) {
  const sectionWidth = Math.min(available, CODEMODE_MAX_WIDTH);
  const bodyPad = available >= 4 ? "  " : "";
  const bodyIndent = indent + bodyPad;
  const bodyRoom = Math.max(1, available - bodyPad.length);
  const bodyWrap = Math.min(bodyRoom, CODEMODE_MAX_WIDTH);

  if (body) {
    if (lines.length > 1) {
      lines.push(pad.trimEnd());
      actions.push(undefined);
    }
    const outputLines = formatCodemodeOutput(body);
    const open = !!state.outputOpen;
    const countLabel = `${outputLines.length} ${outputLines.length === 1 ? "line" : "lines"}`;
    lines.push(indent + sectionRule(theme, open, "Output", open ? "" : countLabel, sectionWidth));
    actions.push({ kind: "output" });
    if (open) {
      for (const item of outputLines) {
        if (item.heading) {
          lines.push(bodyIndent + theme.fg("muted", truncateToWidth(clean(item.text), bodyRoom)));
          actions.push(undefined);
        } else {
          for (const wrapped of wrapIndented(clean(item.text), bodyWrap)) {
            lines.push(bodyIndent + theme.fg("toolOutput", truncateToWidth(wrapped, bodyRoom)));
            actions.push(undefined);
          }
        }
      }
    }
  }

  if (code) {
    if (lines.length > 1) {
      lines.push(pad.trimEnd());
      actions.push(undefined);
    }
    const scriptLines = formatScript(code).split("\n");
    const open = !!state.scriptOpen;
    const countLabel = `${scriptLines.length} ${scriptLines.length === 1 ? "line" : "lines"}`;
    lines.push(indent + sectionRule(theme, open, "Script", open ? "" : countLabel, sectionWidth));
    actions.push({ kind: "script" });
    if (open) {
      for (const raw of scriptLines) {
        for (const wrapped of wrapIndented(clean(raw), bodyWrap)) {
          lines.push(bodyIndent + theme.fg("muted", truncateToWidth(wrapped, bodyRoom)));
          actions.push(undefined);
        }
      }
    }
  }
}

export function renderer(config: unknown, nestedCache?: NestedResultCache): ToolRendererResolver {
  const settings = record(config);
  const tools = record(settings.tools);
  const rows = settings.diffPreviewRows;
  const budget = typeof rows === "number" && Number.isSafeInteger(rows) && rows > 0 ? rows : DEFAULT_DIFF_PREVIEW_ROWS;

  return (name, next) => {
    if (tools[name] === "native") return next();
    const edit = editTools.has(name);
    const isDiffTool = diffTools.has(name);
    const title = clean(label(name));
    const initial = view(tools[name], isDiffTool) ?? view(settings.defaultView, false) ?? (isDiffTool ? "preview" : "collapsed");
    return {
      renderShell: "self",
      renderCall(args, theme, context) {
        const state: Row = context.state;
        const writing = !context.argsComplete && !context.executionStarted;
        if (!writing && state.redraw) {
          clearTimeout(state.redraw);
          state.redraw = undefined;
        }
        return {
          invalidate() {},
          render(width) {
            // Pi creates the call slot before it supplies the result to the second slot.
            if (state.hasResult || width < 1) return [];
            const pad = toolMargin(theme, width, context.outputPad);
            const subject = edit ? editArguments(args) : target(name, args);
            if (writing && !state.redraw) {
              state.redraw = setTimeout(() => {
                state.redraw = undefined;
                if (state.hasResult) return;
                state.frame = ((state.frame ?? 0) + 1) % frames.length;
                context.invalidate();
              }, 80);
            }
            return [pad + header(theme, width - visibleWidth(pad), title, clean(subject), "", true, false, writing ? state.frame ?? 0 : undefined)];
          },
        };
      },
      renderResult(result, { expanded, isPartial }, theme, context) {
        const state: Row = context.state;
        state.hasResult = true;
        const text = result.content.map(part => part.type === "text" ? part.text : "").join("\n");
        const initialSubject = edit ? editArguments(context.args) : target(name, context.args);
        const { summary, diagnostic, body, diffRows, filePath, pathHint, extraNotes, calls } = describe(
          name, text, result.details, isPartial, context.isError, context.durationMs, initialSubject, context.args,
        );
        const subject = clean(edit ? editArguments(context.args, pathHint) : initialSubject);
        const code = name === "codemode" && typeof record(context.args).code === "string"
          ? (record(context.args).code as string)
          : undefined;

        // Handle clicks inside Pi's enclosing mouse region. Only global changes reset a local choice.
        if (state.global !== expanded) {
          const open = expanded || (state.global === undefined && initial === "expanded");
          state.open = open;
          state.diffView = expanded
            ? "expanded"
            : state.global === undefined
              ? initial
              : initial === "preview"
                ? "preview"
                : "collapsed";
          state.outputOpen = open;
          state.scriptOpen = expanded || (open && !body);
          state.global = expanded;
          state.childModes?.clear();
        }

        let cache: {
          width: number;
          lines: string[];
          actions: Array<ClickAction | undefined>;
          modes: Map<number, ChildMode>;
          diffTruncated: boolean;
        } | undefined;

        return {
          invalidate() { cache = undefined; },
          handleMouse(event) {
            if (event.type !== "click" || event.button !== "left") return;
            const action = cache?.actions[event.y];
            if (name !== "codemode") {
              if (isDiffTool && !diagnostic && diffRows.length > 0) {
                if (action?.kind === "diffMore") {
                  state.diffView = "expanded";
                } else {
                  const current = state.diffView ?? initial;
                  if (current === "collapsed") state.diffView = "expanded";
                  else if (current === "expanded") state.diffView = "collapsed";
                  else state.diffView = cache?.diffTruncated ? "expanded" : "collapsed";
                }
              } else {
                state.open = !state.open;
              }
              context.invalidate();
              return { handled: true };
            }
            if (!action) return { handled: true };
            if (action.kind === "header") {
              const nextOpen = !state.open;
              state.open = nextOpen;
              state.outputOpen = nextOpen;
              state.scriptOpen = nextOpen && !body;
              if (!nextOpen) state.childModes?.clear();
            } else if (action.kind === "output") {
              state.outputOpen = !state.outputOpen;
            } else if (action.kind === "script") {
              state.scriptOpen = !state.scriptOpen;
            } else if (action.kind === "child") {
              const modes = state.childModes ??= new Map();
              const current = cache?.modes.get(action.index) ?? "collapsed";
              const isDiffChild = diffTools.has(calls[action.index]?.name ?? "");
              modes.set(action.index, current === "collapsed" ? (isDiffChild ? "full" : "open") : "collapsed");
            } else if (action.kind === "childMore") {
              const modes = state.childModes ??= new Map();
              const current = cache?.modes.get(action.index) ?? "open";
              if (current === "preview" && action.hasMoreBeyondOpen) modes.set(action.index, "open");
              else modes.set(action.index, "full");
            }
            context.invalidate();
            return { handled: true };
          },
          render(width) {
            if (cache?.width === width) return cache.lines;
            if (width < 1) return [];
            const pad = toolMargin(theme, width, context.outputPad);
            const room = width - visibleWidth(pad);
            const indent = pad + " ".repeat(Math.min(2, room - 1));
            const available = width - visibleWidth(indent);
            const failed = !!diagnostic || calls.some(call => call.error);
            const lines = [pad + header(theme, room, title, subject, clean(summary), isPartial, failed)];
            const actions: Array<ClickAction | undefined> = [{ kind: "header" }];
            const modes = name === "codemode"
              ? renderCalls(calls, state, nestedCache, budget, theme, width, indent, lines, actions)
              : new Map<number, ChildMode>();
            let diffTruncated = false;

            if (diagnostic) {
              if (!state.open) {
                lines.push(indent + theme.fg("error", truncateToWidth(clean(diagnostic), available)));
                actions.push(undefined);
              } else if (body) {
                for (const raw of body.split("\n")) {
                  for (const line of wrapTextWithAnsi(clean(raw), available)) {
                    lines.push(indent + theme.fg("toolOutput", truncateToWidth(line, available)));
                    actions.push(undefined);
                  }
                }
              }
            } else if (isDiffTool && diffRows.length > 0) {
              const activeView = state.diffView ?? initial;
              if (activeView === "expanded") {
                const rendered = renderDiffBlock({ rows: diffRows, filePath, width: room, theme });
                for (const line of rendered.lines) {
                  lines.push(pad + line);
                  actions.push({ kind: "diffBody" });
                }
                for (const note of extraNotes) {
                  for (const line of wrapTextWithAnsi(clean(note), available)) {
                    lines.push(indent + theme.fg("toolOutput", truncateToWidth(line, available)));
                    actions.push({ kind: "diffBody" });
                  }
                }
              } else if (activeView === "preview" && !isPartial) {
                const rendered = renderDiffBlock({ rows: diffRows, filePath, width: room, theme, budget });
                diffTruncated = rendered.hiddenLines > 0 || extraNotes.length > 0;
                for (const line of rendered.lines) {
                  lines.push(pad + line);
                  actions.push({ kind: "diffBody" });
                }
                if (rendered.hiddenLines > 0) {
                  const key = context.keyText("app.tools.expand");
                  const hint = key ? ` (${key} to expand)` : "";
                  const more = `… +${rendered.hiddenLines} lines${hint}`;
                  lines.push(pad + theme.fg("muted", truncateToWidth(more, room)));
                  actions.push({ kind: "diffMore" });
                }
              }
            } else if (state.open) {
              if (name === "codemode") {
                renderCodemodeSections(body, code, state, theme, pad, indent, available, lines, actions);
              } else if (body) {
                for (const raw of body.split("\n")) {
                  for (const line of wrapTextWithAnsi(clean(raw), available)) {
                    lines.push(indent + theme.fg("toolOutput", truncateToWidth(line, available)));
                    actions.push(undefined);
                  }
                }
              }
            }

            cache = { width, lines, actions, modes, diffTruncated };
            return lines;
          },
        };
      },
    };
  };
}

export default function compactTools(pi: ExtensionAPI): void {
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(join(getAgentDir(), "compact-tools.json"), "utf8"));
  } catch {
    // A missing or malformed optional file must not prevent tool rendering.
  }
  const nestedCache = new NestedResultCache();
  pi.on("tool_result", event => {
    nestedCache.record(event);
  });
  pi.registerToolRenderer(renderer(config, nestedCache));
}
