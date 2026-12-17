import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, type ExtensionAPI, type Theme, type ToolRendererResolver } from "@earendil-works/pi-coding-agent";
import { replaceControlCharacters, stripTerminalSequences, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { describe, editArguments, editTools, label, record, target } from "./summary.ts";

type View = "collapsed" | "expanded" | "preview";
type Row = { hasResult?: boolean; global?: boolean; open?: boolean; toggled?: Set<number> };

function view(value: unknown, edit: boolean): View | undefined {
  if (value === "collapsed" || value === "expanded" || (value === "preview" && edit)) return value;
}

function clean(line: string) {
  return replaceControlCharacters(stripTerminalSequences(line).replaceAll("\t", "    "));
}

function toolMargin(theme: Theme, width: number, outputPad: number) {
  if (width < 4) return "";
  return " ".repeat(Math.min(outputPad ?? 0, width - 3)) + theme.fg("border", "▏") + " ";
}

function header(theme: Theme, width: number, title: string, subject: string, summary: string, running: boolean, failed: boolean) {
  const icon = running ? theme.fg("warning", "…") : failed ? theme.fg("error", "×") : theme.fg("success", "●");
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

function renderCalls(calls: ReturnType<typeof describe>["calls"], state: Row, theme: Theme, width: number, indent: string, lines: string[]) {
  // Pi appends records in execution order; running calls can share a placeholder id.
  const owners: number[] = [];
  const available = width - visibleWidth(indent);
  for (const [index, call] of calls.entries()) {
    const start = lines.length;
    const open = !!state.open !== !!state.toggled?.has(index);
    const arrow = theme.fg("muted", open ? "▾" : "▸");
    const status = call.error ? theme.fg("error", " ×") : call.status === "running" ? " …" : "";
    const target = call.subject ? " " + clean(call.subject) : "";
    const title = arrow + " " + theme.bold(clean(call.name)) + status + target;
    lines.push(indent + truncateToWidth(title, available));
    if (open) {
      const details = [call.args, call.status, call.duration].filter(Boolean).join(" · ") || "—";
      for (const line of wrapTextWithAnsi(clean(details), Math.max(1, available - 2))) {
        lines.push(indent + theme.fg("muted", truncateToWidth("  " + line, available)));
      }
    }
    if (call.error) lines.push(indent + theme.fg("error", truncateToWidth(clean(call.error), available)));
    for (let i = start; i < lines.length; i++) owners[i] = index;
  }
  return owners;
}

export function renderer(config: unknown): ToolRendererResolver {
  const settings = record(config);
  const tools = record(settings.tools);
  const rows = settings.diffPreviewRows;
  const budget = typeof rows === "number" && Number.isSafeInteger(rows) && rows > 0 ? rows : 5;

  return (name, next) => {
    if (tools[name] === "native") return next();
    const edit = editTools.has(name);
    const title = clean(label(name));
    const initial = view(tools[name], edit) ?? view(settings.defaultView, false) ?? (edit ? "preview" : "collapsed");
    return {
      renderShell: "self",
      renderCall(args, theme, context) {
        const state: Row = context.state;
        return {
          invalidate() {},
          render(width) {
            // Pi creates the call slot before it supplies the result to the second slot.
            if (state.hasResult || width < 1) return [];
            const pad = toolMargin(theme, width, context.outputPad);
            const subject = edit ? editArguments(args) : target(name, args);
            return [pad + header(theme, width - visibleWidth(pad), title, clean(subject), "", true, false)];
          },
        };
      },
      renderResult(result, { expanded, isPartial }, theme, context) {
        const state: Row = context.state;
        state.hasResult = true;
        // Handle clicks inside Pi's enclosing mouse region. Only global changes reset a local choice.
        if (state.global !== expanded) {
          state.open = expanded || (state.global === undefined && initial === "expanded");
          state.global = expanded;
          state.toggled?.clear();
        }
        const text = result.content.map(part => part.type === "text" ? part.text : "").join("\n");
        const { summary, diagnostic, body, diffLines, pathHint, calls } = describe(
          name, text, result.details, isPartial, context.isError, context.durationMs,
        );
        const subject = clean(edit ? editArguments(context.args, pathHint) : target(name, context.args));
        let cache: { width: number; lines: string[]; owners: number[] } | undefined;
        return {
          invalidate() { cache = undefined; },
          handleMouse(event) {
            if (event.type !== "click" || event.button !== "left") return;
            const index = cache?.owners[event.y];
            if (index === undefined) {
              state.open = !state.open;
              state.toggled?.clear();
            } else {
              const toggled = state.toggled ??= new Set();
              if (!toggled.delete(index)) toggled.add(index);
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
            const owners = renderCalls(calls, state, theme, width, indent, lines);
            if (!state.open && diagnostic) {
              lines.push(indent + theme.fg("error", truncateToWidth(clean(diagnostic), available)));
            } else if (state.open) {
              const code = name === "codemode" ? record(context.args).code : undefined;
              const sections = body ? [body] : [];
              if (typeof code === "string" && code) sections.push("Script:", code);
              for (const raw of sections.flatMap(section => section.split("\n"))) {
                const color = edit && raw.startsWith("+") ? "success" : edit && raw.startsWith("-") ? "error" : "toolOutput";
                for (const line of wrapTextWithAnsi(clean(raw), available)) {
                  lines.push(indent + theme.fg(color, truncateToWidth(line, available)));
                }
              }
            } else if (initial === "preview" && !isPartial && diffLines.length) {
              const shown = diffLines.length > budget ? budget - 1 : diffLines.length;
              const firstChange = diffLines.findIndex(line => /^[+-]/.test(line));
              const start = Math.max(0, firstChange - Math.min(2, shown - 1));
              const preview = diffLines.slice(start, start + shown);
              for (const line of preview) {
                const color = line.startsWith("+") ? "success" : line.startsWith("-") ? "error" : "muted";
                lines.push(indent + theme.fg(color, truncateToWidth(clean(line), available)));
              }
              if (preview.length < diffLines.length) {
                const key = context.keyText("app.tools.expand");
                const hint = key ? ` (${key} to expand)` : "";
                const more = `… +${diffLines.length - preview.length} lines${hint}`;
                lines.push(indent + theme.fg("muted", truncateToWidth(more, available)));
              }
            }
            cache = { width, lines, owners };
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
  pi.registerToolRenderer(renderer(config));
}
