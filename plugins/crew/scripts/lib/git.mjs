import { execFileSync } from "node:child_process";
import { readFileSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, relative, isAbsolute, resolve } from "node:path";

const MAX_BUFFER = 256 * 1024 * 1024;

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function tryGit(cwd, args) {
  try {
    return git(cwd, args);
  } catch {
    return null;
  }
}

export function repoRoot(cwd) {
  const out = tryGit(cwd, ["rev-parse", "--show-toplevel"]);
  return out ? out.trim() : null;
}

export function hasHead(root) {
  return tryGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"]) !== null;
}

export function untrackedFiles(root) {
  const out = tryGit(root, ["ls-files", "--others", "--exclude-standard", "-z"]) ?? "";
  return out.split("\0").filter(Boolean);
}

/**
 * Fingerprint of the working tree: porcelain status + tracked diff + untracked
 * file sizes/mtimes. Two equal fingerprints mean the reviewer changed nothing
 * git can see (including edits to files that were already dirty).
 */
export function treeFingerprint(root) {
  const h = createHash("sha256");
  h.update(tryGit(root, ["status", "--porcelain", "--untracked-files=all"]) ?? "");
  h.update("\0");
  h.update((hasHead(root) ? tryGit(root, ["diff", "--no-color", "--no-ext-diff", "HEAD"]) : tryGit(root, ["diff", "--no-color", "--cached"])) ?? "");
  for (const file of untrackedFiles(root)) {
    try {
      const st = statSync(join(root, file));
      h.update(`\0${file}:${st.size}:${st.mtimeMs}`);
    } catch {
      h.update(`\0${file}:gone`);
    }
  }
  return h.digest("hex");
}

function isProbablyBinary(path) {
  let fd;
  try {
    fd = openSync(path, "r");
    const buf = Buffer.alloc(8000);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).includes(0);
  } catch {
    return true;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function fileBlock(root, file, maxFileBytes, heading) {
  const abs = isAbsolute(file) ? file : join(root, file);
  let st;
  try {
    st = statSync(abs);
  } catch {
    return { text: `--- ${heading}: ${file} (not readable) ---\n`, omitted: true };
  }
  if (!st.isFile()) return { text: `--- ${heading}: ${file} (not a regular file) ---\n`, omitted: true };
  if (st.size > maxFileBytes) return { text: `--- ${heading}: ${file} (${st.size} bytes, too large to inline; open it yourself) ---\n`, omitted: true };
  if (isProbablyBinary(abs)) return { text: `--- ${heading}: ${file} (binary, skipped) ---\n`, omitted: true };
  return { text: `--- ${heading}: ${file} ---\n${readFileSync(abs, "utf8")}\n--- end ${file} ---\n`, omitted: false };
}

/**
 * Collect what the reviewer should look at.
 *  - files: explicit list (works without git) -> full contents
 *  - base: merge-base(base, HEAD) -> working tree, plus untracked files
 *  - default: HEAD -> working tree (staged + unstaged), plus untracked files;
 *    clean tree falls back to the last commit.
 */
export function collectContext({ cwd, base = null, files = null, maxContextKB = 200, maxUntrackedFileKB = 100 }) {
  const maxFileBytes = maxUntrackedFileKB * 1024;
  const root = repoRoot(cwd);

  if (files && files.length) {
    const workRoot = root || cwd;
    const rel = files.map((f) => {
      const abs = resolve(cwd, f);
      return relative(workRoot, abs) || f;
    });
    const blocks = rel.map((f) => fileBlock(workRoot, f, maxFileBytes, "file"));
    return finish({
      root: workRoot,
      label: `selected files (full contents, no diff): ${rel.join(", ")}`,
      stat: rel.join("\n"),
      parts: blocks,
      fileList: rel,
      maxContextKB,
    });
  }

  if (!root) {
    throw new Error("not a git repository: pass --files <a,b,...> to review specific files");
  }

  const head = hasHead(root);
  let label;
  let diffArgs; // what `git diff` compares against the working tree

  if (base) {
    if (tryGit(root, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]) === null) {
      throw new Error(`base ref not found: ${base}`);
    }
    const mergeBase = (tryGit(root, ["merge-base", base, "HEAD"]) ?? "").trim() || base;
    diffArgs = [mergeBase];
    label = `changes since ${base} (merge-base ${mergeBase.slice(0, 10)}), including uncommitted work`;
  } else if (head) {
    diffArgs = ["HEAD"];
    label = "uncommitted changes (staged, unstaged and untracked)";
  } else {
    diffArgs = ["--cached"];
    label = "repository without commits: staged and untracked files";
  }

  let diff = git(root, ["diff", "--no-color", "--no-ext-diff", ...diffArgs]);
  let stat = git(root, ["diff", "--stat", ...diffArgs]);
  let changed = git(root, ["diff", "--name-only", ...diffArgs]).split("\n").filter(Boolean);
  const untracked = untrackedFiles(root);

  if (!base && head && !diff.trim() && untracked.length === 0) {
    diff = git(root, ["show", "--no-color", "--no-ext-diff", "--format=commit %H%n%s%n", "HEAD"]);
    stat = git(root, ["show", "--stat", "--format=commit %H %s", "HEAD"]);
    changed = git(root, ["show", "--name-only", "--format=", "HEAD"]).split("\n").filter(Boolean);
    label = "last commit (working tree is clean)";
  }

  if (!diff.trim() && untracked.length === 0) {
    throw new Error("nothing to review: no changes found for this target");
  }

  const parts = [];
  if (diff.trim()) parts.push({ text: `--- git diff ---\n${diff}\n--- end git diff ---\n`, omitted: /^Binary files .* differ$/m.test(diff) });
  for (const file of untracked) parts.push(fileBlock(root, file, maxFileBytes, "untracked (new) file"));

  return finish({
    root,
    label,
    stat: [stat.trim(), untracked.length ? `untracked: ${untracked.join(", ")}` : ""].filter(Boolean).join("\n"),
    parts,
    fileList: [...new Set([...changed, ...untracked])],
    maxContextKB,
  });
}

function finish({ root, label, stat, parts, fileList, maxContextKB }) {
  let text = parts.map((part) => part.text).join("\n");
  let truncated = false;
  if (Buffer.byteLength(text, "utf8") > maxContextKB * 1024) {
    truncated = true;
    text = [
      `The full change is larger than ${maxContextKB} KB, so it is not inlined.`,
      "Open and read the files listed below yourself (you have read access to the repository) before judging.",
      "",
      "--- diffstat ---",
      stat,
      "--- changed files ---",
      ...fileList,
    ].join("\n");
  }
  return { root, label, stat, text, truncated, fileList, omittedFiles: parts.some((part) => part.omitted) };
}
