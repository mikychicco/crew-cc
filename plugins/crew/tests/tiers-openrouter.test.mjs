import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const FAKE_RELAY = join(HERE, "fixtures", "fake-relay.mjs");

const REVIEW = {
  verdict: "needs-attention",
  summary: "GLM: manca il telefono.",
  requirements_coverage: [{ requirement: "Validate phone", status: "missing", evidence: "not found" }],
  findings: [{ severity: "high", category: "bug", title: "Off-by-one in length check", body: "< vs <=", file: "src/validate.js", line_start: 5, line_end: 5, confidence: 0.7, recommendation: "Use <=." }],
  next_steps: [],
};

function setup(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "crew-tier-"));
  const repo = join(dir, "repo");
  mkdirSync(join(repo, "src"), { recursive: true });
  const g = (...args) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
  g("init", "-q");
  g("config", "user.email", "t@t");
  g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "src/validate.js"), "export const x = 1;\n");
  g("add", ".");
  g("commit", "-q", "-m", "init");
  writeFileSync(join(repo, "src/validate.js"), "export const x = 2;\n");
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ relayPath: FAKE_RELAY, reviewModel: "grok-fast", backgroundReviewModel: "grok-bg", deepModel: null, openrouterKeyFile: join(dir, "none.env"), ...overrides }));
  const intent = join(dir, "intent.md");
  writeFileSync(intent, "Valida email e telefono.");
  return { dir, repo, config, data: join(dir, "data"), intent };
}

/** async spawn: the fake HTTP server lives in this process, so we must not block the event loop */
function run(script, args, env, cwd) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(SCRIPTS, script), ...args], { cwd, env: { ...process.env, OPENROUTER_API_KEY: "", ...env } });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

function usage(data) {
  const p = join(data, "usage.jsonl");
  return existsSync(p) ? readFileSync(p, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
}

async function fakeOpenRouter(handler) {
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on("end", () => {
      const parsed = body ? JSON.parse(body) : null;
      seen.push({ url: req.url, auth: req.headers.authorization, body: parsed });
      const { status = 200, json } = handler(parsed, seen.length);
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(json));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}/api/v1`, seen, close: () => new Promise((r) => server.close(r)) };
}

const completion = (content) => ({ model: "z-ai/glm-5.3-flash", choices: [{ message: { role: "assistant", content } }], usage: { prompt_tokens: 50, completion_tokens: 10 } });

test("tier normal uses backgroundReviewModel; default tier uses reviewModel", async () => {
  const s = setup();
  const env = { CREW_CONFIG: s.config, CREW_DATA_DIR: s.data, FAKE_RELAY_MODE: "valid" };
  const normal = await run("review.mjs", ["--intent", s.intent, "--tier", "normal"], env, s.repo);
  assert.equal(normal.code, 0, normal.err);
  assert.match(normal.out, /cursor:grok-bg · tier: normal/);
  const def = await run("review.mjs", ["--intent", s.intent], env, s.repo);
  assert.match(def.out, /cursor:grok-fast · tier: delicate/);
  assert.equal((await run("review.mjs", ["--intent", s.intent, "--tier", "huge"], env, s.repo)).code, 2);
});

test("critical --deep merges explicit OpenRouter and Cursor passes using the adversarial prompt", async () => {
  const or = await fakeOpenRouter(() => ({ json: completion("Ecco:\n```json\n" + JSON.stringify(REVIEW) + "\n```") }));
  try {
    const s = setup({ deepModel: "openrouter:z-ai/glm-5.3-flash", openrouterBaseUrl: or.url });
    const r = await run("review.mjs", ["--intent", s.intent, "--tier", "critical", "--deep"], { CREW_CONFIG: s.config, CREW_DATA_DIR: s.data, FAKE_RELAY_MODE: "valid", OPENROUTER_API_KEY: "test-key" }, s.repo);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /cursor:grok-fast, openrouter:z-ai\/glm-5\.3-flash/);
    assert.match(r.out, /mode: adversarial/);
    assert.match(r.out, /reported by 2 reviewers/);
    assert.equal(or.seen.length, 1);
    assert.equal(or.seen[0].auth, "Bearer test-key");
    assert.equal(or.seen[0].body.model, "z-ai/glm-5.3-flash");
    assert.match(or.seen[0].body.messages[0].content, /break confidence in the change/, "adversarial prompt sent to the API reviewer");
    const u = usage(s.data).find((e) => e.reviewer === "openrouter:z-ai/glm-5.3-flash");
    assert.equal(u.status, "completed");
    assert.equal(u.usage.prompt_tokens, 50);
    assert.equal(u.tier, "critical");
  } finally {
    await or.close();
  }
});

test("OpenRouter: invalid first answer is repaired with a follow-up turn", async () => {
  const or = await fakeOpenRouter((body, n) => ({ json: completion(n === 1 ? "Sembra tutto ok." : JSON.stringify(REVIEW)) }));
  try {
    const s = setup({ openrouterBaseUrl: or.url });
    const r = await run("review.mjs", ["--intent", s.intent, "--model", "openrouter:z-ai/glm-5.3-flash"], { CREW_CONFIG: s.config, CREW_DATA_DIR: s.data, OPENROUTER_API_KEY: "test-key" }, s.repo);
    assert.equal(r.code, 0, r.err);
    assert.equal(or.seen.length, 2);
    assert.equal(or.seen[1].body.messages.length, 3);
    assert.equal(or.seen[1].body.messages[1].role, "assistant");
  } finally {
    await or.close();
  }
});

test("OpenRouter: HTTP error and missing key fail cleanly (exit 3)", async () => {
  const or = await fakeOpenRouter(() => ({ status: 401, json: { error: { message: "No auth credentials found" } } }));
  try {
    const s = setup({ openrouterBaseUrl: or.url });
    const env = { CREW_CONFIG: s.config, CREW_DATA_DIR: s.data };
    const bad = await run("review.mjs", ["--intent", s.intent, "--model", "openrouter:z-ai/glm-5.3-flash"], { ...env, OPENROUTER_API_KEY: "wrong" }, s.repo);
    assert.equal(bad.code, 3);
    assert.match(bad.err, /HTTP 401: No auth credentials found/);
    const nokey = await run("review.mjs", ["--intent", s.intent, "--model", "openrouter:z-ai/glm-5.3-flash"], env, s.repo);
    assert.equal(nokey.code, 3);
    assert.match(nokey.err, /no OpenRouter key/);
  } finally {
    await or.close();
  }
});

test("OpenRouter key is read from the key file when the env var is empty", async () => {
  const or = await fakeOpenRouter(() => ({ json: completion(JSON.stringify(REVIEW)) }));
  try {
    const s = setup({ openrouterBaseUrl: or.url });
    writeFileSync(join(s.dir, "none.env"), "# comment\nexport OPENROUTER_API_KEY='file-key'\n");
    const r = await run("review.mjs", ["--intent", s.intent, "--model", "openrouter:z-ai/glm-5.3-flash"], { CREW_CONFIG: s.config, CREW_DATA_DIR: s.data }, s.repo);
    assert.equal(r.code, 0, r.err);
    assert.equal(or.seen[0].auth, "Bearer file-key");
  } finally {
    await or.close();
  }
});

test("API reviewer is skipped (not blind) when the change is too large to inline", async () => {
  const s = setup({ maxContextKB: 0, deepModel: "openrouter:z-ai/glm-5.3-flash" });
  const r = await run("review.mjs", ["--intent", s.intent, "--deep"], { CREW_CONFIG: s.config, CREW_DATA_DIR: s.data, FAKE_RELAY_MODE: "valid", OPENROUTER_API_KEY: "test-key" }, s.repo);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /openrouter:z-ai\/glm-5\.3-flash failed: change too large to inline/);
});

test("plan review: reviews the plan file, no diff needed", async () => {
  const s = setup();
  execFileSync("git", ["checkout", "--", "."], { cwd: s.repo });
  const plan = join(s.dir, "plan.md");
  writeFileSync(plan, "# Piano\n1. Aggiungere validateEmail\n2. Test per email\n");
  const r = await run("review.mjs", ["--intent", s.intent, "--plan", plan, "--tier", "normal"], { CREW_CONFIG: s.config, CREW_DATA_DIR: s.data, FAKE_RELAY_MODE: "valid" }, s.repo);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /mode: plan/);
  const runDir = join(s.data, "runs", readdirSync(join(s.data, "runs"))[0]);
  assert.match(runDir, /plan-review$/);
  const brief = readFileSync(join(runDir, "cursor_grok-bg", "brief-seen.txt"), "utf8");
  assert.ok(brief.includes(readFileSync(join(HERE, "..", "prompts", "plan-review.md"), "utf8").split("{{")[0]));
  assert.match(brief, /1\. Aggiungere validateEmail/);
  assert.equal(usage(s.data)[0].kind, "plan-review");
});

test("triage logging feeds calibration in stats", async () => {
  const s = setup();
  const env = { CREW_CONFIG: s.config, CREW_DATA_DIR: s.data, FAKE_RELAY_MODE: "valid" };
  const r = await run("review.mjs", ["--intent", s.intent, "--json"], env, s.repo);
  const { meta } = JSON.parse(r.out);
  const ok = await run("triage.mjs", ["--run", meta.runId, "--outcomes", JSON.stringify({ "cursor:grok-fast": { confirmed: 3, rejected: 1, uncertain: 1 } })], env, s.repo);
  assert.equal(ok.code, 0, ok.err);
  assert.equal((await run("triage.mjs", ["--run", meta.runId, "--outcomes", '{"cursor:other":{"confirmed":1}}'], env, s.repo)).code, 2, "unknown reviewer");
  assert.equal((await run("triage.mjs", ["--run", "nope", "--outcomes", "{}"], env, s.repo)).code, 2, "unknown run");
  assert.equal((await run("triage.mjs", ["--run", meta.runId, "--outcomes", '{"cursor:grok-fast":{"confirmed":-1}}'], env, s.repo)).code, 2, "negative count");
  const stats = await run("stats.mjs", [], env, s.repo);
  assert.match(stats.out, /\| cursor:grok-fast \| delicate \| 1 \| 3 \| 1 \| 1 \| 75% \| 3\.00 \|/);
  assert.doesNotMatch(stats.out, /\| triage \|/, "triage rows are not usage rows");
});
