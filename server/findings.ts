// Hoard's tools judge the whole clone, so what they print names and quotes files the server does
// not serve. Lint, verify, quotes and the commit check all answer a device through this.

/** `path: words` or `path:line: words`. No served path holds a colon. */
const PLACED = /^([^:]+)(:\d+)?: (.*)$/s;
/** A finding that starts with its rule, and names its path after a colon where it has one. */
const RULE_FIRST = /^([A-Z]{2,}\d+) ([^:]*)(?:: ([^:]+?)(?: \(.*)?)?$/s;
/** The words hoard's rules are told in. A page can have plain words for a name (`Harbour plans.md`), so no other word is passed on. */
const WORDS = new Set(`
  a added after again alias alias-only an and as at author authored bare basename be beside blob body bullet but by bytes carries changed checked
  citation cited claim commit compare computed conversion converter could credential-shaped dash determine duplicate each em evidence file filename
  found frontmatter ghost has hash his history human id identity import in inline into invalid is it item its key librarian librarian's librarian-only
  line link list log made makes malformed manifest mark marks measured merge mismatch missing must nested no not of on open or outside over own
  ownership page paragraph parse pending present prose provenance quotation read receipt refused removed request required retired rewrite role span
  stage staged still string subkey suggestion text the there to type unavailable unknown was what who with without would wrapped wrote
`.split(/\s+/));
const RULE = /^[A-Z]{2,}\d+$/;

/** What a finding opens with: its rule, then as many of hoard's own words as come before the first that is not. */
function opening(finding: string): string {
  const words = finding.split(' ');
  const end = words.findIndex((word, i) => !WORDS.has(word) && !(i === 0 && RULE.test(word)));
  return words.slice(0, end === -1 ? undefined : end).join(' ');
}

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
    if (placed && serves(placed[1]!)) return [`${placed[1]}${placed[2] ?? ''}: ${opening(placed[3]!)}`];
    const first = RULE_FIRST.exec(line);
    // a commit's own fault, such as its identity; a finding that names a file has a colon
    if (first && !line.includes(':')) return [opening(line)];
    if (first?.[3] && serves(first[3])) return [`${first[3]}: ${opening(`${first[1]} ${first[2]}`)}`];
    return [];
  });
  return { lines: told, others: lines.length - told.length };
}

/** `Told.others` as a line of its own, or none. */
export const othersLine = ({ others }: Told): string[] => (others === 0 ? []
  : [`${others} finding${others === 1 ? '' : 's'} about no file the server serves: the server's log has ${others === 1 ? 'it' : 'them'}`]);
