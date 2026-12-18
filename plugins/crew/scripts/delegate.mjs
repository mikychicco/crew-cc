#!/usr/bin/env node
/**
 * crew delegate: hand a written brief to cursor-agent through the cursor-delegate
 * relay, using crew's default model (Grok 4.7), and log the run for /crew:stats.
 *
 *   node delegate.mjs --brief <file> [--cd <dir>] [--model <m>] [--read-only]
 *                     [--timeout 45m] [--session <id> | --resume-last] [--no-force]
 *
 * The relay never commits. Exit code mirrors the relay's.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadConfig, dataDir, timestamp } from "./lib/config.mjs";
import { runRelay } from "./lib/runners.mjs";
import { appendUsage } from "./lib/usage.mjs";

function fail(message, code = 2) {
  process.stderr.write(`crew delegate: ${message}\n`);
  process.exit(code);
}

const opts = { brief: null, cd: process.cwd(), model: null, readOnly: false, timeout: null, session: null, resumeLast: false, noForce: false };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];
  const next = () => {
    const v = argv[i + 1];
    if (v === undefined) fail(`${arg} requires a value`);
    i += 1;
    return v;
  };
  switch (arg) {
    case "--brief": opts.brief = resolve(next()); break;
    case "--cd": opts.cd = resolve(next()); break;
    case "--model": opts.model = next(); break;
    case "--read-only": opts.readOnly = true; break;
    case "--timeout": opts.timeout = next(); break;
    case "--session": opts.session = next(); break;
    case "--resume-last": opts.resumeLast = true; break;
    case "--no-force": opts.noForce = true; break;
    case "-h":
    case "--help":
      process.stdout.write(readFileSync(new URL(import.meta.url), "utf8").match(/\/\*\*([\s\S]*?)\*\//)[1].replace(/^\s*\* ?/gm, "").trim() + "\n");
      process.exit(0);
      break;
    default:
      fail(`unknown option: ${arg}`);
  }
}
if (!opts.brief) fail("--brief <file> is required");
if (!existsSync(opts.brief)) fail(`brief not found: ${opts.brief}`);

const cfg = loadConfig();
const model = opts.model || cfg.delegateModel;
const kind = opts.readOnly ? "explore" : "delegate";
const outDir = join(dataDir(), "runs", `${timestamp()}-${process.pid}-${kind}`);
const t0 = Date.now();

const run = await runRelay({
  relayPath: cfg.relayPath,
  briefPath: opts.brief,
  cd: opts.cd,
  model,
  readOnly: opts.readOnly,
  timeout: opts.timeout || cfg.delegateTimeout,
  outDir,
  session: opts.session,
  resumeLast: opts.resumeLast,
  noForce: opts.noForce,
  inherit: true,
});

appendUsage({
  kind,
  model: run.result?.resolvedModel || model,
  repo: opts.cd,
  durationMs: Date.now() - t0,
  status: run.result?.status ?? "failed",
  touched: Array.isArray(run.result?.touchedFiles) ? run.result.touchedFiles.length : null,
  sessionId: run.result?.sessionId ?? null,
  usage: run.result?.usage ?? null,
});

if (!run.result && run.error) process.stderr.write(`crew delegate: ${run.error}\n`);
process.exit(run.exitCode);
