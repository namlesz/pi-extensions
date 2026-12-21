# Pi extensions

Independent Pi packages in one npm workspace. Each directory under `packages/` has its own `package.json`, `pi.extensions` entry and version, so it can be published and installed separately.

| Package | Description |
| --- | --- |
| [`pi-claude-memory-reader`](packages/pi-claude-memory-reader/) | Read Claude Code’s project memory index without enabling a writer |
| [`pi-tool-glance`](packages/pi-tool-glance/) | Show one-line tool summaries and bounded diff previews; expand results on demand |
| [`pi-jev-guardian`](packages/pi-jev-guardian/) | Guard shell commands with Jev and manual approval |
| [`pi-self-complaint`](packages/pi-self-complaint/) | Ask the agent after each run what annoyed it; log concrete complaints to `docs/agent-complaints.md` (off by default) |
| [`pi-skill-line`](packages/pi-skill-line/) | Show recently used skills above the editor |

```sh
npm install
npm test
npm run typecheck
```

To add an extension, create `packages/<package-name>/` with its own `package.json` and `pi.extensions` pointing to its entry file. npm will discover it through `workspaces` automatically.

Preview a package with `npm pack --dry-run --workspace <package-name>`. Publish each separately with `npm publish --workspace <package-name>` only when ready. After publishing, install one with `pi install npm:<package-name>`.
