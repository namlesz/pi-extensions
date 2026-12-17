import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, beforeEach, mock, test } from "node:test";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import type { ContextEvent, ContextEventResult, ExtensionContext } from "@earendil-works/pi-coding-agent";

const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "reader-")));
let home = sandbox;
after(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(sandbox, { recursive: true, force: true });
});

// The Pi loader uses the real entrypoint. Hide host policy files even on managed machines.
const stat = fs.statSync;
mock.method(fs, "statSync", (path: fs.PathLike, options: fs.StatSyncOptions) => {
  if (/[\\/]managed-settings(?:\.json|\.d)$/.test(String(path)) && !String(path).startsWith(sandbox)) return;
  return stat(path, options);
});
syncBuiltinESMExports();
for (const key of Object.keys(process.env)) {
  if (key.startsWith("CLAUDE_") || key.startsWith("PI_")) delete process.env[key];
}
process.env.HOME = home;
process.env.PI_CODING_AGENT_DIR = join(home, "agent");
const { discoverAndLoadExtensions, ProjectTrustStore } = await import("@earendil-works/pi-coding-agent");
const { directory } = await import("../src/location.ts");
beforeEach(() => {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("CLAUDE_")) delete process.env[key];
  }
  home = mkdtempSync(join(sandbox, "case-"));
  process.env.HOME = home;
  process.env.PI_CODING_AGENT_DIR = join(home, "agent");
});
const { extensions, errors } = await discoverAndLoadExtensions([resolve("src/index.ts")], home);
assert.deepEqual(errors, []);
assert.equal(extensions.length, 1);
const reader = extensions[0]!;
const hook = reader.handlers.get("context")![0]!;

type Messages = ContextEvent["messages"];
async function request(cwd: string, messages: Messages = [], trusted = true): Promise<Messages> {
  const ctx = { cwd, isProjectTrusted: () => trusted } as ExtensionContext;
  const result = await hook({ type: "context", messages }, ctx) as ContextEventResult | undefined;
  return result?.messages ?? messages;
}

function content(messages: Messages): string {
  const first = messages[0]!;
  assert.equal(first.role, "custom");
  assert.equal(first.display, false);
  return String(first.content);
}

function put(file: string, value: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, value);
}

function project(name: string) {
  const cwd = join(home, name);
  mkdirSync(join(cwd, ".git"), { recursive: true });
  return cwd;
}

function index(root: string, config = join(home, ".claude")) {
  return join(config, "projects", root.replace(/[^a-zA-Z0-9]/g, "-"), "memory", "MEMORY.md");
}

test("Pi registers only the context hook", () => {
  assert.deepEqual([...reader.handlers.keys()], ["context"]);
  assert.equal(reader.tools.size, 0);
  assert.equal(reader.commands.size, 0);
});

test("loads as an independent package with no sibling dependencies", async () => {
  const dir = join(home, "npm/node_modules/pi-claude-memory-reader");
  cpSync(resolve("src"), join(dir, "src"), { recursive: true });
  cpSync(resolve("package.json"), join(dir, "package.json"));
  const loaded = await discoverAndLoadExtensions([join(dir, "src/index.ts")], home);
  assert.deepEqual(loaded.errors, []);
  assert.equal(loaded.extensions.length, 1);
});

test("refreshes one transient index, isolates projects and removes stale references", async () => {
  const a = project("alpha");
  const b = project("beta");
  const sub = join(a, "src");
  mkdirSync(sub);
  const original: Messages = [{ role: "user", content: "question", timestamp: 1 }];
  assert.equal(await request(sub, original), original);
  put(index(a), "[first](topic.md)");
  put(join(dirname(index(a)), "topic.md"), "not loaded");
  const first = await request(sub, original);
  assert.equal(original.length, 1);
  assert.ok(content(first).includes(dirname(index(a))));
  assert.match(content(first), /read-only.*\n.*Hermes.*\n\[first\]/);
  assert.doesNotMatch(content(first), /not loaded/);
  put(index(a), "second");
  const next = await request(sub, first);
  assert.equal(next.length, 2);
  assert.match(content(next), /second$/);
  assert.deepEqual(await request(b, next), original);
  put(index(b), "other");
  assert.match(content(await request(b, next)), /other$/);
  rmSync(index(a));
  assert.deepEqual(await request(a, next), original);
});

test("only a linked worktree with a backlink shares the main checkout", async () => {
  const main = project("main");
  const work = join(home, "linked");
  const admin = join(main, ".git/worktrees/linked");
  put(index(main), "main index");
  put(join(work, ".git"), `gitdir: ${admin}\n`);
  assert.deepEqual(await request(work), []);
  put(join(admin, "gitdir"), join(work, ".git"));
  assert.match(content(await request(work)), /main index$/);
  const alias = join(home, "alias");
  symlinkSync(main, alias, "dir");
  put(join(work, ".git"), `gitdir: ${alias}/.git/worktrees/linked\n`);
  assert.match(content(await request(work)), /main index$/);
  put(join(admin, "gitdir"), join(home, "missing"));
  put(index(work), "own index");
  assert.match(content(await request(work)), /own index$/);
  put(join(admin, "gitdir"), join(work, ".git"));
  const fake = join(home, "fake");
  mkdirSync(fake);
  symlinkSync(join(work, ".git"), join(fake, ".git"));
  assert.deepEqual(await request(fake), []);
});

test("denied trust, unapproved local overrides, checked-in redirects and disabled memory", async () => {
  const cwd = project("policy");
  put(index(cwd), "normal");
  put(join(home, "private/MEMORY.md"), "private");
  const shared = join(cwd, ".claude/settings.json");
  const local = join(cwd, ".claude/settings.local.json");
  put(shared, JSON.stringify({ autoMemoryDirectory: "~/private" }));
  put(local, JSON.stringify({ autoMemoryDirectory: "~/private" }));
  assert.deepEqual(await request(cwd, [], false), []);
  assert.match(content(await request(cwd)), /normal$/);
  new ProjectTrustStore(process.env.PI_CODING_AGENT_DIR!).set(cwd, true);
  assert.match(content(await request(cwd)), /private$/);
  rmSync(local);
  assert.match(content(await request(cwd)), /normal$/);
  put(shared, JSON.stringify({ autoMemoryEnabled: false }));
  assert.deepEqual(await request(cwd), []);
  process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "0";
  assert.match(content(await request(cwd)), /normal$/);
  process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "true";
  assert.deepEqual(await request(cwd), []);
  delete process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY;
});

test("outside Git uses the exact directory and Claude's ASCII slug", async () => {
  const cwd = join(home, "zażółć_世界.app");
  mkdirSync(join(cwd, "child"), { recursive: true });
  const slug = `${home.replace(/[^a-zA-Z0-9]/g, "-")}-za--------app`;
  put(join(home, ".claude/projects", slug, "memory/MEMORY.md"), "standalone");
  assert.match(content(await request(cwd)), /standalone$/);
  assert.deepEqual(await request(join(cwd, "child")), []);
});

test("subdirectory trust cannot redirect through an unapproved root or symlink", async () => {
  const root = project("local-root");
  const cwd = join(root, "sub");
  mkdirSync(cwd);
  new ProjectTrustStore(process.env.PI_CODING_AGENT_DIR!).set(cwd, true);
  put(index(root), "default");
  const local = join(root, ".claude/settings.local.json");
  put(local, JSON.stringify({ autoMemoryDirectory: "~/store" }));
  put(join(home, "store/MEMORY.md"), "local");
  assert.match(content(await request(cwd)), /default$/);
  new ProjectTrustStore(process.env.PI_CODING_AGENT_DIR!).set(root, true);
  assert.match(content(await request(cwd)), /local$/);
  rmSync(local);
  const other = join(home, "outside.json");
  put(other, JSON.stringify({ autoMemoryDirectory: "~/store" }));
  symlinkSync(other, local);
  assert.match(content(await request(cwd)), /default$/);
});

test("nearest saved trust decision wins over parent approval", async () => {
  const root = project("inherited");
  const cwd = join(root, "sub");
  put(index(root), "default");
  put(join(cwd, ".claude/settings.local.json"), JSON.stringify({ autoMemoryDirectory: "~/store" }));
  put(join(home, "store/MEMORY.md"), "local");
  const trust = new ProjectTrustStore(process.env.PI_CODING_AGENT_DIR!);
  trust.set(root, true);
  assert.match(content(await request(cwd)), /local$/);
  trust.set(cwd, false);
  assert.match(content(await request(cwd)), /default$/);
});

test("relocated config, project name, remote root and user override", async () => {
  const cwd = project("config");
  const config = join(home, "config-root");
  process.env.CLAUDE_CONFIG_DIR = "~/config-root";
  process.env.CLAUDE_CODE_PROJECT_DIR_NAME = "custom";
  put(join(config, "projects/custom/memory/MEMORY.md"), "custom");
  assert.match(content(await request(cwd)), /custom$/);
  process.env.CLAUDE_CODE_REMOTE_MEMORY_DIR = join(home, "remote");
  put(index(cwd, process.env.CLAUDE_CODE_REMOTE_MEMORY_DIR), "remote");
  assert.match(content(await request(cwd)), /remote$/);
  put(join(config, "settings.json"), JSON.stringify({ autoMemoryDirectory: "~/override" }));
  put(join(home, "override/MEMORY.md"), "override");
  assert.match(content(await request(cwd)), /override$/);
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CLAUDE_CODE_PROJECT_DIR_NAME;
  delete process.env.CLAUDE_CODE_REMOTE_MEMORY_DIR;
});

test("trust lookup creates no directory or lock and tolerates a busy or corrupt store", async () => {
  const cwd = project("readonly");
  put(index(cwd), "default");
  const agent = process.env.PI_CODING_AGENT_DIR!;
  assert.match(content(await request(cwd)), /default$/);
  assert.equal(fs.existsSync(agent), false);
  mkdirSync(join(agent, "trust.json.lock"), { recursive: true });
  put(join(agent, "trust.json"), "{");
  put(join(cwd, ".claude/settings.local.json"), JSON.stringify({ autoMemoryDirectory: "~/private" }));
  assert.match(content(await request(cwd)), /default$/);
  assert.equal(readFileSync(join(agent, "trust.json"), "utf8"), "{");
});

test("symlinked user and managed policy switches; managed disable beats force-on", async () => {
  const cwd = project("policy-links");
  const disabled = join(home, "disabled.json");
  put(disabled, JSON.stringify({ autoMemoryEnabled: false }));
  put(index(cwd), "visible");
  symlinkSync(disabled, join(home, ".claude/settings.json"));
  assert.deepEqual(await request(cwd), []);
  process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "0";
  assert.match(content(await request(cwd)), /visible$/);
  const ctx = { cwd, isProjectTrusted: () => true } as ExtensionContext;
  const policy = join(home, "policy");
  mkdirSync(policy);
  symlinkSync(disabled, join(policy, "managed-settings.json"));
  assert.equal(directory(ctx, policy), undefined);
  rmSync(join(policy, "managed-settings.json"));
  assert.equal(directory(ctx, policy), dirname(index(cwd)));
  const extra = join(home, "extra");
  put(join(extra, "a.json"), JSON.stringify({ autoMemoryEnabled: false }));
  symlinkSync(extra, join(policy, "managed-settings.d"), "dir");
  assert.equal(directory(ctx, policy), undefined);
});

test("blank config does not enable project alias; remote paths expand home", async () => {
  const cwd = project("paths");
  process.env.CLAUDE_CONFIG_DIR = "  ";
  process.env.CLAUDE_CODE_PROJECT_DIR_NAME = "other";
  put(index(cwd), "own");
  assert.match(content(await request(cwd)), /own$/);
  process.env.CLAUDE_CODE_REMOTE_MEMORY_DIR = " ~/remote ";
  put(index(cwd, join(home, "remote")), "remote");
  assert.match(content(await request(cwd)), /remote$/);
});

test("strict UTF-8 byte and line caps, no writes or symlink reads", async () => {
  const cwd = project("limits");
  const file = index(cwd);
  put(file, "---\nname: hidden\n---\n<!-- comment -->\nvisible");
  assert.equal(content(await request(cwd)).split("\n").slice(2).join("\n"), "visible");
  put(file, "line\r\n".repeat(200) + "overflow");
  assert.equal(content(await request(cwd)).split("\n").slice(2).join("\n"), Array(200).fill("line").join("\n"));
  put(file, "<!-- unfinished\nvisible");
  assert.match(content(await request(cwd)), /visible$/);
  put(file, "a".repeat(25_000));
  assert.equal(content(await request(cwd)).split("\n")[2]?.length, 25_000);
  const long = "漢".repeat(10000);
  put(file, long);
  const before = readdirSync(home, { recursive: true });
  assert.equal(content(await request(cwd)).split("\n")[2], "漢".repeat(8333));
  assert.deepEqual(readdirSync(home, { recursive: true }), before);
  assert.equal(readFileSync(file, "utf8"), long);
  rmSync(file);
  const target = join(home, "unrelated.md");
  put(target, "private");
  symlinkSync(target, file);
  assert.deepEqual(await request(cwd), []);
});
