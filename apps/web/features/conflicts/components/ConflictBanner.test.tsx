import { EMPTY_REPOSITORY_STATE, type MergeState } from "@gitdojo/shared-types";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useRepositoryStore } from "@/features/repository";
import { ConflictBanner } from "./ConflictBanner";

function show(merge: MergeState, resolved: boolean) {
  useRepositoryStore.getState().setRepositoryState({
    ...EMPTY_REPOSITORY_STATE,
    initialized: true,
    currentBranch: merge.kind === "rebase" ? null : "main",
    merge,
    conflicts: [{ path: "app.js", ours: "a", theirs: "b", base: "c", resolved }],
  });
  return render(<ConflictBanner />);
}

describe("ConflictBanner", () => {
  it.each([
    [{ kind: "merge", branch: "feature/login", oid: "a" }, "Merging feature/login into main."],
    [
      { kind: "revert", branch: "abc1234 (Add dark mode)", oid: "a" },
      "Reverting abc1234 (Add dark mode).",
    ],
    [
      { kind: "cherry-pick", branch: "abc1234 (Fix typo)", oid: "a" },
      "Cherry-picking abc1234 (Fix typo) onto main.",
    ],
    [
      {
        kind: "rebase",
        branch: "abc1234 (Add search)",
        oid: "a",
        rebase: { branch: "feature", onto: "b", remaining: 1 },
      },
      "Rebasing feature: replaying abc1234 (Add search).",
    ],
  ] as const)("describes a stopped %s", (merge, text) => {
    show(merge, false);
    expect(screen.getByRole("alert")).toHaveTextContent(text);
  });

  it.each([
    ["merge", "git commit"],
    ["revert", "git revert --continue"],
    ["cherry-pick", "git cherry-pick --continue"],
    ["rebase", "git rebase --continue"],
  ] as const)("tells how to finish a %s once everything is resolved", (kind, command) => {
    show({ kind, branch: "x", oid: "a" }, true);
    expect(screen.getByRole("status")).toHaveTextContent(`Run ${command} to finish.`);
  });

  it("counts the commits after a conflict, and finishes cherry-pick -n with a commit", () => {
    const { unmount } = show(
      { kind: "cherry-pick", branch: "x", oid: "a", sequence: { remaining: 2 } },
      false,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("2 more commits after this one.");
    unmount();
    show({ kind: "cherry-pick", branch: "x", oid: "a", noCommit: true }, true);
    expect(screen.getByRole("status")).toHaveTextContent("Run git commit to finish.");
  });

  it.each([
    [
      { kind: "cherry-pick", branch: "x", oid: "a", sequence: { remaining: 1, paused: true } },
      "1 more commit to go. Run git cherry-pick --continue to go on, or git cherry-pick --abort",
    ],
    [
      { kind: "revert", branch: "x", oid: "a", sequence: { remaining: 1 } },
      "Its changes are already here. Run git revert --skip to go on",
    ],
    [
      { kind: "revert", branch: "x", oid: "a", noCommit: true },
      "Run git commit to finish, or git revert --abort to cancel.",
    ],
  ] as const)("says how to go on without conflicts: %j", (merge, text) => {
    useRepositoryStore.getState().setRepositoryState({
      ...EMPTY_REPOSITORY_STATE,
      initialized: true,
      currentBranch: "main",
      merge,
    });
    render(<ConflictBanner />);
    expect(screen.getByRole("status")).toHaveTextContent(text);
  });

  it("describes a conflicted squash", () => {
    show({ kind: "merge", branch: "feature/login", oid: "a", squash: true }, false);
    expect(screen.getByRole("alert")).toHaveTextContent("Squashing feature/login into main.");
  });

  it("reminds to commit a merge stopped by --no-commit", () => {
    useRepositoryStore.getState().setRepositoryState({
      ...EMPTY_REPOSITORY_STATE,
      initialized: true,
      currentBranch: "main",
      merge: { kind: "merge", branch: "feature/login", oid: "a" },
    });
    render(<ConflictBanner />);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Merging feature/login into main. Run git commit to finish, or git merge --abort to cancel.",
    );
  });

  it("reminds to commit a staged squash, while something is staged", () => {
    const squashed = {
      ...EMPTY_REPOSITORY_STATE,
      initialized: true,
      currentBranch: "main",
      squashPending: true as const,
    };
    useRepositoryStore.getState().setRepositoryState({
      ...squashed,
      stagedFiles: [{ path: "app.js", status: "staged", change: "added" }],
    });
    const { container, unmount } = render(<ConflictBanner />);
    expect(container).toHaveTextContent("Squash stagedRun git commit");
    unmount();
    useRepositoryStore.getState().setRepositoryState(squashed);
    expect(render(<ConflictBanner />).container).toBeEmptyDOMElement();
  });

  it("stays hidden while a rebase is stopped with nothing to resolve", () => {
    useRepositoryStore.getState().setRepositoryState({
      ...EMPTY_REPOSITORY_STATE,
      initialized: true,
      merge: { kind: "rebase", branch: "abc1234 (Add search)", oid: "a" },
    });
    expect(render(<ConflictBanner />).container).toBeEmptyDOMElement();
  });
});
