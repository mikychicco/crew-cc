---
description: Check the Codex CLI, ChatGPT sign-in and configured Crew reviewers. Optionally save reviewer settings.
argument-hint: '[--write-config]'
allowed-tools: Bash(node:*)
---

Run:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/setup.mjs" $ARGUMENTS
```

Show the result. If Codex is missing, install or update the Codex CLI or set `codexPath` to its absolute path. If ChatGPT sign-in is missing, the user runs `codex login` interactively and chooses ChatGPT. Setup checks whether NVIDIA and OpenRouter keys are available locally. A synthetic review can verify live model access for the selected provider.
