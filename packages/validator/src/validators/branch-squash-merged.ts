import { type RepositoryState } from "@gitdojo/shared-types";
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

/**
 * Passes when one single-parent commit on `into` holds everything `branch` changed since the two
 * split, while `branch` itself is not part of `into`'s history: what `git merge --squash` and
 * `git commit` leave behind.
 *
 * Files that `into` had changed too were combined, so their text may match neither side; at least
 * one file must be exactly the branch's version. Bringing the branch's commits over one by one
 * (cherry-picks) does not count: no single commit has the whole change.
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
  // Children come before parents, so the first shared commit is where the branches split.
  const base = repository.allCommits.find(({ oid }) => onTarget.has(oid) && onBranch.has(oid));
  const before = filesAt(repository, base?.oid);
  const after = filesAt(repository, source.oid);
  const blobIn = (files: Map<string, string | null>, path: string) => files.get(path) ?? null;
  const changed = [...after.keys()].filter((path) => blobIn(after, path) !== blobIn(before, path));

  const own = repository.allCommits.filter(({ oid }) => onBranch.has(oid) && !onTarget.has(oid));
  const squashed = repository.allCommits.some((commit) => {
    if (!onTarget.has(commit.oid) || onBranch.has(commit.oid)) return false;
    if (commit.parents.length !== 1) return false;
    const parent = filesAt(repository, commit.parents[0]);
    const result = filesAt(repository, commit.oid);
    const exact = (path: string) => blobIn(result, path) === blobIn(after, path);
    return (
      changed.some((path) => commit.changedPaths.includes(path) && exact(path)) &&
      changed.every((path) => {
        const previous = blobIn(parent, path);
        if (previous === blobIn(before, path)) return exact(path);
        // Changed on this side as well, unless part of the branch had already been brought over.
        return !own.some(({ changedBlobs }) => changedBlobs?.[path] === previous);
      })
    );
  });
  return squashed
    ? Promise.resolve({ passed: true })
    : fail(`No single commit on ${targetName} has all of ${branch}'s changes.`);
};
