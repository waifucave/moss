// When a window shows a card: a part may hold a sealed card back (`visibility: hidden`) until every one of the card's sealed frames has
// reported it is whole, which takes a second or two on a loaded runner, and a picture taken then is one flat colour. A step looks at what
// was drawn only once the card the SDK's `CardFrames` draws (the element carrying its id) is visible, which it inherits from that hold.

/** A page expression: true when the card's element is on the page and not hidden. */
export const cardShownJs = (cardId: string): string => `(() => {
  const el = document.querySelector(${JSON.stringify(`[data-moss-card="${cardId}"]`)});
  return !!el && getComputedStyle(el).visibility === 'visible';
})()`;
