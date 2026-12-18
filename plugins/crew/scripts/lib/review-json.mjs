export const SEVERITIES = ["critical", "high", "medium", "low"];
export const CATEGORIES = ["bug", "omission", "regression", "security", "test-gap", "design"];
export const STATUSES = ["met", "partial", "missing", "unclear"];
export const VERDICTS = ["approve", "needs-attention"];

const SEV_RANK = Object.fromEntries(SEVERITIES.map((s, i) => [s, i]));
const STATUS_RANK = { missing: 0, partial: 1, unclear: 2, met: 3 };

/** Top-level balanced {...} slices, skipping braces inside strings. */
function balancedObjects(text) {
  const out = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      if (depth > 0) inStr = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        out.push(text.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return out;
}

function looksLikeReview(obj) {
  return obj && typeof obj === "object" && !Array.isArray(obj) && "verdict" in obj;
}

/** Pull the review JSON out of a model's final message (bare, fenced, or embedded in prose). */
export function extractJson(text) {
  if (typeof text !== "string" || !text.trim()) return null;
  const candidates = [text.trim()];
  const fences = [...text.matchAll(/```(?:json)?[ \t]*\n([\s\S]*?)```/g)].map((m) => m[1]);
  candidates.push(...fences.reverse());
  candidates.push(...balancedObjects(text).reverse());
  for (const candidate of candidates) {
    try {
      const obj = JSON.parse(candidate.trim());
      if (looksLikeReview(obj)) return obj;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

function toInt(value, fallback) {
  const n = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : fallback;
}

/** Normalize harmless drift (case, numeric strings, missing next_steps) and report real schema violations. */
export function normalizeReview(raw) {
  const errors = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { review: null, errors: ["the answer is not a JSON object"] };
  }
  const verdict = String(raw.verdict ?? "").toLowerCase().trim();
  if (!VERDICTS.includes(verdict)) errors.push(`verdict must be "approve" or "needs-attention" (got ${JSON.stringify(raw.verdict)})`);

  const summary = typeof raw.summary === "string" ? raw.summary.trim() : "";
  if (!summary) errors.push("summary must be a non-empty string");

  if (!Array.isArray(raw.requirements_coverage)) errors.push("requirements_coverage must be an array");
  const requirements = (Array.isArray(raw.requirements_coverage) ? raw.requirements_coverage : []).map((q, i) => {
    const status = String(q?.status ?? "").toLowerCase().trim();
    if (!STATUSES.includes(status)) errors.push(`requirements_coverage[${i}].status must be one of ${STATUSES.join("|")}`);
    const requirement = String(q?.requirement ?? "").trim();
    if (!requirement) errors.push(`requirements_coverage[${i}].requirement is empty`);
    return { requirement, status, evidence: String(q?.evidence ?? "").trim() };
  });

  if (!Array.isArray(raw.findings)) errors.push("findings must be an array");
  const findings = (Array.isArray(raw.findings) ? raw.findings : []).map((f, i) => {
    const severity = String(f?.severity ?? "").toLowerCase().trim();
    if (!SEVERITIES.includes(severity)) errors.push(`findings[${i}].severity must be one of ${SEVERITIES.join("|")}`);
    const category = String(f?.category ?? "").toLowerCase().trim();
    if (!CATEGORIES.includes(category)) errors.push(`findings[${i}].category must be one of ${CATEGORIES.join("|")}`);
    const title = String(f?.title ?? "").trim();
    if (!title) errors.push(`findings[${i}].title is empty`);
    const body = String(f?.body ?? "").trim();
    if (!body) errors.push(`findings[${i}].body is empty`);
    const file = String(f?.file ?? "").trim() || "(none)";
    const lineStart = toInt(f?.line_start, 0);
    const lineEnd = Math.max(toInt(f?.line_end, lineStart), lineStart);
    let confidence = typeof f?.confidence === "number" ? f.confidence : Number.parseFloat(String(f?.confidence ?? ""));
    if (!Number.isFinite(confidence)) {
      errors.push(`findings[${i}].confidence must be a number between 0 and 1`);
      confidence = 0;
    }
    confidence = Math.min(1, Math.max(0, confidence));
    const recommendation = String(f?.recommendation ?? "").trim();
    if (!recommendation) errors.push(`findings[${i}].recommendation is empty`);
    return { severity, category, title, body, file, line_start: lineStart, line_end: lineEnd, confidence, recommendation };
  });

  const nextSteps = Array.isArray(raw.next_steps) ? raw.next_steps.map((s) => String(s).trim()).filter(Boolean) : [];

  if (errors.length) return { review: null, errors };
  return {
    review: { verdict, summary, requirements_coverage: requirements, findings, next_steps: nextSteps },
    errors: [],
  };
}

function rangesOverlap(a, b) {
  return a.line_start <= b.line_end && b.line_start <= a.line_end;
}

function sameIssue(a, b) {
  return a.file === b.file && a.category === b.category && rangesOverlap(a, b);
}

function normText(s) {
  return s.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Merge several reviewers' outputs. Findings on the same file, category and
 * overlapping lines collapse into one (highest severity and confidence win,
 * every reviewer is credited). Agreement between reviewers is a strong signal.
 */
export function mergeReviews(entries) {
  const findings = [];
  for (const { reviewer, review } of entries) {
    for (const f of review.findings) {
      const hit = findings.find((g) => sameIssue(g, f));
      if (hit) {
        if (!hit.reviewers.includes(reviewer)) hit.reviewers.push(reviewer);
        if (SEV_RANK[f.severity] < SEV_RANK[hit.severity]) hit.severity = f.severity;
        hit.confidence = Math.max(hit.confidence, f.confidence);
        hit.line_start = Math.min(hit.line_start, f.line_start);
        hit.line_end = Math.max(hit.line_end, f.line_end);
        if (f.body !== hit.body) hit.other_views = [...(hit.other_views || []), { reviewer, body: f.body, recommendation: f.recommendation }];
      } else {
        findings.push({ ...f, reviewers: [reviewer] });
      }
    }
  }
  findings.sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity] || b.reviewers.length - a.reviewers.length || b.confidence - a.confidence);

  const requirements = [];
  for (const { reviewer, review } of entries) {
    for (const q of review.requirements_coverage) {
      const hit = requirements.find((r) => normText(r.requirement) === normText(q.requirement));
      if (hit) {
        if (!hit.reviewers.includes(reviewer)) hit.reviewers.push(reviewer);
        if (STATUS_RANK[q.status] < STATUS_RANK[hit.status]) {
          hit.status = q.status;
          hit.evidence = q.evidence;
        }
      } else {
        requirements.push({ ...q, reviewers: [reviewer] });
      }
    }
  }
  requirements.sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status]);

  const blocking =
    entries.some(({ review }) => review.verdict === "needs-attention") ||
    requirements.some((r) => r.status === "missing" || r.status === "partial") ||
    findings.some((f) => f.severity === "critical" || f.severity === "high");

  return {
    verdict: blocking ? "needs-attention" : "approve",
    summaries: entries.map(({ reviewer, review }) => ({ reviewer, summary: review.summary })),
    requirements_coverage: requirements,
    findings,
    next_steps: [...new Set(entries.flatMap(({ review }) => review.next_steps))],
  };
}
