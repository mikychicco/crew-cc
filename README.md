# crew-cc

[![CI](https://github.com/mikychicco/crew-cc/actions/workflows/ci.yml/badge.svg)](https://github.com/mikychicco/crew-cc/actions/workflows/ci.yml)
![Claude Code plugin](https://img.shields.io/badge/Claude_Code-plugin-D97757)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

Crew is a Claude Code plugin for independent, read-only reviews of code changes and implementation plans. It uses the Codex CLI signed in with ChatGPT. Claude sends the original user request, verifies each finding against the code, and records the outcome.

| Review | Default | Waiting mode |
|---|---|---|
| Plan | GPT-6.3 Astra `medium` | Blocking before implementation |
| `normal` | GPT-6.3 Astra `high` | Background for routine implementation |
| `delicate` | GPT-6.3 Astra `xhigh` | Blocking |
| `critical` | GPT-6.3 Astra `max` | One adversarial, blocking pass |

Crew starts ephemeral Codex sessions at Standard speed, requests schema-constrained output, and uses the CLI's read-only sandbox. For git repositories it also compares working-tree fingerprints before and after the review. Fully inlined plans and normal reviews use the supplied snapshot with shell tools off. Pass `--inspect` for targeted file reads at the same model and effort. Delicate and critical reviews have read-only repository access. The report identifies failed passes. If any requested pass on a critical review fails, a partial result carries a needs-attention verdict.

## Install

Install Node and Codex CLI 0.177.1 or later, then sign in with `codex login` using ChatGPT. In Claude Code:

```
/plugin marketplace add mikychicco/crew-cc
/plugin install crew@crew-cc
/reload-plugins
/crew:setup
```

To work on the plugin itself, add your local clone instead: `/plugin marketplace add /path/to/crew-cc`.

`/crew:review` accepts a plan, specific files, a base ref, or defaults to uncommitted changes. A clean git tree falls back to the last commit. `/crew:stats` reports local runs, tokens and verified findings by reviewer and tier. Use ChatGPT Settings → Usage for the allowance and credit balance.

## Configure

`~/.config/crew/config.json` overrides [the plugin defaults](plugins/crew/config.default.json). The reviewer keys are `planReviewModel`, `backgroundReviewModel`, `reviewModel`, `criticalReviewModel`, and `deepModel` (the additional pass when explicitly requested with `--deep`). When the deep and critical candidates both match the primary model, `deepAlternateModel` supplies the second opinion. Set `codexPath` when Codex isn't on Claude's PATH. `reviewTimeout` bounds each Codex pass.

Crew uses one pass by default. For a second model, `--deep` adds GPT-6.2 Sol `max` to Astra, or Astra `max` to a different primary. Use `--also <reviewer>` to select a specific additional reviewer, including the same model at another effort. The `codex` shorthand and `codex:gpt-6.3-astra` without an effort select Astra `medium`. Omit `--model` to follow the tier.

The Pro subscription gives Crew more room for reasoning. These are local choices for bounded reviews. Higher effort can take longer and use more allowance. Crew uses [fixed reasoning effort](https://developers.openai.com/api/docs/guides/reasoning) and keeps Standard speed. [Codex Ultra and Persistent modes](https://learn.chatgpt.com/docs/models) change how the task runs. Neither is a tier default. See the [Astra migration and prompting guide](https://developers.openai.com/api/docs/guides/latest-model?model=gpt-6.3-astra#prompting-best-practices) for the guidance behind the evidence checks.

### Alternate providers

- **When the ChatGPT balance is low**, use `--model nvidia:moonshotai/kimi-k3.1-pro@high` or `--model openrouter:z-ai/glm-5.3-flash` to start directly with the selected provider.
- **When you want Codex first**, use `--fallback nvidia:moonshotai/kimi-k3.1-pro@high` or `--fallback openrouter:z-ai/glm-5.3-flash`. Crew calls the selected API if the primary Codex review fails with a usage-limit error, even after the review starts. The Claude skill adds the NVIDIA flag automatically for eligible reviews.
- API reviewers see the complete inline snapshot only. Crew skips the API call if part of the target was left out. A critical fallback is flagged for Claude to complete any repository checks locally.
- Set `NVIDIA_API_KEY` or `OPENROUTER_API_KEY` in the environment or the corresponding provider's configured key file. `/crew:setup` checks key presence locally. Use NVIDIA's hosted trial for public or synthetic inputs during evaluation. Use OpenRouter when its routing and data policy are suitable for the target.

Codex authenticates via ChatGPT. Cursor needs its own CLI login and the [cursor-delegate](https://github.com/amElnagdy/delegate-skills) relay. `/crew:delegate` is available for explicitly requested Cursor delegation.

## Test and update

```bash
node --test 'plugins/crew/tests/*.test.mjs'
```

Tests use fake model providers, including a local HTTP server. Claude runs an installed copy under `~/.claude/plugins/cache/crew-cc/crew/<version>/`. Bump both manifests, then run:

```bash
claude plugin marketplace update crew-cc
claude plugin update crew@crew-cc
```

Reload plugins in running Claude sessions. Crew stores local review prompts, raw results, and usage in `~/.claude/crew/`.
