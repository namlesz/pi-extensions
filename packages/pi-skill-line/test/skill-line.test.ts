import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import skillLine from "../src/index.ts";

test("tracks skills above the editor without treating background messages as prompts", async () => {
  const handlers: Record<string, Function> = {};
  skillLine({
    on: (event: string, handler: Function) => { handlers[event] = handler; },
    registerCommand: (name: string, command: { handler: Function }) => { handlers[name] = command.handler; },
  } as unknown as ExtensionAPI);

  let widget: string[] | undefined;
  let notice: string | undefined;
  const branch: object[] = [];
  const ctx = {
    cwd: "/project",
    sessionManager: { getBranch: () => branch },
    ui: {
      theme: { fg: (_: string, text: string) => text },
      setWidget: (_: string, lines?: string[]) => { widget = lines; },
      notify: (text: string) => { notice = text; },
    },
  };
  const emit = (event: string, data = {}) => handlers[event]!(data, ctx);
  const read = (name: string, isError = false) =>
    emit("tool_result", { toolName: "read", input: { path: name + "/SKILL.md" }, isError });

  emit("session_start");
  emit("message_start", { message: { role: "custom", customType: "background-job" } });
  read("failed", true);
  assert.equal(widget, undefined);

  const text = '<skill name="one" location="/one/SKILL.md">\nbody\n</skill>';
  const message = { role: "user", content: [{ type: "text", text }] };
  emit("message_start", { message });
  for (const name of ["two", "three", "four", "two", "bad\nname"]) read(name);
  assert.deepEqual(widget, ["skills: two, four, three +1"]);
  await emit("skills-status", "");
  assert.equal(notice, "two, four, three, one");

  branch.push({ type: "message", message });
  emit("session_start");
  assert.deepEqual(widget, ["skills: one"]);
});
