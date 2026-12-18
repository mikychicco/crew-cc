import { appendFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "./config.mjs";

export function usagePath() {
  return join(dataDir(), "usage.jsonl");
}

export function appendUsage(entry) {
  mkdirSync(dataDir(), { recursive: true });
  appendFileSync(usagePath(), `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`, "utf8");
}

export function readUsage(path = usagePath()) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

/**
 * Tokens billed for one run, without double counting: an explicit total wins, otherwise
 * input + output. Reasoning and cache sub-counts are parts of those, so they are not added.
 * Handles Cursor (inputTokens/outputTokens) and OpenAI-style (prompt_tokens/completion_tokens).
 */
export function tokenTotal(usage) {
  if (!usage || typeof usage !== "object") return 0;
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  if (num(usage.total_tokens)) return num(usage.total_tokens);
  if (num(usage.totalTokens)) return num(usage.totalTokens);
  return num(usage.inputTokens) + num(usage.outputTokens)
    + num(usage.input_tokens) + num(usage.output_tokens)
    + num(usage.prompt_tokens) + num(usage.completion_tokens);
}

/** USD cost when the provider reports it (OpenRouter does), else 0. */
export function costUsd(usage) {
  return usage && typeof usage.cost === "number" && Number.isFinite(usage.cost) ? usage.cost : 0;
}

/** Monday 00:00 UTC of the entry's week, as YYYY-MM-DD. */
export function weekStart(iso) {
  const d = new Date(iso);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString().slice(0, 10);
}

export function aggregate(entries, { days = 28, now = new Date() } = {}) {
  const since = now.getTime() - days * 86_400_000;
  const rows = new Map();
  for (const e of entries) {
    const t = Date.parse(e.ts);
    if (!Number.isFinite(t) || t < since || e.kind === "triage") continue;
    const key = `${weekStart(e.ts)}|${e.kind}|${e.model ?? "?"}`;
    const row = rows.get(key) || { week: weekStart(e.ts), kind: e.kind, model: e.model ?? "?", runs: 0, ok: 0, minutes: 0, tokens: 0, cost: 0 };
    row.runs += 1;
    if (e.status === "completed") row.ok += 1;
    row.minutes += (e.durationMs || 0) / 60_000;
    row.tokens += tokenTotal(e.usage);
    row.cost += costUsd(e.usage);
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => b.week.localeCompare(a.week) || a.kind.localeCompare(b.kind) || a.model.localeCompare(b.model));
}

/**
 * Calibration: per reviewer and tier, how many findings Claude's triage confirmed vs rejected,
 * plus median review latency. precision = confirmed / (confirmed + rejected).
 */
export function calibration(entries, { days = 28, now = new Date() } = {}) {
  const since = now.getTime() - days * 86_400_000;
  const recent = entries.filter((e) => Date.parse(e.ts) >= since);
  const latency = new Map();
  for (const e of recent) {
    if ((e.kind === "review" || e.kind === "plan-review") && e.status === "completed" && e.reviewer) {
      const k = `${e.reviewer}|${e.tier ?? "?"}`;
      latency.set(k, [...(latency.get(k) || []), e.durationMs || 0]);
    }
  }
  const rows = new Map();
  for (const e of recent) {
    if (e.kind !== "triage") continue;
    const k = `${e.reviewer}|${e.tier ?? "?"}`;
    const row = rows.get(k) || { reviewer: e.reviewer, tier: e.tier ?? "?", reviews: 0, confirmed: 0, rejected: 0, uncertain: 0 };
    row.reviews += 1;
    row.confirmed += e.confirmed || 0;
    row.rejected += e.rejected || 0;
    row.uncertain += e.uncertain || 0;
    rows.set(k, row);
  }
  return [...rows.entries()].map(([k, row]) => {
    const lat = (latency.get(k) || []).sort((a, b) => a - b);
    const judged = row.confirmed + row.rejected;
    return {
      ...row,
      precision: judged ? row.confirmed / judged : null,
      confirmedPerReview: row.reviews ? row.confirmed / row.reviews : 0,
      medianSeconds: lat.length ? Math.round(lat[Math.floor(lat.length / 2)] / 1000) : null,
    };
  }).sort((a, b) => a.reviewer.localeCompare(b.reviewer) || a.tier.localeCompare(b.tier));
}
