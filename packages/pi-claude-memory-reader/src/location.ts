import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import {
  getAgentDir, hasTrustRequiringProjectResources, type ExtensionContext,
} from "@earendil-works/pi-coding-agent";

function repository(cwd: string): string {
  for (let root = cwd; ; root = dirname(root)) {
    const marker = join(root, ".git");
    const stat = lstatSync(marker, { throwIfNoEntry: false });
    if (stat?.isDirectory()) return root;
    if (stat) {
      if (!stat.isFile() || stat.size > 8192) throw new Error("Invalid Git marker");
      const target = /^gitdir:\s*(.+)/.exec(readFileSync(marker, "utf8"))?.[1]?.trim();
      if (!target) return root;
      const admin = resolve(root, target);
      const git = dirname(dirname(admin));
      if (basename(dirname(admin)) !== "worktrees" || basename(git) !== ".git") return root;

      // Resolve aliases of the checkout, never symlinks inside its Git metadata.
      try {
        const main = realpathSync(dirname(git));
        const backlink = join(main, ".git/worktrees", basename(admin), "gitdir");
        const link = lstatSync(backlink, { throwIfNoEntry: false });
        if (!link?.isFile() || link.size > 8192 || realpathSync(backlink) !== backlink) return root;
        const back = resolve(dirname(backlink), readFileSync(backlink, "utf8").trim());
        return realpathSync(back) === marker ? main : root;
      } catch {
        return root;
      }
    }
    if (dirname(root) === root) return cwd;
  }
}

function slug(root: string): string {
  const name = root.replace(/[^a-zA-Z0-9]/g, "-");
  if (name.length <= 200) return name;
  let hash = 0;
  for (let i = 0; i < root.length; i++) hash = (31 * hash + root.charCodeAt(i)) | 0;
  return `${name.slice(0, 200)}-${Math.abs(hash).toString(36)}`;
}

function expand(path: string): string {
  if (path === "~") return homedir();
  return /^~[/\\]/.test(path) ? join(homedir(), path.slice(2)) : path;
}

const managedDir = process.platform === "darwin" ? "/Library/Application Support/ClaudeCode"
  : process.platform === "win32" ? "C:\\Program Files\\ClaudeCode" : "/etc/claude-code";

function managedFiles(dir: string): string[] {
  const files = [join(dir, "managed-settings.json")];
  const extra = join(dir, "managed-settings.d");
  if (statSync(extra, { throwIfNoEntry: false })?.isDirectory()) {
    for (const name of readdirSync(extra).sort()) {
      if (!name.startsWith(".") && name.endsWith(".json")) files.push(join(extra, name));
    }
  }
  return files;
}

function settings(file: string, project = false): Record<string, unknown> {
  const stat = (project ? lstatSync : statSync)(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > 2 * 1024 * 1024) return {};
  if (project && realpathSync(file) !== file) return {};
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    const memory: Record<string, unknown> = {};
    if (typeof value?.autoMemoryEnabled === "boolean") memory.autoMemoryEnabled = value.autoMemoryEnabled;
    if (typeof value?.autoMemoryDirectory === "string") memory.autoMemoryDirectory = value.autoMemoryDirectory;
    return memory;
  } catch {
    return {};
  }
}

function useRootLocal(root: string): boolean {
  if (root === homedir() || process.platform === "win32") return false;
  const uid = process.getuid?.();
  return [root, join(root, ".git"), join(root, ".claude")].every(path => {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    return !stat || stat.uid === uid;
  });
}

// ProjectTrustStore.get() creates the agent directory and takes a filesystem lock.
function savedTrust(): Map<string, boolean> {
  const decisions = new Map<string, boolean>();
  try {
    const file = join(getAgentDir(), "trust.json");
    const stat = statSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > 2 * 1024 * 1024) return decisions;
    const data = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    if (!data || typeof data !== "object" || Array.isArray(data)) return decisions;
    for (const [path, value] of Object.entries(data)) {
      if (value === null) continue;
      if (typeof value !== "boolean") return new Map();
      decisions.set(process.platform === "win32" ? path.toLowerCase() : path, value);
    }
  } catch {
    // An unreadable trust file grants no project settings access.
  }
  return decisions;
}

function trusted(path: string, decisions: Map<string, boolean>): boolean | undefined {
  for (let dir = path; ; dir = dirname(dir)) {
    const value = decisions.get(process.platform === "win32" ? dir.toLowerCase() : dir);
    if (value !== undefined || dirname(dir) === dir) return value;
  }
}

export function directory(ctx: ExtensionContext, policyDir = managedDir): string | undefined {
  if (!ctx.isProjectTrusted()) return;
  const env = process.env;
  const disabled = env.CLAUDE_CODE_DISABLE_AUTO_MEMORY?.trim().toLowerCase();
  if (disabled === "1" || disabled === "true") return;

  const cwd = realpathSync(ctx.cwd);
  const root = repository(cwd);
  const configOverride = env.CLAUDE_CONFIG_DIR?.trim();
  const config = resolve(expand(configOverride || "~/.claude"));
  const options = settings(join(config, "settings.json"));
  const decisions = savedTrust();
  // Pi may implicitly trust a cwd without Pi resources. Never extend session trust to another root.
  if (trusted(cwd, decisions) ?? hasTrustRequiringProjectResources(cwd)) {
    const shared = settings(join(cwd, ".claude/settings.json"), true);
    delete shared.autoMemoryDirectory;
    Object.assign(options, shared, settings(join(cwd, ".claude/settings.local.json"), true));
    if (root !== cwd && trusted(root, decisions) && useRootLocal(root)) {
      Object.assign(options, settings(join(root, ".claude/settings.local.json"), true));
    }
  }
  const policy: Record<string, unknown> = {};
  for (const file of managedFiles(policyDir)) Object.assign(policy, settings(file));
  Object.assign(options, policy);
  if (policy.autoMemoryEnabled === false) return;
  if (options.autoMemoryEnabled === false && disabled !== "0" && disabled !== "false") return;

  if (typeof options.autoMemoryDirectory === "string") {
    const path = expand(options.autoMemoryDirectory.trim());
    if (isAbsolute(path)) return resolve(path);
  }
  const remote = env.CLAUDE_CODE_REMOTE_MEMORY_DIR?.trim();
  const base = remote ? resolve(expand(remote)) : config;
  const name = env.CLAUDE_CODE_PROJECT_DIR_NAME;
  const custom = base === config && configOverride && name &&
    /^[A-Za-z0-9_-]{1,64}$/.test(name) && !/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name);
  return join(base, "projects", custom ? name : slug(root.normalize("NFC")), "memory").normalize("NFC");
}
