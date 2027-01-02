# pi-kit

My look and feel for [pi](https://pi.dev), as one Pi package. Skills, roles and gates live in
[hengliuu/skills](https://github.com/hengliuu/skills), because Claude Code uses those too.

## Install

```bash
pi install git:github.com/hengliuu/pi-kit
```

A package cannot change settings, so pick the theme once per machine in `/settings`, or merge the
keys you want from `settings.example.json` into `~/.pi/agent/settings.json`.

Update with `pi update --extensions`, then `/reload` in an open session. To stay on one release,
install it by tag: `pi install git:github.com/hengliuu/pi-kit@v0.1.0`.

## What is inside

| File | What it does |
|---|---|
| `extensions/statusline.ts` | Footer: folder, branch, model, context bar with a hint from 300k tokens, plan usage, claude-mem status |
| `extensions/compact-tools.ts` | One line per tool call and one for its outcome |
| `extensions/claude-working.ts` | Working row that says what the model is thinking about, with elapsed time and tokens, plus progress notes |
| `extensions/claude-agents.ts` | Tree of launched agents, and a table of the background ones that keeps finished and failed agents until your next message (needs `pi-subagents`) |
| `extensions/herdr-agents.ts` | In the [Herdr](https://herdr.dev) app, lists each background agent under its pi while it runs. Click one to read its output. Chains are not listed, and `hc wait --children` waits for these rows too. Does nothing elsewhere (needs `pi-subagents`) |
| `extensions/restore-prompt.ts` | Escape puts your last message back in the editor, unless you already typed something |
| `extensions/skill-anywhere.ts` | `/` lists and loads skills anywhere in a message |
| `extensions/hide-skills.ts` | Keeps the skills named in `~/.pi/agent/hidden-skills.json` out of the prompt. `/skill:name` still loads them. Start from `hidden-skills.example.json` |
| `extensions/egm-on-demand.ts` | Keeps the tools of `pi-elephant-goldfish` out of the prompt until you run an EGM skill |
| `extensions/claude-deny.ts` | Applies the `Read(...)` deny rules of `~/.claude/settings.json` to pi's file tools and to `cat`, `grep` and the like. A command that is handed an `.env` file is blocked whatever it is, and `grep -r` and `rg` skip those files. Not a sandbox: a script file, an app that loads `.env` itself, or a file list such as `find -type f \| xargs cat` still reads it |
| `extensions/confirm-rm.ts` | Asks before a recursive `rm`, except under `/tmp` and in `mktemp` folders. Blocks it where nobody can be asked, such as a background subagent |
| `extensions/notify.ts` | Desktop notification when pi finishes or needs an answer |
| `extensions/slim-user-message.ts` | Drops the blank rows around a user message. Patches a pi component, so check it first after a pi update |
| `themes/` | `sky`, `pi-logo` and `claude`, all dark |

Bugs and ideas go in [issues](https://github.com/hengliuu/pi-kit/issues), changes start at
[CONTRIBUTING.md](CONTRIBUTING.md). Never commit `auth.json`, `mcp.json` or `models.json` here. They hold credentials.
