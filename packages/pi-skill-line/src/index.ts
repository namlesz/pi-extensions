import { basename, dirname, resolve } from "node:path";
import { parseSkillBlock, type ExtensionAPI, type ExtensionContext, type MessageStartEvent } from "@earendil-works/pi-coding-agent";

function invocation(message: MessageStartEvent["message"]) {
  if (message.role !== "user") return;
  const text = typeof message.content === "string" ? message.content
    : message.content.filter(part => part.type === "text").map(part => part.text).join("\n");
  return parseSkillBlock(text.trim())?.name;
}

export default function skillLine(pi: ExtensionAPI) {
  let skills: string[] = [];

  function remember(name?: string, ctx?: ExtensionContext) {
    if (!name || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) return;
    skills = [name, ...skills.filter(skill => skill !== name)];
    if (ctx) render(ctx);
  }

  function render(ctx: ExtensionContext) {
    const suffix = skills.length > 3 ? ` +${skills.length - 3}` : "";
    const label = `skills: ${skills.slice(0, 3).join(", ")}${suffix}`;
    ctx.ui.setWidget("skill-line", skills.length ? [ctx.ui.theme.fg("dim", label)] : undefined);
  }

  pi.on("session_start", (_, ctx) => {
    skills = [];
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type === "message") remember(invocation(entry.message));
    }
    render(ctx);
  });

  pi.on("message_start", ({ message }, ctx) => {
    remember(invocation(message), ctx);
  });

  pi.on("tool_result", (event, ctx) => {
    if (event.toolName !== "read" || event.isError) return;
    const path = event.input.path ?? event.input.file_path;
    if (typeof path !== "string" || basename(path) !== "SKILL.md") return;
    remember(basename(dirname(resolve(ctx.cwd, path))), ctx);
  });

  pi.registerCommand("skills-status", {
    description: "List skills used in this session",
    handler: async (_, ctx) => {
      ctx.ui.notify(skills.length ? skills.join(", ") : "No skills used yet", "info");
    },
  });
}
