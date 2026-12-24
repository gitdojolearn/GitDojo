import { runCommandLine } from "@gitdojo/command-parser";
import { createGitEngine, createLightningFs, WorkspaceFileSystem } from "@gitdojo/git-engine";
import { createRepositoryStateReader } from "@gitdojo/repository-state";
import { type GitEducationalError } from "@gitdojo/shared-types";
import { beforeEach, describe, expect, it } from "vitest";
import { EDUCATIONAL_CODES, explainCommand } from "./explain";
import { closestMatches, editDistance } from "./suggest";

const WS = "errors";
let counter = 0;
let files: WorkspaceFileSystem;
let run: (command: string) => Promise<GitEducationalError | null>;

beforeEach(async () => {
  counter += 1;
  const fs = createLightningFs(`errors-${String(counter)}`, { wipe: true });
  files = new WorkspaceFileSystem(fs);
  await files.createWorkspace(WS);
  await files.writeFile(WS, "README.md", "# Shop\n");
  const gitFor = (id: string) => createGitEngine({ fs, workspaceId: id });
  const reader = createRepositoryStateReader(gitFor);
  run = async (command) => {
    const result = await runCommandLine(command, { workspaceId: WS, git: gitFor(WS) });
    return explainCommand({ command, ...result, repository: await reader.read(WS) });
  };
});

async function firstCommit() {
  await run("git init");
  await run("git add README.md");
  await run('git commit -m "Initial commit"');
}

describe("explainCommand", () => {
  it("says nothing about ordinary successful commands", async () => {
    expect(await run("git init")).toBeNull();
    expect(await run("git status")).toBeNull();
  });

  it("explains a missing repository, keeping Git's own message", async () => {
    const explanation = await run("git status");
    expect(explanation).toMatchObject({
      code: "NOT_A_REPOSITORY",
      severity: "error",
      terminalMessage: "fatal: not a git repository (or any of the parent directories): .git",
      learnMore: { course: "git-basics", lesson: "git-init" },
    });
    expect(explanation?.hints).toContain("Run `git init` to turn this folder into a repository.");
  });

  it("names the learner's own unstaged and untracked files when nothing is staged", async () => {
    await firstCommit();
    await files.writeFile(WS, "README.md", "# Shop v2\n");
    await files.writeFile(WS, "cart.js", "x\n");
    const explanation = await run('git commit -m "x"');
    expect(explanation?.code).toBe("NOTHING_TO_COMMIT");
    expect(explanation?.possibleCauses).toEqual([
      "You changed `README.md` but did not stage it.",
      "`cart.js` is untracked: Git is not including it yet.",
    ]);
  });

  it("suggests the branch the learner probably meant", async () => {
    await firstCommit();
    await run("git branch feature/login");
    const explanation = await run("git switch feature/logn");
    expect(explanation?.code).toBe("UNKNOWN_BRANCH");
    expect(explanation?.possibleCauses?.[0]).toBe("Did you mean `feature/login`?");
    expect(explanation?.possibleCauses?.[1]).toBe(
      "This repository's branches are `feature/login`, `main`.",
    );
  });

  it("explains switching to a commit instead of a branch", async () => {
    await firstCommit();
    const explanation = await run("git switch HEAD");
    expect(explanation?.title).toBe("That is a commit, not a branch");
    expect(explanation?.hints?.[0]).toBe(
      "To look around at that commit, run `git switch --detach HEAD`.",
    );
  });

  it("explains uncommitted changes in the way, listing the files", async () => {
    await firstCommit();
    await run("git switch -c other");
    await files.writeFile(WS, "README.md", "# Other\n");
    await run("git add .");
    await run('git commit -m "Other"');
    await run("git switch main");
    await files.writeFile(WS, "README.md", "# Local\n");
    const explanation = await run("git switch other");
    expect(explanation).toMatchObject({ code: "UNSTAGED_CHANGES" });
    expect(explanation?.explanation).toContain("switching branches would overwrite work");
    expect(explanation?.possibleCauses).toEqual(["`README.md` has changes that would be lost."]);
  });

  it("explains a conflict for the operation that stopped", async () => {
    await firstCommit();
    await run("git switch -c other");
    await files.writeFile(WS, "README.md", "# Theirs\n");
    await run("git add .");
    await run('git commit -m "Theirs"');
    await run("git switch main");
    await files.writeFile(WS, "README.md", "# Ours\n");
    await run("git add .");
    await run('git commit -m "Ours"');
    const merge = await run("git merge other");
    expect(merge?.code).toBe("MERGE_CONFLICT");
    expect(merge?.possibleCauses).toEqual(["In conflict: `README.md`."]);
    expect(merge?.hints?.[2]).toBe(
      "Then finish with `git commit` (or give up with `git merge --abort`).",
    );
    // Trying something else meanwhile explains the operation in progress.
    expect((await run("git rebase other"))?.code).toBe("OPERATION_IN_PROGRESS");
    expect((await run("git commit -m done"))?.code).toBe("UNRESOLVED_CONFLICTS");
  });

  it("explains squash and no-commit merges", async () => {
    await firstCommit();
    await run("git switch -c other");
    await files.writeFile(WS, "README.md", "# Theirs\n");
    await run("git add .");
    await run('git commit -m "Theirs"');
    await run("git switch main");
    await files.writeFile(WS, "main.txt", "m\n");
    await run("git add .");
    await run('git commit -m "Main"');

    const options = await run("git merge --squash --no-ff other");
    expect(options?.code).toBe("INCOMPATIBLE_OPTIONS");
    expect(options?.learnMore?.lesson).toBe("squash-merge");
    expect((await run("git reset --soft --hard"))?.learnMore).toBeUndefined();

    expect(await run("git merge --no-commit other")).toBeNull();
    const pending = await run("git switch other");
    expect(pending?.title).toBe("A merge is waiting to be committed");
    await run("git merge --abort");
    expect((await run("git merge --abort"))?.title).toBe("There is nothing to continue or abort");

    await run("git merge --squash other");
    expect((await run("git merge --abort"))?.title).toBe("A squash is not a merge in progress");
    await run('git commit -m "Squash"');
    expect((await run("git branch -d other"))?.hints?.[1]).toContain("Already squash-merged it?");

    // A squash that stops for conflicts cannot be aborted either.
    await run("git reset --hard HEAD~1");
    await files.writeFile(WS, "README.md", "# Ours\n");
    await run("git add .");
    await run('git commit -m "Ours"');
    expect((await run("git merge --squash other"))?.hints?.[2]).toBe(
      "Then finish with `git commit` (or give up with `git reset --hard`).",
    );
    for (const command of ["git restore README.md", "git checkout -- README.md"]) {
      const unmerged = await run(command);
      expect(unmerged?.code).toBe("UNMERGED_PATH");
      expect(unmerged?.hints?.[0]).toContain("`git reset --hard`");
      expect(unmerged?.hints?.[0]).not.toContain("--abort");
    }
    await run("git reset --hard");
    await run("git merge other");
    expect((await run("git restore README.md"))?.hints?.[0]).toContain("`git merge --abort`");
  });

  it("explains empty ranges and a sequence of picks that stopped", async () => {
    await firstCommit();
    await run("git switch -c feature");
    for (const [message, text] of [
      ["One", "one\n"],
      ["Two", "two\n"],
    ] as const) {
      await files.writeFile(WS, "README.md", text);
      await run(`git commit -am "${message}"`);
    }
    await run("git switch main");

    const empty = await run("git cherry-pick feature..main");
    expect(empty?.code).toBe("EMPTY_RANGE");
    expect(empty?.hints?.join("\n")).toContain("git cherry-pick main..feature");

    // Copied onto another commit: on its own parent, the copy could be the very same commit.
    await files.writeFile(WS, "main.txt", "main\n");
    await run("git add main.txt");
    await run('git commit -m "Main"');
    await run("git cherry-pick feature~1");
    const applied = await run("git cherry-pick main..feature");
    expect(applied?.code).toBe("EMPTY_COMMIT");
    expect(applied?.hints?.[0]).toContain("git cherry-pick --skip");
    const busy = await run("git cherry-pick feature");
    expect(busy?.code).toBe("OPERATION_IN_PROGRESS");
    expect(busy?.hints?.join("\n")).toContain("git cherry-pick --skip");
    await run("git cherry-pick --abort");

    await files.writeFile(WS, "README.md", "mine\n");
    await run('git commit -am "Mine"');
    const conflict = await run("git cherry-pick feature~2..feature");
    expect(conflict?.code).toBe("MERGE_CONFLICT");
    expect(conflict?.hints?.join("\n")).toContain("1 more commit is waiting after this one.");
    await run("git cherry-pick --abort");

    const staged = await run("git cherry-pick -n feature");
    expect(staged?.hints?.join("\n")).toContain("git reset --hard");
    expect(staged?.hints?.join("\n")).not.toContain("--continue");
  });

  it("notices a detached HEAD and commits left behind", async () => {
    await firstCommit();
    const detached = await run("git switch --detach HEAD");
    expect(detached).toMatchObject({ code: "DETACHED_HEAD", severity: "notice" });
    await files.writeFile(WS, "lab.txt", "x\n");
    await run("git add lab.txt");
    await run('git commit -m "Experiment"');
    const leaving = await run("git switch main");
    expect(leaving).toMatchObject({ code: "COMMITS_LEFT_BEHIND", severity: "notice" });
    expect(leaving?.hints?.[0]).toMatch(
      /^Keep them by creating a branch: `git branch <new-branch-name> [0-9a-f]{7}`\.$/,
    );
  });

  it("explains commits that do not exist, and history that is too short", async () => {
    await firstCommit();
    const tooFar = await run("git reset HEAD~3");
    expect(tooFar?.code).toBe("INVALID_COMMIT");
    expect(tooFar?.possibleCauses).toContain(
      "`HEAD~3` goes back further than the history does (1 commit).",
    );
  });

  it("covers the rest of the requested codes", async () => {
    await firstCommit();
    expect((await run("git branch main"))?.code).toBe("BRANCH_ALREADY_EXISTS");
    expect((await run("git add READM.md"))?.code).toBe("PATH_NOT_FOUND");
    expect((await run("git add READM.md"))?.possibleCauses?.[0]).toBe("Did you mean `README.md`?");
    await run("git switch -c side");
    await files.writeFile(WS, "side.txt", "s\n");
    await run("git add side.txt");
    await run('git commit -m "Side"');
    await run("git switch main");
    await files.writeFile(WS, "main.txt", "m\n");
    await run("git add main.txt");
    await run('git commit -m "Main"');
    expect((await run("git merge --ff-only side"))?.code).toBe("NON_FAST_FORWARD");
    expect((await run("git branch -d side"))?.code).toBe("BRANCH_NOT_MERGED");
    expect((await run("git stash pop"))?.code).toBe("NO_STASH");
  });

  it("explains parser errors and the sandbox", async () => {
    expect(await run("ls -la")).toMatchObject({
      code: "COMMAND_NOT_FOUND",
      hints: ["The Files panel and the editor's explorer show every file."],
    });
    const typo = await run("git stauts");
    expect(typo?.code).toBe("UNKNOWN_GIT_COMMAND");
    expect(typo?.possibleCauses).toEqual(["Did you mean `status`?"]);
    // A real command a later version will run gets a "not yet" (none is pending right now).
    const planned = explainCommand({
      command: "git frob",
      ok: false,
      output: "git: 'frob' is not available in GitDojo yet.",
      errorCode: "UNSUPPORTED_GIT_COMMAND",
    });
    expect(planned?.title).toBe("GitDojo does not support that command yet");
    // `git clone` runs now: in a folder with files, it says why it cannot clone there.
    const clone = await run("git clone gitdojo://simulated/origin.git");
    expect(clone?.code).toBe("CLONE_DESTINATION_NOT_EMPTY");
    expect(clone?.possibleCauses).toEqual(["The folder already has files in it."]);
    expect((await run("git status --short"))?.code).toBe("UNSUPPORTED_OPTION");
    expect((await run("git commit -m"))?.code).toBe("MISSING_VALUE");
    expect((await run('git commit -m "oops'))?.code).toBe("UNCLOSED_QUOTE");
    expect(await run("git init")).toBeNull();
    // Without -m, Git opens the editor once there is something to commit; a blank -m is refused.
    expect((await run("git commit"))?.code).toBe("NOTHING_TO_COMMIT");
    expect((await run('git commit -m "  "'))?.code).toBe("COMMIT_MESSAGE_REQUIRED");
  });

  it("explains invalid log patterns and dates in plain words", async () => {
    await firstCommit();
    const pattern = await run("git log --grep='['");
    expect(pattern).toMatchObject({
      code: "INVALID_LOG_FILTER",
      title: "Git could not read that history filter",
    });
    expect(pattern?.explanation).toContain("regular expression");
    const date = await run("git log --since=not-a-date");
    expect(date?.code).toBe("INVALID_LOG_FILTER");
    expect(date?.explanation).toContain("real date");
  });

  it("explains tags, remotes and interactive rebases", () => {
    const explain = (errorCode: string, output = "") =>
      explainCommand({ command: "git x", ok: false, output, errorCode })?.code;
    expect(explain("TAG_EXISTS", "fatal: tag 'v1' already exists")).toBe("TAG_ALREADY_EXISTS");
    expect(explain("TAG_NOT_FOUND")).toBe("UNKNOWN_TAG");
    expect(explain("REMOTE_NOT_FOUND")).toBe("UNKNOWN_REMOTE");
    expect(explain("NO_UPSTREAM")).toBe("NO_UPSTREAM");
    expect(explain("PUSH_REJECTED")).toBe("PUSH_REJECTED");
    expect(explain("DIVERGENT_BRANCHES")).toBe("DIVERGENT_BRANCHES");
    expect(explain("EDITOR_OPEN")).toBe("EDITOR_OPEN");
    expect(explain("INVALID_TODO")).toBe("INVALID_REBASE_TODO");
    const rejected = explainCommand({
      command: "git push",
      ok: false,
      output: "",
      errorCode: "PUSH_REJECTED",
    });
    expect(rejected?.learnMore?.lesson).toBe("sync-with-remote");
  });

  it("has an explanation for every educational code", () => {
    expect(EDUCATIONAL_CODES).toEqual(
      expect.arrayContaining([
        "NOT_A_REPOSITORY",
        "NOTHING_TO_COMMIT",
        "UNKNOWN_BRANCH",
        "UNSTAGED_CHANGES",
        "MERGE_CONFLICT",
        "DETACHED_HEAD",
        "NON_FAST_FORWARD",
        "INVALID_COMMIT",
        "BRANCH_ALREADY_EXISTS",
        "PATH_NOT_FOUND",
      ]),
    );
  });
});

describe("suggestions", () => {
  it("measures edit distance", () => {
    expect(editDistance("main", "mian")).toBe(2);
    expect(editDistance("status", "stauts")).toBe(2);
    expect(editDistance("", "abc")).toBe(3);
  });

  it("finds close candidates, ignoring case, and nothing for unrelated words", () => {
    expect(closestMatches("Main", ["main", "develop"])).toEqual(["main"]);
    expect(closestMatches("xyz", ["main", "develop"])).toEqual([]);
  });
});
