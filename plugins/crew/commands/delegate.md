---
description: Delegate a well-scoped, mechanical coding task (tests, boilerplate, docs, lint/type fixes, repetitive refactors) or a read-only codebase exploration to Grok 4.7 via Cursor, then review its diff yourself
argument-hint: '<task> [--read-only] [--model <cursor-model>]'
allowed-tools: Read, Glob, Grep, Write, Bash(node:*), Bash(git:*)
---

Delegate through crew (cursor-agent via the cursor-delegate relay). You stay the reviewer and the only one who commits.

Raw arguments: `$ARGUMENTS`

## 0. Is it worth delegating?

Delegate when the task is mechanical and fully specifiable: tests for existing code, boilerplate/CRUD, a rename or refactor that repeats one pattern, docs/docstrings, lint and type fixes, fixtures, i18n strings. Also delegate a read-only exploration ("where is X handled, list every caller of Y") with `--read-only`.
Keep it yourself when it involves architecture, ambiguous requirements, security-sensitive code, root-cause debugging, or anything that depends on this conversation's context. Also keep it when it is quicker to just do it.

Use this command when the user explicitly selects Cursor and has active Cursor model access. Use Tandem or local execution for routine work.

## 1. Prepare

- It must be a git repository. Record `git status --porcelain` first, so you can tell the delegate's changes apart from pre-existing ones.
- The first time in a session, read `~/.claude/skills/cursor-delegate/references/writing-the-brief.md`.

## 2. Write the brief

Write it with the Write tool to `$HOME/.claude/crew/briefs/brief-<YYYYMMDD-HHMMSS>.md` (absolute path). Cursor sees ONLY this text plus the repository:
- **Goal**: one or two sentences.
- **Context**: relevant files, and the existing pattern to copy (name a concrete example file).
- **Scope**: files or directories it may touch. **Out of scope**: what must not change.
- **Acceptance criteria**: a checklist.
- **Gates**: the repo's REAL commands (find them in package.json, Makefile, CLAUDE.md or AGENTS.md; never invent them).
- **Report contract**: list the files changed, the gate results, and anything it could not do.
- "Do NOT commit, push, or create branches."

## 3. Dispatch

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/delegate.mjs" --brief "<brief file>" [--read-only] [--model <m>] [--cd <repo>]
```

- For anything beyond a few-minute edit, run it with `run_in_background: true` and wait for the completion notification. Do not poll.
- The default model and timeout come from the crew config (Grok 4.7, 45m). The output ends with Cursor's report, the `session id` and the touched files.

## 4. Review: the self-report is a claim, not a fact

- Read the full `git diff` of the touched files against the brief.
- Run the gates yourself. For removals or renames, grep for dangling references.
- If something small is wrong, fix it yourself. If it is larger, send a short delta brief with `--session <id>`.
- For a non-trivial delegated change, finish with `/crew:review` from a different model (`--also <model>`), or review it carefully yourself.

## 5. Report

Report in 2–4 lines: what was delegated, model, duration, outcome after your review, and what you changed on top. Do not commit unless the user asked.
