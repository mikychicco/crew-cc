import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const FAKE_RELAY = join(HERE, "fixtures", "fake-relay.mjs");

function setup(configOverrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "crew-e2e-"));
  const repo = join(dir, "repo");
  mkdirSync(join(repo, "src"), { recursive: true });
  const g = (...args) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
  g("init", "-q");
  g("config", "user.email", "t@t");
  g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "src/validate.js"), "export function ok(s) { return true; }\n");
  g("add", ".");
  g("commit", "-q", "-m", "init");
  writeFileSync(join(repo, "src/validate.js"), "export function email(s) {\n  return s.includes('@');\n}\nexport function len(s) {\n  return s.length < 10;\n}\n");
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ relayPath: FAKE_RELAY, reviewModel: "grok-4.7", backgroundReviewModel: "grok-bg", deepModel: null, delegateModel: "grok-4.7", openrouterKeyFile: join(dir, "no-key.env"), ...configOverrides }));
  const data = join(dir, "data");
  const intent = join(dir, "intent.md");
  writeFileSync(intent, "## Richiesta originale\nValida email E telefono, con test.\n");
  return { dir, repo, config, data, intent };
}

function run(script, args, env, cwd) {
  const r = spawnSync(process.execPath, [join(SCRIPTS, script), ...args], { cwd, encoding: "utf8", env: { ...process.env, OPENROUTER_API_KEY: "", ...env } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

function usage(data) {
  const p = join(data, "usage.jsonl");
  return existsSync(p) ? readFileSync(p, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
}

test("review: valid answer → rendered report, prompt carries intent + diff, read-only flag, usage logged", () => {
  const s = setup();
  const env = { CREW_CONFIG: s.config, CREW_DATA_DIR: s.data, FAKE_RELAY_MODE: "valid" };
  const r = run("review.mjs", ["--intent", s.intent], env, s.repo);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /needs-attention/);
  assert.match(r.out, /❌ missing \| Validate phone/);
  assert.match(r.out, /\[high · bug\] Off-by-one/);
  assert.match(r.out, /src\/validate\.js:5/);

  const runDir = join(s.data, "runs", readdirSync(join(s.data, "runs"))[0]);
  const relayDir = join(runDir, "cursor_grok-4.7");
  const brief = readFileSync(join(relayDir, "brief-seen.txt"), "utf8");
  assert.match(brief, /Valida email E telefono/);
  assert.match(brief, /\+  return s\.length < 10;/);
  assert.match(brief, /"requirements_coverage"/, "schema embedded");
  assert.doesNotMatch(brief, /\{\{[A-Z_]+\}\}/, "no unfilled placeholders");
  const argv = JSON.parse(readFileSync(join(relayDir, "argv.json"), "utf8"));
  assert.ok(argv.includes("--read-only"));
  assert.equal(argv[argv.indexOf("--model") + 1], "grok-4.7");
  assert.ok(existsSync(join(runDir, "review.json")));

  const u = usage(s.data);
  assert.equal(u.length, 1);
  assert.equal(u[0].kind, "review");
  assert.equal(u[0].status, "completed");
  assert.equal(u[0].findings, 1);
});

test("review: invalid first answer is repaired by resuming the session", () => {
  const s = setup();
  const r = run("review.mjs", ["--intent", s.intent], { CREW_CONFIG: s.config, CREW_DATA_DIR: s.data, FAKE_RELAY_MODE: "invalid-then-valid" }, s.repo);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Off-by-one/);
  const runDir = join(s.data, "runs", readdirSync(join(s.data, "runs"))[0]);
  const retryArgv = JSON.parse(readFileSync(join(runDir, "cursor_grok-4.7-retry", "argv.json"), "utf8"));
  assert.equal(retryArgv[retryArgv.indexOf("--session") + 1], "sess-123");
  assert.ok(retryArgv.includes("--read-only"));
});

test("review: unusable answer twice → exit 3 with a pointer to the raw answer", () => {
  const s = setup();
  const r = run("review.mjs", ["--intent", s.intent], { CREW_CONFIG: s.config, CREW_DATA_DIR: s.data, FAKE_RELAY_MODE: "garbage" }, s.repo);
  assert.equal(r.code, 3);
  assert.match(r.err, /no valid review JSON/);
});

test("review: relay failure → exit 3 with login hint", () => {
  const s = setup();
  const r = run("review.mjs", ["--intent", s.intent], { CREW_CONFIG: s.config, CREW_DATA_DIR: s.data, FAKE_RELAY_MODE: "fail" }, s.repo);
  assert.equal(r.code, 3);
  assert.match(r.err, /cursor-agent login/);
  assert.equal(usage(s.data)[0].status, "failed");
});

test("review: reviewer that writes to the tree → exit 4 + loud warning", () => {
  const s = setup();
  const r = run("review.mjs", ["--intent", s.intent], { CREW_CONFIG: s.config, CREW_DATA_DIR: s.data, FAKE_RELAY_MODE: "write" }, s.repo);
  assert.equal(r.code, 4);
  assert.match(r.out, /READ-ONLY VIOLATION/);
});

test("review --deep: two models run and their findings merge", () => {
  const s = setup({ deepModel: "gpt-5.5" });
  const r = run("review.mjs", ["--intent", s.intent, "--deep", "--adversarial"], { CREW_CONFIG: s.config, CREW_DATA_DIR: s.data, FAKE_RELAY_MODE: "valid" }, s.repo);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /cursor:grok-4\.7, cursor:gpt-5\.5/);
  assert.match(r.out, /reported by 2 reviewers/);
  assert.match(r.out, /mode: adversarial/);
  assert.equal(usage(s.data).length, 2);
});

test("review: argument errors exit 2", () => {
  const s = setup();
  const env = { CREW_CONFIG: s.config, CREW_DATA_DIR: s.data };
  assert.equal(run("review.mjs", [], env, s.repo).code, 2);
  assert.equal(run("review.mjs", ["--intent", join(s.dir, "nope.md")], env, s.repo).code, 2);
  assert.equal(run("review.mjs", ["--intent", s.intent, "--deep"], env, s.repo).code, 2, "--deep without deepModel");
  assert.equal(run("review.mjs", ["--intent", s.intent, "--base", "nope"], env, s.repo).code, 2);
});

test("review timeout: default comes from config; a shorter --timeout warns and the failure says to drop it", () => {
  const s = setup({ reviewTimeout: "45m" });
  const env = { CREW_CONFIG: s.config, CREW_DATA_DIR: s.data, FAKE_RELAY_MODE: "timeout" };

  const byConfig = run("review.mjs", ["--intent", s.intent], env, s.repo);
  assert.equal(byConfig.code, 3);
  assert.match(byConfig.err, /timed out after 45m \(configured reviewTimeout/);
  assert.doesNotMatch(byConfig.err, /shorter than the configured/);
  const firstRun = join(s.data, "runs", readdirSync(join(s.data, "runs"))[0]);
  const argv = JSON.parse(readFileSync(join(firstRun, "cursor_grok-4.7", "argv.json"), "utf8"));
  assert.equal(argv[argv.indexOf("--timeout") + 1], "45m");

  const byFlag = run("review.mjs", ["--intent", s.intent, "--timeout", "9m"], env, s.repo);
  assert.equal(byFlag.code, 3);
  assert.match(byFlag.err, /--timeout 9m is shorter than the configured reviewTimeout \(45m\)/);
  assert.match(byFlag.err, /timed out after 9m \(set by --timeout; the configured reviewTimeout is 45m: rerun WITHOUT --timeout\)/);

  const longer = run("review.mjs", ["--intent", s.intent, "--timeout", "1h"], env, s.repo);
  assert.doesNotMatch(longer.err, /shorter than the configured/);
});

test("delegate: passes model/flags to the relay and logs usage", () => {
  const s = setup();
  const brief = join(s.dir, "brief.md");
  writeFileSync(brief, "Add tests for src/validate.js. Do not commit.");
  const r = run("delegate.mjs", ["--brief", brief, "--cd", s.repo], { CREW_CONFIG: s.config, CREW_DATA_DIR: s.data, FAKE_RELAY_MODE: "valid" }, s.repo);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /cursor-agent final report/);
  const u = usage(s.data);
  assert.equal(u[0].kind, "delegate");
  assert.equal(u[0].model, "grok-4.7");
  assert.equal(u[0].sessionId, "sess-123");
  const runDir = join(s.data, "runs", readdirSync(join(s.data, "runs"))[0]);
  const argv = JSON.parse(readFileSync(join(runDir, "argv.json"), "utf8"));
  assert.ok(!argv.includes("--read-only"));
  assert.equal(argv[argv.indexOf("--timeout") + 1], "45m");

  const ro = run("delegate.mjs", ["--brief", brief, "--cd", s.repo, "--read-only"], { CREW_CONFIG: s.config, CREW_DATA_DIR: s.data, FAKE_RELAY_MODE: "valid" }, s.repo);
  assert.equal(ro.code, 0);
  assert.equal(usage(s.data)[1].kind, "explore");
});

test("stats renders logged runs", () => {
  const s = setup();
  run("review.mjs", ["--intent", s.intent], { CREW_CONFIG: s.config, CREW_DATA_DIR: s.data, FAKE_RELAY_MODE: "valid" }, s.repo);
  const r = run("stats.mjs", [], { CREW_DATA_DIR: s.data }, s.repo);
  assert.equal(r.code, 0);
  assert.match(r.out, /\| review \| grok-4\.7 \| 1 \| 1 \|/);
  assert.match(r.out, /120 tokens/);
});
