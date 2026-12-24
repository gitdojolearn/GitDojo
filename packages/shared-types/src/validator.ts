export type ValidatorDefinition =
  | { type: "repository_initialized" }
  | { type: "file_exists"; file: string }
  | { type: "file_staged"; file: string }
  /** The file is in the last commit and unchanged since. */
  | { type: "file_committed"; file: string }
  /** The file is neither committed nor staged: untracked, ignored or absent. */
  | { type: "file_not_tracked"; file: string }
  /** The working-tree file has exactly this text. */
  | { type: "file_content"; file: string; content: string }
  /** The file's working-tree status is exactly `status` (as the Working Tree panel shows it). */
  | {
      type: "file_status";
      file: string;
      status: "untracked" | "modified" | "staged" | "committed" | "deleted" | "conflicted";
    }
  | { type: "commit_exists"; message?: string }
  /**
   * A commit in HEAD's history (with `message`, if given) has an author other than GitDojo's
   * default identity: the learner set `user.name` and `user.email` first.
   */
  | { type: "commit_author_set"; message?: string }
  | { type: "commit_count"; count: number }
  /** A named commit reachable from a branch changes exactly these paths. */
  | { type: "commit_changes"; branch: string; message: string; files: string[] }
  | { type: "clean_worktree" }
  | { type: "branch_exists"; branch: string }
  | { type: "branch_not_exists"; branch: string }
  | { type: "current_branch"; branch: string }
  /** Exactly one of `message` (the tip commit's message) or `sameAs` (another branch) is set. */
  | { type: "branch_points_to_commit"; branch: string; message?: string; sameAs?: string }
  /** A commit reachable from `branch`, optionally with `message`, and not reachable from `notOn`. */
  | { type: "commit_on_branch"; branch: string; message?: string; notOn?: string }
  /** Everything on `branch` is also on `into` (default: the current branch). */
  | { type: "branches_merged"; branch: string; into?: string }
  /**
   * One ordinary (single-parent) commit on `into` (default: the current branch) brings in
   * everything `branch` changed, and `branch` itself is not merged.
   */
  | { type: "branch_squash_merged"; branch: string; into?: string }
  /** A commit with two parents exists on `branch` (default: HEAD), optionally with `message`. */
  | { type: "merge_commit_exists"; branch?: string; message?: string }
  /** A commit with `message` is reachable from `branch`. */
  | { type: "branch_contains_commit"; branch: string; message: string }
  /** `branch` exists and no commit with `message` is reachable from it. */
  | { type: "commit_not_on_branch"; branch: string; message: string }
  /** A `Revert "<message>"` commit is in `branch`'s history (default: HEAD). */
  | { type: "commit_reverted"; message: string; branch?: string }
  /** `onto` is in `branch`'s history, and `branch`'s own commits form a line (no merges). */
  | { type: "branch_rebased"; branch: string; onto: string }
  /** HEAD points straight at a commit instead of a branch. */
  | { type: "head_detached" }
  /** `git stash list` has exactly `count` entries. */
  | { type: "stash_count"; count: number }
  /** A merge is in progress with a conflict (in `file`, if given). */
  | { type: "conflict_exists"; file?: string }
  /** The conflict in `file` has been resolved and staged. */
  | { type: "conflict_resolved"; file: string }
  /** `file` is still in conflict, but its markers are edited out: it only needs staging. */
  | { type: "conflict_ready_to_stage"; file: string }
  /** A merge is in progress and every one of its conflicts is resolved. */
  | { type: "all_conflicts_resolved" }
  /** No merge is in progress and HEAD's history has a merge commit (bringing in `branch`). */
  | { type: "merge_completed"; branch?: string }
  /**
   * `branch`'s newest commits, following first parents, have exactly these subjects, newest
   * first. With `complete`, that is the whole history.
   */
  | { type: "branch_history"; branch: string; messages: string[]; complete?: boolean }
  /** A tag exists, optionally naming the commit with `message`, and annotated or lightweight. */
  | { type: "tag_exists"; tag: string; message?: string; annotated?: boolean }
  | { type: "tag_not_exists"; tag: string }
  /**
   * The simulated remote's `branch` exists and points at the commit with `message`, or at the
   * same commit as the local branch `sameAs`. `remote` defaults to `origin`.
   */
  | {
      type: "remote_branch_points_to_commit";
      branch: string;
      remote?: string;
      message?: string;
      sameAs?: string;
    }
  /**
   * The remote-tracking branch `ref` (`origin/main`) exists and points at the commit with
   * `message`, or at the same commit as the remote's branch right now (`matchesRemote`).
   */
  | {
      type: "remote_tracking_branch_points_to_commit";
      ref: string;
      message?: string;
      matchesRemote?: boolean;
    }
  /** `branch` has `upstream` (`origin/feature`) as its upstream. */
  | { type: "branch_upstream"; branch: string; upstream: string };

export type ValidatorType = ValidatorDefinition["type"];

export interface ValidatorResult {
  passed: boolean;
  reason?: string;
}
