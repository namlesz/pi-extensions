# pi-claude-memory-reader

Adds Claude Code’s `MEMORY.md` to each Pi request as transient reference data. Only the index prefix (up to 200 lines and 25,000 UTF-8 bytes) is read. Missing files are silent. Details stay on disk until requested through `read`.

## Install

```sh
pi install npm:pi-claude-memory-reader
```

Restart Pi or run `/reload`. To try it for one session instead, run `pi -e npm:pi-claude-memory-reader`. Requires Pi ≥1.5.2 and Node ≥22.19. No other runtime dependencies.

## What gets sent

The index and its directory path are included in requests to your configured model provider. Use only with memory you want to share with that provider. The reader registers only a `context` hook. It does not write memory, sync with Hermes, or prevent other tools or extensions from writing. Keep other writers disabled if Hermes should be the only one.

## Project selection

Git subdirectories and verified worktrees share the main checkout’s store. Outside Git the exact working directory is used. The reader honors `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_REMOTE_MEMORY_DIR`, `CLAUDE_CODE_PROJECT_DIR_NAME`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY`, `autoMemoryEnabled` and `autoMemoryDirectory`.

Pi must trust the project. The reader checks saved approvals in Pi’s `trust.json` without creating a lock. A different checkout root needs its own approval before its local settings apply. Only user, approved local and managed settings can redirect memory, never shared project `settings.json`. A managed disable wins over environment overrides.

Symlinks are supported for user and managed settings, not for project settings or `MEMORY.md`. A shared override or colliding Claude project names can refer to the same store.

From the repository root: `npm test -w pi-claude-memory-reader` and `npm run typecheck -w pi-claude-memory-reader`.
