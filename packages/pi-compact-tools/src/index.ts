import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, type ExtensionAPI, type Theme, type ToolRendererResolver } from "@earendil-works/pi-coding-agent";
import { replaceControlCharacters, stripTerminalSequences, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { describe, label, record, target } from "./summary.ts";

type View = "collapsed" | "expanded" | "preview";
type Row = { hasResult?: boolean; global?: boolean; open?: boolean };

function view(value: unknown, edit: boolean): View | undefined {
  if (value === "collapsed" || value === "expanded" || (value === "preview" && edit)) return value;
}

function clean(line: string) {
  return replaceControlCharacters(stripTerminalSequences(line).replaceAll("\t", "    "));
}

function header(theme: Theme, width: number, title: string, subject: string, summary: string, running: boolean, failed: boolean) {
  const icon = running ? theme.fg("warning", "…") : failed ? theme.fg("error", "×") : theme.fg("success", "●");
  const prefix = icon + " " + theme.bold(title);
  const suffix = summary ? theme.fg("muted", " · " + summary) : "";
  const room = width - visibleWidth(prefix + suffix) - 1;
  const middle = subject && room > 0 ? " " + truncateToWidth(subject, room) : "";
  return truncateToWidth(prefix + middle + suffix, width);
}

export function renderer(config: unknown): ToolRendererResolver {
  const settings = record(config);
  const tools = record(settings.tools);
  const rows = settings.diffPreviewRows;
  const budget = typeof rows === "number" && Number.isSafeInteger(rows) && rows > 0 ? rows : 5;

  return (name, next) => {
    const title = label(name);
    if (!title) return next();
    const edit = title === "Updated";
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
            const pad = " ".repeat(Math.min(context.outputPad ?? 0, width - 1));
            return [pad + header(theme, width - pad.length, title, clean(target(name, args)), "", true, false)];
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
        }
        const text = result.content.map(part => part.type === "text" ? part.text : "").join("\n");
        const { summary, diagnostic, body, changes, pathHint } = describe(
          name, text, result.details, isPartial, context.isError, context.durationMs,
        );
        const subject = clean(target(name, context.args) || pathHint || "");
        let cache: { width: number; lines: string[] } | undefined;
        return {
          invalidate() { cache = undefined; },
          handleMouse(event) {
            if (event.type !== "click" || event.button !== "left") return;
            state.open = !state.open;
            context.invalidate();
            return { handled: true };
          },
          render(width) {
            if (cache?.width === width) return cache.lines;
            if (width < 1) return [];
            const pad = " ".repeat(Math.min(context.outputPad ?? 0, width - 1));
            const indent = " ".repeat(Math.min(pad.length + 2, width - 1));
            const available = width - indent.length;
            const lines = [pad + header(theme, width - pad.length, title, subject, summary, isPartial, !!diagnostic)];
            if (!state.open && diagnostic) {
              lines.push(indent + theme.fg("error", truncateToWidth(clean(diagnostic), available)));
            } else if (state.open && body) {
              for (const raw of body.split("\n")) {
                const color = edit && raw.startsWith("+") ? "success" : edit && raw.startsWith("-") ? "error" : "toolOutput";
                for (const line of wrapTextWithAnsi(clean(raw), available)) {
                  lines.push(indent + theme.fg(color, truncateToWidth(line, available)));
                }
              }
            } else if (initial === "preview" && !isPartial) {
              const shown = changes.length > budget ? budget - 1 : changes.length;
              for (const line of changes.slice(0, shown)) {
                lines.push(indent + theme.fg(line.startsWith("+") ? "success" : "error", truncateToWidth(clean(line), available)));
              }
              if (shown < changes.length) {
                lines.push(indent + theme.fg("muted", truncateToWidth(`… ${changes.length - shown} more changes`, available)));
              }
            }
            cache = { width, lines };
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
