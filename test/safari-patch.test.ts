import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

it("hands off the working copy and named additions without staging or sending private files", () => {
  const cwd = mkdtempSync(join(tmpdir(), "linecall-handoff-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    git("init", "-q", "-b", "main");
    writeFileSync(join(cwd, "tracked"), "base");
    git("add", "tracked");
    const base = git("write-tree");
    writeFileSync(join(cwd, "tracked"), "working");
    writeFileSync(join(cwd, "added"), "new");
    writeFileSync(join(cwd, ".env.local"), "secret");
    const patch = execFileSync(process.execPath, [resolve("scripts/safari-patch.mjs"), base, "added"],
      { cwd, encoding: "utf8", stdio: "pipe" });
    expect(patch).toContain("+working");
    expect(patch).toContain("+new");
    expect(patch).not.toContain("secret");
    expect(git("write-tree")).toBe(base);
    execFileSync("git", ["apply", "--cached"], { cwd, input: patch });
    expect(git("show", ":added")).toBe("new");
    expect(git("show", ":tracked")).toBe("working");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
