import {
  CLONE_USAGE,
  CONFIG_USAGE,
  MERGE_USAGE,
  PICK_USAGE,
  REBASE_USAGE,
  TAG_USAGE,
  type GitEngine,
  type GitPullMode,
  type GitSequencerAction,
} from "@gitdojo/git-engine";
import { type GitCommandResult } from "@gitdojo/shared-types";
import {
  GIT_COMMAND_SPECS,
  isBuiltinProgram,
  isSupportedGitCommand,
  type SupportedGitCommand,
} from "../commands";
import { parseCommand, notAGitCommandMessage } from "../parser";
import { tokenize } from "../tokenizer";
import { type ParsedCommand } from "../types";
import { commandHelpText, helpText } from "./help";
import { type CommandExecutionContext, type CommandExecutionResult } from "./types";

type GitHandler = (
  parsed: ParsedCommand,
  context: CommandExecutionContext,
) => Promise<GitCommandResult>;

type StashHandler = (
  parsed: ParsedCommand,
  /** The stash entry (`stash@{1}`) or pathspec after the subcommand. */
  reference: string | undefined,
  context: CommandExecutionContext,
) => Promise<GitCommandResult>;

const pushStash: StashHandler = (parsed, reference, { git }) => {
  if (reference !== undefined) {
    return invalidArgument("fatal: GitDojo stashes all changes; pathspecs are not supported");
  }
  const message = parsed.flags.m;
  return git.stashPush({
    ...(typeof message === "string" ? { message } : {}),
    includeUntracked: parsed.flags.u === true,
  });
};

/** `git stash <subcommand>`; a bare `git stash` is `push`. */
const stashSubcommands = {
  push: pushStash,
  save: pushStash,
  list: (_parsed, _reference, { git }) => git.stashList(),
  apply: (_parsed, reference, { git }) => git.stashApply(reference),
  pop: (_parsed, reference, { git }) => git.stashApply(reference, { pop: true }),
  drop: (_parsed, reference, { git }) => git.stashDrop(reference),
  show: (_parsed, reference, { git }) => git.stashShow(reference),
} satisfies Record<string, StashHandler>;

function isStashSubcommand(name: string): name is keyof typeof stashSubcommands {
  return Object.hasOwn(stashSubcommands, name);
}

const gitHandlers: Record<SupportedGitCommand, GitHandler> = {
  init: (_parsed, { git }) => git.init(),
  status: (_parsed, { git }) => git.status(),
  add: (parsed, { git }) => git.add(parsed.args),
  commit: (parsed, { git }) => {
    const message = parsed.flags.m;
    const amend = parsed.flags.amend === true;
    if (parsed.flags["no-edit"] === true && !amend) {
      return invalidArgument("fatal: --no-edit requires --amend");
    }
    if (parsed.flags["reset-author"] === true && !amend) {
      return invalidArgument("fatal: --reset-author can be used only with --amend.");
    }
    return git.commit({
      message: typeof message === "string" ? message : "",
      amend,
      noEdit: parsed.flags["no-edit"] === true,
      resetAuthor: parsed.flags["reset-author"] === true,
      ...(parsed.flags.a === true ? { all: true } : {}),
    });
  },
  log: (parsed, { git }) => {
    const split = parsed.pathsFrom ?? parsed.args.length;
    const revisionArgs = parsed.args.slice(0, split);
    const [revision] =
      parsed.flags.follow === true && parsed.pathsFrom === undefined ? [] : revisionArgs;
    const paths =
      parsed.flags.follow === true && parsed.pathsFrom === undefined
        ? revisionArgs
        : parsed.args.slice(split);
    const count = parsed.flags.n;
    if (typeof count === "string" && !/^\d+$/.test(count)) {
      return invalidArgument(`fatal: '${count}': not an integer`);
    }
    return git.log({
      oneline: parsed.flags.oneline === true,
      all: parsed.flags.all === true,
      graph: parsed.flags.graph === true,
      stat: parsed.flags.stat === true,
      patch: parsed.flags.p === true,
      ...(typeof count === "string" ? { maxCount: Number(count) } : {}),
      ...(revision === undefined ? {} : { revision }),
      ...(paths.length > 0 ? { paths } : {}),
      ...(parsed.flags.follow === true ? { follow: true } : {}),
      ...(typeof parsed.flags.author === "string" ? { author: parsed.flags.author } : {}),
      ...(typeof parsed.flags.grep === "string" ? { grep: parsed.flags.grep } : {}),
      ...(parsed.flags.i === true ? { ignoreCase: true } : {}),
      ...(typeof parsed.flags.since === "string" ? { since: parsed.flags.since } : {}),
      ...(typeof parsed.flags.until === "string" ? { until: parsed.flags.until } : {}),
    });
  },
  show: (parsed, { git }) => git.show(parsed.args[0]),
  mv: (parsed, { git }) => git.mv(parsed.args, { force: parsed.flags.f === true }),
  branch: (parsed, { git }) => {
    const [name, startPoint] = parsed.args;
    const remove = parsed.flags.d === true || parsed.flags.D === true;
    const listing = parsed.flags.r === true || parsed.flags.a === true || parsed.flags.v === true;
    if (parsed.flags.m === true || parsed.flags.M === true) {
      if (listing || remove) {
        return invalidArgument(
          "fatal: GitDojo renames branches separately from listing or deleting them",
        );
      }
      if (name === undefined) return invalidArgument("fatal: branch name required");
      // `git branch -m <new>` renames the current branch; `git branch -m <old> <new>` another one.
      return git.renameBranch(startPoint ?? name, {
        ...(startPoint === undefined ? {} : { from: name }),
        force: parsed.flags.M === true,
      });
    }
    if (listing) {
      if (name !== undefined || remove) {
        return invalidArgument(
          "fatal: GitDojo lists branches with -r, -a and -v; create or delete them separately",
        );
      }
      return git.showBranches({
        remotes: parsed.flags.r === true,
        all: parsed.flags.a === true,
        verbose: parsed.flags.v === true,
      });
    }
    if (remove) {
      if (startPoint !== undefined) {
        return invalidArgument("fatal: GitDojo deletes one branch at a time");
      }
      return git.deleteBranch(name ?? "", { force: parsed.flags.D === true });
    }
    if (name === undefined) return git.showBranches();
    return git.createBranch(name, startPoint);
  },
  switch: (parsed, { git }) => {
    const create = parsed.flags.c;
    const [target] = parsed.args;
    if (typeof create === "string") {
      if (parsed.flags.detach === true) {
        return invalidArgument("fatal: options '-c' and '--detach' cannot be used together");
      }
      return git.createAndSwitchBranch(create, target);
    }
    // `git switch --detach` alone detaches at the current commit, like Git.
    if (parsed.flags.detach === true) return git.detachHead(target ?? "HEAD");
    return git.switchBranch(target ?? "");
  },
  merge: (parsed, { git }) => {
    for (const action of ["abort", "continue"] as const) {
      if (parsed.flags[action] !== true) continue;
      if (parsed.args.length > 0 || Object.keys(parsed.flags).length > 1) {
        return invalidArgument(`fatal: --${action} expects no arguments\n${MERGE_USAGE}`);
      }
      return action === "abort" ? git.abortMerge() : git.continueMerge();
    }
    if (parsed.flags.squash === true && parsed.flags["no-ff"] === true) {
      return invalidArgument("fatal: options '--squash' and '--no-ff' cannot be used together");
    }
    if (parsed.flags["no-ff"] === true && parsed.flags["ff-only"] === true) {
      return invalidArgument("fatal: options '--no-ff' and '--ff-only' cannot be used together");
    }
    return git.merge(parsed.args[0] ?? "", {
      noFastForward: parsed.flags["no-ff"] === true,
      fastForwardOnly: parsed.flags["ff-only"] === true,
      squash: parsed.flags.squash === true,
      noCommit: parsed.flags["no-commit"] === true,
    });
  },
  diff: (parsed, { git }) => {
    // Words before `--` may name commits; the engine tells them from paths, as Git does.
    const split = parsed.pathsFrom ?? parsed.args.length;
    return git.diff({
      staged: parsed.flags.staged === true,
      revisions: parsed.args.slice(0, split),
      paths: parsed.args.slice(split),
      separated: parsed.pathsFrom !== undefined,
    });
  },
  restore: (parsed, { git }) => {
    const source = parsed.flags.source;
    return git.restore(parsed.args, {
      staged: parsed.flags.staged === true,
      worktree: parsed.flags.worktree === true || parsed.flags.staged !== true,
      ...(typeof source === "string" ? { source } : {}),
    });
  },
  rm: (parsed, { git }) =>
    git.rm(parsed.args, {
      cached: parsed.flags.cached === true,
      recursive: parsed.flags.r === true,
      force: parsed.flags.f === true,
    }),
  reset: (parsed, { git }) => {
    const modes = (["soft", "mixed", "hard"] as const).filter(
      (mode) => parsed.flags[mode] === true,
    );
    if (modes.length > 1) {
      return invalidArgument(
        `fatal: --${modes[0] ?? ""} and --${modes[1] ?? ""} cannot be used together`,
      );
    }
    // `git reset <commit> -- <paths>`: only words before `--` can be a commit.
    const split = parsed.pathsFrom ?? parsed.args.length;
    const [commit, ...rest] = parsed.args.slice(0, split);
    const paths = [...rest, ...parsed.args.slice(split)];
    return git.reset({
      ...(modes[0] ? { mode: modes[0] } : {}),
      ...(commit === undefined ? {} : { commit }),
      ...(paths.length > 0 ? { paths } : {}),
    });
  },
  revert: (parsed, { git }) =>
    pick("revert", parsed, git) ?? git.revert(parsed.args, { noCommit: parsed.flags.n === true }),
  "cherry-pick": (parsed, { git }) =>
    pick("cherry-pick", parsed, git) ??
    git.cherryPick(parsed.args, {
      noCommit: parsed.flags.n === true,
      recordOrigin: parsed.flags.x === true,
    }),
  stash: (parsed, context) => {
    const [first, reference] = parsed.args;
    const subcommand = first ?? "push";
    if (!isStashSubcommand(subcommand)) {
      return invalidArgument(
        `error: unknown subcommand: \`${subcommand}'\nusage: ${GIT_COMMAND_SPECS.stash.usage}`,
      );
    }
    return stashSubcommands[subcommand](parsed, reference, context);
  },
  reflog: (parsed, { git }) => {
    const [first, second] = parsed.args;
    // `git reflog show main` and `git reflog main` mean the same.
    const ref = first === "show" ? second : first;
    if (first === "show" || second === undefined) return git.reflog(ref ?? "HEAD");
    return invalidArgument(
      `fatal: unexpected argument '${second}'\nusage: git reflog [show] [<branch>]`,
    );
  },
  rebase: (parsed, { git }) => {
    const action = sequencerAction(parsed);
    if (action === "conflict")
      return invalidArgument("fatal: choose one of --continue, --abort and --skip");
    if (action) return git.rebaseControl(action);
    return parsed.args[0] === undefined
      ? invalidArgument(REBASE_USAGE)
      : git.rebase(parsed.args[0], { interactive: parsed.flags.i === true });
  },
  tag: (parsed, { git }) => {
    const [name, target] = parsed.args;
    const message = typeof parsed.flags.m === "string" ? parsed.flags.m : undefined;
    if (parsed.flags.d === true) {
      if (target !== undefined) return invalidArgument("fatal: GitDojo deletes one tag at a time");
      return git.deleteTag(name ?? "");
    }
    if (parsed.flags.l === true || parsed.flags.n === true || name === undefined) {
      if (parsed.flags.a === true || message !== undefined) {
        return invalidArgument(`fatal: -a and -m create a tag; they need a tag name\n${TAG_USAGE}`);
      }
      if (target !== undefined) return invalidArgument(TAG_USAGE);
      return git.listTags({
        ...(name === undefined ? {} : { pattern: name }),
        annotations: parsed.flags.n === true,
      });
    }
    return git.createTag(name, {
      ...(target === undefined ? {} : { target }),
      ...(message === undefined ? {} : { message }),
      annotated: parsed.flags.a === true,
    });
  },
  config: (parsed, { git }) => {
    if (parsed.flags.global === true && parsed.flags.local === true) {
      return invalidArgument("error: only one config file at a time");
    }
    const scope =
      parsed.flags.global === true ? "global" : parsed.flags.local === true ? "local" : undefined;
    const actions = (["list", "get", "unset"] as const).filter(
      (flag) => parsed.flags[flag] === true,
    );
    if (actions.length > 1)
      return invalidArgument(`error: only one action at a time\n${CONFIG_USAGE}`);
    const [key, value] = parsed.args;
    const action = actions[0] ?? (value === undefined ? "get" : "set");
    if (action === "list" ? key !== undefined : action !== "set" && value !== undefined) {
      return invalidArgument(`error: wrong number of arguments\n${CONFIG_USAGE}`);
    }
    return git.config({
      action,
      ...(key === undefined ? {} : { key }),
      ...(value === undefined ? {} : { value }),
      ...(scope === undefined ? {} : { scope }),
    });
  },
  remote: (parsed, { git }) => {
    const [subcommand, first, second] = parsed.args;
    if (subcommand === undefined) return git.listRemotes({ verbose: parsed.flags.v === true });
    const usage = `usage: ${GIT_COMMAND_SPECS.remote.usage}`;
    const needs = (count: number, form: string) =>
      parsed.args.length - 1 === count ? null : invalidArgument(`usage: git remote ${form}`);
    switch (subcommand) {
      case "add":
        return (
          needs(2, "add <name> <url>") ??
          git.remote({ action: "add", name: first ?? "", url: second ?? "" })
        );
      case "remove":
      case "rm":
        return needs(1, "remove <name>") ?? git.remote({ action: "remove", name: first ?? "" });
      case "rename":
        return (
          needs(2, "rename <old> <new>") ??
          git.remote({ action: "rename", name: first ?? "", newName: second ?? "" })
        );
      case "set-url":
        return (
          needs(2, "set-url <name> <url>") ??
          git.remote({ action: "set-url", name: first ?? "", url: second ?? "" })
        );
      case "get-url":
        return needs(1, "get-url <name>") ?? git.remote({ action: "get-url", name: first ?? "" });
      default:
        return invalidArgument(`error: unknown subcommand: \`${subcommand}'\n${usage}`);
    }
  },
  clone: (parsed, { git }) => {
    const [url, directory] = parsed.args;
    return url === undefined
      ? invalidArgument(`fatal: You must specify a repository to clone.\n\n${CLONE_USAGE}`)
      : git.clone(url, directory);
  },
  fetch: (parsed, { git }) => git.fetch(parsed.args[0]),
  pull: (parsed, { git }) => {
    const modes = (["rebase", "no-rebase", "ff-only"] as const).filter(
      (flag) => parsed.flags[flag] === true,
    );
    if (modes.length > 1) {
      return invalidArgument("fatal: choose one of --rebase, --no-rebase and --ff-only");
    }
    const mode: GitPullMode | undefined =
      modes[0] === "rebase" ? "rebase" : modes[0] === "no-rebase" ? "merge" : modes[0];
    const [remote, branch] = parsed.args;
    return git.pull({
      ...(remote === undefined ? {} : { remote }),
      ...(branch === undefined ? {} : { branch }),
      ...(mode === undefined ? {} : { mode }),
    });
  },
  push: (parsed, { git }) => {
    const [remote, branch] = parsed.args;
    if (parsed.flags.f === true && parsed.flags["force-with-lease"] === true) {
      return invalidArgument("fatal: choose one of --force and --force-with-lease");
    }
    const force =
      parsed.flags["force-with-lease"] === true
        ? "lease"
        : parsed.flags.f === true
          ? "force"
          : null;
    return git.push({
      ...(remote === undefined ? {} : { remote }),
      ...(branch === undefined ? {} : { branch }),
      setUpstream: parsed.flags.u === true,
      ...(force === null ? {} : { force }),
      ...(parsed.flags.d === true ? { delete: true } : {}),
      ...(parsed.flags.tags === true ? { tags: true } : {}),
    });
  },
  // Kept for comparison with older tutorials: switching branches and visiting commits.
  checkout: async (parsed, { git }) => {
    const create = parsed.flags.b;
    const split = parsed.pathsFrom ?? parsed.args.length;
    const before = parsed.args.slice(0, split);
    const paths = parsed.args.slice(split);
    const usage = `usage: ${GIT_COMMAND_SPECS.checkout.usage}`;
    if (typeof create === "string") {
      if (before.length > 1 || paths.length > 0) return invalidArgument(usage);
      return git.createAndSwitchBranch(create, before[0]);
    }
    // `git checkout [<commit>] -- <path>...`: files, never a branch.
    if (paths.length > 0) {
      if (before.length > 1) {
        return invalidArgument(
          `fatal: GitDojo checks out files from one commit at a time\n${usage}`,
        );
      }
      const [source] = before;
      return git.checkoutFiles({ paths, separated: true, ...(source ? { source } : {}) });
    }
    // Several words without `--`: paths, after a commit if the first word names one.
    if (before.length > 1) return git.checkoutFiles({ paths: before, separated: false });
    const [name] = before;
    if (name === undefined) {
      // `git checkout --` with nothing after it does nothing, like Git.
      if (parsed.pathsFrom !== undefined) return { ok: true, output: "" };
      return invalidArgument(
        `fatal: GitDojo needs a branch, commit or file to check out\n${usage}`,
      );
    }
    const isBranch = (await git.listBranches()).some(
      (branch) => branch.name === name && branch.oid,
    );
    if (isBranch || name === "-") return git.switchBranch(name);
    // Anything else that names a commit detaches HEAD there, with Git's long advice.
    const result = await git.detachHead(name, { advice: true });
    if (result.error?.code !== "INVALID_REVISION") return result;
    // Not a branch or commit: a file to put back, as in `git checkout README.md`.
    if (parsed.pathsFrom === undefined) {
      const restored = await git.checkoutFiles({ paths: [name], separated: false });
      // A file that exists but cannot be restored (`is unmerged`) says why; only no match at
      // all falls through to Git's pathspec message below.
      if (restored.ok || restored.error?.code !== "FILE_NOT_FOUND") return restored;
    }
    // `git checkout` also restores files, so Git reports an unknown name as a pathspec. The
    // learner almost always meant a branch, so that is the error code kept for explanations.
    const message = `error: pathspec '${name}' did not match any file(s) known to git`;
    return { ...result, output: message, error: { code: "BRANCH_NOT_FOUND", message } };
  },
};

/** `--continue`, `--abort` or `--skip`, if one (and only one) was given. */
function sequencerAction(parsed: ParsedCommand): GitSequencerAction | "conflict" | null {
  const actions = (["continue", "abort", "skip"] as const).filter(
    (action) => parsed.flags[action] === true,
  );
  if (actions.length > 1) return "conflict";
  return actions[0] ?? null;
}

/** `--continue`, `--abort` or `--skip` of a cherry-pick or revert, or `null` to start one. */
function pick(
  operation: "cherry-pick" | "revert",
  parsed: ParsedCommand,
  git: GitEngine,
): Promise<GitCommandResult> | null {
  const action = sequencerAction(parsed);
  if (action === null) return null;
  if (action === "conflict")
    return invalidArgument("fatal: choose one of --continue, --abort and --skip");
  if (parsed.args.length > 0) return invalidArgument(PICK_USAGE[operation]);
  const option = parsed.flags.n === true ? "--no-commit" : parsed.flags.x === true ? "-x" : null;
  if (option !== null) {
    return invalidArgument(`fatal: ${operation}: ${option} cannot be used with --${action}`);
  }
  return git.sequencer(operation, action);
}

function invalidArgument(message: string): Promise<GitCommandResult> {
  return Promise.resolve({
    ok: false,
    output: message,
    error: { code: "INVALID_ARGUMENT", message },
  });
}

function fromGitResult(result: GitCommandResult): CommandExecutionResult {
  return result.ok
    ? { ok: true, output: result.output }
    : { ok: false, output: result.output, errorCode: result.error?.code ?? "UNKNOWN" };
}

async function dispatch(
  parsed: ParsedCommand,
  context: CommandExecutionContext,
): Promise<CommandExecutionResult> {
  if (isBuiltinProgram(parsed.program)) {
    return parsed.program === "clear"
      ? { ok: true, output: "", clearScreen: true }
      : { ok: true, output: helpText() };
  }

  if (parsed.program !== "git") {
    return {
      ok: false,
      output: `${parsed.program}: command not found`,
      errorCode: "UNSUPPORTED_PROGRAM",
    };
  }

  const command = parsed.command ?? "";
  if (!isSupportedGitCommand(command)) {
    return {
      ok: false,
      output: notAGitCommandMessage(command),
      errorCode: "UNSUPPORTED_GIT_COMMAND",
    };
  }

  // `-h` only shows the usage: nothing ran, so it is not counted as using the command.
  if (parsed.help) return { ok: true, output: commandHelpText(GIT_COMMAND_SPECS[command]) };

  return { ...fromGitResult(await gitHandlers[command](parsed, context)), gitCommand: command };
}

/**
 * Routes an already-parsed command to the Git engine. Never rejects: unexpected failures are
 * converted to a generic message so no stack trace ever reaches the terminal.
 */
export async function executeCommand(
  parsed: ParsedCommand,
  context: CommandExecutionContext,
): Promise<CommandExecutionResult> {
  try {
    return await dispatch(parsed, context);
  } catch (error) {
    // Keep the details for developers; learners only see a generic message.
    console.error("[gitdojo] command execution failed", error);
    const command = parsed.program === "git" ? parsed.command : undefined;
    return {
      ok: false,
      output: "fatal: something went wrong while running that command.",
      errorCode: "INTERNAL",
      ...(command !== undefined && isSupportedGitCommand(command) ? { gitCommand: command } : {}),
    };
  }
}

/** Parses and executes one line of raw terminal input. */
export async function runCommandLine(
  raw: string,
  context: CommandExecutionContext,
): Promise<CommandExecutionResult> {
  const parsed = parseCommand(raw);
  if (!parsed.ok) {
    const gitCommand = submittedGitCommand(raw);
    return {
      ok: false,
      output: parsed.error.message,
      errorCode: parsed.error.code,
      // A supported command with bad arguments (`git branch a b c`) was still an attempt at it.
      ...(gitCommand ? { gitCommand } : {}),
    };
  }
  return executeCommand(parsed.command, context);
}

/** The supported Git subcommand a line asks for, even when it does not parse. */
function submittedGitCommand(raw: string): SupportedGitCommand | null {
  const tokens = tokenize(raw);
  const [program, command] = tokens.ok ? tokens.tokens : raw.trim().split(/\s+/);
  return program === "git" && command !== undefined && isSupportedGitCommand(command)
    ? command
    : null;
}
