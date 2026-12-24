import {
  GIT_COMMAND_SPECS,
  isBuiltinProgram,
  isSupportedGitCommand,
  PLANNED_GIT_COMMANDS,
} from "./commands";
import { parseError, type ParseError, type ParseResult } from "./errors";
import { tokenize } from "./tokenizer";
import { type FlagSpec, type GitCommandSpec, type ParsedCommand } from "./types";

export const GIT_USAGE = [
  "usage: git <command> [<args>]",
  "",
  "Commands available in GitDojo:",
  ...Object.values(GIT_COMMAND_SPECS).map((spec) => `   ${spec.name.padEnd(10)}${spec.summary}`),
].join("\n");

export function notAGitCommandMessage(command: string): string {
  return `git: '${command}' is not a git command.`;
}

function fail(raw: string, error: ParseError): ParseResult {
  return { ok: false, error, raw };
}

/** Parses one line of terminal input. Never throws. */
export function parseCommand(raw: string): ParseResult {
  const tokenized = tokenize(raw);
  if (!tokenized.ok) return fail(raw, tokenized.error);

  const [program, ...rest] = tokenized.tokens;
  if (program === undefined) return fail(raw, parseError("EMPTY_COMMAND", ""));

  if (isBuiltinProgram(program)) {
    return { ok: true, command: { program, args: rest, flags: {}, raw } };
  }

  if (program !== "git") {
    return fail(
      raw,
      parseError(
        "UNSUPPORTED_PROGRAM",
        `${program}: command not found\nGitDojo's terminal runs Git commands only. Type 'help' to see what's available.`,
      ),
    );
  }

  const [command, ...commandTokens] = rest;
  if (command === undefined) return fail(raw, parseError("MISSING_GIT_COMMAND", GIT_USAGE));

  // `git help <command>` is `git <command> --help`; a bare `git help` lists the commands.
  if (command === "help") {
    const [topic, extra] = commandTokens;
    if (topic === undefined) return fail(raw, parseError("MISSING_GIT_COMMAND", GIT_USAGE));
    if (extra !== undefined) {
      return fail(raw, parseError("UNEXPECTED_ARGUMENT", `error: unexpected argument '${extra}'`));
    }
    if (!isSupportedGitCommand(topic)) {
      return fail(raw, parseError("UNSUPPORTED_GIT_COMMAND", notAGitCommandMessage(topic)));
    }
    return { ok: true, command: { program, command: topic, args: [], flags: {}, raw, help: true } };
  }

  if (!isSupportedGitCommand(command)) {
    const message = PLANNED_GIT_COMMANDS.has(command)
      ? `git: '${command}' is not available in GitDojo yet.`
      : notAGitCommandMessage(command);
    return fail(raw, parseError("UNSUPPORTED_GIT_COMMAND", message));
  }

  const spec: GitCommandSpec = GIT_COMMAND_SPECS[command];
  const parsedOptions = parseOptions(spec, commandTokens);
  if (!parsedOptions.ok) return fail(raw, parsedOptions.error);

  const { args, flags, pathsFrom } = parsedOptions;
  // Like Git, `-h` wins over everything else on the line: the usage is shown, nothing runs.
  if (parsedOptions.help) {
    return { ok: true, command: { program, command, args: [], flags: {}, raw, help: true } };
  }
  const maxArguments = spec.acceptsArguments ? (spec.maxArguments ?? Infinity) : 0;
  const argumentCount =
    spec.maxArgumentsBeforePaths && pathsFrom !== undefined ? pathsFrom : args.length;
  if (argumentCount > maxArguments) {
    return fail(
      raw,
      parseError(
        "UNEXPECTED_ARGUMENT",
        `error: unexpected argument '${args[maxArguments] ?? ""}'\nusage: ${spec.usage}`,
      ),
    );
  }
  for (const required of spec.requiredFlags ?? []) {
    if (!(required.name in flags)) {
      return fail(raw, parseError("MISSING_REQUIRED_FLAG", required.message));
    }
  }

  return {
    ok: true,
    command: {
      program,
      command,
      args,
      flags,
      raw,
      ...(pathsFrom === undefined ? {} : { pathsFrom }),
    },
  };
}

type OptionsResult =
  | {
      ok: true;
      args: string[];
      flags: ParsedCommand["flags"];
      pathsFrom?: number;
      help?: boolean;
    }
  | { ok: false; error: ParseError };

function findFlag(spec: GitCommandSpec, name: string): FlagSpec | undefined {
  return spec.flags.find((flag) => flag.name === name || flag.aliases?.includes(name));
}

/** The flags of a bundle such as `rf` in `-rf`, or `null` when any letter is not a known flag. */
function bundledFlags(spec: GitCommandSpec, letters: string): FlagSpec[] | null {
  // Flag names are ASCII letters, so splitting by UTF-16 unit is safe here.
  const flags = Array.from(letters, (letter) => findFlag(spec, letter));
  if (flags.some((flag) => flag === undefined)) return null;
  const known = flags as FlagSpec[];
  // Only the last flag of a bundle may take a value (from the next word).
  return known.slice(0, -1).some((flag) => flag.takesValue) ? null : known;
}

function parseOptions(spec: GitCommandSpec, tokens: string[]): OptionsResult {
  const args: string[] = [];
  const flags: ParsedCommand["flags"] = {};
  let optionsEnded = false;
  let pathsFrom: number | undefined;

  const setFlag = (flag: FlagSpec, value: string | boolean) => {
    const previous = flags[flag.name];
    flags[flag.name] =
      typeof previous === "string" && typeof value === "string" && flag.repeatSeparator
        ? `${previous}${flag.repeatSeparator}${value}`
        : value;
  };

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";

    if (optionsEnded || !token.startsWith("-") || token === "-") {
      args.push(token);
      continue;
    }
    if (token === "--") {
      optionsEnded = true;
      pathsFrom = args.length;
      continue;
    }

    if (token === "-h" || token === "--help") return { ok: true, args, flags, help: true };

    const isLong = token.startsWith("--");
    const body = token.slice(isLong ? 2 : 1);
    // `git log -3`: a number alone is a count.
    const countFlag = spec.countFlag === undefined ? undefined : findFlag(spec, spec.countFlag);
    if (!isLong && countFlag && /^\d+$/.test(body)) {
      setFlag(countFlag, body);
      continue;
    }
    const equalsIndex = isLong ? body.indexOf("=") : -1;
    // Short flags are single letters; anything after the letter is an attached value (`-mmsg`).
    const name = isLong ? (equalsIndex === -1 ? body : body.slice(0, equalsIndex)) : body.charAt(0);
    const attached = isLong
      ? equalsIndex === -1
        ? undefined
        : body.slice(equalsIndex + 1)
      : body.length > 1
        ? body.slice(1)
        : undefined;

    const flag = findFlag(spec, name);
    if (!flag) {
      const display = isLong ? `--${name}` : `-${name}`;
      return {
        ok: false,
        error: parseError(
          "UNKNOWN_FLAG",
          `error: unknown option '${display}'\nusage: ${spec.usage}`,
        ),
      };
    }

    if (!flag.takesValue) {
      if (attached !== undefined) {
        // Bundled short flags, e.g. `-rf` for `-r -f`. The last one may take a value (`-um msg`).
        const bundle = isLong ? null : bundledFlags(spec, attached);
        if (!bundle) {
          return {
            ok: false,
            error: parseError("UNKNOWN_FLAG", `error: option '${name}' takes no value`),
          };
        }
        setFlag(flag, true);
        for (const [position, bundled] of bundle.entries()) {
          if (!bundled.takesValue) {
            setFlag(bundled, true);
            continue;
          }
          const value = position === bundle.length - 1 ? tokens[index + 1] : undefined;
          if (value === undefined) {
            return {
              ok: false,
              error: parseError(
                "MISSING_FLAG_VALUE",
                `error: switch '${bundled.name}' requires a value`,
              ),
            };
          }
          index += 1;
          setFlag(bundled, value);
        }
        continue;
      }
      setFlag(flag, true);
      continue;
    }

    const value = attached ?? tokens[index + 1];
    if (value === undefined) {
      return {
        ok: false,
        error: parseError("MISSING_FLAG_VALUE", `error: switch '${name}' requires a value`),
      };
    }
    if (attached === undefined) index += 1;
    setFlag(flag, value);
  }

  return { ok: true, args, flags, ...(pathsFrom === undefined ? {} : { pathsFrom }) };
}
