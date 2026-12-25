// How often each step about chapters, put-back words, walls and device crashes reached the state
// it is there for. A step that did not get there is not counted.
const KINDS = [
  // one device, no settle
  'chapterAdds', 'chapterDeletes', 'chapterRestores', 'chapterMoves',
  // two devices and the list
  'addsWhileMoved', 'deletesOfEdited', 'deletesAfterLostSave', 'lostListAnswers', 'restoresAfterLostList', 'undoneAdds', 'earlyRestores', 'deletesDuringSend',
  // words that come back, or are typed while others move
  'putBacksBeforeResend', 'putBacksAfterClash', 'retypes', 'typedAmongBreaks',
  // one file the server never hears of
  'blockedFiles', 'sameBaseRefusals',
  // a device that stops before its index is saved
  'crashesAfterOutlivedDelete', 'crashesWithLockedCopy', 'crashesWithUnsavedCopy',
  // the open window, one thing at a time and against the other device, and time passing
  'windowSaves', 'windowLooks', 'windowTyping', 'windowSplits', 'windowMerges', 'windowDeletes', 'windowUndoes',
  'stalesAfterDelete', 'stalesAfterAdd', 'stalesAfterEdit', 'undoneSplits', 'undoneMerges', 'undoneDeletes', 'waits',
  // one thing that goes on failing, or fails unnoticed
  'bigSaves', 'lockedPages', 'refusedFetches', 'tornJournals', 'proxyPages',
  // a call sent again after its answer was lost
  'deletesAgain', 'idsForgotten', 'upgradedSaves', 'restoredTwice',
  // an undo, a delete or a merge over what the other device wrote
  'undoesOverWords', 'undoesOverChapter', 'undoesUnderTheirList', 'undoesDuringDelete', 'unseenGone', 'unseenDeleted', 'unseenMerged',
  // a thing that fails and is tried again
  'listsRefused', 'refusedDarlings', 'refusedStickies', 'refusedLibrary',
  'savesGivenUp', 'givenUpThenDelete', 'givenUpThenMerge', 'givenUpThenRestore',
  'firstFetchFails', 'emptyThenDelete', 'emptyThenType', 'emptyThenMerge', 'emptyThenLeave',
  // of those: what the app refused, as the chapter is not open until its file is here
  'refusedDelete', 'refusedType', 'refusedMerge',
  // the window's other doings: a chapter that goes to Darlings, a redo, words typed and not saved, a window closed over them, and what a refused save or a held file makes of it
  'windowDarlings', 'windowRedoes', 'windowAhead', 'windowCloses', 'windowKeeps', 'windowTwins', 'windowUnloaded',
  // an undo or a redo that gave up as the other device's words came in, or as the disk refused Darlings; one that met words of theirs only as it deleted a file; and a crash soon after an undo whose page or whose book.json was refused
  'undoesGivenUp', 'redoesGivenUp', 'undoesDarlingsRefused', 'undoesOverLateWords', 'crashesAfterRefusedPage', 'crashesAfterRefusedList',
  'pagesBothChanged', 'closedOverRefusals', 'heldAtOpen', 'heldAtLook', 'refusedActions', 'redone',
  // long stretches in both windows with no settle
  'freeStretches', 'freeRefusals', 'freeHeld', 'freeFaults', 'windowAdds', 'windowMoves', 'windowTitles',
  // of those: a thing done while a call is on its way, one call that fails time after time, a pull with no send, and a long break with the app open
  'freeMeanwhile', 'freeRepeats', 'freePulls', 'freeBreaks', 'freeThirds',
  // words typed in a footnote; and a footnote, new or with more words in it, that a window finds on the disk with words of its own typed over the page without it
  'footnotesTyped', 'footnotesMet', 'footnotesMetWordedAnew',
  // a chapter in a list whose file does not come for ten minutes, so that it is blank and open; of those, a file that came after that, and one that was lost for good
  'filesNeverCame', 'filesCameLate', 'filesLost',
  // an entry deleted from Darlings forever; and one device's delete and the other's new entry that met, the second to send refused as stale
  'darlingsThrownAway', 'throwsMeetAdds',
] as const;

export type ListTallies = Record<(typeof KINDS)[number], number>;
export const newListTallies = (): ListTallies => Object.fromEntries(KINDS.map((k) => [k, 0])) as ListTallies;
