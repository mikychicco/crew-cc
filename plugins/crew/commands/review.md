---
description: Cross-model read-only review (ChatGPT via the Codex CLI) of the current change, or of a plan, against the user's ORIGINAL request. Catches omissions and bugs Claude misses in its own work. Claude then verifies every finding.
argument-hint: '[--tier normal|delicate|critical] [--plan <file>] [--base <ref>] [--files a,b] [--adversarial] [--inspect] [--deep] [--model <reviewer>] [--fallback <reviewer>] [--also <reviewer>] [--focus "<text>"]'
allowed-tools: Read, Glob, Grep, Write, Bash(node:*), Bash(git:*)
---

Run a crew cross-model review, then triage it yourself.

Raw arguments: `$ARGUMENTS`

## 1. Pick the tier and the waiting mode

The tier comes from the arguments or from the crew skill's policy:

| Tier | Default reviewer | Waiting mode |
|---|---|---|
| Plan, usual risk | GPT-6.3 Astra `medium` via `--plan` | Blocking before implementation |
| `normal` | GPT-6.3 Astra `high` | Background for routine implementation |
| `delicate` (CLI default for code) | GPT-6.3 Astra `xhigh` | Blocking, with local gates running concurrently |
| `critical` | GPT-6.3 Astra `max` | Blocking, one adversarial pass |

Pick the risk tier using the crew skill. For a high-risk plan pass `--plan <file>` with `--tier delicate` or `--tier critical`. Use `--inspect` when a routine review needs targeted repository evidence. For an explicit review request, wait for the results even on `normal`.

The default is one pass. For a requested second pass, use `--deep` or `--also <reviewer>`. With the defaults, `--deep` adds GPT-6.2 Sol at `max` to Astra on every tier. Let the tier select the model and effort unless the user requests an override or the quota policy applies.

### Route around the ChatGPT usage limit

Keep the chosen tier, target and focus. Honor any explicit provider choice or instruction to keep the review on Codex.

1. Establish that the code or plan **and the original user request** are eligible for NVIDIA's hosted trial. Use it for internal evaluation with public or synthetic inputs that contain no confidential or sensitive material, personal data or secrets. If eligibility is unknown or the target requires non-inline context, use Codex alone. [NVIDIA API Trial Terms](https://assets.ngc.nvidia.com/products/api-catalog/legal/NVIDIA%20API%20Trial%20Terms%20of%20Service.pdf)
2. For an eligible review known to be at the usage limit, at **10% remaining or less** in an applicable window, or unlikely to fit the balance shown, add `--model nvidia:moonshotai/kimi-k3.1-pro@high` and start on NVIDIA.
3. Otherwise, when launching an eligible review on Codex, add `--fallback nvidia:moonshotai/kimi-k3.1-pro@high` **before the first run**, including when the balance is unknown. If the primary Codex pass fails with a usage-limit error, even after it starts, Crew runs a fresh NVIDIA pass on the same inline snapshot. If the review had already failed without a fallback, rerun it once with `--model nvidia:moonshotai/kimi-k3.1-pro@high`.
4. Report the reviewer that completed the pass. If NVIDIA is unavailable, the snapshot is incomplete or repository checks remain, report that gap and continue local verification. A critical fallback is flagged for local checks.

For an explicitly selected OpenRouter reviewer, pass its model spec with `--model` or `--fallback`, according to the request. Use only inputs authorized for that provider.

## 2. Write the intent file (the reviewer's only view of what was asked)

Write it with the Write tool to `$HOME/.claude/crew/intents/intent-<YYYYMMDD-HHMMSS>.md` (absolute path):

```markdown
## Richiesta originale dell'utente (verbatim)
<the user's exact words, plus any later messages that changed or added requirements>

## Requisiti espliciti
- [ ] <one line per thing the user asked for>

## Requisiti impliciti / vincoli
- <e.g. existing callers keep working, tests for new behaviour, no API break, project conventions>

## Piano approvato
<absolute path of the plan file, or "nessuno">
```

Rules:
- Quote the user's request verbatim. Do not rewrite it as a description of what you built.
- Never describe what you did, why, or how well: no self-assessment.

## 3. Run it

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/review.mjs" --intent "<intent file>" --tier <tier>
```

Run it from the repository, or pass `--cd <repo>`. Add the selected provider flag and any requested options as separately quoted arguments.
- For a blocking review, start Bash with `run_in_background: true`, run relevant local gates while it works, and wait for the completion notification before closing or shipping. Review a stable snapshot and wait until after review to make further edits.
- The configured `reviewTimeout` is the upper bound. If a review reaches it, narrow the review scope before retrying.
- For a proactive `normal` implementation review, start Bash with `run_in_background: true` and give the user your answer. Say “Review Crew in corso. Ti aggiorno appena arriva.” Triage and post a short follow-up when it finishes. If the user moved on, ask before fixing anything.
- Target: by default the uncommitted changes, or the last commit when the tree is clean. `--base main` reviews a whole branch, and `--files a,b` works outside git.
- Exit codes: 0 review produced · 2 bad target/args · 3 every reviewer failed · 4 review produced but the working tree CHANGED.
- Exit 3: report the failure and any locally verified gates. Use `/crew:setup` for CLI or login failures. If a critical pass fails or is skipped, make the incomplete coverage explicit before a ship decision. On a usage-limit failure without a selected fallback, surface it and continue local verification.
- Exit 4: stop. Show `git status --short` and tell the user before touching anything.

## 4. Triage: never trust the findings blindly

For every finding, and every requirement marked `missing`, `partial` or `unclear`:
1. Open the cited code and check the claim yourself.
2. For an unclear requirement, look for the specific evidence the reviewer lacked. If it remains unavailable, keep the uncertainty visible.
3. Label it **CONFIRMED**, **REJECTED** (with a one-line reason) or **UNCERTAIN**.

Show one compact table: `# | verdict | severity | issue | location | action`, with missing requirements first.

Act:
- Fix CONFIRMED critical/high findings and CONFIRMED missing/partial requirements, unless the user asked for review only. In background mode, ask before fixing if the user has moved on.
- List CONFIRMED medium/low findings and let the user choose.
- Never apply an unverified finding. After fixes, you may re-run once with `--focus "<what you fixed>"`. Two rounds at most.

## 5. Log the triage (calibration)

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/triage.mjs" --run <runId from the report header> --outcomes '{"<reviewer id>":{"confirmed":N,"rejected":N,"uncertain":N}}'
```

Include one entry per reviewer that produced a usable result. Count findings plus non-met requirements. When two reviewers reported the same finding, count it for both. This feeds the calibration table in `/crew:stats`.
