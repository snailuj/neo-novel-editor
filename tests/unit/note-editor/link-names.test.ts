import { describe, expect, it } from './kit.ts';
import { addressOf, plainName } from '../../../src/note-editor/names.ts';

describe("the words a link shows when none are given", () => {
  const names: [string, string][] = [
    ["Lantern Guild (Tidewake)", "Lantern Guild"],
    ["Lantern Guild", "Lantern Guild"],
    ["Guild (old) rules", "Guild (old) rules"],
    ["(Tidewake)", "(Tidewake)"],
    ["Quay (north) (Tidewake)", "Quay (north)"],
  ];
  for (const [title, words] of names) it(`of "${title}" are "${words}"`, () => { expect(plainName(title)).toBe(words); });
});

describe("a web address typed as a name", () => {
  const addresses: [string, string, string][] = [
    ["https://example.org/tides/today?day=2#noon", "https://example.org/tides/today?day=2#noon", "example.org/tides/today"],
    [" http://www.example.org/ ", "http://www.example.org/", "example.org"],
    ["www.example.org/tides", "https://www.example.org/tides", "example.org/tides"],
    ["mailto:keeper@example.org", "mailto:keeper@example.org", "keeper@example.org"],
  ];
  for (const [typed, href, shown] of addresses) it(`"${typed}" shows its host and path`, () => { expect(addressOf(typed)).toEqual({ href, shown }); });
  for (const typed of ["Keeper", "example.org", "https://", "www.", "javascript:alert(1)", "https://example.org and more", "mailto:nobody"]) {
    it(`"${typed}" is a name like any other`, () => { expect(addressOf(typed)).toBe(null); });
  }
});
