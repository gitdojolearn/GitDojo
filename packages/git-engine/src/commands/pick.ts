import { type GitEngineError } from "@gitdojo/shared-types";
import git from "isomorphic-git";
import { type GitContext } from "../engine/context";
import { formatChangeSummary } from "../engine/diff";
import { failure, gitError, notARepository, success } from "../engine/errors";
import { learnerIdentity } from "../engine/config";
import {
  type GitPickOptions,
  type GitPickResult,
  type GitSequencerAction,
} from "../engine/git-engine";
import {
  clearMergeState,
  concludesWithCommit,
  hasOnlyConflicts,
  operationInProgressMessage,
  operationKind,
  readMergeState,
  unresolvedConflicts,
  writeMergeState,
  writePreparedMessage,
  type AuthorRecord,
  type MergeStateRecord,
  type SequenceRecord,
} from "../engine/merge-state";
import { logHeadMove } from "../engine/reflog";
import {
  currentBranch,
  isRepository,
  moveHead,
  readCommitsFrom,
  resolveRefOrNull,
  shortOid,
  subject,
} from "../engine/repository";
import { parseRevisionRange, resolveRevision } from "../engine/revisions";
import { readStatusEntries } from "../engine/status-matrix";
import { threeWay, threeWayOverwriteError, type ThreeWayResult } from "../engine/three-way";
import {
  applyWorkingTreeUpdates,
  readBlob,
  readIndexFiles,
  readTreeFiles,
  updatesFromTree,
} from "../engine/working-tree";
import { formatGitDate } from "./log";
import { undoTouchedPaths } from "./merge";
import { emptyStepMessage, formatStatus, readStatusData } from "./status";

/** How a commit's changes are applied: forwards (cherry-pick, rebase) or backwards (revert). */
export type PickKind = "cherry-pick" | "revert" | "rebase";

export interface PreparedPick {
  oid: string;
  /** `abc1234 (subject)`, how Git labels the incoming side. */
  label: string;
  /** The original commit's subject line. */
  title: string;
  message: string;
  /** Cherry-picks keep the original author; a revert is new work by the learner (`undefined`). */
  author?: AuthorRecord;
  merged: ThreeWayResult;
}

/** Appends `-x`'s line, joining a block of trailers (`Signed-off-by: ...`) if there is one. */
function withOrigin(message: string, oid: string): string {
  const paragraphs = message.split("\n\n");
  const last = (paragraphs.at(-1) ?? "").split("\n");
  const trailers =
    paragraphs.length > 1 &&
    last.every((line) => /^([A-Za-z0-9-]+: |\(cherry picked from commit )/.test(line));
  return `${message}${trailers ? "\n" : "\n\n"}(cherry picked from commit ${oid})`;
}

/**
 * Works out what applying `oid` on top of HEAD changes, without writing anything:
 * cherry-pick / rebase take the commit's changes relative to its parent, revert takes the
 * parent's relative to the commit (that is, the changes backwards).
 */
export async function preparePick(
  ctx: GitContext,
  kind: PickKind,
  oid: string,
  {
    recordOrigin = false,
    onIndex = false,
  }: {
    /** `-x`: add `(cherry picked from commit ...)` to the message. */
    recordOrigin?: boolean;
    /** `-n`: build on what is staged instead of on HEAD. */
    onIndex?: boolean;
  } = {},
): Promise<{ ok: true; pick: PreparedPick } | { ok: false; error: GitEngineError }> {
  const { commit } = await git.readCommit({ fs: ctx.fs, dir: ctx.dir, oid });
  const command = kind === "rebase" ? "rebase" : kind;
  if (commit.parent.length > 1) {
    return {
      ok: false,
      error: gitError(
        "INVALID_ARGUMENT",
        `error: commit ${oid} is a merge but no -m option was given.\nfatal: ${command} failed`,
      ),
    };
  }
  const parent = commit.parent[0] ?? null;
  const [commitTree, parentTree, oursTree] = await Promise.all([
    readTreeFiles(ctx, oid),
    readTreeFiles(ctx, parent),
    onIndex ? readIndexFiles(ctx) : readTreeFiles(ctx, await resolveRefOrNull(ctx, "HEAD")),
  ]);
  const title = subject(commit.message);
  const label = `${shortOid(oid)} (${title})`;
  const revert = kind === "revert";
  const merged = await threeWay(ctx, {
    base: revert ? commitTree : parentTree,
    ours: oursTree,
    theirs: revert ? parentTree : commitTree,
    labels: { ours: "HEAD", theirs: revert ? `parent of ${label}` : label },
  });
  return {
    ok: true,
    pick: {
      oid,
      label,
      title,
      message: revert
        ? `Revert "${title}"\n\nThis reverts commit ${oid}.`
        : recordOrigin
          ? withOrigin(commit.message.trimEnd(), oid)
          : commit.message.trimEnd(),
      ...(revert
        ? {}
        : {
            author: {
              name: commit.author.name,
              email: commit.author.email,
              timestamp: commit.author.timestamp,
              timezoneOffset: commit.author.timezoneOffset,
            },
          }),
      merged,
    },
  };
}

/** Records the staged, picked changes as a commit on HEAD and returns its oid. */
export async function commitPick(
  ctx: GitContext,
  pick: Pick<PreparedPick, "message" | "author">,
  reflogMessage: string,
): Promise<string> {
  const head = await resolveRefOrNull(ctx, "HEAD");
  const branch = await currentBranch(ctx);
  // The committer is always the learner, now; the author may be the original one.
  const learner = await learnerIdentity(ctx);
  const oid = await git.commit({
    fs: ctx.fs,
    dir: ctx.dir,
    message: pick.message,
    author: pick.author ?? learner,
    committer: learner,
  });
  await logHeadMove(ctx, { from: head, to: oid, message: reflogMessage, branch });
  return oid;
}

type SequencerKind = "cherry-pick" | "revert";

function conflictHints(
  kind: SequencerKind,
  pick: PreparedPick,
  { noCommit, sequence }: { noCommit: boolean; sequence: boolean },
): string[] {
  const verb = kind === "revert" ? "revert" : "apply";
  const failed = `error: could not ${verb} ${shortOid(pick.oid)}... ${pick.title}`;
  if (noCommit) {
    return [
      failed,
      "hint: after resolving the conflicts, mark the corrected paths",
      "hint: with 'git add <paths>' or 'git rm <paths>'",
    ];
  }
  return [
    failed,
    "hint: After resolving the conflicts, mark them with",
    'hint: "git add/rm <pathspec>", then run',
    `hint: "git ${kind} --continue".`,
    ...(sequence ? [`hint: You can instead skip this commit with "git ${kind} --skip".`] : []),
    `hint: To abort and get back to the state before "git ${kind}",`,
    `hint: run "git ${kind} --abort".`,
  ];
}

export const PICK_USAGE: Record<SequencerKind, string> = {
  "cherry-pick":
    "usage: git cherry-pick [-n] [-x] <commit>...\n   or: git cherry-pick (--continue | --skip | --abort)",
  revert: "usage: git revert [-n] <commit>...\n   or: git revert (--continue | --skip | --abort)",
};

function localChangesError(kind: SequencerKind): GitEngineError {
  return gitError(
    "LOCAL_CHANGES",
    `error: your local changes would be overwritten by ${kind}.\nhint: commit your changes or stash them to proceed.\nfatal: ${kind} failed`,
  );
}

/**
 * The commits to apply, in Git's order. Separate commits are applied as typed. With a range
 * (`a..b`) everything typed is one set of commits: oldest first to pick, newest first to revert.
 */
async function resolveCommits(
  ctx: GitContext,
  kind: SequencerKind,
  revisions: readonly string[],
): Promise<{ ok: true; oids: string[]; range: boolean } | { ok: false; error: GitEngineError }> {
  const included: string[] = [];
  const excluded: string[] = [];
  const reachable = async (tips: readonly string[]) =>
    new Set((await readCommitsFrom(ctx, tips)).map((commit) => commit.oid));
  let isRange = false;
  for (const revision of revisions) {
    const range = parseRevisionRange(revision);
    const names = range ? [range.left || "HEAD", range.right || "HEAD"] : [revision];
    const oids: string[] = [];
    for (const name of names) {
      const oid = await resolveRevision(ctx, name);
      if (oid === null) {
        return {
          ok: false,
          error: gitError("INVALID_REVISION", `fatal: bad revision '${revision}'`),
        };
      }
      oids.push(oid);
    }
    const [left, right] = oids;
    if (left === undefined) continue;
    if (range === null || right === undefined) {
      included.push(left);
      continue;
    }
    isRange = true;
    if (range.operator === "..") {
      excluded.push(left);
      included.push(right);
    } else {
      // `a...b`: on either side, but not on both.
      const onRight = await reachable([right]);
      excluded.push(...[...(await reachable([left]))].filter((oid) => onRight.has(oid)));
      included.push(left, right);
    }
  }
  if (!isRange) return { ok: true, oids: [...new Set(included)], range: false };

  const known = await reachable(excluded);
  const oids = (await readCommitsFrom(ctx, included))
    .map((commit) => commit.oid)
    .filter((oid) => !known.has(oid));
  if (oids.length === 0) {
    return {
      ok: false,
      error: gitError("EMPTY_RANGE", `error: empty commit set passed\nfatal: ${kind} failed`),
    };
  }
  return { ok: true, oids: kind === "revert" ? oids : oids.reverse(), range: true };
}

interface StepOptions {
  noCommit: boolean;
  recordOrigin: boolean;
  /** Several commits: where HEAD was before the first. `null` for a single commit. */
  originalHead: string | null;
  /** Paths `-n` already changed for earlier commits. */
  touched?: readonly string[];
  /** Output so far. */
  lines?: readonly string[];
}

/**
 * Applies commits one after the other until one stops. What is left is written down before each
 * commit, so the sequence survives a reload at any point.
 */
async function applyCommits(
  ctx: GitContext,
  kind: SequencerKind,
  oids: readonly string[],
  { noCommit, recordOrigin, originalHead, ...from }: StepOptions,
): Promise<GitPickResult> {
  const lines = [...(from.lines ?? [])];
  const touched = new Set(from.touched);
  let last: { pick: PreparedPick; created?: string } | undefined;

  for (const [index, oid] of oids.entries()) {
    const head = (await resolveRefOrNull(ctx, "HEAD")) ?? oid;
    const record = (
      pick: Pick<PreparedPick, "label" | "message" | "author">,
      todo: readonly string[],
      paused?: SequenceRecord["paused"],
    ): MergeStateRecord => ({
      kind,
      branch: pick.label,
      theirs: oid,
      ours: head,
      message: pick.message,
      ...(pick.author ? { author: pick.author } : {}),
      conflicts: [],
      touched: [...touched],
      ...(noCommit ? { noCommit: true as const } : {}),
      ...(originalHead === null
        ? {}
        : {
            sequence: {
              originalHead,
              expectedHead: head,
              todo: [...todo],
              ...(paused ? { paused } : {}),
              ...(recordOrigin ? { recordOrigin: true as const } : {}),
            },
          }),
    });
    const stop = (error: GitEngineError): GitPickResult => {
      const output = [...lines, error.message].join("\n");
      return { ok: false, output, error: gitError(error.code, output) };
    };

    const prepared = await preparePick(ctx, kind, oid, { recordOrigin, onIndex: noCommit });
    const status = new Map((await readStatusEntries(ctx)).map((entry) => [entry.path, entry]));
    if (noCommit) {
      // `-n` adds to what is staged; only unstaged and untracked work can be in the way.
      for (const [path, entry] of status) status.set(path, { ...entry, staged: null });
    }
    const problem = !prepared.ok
      ? prepared.error
      : threeWayOverwriteError("merge", prepared.pick.merged, status)
        ? localChangesError(kind)
        : null;
    if (problem || !prepared.ok) {
      // Before the first commit nothing has changed, so nothing is left in progress. Later, the
      // commit in the way stays first in line: `--continue` tries it again, `--skip` drops it.
      if (originalHead !== null && (index > 0 || from.lines !== undefined)) {
        const label = shortOid(oid);
        await writeMergeState(ctx, record({ label, message: "" }, oids.slice(index), "blocked"));
      }
      return stop(problem ?? localChangesError(kind));
    }
    const { pick } = prepared;
    const rest = oids.slice(index + 1);

    if (pick.merged.updates.length === 0) {
      if (noCommit) {
        last = { pick };
        continue;
      }
      if (originalHead === null) return emptySinglePick(ctx, kind, head);
      await writeMergeState(ctx, record(pick, rest));
      return stop(
        gitError(
          "EMPTY_COMMIT",
          `${emptyStepMessage(kind)}\n${formatStatus(await readStatusData(ctx))}`,
        ),
      );
    }
    if (originalHead !== null) {
      await writeMergeState(ctx, record(pick, oids.slice(index), "blocked"));
    }

    await applyWorkingTreeUpdates(ctx, pick.merged.updates);
    for (const update of pick.merged.updates) touched.add(update.path);
    if (pick.merged.conflicts.length > 0) {
      if (noCommit) await writePreparedMessage(ctx, pick.message);
      await writeMergeState(ctx, { ...record(pick, rest), conflicts: pick.merged.conflicts });
      const output = [
        ...lines,
        ...pick.merged.report,
        ...conflictHints(kind, pick, { noCommit, sequence: originalHead !== null }),
      ].join("\n");
      return {
        ok: false,
        output,
        data: { conflicts: pick.merged.conflicts.map((conflict) => conflict.path) },
        error: gitError("MERGE_CONFLICT", output),
      };
    }
    lines.push(...pick.merged.report);
    if (noCommit) {
      last = { pick };
      continue;
    }
    const created = await commitPick(ctx, pick, `${kind}: ${subject(pick.message)}`);
    last = { pick, created };
    // Committed: these files are no longer the sequence's to put back.
    touched.clear();
    const branch = (await currentBranch(ctx)) ?? "detached HEAD";
    lines.push(
      `[${branch} ${shortOid(created)}] ${subject(pick.message)}`,
      ...(pick.author
        ? [` Date: ${formatGitDate(pick.author.timestamp, pick.author.timezoneOffset)}`]
        : []),
      ...formatChangeSummary(pick.merged.changes),
    );
  }

  await clearMergeState(ctx);
  if (noCommit && last && touched.size > 0) {
    if (kind === "revert") {
      // Git leaves REVERT_HEAD: the revert is in progress until it is committed or aborted.
      await writeMergeState(ctx, {
        kind,
        branch: last.pick.label,
        theirs: last.pick.oid,
        ours: (await resolveRefOrNull(ctx, "HEAD")) ?? last.pick.oid,
        message: last.pick.message,
        conflicts: [],
        touched: [...touched],
        noCommit: true,
      });
    } else {
      await writePreparedMessage(ctx, last.pick.message);
    }
  }
  return success(lines.join("\n"), last?.created === undefined ? {} : { oid: last.created });
}

async function emptySinglePick(
  ctx: GitContext,
  kind: SequencerKind,
  head: string,
): Promise<GitPickResult> {
  const branch = await currentBranch(ctx);
  const where = branch === null ? `HEAD detached at ${shortOid(head)}` : `On branch ${branch}`;
  const lines = [where, "nothing to commit, working tree clean"];
  if (kind === "cherry-pick") {
    lines.push("The previous cherry-pick is now empty, possibly due to conflict resolution.");
  }
  return failure(gitError("EMPTY_COMMIT", lines.join("\n")));
}

/** `git cherry-pick <commit>...` and `git revert <commit>...`. */
export async function runPick(
  ctx: GitContext,
  kind: SequencerKind,
  revisions: readonly string[],
  { noCommit = false, recordOrigin = false }: GitPickOptions = {},
): Promise<GitPickResult> {
  if (revisions.length === 0 || revisions.includes("")) {
    return failure(gitError("INVALID_ARGUMENT", PICK_USAGE[kind]));
  }
  if (!(await isRepository(ctx))) return notARepository();
  const inProgress = await readMergeState(ctx);
  // `git revert -n` can be repeated, to collect several reverts in one commit.
  const adding =
    noCommit &&
    kind === "revert" &&
    inProgress?.kind === "revert" &&
    inProgress.noCommit === true &&
    !inProgress.sequence &&
    unresolvedConflicts(inProgress).length === 0;
  if (inProgress && !adding) {
    return failure(gitError("OPERATION_IN_PROGRESS", operationInProgressMessage(inProgress)));
  }
  const head = await resolveRefOrNull(ctx, "HEAD");
  if (head === null) {
    const branch = (await currentBranch(ctx)) ?? "HEAD";
    return failure(
      gitError(
        "NO_COMMITS",
        `fatal: your current branch '${branch}' does not have any commits yet`,
      ),
    );
  }
  const resolved = await resolveCommits(ctx, kind, revisions);
  if (!resolved.ok) return failure(resolved.error);
  const several = resolved.range || resolved.oids.length > 1;
  return applyCommits(ctx, kind, resolved.oids, {
    noCommit,
    recordOrigin,
    originalHead: several ? head : null,
    ...(adding ? { touched: inProgress.touched } : {}),
  });
}

/** `git cherry-pick` / `git revert` with `--continue`, `--abort` or `--skip`. */
export async function runSequencer(
  ctx: GitContext,
  kind: SequencerKind,
  action: GitSequencerAction,
  commit: (ctx: GitContext) => Promise<GitPickResult>,
): Promise<GitPickResult> {
  if (!(await isRepository(ctx))) return notARepository();
  const state = await readMergeState(ctx);
  if (!state || operationKind(state) !== kind || hasOnlyConflicts(state)) {
    return failure(
      gitError(
        "NO_OPERATION",
        `error: no cherry-pick or revert in progress\nfatal: ${kind} failed`,
      ),
    );
  }
  const { sequence } = state;
  if (!sequence) {
    if (action === "continue") return commit(ctx);
    // A single commit has nothing after it: skipping it is the same as aborting.
    await undoTouchedPaths(ctx, state.touched);
    return success("", {});
  }
  if (action === "abort") return abortSequence(ctx, kind, state, sequence);

  const options = {
    noCommit: state.noCommit === true,
    recordOrigin: sequence.recordOrigin === true,
    originalHead: sequence.originalHead,
  };
  if (action === "skip") {
    const blocked = sequence.paused === "blocked";
    if (!blocked && (await resolveRefOrNull(ctx, "HEAD")) !== sequence.expectedHead) {
      return failure(
        gitError(
          "NO_OPERATION",
          `error: there is nothing to skip\nhint: have you committed already?\nhint: try "git ${kind} --continue"\nfatal: ${kind} failed`,
        ),
      );
    }
    await undoTouchedPaths(ctx, state.touched);
    return applyCommits(ctx, kind, blocked ? sequence.todo.slice(1) : sequence.todo, {
      ...options,
      lines: [],
    });
  }

  if (unresolvedConflicts(state).length > 0 || concludesWithCommit(state)) {
    // Also reports conflicts that are still open.
    const committed = await commit(ctx);
    if (!committed.ok || sequence.todo.length === 0) return committed;
    return applyCommits(ctx, kind, sequence.todo, { ...options, lines: [committed.output] });
  }
  if ((await readStatusEntries(ctx)).some((entry) => entry.staged !== null)) {
    return failure(localChangesError(kind));
  }
  return applyCommits(ctx, kind, sequence.todo, { ...options, lines: [] });
}

/**
 * Back to where HEAD, the index and the files were before the first commit, keeping unstaged
 * edits to files the sequence did not change, like `git reset --merge`.
 */
async function abortSequence(
  ctx: GitContext,
  kind: SequencerKind,
  state: MergeStateRecord,
  sequence: SequenceRecord,
): Promise<GitPickResult> {
  const head = await resolveRefOrNull(ctx, "HEAD");
  // The learner committed or reset since: rewinding could lose that work, so Git does not.
  const moved = head !== sequence.expectedHead;
  const target = moved ? head : sequence.originalHead;
  const [before, after, status] = await Promise.all([
    readTreeFiles(ctx, head),
    readTreeFiles(ctx, target),
    readStatusEntries(ctx),
  ]);
  const entries = new Map(status.map((entry) => [entry.path, entry]));
  const touched = new Set(state.touched);
  const paths = new Set([
    ...touched,
    ...[...before.keys(), ...after.keys()].filter((path) => before.get(path) !== after.get(path)),
    ...status.filter((entry) => entry.staged !== null).map((entry) => entry.path),
  ]);
  const edited = [...paths].find((path) => {
    const change = entries.get(path)?.unstaged ?? null;
    return !touched.has(path) && change !== null && (change !== "untracked" || after.has(path));
  });
  if (edited !== undefined) {
    return failure(
      gitError(
        "LOCAL_CHANGES",
        `error: Entry '${edited}' not uptodate. Cannot merge.\nfatal: Could not reset index file to revision '${target ?? "HEAD"}'.\nfatal: ${kind} failed`,
      ),
    );
  }
  await applyWorkingTreeUpdates(
    ctx,
    await updatesFromTree(paths, after, (oid) => readBlob(ctx, oid)),
  );
  if (moved) {
    await clearMergeState(ctx);
    return success("warning: You seem to have moved HEAD. Not rewinding, check your HEAD!", {});
  }
  if (head !== target && target !== null) {
    const branch = await currentBranch(ctx);
    await moveHead(ctx, branch, target);
    await logHeadMove(ctx, {
      from: head,
      to: target,
      message: `reset: moving to ${target}`,
      branch,
    });
  }
  await clearMergeState(ctx);
  return success("", {});
}
