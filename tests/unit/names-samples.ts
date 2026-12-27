// Pieces of a note that trip a reader of links: white space no browser collapses, letters
// of two units, marks of their own, entities, breaks inside a link, brackets left open.
// Each has what a browser shows of it and the words its links show, written by hand, so a
// test never checks the reader against itself. Every name here is made up.

export interface Sample {
  html: string;
  /** What the block shows, a typed link as its words, with the white space at its ends. */
  shows: string;
  /** The words of each link, in order. */
  links: string[];
  /** Nothing can follow it in its block: it leaves a [[ open, which takes the next ]] for its own, or ends in a space, which would swallow the next one. */
  last?: true;
}

const [WAVE, BOAT] = ['\u{1F30A}', '\u{1F6A3}'];

export const SAMPLES: readonly Sample[] = [
  { html: '&nbsp;&nbsp;See [[Bell]] now.', shows: '\u00a0\u00a0See Bell now.', links: ['Bell'] },
  { html: '\u3000\u3000Pull <a href="Rope.html">the rope</a> in.', shows: '\u3000\u3000Pull the rope in.', links: ['the rope'] },
  { html: `${WAVE}${BOAT} By [[Quay|the quay ${WAVE}]] and ${BOAT}[[Low${WAVE}Water]].`, shows: `${WAVE}${BOAT} By the quay ${WAVE} and ${BOAT}Low${WAVE}Water.`, links: [`the quay ${WAVE}`, `Low${WAVE}Water`] },
  { html: 'Un cafe\u0301 a\u0300 <a href="Orme.html">l\u2019orme\u0301e</a>, [[Cafe\u0301]].', shows: 'Un cafe\u0301 a\u0300 l\u2019orme\u0301e, Cafe\u0301.', links: ['l\u2019orme\u0301e', 'Cafe\u0301'] },
  { html: 'Salt &amp; tar &lt;3 [[Neap &amp; Ebb]] &#x1F30A; <a href="Gull.html">a &quot;gull&quot;</a>.', shows: `Salt & tar <3 Neap & Ebb ${WAVE} a "gull".`, links: ['Neap & Ebb', 'a "gull"'] },
  { html: 'At [[Low\t\n  Water|low\n\twater]] and <a href="Gull.html">\n\tthe\n gull </a>\n rest [[Moon\nPull]].', shows: 'At low water and the gull rest Moon Pull.', links: ['low water', 'the gull', 'Moon Pull'] },
  { html: `Open [[${' '.repeat(3000)}then [[Buoy]].`, shows: 'Open then [[Buoy.', links: ['then [[Buoy'] },
  { html: `Open [[${'&nbsp;'.repeat(300)}`, shows: `Open [[${'\u00a0'.repeat(300)}`, links: [], last: true },
  { html: 'Left [[open for good, then <a href="Mast.html">a mast</a>.', shows: 'Left [[open for good, then a mast.', links: ['a mast'] },
  { html: 'Ring [[Be<a href="Gull.html"></a>ll]] and <a href="Net.html">a [[Net]]</a> twice.', shows: 'Ring Bell and a [[Net]] twice.', links: ['Bell', '', 'a [[Net]]'] },
  { html: 'None in [[ ]] or [[ |here]] or [[#there]], one [[Keel]]!', shows: 'None in [[ ]] or [[ |here]] or [[#there]], one Keel!', links: ['Keel'] },
  { html: 'Mr. Finch met [[Dr. Wren]] at 3.15 p.m. Was it <b>[[St. Ives|St.</b> Ives]]? Yes.', shows: 'Mr. Finch met Dr. Wren at 3.15 p.m. Was it St. Ives? Yes.', links: ['Dr. Wren', 'St. Ives'] },
  { html: 'A mark at the end, <a href="Dory.html"></a>', shows: 'A mark at the end, ', links: [''], last: true },
  { html: 'Nothing here&nbsp;', shows: 'Nothing here\u00a0', links: [] },
];
