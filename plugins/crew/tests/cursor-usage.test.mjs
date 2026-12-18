import { test } from "node:test";
import assert from "node:assert/strict";
import { parseModels, pickGrok, pickDeep, loggedIn } from "../scripts/lib/cursor.mjs";
import { aggregate, tokenTotal, weekStart } from "../scripts/lib/usage.mjs";

test("parseModels handles headers, bullets, descriptions and ANSI", () => {
  const out = "\x1b[1mAvailable models\x1b[0m\n\nauto - Auto\n- grok-4.7 - Grok 4.7 (current)\n* grok-4.7-fast  Grok 4.7 Fast\ngpt-5.5 - GPT-5.5\ncomposer-2.5-fast\nTip: use --model <id>\n";
  assert.deepEqual(parseModels(out), ["auto", "grok-4.7", "grok-4.7-fast", "gpt-5.5", "composer-2.5-fast"]);
});

test("pickGrok prefers plain 4.7, then non-fast variants", () => {
  assert.equal(pickGrok(["grok-4.7-fast", "grok-4.7"]), "grok-4.7");
  assert.equal(pickGrok(["grok-4.7-fast", "grok-4-7-high"]), "grok-4-7-high");
  assert.equal(pickGrok(["grok-4.7-fast"]), "grok-4.7-fast");
  assert.equal(pickGrok(["grok-4.6", "auto"]), null);
});

test("pickDeep picks another family, preferring full-size models", () => {
  assert.equal(pickDeep(["grok-4.7", "gpt-5.5-mini", "gpt-5.5", "gemini-3-pro"]), "gpt-5.5");
  assert.equal(pickDeep(["grok-4.7", "gpt-5.5", "composer-2.5-fast", "composer-2.5"]), "composer-2.5", "in-pool Composer preferred");
  assert.equal(pickDeep(["grok-4.7", "gemini-3-flash-lite", "gemini-3-pro"]), "gemini-3-pro");
  assert.equal(pickDeep(["grok-4.7", "auto"]), null);
});

test("loggedIn", () => {
  assert.equal(loggedIn("✓ Logged in as someone@example.com"), true);
  assert.equal(loggedIn("Not logged in. Run cursor-agent login"), false);
  assert.equal(loggedIn(""), false);
});

test("usage aggregation by week, kind and model", () => {
  assert.equal(weekStart("2026-11-05T10:00:00Z"), "2026-11-02");
  assert.equal(weekStart("2026-11-02T00:00:00Z"), "2026-11-02");
  assert.equal(tokenTotal({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 1, reasoningTokens: 3, model: "x" }), 15);
  assert.equal(tokenTotal({ prompt_tokens: 7, completion_tokens: 3, total_tokens: 10, cost: 0.01 }), 10);
  const now = new Date("2026-11-05T12:00:00Z");
  const rows = aggregate(
    [
      { ts: "2026-11-05T10:00:00Z", kind: "review", model: "grok-4.7", status: "completed", durationMs: 120_000, usage: { inputTokens: 100 } },
      { ts: "2026-11-04T10:00:00Z", kind: "review", model: "grok-4.7", status: "failed", durationMs: 60_000 },
      { ts: "2026-11-03T10:00:00Z", kind: "delegate", model: "grok-4.7", status: "completed", durationMs: 600_000 },
      { ts: "2026-09-01T10:00:00Z", kind: "review", model: "old", status: "completed", durationMs: 1 },
    ],
    { days: 28, now },
  );
  assert.equal(rows.length, 2);
  const review = rows.find((r) => r.kind === "review");
  assert.equal(review.runs, 2);
  assert.equal(review.ok, 1);
  assert.equal(review.minutes, 3);
  assert.equal(review.tokens, 100);
});
