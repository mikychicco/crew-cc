import { readFileSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

export const PLUGIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const REVIEW_SCHEMA = join(PLUGIN_ROOT, "schemas", "review-output.schema.json");

export function userConfigPath() {
  return process.env.CREW_CONFIG || join(homedir(), ".config", "crew", "config.json");
}

export function dataDir() {
  return resolve(process.env.CREW_DATA_DIR || join(homedir(), ".claude", "crew"));
}

export function expandHome(p) {
  if (typeof p !== "string") return p;
  if (p === "~") return homedir();
  return p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

export function readUserConfig() {
  const path = userConfigPath();
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`invalid JSON in ${path}: ${error.message}`);
  }
}

export function loadConfig() {
  const defaults = JSON.parse(readFileSync(join(PLUGIN_ROOT, "config.default.json"), "utf8"));
  const overrides = readUserConfig();
  const cfg = { ...defaults, ...overrides };
  cfg.planReviewModel = overrides.planReviewModel ?? overrides.backgroundReviewModel ?? cfg.planReviewModel;
  cfg.criticalReviewModel = overrides.criticalReviewModel ?? overrides.reviewModel ?? cfg.criticalReviewModel;
  cfg.deepAlternateModel = overrides.deepAlternateModel ?? overrides.reviewModel ?? cfg.deepAlternateModel;
  cfg.codexPath = expandHome(cfg.codexPath);
  cfg.relayPath = expandHome(cfg.relayPath);
  cfg.openrouterKeyFile = expandHome(cfg.openrouterKeyFile);
  cfg.nvidiaKeyFile = expandHome(cfg.nvidiaKeyFile);
  return cfg;
}

export function parseReviewer(spec) {
  if (typeof spec !== "string" || !spec.trim()) throw new Error("reviewer spec must be a non-empty string");
  if (spec === "codex") spec = "codex:gpt-6.3-astra";
  if (spec.startsWith("codex:")) {
    const match = /^codex:([\w.-]+)(?:@(low|medium|high|xhigh|max|ultra))?$/.exec(spec);
    if (!match) throw new Error(`invalid Codex reviewer "${spec}": use codex:<model>@<effort>`);
    const [, model, effort = model === "gpt-6.3-astra" ? "medium" : "high"] = match;
    return { kind: "codex", model, effort, id: `codex:${model}@${effort}` };
  }
  if (spec.startsWith("nvidia:")) {
    const match = /^nvidia:([\w.-]+\/[\w.-]+)(?:@(low|high|max))?$/.exec(spec);
    if (!match) throw new Error(`invalid NVIDIA reviewer "${spec}": use nvidia:<publisher>/<model>[@low|high|max]`);
    const [, model, effort] = match;
    return { kind: "nvidia", model, effort, id: spec };
  }
  const match = /^(openrouter|cursor):(.+)$/.exec(spec);
  if (!match && spec.includes(":")) throw new Error(`unknown reviewer spec "${spec}"`);
  const [, kind, model] = match ?? [null, "cursor", spec];
  return { kind, model, id: `${kind}:${model}` };
}

export function apiProvider(kind, cfg) {
  if (kind === "openrouter") return { name: "OpenRouter", baseUrl: cfg.openrouterBaseUrl, keyName: "OPENROUTER_API_KEY", keyFile: cfg.openrouterKeyFile, options: { temperature: 0.2 } };
  if (kind === "nvidia") return { name: "NVIDIA", baseUrl: "https://integrate.api.nvidia.com/v1", keyName: "NVIDIA_API_KEY", keyFile: cfg.nvidiaKeyFile, options: { max_tokens: 8192 }, pollStatus: true };
  return null;
}

export function readPrompt(name) {
  return readFileSync(join(PLUGIN_ROOT, "prompts", `${name}.md`), "utf8");
}

export function readSchemaText() {
  return readFileSync(REVIEW_SCHEMA, "utf8");
}

export function timestamp(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, "-");
}
