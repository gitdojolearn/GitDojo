import git from "isomorphic-git";
import { learnerIdentity } from "../engine/config";
import { type GitContext } from "../engine/context";
import { formatDiffStat } from "../engine/diff";
import { failure, gitError, notARepository, success } from "../engine/errors";
import {
  type ConflictKind,
  type GitAbortMergeResult,
  type GitCommitResult,
  type GitMergeOptions,
  type GitMergeResult,
} from "../engine/git-engine";
import {
  clearMergeState,
  operationInProgressMessage,
  operationKind,
  readMergeState,
  writeMergeState,
  writeSquashMessage,
  type MergeConflictRecord,
} from "../engine/merge-state";
import { logHeadMove } from "../engine/reflog";
import {
  currentBranch,
  isRepository,
  moveHead,
  readCommitsFrom,
  resolveRefOrNull,
  shortOid,
} from "../engine/repository";
import { resolveCommitRef } from "../engine/refs";
import { resolveRevision } from "../engine/revisions";
import { readStatusEntries } from "../engine/status-matrix";
import { threeWay, threeWayOverwriteError } from "../engine/three-way";
import {
  applyWorkingTreeUpdates,
  overwriteError,
  readBlob,
  readBlobText,
  readTreeFiles,
  updatesFromTree,
} from "../engine/working-tree";
import { isValidBranchName } from "./branch";
import { formatCommit } from "./log";

export const MERGE_USAGE =
  "usage: git merge [--no-ff | --ff-only] [--squash] [--no-commit] <branch>\n   or: git merge (--continue | --abort)";

const SQUASHED = "Squash commit -- not updating HEAD";
const STOPPED = "Automatic merge went well; stopped before committing as requested";

export function conflictKind(
  conflict: Pick<MergeConflictRecord, "base" | "ours" | "theirs">,
): ConflictKind {
  if (conflict.ours === null) return "deleted by us";
  if (conflict.theirs === null) return "deleted by them";
  return conflict.base === null ? "both added" : "both modified";
}

async function textOf(ctx: GitContext, oid: string | undefined): Promise<string | null> {
  return oid === undefined ? null : readBlobText(ctx, oid);
}

/** What is being merged, which is how Git words the merge commit's message. */
type MergeSource = "branch" | "remote-tracking branch" | "tag" | "commit";

function mergeMessage(name: string, into: string | null, source: MergeSource = "branch"): string {
  return into === null || into === "main" || into === "master"
    ? `Merge ${source} '${name}'`
    : `Merge ${source} '${name}' into ${into}`;
}

/** A local branch first; then anything else that names a commit (`origin/main`, a tag, an id). */
async function resolveMergeSource(
  ctx: GitContext,
  name: string,
): Promise<{ oid: string; source: MergeSource } | null> {
  const branch = isValidBranchName(name) ? await resolveRefOrNull(ctx, `refs/heads/${name}`) : null;
  if (branch !== null) return { oid: branch, source: "branch" };
  if (/[~^@{}]/.test(name)) {
    const oid = await resolveRevision(ctx, name);
    return oid === null ? null : { oid, source: "commit" };
  }
  const tag = await resolveCommitRef(ctx, `refs/tags/${name}`);
  if (tag !== null) return { oid: tag, source: "tag" };
  const remote = await resolveCommitRef(ctx, `refs/remotes/${name}`);
  if (remote !== null) return { oid: remote, source: "remote-tracking branch" };
  const oid = await resolveRevision(ctx, name);
  return oid === null ? null : { oid, source: "commit" };
}

/** What Git puts in SQUASH_MSG: every commit being squashed, newest first, merges left out. */
async function squashMessage(ctx: GitContext, ours: string, theirs: string): Promise<string> {
  const known = new Set((await readCommitsFrom(ctx, [ours])).map((commit) => commit.oid));
  const squashed = (await readCommitsFrom(ctx, [theirs])).filter(
    (commit) => !known.has(commit.oid) && commit.parents.length < 2,
  );
  return [
    "Squashed commit of the following:",
    ...squashed.map((commit) => formatCommit(commit, "", false)),
  ].join("\n\n");
}

/** `git merge <branch>`. */
export async function runMerge(
  ctx: GitContext,
  name: string,
  options: GitMergeOptions = {},
): Promise<GitMergeResult> {
  if (name === "") {
    return failure(gitError("INVALID_ARGUMENT", `fatal: no branch to merge\n${MERGE_USAGE}`));
  }
  if (!(await isRepository(ctx))) return notARepository();
  const inProgress = await readMergeState(ctx);
  if (inProgress) {
    return failure(gitError("MERGE_IN_PROGRESS", operationInProgressMessage(inProgress)));
  }

  const resolved = await resolveMergeSource(ctx, name);
  if (resolved === null) {
    return failure(gitError("BRANCH_NOT_FOUND", `merge: ${name} - not something we can merge`));
  }
  const theirs = resolved.oid;

  const branch = await currentBranch(ctx);
  const ours = await resolveRefOrNull(ctx, "HEAD");
  if (
    ours !== null &&
    (ours === theirs ||
      (await git.isDescendent({
        fs: ctx.fs,
        dir: ctx.dir,
        oid: ours,
        ancestor: theirs,
        depth: -1,
      })))
  ) {
    return success(`Already up to date.${options.squash ? " (nothing to squash)" : ""}`, {
      type: "up-to-date",
      oid: ours,
    });
  }
  if (ours === null && (options.squash || options.noFastForward)) {
    return failure(
      gitError(
        "NO_COMMITS",
        options.squash
          ? "fatal: Squash commit into empty head not supported yet"
          : "fatal: Non-fast-forward commit does not make sense into an empty head",
      ),
    );
  }

  const status = new Map((await readStatusEntries(ctx)).map((entry) => [entry.path, entry]));
  const bases =
    ours === null
      ? []
      : ((await git.findMergeBase({ fs: ctx.fs, dir: ctx.dir, oids: [ours, theirs] })) as string[]);
  const base = bases[0] ?? null;

  if (options.fastForwardOnly && base !== ours) {
    return failure(gitError("NOT_FAST_FORWARD", "fatal: Not possible to fast-forward, aborting."));
  }

  const [baseTree, oursTree, theirsTree] = await Promise.all([
    readTreeFiles(ctx, base),
    readTreeFiles(ctx, ours),
    readTreeFiles(ctx, theirs),
  ]);

  // Fast-forward: the current branch has nothing of its own, so it simply moves up to theirs.
  if (base === ours && !options.noFastForward) {
    const paths = [...new Set([...oursTree.keys(), ...theirsTree.keys()])]
      .filter((path) => oursTree.get(path) !== theirsTree.get(path))
      .sort((a, b) => a.localeCompare(b));
    const problem = overwriteError("merge", paths, status, (path) => theirsTree.has(path));
    if (problem) return failure(problem);

    const changes = await Promise.all(
      paths.map(async (path) => ({
        path,
        before: await textOf(ctx, oursTree.get(path)),
        after: await textOf(ctx, theirsTree.get(path)),
      })),
    );
    await applyWorkingTreeUpdates(
      ctx,
      await updatesFromTree(paths, theirsTree, (oid) => readBlob(ctx, oid)),
    );
    const range = ours === null ? shortOid(theirs) : `${shortOid(ours)}..${shortOid(theirs)}`;
    const report = [`Updating ${range}`, "Fast-forward"];
    if (options.squash && ours !== null) {
      await writeSquashMessage(ctx, await squashMessage(ctx, ours, theirs));
      return success([...report, SQUASHED, ...formatDiffStat(changes)].join("\n"), {
        type: "squash",
      });
    }
    await moveHead(ctx, branch, theirs);
    await logHeadMove(ctx, {
      from: ours,
      to: theirs,
      message: `merge ${name}: Fast-forward`,
      branch,
    });
    return success([...report, ...formatDiffStat(changes)].join("\n"), {
      type: "fast-forward",
      oid: theirs,
    });
  }

  // Three-way merge: take each side's changes relative to the merge base.
  const merged = await threeWay(ctx, {
    base: baseTree,
    ours: oursTree,
    theirs: theirsTree,
    labels: { ours: "HEAD", theirs: name },
  });
  const problem = threeWayOverwriteError("merge", merged, status);
  if (problem) return failure(problem);
  await applyWorkingTreeUpdates(ctx, merged.updates);

  const message =
    options.squash && ours !== null
      ? await squashMessage(ctx, ours, theirs)
      : (options.message ?? mergeMessage(name, branch, resolved.source));
  if (options.squash) await writeSquashMessage(ctx, message);
  const conflicted = merged.conflicts.length > 0;
  if (conflicted || (options.noCommit && !options.squash)) {
    await writeMergeState(ctx, {
      kind: "merge",
      branch: name,
      theirs,
      ours: ours ?? theirs,
      message,
      conflicts: merged.conflicts,
      touched: merged.updates.map((update) => update.path),
      ...(options.squash ? { squash: true as const } : {}),
    });
  }
  if (conflicted) {
    const output = [
      ...merged.report,
      ...(options.squash ? [SQUASHED] : []),
      "Automatic merge failed; fix conflicts and then commit the result.",
    ].join("\n");
    return {
      ok: false,
      output,
      data: { type: "conflict", conflicts: merged.conflicts.map((conflict) => conflict.path) },
      error: gitError("MERGE_CONFLICT", output),
    };
  }

  if (options.squash) {
    return success([...merged.report, SQUASHED, STOPPED].join("\n"), { type: "squash" });
  }
  if (options.noCommit) {
    return success([...merged.report, STOPPED].join("\n"), { type: "stopped" });
  }

  const oid = await git.commit({
    fs: ctx.fs,
    dir: ctx.dir,
    message,
    author: await learnerIdentity(ctx),
    parent: ours === null ? [theirs] : [ours, theirs],
  });
  await logHeadMove(ctx, {
    from: ours,
    to: oid,
    message: `merge ${name}: Merge made by the 'ort' strategy.`,
    branch,
  });
  return success(
    [...merged.report, "Merge made by the 'ort' strategy.", ...formatDiffStat(merged.changes)].join(
      "\n",
    ),
    { type: "merge-commit", oid },
  );
}

/**
 * Puts every path a stopped operation touched back to HEAD's version and forgets the operation.
 * Shared by `git merge --abort`, `git revert --abort` and `git cherry-pick --abort`.
 */
export async function undoTouchedPaths(ctx: GitContext, touched: readonly string[]): Promise<void> {
  const head = await readTreeFiles(ctx, await resolveRefOrNull(ctx, "HEAD"));
  await applyWorkingTreeUpdates(
    ctx,
    await updatesFromTree(touched, head, (oid) => readBlob(ctx, oid)),
  );
  await clearMergeState(ctx);
}

/** `git merge --abort`: puts every path the merge touched back to HEAD's version. */
export async function runAbortMerge(ctx: GitContext): Promise<GitAbortMergeResult> {
  if (!(await isRepository(ctx))) return notARepository();
  const state = await readMergeState(ctx);
  // A squash has no MERGE_HEAD, so Git has nothing to abort, even with conflicts.
  if (!state || state.squash || operationKind(state) !== "merge") {
    return failure(gitError("NO_MERGE", "fatal: There is no merge to abort (MERGE_HEAD missing)."));
  }
  await undoTouchedPaths(ctx, state.touched);
  // Real `git merge --abort` is silent on success.
  return success("", { restoredPaths: state.touched });
}

/** `git merge --continue`: `git commit`, but only while a merge is in progress. */
export async function runContinueMerge(
  ctx: GitContext,
  commit: (ctx: GitContext) => Promise<GitCommitResult>,
): Promise<GitCommitResult> {
  if (!(await isRepository(ctx))) return notARepository();
  const state = await readMergeState(ctx);
  if (!state || state.squash || operationKind(state) !== "merge") {
    return failure(
      gitError("NO_MERGE", "fatal: There is no merge in progress (MERGE_HEAD missing)."),
    );
  }
  return commit(ctx);
}
