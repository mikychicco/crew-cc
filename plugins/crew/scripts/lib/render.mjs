const STATUS_ICON = { missing: "❌ missing", partial: "⚠️ partial", unclear: "❓ unclear", met: "✅ met" };

function cell(s) {
  return String(s ?? "").replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
}

function loc(f) {
  if (f.file === "(none)" || !f.line_start) return f.file;
  return f.line_end && f.line_end !== f.line_start ? `${f.file}:${f.line_start}-${f.line_end}` : `${f.file}:${f.line_start}`;
}

export function renderMarkdown(merged, meta) {
  const out = [];
  out.push(`## crew review: ${merged.verdict === "approve" ? "✅ approve" : "⚠️ needs-attention"}`);
  out.push(`Reviewer: ${meta.reviewers.join(", ")} · tier: ${meta.tier} · mode: ${meta.mode} · ${Math.round(meta.durationMs / 1000)}s · run: ${meta.runId}`);
  out.push(`Target: ${meta.targetLabel}${meta.truncated ? " (full context requires direct file inspection)" : ""}`);
  out.push("");

  if (meta.readOnlyViolation) {
    out.push("> 🚨 **READ-ONLY VIOLATION**: the working tree changed during the review. Check `git status` / `git diff` before anything else.");
    out.push("");
  }
  if (meta.fallback) {
    out.push(`> Usage-limit fallback: ${meta.fallback.from} → ${meta.fallback.to} (${meta.fallback.status}; supplied snapshot only).`);
    out.push("");
  }
  for (const failure of meta.failures) {
    out.push(`> ⚠️ Reviewer ${failure.reviewer} failed: ${failure.error}`);
  }
  if (meta.failures.length) out.push("");

  for (const s of merged.summaries) {
    out.push(merged.summaries.length > 1 ? `**${s.reviewer}**: ${s.summary}` : s.summary);
  }
  out.push("");

  if (merged.requirements_coverage.length) {
    out.push("### Requirements coverage");
    out.push("| Status | Requirement | Evidence |");
    out.push("|---|---|---|");
    for (const q of merged.requirements_coverage) {
      out.push(`| ${STATUS_ICON[q.status] || q.status} | ${cell(q.requirement)} | ${cell(q.evidence)} |`);
    }
    out.push("");
  }

  out.push(`### Findings (${merged.findings.length})`);
  if (!merged.findings.length) out.push("No material findings.");
  merged.findings.forEach((f, i) => {
    const agree = f.reviewers.length > 1 ? ` · reported by ${f.reviewers.length} reviewers` : "";
    out.push(`${i + 1}. **[${f.severity} · ${f.category}] ${f.title}** (\`${loc(f)}\`, conf ${f.confidence.toFixed(2)}${agree})`);
    out.push(`   ${f.body.replace(/\n/g, "\n   ")}`);
    out.push(`   → ${f.recommendation.replace(/\n/g, "\n     ")}`);
    for (const v of f.other_views || []) out.push(`   ↳ ${v.reviewer}: ${v.body.replace(/\n/g, " ")}`);
  });
  out.push("");

  if (merged.next_steps.length) {
    out.push("### Suggested next steps");
    for (const s of merged.next_steps) out.push(`- ${s}`);
    out.push("");
  }
  out.push(`Raw JSON: ${meta.runPath}`);
  out.push("");
  out.push("These are claims from another model: verify every finding against the code (CONFIRMED / REJECTED / UNCERTAIN) before acting on it.");
  out.push(`Then log the outcome: node <plugin>/scripts/triage.mjs --run ${meta.runId} --outcomes '{"<reviewer>":{"confirmed":N,"rejected":N,"uncertain":N}}'`);
  return out.join("\n");
}
