import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { collectContext, treeFingerprint } from "../scripts/lib/git.mjs";

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "crew-git-"));
  const g = (...args) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  g("init", "-q", "-b", "main");
  g("config", "user.email", "t@t");
  g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src/a.js"), "export const a = 1;\n");
  g("add", ".");
  g("commit", "-q", "-m", "init");
  return { dir, g };
}

test("uncommitted: tracked diff + untracked file contents", () => {
  const { dir } = repo();
  writeFileSync(join(dir, "src/a.js"), "export const a = 2;\n");
  writeFileSync(join(dir, "src/new.js"), "export const n = 3;\n");
  const ctx = collectContext({ cwd: dir });
  assert.match(ctx.label, /uncommitted/);
  assert.match(ctx.text, /-export const a = 1;/);
  assert.match(ctx.text, /\+export const a = 2;/);
  assert.match(ctx.text, /untracked \(new\) file: src\/new\.js/);
  assert.match(ctx.text, /export const n = 3;/);
  assert.deepEqual(ctx.fileList.sort(), ["src/a.js", "src/new.js"]);
  assert.equal(ctx.truncated, false);
});

test("clean tree falls back to the last commit", () => {
  const { dir } = repo();
  const ctx = collectContext({ cwd: dir });
  assert.match(ctx.label, /last commit/);
  assert.match(ctx.text, /export const a = 1;/);
  assert.deepEqual(ctx.fileList, ["src/a.js"]);
});

test("--base reviews the branch including uncommitted work", () => {
  const { dir, g } = repo();
  g("checkout", "-q", "-b", "feat");
  writeFileSync(join(dir, "src/b.js"), "export const b = 1;\n");
  g("add", ".");
  g("commit", "-q", "-m", "b");
  writeFileSync(join(dir, "src/a.js"), "export const a = 9;\n");
  const ctx = collectContext({ cwd: dir, base: "main" });
  assert.match(ctx.label, /changes since main/);
  assert.match(ctx.text, /export const b = 1;/);
  assert.match(ctx.text, /export const a = 9;/);
  assert.throws(() => collectContext({ cwd: dir, base: "nope" }), /base ref not found/);
});

test("oversized change is listed, not inlined; binaries are skipped", () => {
  const { dir } = repo();
  writeFileSync(join(dir, "big.txt"), "x".repeat(4 * 1024));
  writeFileSync(join(dir, "bin.dat"), Buffer.from([0, 1, 2, 3]));
  const small = collectContext({ cwd: dir, maxContextKB: 1 });
  assert.equal(small.truncated, true);
  assert.match(small.text, /larger than 1 KB/);
  assert.match(small.text, /big\.txt/);
  const normal = collectContext({ cwd: dir });
  assert.match(normal.text, /bin\.dat \(binary, skipped\)/);
});

test("non-git: error without --files, full contents with --files", () => {
  const dir = mkdtempSync(join(tmpdir(), "crew-nogit-"));
  writeFileSync(join(dir, "x.py"), "print('hi')\n");
  assert.throws(() => collectContext({ cwd: dir }), /not a git repository/);
  const ctx = collectContext({ cwd: dir, files: ["x.py"] });
  assert.match(ctx.label, /selected files/);
  assert.match(ctx.text, /print\('hi'\)/);
});

test("fingerprint detects edits to an already-dirty file and new files", () => {
  const { dir } = repo();
  writeFileSync(join(dir, "src/a.js"), "export const a = 2;\n");
  const f1 = treeFingerprint(dir);
  assert.equal(treeFingerprint(dir), f1, "stable when nothing changes");
  writeFileSync(join(dir, "src/a.js"), "export const a = 3;\n");
  const f2 = treeFingerprint(dir);
  assert.notEqual(f2, f1);
  writeFileSync(join(dir, "z.txt"), "z");
  assert.notEqual(treeFingerprint(dir), f2);
});
