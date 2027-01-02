// What one command of the librarian's command line is: the arguments it takes and the work
// it does. cli.ts holds the first commands; each later group of them has a file of its own
// and joins the table there.
import type { Layout, Scheme } from './scheme.ts';

export interface Io {
  stdout(text: string): void;
  stderr(text: string): void;
  env: Record<string, string | undefined>;
  /** Where relative paths on the command line resolve from. */
  cwd: string;
}

export class UsageError extends Error {}

export interface Spec {
  /** The arguments given by place, in order; each is required. A last one ending in `...` takes all the rest. */
  positional?: string[];
  values?: string[];
  repeated?: string[];
  flags?: string[];
  required?: string[];
  /** The values an argument may have, for one that has a fixed few. */
  choices?: Record<string, readonly string[]>;
  /** Hoard's options this port leaves out, with why. */
  refused?: Record<string, string>;
}

/** The arguments every command takes. */
const COMMON = ['--vault', '--scheme', '--layout'];

export interface Args {
  cmd: string;
  positional: string[];
  values: Map<string, string>;
  repeated: Map<string, string[]>;
  flags: Set<string>;
}

/** What a command works with. */
export interface Context {
  args: Args;
  io: Io;
  /** The library's folder. */
  root: string;
  layout: Layout;
  scheme: Scheme;
  print(line: string): void;
}

export interface Command {
  spec: Spec;
  /** Does the work; returns the exit code: 0 clean, 1 findings or a refusal. */
  run(context: Context): number;
}

/** Checks what was given once it is all read. */
function check({ positional, values }: Args, spec: Spec): void {
  const missing = [...(spec.positional ?? []).slice(positional.length), ...(spec.required ?? []).filter((name) => !values.has(name))];
  if (missing.length) throw new UsageError(`the following arguments are required: ${missing.join(', ')}`);
  for (const [name, choices] of Object.entries({ '--layout': ['hoard'], ...spec.choices })) {
    const value = values.get(name);
    if (value !== undefined && !choices.includes(value)) {
      throw new UsageError(`argument ${name}: invalid choice: '${value}' (choose from ${choices.map((c) => `'${c}'`).join(', ')})`);
    }
  }
}

/** `--name=value` as its two parts; any other argument whole. */
function parts(arg: string): [name: string, inline: string | undefined] {
  const eq = arg.startsWith('--') ? arg.indexOf('=') : -1;
  return eq > 0 ? [arg.slice(0, eq), arg.slice(eq + 1)] : [arg, undefined];
}

/** Whether the command takes another argument by place, `given` of them being in. */
const takesPlace = ({ positional = [] }: Spec, given: number): boolean =>
  given < positional.length || !!positional.at(-1)?.endsWith('...');

/** The arguments of one command, read by its spec. Throws UsageError for any it does not take. */
export function parseArgs(cmd: string, spec: Spec, rest: readonly string[]): Args {
  const args: Args = { cmd, positional: [], values: new Map(), repeated: new Map(), flags: new Set() };
  const takes = (names: string[] | undefined, name: string) => names?.includes(name) ?? false;
  const put = (name: string, value: string) => {
    if (takes(spec.repeated, name)) args.repeated.set(name, [...(args.repeated.get(name) ?? []), value]);
    else args.values.set(name, value);
  };
  for (let i = 0; i < rest.length; i++) {
    const [name, inline] = parts(rest[i]!);
    const why = spec.refused?.[name];
    if (why !== undefined) throw new UsageError(`${name}: ${why}`);
    if (takes(spec.flags, name) && inline === undefined) args.flags.add(name);
    else if (takes([...COMMON, ...(spec.values ?? []), ...(spec.repeated ?? [])], name)) {
      const value = inline ?? rest[++i];
      if (value === undefined) throw new UsageError(`argument ${name}: expected one argument`);
      put(name, value);
    } else if (!name.startsWith('--') && takesPlace(spec, args.positional.length)) args.positional.push(rest[i]!);
    else throw new UsageError(`unrecognized arguments: ${rest[i]!}`);
  }
  check(args, spec);
  return args;
}
