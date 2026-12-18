import { test } from "node:test";
import assert from "node:assert/strict";
import { extractJson, normalizeReview, mergeReviews } from "../scripts/lib/review-json.mjs";

const base = {
  verdict: "approve",
  summary: "ok",
  requirements_coverage: [{ requirement: "A", status: "met", evidence: "x:1" }],
  findings: [],
  next_steps: [],
};

test("extractJson: bare, fenced, embedded in prose, braces inside strings", () => {
  assert.equal(extractJson(JSON.stringify(base)).verdict, "approve");
  assert.equal(extractJson("intro\n```json\n" + JSON.stringify(base) + "\n```\nbye").summary, "ok");
  const tricky = { ...base, summary: "uses { and } in text" };
  assert.equal(extractJson(`Sure! ${JSON.stringify(tricky)} Hope it helps`).summary, "uses { and } in text");
  assert.equal(extractJson("no json at all"), null);
  assert.equal(extractJson('{"not":"a review"}'), null);
  assert.equal(extractJson(""), null);
});

test("extractJson: prefers the last review when several objects are present", () => {
  const first = { ...base, summary: "draft" };
  const last = { ...base, summary: "final" };
  assert.equal(extractJson(`${JSON.stringify(first)}\n\n${JSON.stringify(last)}`).summary, "final");
});

test("normalizeReview: coerces harmless drift", () => {
  const { review, errors } = normalizeReview({
    verdict: "Needs-Attention",
    summary: " s ",
    requirements_coverage: [{ requirement: "B", status: "MISSING" }],
    findings: [{ severity: "HIGH", category: "Bug", title: "t", body: "b", file: "", line_start: "7", confidence: "0.9", recommendation: "r" }],
  });
  assert.deepEqual(errors, []);
  assert.equal(review.verdict, "needs-attention");
  assert.equal(review.requirements_coverage[0].status, "missing");
  assert.equal(review.findings[0].file, "(none)");
  assert.equal(review.findings[0].line_start, 7);
  assert.equal(review.findings[0].line_end, 7);
  assert.equal(review.findings[0].confidence, 0.9);
  assert.deepEqual(review.next_steps, []);
});

test("normalizeReview: reports real violations", () => {
  const { review, errors } = normalizeReview({ verdict: "maybe", summary: "", findings: [{ severity: "urgent" }] });
  assert.equal(review, null);
  assert.ok(errors.some((e) => e.includes("verdict")));
  assert.ok(errors.some((e) => e.includes("requirements_coverage")));
  assert.ok(errors.some((e) => e.includes("severity")));
  assert.equal(normalizeReview(null).review, null);
});

test("mergeReviews: dedupes overlapping findings, keeps worst severity and status", () => {
  const f = { severity: "medium", category: "bug", title: "t", body: "b1", file: "a.js", line_start: 10, line_end: 12, confidence: 0.5, recommendation: "r" };
  const a = { ...base, findings: [f], requirements_coverage: [{ requirement: "Phone", status: "partial", evidence: "e1" }] };
  const b = {
    ...base,
    verdict: "approve",
    findings: [{ ...f, severity: "high", body: "b2", line_start: 11, line_end: 15, confidence: 0.7 }, { ...f, file: "b.js" }],
    requirements_coverage: [{ requirement: "phone", status: "missing", evidence: "e2" }],
  };
  const m = mergeReviews([{ reviewer: "r1", review: a }, { reviewer: "r2", review: b }]);
  assert.equal(m.findings.length, 2);
  const merged = m.findings.find((x) => x.file === "a.js");
  assert.equal(merged.severity, "high");
  assert.equal(merged.confidence, 0.7);
  assert.deepEqual(merged.reviewers, ["r1", "r2"]);
  assert.equal(merged.line_start, 10);
  assert.equal(merged.line_end, 15);
  assert.equal(m.requirements_coverage.length, 1);
  assert.equal(m.requirements_coverage[0].status, "missing");
  assert.equal(m.verdict, "needs-attention");
  assert.equal(m.findings[0].file, "a.js", "high severity sorts first");
});

test("mergeReviews: approve stays approve when nothing blocks", () => {
  const m = mergeReviews([{ reviewer: "r1", review: base }]);
  assert.equal(m.verdict, "approve");
});
