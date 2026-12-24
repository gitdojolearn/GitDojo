import "./polyfills";

export * from "./filesystem";
export { NOT_A_REPOSITORY_MESSAGE } from "./engine/errors";
export { COMMIT_MESSAGE_REQUIRED } from "./commands/commit";
export { formatGitDate } from "./commands/log";
export { isValidBranchName } from "./commands/branch";
export { MISSING_BRANCH_ARGUMENT } from "./commands/switch";
export { MERGE_USAGE } from "./commands/merge";
export { PICK_USAGE } from "./commands/pick";
export { REBASE_USAGE } from "./commands/rebase";
export { TAG_USAGE, isValidTagName } from "./commands/tag";
export { RESTORE_USAGE } from "./commands/restore";
export { RM_USAGE } from "./commands/rm";
export { CONFIG_USAGE } from "./commands/config";
export { CLONE_USAGE } from "./commands/clone";
export { formatFileDiff, diffHunks } from "./engine/diff";
export { hasConflictMarkers, mergeText } from "./engine/text-merge";
export { classifyStatusRow, type StatusRow } from "./engine/status-matrix";
export {
  createGitEngine,
  IsomorphicGitEngine,
  type GitEngineOptions,
} from "./engine/isomorphic-git-engine";
export * from "./engine/git-engine";
export { type ReadOnlyTree } from "./external/read-only-fs";
export {
  DEFAULT_MAX_COMMITS,
  ExternalRepository,
  ExternalRepositoryError,
  type ExternalCommitDiff,
  type ExternalFileDiff,
  type ExternalHistory,
  type ExternalHistoryOptions,
} from "./external/external-repository";
