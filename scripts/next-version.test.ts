import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

const script = path.resolve("scripts/next-version.sh");

/** What the script prints in a repository that has these tags. */
function next(tags: string[], ...args: string[]) {
  return nextAfter(tags, [], ...args);
}

/** The same, with these commit messages after the tags. */
function nextAfter(tags: string[], commits: string[], ...args: string[]) {
  const dir = mkdtempSync(path.join(tmpdir(), "next-version-"));
  const git = (...command: string[]) =>
    execFileSync("git", command, { cwd: dir, stdio: "pipe" });
  try {
    git("init", "-q");
    const commit = (message: string) =>
      git(
        ...["-c", "user.name=t", "-c", "user.email=t@example.com"],
        ...["commit", "-q", "--allow-empty", "-m", message],
      );
    commit("feat: first");
    for (const tag of tags) git("tag", tag);
    for (const message of commits) commit(message);
    return execFileSync("sh", [script, ...args], {
      cwd: dir,
      stdio: "pipe",
    })
      .toString()
      .trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it("a full release raises the newest version", () => {
  expect(next(["v1.9.0", "v1.10.0"], "patch")).toBe("1.10.1");
  expect(next(["v1.10.0"], "minor")).toBe("1.11.0");
  expect(next(["v1.10.0"], "major")).toBe("2.0.0");
});

it("a beta counts up within its version", () => {
  expect(next(["v1.2.0"], "minor", "beta")).toBe("1.3.0-beta.1");
  expect(
    next(["v1.2.0", "v1.3.0-beta.9", "v1.3.0-beta.10"], "minor", "beta"),
  ).toBe("1.3.0-beta.11");
});

it("a version that has betas is not undercut", () => {
  expect(next(["v1.2.0", "v1.3.0-beta.2"], "patch", "beta")).toBe(
    "1.3.0-beta.3",
  );
  expect(next(["v1.2.0", "v1.3.0-beta.2"], "patch")).toBe("1.3.0");
  expect(next(["v1.2.0", "v1.3.0-beta.2"], "major")).toBe("2.0.0");
});

it("betas of a released version don't count", () => {
  expect(next(["v1.3.0-beta.2", "v1.3.0"], "patch")).toBe("1.3.1");
  expect(next(["v1.3.0-beta.2", "v1.3.0"], "patch", "beta")).toBe(
    "1.3.1-beta.1",
  );
});

it("other tags are ignored", () => {
  expect(next(["v1.2.0", "v9", "vnext", "v3.0.0-rc.1"], "patch")).toBe("1.2.1");
});

it("anything else is refused", () => {
  expect(() => next(["v1.0.0"], "huge")).toThrow();
  expect(() => next(["v1.0.0"], "patch", "alpha")).toThrow();
});

it("auto reads the commits since the last release", () => {
  expect(nextAfter(["v1.2.0"], ["fix: a", "docs: feat: b"], "auto")).toBe(
    "1.2.1",
  );
  expect(nextAfter(["v1.2.0"], ["fix: a", "feat(ui): b"], "auto")).toBe(
    "1.3.0",
  );
  expect(nextAfter(["v1.2.0"], ["fix!: a"], "auto")).toBe("1.3.0");
  expect(nextAfter(["v1.2.0"], ["fix: a\n\nBREAKING CHANGE: b"], "auto")).toBe(
    "1.3.0",
  );
  expect(nextAfter(["v1.2.0"], ["feat: a"], "auto", "beta")).toBe(
    "1.3.0-beta.1",
  );
  expect(
    nextAfter(["v1.2.0", "v2.0.0-beta.1"], ["fix: a"], "auto", "beta"),
  ).toBe("2.0.0-beta.2");
});
