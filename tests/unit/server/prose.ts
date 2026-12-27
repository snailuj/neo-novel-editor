// Pages of short, repetitive prose for the random tests, and the edits writers make to them.
// Whole sentences, short lines above all, and most words turn up again and again, so a merge
// that takes one passage for another that only resembles it is caught.
const SENTENCES = `She looked at the door.
He looked at the window.
He looked up and at last the storm was over.
She put the cup down on the table.
He put the letter back in the drawer.
The rain came down harder.
The rain had stopped by the morning.
"Yes," she said.
"No," he said.
"I know," she said.
"I don't know," he said.
Yes.
No.
He nodded.
She shook her head.
He shook his head and said nothing.
She said nothing.
Nobody moved.
Nobody said anything for a long time.
The light went out.
The light in the hall went on.
He went to the window and looked out at the sea.
She went out to the car.
She went back to the house and closed the door.
There was a light on in the kitchen.
There was nobody in the kitchen.
There was no wind.
It was cold in the room.
It was getting dark.
It was the first time he had seen her cry.
It was not the first time.
She had been waiting for an hour.
He had been there before.
He had never been good at waiting.
They walked along the beach until the light was gone.
They walked back to the house without a word.
"What is it?" she said.
"What do you want?" he asked.
"Where is she?"
"Where did you go?" she asked.
"She is in the garden," he said.
"He is not coming back," she said.
The dog lifted its head and looked at him.
The dog was asleep by the fire.
The boat was gone.
The boat turned slowly in the wind.
A gull cried somewhere over the water.
Somewhere a door closed.
He closed the door behind him.
She closed her eyes.
She opened her eyes and looked at the ceiling.
He opened the letter and read it twice.
He read it again.
Then he laughed.
Then she turned and went up the stairs.
Then the phone rang.
The phone rang twice and stopped.
She picked up the phone.
He picked up his coat and went out.
"Wait," he said.
"Wait for me," she said.
He waited.
She waited for him to say something.
He did not say anything.
He did not look at her.
She did not answer.
She did not want to go.
He wanted to tell her about the boat.
She wanted to be alone.
He thought about the letter.
He thought of his father, and of the sea.
His father had built the house.
His hands were cold.
Her hands were shaking.
She held out her hand.
He took her hand.
He took the key from his pocket.
The key was not there.
The key turned in the lock.
Outside, the wind was getting up.
Outside, the street was empty.
In the morning the road was gone.
In the end they went without him.
At the end of the road there was a gate.
The gate was open.
The gate was shut, and there was a chain on it.
For a moment nobody spoke.
For a while they sat and listened to the rain.
He sat down on the bed.
She sat down next to him.
She sat by the window and watched the road.
He watched her go.
He could hear the sea.
She could hear him in the next room.
"All right," he said.
"All right."
"Go on."
"It's all right," she said.
And then it was over.
And then there was only the sound of the rain.
But she was already gone.
But he knew that already.`.split('\n');

export function random(seed: number): () => number {
  let a = seed;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const pick = <T>(r: () => number, list: readonly T[]): T => list[Math.floor(r() * list.length)];
const sentence = (r: () => number) => pick(r, SENTENCES);
export const paragraph = (r: () => number) => Array.from({ length: 1 + Math.floor(r() * r() * 5) }, () => sentence(r)).join(' ');
export const prose = (r: () => number, length: number) => Array.from({ length }, () => (r() < 0.05 ? '' : r() < 0.02 ? `# ${sentence(r)}` : paragraph(r)));

/** One paragraph edited: written on, cut, a word changed, a sentence put in, a line broken. */
export function edit(r: () => number, text: string): string {
  const words = text.split(' ');
  const at = Math.floor(r() * words.length);
  const x = r();
  if (text === '' || x < 0.3) return text === '' ? sentence(r) : `${text} ${sentence(r)}`;
  if (x < 0.4) return `${sentence(r)} ${text}`;
  if (x < 0.6) return words.map((w, i) => (i === at ? pick(r, sentence(r).split(' ')) : w)).join(' ');
  if (x < 0.75 && words.length > 2) return words.filter((_, i) => i < at || i > at + 1).join(' ');
  if (x < 0.8 && words.length > 1) return `${words.slice(0, at).join(' ')}<br>${words.slice(at).join(' ')}`;
  if (x < 0.82 && !text.includes('<')) return `<i>${text}</i>`;
  return paragraph(r);
}

/** The page after one to `most` edits. */
export function change(r: () => number, page: readonly string[], most: number): string[] {
  const l = [...page];
  for (let n = 1 + Math.floor(r() * most); n > 0; n -= 1) {
    const i = Math.floor(r() * l.length);
    const x = r();
    if (l.length === 0 || x < 0.25) l.splice(Math.floor(r() * (l.length + 1)), 0, paragraph(r));
    else if (x < 0.55) l[i] = edit(r, l[i]);
    else if (x < 0.63) l.push(paragraph(r));
    else if (x < 0.7) l.splice(i, 1);
    else if (x < 0.77) l.splice(Math.floor(r() * l.length), 0, ...l.splice(i, 1));
    else if (x < 0.8) l.splice(Math.floor(r() * (l.length + 1)), 0, l[i]);
    else if (x < 0.83) l.splice(i, 0, '');
    else if (x < 0.92 && !/[<#]/.test(l[i]) && l[i].includes(' ')) {
      const words = l[i].split(' ');
      const k = 1 + Math.floor(r() * (words.length - 1));
      l.splice(i, 1, words.slice(0, k).join(' '), words.slice(k).join(' '));
    } else if (i + 1 < l.length && !/[<#]/.test(l[i] + l[i + 1])) l.splice(i, 2, `${l[i]} ${l[i + 1]}`.trim());
  }
  return l;
}
