// Prepare a handoff without staging anything in the contributor's index.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [base, ...files] = process.argv.slice(2);
if (!base || !/^[a-f0-9]{40}$/.test(base)) throw new Error("Supply the full shared base SHA and any new, untracked files.");
const dir = mkdtempSync(join(tmpdir(), "linecall-patch-"));
try {
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, "index") };
  const git = (...args) => execFileSync("git", args, { env, encoding: "utf8" });
  // Include staged additions and deletions, then take the current working copy.
  git("read-tree", execFileSync("git", ["write-tree"], { encoding: "utf8" }).trim());
  git("add", "-u");
  if (files.length) git("--literal-pathspecs", "add", "--", ...files);
  const tree = git("write-tree").trim();
  console.error(`Base ${base}\nExpected tree ${tree}`);
  console.error(git("diff", "--stat", base, tree));
  execFileSync("git", ["diff", "--binary", "--no-ext-diff", "--no-textconv", base, tree], { env, stdio: "inherit" });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
