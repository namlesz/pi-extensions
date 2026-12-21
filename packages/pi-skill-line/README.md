# pi-skill-line

See which skills Pi has used without adding anything to the footer. A single line appears above the editor after the first skill is used:

```text
skills: debugging-strategies, ponytail, frontend-design +2
```

The three most recently used skills appear first. Reusing a skill moves it to the front. `+2` means two more skills are hidden. Run `/skills-status` to see the full list.

## Install

Requires Pi 1.5.2 or newer and Node.js 22.19 or newer.

```sh
pi install npm:pi-skill-line
```

Run `/reload` in an existing Pi session. No configuration is needed.

If you use a local checkout, remove its entry from Pi settings before installing the npm version. If you use `@season179/pi-skills-status`, remove it first with `pi remove npm:@season179/pi-skills-status`. Both extensions register `/skills-status`.

## What counts as use?

- An expanded `/skill:name` message counts as an explicit invocation.
- A successful `read` of `SKILL.md` counts under the parent directory's name. This also includes files read for inspection.

The line shows observed use, not everything installed or still in the model's context. On resume or `/reload`, only explicit invocations from the current branch are restored.

## Try from source

From the repository root, start Pi without other extensions:

```sh
pi --no-extensions -e ./packages/pi-skill-line/src/index.ts
```

## License

MIT
