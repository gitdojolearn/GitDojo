# Git engine

`@gitdojo/git-engine` is the only package that talks to isomorphic-git and LightningFS. The rest of
GitDojo uses two interfaces from it: `VirtualFileSystem` and `GitEngine`.

## Virtual filesystem

```ts
import { createLightningFs, WorkspaceFileSystem } from "@gitdojo/git-engine";

const fs = createLightningFs("gitdojo"); // IndexedDB database name
const files = new WorkspaceFileSystem(fs);

await files.createWorkspace("lesson-first-commit");
await files.writeFile("lesson-first-commit", "README.md", "# Hello\n");
await files.listFiles("lesson-first-commit"); // recursive, sorted, excludes .git
await files.resetWorkspace("lesson-first-commit"); // empties the workspace, including .git
```

All workspaces share one database. Each lives at `/gitdojo/<workspace-id>/`.

Paths are workspace-relative. `normalizeWorkspacePath` turns `./src//index.ts` into
`src/index.ts`, treats a leading `/` as the workspace root, and **rejects** any path that contains
`..`, a backslash or a null byte (it throws `UnsafePathError`). Mutating calls also refuse to touch
the workspace root itself or anything inside `.git`.

`writeFile` replaces an existing file with one that has a new inode instead of overwriting it in
place, so Git notices even a same-size edit within the same second (see
[Racy Git and inodes](#racy-git-and-inodes)).

## GitEngine

```ts
import { createGitEngine } from "@gitdojo/git-engine";

const git = createGitEngine({ fs, workspaceId: "lesson-first-commit" });

await git.init();
await git.status();
await git.add(["README.md"]); // or ["."]
await git.commit({ message: "Initial commit" }); // author defaults to GitDojo Learner
await git.commit({ message: "Corrected message", amend: true }); // replace HEAD, preserve author/parents
await git.commit({ message: "", amend: true, noEdit: true }); // keep HEAD's message
await git.commit({ message: "Fix typo", all: true }); // `git commit -am`: stage tracked changes first
await git.commit({ message: "" }); // `git commit`: opens the editor (see below)
await git.log({ oneline: true }); // also { revision: "feature" } and { all: true }
await git.log({ paths: ["src/app.ts"], author: "Ada", grep: "bug", ignoreCase: true });
await git.log({ revision: "main..feature", since: "2 days ago", clock: () => Date.now() });
await git.log({ paths: ["src/old.ts"], follow: true }); // follows exact git mv renames
await git.log({ graph: true, maxCount: 5, stat: true }); // `git log --graph -5 --stat` (patch: `-p`)
await git.showBranches(); // `git branch`
await git.createBranch("feature/login"); // `git branch feature/login [<start-point>]`
await git.deleteBranch("old", { force: false }); // `git branch -d old` (-D with force)
await git.renameBranch("main", { force: true }); // `git branch -M main`; { from: "old" } renames another
await git.switchBranch("feature/login"); // `git switch feature/login`, `git switch -`
await git.createAndSwitchBranch("bugfix", "main~1"); // `git switch -c bugfix [<start-point>]`
await git.detachHead("HEAD~1", { advice: false }); // `git switch --detach HEAD~1`
await git.listBranches(); // BranchState[] as data, no output
await git.merge("feature/login"); // fast-forward or merge commit; { noFastForward, fastForwardOnly }
await git.merge("feature/login", { squash: true }); // `git merge --squash`: stage only, no merge
await git.merge("feature/login", { noCommit: true }); // `git merge --no-commit`: leaves it pending
await git.continueMerge(); // `git merge --continue`
await git.abortMerge(); // `git merge --abort`

await git.diff({ staged: false, paths: [] }); // `git diff [--staged] [<path>...]`
await git.diff({ revisions: ["main...feature"] }); // `git diff HEAD~1`, `A B`, `A..B`, `A...B`
await git.restore(["a.txt"], { staged: true }); // `git restore [--staged] [--source <rev>] <path>`
await git.checkoutFiles({ paths: ["a.txt"], source: "HEAD~1", separated: true }); // `git checkout HEAD~1 -- a.txt`
await git.rm(["a.txt"], { cached: true }); // `git rm [--cached] [-r] [-f] <path>`
await git.reset({ mode: "hard", commit: "HEAD~1" }); // `git reset --hard HEAD~1`
await git.reset({ paths: ["a.txt"] }); // `git reset a.txt` (unstage)
await git.revert(["HEAD~3..HEAD"], { noCommit: true }); // `git revert -n HEAD~3..HEAD`
await git.cherryPick(["feature~3", "feature"], { recordOrigin: true }); // `git cherry-pick -x feature~3 feature`
await git.sequencer("revert", "continue"); // `git revert --continue | --abort | --skip`
await git.stashPush({ message: "wip", includeUntracked: false }); // `git stash push -m wip`
await git.stashList(); // `git stash list`
await git.stashApply("stash@{0}", { pop: true }); // `git stash pop`
await git.stashDrop(); // `git stash drop`
await git.stashShow(); // `git stash show`
await git.reflog("HEAD"); // `git reflog [show] [<branch>]`
await git.rebase("main"); // `git rebase main`
await git.rebase("main", { interactive: true }); // `git rebase -i main`: waits for the editor
await git.closeEditor(editedText); // the learner saved the file Git opened (see below)
await git.rebaseControl("continue"); // `git rebase --continue | --skip | --abort`
await git.listTags({ pattern: "v1.*", annotations: true }); // `git tag -l "v1.*" -n`
await git.createTag("v1.0", { annotated: true, message: "First release" }); // `git tag -a v1.0 -m ...`
await git.deleteTag("v1.0"); // `git tag -d v1.0`
await git.showBranches({ remotes: true, verbose: true }); // `git branch -r -vv`
await git.listRemotes({ verbose: true }); // `git remote -v`
await git.fetch("origin"); // `git fetch [origin]`
await git.pull({ mode: "rebase" }); // `git pull [--rebase | --no-rebase | --ff-only]`
await git.push({ remote: "origin", branch: "feature", setUpstream: true }); // `git push -u origin feature`
await git.setupRemote("origin", { branches: ["main"] }); // lesson setup only: a simulated clone
await git.setupRemoteCommit("origin", { branch: "main", message, files }); // setup: a teammate's push

await git.snapshot(); // read-only view used by @gitdojo/repository-state
```

An engine is bound to one workspace. Command methods **never reject**. They return:

See [command-coverage.md](./command-coverage.md) for the curriculum coverage matrix and current
boundaries around `git show`, `git mv`, interactive rebase and simulated remotes.

```ts
interface GitCommandResult<T> {
  ok: boolean;
  output: string; // Git-like terminal output ("" for silent commands such as add)
  data?: T; // normalized, engine-neutral data
  error?: GitEngineError; // { code, message, cause? }
}
```

Unexpected exceptions become `{ code: "UNKNOWN" }` with a generic message. The original error is
kept in `cause` for debugging and is never rendered.

### Error codes

| Code                    | When                                                                | Output                                                                                                |
| ----------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `NOT_A_REPOSITORY`      | Any command except `init` before `git init`                         | `fatal: not a git repository (or any of the parent directories): .git`                                |
| `NOTHING_TO_COMMIT`     | `commit` with nothing staged                                        | The `git status` report, e.g. `nothing to commit, working tree clean`                                 |
| `NO_COMMITS`            | `log` on an unborn branch                                           | `fatal: your current branch 'main' does not have any commits yet`                                     |
| `FILE_NOT_FOUND`        | `add` with a pathspec that matches nothing                          | `fatal: pathspec 'x' did not match any files`                                                         |
| `INVALID_ARGUMENT`      | Empty commit message, no pathspec, path outside repo                | e.g. `error: commit message is required`                                                              |
| `INVALID_BRANCH_NAME`   | A name Git's `check-ref-format` rules reject                        | `fatal: 'a..b' is not a valid branch name`                                                            |
| `BRANCH_EXISTS`         | Creating a branch that exists (or clashes with `x/y`)               | `fatal: a branch named 'main' already exists`                                                         |
| `BRANCH_NOT_FOUND`      | Switching to a branch that does not exist                           | `fatal: invalid reference: x`                                                                         |
| `CHECKOUT_CONFLICT`     | Switching or merging would overwrite uncommitted work               | Git's `Your local changes ... would be overwritten by ...` report                                     |
| `MERGE_CONFLICT`        | `merge` stopped with conflicts (`data.type: "conflict"`)            | `CONFLICT (content): Merge conflict in x` and the failure summary                                     |
| `MERGE_IN_PROGRESS`     | `merge` or `switch` while a merge is unfinished                     | `fatal: You have not concluded your merge (MERGE_HEAD exists).`                                       |
| `UNRESOLVED_CONFLICTS`  | `commit` while conflicts remain                                     | `error: Committing is not possible because you have unmerged files.`                                  |
| `NO_MERGE`              | `merge --abort` / `--continue` with no merge in progress            | `fatal: There is no merge to abort (MERGE_HEAD missing).`, or `no merge in progress` for `--continue` |
| `NOT_FAST_FORWARD`      | `merge --ff-only` when the branches have diverged                   | `fatal: Not possible to fast-forward, aborting.`                                                      |
| `INVALID_REVISION`      | A commit-ish that names no commit                                   | e.g. `fatal: bad revision 'x'`, `fatal: invalid reference: x`                                         |
| `BRANCH_CHECKED_OUT`    | `branch -d` on the current branch                                   | `error: cannot delete branch 'main' used by worktree at ...`                                          |
| `BRANCH_NOT_MERGED`     | `branch -d` on a branch with unmerged commits                       | `error: the branch 'x' is not fully merged.`                                                          |
| `OPERATION_IN_PROGRESS` | Starting a revert, cherry-pick, rebase... mid-operation             | e.g. `error: a cherry-pick is already in progress`                                                    |
| `NO_OPERATION`          | `--continue` / `--abort` with nothing in progress                   | e.g. `fatal: No rebase in progress?`                                                                  |
| `LOCAL_CHANGES`         | Uncommitted work in the way (pick, stash apply, rebase)             | e.g. `error: your local changes would be overwritten by revert.`                                      |
| `UNMERGED_PATH`         | `restore` on a file that is still in conflict                       | `error: path 'x' is unmerged`                                                                         |
| `NO_STASH`              | `stash apply/pop/drop/show` with no or a bad entry                  | `No stash entries found.`                                                                             |
| `NOT_ON_BRANCH`         | `rebase` on a detached HEAD                                         | `fatal: You are not currently on a branch.`                                                           |
| `EMPTY_COMMIT`          | A cherry-pick or revert that would change nothing                   | `nothing to commit, working tree clean` and why                                                       |
| `EMPTY_RANGE`           | A cherry-pick or revert of a range with no commits in it            | `error: empty commit set passed`                                                                      |
| `TAG_EXISTS`            | `tag <name>` when the tag exists                                    | `fatal: tag 'v1.0' already exists`                                                                    |
| `TAG_NOT_FOUND`         | `tag -d` on an unknown tag                                          | `error: tag 'v1.0' not found.`                                                                        |
| `INVALID_TAG_NAME`      | A tag name `check-ref-format` rejects                               | `fatal: 'a..b' is not a valid tag name.`                                                              |
| `REMOTE_NOT_FOUND`      | `fetch` / `pull` / `push` to a remote that does not exist           | `fatal: 'x' does not appear to be a git repository`                                                   |
| `NO_UPSTREAM`           | `push` / `pull` with no arguments on a branch with no upstream      | `fatal: The current branch x has no upstream branch.`                                                 |
| `PUSH_REJECTED`         | A push that is not a fast-forward of the remote branch              | ` ! [rejected] main -> main (fetch first)` and Git's hints                                            |
| `DIVERGENT_BRANCHES`    | `pull` with no `--rebase` / `--no-rebase` when both moved on        | `fatal: Need to specify how to reconcile divergent branches.`                                         |
| `EDITOR_OPEN`           | Anything that changes the repository while Git waits for the editor | `error: Git is waiting for you to close the editor (...)`                                             |
| `INVALID_TODO`          | An interactive rebase todo list Git cannot run                      | e.g. `error: invalid line 2: frob abc1234`                                                            |
| `CONFIG_NOT_SET`        | `config <name>` or `--unset` for a setting with no value            | Nothing, as in Git                                                                                    |
| `UNKNOWN`               | Unexpected internal failure                                         | Generic message                                                                                       |

### Behavior notes

- `init` uses `init.defaultBranch` from `git config --global` as the first branch, else `main`
  (lesson setup always passes `main`). Running it twice prints
  `Reinitialized existing Git repository` and keeps history.
- `config [--global | --local] [--get | --unset | --list] <name> [<value>]` reads and writes
  `.git/config` or the learner's `~/.gitconfig`, which lives at `/gitdojo-home/.gitconfig`,
  outside every workspace, so it is shared by all of them like a real home directory. Edits
  change only the lines involved. `user.name` and `user.email` (local over global) are the author
  and committer of the learner's commits, the tagger of their tags and the identity in reflogs,
  falling back to `GitDojo Learner <learner@gitdojo.local>`; lesson setup commits always use that
  default. They may not contain `<`, `>` or line breaks. `commit --amend --reset-author` re-authors
  the latest commit with the current identity. `pull.rebase` and `pull.ff` choose `pull`'s mode.
- `mv [-f] <source>... <destination>` renames tracked files or whole directories (untracked files
  inside move along unstaged), or moves several sources into an existing directory. The index
  entry moves, so unstaged edits stay unstaged. Untracked sources, existing destinations (without
  `-f`) and moving a directory into itself fail with Git's messages.
- `show` of a merge prints `Merge: a b` and a combined (`--cc`) diff: only paths and hunks that
  differ from every parent, one marker column per parent. A clean merge shows its metadata only;
  a conflict resolution shows up as `++` lines.
- `add` validates every pathspec before changing the index, so a typo stages nothing. A pathspec
  also stages deletions under it, like modern Git (`git add .` records removed files).
- `status` mirrors Git's long format, including its hints.
- `commit` prints `[main (root-commit) abc1234] message`, the number of files changed, and
  `create mode` / `delete mode` lines. Without `-m` (an empty `message`) it opens the editor on
  `COMMIT_EDITMSG` with Git's status comments, once there is something to commit; a merge or
  other operation being concluded still uses its prepared message, and a blank `-m` is refused.
  `-a` (`all`) stages edits and deletions of tracked files just before committing (when the
  editor is saved, if one opens), never new files.
- `log` shows decorations (`HEAD -> main`) and supports `--oneline`. `-n` / `-<number>` limits
  the count; `--stat` and `-p` add each commit's diffstat (without mode lines) or path-limited
  patch against its parent, and nothing for merges, as in Git. `-- <path>...` filters by changed
  paths; `--follow <path>` continues across exact-content renames made with `git mv`.
  `--author` and `--grep` use regular-expression matching (`-i` ignores case).
  `--since` / `--after` and `--until` / `--before` accept absolute dates and relative forms such
  as `2 days ago`; date bounds use commit timestamps, while the displayed date uses the author's
  recorded timezone. Relative dates accept an injectable millisecond clock for deterministic
  tests. `<a>..<b>` shows commits reachable from `b` but not `a`; `<a>...<b>` shows commits unique
  to either side. `--graph` lists commits in topological order and draws Git's lanes (`*`, `|`,
  `|\`, `|/`) in front of every line (`src/engine/log-graph.ts`); several lanes joining at once get
  one diagonal each rather than Git's longer routing.
- `branch -m [<old>] <new>` renames the current branch (or `old`), moving its reflog (with a
  `Branch: renamed ...` entry) and upstream. It works on an unborn branch, renaming to the same
  name does nothing (so `git branch -M main` always works), and `-M` replaces another branch with
  the new name, but never the one checked out.
- `diff` compares against commits too: `git diff <commit>` (working tree, or the staging area with
  `--staged`), `git diff <a> <b>` / `<a>..<b>` (two trees) and `<a>...<b>` (from their merge
  base). Words before `--` are commits while they name one, then paths; a word that is neither is
  refused with Git's `ambiguous argument` message.
- `git branch` lists branches sorted by name with `*` on the current one. An unborn branch is not
  listed (it does not exist until its first commit), but `listBranches()` and the snapshot still
  report it so the UI can show it. Creating a branch before the first commit fails with
  `fatal: not a valid object name: 'main'`, like Git.
- `switch` only touches paths whose committed content differs between the two branch tips;
  everything else, including uncommitted work, carries over, as in Git. If a path that would change
  has local modifications, or an untracked file would be overwritten, it refuses with Git's
  message and changes nothing. Emptied directories are removed.
- `switch -c` on an unborn branch just repoints HEAD, so the first commit lands on the new name.
- `git checkout <branch>`, `git checkout -b <name> [<start>]` and `git checkout <commit>` are
  routed to the same methods for comparison with older tutorials; an unknown name is reported as
  a pathspec, as Git does. Lessons teach `git switch`. `checkoutFiles` is
  `git checkout [<commit>] [--] <path>...`: `git restore`, or with a commit
  `git restore --source <commit> --staged --worktree`. Without `--` it prints Git's
  `Updated N paths from the index` (or `from <tree>`); with `--` it is silent, as in Git.
- The snapshot's `allCommits` holds every commit reachable from any branch or HEAD, children before
  parents, so the graph can show branches you are not on.

### Merging

GitDojo implements `merge` itself on top of isomorphic-git's object, tree and merge-base
functions, so conflicts are deterministic and behave like Git's:

- **Up to date / fast-forward.** If the other branch is already contained, it prints
  `Already up to date.`. If the current branch has no commits of its own, the branch label moves
  forward (`Updating a..b` / `Fast-forward` plus a diffstat) and no commit is created, unless
  `--no-ff` is given.
- **Three-way merge.** Each path is compared across the merge base, ours and theirs. A path changed
  on one side takes that side; a path changed on both is merged line by line with diff3
  (`src/engine/text-merge.ts`). Like Git, edits must be separated by an unchanged line to merge
  cleanly. Without conflicts, a merge commit with two parents is created
  (`Merge made by the 'ort' strategy.`, message `Merge branch 'x'`).
- **Conflicts.** Conflicted files get Git's markers (`<<<<<<< HEAD` / `=======` /
  `>>>>>>> branch`); cleanly merged files are staged; HEAD does not move. The engine writes
  `.git/MERGE_HEAD`, `.git/MERGE_MSG` and `.git/GITDOJO_MERGE.json` (the conflict record, since
  isomorphic-git's index has no conflict stages). Modify/delete and add/add conflicts are reported
  too.
- **Resolving.** `git add <file>` marks a conflict resolved, but only once its marker lines are
  gone. Real Git accepts markers; GitDojo warns and keeps the conflict open, so markers never
  reach a commit. `git status` shows `Unmerged paths` / `All conflicts fixed but you are still
merging`. `git commit` refuses while conflicts remain, then creates the merge commit; `-m` is
  optional during a merge (the prepared message is used).
- **Aborting.** `git merge --abort` restores every path the merge touched to HEAD's version.
- **`--no-commit`.** The merge stops after staging its result, with the same state files as a
  conflicted merge but no conflicts (`snapshot.merge.conflicts` is empty). `git commit` or
  `git merge --continue` makes the two-parent commit. As in Git, a possible fast-forward still
  happens, unless `--no-ff` is given too.
- **`--squash`.** The combined changes are staged and `.git/SQUASH_MSG` lists the squashed commits.
  HEAD does not move, and there is no `MERGE_HEAD`, so nothing can be continued or aborted. The
  snapshot only says `squashPending`. The next `git commit` opens the editor with that message and
  makes an ordinary single-parent commit. Committing, resetting, stashing or switching branches
  removes the message. If the squash conflicts, `snapshot.merge` has `squash: true` until the last
  conflict is resolved; `git reset --hard` backs out.
- Merging refuses to overwrite uncommitted changes to paths it would change, and a three-way
  merge refuses while anything is staged. `switch` refuses during a merge.

### Revisions

Every command that takes a commit uses `resolveRevision` (`src/engine/revisions.ts`), which
understands what tutorials use: `HEAD` / `@`, tags (annotated tags are peeled to their commit),
branch names, remote-tracking branches (`origin/main`), full or abbreviated (4+) commit ids,
`~N` and `^` / `^N` suffixes in any combination (`HEAD~2^2`), and reflog positions
(`HEAD@{1}`, `main@{2}`). An unknown revision is reported with each command's own Git wording.

### Detached HEAD and branches

- `switch --detach <rev>` (and `git checkout <commit>`, which prints Git's long advice) points
  HEAD at a commit. `status` says `HEAD detached at abc1234`, `branch` lists
  `* (HEAD detached at abc1234)`, `log` decorates `(HEAD)`, and commits move HEAD directly.
- Leaving a detached HEAD whose commits no branch holds prints Git's warning
  (`Warning: you are leaving 1 commit behind...` with the `git branch <new-branch-name> <id>` hint);
  otherwise `Previous HEAD position was ...`.
- `git switch <commit>` refuses, as Git does: `a branch is expected, got commit`.
- `git switch -` returns to the previous branch, found in the reflog.
- `branch <name> <start-point>` / `switch -c <name> <start-point>` create branches elsewhere;
  `branch -d` refuses unmerged branches and the current one, `-D` forces.

### Reflog

isomorphic-git keeps no reflogs, so GitDojo writes them in Git's own format
(`.git/logs/HEAD`, `.git/logs/refs/heads/<branch>`) whenever HEAD or a branch moves: `commit:`,
`commit (initial):`, `commit (merge):`, `checkout: moving from x to y`, `merge x: Fast-forward`,
`reset: moving to HEAD~1`, `revert:`, `cherry-pick:`, `rebase (start|pick|finish):`,
`branch: Created from HEAD`. `git reflog` prints them newest first with decorations; the snapshot
exposes HEAD's as `reflog`. Lesson setup writes entries too, so "lost commit" scenarios are real.

### Undoing changes

- `diff` compares the staging area with the working tree (`--staged`: HEAD with the staging
  area) and prints unified diffs with three lines of context, `index a..b` headers,
  `new file` / `deleted file` modes and `\ No newline at end of file`. Untracked files are not
  shown. `data.files` has the hunks for the UI.
- `restore <path>` copies the staged version over the file; `--staged` copies HEAD's into the
  staging area (unstaging); both together restore from HEAD; `--source <rev>` takes another
  commit's version. Only tracked paths match, and conflicted paths are refused.
- `reset` moves the current branch (or a detached HEAD): `--soft` touches nothing else, `--mixed`
  (default) resets the staging area and prints `Unstaged changes after reset:`, `--hard` also
  resets tracked files (untracked files survive) and prints `HEAD is now at ...`. A word that is
  no revision but names a tracked file is a path: `git reset README.md` unstages it, as does
  `git reset HEAD -- README.md`. Resets abandon a stopped operation; `--soft` refuses during one.
- `rm` deletes tracked files and stages the deletion (`--cached` only untracks), refuses local
  modifications without `-f`, needs `-r` for folders, and resolves conflicted paths it removes.

### Revert, cherry-pick and rebase

All three apply a commit's changes with the same three-way machinery as merges
(`src/engine/three-way.ts`):

- **cherry-pick** applies the commit's changes (base: its parent) on top of HEAD and keeps the
  original message and author (`[main abc1234] Fix typo` / ` Date: ...`).
- **revert** applies them backwards (base: the commit, theirs: its parent) as
  `Revert "<subject>"\n\nThis reverts commit <oid>.`. History only grows.
- **rebase** detaches HEAD at the upstream, replays the branch's own commits (oldest first,
  merges dropped, already-applied changes skipped), then moves the branch and reattaches HEAD:
  `Successfully rebased and updated refs/heads/x.`. A branch with nothing of its own is
  fast-forwarded; one already on top prints `Current branch x is up to date.` It refuses with
  local changes or a detached HEAD. Interactive rebases: see below.

Merge commits are refused (`is a merge but no -m option was given`). Conflicts stop the
operation exactly like a merge: markers are labelled `HEAD` and `abc1234 (subject)` (revert:
`parent of abc1234 (subject)`), `status` explains how to continue, and the conflict record in
`.git/GITDOJO_MERGE.json` has a `kind` (`merge`, `revert`, `cherry-pick`, `rebase`; records
without one are merges). `--continue` (or `git commit`) records the commit; `--abort` puts
everything back; `rebase --skip` drops the stopped commit and goes on.

**Several commits.** `cherry-pick` and `revert` take any number of commits and ranges
(`src/commands/pick.ts`). Separate commits are applied as typed. As soon as one argument is a range
(`a..b`, `a...b`), everything typed is one set, oldest first to pick and newest first to revert. A
range with nothing in it is refused (`EMPTY_RANGE`).

- The conflict record's `sequence` holds the HEAD to go back to, where the sequence left HEAD, the
  commits still to apply and `-x`. It is rewritten before each commit, so a reload at any point can
  resume. The snapshot exposes it as `merge.sequence` (`{ remaining, paused? }`).
- `--continue` commits the stopped commit and applies the rest; `--skip` drops it first; `--abort`
  goes back to the first HEAD, or only cleans up (with Git's warning) if the learner moved HEAD.
- `paused` means no commit is half-applied: the learner ran `git commit` or `git reset` on the
  stopped one, or the next one could not start (local changes in the way, a merge commit).
- A commit whose changes are already there stops the sequence until `--skip`. A single one just
  fails and leaves nothing in progress.
- `-n` applies to the index instead of HEAD and commits nothing. The last message waits in
  `MERGE_MSG` for `git commit`. As in Git, `revert -n` stays in progress until then, while
  `cherry-pick -n` does not.

Differences from Git, all on purpose:

- `--allow-empty` is not supported, so its advice is left out.
- A sequence whose very first commit cannot start leaves nothing in progress.
- After local changes blocked a commit, `--continue` tries it again. Git silently drops it.
- A range mixed with separate commits is still applied parents first. Git's order then depends on
  the order of the arguments.

### Interactive rebase and the editor

Real Git starts an editor and waits for it to exit. GitDojo's editor is part of the page, so the
wait is **state**: `.git/GITDOJO_EDITOR.json` records which file Git opened, its text, and what
happens once it is saved (Git's own `git-rebase-todo` is written next to it). The snapshot exposes
it as `editor` (`{ file, purpose: "todo" | "message", operation, content, error? }`) and the web
app shows it in a dialog; the terminal command stays busy until the learner closes it.
`operation` is `rebase`, `commit` (`git commit`, or `git commit --amend` without `-m` or
`--no-edit`, editing `COMMIT_EDITMSG`) or `tag` (`git tag -a` without `-m`, editing `TAG_EDITMSG`). `closeEditor`
carries the operation on with the saved text; `abortEditor` is closing without saving:
`git rebase --abort` for a rebase, and no commit or tag otherwise (`Aborting commit due to empty
commit message.` / `fatal: no tag message?`). An empty message keeps the editor open with the
reason, for all three.

- `git rebase -i <upstream>` checks the same preconditions as a rebase, then writes the todo list
  (`pick <id> <subject>` per commit not on `upstream`, oldest first, with Git's help comments) and
  returns `data.status: "editing"`. **Nothing has changed yet**: HEAD is still on the branch.
- `closeEditor(text)` parses the saved todo list. Every Git todo command except `exec` and
  `update-ref` is supported, with its short form: `pick`, `reword`, `edit`, `squash`,
  `fixup [-C | -c]`, `drop`, `break`, `label`, `reset` and `merge [-C | -c <commit>] <label>
[# <oneline>]`. Lines can be reordered, deleted lines drop their commit, `#` lines are ignored,
  and an empty list is `Nothing to do`. `exec` is refused because there is no shell (the message
  suggests a `break` instead), as are unknown words, unknown commits, a `reset` or `merge` naming
  a label no earlier `label` line set (`onto` is always defined), octopus merges and a first
  `squash`/`fixup` (Git's `cannot 'squash' without a previous commit`). A refused list keeps the
  editor open with the learner's text and the reason in `error`.
- Steps then run with the same three-way machinery as `git rebase`. A `pick` whose parent is
  already HEAD keeps the original commit, as Git does, so an unchanged plan changes nothing.
  `squash`/`fixup` fold their changes into the previous commit (keeping its author); at the end
  of a chain with a `squash`, Git asks for the combined message (`# This is a combination of N
commits.`). `reword` asks for a new message. An empty message is refused and asked for again.
  `fixup -C` keeps the fixup commit's message instead of the previous one; `fixup -c` does the
  same, then opens the editor on it.
- `edit` replays its commit and stops (`data.status: "stopped"`, `Stopped at abc1234...`); `break`
  stops between steps. While stopped, `status` says so, HEAD may move freely (`git commit
--amend`, `git reset HEAD~1` to split the commit, new commits), and `git rebase --continue`
  replays the rest on top of wherever HEAD is. It refuses staged or unstaged changes, as Git
  does. `git reset` keeps the rebase in progress (only a stopped step's conflicts are given up).
- `label <name>` names HEAD; `reset <label>` checks that point out (detached); `merge <label>`
  three-way merges it into HEAD and records a merge commit, with the `-C` commit's message and
  author, the line's `# oneline`, or `Merge branch '<label>'`. A merge that conflicts stops like
  a pick, and `--continue` (or `git commit`) records the merge with both parents. GitDojo never
  writes these lines itself (there is no `--rebase-merges`); learners type them to rebuild merges.
- Conflicts stop exactly like a regular rebase (`interactive rebase in progress` in `status`);
  `--continue` finishes the stopped step the way its action says (a new commit, a fold, or a
  reword that then asks for the message).
- `git rebase --abort` works at every point, including while the todo list or a message is open.
  While Git waits, every other command that changes the repository is refused with
  `EDITOR_OPEN`; `status`, `log`, `diff`, `reflog` and listing commands still work.
- Reflog entries use Git's wording: `rebase (start)`, `rebase (pick)`, `rebase (squash)`,
  `rebase (fixup)`, `rebase (reword)`, `rebase (reset): '<label>'`, `rebase (merge)`,
  `rebase (finish)`.

### Tags

- `git tag` lists tags by name; `-l <pattern>` filters with `*` / `?` globs; `-n` adds each
  annotated tag's message (or the commit subject for a lightweight tag).
- `git tag <name> [<commit>]` creates a lightweight tag (a ref to the commit);
  `git tag -a <name> -m <message> [<commit>]` an annotated tag object, tagged by the learner.
  `-m` alone also makes an annotated tag, as in Git; `-a` without `-m` opens `TAG_EDITMSG` in the
  editor, and the tag is created at the commit named when it opened. An empty `-m` is refused
  (`fatal: no tag message?`).
- `git tag -d <name>` deletes a tag (`Deleted tag 'v1.0' (was abc1234)`); the commit stays.
- Tag names follow branch-name rules. Tags decorate `git log` (`tag: v1.0`), resolve as revisions,
  keep their commits in `allCommits` (and the graph), and appear in the snapshot's `tags`, peeled
  to their commit. `git switch v1.0` says `a branch is expected, got tag 'v1.0'`.
- `git push --tags` pushes every tag, `git push <remote> <tag>` one; a tag the server already has
  at another commit is rejected `(already exists)` unless forced. `git fetch` brings the server's
  tags down, never replacing a local tag of the same name.

### Simulated remotes

GitDojo has no network, so every remote is **simulated** inside the workspace
(`src/engine/remote-store.ts`):

- A remote is a normal `[remote "<name>"]` entry in `.git/config`, usually with a
  `gitdojo://simulated/<name>.git` URL that cannot be mistaken for a real one. The branches and
  tags each pretend server has live in `.git/GITDOJO_REMOTES.json`, keyed by URL (records from
  before that, keyed by remote name, move over the first time a remote changes).
- The server shares the workspace's object database. A commit "only on the server" is stored, but
  no local ref reaches it, so `git log --all`, the graph and every validator ignore it until a
  fetch moves `origin/*` onto it. Commits only ever cross the boundary through `fetch`, `pull` and
  `push`.
- Lesson setup creates remotes with `setupRemote` (a "clone" that gives each listed branch a
  remote-tracking branch and an upstream) and `setupRemoteCommit` (commits somebody else pushed).
  Learners manage them with `git remote add | remove | rename | set-url | get-url`: `rename`
  moves the remote-tracking branches and upstreams too, `remove` deletes them. Any URL is
  accepted; one no server exists for yet is an empty repository, as if just created on a host,
  and pushing to it creates the branch there. Pushes to a URL that is not `gitdojo://...` say that
  nothing left the browser.
- `git clone <url> [.]` needs an empty workspace (each holds one repository, so it clones into
  `.`; another folder name is refused with that hint). Lesson setup's `setupCloneSource(name)`
  moves the history it built into `/gitdojo-servers/<workspace>/<name>.git`, outside every
  workspace, and empties the workspace; cloning `gitdojo://simulated/<name>.git` copies the
  objects back, adds `origin`, fetches every branch and tag, and checks out the server's current
  branch tracking `origin/<branch>` (reflog: `clone: from <url>`). Other URLs fail with the
  no-network message.

Behaviour:

- `git remote [-v]` lists remotes. `git fetch [<remote>]` copies the server's branches into
  `refs/remotes/<remote>/*` and prints Git's `From <url>` report (`a..b`, `[new branch]`,
  `(forced update)`); nothing when nothing changed. Branches, the index and files never move.
- `git push [-u] [<remote> [<branch>]]` follows `push.default=simple`: without arguments it needs
  an upstream (`--set-upstream` hint otherwise); `-u` records one. A push that is not a
  fast-forward is rejected: `(fetch first)` when the server's commit is unknown locally,
  `(non-fast-forward)` once it has been fetched. `--force-with-lease` replaces the branch only if
  the server still has what `origin/<branch>` says (`(stale info)` otherwise); `--force` always
  does; both print `+ a...b (forced update)`. `--delete <branch>` (or `:<branch>`) deletes it on
  the server and its remote-tracking branch. `src:dst` refspecs are not supported.
- `git pull [--rebase | --no-rebase | --ff-only] [<remote> [<branch>]]` fetches, then
  fast-forwards when it can. When both sides have new commits and no mode is given it refuses
  with Git's `Need to specify how to reconcile divergent branches` (the fetch has already
  happened); `--rebase` rebases onto the upstream, `--no-rebase` merges
  (`Merge branch 'main' of <url>`), `--ff-only` refuses. Without an option, `pull.rebase`
  (`true` / `false`) and `pull.ff=only` from `git config` choose, as the refusal's hint says.
- `git status` reports `ahead` / `behind` / `diverged` / `up to date` against the upstream, and
  `git branch -vv` shows `[origin/main: ahead 1, behind 2]`. `git branch -r` and `-a` list
  remote-tracking branches. `-v` and `-vv` both show the upstream.
- `git switch <name>` with no such branch but exactly one `origin/<name>` creates a tracking
  branch (`branch 'x' set up to track 'origin/x'.`), as do `git switch -c x origin/x` and
  `git branch x origin/x`. `git merge` and `git rebase` accept `origin/main`, tags and commit ids.
- The snapshot exposes `remotes` (with the server's branches, for validators and the labelled
  "Simulated remote" panel), `remoteBranches` and each branch's `upstream`.

### Stash

Git stores stashes as special commits; GitDojo keeps them as records in `.git/GITDOJO_STASH.json`
(newest first), which keeps behaviour deterministic for small text files:

- `stash` / `stash push [-m <msg>] [-u]` saves staged and unstaged changes to tracked files (and
  untracked ones with `-u`), then puts those paths back to HEAD.
  `Saved working directory and index state WIP on main: abc1234 Subject`.
- `stash apply` / `pop` merge the saved edits into the current files. New files come back
  staged, edits unstaged, as in Git. If HEAD moved since, changes merge line by line; conflicts
  get `Updated upstream` / `Stashed changes` markers and the entry is kept. Local changes to the
  same files are refused.
- `stash list`, `drop`, `show` (a diffstat) accept `stash@{n}` or `n`.

### Racy Git and inodes

isomorphic-git detects edits by comparing file stats at one-second resolution, so a same-size
rewrite within a second looks unchanged unless the inode changes. LightningFS hands out
`highest inode + 1`, so deleting and recreating a file can reuse the same number. `replaceFile`
(`src/filesystem/fs-helpers.ts`) writes a temporary file first and renames it into place, which
guarantees a new inode; every working-tree write goes through it.

### Status classification

isomorphic-git reports each path as a `[HEAD, WORKDIR, STAGE]` triple. `classifyStatusRow` turns
that into `{ staged, unstaged }` changes (`added | modified | deleted` and
`modified | deleted | untracked`). `status`, `add`, `commit` and `snapshot` all share this function,
and `status-matrix.test.ts` documents every combination.

## Adding a Git command

1. Add a spec to `GIT_COMMAND_SPECS` in `packages/command-parser/src/commands.ts` (flags, required
   flags, whether it accepts arguments), and remove it from `PLANNED_GIT_COMMANDS`.
2. Implement it in `packages/git-engine/src/commands/<name>.ts`, returning a `GitCommandResult`.
3. Add the method to the `GitEngine` interface and `IsomorphicGitEngine`.
4. Route it in `packages/command-parser/src/router/router.ts`.
5. If it changes something learners should see, extend `GitRepositorySnapshot` and the mapping in
   `@gitdojo/repository-state`.
6. Add tests at each layer.

The browser needs a global `Buffer` for isomorphic-git; `src/polyfills.ts` provides it and is
imported first by the package entry point.
