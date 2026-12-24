import { type PlayStep } from "./test-utils";

function rewriteTodo(actions: Record<string, string | null>): PlayStep {
  return {
    editor: (todo) =>
      todo
        .split("\n")
        .flatMap((line) => {
          const match = /^pick (\S+) (.*)$/.exec(line);
          if (!match) return [line];
          const [, oid = "", subject = ""] = match;
          const action = Object.hasOwn(actions, subject) ? actions[subject] : "pick";
          return action === null ? [] : [`${action ?? "pick"} ${oid} ${subject}`];
        })
        .join("\n"),
  };
}

const saveMessage = (message: string): PlayStep => ({ editor: () => `${message}\n` });

const AUTH_RESOLVED = [
  'export const provider = "password";',
  "// Session settings",
  "export const timeout = 60;",
  "export const rememberMe = true;",
  "",
].join("\n");

/** Reference browser solution for every hands-on curriculum lesson. Test-only; never in the UI. */
export const LESSON_REFERENCE_SOLUTIONS: Readonly<Record<string, readonly PlayStep[]>> = {
  "git-init": ["git init"],
  "git-status": [
    "git status",
    "git add README.md",
    "git add todo.txt",
    'git commit -m "Update README and add todo list"',
  ],
  "git-add": ["git add README.md", "git add index.js", "git add ."],
  "git-commit": [
    "git add README.md",
    'git commit -m "Add README"',
    "git add index.js",
    'git commit -m "Add app entry point"',
  ],
  "clone-a-repository": ["git clone gitdojo://simulated/origin.git .", "git switch feature/radar"],
  "force-push-safely": [
    "git add login.css",
    "git commit --amend --no-edit",
    "git push",
    "git push --force-with-lease",
  ],
  "git-config": [
    'git config --global user.name "Ada Lovelace"',
    'git config --global user.email "ada@example.com"',
    "git add README.md",
    'git commit -m "Add README"',
    "git add recipes/soup.md",
    'git commit -m "Add soup recipe"',
  ],
  "git-log": ["git log", "git add CHANGELOG.md", 'git commit -m "Add changelog"'],
  "first-repository-challenge": ["git init", "git add .", 'git commit -m "Initial commit"'],
  "git-branch": ["git branch feature/login", "git branch bugfix/header", "git branch"],
  "git-switch": ["git switch feature/login", "git switch main", "git switch -c bugfix/header"],
  "commit-on-branch": [
    "git switch -c feature/login",
    "git add login.js",
    'git commit -m "Add login page"',
    "git switch main",
  ],
  "branching-challenge": [
    "git branch feature/search",
    "git switch feature/search",
    "git add search.js",
    'git commit -m "Add search"',
    "git switch main",
  ],
  "fast-forward-merge": ["git merge feature/login", "git log --oneline"],
  "three-way-merge": ["git switch main", "git merge feature/login"],
  "merge-feature-into-main": [
    "git switch -c feature/search",
    "git add search.js",
    'git commit -m "Add city search"',
    "git switch main",
    "git merge feature/search",
  ],
  "merge-challenge": ["git merge feature/profile", "git merge bugfix/typo"],
  "resolve-first-conflict": [
    "git merge feature/login",
    { write: "src/auth.ts", content: AUTH_RESOLVED },
    "git add src/auth.ts",
    "git commit",
  ],
  "multiple-file-conflict": [
    "git merge feature/checkout",
    {
      write: "src/auth.ts",
      content:
        'export const provider = "password";\n// Session settings\nexport const timeout = 15;\n',
    },
    "git add src/auth.ts",
    {
      write: "src/config.ts",
      content: 'export const config = {\n  region: "eu-west",\n  // Network\n  retries: 5,\n};\n',
    },
    "git add src/config.ts",
    "git status",
    "git commit",
  ],
  "conflict-challenge": [
    "git switch main",
    "git merge feature/tax",
    {
      write: "src/pricing.ts",
      content: [
        "export function total(subtotal: number): number {",
        "  const discount = subtotal * 0.1;",
        "  return (subtotal - discount) * 1.08;",
        "}",
        "",
      ].join("\n"),
    },
    {
      write: "src/cart.ts",
      content: 'export const currency = "USD";\n// Limits\nexport const maxItems = 50;\n',
    },
    "git add .",
    'git commit -m "Merge feature/tax"',
  ],
  "git-diff": [
    "git diff",
    "git add src/price.js",
    "git diff --staged",
    'git commit -m "Fix total for empty carts"',
  ],
  "git-restore": ["git restore --staged notes.md", "git restore index.html"],
  "git-reset": ["git reset HEAD~1", "git add src/login.js", 'git commit -m "Add login form"'],
  "git-revert": ["git log --oneline", "git revert HEAD~1"],
  "git-stash": ["git stash", "git switch main", "git switch feature/profile", "git stash pop"],
  "git-cherry-pick": ["git log --oneline feature/charts", "git cherry-pick feature/charts~1"],
  "git-reflog": ["git reflog", "git reset --hard HEAD@{1}"],
  "git-rebase": ["git rebase main"],
  "git-rebase-interactive": [
    "git log --oneline",
    "git rebase -i main",
    rewriteTodo({ "Fix typo in search box": "fixup", "Add debug logging": "drop", wip: "reword" }),
    saveMessage("Highlight search matches"),
  ],
  "git-tag": [
    "git tag v0.9 HEAD~1",
    'git tag -a v1.0 -m "Version 1.0"',
    "git tag -n",
    "git tag -d temp-release",
  ],
  "push-a-branch": [
    "git remote -v",
    "git push -u origin feature/alerts",
    "git branch -vv",
    "git add alerts.css",
    'git commit -m "Style weather alerts"',
    "git push",
  ],
  "sync-with-remote": ["git push", "git fetch", "git status", "git pull --rebase", "git push"],
  gitignore: [
    { write: ".gitignore", content: "node_modules/\n*.log\n.env\n" },
    "git add .gitignore",
    'git commit -m "Ignore logs, node_modules and .env"',
  ],
  "git-rm": [
    "git rm -r dist",
    "git rm --cached .env",
    'git commit -m "Remove build output and untrack .env"',
  ],
  "git-checkout": [
    "git checkout -b feature/legacy",
    "git checkout -- config.js",
    "git checkout main",
  ],
  "branch-cleanup": [
    "git branch -v",
    "git branch -m featrue/header feature/header",
    "git branch -d feature/footer",
    "git branch -D spike/grid",
  ],
  "reading-history": [
    "git log --graph --all --oneline",
    "git log --stat feature/pricing",
    "git tag tax-change feature/pricing~1",
    "git branch review/catalog feature/catalog",
  ],
  "detached-head": [
    "git switch --detach HEAD~2",
    "git add draft.md",
    'git commit -m "Try type scale draft"',
    "git switch -c experiment/type-scale",
    "git switch main",
  ],
  "compare-branches": [
    "git diff main..feature/search",
    "git diff main feature/search -- debug.js",
    "git switch feature/search",
    "git rm debug.js",
    'git commit -m "Remove debug helper"',
    "git switch main",
    "git merge feature/search",
  ],
  "merge-options": [
    "git merge --ff-only bugfix/conflict",
    "git merge bugfix/conflict",
    "git merge --abort",
    "git merge --no-ff feature/badge",
  ],
  "squash-merge": ["git merge --squash feature/search", 'git commit -m "Add search"'],
  "restore-old-version": [
    "git show HEAD~2:config.json",
    "git restore --source HEAD~2 config.json",
    "git add config.json",
    'git commit -m "Restore working config.json"',
  ],
  "multiple-stashes": [
    'git stash push -m "dark theme"',
    'git stash push -u -m "draft notes"',
    "git stash list",
    "git stash show stash@{1}",
    "git stash apply stash@{1}",
    "git stash drop stash@{0}",
  ],
  "rebase-conflict": [
    "git rebase main",
    {
      write: "src/banner.ts",
      content:
        'export const title = "Bookstore";\nexport const subtitle = "Welcome, reader! Autumn reading picks";\n',
    },
    "git add src/banner.ts",
    "git rebase --continue",
  ],
  "fork-workflow": [
    "git remote add upstream gitdojo://simulated/upstream.git",
    "git fetch upstream",
    "git rebase upstream/main",
    "git switch feature/shortcuts",
    "git rebase main",
    "git switch main",
    "git push",
  ],
  "recovery-challenge": [
    "git reflog",
    "git reset --hard HEAD@{1}",
    "git stash pop",
    "git add src/app.js",
    'git commit -m "Add export button"',
  ],
};
