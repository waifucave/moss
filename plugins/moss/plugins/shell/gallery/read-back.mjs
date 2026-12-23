// The story conversation/read-back, read back to its first message in real Chromium: at each page that comes in above, every row in sight stays where it is, in each
// of the next frames too, though the rows above are drawn at their real size only then (content-visibility) and an answer's words a moment later. Read from the layout alone.

/** How far a row in sight may stand from where it was, in CSS px: what rounding to the screen's own pixels makes. */
const MOVES = 1;

export async function checkReadBack(page, id, theme) {
  const got = await page.evaluate(async ({ id, MOVES }) => {
    const story = [...document.querySelectorAll("[data-story]")].find((e) => e.getAttribute("data-story") === id);
    const el = story?.querySelector(".cl-conv__viewport");
    if (!el) return { problem: "no conversation" };
    // One page shows a story in both themes when one leg has both: read back in the first, it stands at its beginning in the second, with nothing left to read.
    if (story.dataset.readBack !== undefined) return { again: true };
    const frames = async (n) => { for (let i = 0; i < n; i++) await new Promise((done) => requestAnimationFrame(done)); };
    const rows = () => [...el.querySelectorAll(".cl-conv__column > .cl-conv__unit")];
    const said = [];
    for (let pages = 0; pages < 20; pages++) {
      if (!el.querySelector(".cl-conv__earlier")) { story.dataset.readBack = ""; return { pages, first: rows()[0]?.textContent?.slice(0, 60) ?? "", said }; }
      // Down a little and up again by the wheel's own way of scrolling: near enough to the top for the page before, and never at it.
      el.scrollTop = 120;
      await frames(4);
      const count = rows().length, box = el.getBoundingClientRect();
      const seen = rows().map((row) => ({ row, at: row.getBoundingClientRect() })).filter(({ at }) => at.bottom > box.top && at.top < box.bottom);
      let waited = 0;
      while (rows().length === count && waited++ < 300) await frames(1);
      if (rows().length === count) return { problem: `page ${pages + 1} didn't come (${count} rows, scrolled ${Math.round(el.scrollTop)})` };
      let worst = 0, stayed = 0;
      for (let i = 0; i < 30; i++) {
        const kept = seen.filter(({ row }) => row.isConnected);
        stayed = kept.length;
        for (const { row, at } of kept) worst = Math.max(worst, Math.abs(row.getBoundingClientRect().top - at.top));
        await frames(1);
      }
      if (stayed === 0) return { problem: `page ${pages + 1}: none of the rows in sight is there any more` };
      if (worst > MOVES) return { problem: `page ${pages + 1}: what is read moved by ${worst.toFixed(1)} px (at most ${MOVES}; ${seen.length} rows in sight)` };
      said.push(`${rows().length - count} rows in, ${worst.toFixed(2)} px`);
    }
    return { problem: "it never came to the first message" };
  }, { id, MOVES });
  if (got.again) { console.log(`  ${theme}/${id}: read back in the other theme on this page`); return []; }
  if (got.problem !== undefined) return [`${theme}/${id}: ${got.problem}`];
  console.log(`  ${theme}/${id}: ${got.pages} pages back to "${got.first}": ${got.said.join("; ")}`);
  return got.pages < 3 || !got.first.includes("The first message") ? [`${theme}/${id}: ${got.pages} pages, and the first row is "${got.first}"`] : [];
}
