import git from "isomorphic-git";
import { type GitContext } from "../engine/context";
import { formatDiffStat, formatFileDiff } from "../engine/diff";
import { failure, gitError, notARepository, success } from "../engine/errors";
import { type GitCommitInfo, type GitLogOptions, type GitLogResult } from "../engine/git-engine";
import {
  currentBranch,
  isRepository,
  readCommitsFrom,
  readCommitsFromHead,
  readCommitterTimestamp,
  resolveRefOrNull,
} from "../engine/repository";
import { connectFilteredGraph, drawCommitLines, layoutGraph } from "../engine/log-graph";
import { matchesAny, parsePathspecs } from "../engine/pathspec";
import { readRemoteTrackingBranches, readTags } from "../engine/refs";
import { parseRevisionRange, resolveRevision, unknownRevisionMessage } from "../engine/revisions";
import { hashText, readTreeFiles } from "../engine/working-tree";
import { fileDiffs, treeChanges } from "./diff";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Formats like Git's default date format, in the author's recorded timezone (not the viewer's). */
export function formatGitDate(timestamp: number, timezoneOffset: number): string {
  const local = new Date((timestamp - timezoneOffset * 60) * 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  const sign = timezoneOffset <= 0 ? "+" : "-";
  const absolute = Math.abs(timezoneOffset);
  const zone = `${sign}${pad(Math.floor(absolute / 60))}${pad(absolute % 60)}`;
  const time = `${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:${pad(local.getUTCSeconds())}`;
  return `${WEEKDAYS[local.getUTCDay()] ?? ""} ${MONTHS[local.getUTCMonth()] ?? ""} ${String(local.getUTCDate())} ${time} ${String(local.getUTCFullYear())} ${zone}`;
}

export async function branchDecorations(ctx: GitContext): Promise<Map<string, string[]>> {
  const decorations = new Map<string, string[]>();
  const add = (oid: string, label: string) => {
    decorations.set(oid, [...(decorations.get(oid) ?? []), label]);
  };
  const head = await currentBranch(ctx);
  const branches = await git.listBranches({ fs: ctx.fs, dir: ctx.dir });
  // A detached HEAD is its own label, listed before any branch at the same commit.
  const detached = head === null ? await resolveRefOrNull(ctx, "HEAD") : null;
  if (detached !== null) decorations.set(detached, ["HEAD"]);
  const headOid = head === null ? null : await resolveRefOrNull(ctx, `refs/heads/${head}`);
  if (head !== null && headOid !== null) add(headOid, `HEAD -> ${head}`);
  // Then tags, other local branches and remote-tracking branches, as Git lists them.
  for (const tag of await readTags(ctx)) add(tag.oid, `tag: ${tag.name}`);
  for (const name of branches.filter((branch) => branch !== head)) {
    const oid = await resolveRefOrNull(ctx, `refs/heads/${name}`);
    if (oid !== null) add(oid, name);
  }
  for (const ref of await readRemoteTrackingBranches(ctx)) add(ref.oid, ref.name);
  return decorations;
}

/** Every ref `git log --all` starts from: HEAD, branches, tags and remote-tracking branches. */
export async function allRefTips(ctx: GitContext): Promise<string[]> {
  const branches = await Promise.all(
    (await git.listBranches({ fs: ctx.fs, dir: ctx.dir })).map((name) =>
      resolveRefOrNull(ctx, `refs/heads/${name}`),
    ),
  );
  const head = await resolveRefOrNull(ctx, "HEAD");
  const tags = (await readTags(ctx)).map((tag) => tag.oid);
  const remotes = (await readRemoteTrackingBranches(ctx)).map((ref) => ref.oid);
  return [head, ...branches, ...tags, ...remotes].filter((oid) => oid !== null);
}

export function formatCommit(commit: GitCommitInfo, decoration: string, oneline: boolean): string {
  if (oneline) return `${commit.shortOid}${decoration} ${commit.message.split("\n")[0] ?? ""}`;
  const body = commit.message
    .split("\n")
    .map((line) => (line === "" ? "" : `    ${line}`))
    .join("\n");
  return [
    `commit ${commit.oid}${decoration}`,
    ...(commit.parents.length > 1
      ? [`Merge: ${commit.parents.map((parent) => parent.slice(0, 7)).join(" ")}`]
      : []),
    `Author: ${commit.author.name} <${commit.author.email}>`,
    `Date:   ${formatGitDate(commit.author.timestamp, commit.author.timezoneOffset)}`,
    "",
    body,
  ].join("\n");
}

export async function runLog(ctx: GitContext, options: GitLogOptions = {}): Promise<GitLogResult> {
  if (!(await isRepository(ctx))) return notARepository();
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

  let commits: GitCommitInfo[];
  let graphHistory: GitCommitInfo[] | null = null;
  const range = options.revision === undefined ? null : parseRevisionRange(options.revision);
  if (range !== null) {
    const [left, right] = await Promise.all([
      resolveRevision(ctx, range.left || "HEAD"),
      resolveRevision(ctx, range.right || "HEAD"),
    ]);
    if (left === null || right === null) {
      return failure(gitError("INVALID_REVISION", unknownRevisionMessage(options.revision ?? "")));
    }
    if (range.operator === "..") {
      const [included, excluded, fullHistory] = await Promise.all([
        readCommitsFrom(ctx, [right]),
        readCommitsFrom(ctx, [left]),
        readCommitsFrom(ctx, [left, right]),
      ]);
      graphHistory = fullHistory;
      const excludedOids = new Set(excluded.map((commit) => commit.oid));
      commits = included.filter((commit) => !excludedOids.has(commit.oid));
    } else {
      const [leftHistory, rightHistory, combined] = await Promise.all([
        readCommitsFrom(ctx, [left]),
        readCommitsFrom(ctx, [right]),
        readCommitsFrom(ctx, [left, right]),
      ]);
      graphHistory = combined;
      const leftOids = new Set(leftHistory.map((commit) => commit.oid));
      const rightOids = new Set(rightHistory.map((commit) => commit.oid));
      commits = combined.filter((commit) => leftOids.has(commit.oid) !== rightOids.has(commit.oid));
    }
  } else if (options.all) {
    commits = await readCommitsFrom(ctx, await allRefTips(ctx));
    graphHistory = commits;
  } else if (options.revision !== undefined) {
    const start = await resolveRevision(ctx, options.revision);
    if (start === null) {
      return failure(gitError("INVALID_REVISION", unknownRevisionMessage(options.revision)));
    }
    commits = await readCommitsFrom(ctx, [start]);
    graphHistory = commits;
  } else if (options.graph) {
    // The graph needs every commit after all of its children, as `--graph` makes Git do.
    commits = await readCommitsFrom(ctx, [head]);
    graphHistory = commits;
  } else {
    commits = await readCommitsFromHead(ctx);
  }

  const ignoreCase = options.ignoreCase ?? false;
  let authorPattern: RegExp | undefined;
  let messagePattern: RegExp | undefined;
  try {
    if (options.author !== undefined)
      authorPattern = new RegExp(options.author, ignoreCase ? "i" : "");
    if (options.grep !== undefined)
      messagePattern = new RegExp(options.grep, ignoreCase ? "i" : "");
  } catch {
    return failure(
      gitError("INVALID_ARGUMENT", "fatal: invalid regular expression in --author or --grep"),
    );
  }

  let since: number | undefined;
  let until: number | undefined;
  let now: number | undefined;
  const currentTime = () => (now ??= options.clock?.() ?? Date.now());
  if (options.since !== undefined) {
    const parsedSince = parseLogDate(options.since, currentTime);
    if (parsedSince === null) {
      return failure(
        gitError("INVALID_ARGUMENT", `fatal: '${options.since}' is not a valid date for --since`),
      );
    }
    since = parsedSince;
  }
  if (options.until !== undefined) {
    const parsedUntil = parseLogDate(options.until, currentTime);
    if (parsedUntil === null) {
      return failure(
        gitError("INVALID_ARGUMENT", `fatal: '${options.until}' is not a valid date for --until`),
      );
    }
    until = parsedUntil;
  }

  let pathspecs: string[] | undefined;
  if (options.paths !== undefined || options.follow) {
    const parsed = parsePathspecs(options.paths ?? []);
    if (!parsed.ok) return failure(parsed.error);
    pathspecs = parsed.pathspecs;
    if (options.follow && pathspecs.length !== 1) {
      return failure(gitError("INVALID_ARGUMENT", "fatal: --follow needs exactly one file path"));
    }
  }

  const pathHistory =
    pathspecs === undefined
      ? null
      : await matchingPathHistory(ctx, commits, pathspecs, options.follow ?? false);
  if (pathHistory !== null) commits = commits.filter((commit) => pathHistory.has(commit.oid));
  if (authorPattern !== undefined) {
    commits = commits.filter((commit) =>
      authorPattern.test(`${commit.author.name} <${commit.author.email}>`),
    );
  }
  if (messagePattern !== undefined) {
    commits = commits.filter((commit) => messagePattern.test(commit.message));
  }
  if (since !== undefined || until !== undefined) {
    const timestamps = await Promise.all(
      commits.map((commit) => readCommitterTimestamp(ctx, commit.oid)),
    );
    commits = commits.filter((_, index) => {
      const timestamp = timestamps[index] ?? 0;
      return (
        (since === undefined || timestamp >= since) && (until === undefined || timestamp <= until)
      );
    });
  }

  // Reconnect filtered commits before laying out the graph.
  const graphCommits =
    options.graph && graphHistory !== null ? connectFilteredGraph(commits, graphHistory) : commits;

  const graph = options.graph ? layoutGraph(graphCommits) : null;
  if (options.maxCount !== undefined) commits = commits.slice(0, options.maxCount);
  const decorations = await branchDecorations(ctx);
  const oneline = options.oneline ?? false;

  const lines: string[] = [];
  for (const [index, commit] of commits.entries()) {
    const labels = decorations.get(commit.oid);
    const decoration = labels ? ` (${labels.join(", ")})` : "";
    const block = formatCommit(commit, decoration, oneline).split("\n");
    const details = await commitDetails(ctx, commit, options, pathHistory?.get(commit.oid));
    // In the long format, the stat and the patch follow the message after a blank line.
    if (details.length > 0) block.push(...(oneline ? details : ["", ...details]));
    if (!oneline && index < commits.length - 1) block.push("");
    const rows = graph?.[index];
    lines.push(...(rows ? drawCommitLines(rows, block) : block));
  }

  return success(lines.join("\n"), { commits });
}

function parseLogDate(value: string, currentTime: () => number): number | null {
  const relative = /^(\d+)\s+(seconds?|minutes?|hours?|days?|weeks?)\s+ago$/i.exec(value.trim());
  if (relative) {
    const amount = Number(relative[1]);
    const unit = (relative[2] ?? "").toLowerCase();
    const secondsPerUnit = unit.startsWith("second")
      ? 1
      : unit.startsWith("minute")
        ? 60
        : unit.startsWith("hour")
          ? 3_600
          : unit.startsWith("day")
            ? 86_400
            : 604_800;
    return Math.floor(currentTime() / 1000) - amount * secondsPerUnit;
  }
  if (value.trim().toLowerCase() === "yesterday") {
    return Math.floor(currentTime() / 1000) - 86_400;
  }
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  const dateOnly = /^(\d{4}-\d{2}-\d{2})$/.exec(value.trim())?.[1];
  if (dateOnly !== undefined && new Date(timestamp).toISOString().slice(0, 10) !== dateOnly) {
    return null;
  }
  return Math.floor(timestamp / 1000);
}

/**
 * Maps each matching commit to the path name(s) to use when limiting its stat or patch. For
 * `--follow`, the current name moves backwards only when a commit adds a path with one exact
 * deleted-blob match in its first parent.
 */
async function matchingPathHistory(
  ctx: GitContext,
  commits: readonly GitCommitInfo[],
  pathspecs: readonly string[],
  follow: boolean,
): Promise<Map<string, string[]>> {
  const matches = new Map<string, string[]>();
  if (!follow) {
    for (const commit of commits) {
      if (commit.changedPaths.some((path) => matchesAny(path, pathspecs))) {
        matches.set(commit.oid, [...pathspecs]);
      }
    }
    return matches;
  }

  let path = pathspecs[0] ?? "";
  for (const commit of commits) {
    if (commit.changedPaths.includes(path)) matches.set(commit.oid, [path]);
    const parent = commit.parents[0];
    if (parent === undefined) continue;
    const [tree, parentTree] = await Promise.all([
      readTreeFiles(ctx, commit.oid),
      readTreeFiles(ctx, parent),
    ]);
    if (!tree.has(path) || parentTree.has(path)) continue;
    const blob = tree.get(path);
    const previousNames = [...parentTree]
      .filter(([candidate, oid]) => !tree.has(candidate) && oid === blob)
      .map(([candidate]) => candidate);
    if (previousNames.length === 1) path = previousNames[0] ?? path;
  }
  return matches;
}

/** `--stat` and `-p` for one commit, against its parent. Merges show neither, as in Git. */
async function commitDetails(
  ctx: GitContext,
  commit: GitCommitInfo,
  { stat = false, patch = false }: GitLogOptions,
  paths?: readonly string[],
): Promise<string[]> {
  if ((!stat && !patch) || commit.parents.length > 1) return [];
  const allChanges = await treeChanges(
    ctx,
    await readTreeFiles(ctx, commit.parents[0] ?? null),
    await readTreeFiles(ctx, commit.oid),
  );
  const changes =
    paths === undefined
      ? allChanges
      : allChanges.filter((change) => matchesAny(change.path, paths));
  const lines: string[] = [];
  // Like Git's log, the stat has no create/delete mode lines (those belong to `--summary`).
  if (stat) lines.push(...formatDiffStat(changes, { modes: false }));
  if (patch) {
    const diffs = await fileDiffs(changes, hashText);
    if (stat && diffs.length > 0) lines.push("");
    lines.push(...diffs.flatMap((diff) => formatFileDiff(diff.file, diff.oids).split("\n")));
  }
  return lines;
}
