import { hasErrorCode } from "../filesystem/fs-errors";
import { type GitContext } from "./context";
import { type GitOperationKind } from "./git-engine";

/** One conflicted path. Contents are `null` where that side does not have the file. */
export interface MergeConflictRecord {
  path: string;
  base: string | null;
  ours: string | null;
  theirs: string | null;
  resolved: boolean;
}

/** The author of a commit being replayed: cherry-pick and rebase keep the original one. */
export interface AuthorRecord {
  name: string;
  email: string;
  timestamp: number;
  timezoneOffset: number;
}

/** What an interactive rebase does with one commit. Drops are simply left out of the todo. */
export type RebaseAction = "pick" | "reword" | "squash" | "fixup" | "edit";

/**
 * One line of an interactive rebase's plan:
 *
 * - a commit to replay, with what to do with it (`fixup -C` / `-c` keep this commit's message);
 * - `break`: stop, for `git rebase --continue` to resume;
 * - `label` / `reset`: name where HEAD is, or go back to a named point (or any commit);
 * - `merge`: recreate a merge of HEAD with a named point, optionally reusing a merge's message.
 */
export type RebaseStep =
  | { action: RebaseAction; oid: string; message?: "use" | "edit" }
  | { action: "break" }
  | { action: "label"; name: string }
  | { action: "reset"; name: string }
  | {
      action: "merge";
      name: string;
      /** `-C <commit>` / `-c <commit>`: recreate that merge, with its message and author. */
      messageFrom?: string;
      /** `-c`: then open the editor on the message. */
      editMessage?: boolean;
      /** The line's `# <oneline>`, used as the message when no `-C` commit is given. */
      subject?: string;
    };

export type CommitStep = Extract<RebaseStep, { oid: string }>;

/** A squash/fixup chain folded into one commit so far: each message, and whether it is kept. */
export interface SquashChain {
  messages: { text: string; skip: boolean }[];
  /** Some step was a `squash`, so Git asks for the combined message at the end of the chain. */
  squash: boolean;
  /** A `fixup -c` asked to edit the message it kept, at the end of the chain. */
  edit?: boolean;
}

/** Where a `git rebase` is: the commits still to replay and how to go back. */
export interface RebaseRecord {
  /** The branch being rebased; it moves only when the rebase finishes. */
  branch: string;
  /** The branch's tip before the rebase, for `--abort`. */
  originalHead: string;
  /** The commit the branch is being replayed onto. */
  onto: string;
  /** Still to replay, oldest first: a commit to pick, or (interactive) a step with its action. */
  todo: (string | RebaseStep)[];
  /** The commit that stopped with conflicts, or `null` once it has been committed. */
  current: string | null;
  /** `git rebase -i` */
  interactive?: boolean;
  /** Interactive rebases: what to do with `current` once its conflicts are resolved. */
  currentAction?: RebaseAction;
  /**
   * The whole step that stopped for conflicts (newer records); `currentAction` is kept for
   * records written before `fixup -C` and `merge` steps existed.
   */
  currentStep?: RebaseStep;
  /** `edit` or `break` stopped the rebase here, with nothing to resolve; HEAD is free to move. */
  stopped?: "edit" | "break";
  /** `label` names, and `onto`, to the commits they were set at. */
  labels?: Record<string, string>;
  /** Interactive rebases: the squash/fixup chain HEAD is part of, if any. */
  chain?: SquashChain;
}

export function rebaseStep(step: string | RebaseStep): RebaseStep {
  return typeof step === "string" ? { action: "pick", oid: step } : step;
}

/** The step that stopped for conflicts, whichever way the record stored it. */
export function stoppedStep(rebase: RebaseRecord): RebaseStep | null {
  if (rebase.current === null) return null;
  return rebase.currentStep ?? { action: rebase.currentAction ?? "pick", oid: rebase.current };
}

/**
 * An operation that stopped for conflicts: a merge, revert, cherry-pick or rebase step. Git keeps
 * MERGE_HEAD / CHERRY_PICK_HEAD / REVERT_HEAD and MERGE_MSG in `.git`; GitDojo writes those too,
 * plus its own record of the conflicts, because conflict stages are not available in
 * isomorphic-git's index.
 */
export interface MergeStateRecord {
  /** Missing in records written before revert, cherry-pick and rebase existed: a merge. */
  kind?: GitOperationKind;
  /** The incoming side as Git labels it: the branch name for a merge, else `abc1234 (subject)`. */
  branch: string;
  /** The commit being merged in or replayed (MERGE_HEAD, CHERRY_PICK_HEAD, REVERT_HEAD). */
  theirs: string;
  /** HEAD when the operation started. */
  ours: string;
  message: string;
  /** Cherry-picks and rebases keep the original author. */
  author?: AuthorRecord;
  conflicts: MergeConflictRecord[];
  /** Every path the operation changed in the working tree, so `--abort` can undo it. */
  touched: string[];
  rebase?: RebaseRecord;
  /**
   * `git merge --squash` stopped for conflicts. There is no MERGE_HEAD: the record only lives
   * until the last conflict is resolved, and the next commit is an ordinary one.
   */
  squash?: true;
  /** `git cherry-pick` / `git revert` with `-n`: changes are staged, never committed for you. */
  noCommit?: true;
  /** `git cherry-pick` / `git revert` of several commits (or a range): what is left to do. */
  sequence?: SequenceRecord;
}

/** Where a `git cherry-pick` or `git revert` of several commits is. */
export interface SequenceRecord {
  /** HEAD before the first commit, for `--abort`. */
  originalHead: string;
  /** Where the sequence itself left HEAD: if it moved since, `--abort` must not rewind it. */
  expectedHead: string;
  /** Still to apply after the stopped commit, in order. */
  todo: string[];
  /**
   * No commit is half-applied: the learner committed or reset the stopped one (`next`), or
   * `todo[0]` could not start, e.g. because of local changes (`blocked`).
   */
  paused?: "next" | "blocked";
  /** `git cherry-pick -x` */
  recordOrigin?: true;
}

const STATE_FILE = "GITDOJO_MERGE.json";
const HEAD_FILES: Record<GitOperationKind, string | null> = {
  merge: "MERGE_HEAD",
  "cherry-pick": "CHERRY_PICK_HEAD",
  revert: "REVERT_HEAD",
  rebase: null,
};
/** The message `git merge --squash` prepares for the next `git commit`. */
const SQUASH_FILE = "SQUASH_MSG";

function gitPath(ctx: GitContext, name: string): string {
  return `${ctx.dir}/.git/${name}`;
}

export function operationKind(state: Pick<MergeStateRecord, "kind">): GitOperationKind {
  return state.kind ?? "merge";
}

export async function readMergeState(ctx: GitContext): Promise<MergeStateRecord | null> {
  try {
    const raw = await ctx.fs.promises.readFile(gitPath(ctx, STATE_FILE), { encoding: "utf8" });
    return JSON.parse(
      typeof raw === "string" ? raw : new TextDecoder().decode(raw),
    ) as MergeStateRecord;
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return null;
    throw error;
  }
}

async function removeGitFiles(ctx: GitContext, names: readonly string[]): Promise<void> {
  for (const name of names) {
    try {
      await ctx.fs.promises.unlink(gitPath(ctx, name));
    } catch (error) {
      if (!hasErrorCode(error, "ENOENT")) throw error;
    }
  }
}

async function readMessage(ctx: GitContext, name: string): Promise<string | null> {
  try {
    const raw = await ctx.fs.promises.readFile(gitPath(ctx, name), { encoding: "utf8" });
    return typeof raw === "string" ? raw : new TextDecoder().decode(raw);
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return null;
    throw error;
  }
}

/** The message a squash merge left for the next commit, or `null` when there is none. */
export function readSquashMessage(ctx: GitContext): Promise<string | null> {
  return readMessage(ctx, SQUASH_FILE);
}

/** What the next ordinary `git commit` starts from, after `cherry-pick -n` or a squash merge. */
export async function readPreparedMessage(ctx: GitContext): Promise<string | null> {
  return (await readMessage(ctx, "MERGE_MSG")) ?? (await readSquashMessage(ctx));
}

export async function writePreparedMessage(ctx: GitContext, message: string): Promise<void> {
  await ctx.fs.promises.writeFile(gitPath(ctx, "MERGE_MSG"), `${message}\n`, "utf8");
}

export async function clearPreparedMessage(ctx: GitContext): Promise<void> {
  await removeGitFiles(ctx, ["MERGE_MSG", SQUASH_FILE]);
}

/**
 * True when `git commit` (or `--continue`) would conclude the operation, with its message:
 * Git has a MERGE_HEAD, REVERT_HEAD or CHERRY_PICK_HEAD, or a stopped rebase step.
 */
export function concludesWithCommit(state: MergeStateRecord): boolean {
  switch (operationKind(state)) {
    case "merge":
      return !state.squash;
    case "rebase":
      return state.rebase?.current !== null;
    case "revert":
      return state.sequence?.paused === undefined;
    case "cherry-pick":
      // `cherry-pick -n` leaves no CHERRY_PICK_HEAD.
      return state.sequence?.paused === undefined && !state.noCommit;
  }
}

/** Git keeps no operation at all, only conflicted paths: a squash, or one `cherry-pick -n`. */
export function hasOnlyConflicts(state: MergeStateRecord): boolean {
  return (
    state.squash === true ||
    (operationKind(state) === "cherry-pick" && state.noCommit === true && !state.sequence)
  );
}

export async function writeSquashMessage(ctx: GitContext, message: string): Promise<void> {
  await ctx.fs.promises.writeFile(gitPath(ctx, SQUASH_FILE), `${message}\n`, "utf8");
}

export async function writeMergeState(ctx: GitContext, state: MergeStateRecord): Promise<void> {
  if (hasOnlyConflicts(state)) {
    // Once nothing is conflicted, this is just staged changes and a prepared message.
    if (unresolvedConflicts(state).length === 0) await removeGitFiles(ctx, [STATE_FILE]);
    else await ctx.fs.promises.writeFile(gitPath(ctx, STATE_FILE), JSON.stringify(state), "utf8");
    return;
  }
  if (state.sequence && !concludesWithCommit(state)) {
    await removeGitFiles(ctx, ["CHERRY_PICK_HEAD", "REVERT_HEAD"]);
    await ctx.fs.promises.writeFile(gitPath(ctx, STATE_FILE), JSON.stringify(state), "utf8");
    return;
  }
  const headFile = HEAD_FILES[operationKind(state)];
  if (headFile !== null) {
    await ctx.fs.promises.writeFile(gitPath(ctx, headFile), `${state.theirs}\n`, "utf8");
  }
  await ctx.fs.promises.writeFile(gitPath(ctx, "MERGE_MSG"), `${state.message}\n`, "utf8");
  await ctx.fs.promises.writeFile(gitPath(ctx, STATE_FILE), JSON.stringify(state), "utf8");
}

/** Forgets the operation in progress, and any message a squash merge prepared. */
export async function clearMergeState(ctx: GitContext): Promise<void> {
  await removeGitFiles(ctx, [
    ...Object.values(HEAD_FILES).filter((file) => file !== null),
    "MERGE_MSG",
    SQUASH_FILE,
    STATE_FILE,
  ]);
}

export function unresolvedConflicts(state: MergeStateRecord | null): MergeConflictRecord[] {
  return state?.conflicts.filter((conflict) => !conflict.resolved) ?? [];
}

/**
 * Git's refusal when another command needs the operation in progress finished first, e.g.
 * `git switch` during a cherry-pick.
 */
export function operationInProgressMessage(state: MergeStateRecord): string {
  if (hasOnlyConflicts(state)) {
    return [
      `error: ${state.squash ? "Merging" : "Cherry-picking"} is not possible because you have unmerged files.`,
      "hint: Fix them up in the work tree, and then use 'git add/rm <file>'",
      "hint: as appropriate to mark resolution and make a commit.",
      "fatal: Exiting because of an unresolved conflict.",
    ].join("\n");
  }
  switch (operationKind(state)) {
    case "merge":
      return "fatal: You have not concluded your merge (MERGE_HEAD exists).\nPlease, commit your changes before you merge.";
    case "cherry-pick":
      return 'error: a cherry-pick is already in progress\nhint: try "git cherry-pick (--continue | --abort)"\nfatal: cherry-pick failed';
    case "revert":
      return 'error: a revert is already in progress\nhint: try "git revert (--continue | --abort)"\nfatal: revert failed';
    case "rebase":
      return 'fatal: It seems that there is already a rebase-merge directory.\nhint: Finish it with "git rebase --continue", or cancel it with "git rebase --abort".';
  }
}
