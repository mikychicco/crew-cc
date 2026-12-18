import { spawn } from "node:child_process";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { REVIEW_SCHEMA } from "./config.mjs";

const live = new Set();
let handlersInstalled = false;

/** Forward our own termination to every runner child so nothing is orphaned. */
function installSignalForwarding() {
  if (handlersInstalled) return;
  handlersInstalled = true;
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.on(sig, () => {
      for (const child of live) {
        try {
          child.kill("SIGTERM");
        } catch {
          // already gone
        }
      }
      setTimeout(() => process.exit(128 + 15), 3000).unref();
    });
  }
}

function tail(s, max = 20_000) {
  return s.length > max ? s.slice(-max) : s;
}

/**
 * Run the cursor-delegate relay (which wraps `cursor-agent -p`) and return its result.json.
 * inherit=true streams the relay's own output to our stdout/stderr (used by delegate).
 */
export function runRelay({ relayPath, briefPath, cd, model, readOnly, timeout, outDir, session, resumeLast, noForce, inherit = false }) {
  if (!relayPath || !existsSync(relayPath)) {
    return Promise.resolve({ exitCode: 127, result: null, error: `cursor-delegate relay not found at ${relayPath} (run /crew:setup)` });
  }
  mkdirSync(outDir, { recursive: true });
  const args = [relayPath, "--brief", briefPath, "--cd", cd, "--out-dir", outDir];
  if (model) args.push("--model", model);
  if (readOnly) args.push("--read-only");
  if (timeout) args.push("--timeout", timeout);
  if (session) args.push("--session", session);
  else if (resumeLast) args.push("--resume-last");
  if (noForce) args.push("--no-force");

  installSignalForwarding();
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, args, { stdio: inherit ? ["ignore", "inherit", "inherit"] : ["ignore", "pipe", "pipe"] });
    live.add(child);
    let stdout = "";
    let stderr = "";
    if (!inherit) {
      child.stdout.on("data", (d) => { stdout = tail(stdout + d); });
      child.stderr.on("data", (d) => { stderr = tail(stderr + d); });
    }
    child.on("error", (err) => {
      live.delete(child);
      resolvePromise({ exitCode: 1, result: null, error: err.message, stdout, stderr });
    });
    child.on("close", (code) => {
      live.delete(child);
      const resultPath = join(outDir, "result.json");
      let result = null;
      if (existsSync(resultPath)) {
        try {
          result = JSON.parse(readFileSync(resultPath, "utf8"));
        } catch {
          result = null;
        }
      }
      resolvePromise({ exitCode: code ?? 1, result, resultPath, stdout, stderr });
    });
  });
}

/** Read the designated provider key from the environment or a KEY=value file. */
export function readApiKey({ keyName, keyFile }) {
  const env = process.env[keyName]?.trim();
  if (env) return env;
  if (!keyFile || !existsSync(keyFile)) return null;
  for (const line of readFileSync(keyFile, "utf8").split("\n")) {
    const m = line.match(/^\s*(?:export\s+)?(\w+)\s*=\s*["']?([^"'\s]+)["']?\s*$/);
    if (m?.[1] === keyName) return m[2];
  }
  return null;
}

/**
 * One chat-completions call to an OpenAI-compatible API (OpenRouter by default).
 * Pure API reviewer: it only sees the prompt, it cannot read or touch the repo.
 */
export async function runChatCompletion({ baseUrl, apiKey, model, messages, timeoutMs, options, effort, pollStatus }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const root = baseUrl.replace(/\/$/, "");
    const headers = { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${apiKey}`, "X-Title": "crew-cc review" };
    const connection = { signal: controller.signal, redirect: "error", headers };
    let res = await fetch(`${root}/chat/completions`, {
      ...connection,
      method: "POST",
      body: JSON.stringify({ model, messages, ...options, reasoning_effort: effort, stream: false }),
    });
    if (pollStatus && res.status === 202) {
      const requestIdHeader = res.headers.get("nvcf-reqid");
      const pending = await res.json().catch(() => null);
      const requestId = requestIdHeader || pending?.requestId;
      if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(requestId)) {
        return { ok: false, status: 202, error: "NVIDIA returned a pending result without a valid request ID" };
      }
      const statusUrl = `${root}/status/${requestId}`;
      do {
        await delay(5000, undefined, { signal: controller.signal });
        res = await fetch(statusUrl, connection);
        if (res.status === 202) await res.body?.cancel();
      } while (res.status === 202);
    }
    const text = await res.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    if (!res.ok) {
      const message = body?.error?.message;
      const msg = (typeof message === "string" ? message : text.slice(0, 300)).replaceAll(apiKey, "[redacted]");
      return { ok: false, status: res.status, error: `HTTP ${res.status}: ${msg}` };
    }
    const content = body?.choices?.[0]?.message?.content;
    if (typeof content !== "string") return { ok: false, status: res.status, error: "response has no message content" };
    return { ok: true, content, usage: body.usage ?? null, resolvedModel: body.model || model };
  } catch (error) {
    return { ok: false, error: error.name === "AbortError" ? `timed out after ${Math.round(timeoutMs / 1000)}s` : error.message };
  } finally {
    clearTimeout(timer);
  }
}

export const CODEX_AUTH_CONFIG = ['-c', 'model_provider="openai"', '-c', 'forced_login_method="chatgpt"'];

function codexUsageLimit(message) {
  return /(?:^|\n)(?:ERROR:\s*)?You(?:['’]ve)? (?:hit|reached) your usage limit\b/i.test(message)
    || /\busage_limit_(?:reached|exceeded)\b/i.test(message);
}

export function codexEnv() {
  const env = { ...process.env };
  for (const key of ["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL", "CODEX_CHATGPT_BASE_URL"]) {
    delete env[key];
  }
  return env;
}

/** Run one fresh, read-only Codex review using the ChatGPT CLI login. */
export function runCodexReview({ cli, reviewer, prompt, outDir, timeoutMs, inspect }) {
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const lastMessage = join(outDir, "final.txt");
  const args = [
    "exec", "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral",
    "--ignore-user-config", "--ignore-rules", "--disable", "hooks", "--disable", "plugins",
    ...(inspect ? [] : ["--disable", "shell_tool", "--disable", "unified_exec"]),
    ...CODEX_AUTH_CONFIG,
    "-c", 'approval_policy="never"', "-c", 'web_search="disabled"',
    "-c", 'service_tier="default"', "-c", 'shell_environment_policy.inherit="none"',
    "--model", reviewer.model, "-c", `model_reasoning_effort="${reviewer.effort}"`,
    "--json", "--color", "never", "--output-schema", REVIEW_SCHEMA,
    "--output-last-message", lastMessage, "-",
  ];
  installSignalForwarding();
  return new Promise((resolvePromise) => {
    const child = spawn(cli, args, { cwd: outDir, env: codexEnv(), stdio: ["pipe", "pipe", "pipe"] });
    live.add(child);
    let stderr = "";
    let eventError = "";
    let quotaReached = false;
    let usage = null;
    let spawnError;
    let timedOut = false;
    let killTimer;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), 3000);
    }, timeoutMs);
    const events = createInterface({ input: child.stdout, crlfDelay: Infinity });
    events.on("line", (line) => {
      try {
        const event = JSON.parse(line);
        if (event.type === "turn.completed") usage = event.usage ?? null;
        if (event.type === "turn.failed" || event.type === "error") {
          eventError = event.error?.message ?? event.message ?? "";
          const code = event.error?.code ?? event.code;
          quotaReached ||= /^(?:usage_limit_reached|usage_limit_exceeded|usageLimitExceeded)$/.test(code)
            || codexUsageLimit(eventError);
        }
      } catch {
        // CLI startup diagnostics may appear alongside JSON events.
      }
    });
    child.stderr.on("data", (d) => { stderr = tail(stderr + d); });
    child.stdin.on("error", () => {});
    child.stdin.end(prompt);
    child.on("error", (error) => { spawnError = error; });
    child.on("close", (code) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      live.delete(child);
      const finalMessage = existsSync(lastMessage) ? readFileSync(lastMessage, "utf8") : "";
      resolvePromise({
        exitCode: timedOut ? 124 : spawnError?.code === "ENOENT" ? 127 : code ?? 1,
        finalMessage, usage, stderr, error: spawnError?.message || eventError,
        quotaReached: !timedOut && !spawnError && (quotaReached || codexUsageLimit(stderr)),
      });
    });
  });
}
