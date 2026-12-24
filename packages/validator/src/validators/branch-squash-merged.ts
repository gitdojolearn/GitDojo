import { type CommitState, type RepositoryState } from "@gitdojo/shared-types";
import { type ValidatorHandler, type ValidatorOfType } from "../types";
import { findBranch, reachableFrom, tipOf } from "./branches";

/** Every file at `oid` as path → blob, from what each commit changed since its first parent. */
function filesAt(repository: RepositoryState, oid: string | undefined): Map<string, string | null> {
  const byOid = new Map(repository.allCommits.map((commit) => [commit.oid, commit]));
  const files = new Map<string, string | null>();
  for (let commit = byOid.get(oid ?? ""); commit; commit = byOid.get(commit.parents[0] ?? "")) {
    for (const [path, blob] of Object.entries(commit.changedBlobs ?? {})) {
      if (!files.has(path)) files.set(path, blob);
    }
  }
  return files;
}

/** `git cherry-pick` keeps the message; without conflicts it usually keeps the content too. */
function isCopyOf(copy: CommitState, original: CommitState): boolean {
  const paths = original.changedPaths;
  return (
    copy.changedPaths.length === paths.length &&
    paths.every((path) => copy.changedPaths.includes(path)) &&
    (copy.message === original.message ||
      paths.every((path) => copy.changedBlobs?.[path] === original.changedBlobs?.[path]))
  );
}

/**
 * Passes when one single-parent commit on `into` holds everything `branch` changed since the two
 * split, while `branch` itself is not part of `into`'s history: what `git merge --squash` and
 * `git commit` leave behind.
 *
 * The commit must change every file the branch changed. Files that `into` had changed too were
 * combined, so their text may match neither side; at least one file must be exactly the branch's
 * version. Bringing the branch's commits over one by one (cherry-picks) does not count.
 */
export const branchSquashMerged: ValidatorHandler<ValidatorOfType<"branch_squash_merged">> = (
  { branch, into },
  { repository },
) => {
  const fail = (reason: string) => Promise.resolve({ passed: false, reason });
  const source = findBranch(repository, branch);
  if (!source) return fail(`There is no branch named ${branch}.`);
  const target = tipOf(repository, into);
  const targetName = into ?? repository.currentBranch ?? "HEAD";
  if (target === null) return fail(`${targetName} has no commits yet.`);
  const onTarget = reachableFrom(repository, target);
  if (onTarget.has(source.oid)) {
    return fail(`${branch}'s own commits are on ${targetName}, so it was not squashed.`);
  }

  const onBranch = reachableFrom(repository, source.oid);
  // Where the branches split: the shared commit that no other shared commit builds on.
  const shared = repository.allCommits.filter(({ oid }) => onTarget.has(oid) && onBranch.has(oid));
  const inherited = new Set(shared.flatMap((commit) => commit.parents));
  const base = shared.find(({ oid }) => !inherited.has(oid));
  const before = filesAt(repository, base?.oid);
  const after = filesAt(repository, source.oid);
  const blobIn = (files: Map<string, string | null>, path: string) => files.get(path) ?? null;
  const changed = [...after.keys()].filter((path) => blobIn(after, path) !== blobIn(before, path));

  const own = repository.allCommits.filter(({ oid }) => onBranch.has(oid) && !onTarget.has(oid));
  const landed = repository.allCommits.filter(({ oid }) => onTarget.has(oid) && !onBranch.has(oid));
  const copies = landed.filter((commit) => own.some((original) => isCopyOf(commit, original)));
  const squashed = landed.some((commit) => {
    const [parentOid] = commit.parents;
    if (parentOid === undefined || commit.parents.length !== 1) return false;
    if (!changed.every((path) => commit.changedPaths.includes(path))) return false;
    const earlier = reachableFrom(repository, parentOid);
    if (copies.some(({ oid }) => earlier.has(oid))) return false;
    const parent = filesAt(repository, parentOid);
    const result = filesAt(repository, commit.oid);
    const exact = (path: string) => blobIn(result, path) === blobIn(after, path);
    return (
      changed.some(exact) &&
      // A file that differs from the branch's version must have been changed on this side as well.
      changed.every((path) => exact(path) || blobIn(parent, path) !== blobIn(before, path))
    );
  });
  return squashed
    ? Promise.resolve({ passed: true })
    : fail(`No single commit on ${targetName} has all of ${branch}'s changes.`);
};
