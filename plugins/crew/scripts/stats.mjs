#!/usr/bin/env node
/**
 * crew stats: provider runs per week, kind, model and reasoning effort,
 * plus calibration (how many findings Claude's triage confirmed per reviewer/tier).
 *   node stats.mjs [--days 28] [--json]
 */
import { readUsage, aggregate, calibration, usagePath } from "./lib/usage.mjs";

let days = 28;
let json = false;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === "--days") days = Number.parseInt(argv[++i], 10) || 28;
  else if (argv[i] === "--json") json = true;
}

const entries = readUsage();
const rows = aggregate(entries, { days });
const cal = calibration(entries, { days });
if (json) {
  process.stdout.write(`${JSON.stringify({ usage: rows, calibration: cal }, null, 2)}\n`);
  process.exit(0);
}
if (!rows.length) {
  process.stdout.write(`No crew runs in the last ${days} days (log: ${usagePath()}).\n`);
  process.exit(0);
}
const out = [`## crew usage: last ${days} days`, "", "| Week (Mon) | Kind | Model | Runs | OK | Minutes | Tokens | API $ |", "|---|---|---|---:|---:|---:|---:|---:|"];
for (const r of rows) {
  out.push(`| ${r.week} | ${r.kind} | ${r.model} | ${r.runs} | ${r.ok} | ${r.minutes.toFixed(1)} | ${r.tokens ? r.tokens.toLocaleString("en-US") : "n/a"} | ${r.cost ? r.cost.toFixed(4) : "-"} |`);
}
const total = rows.reduce((a, r) => ({ runs: a.runs + r.runs, minutes: a.minutes + r.minutes, tokens: a.tokens + r.tokens, cost: a.cost + r.cost }), { runs: 0, minutes: 0, tokens: 0, cost: 0 });
out.push("", `Total: ${total.runs} runs · ${total.minutes.toFixed(1)} min · ${total.tokens ? total.tokens.toLocaleString("en-US") : "n/a"} tokens · $${total.cost.toFixed(4)} API spend`);

out.push("", "## Calibration (Claude's triage of the findings)");
if (!cal.length) {
  out.push("No triaged reviews yet.");
} else {
  out.push("| Reviewer | Tier | Reviews | Confirmed | Rejected | Uncertain | Precision | Confirmed/review | Median s |", "|---|---|---:|---:|---:|---:|---:|---:|---:|");
  for (const c of cal) {
    out.push(`| ${c.reviewer} | ${c.tier} | ${c.reviews} | ${c.confirmed} | ${c.rejected} | ${c.uncertain} | ${c.precision === null ? "n/a" : `${Math.round(c.precision * 100)}%`} | ${c.confirmedPerReview.toFixed(2)} | ${c.medianSeconds ?? "n/a"} |`);
  }
  out.push("Precision = confirmed / (confirmed + rejected). Low precision means noise; few confirmed per review means the tier rarely pays off.");
}
out.push("", "ChatGPT plan usage: chatgpt.com/codex/settings/usage. CLI tokens are diagnostic and do not measure subscription allowance or credits.");
process.stdout.write(`${out.join("\n")}\n`);
