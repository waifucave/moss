// The page held still for a picture, and only what moves by itself: an animation on the page's own clock is ended, one without an end is taken off. What
// goes by a scroll stays as it is, above all the soft end of a line that doesn't fit (docs/brand.md): Playwright's `animations: "disabled"` ends that too,
// and the picture then cuts the line hard, which the app never does.

/** Runs in the page. */
export function stillIn(root) {
  const clock = (root.ownerDocument ?? root).timeline;
  for (const a of root.getAnimations()) {
    if (a.timeline !== clock) continue;
    if (a.effect?.getComputedTiming().endTime === Infinity) a.cancel();
    else a.finish();
  }
}

export async function holdStill(page) {
  for (const frame of page.frames()) await frame.evaluate(`(() => {
    const still = ${stillIn};
    const all = (root) => { still(root); for (const e of root.querySelectorAll("*")) if (e.shadowRoot) all(e.shadowRoot); };
    all(document);
  })()`);
}
