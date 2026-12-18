#!/usr/bin/env node
// Test double for cursor-delegate's relay.mjs: same CLI surface, canned results.
// FAKE_RELAY_MODE: valid | invalid-then-valid | fail | write | garbage | timeout
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

const argv = process.argv.slice(2);
const get = (flag) => {
  const i = argv.indexOf(flag);
  return i === -1 ? null : argv[i + 1];
};
const outDir = get("--out-dir");
const cd = get("--cd");
const model = get("--model");
const session = get("--session");
const readOnly = argv.includes("--read-only");
const mode = process.env.FAKE_RELAY_MODE || "valid";
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "brief-seen.txt"), readFileSync(get("--brief"), "utf8"));
writeFileSync(join(outDir, "argv.json"), JSON.stringify(argv));

const review = {
  verdict: "needs-attention",
  summary: `Manca la validazione del telefono (${model}).`,
  requirements_coverage: [
    { requirement: "Validate email", status: "met", evidence: "src/validate.js:3" },
    { requirement: "Validate phone", status: "missing", evidence: "not found in the change" },
  ],
  findings: [
    {
      severity: "high",
      category: "bug",
      title: "Off-by-one in length check",
      body: "Uses < instead of <=.",
      file: "src/validate.js",
      line_start: 5,
      line_end: 5,
      confidence: 0.8,
      recommendation: "Use <=.",
    },
  ],
  next_steps: ["Add phone validation"],
};

let status = "completed";
let exitCode = 0;
let finalMessage = `Here is my review:\n\`\`\`json\n${JSON.stringify(review, null, 2)}\n\`\`\``;
let stderrTail;

if (mode === "invalid-then-valid") finalMessage = session ? JSON.stringify(review) : "Looks fine to me overall.";
if (mode === "garbage") finalMessage = "no json here";
if (mode === "fail") {
  status = "failed";
  exitCode = 1;
  finalMessage = "";
  stderrTail = ["Error: You are not logged in. Please log in."];
}
if (mode === "timeout") {
  status = "timeout";
  exitCode = 124;
  finalMessage = "";
}
if (mode === "write") writeFileSync(join(cd, "intruder.txt"), "written by reviewer\n");

const result = {
  schema: "delegate-relay.result.v1",
  status,
  exitCode,
  readOnly,
  model,
  resolvedModel: model,
  sessionId: "sess-123",
  usage: { inputTokens: 100, outputTokens: 20 },
  finalMessage,
  touchedFiles: [],
  ...(stderrTail ? { stderrTail } : {}),
};
writeFileSync(join(outDir, "result.json"), JSON.stringify(result, null, 2));
process.stdout.write(`relay: ${status}\n--- cursor-agent final report ---\n${finalMessage}\n--- end report ---\n`);
process.exit(exitCode);
