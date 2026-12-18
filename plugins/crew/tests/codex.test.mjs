import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const script = (name) => fileURLToPath(new URL(`../scripts/${name}.mjs`, import.meta.url));

test("Codex tiers, usage and incomplete critical coverage through the review command", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "crew-codex-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = join(dir, "codex");
  const config = join(dir, "config.json");
  const intent = join(dir, "intent.md");
  const plan = join(dir, "plan.md");
  const data = join(dir, "data");
  const file = join(dir, "main.js");
  const mock = join(dir, "mock-fetch.mjs");
  const requests = join(dir, "requests.jsonl");
  writeFileSync(config, JSON.stringify({ codexPath: cli }));
  writeFileSync(intent, "Return the original value.");
  writeFileSync(plan, "Avoid changing the return value.");
  writeFileSync(file, "export const value = 42;\n");
  writeFileSync(cli, `#!${process.execPath}
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const value = (flag) => args[args.indexOf(flag) + 1];
const model = value("--model");
const effort = args.find((item) => item.startsWith("model_reasoning_effort="));
if (process.env.FAKE_FAIL_MODEL === model) {
  if (process.env.FAKE_MID_REVIEW === "yes") {
    assert.match(fs.readFileSync(0, "utf8"), /export const value/);
    console.log(JSON.stringify({ type: "turn.started" }));
    console.log(JSON.stringify({ type: "item.completed", item: { id: "partial", type: "agent_message", text: "Partial Codex analysis marker" } }));
  }
  console.log(JSON.stringify({ type: "turn.failed", error: { message: process.env.FAKE_ERROR } }));
  process.exit(1);
}
assert.equal(args[0], "exec");
assert.equal(value("--sandbox"), "read-only");
assert.ok(args.includes('forced_login_method="chatgpt"'));
assert.ok(args.includes('model_provider="openai"'));
assert.ok(args.includes('service_tier="default"'));
assert.ok(args.includes("--ignore-user-config"));
assert.ok(args.includes("--ephemeral"));
assert.equal(args.includes("shell_tool"), process.env.FAKE_CONTEXT_MODE === "snapshot");
assert.equal(args.includes("unified_exec"), process.env.FAKE_CONTEXT_MODE === "snapshot");
assert.equal(process.env.OPENAI_API_KEY, undefined);
assert.equal(process.env.CODEX_API_KEY, undefined);
assert.equal(process.env.OPENAI_BASE_URL, undefined);
assert.ok(fs.existsSync(value("--output-schema")));
assert.equal(fs.realpathSync(process.cwd()), fs.realpathSync(path.dirname(value("--output-last-message"))));
const prompt = fs.readFileSync(0, "utf8");
assert.match(prompt, /Return the original value/);
assert.match(prompt, new RegExp(process.env.FAKE_EXPECT_PROMPT));
fs.writeFileSync(value("--output-last-message"), JSON.stringify({
  verdict: "approve", summary: model + " " + effort, requirements_coverage: [], findings: [], next_steps: []
}));
console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 12, reasoning_output_tokens: 5 } }));
`);
  chmodSync(cli, 0o700);
  writeFileSync(mock, `
import { appendFileSync } from "node:fs";
globalThis.fetch = async (url, request) => {
  let model = "moonshotai/kimi-k3.1-pro";
  const record = { url, auth: request.headers.Authorization };
  if (request.method === "POST") {
    const body = JSON.parse(request.body);
    if (body.stream !== false || request.headers.Accept !== "application/json") throw new Error("expected non-streaming JSON");
    if (body.messages[0].content.includes("Partial Codex analysis marker")) throw new Error("fallback must use only the review snapshot");
    model = body.model;
    Object.assign(record, { model, reasoning_effort: body.reasoning_effort, snapshot: body.messages[0].content.includes("export const value") });
  }
  appendFileSync(process.env.FAKE_REQUESTS, JSON.stringify(record) + "\\n");
  if (request.method === "POST" && process.env.FAKE_PENDING === "yes") {
    return new Response("{}", { status: 202, headers: { "NVCF-REQID": "636f2a13-effc-4e16-904f-e0671bd5d4fb" } });
  }
  return new Response(JSON.stringify({
    model, choices: [{ message: { content: JSON.stringify({
      verdict: "approve", summary: "Snapshot reviewed", requirements_coverage: [], findings: [], next_steps: []
    }) } }]
  }));
};
`);

  const run = (args, prompt, contextMode, { failed = "", error = "simulated service failure", code = 0, pending = "", midReview = "" } = {}) => {
    const result = spawnSync(process.execPath, [script("review"), "--intent", intent, "--cd", dir, "--json", ...args], {
      encoding: "utf8",
      env: {
        ...process.env, CREW_CONFIG: config, CREW_DATA_DIR: data, FAKE_FAIL_MODEL: failed, FAKE_ERROR: error, FAKE_EXPECT_PROMPT: prompt, FAKE_CONTEXT_MODE: contextMode,
        NODE_OPTIONS: `--import=${pathToFileURL(mock).href}`, FAKE_REQUESTS: requests, FAKE_PENDING: pending, FAKE_MID_REVIEW: midReview,
        OPENAI_API_KEY: "unused-model-key", CODEX_API_KEY: "unused-codex-key", OPENAI_BASE_URL: "https://example.invalid",
        NVIDIA_API_KEY: "fixture-nvidia", OPENROUTER_API_KEY: "fixture-openrouter",
      },
    });
    assert.equal(result.status, code, result.stderr);
    return code === 0 ? JSON.parse(result.stdout) : result.stderr;
  };
  const medium = "codex:gpt-6.3-astra@medium";
  const high = "codex:gpt-6.3-astra@high";
  const xhigh = "codex:gpt-6.3-astra@xhigh";
  const max = "codex:gpt-6.3-astra@max";
  const sol = "codex:gpt-6.2-sol@max";
  const explicit = "codex:gpt-6.2-sol@high";
  const expected = [
    [["--plan", plan], "Avoid changing the return value", "snapshot", [medium]],
    [["--plan", plan, "--tier", "critical"], "Avoid changing the return value", "repository", [max]],
    [["--files", file, "--tier", "normal"], "export const value", "snapshot", [high]],
    [["--files", file, "--tier", "normal", "--inspect"], "export const value", "repository", [high]],
    [["--files", file], "export const value", "repository", [xhigh]],
    [["--files", file, "--tier", "delicate"], "export const value", "repository", [xhigh]],
    [["--plan", plan, "--tier", "delicate"], "Avoid changing the return value", "repository", [xhigh]],
    [["--files", file, "--tier", "critical"], "break confidence", "repository", [max]],
    [["--files", file, "--tier", "critical", "--model", explicit], "break confidence", "repository", [explicit]],
    [["--files", file, "--tier", "normal", "--deep"], "export const value", "snapshot", [high, sol]],
    [["--files", file, "--tier", "critical", "--deep"], "break confidence", "repository", [max, sol]],
    [["--files", file, "--model", explicit, "--deep"], "export const value", "repository", [explicit, max]],
    [["--files", file, "--model", "codex"], "export const value", "repository", [medium]],
    [["--files", file, "--model", "codex:gpt-6.3-astra", "--also", max], "export const value", "repository", [medium, max]],
  ];
  for (const [args, prompt, contextMode, reviewers] of expected) {
    const result = run(args, prompt, contextMode);
    assert.deepEqual(result.meta.reviewers, reviewers);
    assert.equal(result.verdict, "approve");
    const { results } = JSON.parse(readFileSync(result.meta.runPath, "utf8"));
    for (const review of results) {
      assert.equal(review.review.summary, `${review.model} model_reasoning_effort="${review.effort}"`);
      assert.equal(review.contextMode, contextMode);
    }
  }

  const partial = run(["--files", file, "--tier", "critical", "--deep"], "break confidence", "repository", { failed: "gpt-6.3-astra" });
  assert.equal(partial.verdict, "needs-attention");
  assert.match(partial.meta.failures[0].error, /simulated service failure/);
  const stats = JSON.parse(execFileSync(process.execPath, [script("stats"), "--json"], { env: { ...process.env, CREW_DATA_DIR: data } }));
  assert.ok(stats.usage.some((row) => row.kind === "plan-review" && row.model === "gpt-6.3-astra@medium" && row.tokens === 112));

  writeFileSync(config, JSON.stringify({ codexPath: cli, maxUntrackedFileKB: 0, deepModel: null }));
  const omitted = run(["--files", file, "--tier", "normal"], "too large to inline", "repository");
  assert.equal(omitted.verdict, "approve");
  const single = run(["--files", file, "--tier", "critical"], "break confidence", "repository");
  assert.deepEqual(single.meta.reviewers, [max]);

  writeFileSync(config, JSON.stringify({ codexPath: cli }));
  const nvidia = "nvidia:moonshotai/kimi-k3.1-pro@high";
  const fallbackArgs = ["--files", file, "--tier", "critical", "--fallback", nvidia];
  const usageLimit = { failed: "gpt-6.3-astra", error: "You’ve hit your usage limit. Try again later." };
  assert.equal(run(fallbackArgs, "break confidence", "repository").meta.fallback, undefined);
  assert.match(run(fallbackArgs, "break confidence", "repository", { failed: "gpt-6.3-astra", code: 3 }), /simulated service failure/);
  assert.match(run(["--files", file, "--tier", "critical"], "break confidence", "repository", { ...usageLimit, code: 3 }), /hit your usage limit/);
  const fallback = run(fallbackArgs, "break confidence", "repository", { ...usageLimit, midReview: "yes" });
  assert.deepEqual(fallback.meta.fallback, {
    from: max, to: nvidia, reason: "usage_limit", status: "completed", contextMode: "snapshot"
  });
  assert.equal(fallback.verdict, "needs-attention");

  const openrouter = "openrouter:z-ai/glm-5.3-flash";
  const direct = run(["--files", file, "--model", openrouter], "", "");
  assert.deepEqual(direct.meta.reviewers, [openrouter]);
  const directNvidia = run(["--files", file, "--model", nvidia], "", "", { pending: "yes" });
  assert.deepEqual(directNvidia.meta.reviewers, [nvidia]);
  const fallbackOpenRouter = run(["--files", file, "--tier", "critical", "--fallback", openrouter], "break confidence", "repository", usageLimit);
  assert.equal(fallbackOpenRouter.meta.fallback.to, openrouter);
  writeFileSync(config, JSON.stringify({ codexPath: cli, maxUntrackedFileKB: 0 }));
  assert.match(run(fallbackArgs, "break confidence", "repository", { ...usageLimit, code: 3 }), /target files were omitted/);
  const calls = readFileSync(requests, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const nvidiaCall = { url: "https://integrate.api.nvidia.com/v1/chat/completions", auth: "Bearer fixture-nvidia", model: "moonshotai/kimi-k3.1-pro", reasoning_effort: "high", snapshot: true };
  const openrouterCall = { url: "https://openrouter.ai/api/v1/chat/completions", auth: "Bearer fixture-openrouter", model: "z-ai/glm-5.3-flash", snapshot: true };
  const poll = { url: "https://integrate.api.nvidia.com/v1/status/636f2a13-effc-4e16-904f-e0671bd5d4fb", auth: "Bearer fixture-nvidia" };
  assert.deepEqual(calls, [nvidiaCall, openrouterCall, nvidiaCall, poll, openrouterCall]);
});
