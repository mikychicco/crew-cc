#!/usr/bin/env node
import { existsSync, mkdirSync, writeFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { apiProvider, loadConfig, parseReviewer, readUserConfig, userConfigPath } from "./lib/config.mjs";
import { runCli, loggedIn } from "./lib/cursor.mjs";
import { CODEX_AUTH_CONFIG, codexEnv, readApiKey } from "./lib/runners.mjs";

const writeConfig = process.argv.includes("--write-config");
const lines = [];
let blocking = 0;
const ok = (message) => lines.push(`✅ ${message}`);
const warn = (message) => lines.push(`⚠️  ${message}`);
const bad = (message) => { blocking += 1; lines.push(`❌ ${message}`); };

try {
  const cfg = loadConfig();
  const labels = ["planReviewModel", "backgroundReviewModel", "reviewModel", "criticalReviewModel", "deepModel", "deepAlternateModel"];
  const active = labels.filter((key) => !key.startsWith("deep") || (cfg.deepModel && cfg[key])).map((key) => [key, parseReviewer(cfg[key])]);
  ok(`Node ${process.versions.node}; config ${existsSync(userConfigPath()) ? userConfigPath() : "(plugin defaults)"}`);
  for (const [label, reviewer] of active) ok(`${label} = ${reviewer.id}`);
  if (!cfg.deepModel) warn("deepModel is empty; configure a second reviewer to use --deep.");

  if (cfg.codexReviewer || active.some(([, reviewer]) => reviewer.kind === "codex")) {
    const env = codexEnv();
    const version = runCli(cfg.codexPath, ["--version"], 10_000, env);
    if (!version.ok) {
      bad(`Codex CLI not available at ${cfg.codexPath}. Install/update the Codex CLI or set codexPath.`);
    } else {
      ok(version.stdout.trim());
      const status = runCli(cfg.codexPath, [...CODEX_AUTH_CONFIG, "login", "status"], 15_000, env);
      if (status.ok && /logged in using ChatGPT/i.test(`${status.stdout}\n${status.stderr}`)) {
        ok("Codex is signed in via ChatGPT. Model access and allowance are checked by the service during a review.");
      } else {
        bad("Codex needs a ChatGPT sign-in. Run `codex login` from your terminal and choose ChatGPT.");
      }
    }
  }

  if (active.some(([, reviewer]) => reviewer.kind === "cursor")) {
    const cursor = runCli("cursor-agent", ["status"], 15_000);
    if (cursor.ok && loggedIn(`${cursor.stdout}\n${cursor.stderr}`) && existsSync(cfg.relayPath)) ok("Cursor reviewer prerequisites are present.");
    else bad("A configured review uses Cursor. Verify the Cursor CLI login, model entitlement and cursor-delegate relay.");
  } else {
    lines.push("ℹ️  Cursor is only needed for explicit Cursor reviews or /crew:delegate.");
  }

  for (const kind of ["openrouter", "nvidia"]) {
    const provider = apiProvider(kind, cfg);
    if (readApiKey(provider)) ok(`${provider.name} key found. API requests happen only when the reviewer is selected.`);
    else if (active.some(([, reviewer]) => reviewer.kind === kind)) bad(`A configured reviewer needs ${provider.keyName} or ${provider.keyFile}.`);
    else lines.push(`ℹ️  Optional ${provider.name} reviewer requires ${provider.keyName} or ${provider.keyFile}.`);
  }

  if (writeConfig && !blocking) {
    const path = userConfigPath();
    const user = readUserConfig();
    const overrides = Object.fromEntries(labels.map((key) => [key, cfg[key]]));
    const temp = `${path}.${process.pid}.tmp`;
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(temp, `${JSON.stringify({ ...overrides, ...user }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    renameSync(temp, path);
    ok(`Saved reviewer settings in ${path}.`);
  } else if (writeConfig) {
    warn("Existing settings kept because a configured reviewer failed its setup check.");
  }
} catch (error) {
  bad(error.message);
}

process.stdout.write(`${lines.join("\n")}\n`);
process.exitCode = blocking ? 1 : 0;
