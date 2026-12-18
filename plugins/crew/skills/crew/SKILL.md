---
name: crew
description: Use for independent read-only review of Claude Code changes and implementation plans through Codex on ChatGPT. Use proactively when code changes carry material risk from interacting requirements, sensitive behavior, missing verification, repeated attempts, or unconfirmed assumptions. Also use when the user requests a review, second opinion, or "fai rivedere". Use the Cursor delegate command when the user explicitly selects Cursor for delegation.
---

# Crew reviews

Review the change against the user's original request. Claude verifies the review findings against the actual code and makes the final judgment. Follow [the review command](../../commands/review.md) for intent, execution, triage, and logging.

## When to review

Run Crew when at least one of these applies:

- Interacting requirements leave material risk that the implementation dropped a behavior or broke a caller.
- The change touches permissions, money, important data, migrations, concurrency, untrusted input, a public contract, or production configuration.
- No executed test or deterministic gate covers a material changed behavior.
- Several attempts, workarounds, or unconfirmed assumptions leave meaningful uncertainty.

Use impact and uncertainty to pick the tier. A one-line change can be critical. Consider what the gates already proved. After a plan review, use the implementation risk and executed gates to decide if code needs a separate pass. Skip verified mechanical changes, docs or copy alone, throwaway scripts, or reviews the user asks to skip. Honor an explicit request for a review on any scope.

## Pick the review

| Stage | When | Default | Waiting mode |
|---|---|---|---|
| Plan | A complex plan, interacting requirements, or a requested plan review before editing | GPT-6.3 Astra `medium` | Blocking |
| `normal` | Bounded, reversible code work where omission, weak verification, or uncertainty calls for another pass | GPT-6.3 Astra `high` | Background for proactive reviews, blocking for explicit requests |
| `delicate` | Sensitive behavior or a plausible costly regression with a clear recovery path | GPT-6.3 Astra `xhigh` | Blocking |
| `critical` | Possible irreversible production impact, broken isolation boundaries, or a user-requested critical review | GPT-6.3 Astra `max` on one adversarial pass | Blocking |

Use `--plan <file>` with a higher tier when a plan commits to a high-impact decision. Plans and normal reviews use an inline snapshot with shell tools off when the input fits. Use `--inspect` for targeted file reads at the same effort when a material fact crosses files. Delicate and critical passes can inspect the repository.

Use the configured tier without a model flag unless the user selects a reviewer or the quota policy applies. Critical reviews challenge failure and recovery assumptions with the adversarial prompt. Keep one pass by default. When the user requests a second opinion, `--deep` adds GPT-6.2 Sol at `max` to Astra. Use `--also` for a specific additional reviewer.

Keep the user's request verbatim in the intent file, with a checklist. Count material findings and non-met requirements as CONFIRMED, REJECTED, or UNCERTAIN. Fix confirmed high-severity issues and missing requirements within the user's authorized scope, with at most one follow-up review. Always log verified outcomes with `triage.mjs`. For reviewer failures or partial critical coverage, report the gap alongside your local verification.

## Switch providers at the ChatGPT usage limit

Use the [NVIDIA routing instructions](../../commands/review.md#route-around-the-chatgpt-usage-limit) on every review you launch. When the target and intent are eligible for the NVIDIA hosted trial, add the NVIDIA fallback before starting Codex so Crew can switch if the review hits its limit after starting. When the balance is already low or exhausted, start on NVIDIA directly.

## Account and delegation

- The default reviewers use the ChatGPT sign-in in Codex at Standard speed. Use the resulting token counts to compare review configurations and the ChatGPT usage dashboard for allowance.
- `--also` can add a reviewer when the user wants an additional opinion. Use code and intent you are authorized to send to the selected workspace or provider.
- [The delegate command](../../commands/delegate.md) still works for users with Cursor model access. Use Tandem or local execution for ordinary mechanical tasks.
