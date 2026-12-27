"use client";

import { type MergeState } from "@gitdojo/shared-types";
import { Button, cn } from "@gitdojo/ui";
import { CircleCheck, FileWarning, TriangleAlert } from "lucide-react";
import { type ReactNode } from "react";
import { useRepositoryStore } from "@/features/repository";
import { useConflictEditorStore } from "../state/use-conflict-editor-store";

const FINISH: Record<MergeState["kind"], string> = {
  merge: "git commit",
  revert: "git revert --continue",
  "cherry-pick": "git cherry-pick --continue",
  rebase: "git rebase --continue",
};

function finishCommand(merge: MergeState): string {
  // `git cherry-pick -n` leaves the commit to the learner, so `--continue` has none to make.
  return merge.kind === "cherry-pick" && merge.noCommit ? "git commit" : FINISH[merge.kind];
}

/** What is happening, in a few words: "Merging feature into main", "Reverting abc1234 (...)"... */
function describeOperation(merge: MergeState, branch: string | null) {
  const target = <span className="font-mono text-fg">{branch ?? "HEAD"}</span>;
  const incoming = <span className="font-mono text-fg">{merge.branch}</span>;
  switch (merge.kind) {
    case "merge":
      return merge.squash ? (
        <>
          Squashing {incoming} into {target}.
        </>
      ) : (
        <>
          Merging {incoming} into {target}.
        </>
      );
    case "revert":
      return <>Reverting {incoming}.</>;
    case "cherry-pick":
      return (
        <>
          Cherry-picking {incoming} onto {target}.
        </>
      );
    case "rebase":
      return (
        <>
          Rebasing <span className="font-mono text-fg">{merge.rebase?.branch ?? "HEAD"}</span>:
          replaying {incoming}.
        </>
      );
  }
}

/** A merge that stopped before committing with nothing to resolve: `--no-commit` or `--squash`. */
function ReadyToCommitBanner({
  title,
  children,
  className,
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      role="status"
      aria-label={title}
      data-testid="conflict-banner"
      data-state="ready"
      className={cn(
        "mx-3 mt-3 flex animate-gd-enter flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-success/30 bg-success-soft px-4 py-2.5",
        className,
      )}
    >
      <p className="flex items-center gap-2 text-small font-semibold text-success">
        <CircleCheck className="size-4" aria-hidden="true" />
        {title}
      </p>
      <p className="text-small text-fg-secondary">{children}</p>
    </section>
  );
}

function commitsLeft(count: number): string {
  return `${String(count)} more commit${count === 1 ? "" : "s"}`;
}

/** A cherry-pick or revert in progress with nothing to resolve. */
function PickBanner({
  merge,
  branch,
  className,
}: {
  merge: MergeState;
  branch: string | null;
  className?: string;
}) {
  const command = (option: string) => (
    <code className="gd-code">{`git ${merge.kind} --${option}`}</code>
  );
  const name = merge.kind === "revert" ? "Revert" : "Cherry-pick";
  if (!merge.sequence) {
    return (
      <ReadyToCommitBanner title={`${name} not committed yet`} className={className}>
        Run <code className="gd-code">git commit</code> to finish, or {command("abort")} to cancel.
      </ReadyToCommitBanner>
    );
  }
  if (merge.sequence.paused) {
    return (
      <ReadyToCommitBanner title={`${name} in progress`} className={className}>
        {commitsLeft(merge.sequence.remaining)} to go. Run {command("continue")} to go on, or{" "}
        {command("abort")} to stop.
      </ReadyToCommitBanner>
    );
  }
  return (
    <ReadyToCommitBanner title={`${name}: nothing to change`} className={className}>
      {describeOperation(merge, branch)} Its changes are already here. Run {command("skip")} to go
      on, or {command("abort")} to undo the whole sequence.
    </ReadyToCommitBanner>
  );
}

/**
 * Shown while a merge (or a revert, cherry-pick or rebase step) is stopped for conflicts. Unresolved conflicts get a clear danger state with a button
 * per file; once every conflict is resolved it turns into a reminder to commit. Merges stopped by
 * `--no-commit` or `--squash` get the same reminder.
 */
export function ConflictBanner({ className }: { className?: string }) {
  const merge = useRepositoryStore((state) => state.repositoryState.merge);
  const conflicts = useRepositoryStore((state) => state.repositoryState.conflicts);
  const branch = useRepositoryStore((state) => state.repositoryState.currentBranch);
  const open = useConflictEditorStore((state) => state.open);
  const squashReady = useRepositoryStore(
    ({ repositoryState }) =>
      repositoryState.squashPending === true && repositoryState.stagedFiles.length > 0,
  );
  if (merge === null) {
    return squashReady ? (
      <ReadyToCommitBanner title="Squash staged" className={className}>
        Run <code className="gd-code">git commit</code> to record it as one ordinary commit.
      </ReadyToCommitBanner>
    ) : null;
  }
  if (conflicts.length === 0 && (merge.kind === "cherry-pick" || merge.kind === "revert")) {
    return <PickBanner merge={merge} branch={branch} className={className} />;
  }
  if (conflicts.length === 0) {
    return merge.kind === "merge" ? (
      <ReadyToCommitBanner title="Merge not committed yet" className={className}>
        {describeOperation(merge, branch)} Run <code className="gd-code">git commit</code> to
        finish, or <code className="gd-code">git merge --abort</code> to cancel.
      </ReadyToCommitBanner>
    ) : null;
  }

  const unresolved = conflicts.filter((conflict) => !conflict.resolved);
  const done = unresolved.length === 0;

  return (
    <section
      role={done ? "status" : "alert"}
      aria-label={done ? "Conflicts resolved" : "Conflict detected"}
      data-testid="conflict-banner"
      data-state={done ? "resolved" : "conflicted"}
      className={cn(
        "mx-3 mt-3 flex animate-gd-enter flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-4 py-2.5",
        done ? "border-success/30 bg-success-soft" : "border-danger/40 bg-danger-soft",
        className,
      )}
    >
      <p
        className={cn(
          "flex items-center gap-2 text-small font-semibold",
          done ? "text-success" : "text-danger",
        )}
      >
        {done ? (
          <CircleCheck className="size-4 animate-gd-check" aria-hidden="true" />
        ) : (
          <TriangleAlert className="size-4" aria-hidden="true" />
        )}
        {done ? "All conflicts resolved" : "Conflict detected"}
      </p>
      <p className="text-small text-fg-secondary">
        {done ? (
          <>
            Run <code className="gd-code">{finishCommand(merge)}</code> to finish.
          </>
        ) : (
          <>
            {describeOperation(merge, branch)}{" "}
            {merge.sequence && merge.sequence.remaining > 0
              ? `${commitsLeft(merge.sequence.remaining)} after this one. `
              : null}
            Edit {unresolved.length === 1 ? "this file" : "these files"}, then{" "}
            <code className="gd-code">git add</code> each one.
          </>
        )}
      </p>
      {done ? null : (
        <ul className="flex flex-wrap gap-2" aria-label="Conflicted files">
          {unresolved.map((conflict) => (
            <li key={conflict.path}>
              <Button
                size="sm"
                variant="danger"
                data-testid="open-conflict"
                data-path={conflict.path}
                onClick={() => {
                  open(conflict.path);
                }}
              >
                <FileWarning />
                <span className="font-mono">{conflict.path}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
