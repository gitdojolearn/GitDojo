import { type ValidatorType } from "@gitdojo/shared-types";
import { type ValidatorRegistry } from "./types";
import { branchContainsCommit } from "./validators/branch-contains-commit";
import { branchExists } from "./validators/branch-exists";
import { branchNotExists } from "./validators/branch-not-exists";
import { branchPointsToCommit } from "./validators/branch-points-to-commit";
import { branchSquashMerged } from "./validators/branch-squash-merged";
import { branchesMerged } from "./validators/branches-merged";
import { cleanWorktree } from "./validators/clean-worktree";
import { commitChanges, fileContent } from "./validators/content";
import { commitCount } from "./validators/commit-count";
import { commitAuthorSet } from "./validators/commit-author";
import { commitExists } from "./validators/commit-exists";
import { commitOnBranch } from "./validators/commit-on-branch";
import {
  allConflictsResolved,
  conflictExists,
  conflictReadyToStage,
  conflictResolved,
} from "./validators/conflicts";
import { currentBranch } from "./validators/current-branch";
import { fileExists } from "./validators/file-exists";
import { fileStaged } from "./validators/file-staged";
import { fileCommitted, fileNotTracked } from "./validators/file-tracking";
import { mergeCommitExists } from "./validators/merge-commit-exists";
import { mergeCompleted } from "./validators/merge-completed";
import {
  branchRebased,
  commitNotOnBranch,
  commitReverted,
  fileStatus,
  headDetached,
  stashCount,
} from "./validators/recovery";
import { repositoryInitialized } from "./validators/repository-initialized";
import { branchHistory } from "./validators/history";
import {
  branchUpstream,
  remoteBranchPointsToCommit,
  remoteTrackingBranchPointsToCommit,
} from "./validators/remotes";
import { tagExists, tagNotExists } from "./validators/tags";

export const validatorRegistry: ValidatorRegistry = {
  repository_initialized: repositoryInitialized,
  file_exists: fileExists,
  file_staged: fileStaged,
  file_committed: fileCommitted,
  file_not_tracked: fileNotTracked,
  file_content: fileContent,
  file_status: fileStatus,
  commit_exists: commitExists,
  commit_author_set: commitAuthorSet,
  commit_count: commitCount,
  commit_changes: commitChanges,
  clean_worktree: cleanWorktree,
  branch_exists: branchExists,
  branch_not_exists: branchNotExists,
  current_branch: currentBranch,
  branch_points_to_commit: branchPointsToCommit,
  commit_on_branch: commitOnBranch,
  branches_merged: branchesMerged,
  branch_squash_merged: branchSquashMerged,
  merge_commit_exists: mergeCommitExists,
  branch_contains_commit: branchContainsCommit,
  commit_not_on_branch: commitNotOnBranch,
  commit_reverted: commitReverted,
  branch_rebased: branchRebased,
  head_detached: headDetached,
  stash_count: stashCount,
  conflict_exists: conflictExists,
  conflict_resolved: conflictResolved,
  conflict_ready_to_stage: conflictReadyToStage,
  all_conflicts_resolved: allConflictsResolved,
  merge_completed: mergeCompleted,
  branch_history: branchHistory,
  tag_exists: tagExists,
  tag_not_exists: tagNotExists,
  remote_branch_points_to_commit: remoteBranchPointsToCommit,
  remote_tracking_branch_points_to_commit: remoteTrackingBranchPointsToCommit,
  branch_upstream: branchUpstream,
};

export const SUPPORTED_VALIDATOR_TYPES = Object.keys(validatorRegistry) as ValidatorType[];
