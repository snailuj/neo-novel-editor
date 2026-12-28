/** A press on a button of the card that says how a note's saving stands (wiki/save-card.ts), once the card has rested: it takes none in the half second after it came or moved. */
export async function pressOnCard(button, how = 'click') {
  await button.waitFor();
  await button.page().waitForTimeout(600);
  await button[how]();
}
