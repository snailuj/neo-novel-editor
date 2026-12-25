// Hoard's tools judge the whole clone, so what they print names and quotes files the server does
// not serve. Lint, verify, quotes and the commit check all answer a device through this.

/** `path: words` or `path:line: words`. No served path holds a colon. */
const PLACED = /^([^:]+)(:\d+)?: (.*)$/s;
/** A finding that starts with its rule, and names its path after a colon where it has one. */
const RULE_FIRST = /^([A-Z]{2,}\d+) ([^:]*)(?:: ([^:]+?)(?: \(.*)?)?$/s;
/** What a finding opens with: its rule, then plain words. Hoard quotes or brackets each name and passage it repeats, so the words end at the first. */
const OPENING = /^(?:[A-Z]{2,}\d+(?![\w-]))?(?: ?[a-z]+(?:['-][a-z]+)*(?![\w./-]))*/;

export interface Told {
  /** A line for each finding about a served file: its place, its rule and the rule's plain words. */
  lines: string[];
  /** How many more there are: about files that are not served, or in no form known here. */
  others: number;
}

/** What a device is told of the tool's lines; `serves` is asked of a name from the clone's top. The rest is for the server's log. */
export function toldOf(lines: readonly string[], serves: (name: string) => boolean): Told {
  const told = lines.flatMap((line) => {
    const placed = PLACED.exec(line);
    if (placed && serves(placed[1]!)) return [`${placed[1]}${placed[2] ?? ''}: ${OPENING.exec(placed[3]!)![0]}`];
    const first = RULE_FIRST.exec(line);
    // a commit's own fault, such as its identity; a finding that names a file has a colon
    if (first && !line.includes(':')) return [OPENING.exec(line)![0]];
    if (first?.[3] && serves(first[3])) return [`${first[3]}: ${OPENING.exec(`${first[1]} ${first[2]}`)![0]}`];
    return [];
  });
  return { lines: told, others: lines.length - told.length };
}

/** `Told.others` as a line of its own, or none. */
export const othersLine = ({ others }: Told): string[] => (others === 0 ? []
  : [`${others} finding${others === 1 ? '' : 's'} about no file the server serves: the server's log has ${others === 1 ? 'it' : 'them'}`]);
