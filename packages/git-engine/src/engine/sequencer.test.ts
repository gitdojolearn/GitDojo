import { describe, expect, it } from "vitest";
import { createTestWorkspace, type TestWorkspace } from "../test-utils/create-test-workspace";
import { createGitEngine } from "../index";

async function write(ws: TestWorkspace, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    await ws.files.writeFile(ws.workspaceId, path, content);
  }
}

async function commit(ws: TestWorkspace, message: string, files: Record<string, string>) {
  await write(ws, files);
  await ws.git.add(Object.keys(files));
  const result = await ws.git.commit({ message });
  expect(result.ok, result.output).toBe(true);
  return result.data?.oid ?? "";
}

const read = (ws: TestWorkspace, path: string) => ws.files.readFile(ws.workspaceId, path);
const exists = (ws: TestWorkspace, path: string) => ws.files.exists(ws.workspaceId, path);
const messages = async (ws: TestWorkspace) =>
  (await ws.git.snapshot()).commits.map((entry) => entry.message.split("\n")[0]);
const merge = async (ws: TestWorkspace) => (await ws.git.snapshot()).merge;
const head = async (ws: TestWorkspace) => (await ws.git.snapshot()).commits[0]?.oid ?? "";

/**
 * main: init. feature: c1..c4, each adding a file; c2 also edits shared.txt, which conflicts when
 * main edited it too.
 */
async function repo({ conflict = false } = {}) {
  const ws = await createTestWorkspace();
  await ws.git.init();
  await commit(ws, "init", { "shared.txt": "base\n", "other.txt": "other\n" });
  await ws.git.createAndSwitchBranch("feature");
  const c1 = await commit(ws, "c1", { "f1.txt": "1\n" });
  const c2 = await commit(ws, "c2", { "f2.txt": "2\n", "shared.txt": "feature\n" });
  const c3 = await commit(ws, "c3", { "f3.txt": "3\n" });
  const c4 = await commit(ws, "c4", { "f4.txt": "4\n" });
  await ws.git.switchBranch("main");
  if (conflict) await commit(ws, "main edit", { "shared.txt": "main\n" });
  return { ws, c1, c2, c3, c4, start: await head(ws) };
}

/** A pick of c1..c4 that stopped at c2. */
async function stopped(options?: Parameters<TestWorkspace["git"]["cherryPick"]>[1]) {
  const setup = await repo({ conflict: true });
  const result = await setup.ws.git.cherryPick(["main..feature"], options);
  expect(result.error?.code, result.output).toBe("MERGE_CONFLICT");
  return { ...setup, result };
}

async function resolve(ws: TestWorkspace, content = "both\n") {
  await write(ws, { "shared.txt": content });
  await ws.git.add(["shared.txt"]);
}

describe("several commits and ranges", () => {
  it("picks separate commits in the order typed", async () => {
    const { ws } = await repo();
    const result = await ws.git.cherryPick(["feature", "feature~3"]);
    expect(result.ok, result.output).toBe(true);
    expect(result.output).toMatch(
      /^\[main [0-9a-f]{7}\] c4\n Date: .+\n 1 file changed, 1 insertion\(\+\)\n create mode 100644 f4\.txt\n\[main [0-9a-f]{7}\] c1\n Date: /,
    );
    expect(await messages(ws)).toEqual(["c1", "c4", "init"]);
    expect(await merge(ws)).toBeNull();
    expect((await ws.git.reflog()).data?.entries[1]?.message).toBe("cherry-pick: c4");
  });

  it("picks a range oldest first, without its left end unless ^ includes it", async () => {
    const { ws } = await repo();
    expect((await ws.git.cherryPick(["feature~3..feature~1"])).ok).toBe(true);
    expect(await messages(ws)).toEqual(["c3", "c2", "init"]);

    const other = await repo();
    expect((await other.ws.git.cherryPick(["feature~2^..feature~1"])).ok).toBe(true);
    expect(await messages(other.ws)).toEqual(["c3", "c2", "init"]);
  });

  it("treats everything typed next to a range as one set, and supports a...b", async () => {
    const { ws } = await repo();
    expect((await ws.git.cherryPick(["feature~2..feature", "main..feature~3"])).ok).toBe(true);
    expect(await messages(ws)).toEqual(["c4", "c3", "init"]);

    const other = await repo();
    expect((await other.ws.git.cherryPick(["main...feature~2"])).ok).toBe(true);
    expect(await messages(other.ws)).toEqual(["c2", "c1", "init"]);
  });

  it("reverts a range newest first and separate commits as typed", async () => {
    const { ws } = await repo();
    await ws.git.switchBranch("feature");
    const result = await ws.git.revert(["HEAD~3..HEAD~1"]);
    expect(result.ok, result.output).toBe(true);
    expect((await messages(ws)).slice(0, 2)).toEqual(['Revert "c2"', 'Revert "c3"']);
    expect(await exists(ws, "f2.txt")).toBe(false);
    expect(await exists(ws, "f4.txt")).toBe(true);

    const other = await repo();
    await other.ws.git.switchBranch("feature");
    await other.ws.git.revert([other.c1, other.c4]);
    expect((await messages(other.ws)).slice(0, 2)).toEqual(['Revert "c4"', 'Revert "c1"']);
  });

  it("changes nothing for empty ranges and unknown commits", async () => {
    const { ws, start } = await repo();
    const empty = await ws.git.cherryPick(["feature..main"]);
    expect(empty.error?.code).toBe("EMPTY_RANGE");
    expect(empty.output).toBe("error: empty commit set passed\nfatal: cherry-pick failed");
    expect((await ws.git.revert(["HEAD..HEAD"])).output).toBe(
      "error: empty commit set passed\nfatal: revert failed",
    );
    expect((await ws.git.cherryPick(["feature", "nope"])).output).toBe(
      "fatal: bad revision 'nope'",
    );
    expect((await ws.git.cherryPick(["nope..feature"])).output).toBe(
      "fatal: bad revision 'nope..feature'",
    );
    expect((await ws.git.cherryPick([])).error?.code).toBe("INVALID_ARGUMENT");
    expect(await head(ws)).toBe(start);
    expect(await merge(ws)).toBeNull();
  });
});

describe("a sequence that stops", () => {
  it("keeps earlier commits and reports what is in progress", async () => {
    const { ws, c2, result } = await stopped();
    expect(result.output).toContain(
      'hint: "git cherry-pick --continue".\nhint: You can instead skip this commit with "git cherry-pick --skip".\nhint: To abort',
    );
    expect(await messages(ws)).toEqual(["c1", "main edit", "init"]);
    expect(await merge(ws)).toMatchObject({
      kind: "cherry-pick",
      theirs: c2,
      sequence: { remaining: 2 },
    });
    expect((await ws.git.status()).output).toContain(
      [
        `You are currently cherry-picking commit ${c2.slice(0, 7)}.`,
        '  (fix conflicts and run "git cherry-pick --continue")',
        '  (use "git cherry-pick --skip" to skip this patch)',
        '  (use "git cherry-pick --abort" to cancel the cherry-pick operation)',
      ].join("\n"),
    );
  });

  it("resumes after a refresh, with a new engine on the same files", async () => {
    const { ws } = await stopped({ recordOrigin: true });
    const reloaded = createGitEngine({ fs: ws.fs, workspaceId: ws.workspaceId });
    expect((await reloaded.sequencer("cherry-pick", "continue")).error?.code).toBe(
      "UNRESOLVED_CONFLICTS",
    );
    await resolve(ws);
    const done = await reloaded.sequencer("cherry-pick", "continue");
    expect(done.ok, done.output).toBe(true);
    expect(done.output.match(/^\[main /gm)).toHaveLength(3);
    expect(await messages(ws)).toEqual(["c4", "c3", "c2", "c1", "main edit", "init"]);
    // `-x` applies to the commits after the stop too.
    for (const entry of (await ws.git.snapshot()).commits.slice(0, 4)) {
      expect(entry.message).toMatch(/\n\n\(cherry picked from commit [0-9a-f]{40}\)$/);
    }
    expect(await read(ws, "shared.txt")).toBe("both\n");
    expect(await merge(ws)).toBeNull();
  });

  it("--skip leaves out the stopped commit and applies the rest", async () => {
    const { ws } = await stopped();
    const result = await ws.git.sequencer("cherry-pick", "skip");
    expect(result.ok, result.output).toBe(true);
    expect(await messages(ws)).toEqual(["c4", "c3", "c1", "main edit", "init"]);
    expect(await read(ws, "shared.txt")).toBe("main\n");
    expect(await exists(ws, "f2.txt")).toBe(false);
    expect((await ws.git.status()).output).toContain("nothing to commit, working tree clean");
  });

  it("--abort returns to the commit before the sequence, keeping unrelated edits", async () => {
    const { ws, start } = await repo({ conflict: true });
    await write(ws, { "other.txt": "my edit\n" });
    await ws.git.cherryPick(["main..feature"]);
    expect(await merge(ws)).not.toBeNull();
    expect(await ws.git.sequencer("cherry-pick", "abort")).toMatchObject({ ok: true, output: "" });
    expect(await head(ws)).toBe(start);
    expect(await exists(ws, "f1.txt")).toBe(false);
    expect(await exists(ws, "f2.txt")).toBe(false);
    expect(await read(ws, "shared.txt")).toBe("main\n");
    expect(await read(ws, "other.txt")).toBe("my edit\n");
    expect(await merge(ws)).toBeNull();
    expect((await ws.git.reflog()).data?.entries[0]?.message).toBe(`reset: moving to ${start}`);
  });

  it("--abort refuses to lose edits to files the sequence committed", async () => {
    const { ws } = await stopped();
    await write(ws, { "f1.txt": "edited\n" });
    const result = await ws.git.sequencer("cherry-pick", "abort");
    expect(result.error?.code).toBe("LOCAL_CHANGES");
    expect(result.output).toContain("error: Entry 'f1.txt' not uptodate. Cannot merge.");
    expect(await read(ws, "f1.txt")).toBe("edited\n");
    expect((await merge(ws))?.sequence).toEqual({ remaining: 2 });
  });

  it("--skip keeps edits to files that earlier commits of the sequence changed", async () => {
    const { ws } = await stopped();
    await write(ws, { "f1.txt": "edited\n" });
    expect((await ws.git.sequencer("cherry-pick", "skip")).ok).toBe(true);
    expect(await read(ws, "f1.txt")).toBe("edited\n");
  });

  it("goes on after a plain git commit, which --skip and --abort then leave alone", async () => {
    const { ws } = await stopped();
    await resolve(ws);
    expect((await ws.git.commit({ message: "mine" })).ok).toBe(true);
    expect((await merge(ws))?.sequence).toEqual({ remaining: 2, paused: true });
    expect((await ws.git.status()).output).toContain(
      'Cherry-pick currently in progress.\n  (run "git cherry-pick --continue" to continue)',
    );
    expect((await ws.git.sequencer("cherry-pick", "skip")).output).toContain(
      "error: there is nothing to skip",
    );
    const done = await ws.git.sequencer("cherry-pick", "continue");
    expect(done.ok, done.output).toBe(true);
    expect(await messages(ws)).toEqual(["c4", "c3", "mine", "c1", "main edit", "init"]);

    const other = await stopped();
    await resolve(other.ws);
    await other.ws.git.commit({ message: "mine" });
    expect((await other.ws.git.sequencer("cherry-pick", "abort")).output).toBe(
      "warning: You seem to have moved HEAD. Not rewinding, check your HEAD!",
    );
    expect((await messages(other.ws))[0]).toBe("mine");
    expect(await merge(other.ws)).toBeNull();
  });

  it("goes on after git reset --hard gave up the stopped commit", async () => {
    const { ws } = await stopped();
    expect((await ws.git.reset({ mode: "hard" })).ok).toBe(true);
    expect((await merge(ws))?.sequence).toEqual({ remaining: 2, paused: true });
    expect((await ws.git.sequencer("cherry-pick", "continue")).ok).toBe(true);
    expect(await messages(ws)).toEqual(["c4", "c3", "c1", "main edit", "init"]);
  });

  it("stops at a commit that is already applied until it is skipped", async () => {
    const { ws, c1 } = await repo();
    // Copied onto another commit: on its own parent, the copy could be the very same commit.
    await commit(ws, "main", { "main.txt": "m\n" });
    await ws.git.cherryPick(c1);
    const result = await ws.git.cherryPick(["main..feature"]);
    expect(result.error?.code).toBe("EMPTY_COMMIT");
    expect(result.output).toContain("The previous cherry-pick is now empty");
    expect((await merge(ws))?.sequence).toEqual({ remaining: 3 });
    expect((await ws.git.sequencer("cherry-pick", "continue")).error?.code).toBe("EMPTY_COMMIT");
    expect((await ws.git.sequencer("cherry-pick", "skip")).ok).toBe(true);
    expect(await messages(ws)).toEqual(["c4", "c3", "c2", "c1", "main", "init"]);
  });

  it("keeps the sequence when a conflict is resolved to nothing", async () => {
    const { ws } = await repo({ conflict: true });
    await ws.git.switchBranch("feature");
    await commit(ws, "only shared", { "shared.txt": "again\n" });
    await commit(ws, "c6", { "f6.txt": "6\n" });
    await ws.git.switchBranch("main");
    await ws.git.cherryPick(["feature~2..feature"]);
    await resolve(ws, "main\n");
    expect((await ws.git.sequencer("cherry-pick", "continue")).error?.code).toBe("EMPTY_COMMIT");
    expect((await ws.git.sequencer("cherry-pick", "skip")).ok).toBe(true);
    expect((await messages(ws))[0]).toBe("c6");
  });

  it("waits for local changes in the way, then tries the same commit again", async () => {
    const { ws, start } = await repo();
    await write(ws, { "f3.txt": "untracked\n" });
    const result = await ws.git.cherryPick(["main..feature"]);
    expect(result.error?.code).toBe("LOCAL_CHANGES");
    expect(await read(ws, "f3.txt")).toBe("untracked\n");
    expect((await merge(ws))?.sequence).toEqual({ remaining: 2, paused: true });
    expect((await ws.git.sequencer("cherry-pick", "continue")).error?.code).toBe("LOCAL_CHANGES");
    // Stashing is allowed here: it is one way to get the changes out of the way.
    expect((await ws.git.stashPush({ includeUntracked: true })).ok).toBe(true);
    expect((await ws.git.sequencer("cherry-pick", "continue")).ok).toBe(true);
    expect(await messages(ws)).toEqual(["c4", "c3", "c2", "c1", "init"]);

    const first = await repo();
    await write(first.ws, { "f1.txt": "untracked\n" });
    expect((await first.ws.git.cherryPick(["main..feature"])).error?.code).toBe("LOCAL_CHANGES");
    expect(await merge(first.ws)).toBeNull();
    expect(await head(first.ws)).toBe(first.start);
    expect(start).not.toBe("");
  });

  it("skips a merge commit inside a range", async () => {
    const { ws } = await repo();
    await ws.git.switchBranch("feature");
    await ws.git.createAndSwitchBranch("side");
    await commit(ws, "side", { "side.txt": "s\n" });
    await ws.git.switchBranch("feature");
    await commit(ws, "c5", { "f5.txt": "5\n" });
    await ws.git.merge("side");
    await commit(ws, "c7", { "f7.txt": "7\n" });
    await ws.git.switchBranch("main");
    const result = await ws.git.cherryPick(["feature~2..feature"]);
    expect(result.output).toContain("is a merge but no -m option was given.");
    expect((await ws.git.sequencer("cherry-pick", "skip")).ok).toBe(true);
    expect(await messages(ws)).toEqual(["c7", "side", "init"]);
  });

  it("reverts through a conflict with --continue, --skip and --abort", async () => {
    const setup = async () => {
      const { ws } = await repo();
      await ws.git.switchBranch("feature");
      await commit(ws, "c5", { "shared.txt": "later\n" });
      const before = await head(ws);
      const result = await ws.git.revert(["HEAD~4..HEAD~1"]);
      expect(result.error?.code, result.output).toBe("MERGE_CONFLICT");
      expect(result.output).toContain('skip this commit with "git revert --skip"');
      return { ws, before };
    };
    const a = await setup();
    await resolve(a.ws);
    expect((await a.ws.git.sequencer("revert", "continue")).ok).toBe(true);
    expect((await messages(a.ws)).slice(0, 3)).toEqual([
      'Revert "c2"',
      'Revert "c3"',
      'Revert "c4"',
    ]);

    const b = await setup();
    expect(await b.ws.git.sequencer("revert", "skip")).toMatchObject({ ok: true, output: "" });
    expect((await messages(b.ws)).slice(0, 2)).toEqual(['Revert "c3"', 'Revert "c4"']);
    expect(await merge(b.ws)).toBeNull();

    const c = await setup();
    expect((await c.ws.git.sequencer("cherry-pick", "abort")).error?.code).toBe("NO_OPERATION");
    expect((await c.ws.git.sequencer("revert", "abort")).ok).toBe(true);
    expect(await head(c.ws)).toBe(c.before);
    expect(await read(c.ws, "shared.txt")).toBe("later\n");
  });
});

describe("--no-commit and -x", () => {
  it("stages several picks for one commit, prefilling the last message", async () => {
    const { ws, start } = await repo();
    expect(await ws.git.cherryPick(["main..feature"], { noCommit: true })).toMatchObject({
      ok: true,
      output: "",
    });
    expect(await head(ws)).toBe(start);
    expect(await merge(ws)).toBeNull();
    const staged = (await ws.git.snapshot()).entries.filter((entry) => entry.staged !== null);
    expect(staged.map((entry) => entry.path)).toEqual([
      "f1.txt",
      "f2.txt",
      "f3.txt",
      "f4.txt",
      "shared.txt",
    ]);
    await ws.git.commit({ message: "" });
    expect((await ws.git.snapshot()).editor?.content).toMatch(/^c4\n/);
    expect((await ws.git.closeEditor("combined")).ok).toBe(true);
    expect(await messages(ws)).toEqual(["combined", "init"]);
  });

  it("adds to what is already staged", async () => {
    const { ws, c2 } = await repo();
    await write(ws, { "mine.txt": "mine\n" });
    await ws.git.add(["mine.txt"]);
    expect((await ws.git.cherryPick(c2, { noCommit: true })).ok).toBe(true);
    await ws.git.commit({ message: "both" });
    expect(await exists(ws, "mine.txt")).toBe(true);
    expect(await read(ws, "shared.txt")).toBe("feature\n");
    expect((await ws.git.status()).output).toContain("nothing to commit");
  });

  it("collects reverts into one commit, or aborts them", async () => {
    const { ws } = await repo();
    await ws.git.switchBranch("feature");
    const before = await head(ws);
    expect((await ws.git.revert(["HEAD"], { noCommit: true })).ok).toBe(true);
    expect((await ws.git.revert(["HEAD~1"], { noCommit: true })).ok).toBe(true);
    expect(await merge(ws)).toMatchObject({ kind: "revert", noCommit: true });
    expect((await ws.git.commit({ message: "" })).ok).toBe(true);
    expect((await messages(ws)).slice(0, 2)).toEqual(['Revert "c3"', "c4"]);
    expect(await exists(ws, "f3.txt")).toBe(false);
    expect(await exists(ws, "f4.txt")).toBe(false);

    await ws.git.reset({ mode: "hard", commit: before });
    await ws.git.revert(["HEAD~2..HEAD"], { noCommit: true });
    expect((await ws.git.sequencer("revert", "abort")).ok).toBe(true);
    expect(await exists(ws, "f3.txt")).toBe(true);
    expect((await ws.git.status()).output).toContain("nothing to commit");
  });

  it("has no operation to continue after a single conflicted pick", async () => {
    const { ws, c2 } = await repo({ conflict: true });
    const result = await ws.git.cherryPick(c2, { noCommit: true });
    expect(result.error?.code).toBe("MERGE_CONFLICT");
    expect(result.output).toContain("hint: with 'git add <paths>' or 'git rm <paths>'");
    expect(result.output).not.toContain("--continue");
    expect((await ws.git.status()).output).not.toContain("currently");
    expect((await ws.git.sequencer("cherry-pick", "abort")).error?.code).toBe("NO_OPERATION");
    await resolve(ws);
    expect(await merge(ws)).toBeNull();
    expect((await ws.git.commit({ message: "resolved" })).ok).toBe(true);
  });

  it("goes on staging after a conflicted -n sequence is committed", async () => {
    const { ws } = await stopped({ noCommit: true });
    expect(await messages(ws)).toEqual(["main edit", "init"]);
    await resolve(ws);
    // As in Git, staged changes have to be committed first.
    expect((await ws.git.sequencer("cherry-pick", "continue")).error?.code).toBe("LOCAL_CHANGES");
    expect((await ws.git.commit({ message: "first half" })).ok).toBe(true);
    expect((await ws.git.sequencer("cherry-pick", "continue")).ok).toBe(true);
    expect(await messages(ws)).toEqual(["first half", "main edit", "init"]);
    expect(await exists(ws, "f4.txt")).toBe(true);
    expect(await merge(ws)).toBeNull();
  });

  it("aborts a conflicted -n sequence", async () => {
    const { ws, start } = await stopped({ noCommit: true });
    expect((await ws.git.sequencer("cherry-pick", "abort")).ok).toBe(true);
    expect(await head(ws)).toBe(start);
    expect(await exists(ws, "f1.txt")).toBe(false);
    expect((await ws.git.status()).output).toContain("nothing to commit");
  });

  it("-x names the original commit, joining existing trailers", async () => {
    const { ws, c1 } = await repo();
    await ws.git.switchBranch("feature");
    const signed = await commit(ws, "Signed\n\nSigned-off-by: A <a@x>", { "s.txt": "s\n" });
    await ws.git.switchBranch("main");
    await ws.git.cherryPick([c1, signed], { recordOrigin: true });
    const [second, first] = (await ws.git.snapshot()).commits;
    expect(first?.message).toBe(`c1\n\n(cherry picked from commit ${c1})`);
    expect(second?.message).toBe(
      `Signed\n\nSigned-off-by: A <a@x>\n(cherry picked from commit ${signed})`,
    );
  });
});
