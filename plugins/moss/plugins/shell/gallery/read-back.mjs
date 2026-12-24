// The story conversation/read-back, read back to its first message in real Chromium: at each page that comes in above, every row in sight stays where it is, in each
// of the next frames too, though the rows above are drawn at their real size only then (content-visibility) and an answer's words a moment later. Read from the layout alone.
// The story holds each page until this lets it in, and says itself from where on it shows the session: so each page is seen by itself, however slow the machine.

/** How far a row in sight may stand from where it was, in CSS px: what rounding to the screen's own pixels makes. */
const MOVES = 1;
/** How many messages the story's pages hold (its `earlier`). */
const PAGE = 15;
/** How long anything may take before it is said to be missing: long, as it only ends a check that has failed. */
const LATE = 60_000;

export async function checkReadBack(page, id, theme) {
  const got = await page.evaluate(async ({ id, MOVES, PAGE, LATE }) => {
    const story = [...document.querySelectorAll("[data-story]")].find((e) => e.getAttribute("data-story") === id);
    const el = story?.querySelector(".cl-conv__viewport"), at = story?.querySelector("[data-read-from]");
    if (!el || !at) return { problem: "no conversation" };
    // One page shows a story in both themes when one leg has both: read back in the first, it stands at its beginning in the second, with nothing left to read.
    if (story.dataset.readBack !== undefined) return { again: true };
    const frames = async (n) => { for (let i = 0; i < n; i++) await new Promise((done) => requestAnimationFrame(done)); };
    const until = async (is) => { for (const end = performance.now() + LATE; !is(); await frames(1)) if (performance.now() > end) return false; return true; };
    const rows = () => [...el.querySelectorAll(".cl-conv__column > .cl-conv__unit")];
    const from = () => Number(at.dataset.readFrom);
    // Against the view's own edge: the page around it may move.
    const placeOf = (row) => row.getBoundingClientRect().top - el.getBoundingClientRect().top;
    // The gallery's own page follows what grows in it, as no window of the app does: here it stays, so the story stays in sight and its rows are drawn.
    document.documentElement.style.overflowAnchor = "none";
    el.scrollIntoView({ block: "center" });
    at.dataset.hold = "";
    const all = from(), said = [];
    let pages = 0;
    for (; from() > 0; pages++) {
      const start = from(), count = rows().length;
      // Down a little and up again by the wheel's own way of scrolling: near enough to the top for the page before, and never at it.
      el.scrollTop = 120;
      if (!await until(() => at.dataset.asked !== undefined)) return { problem: `page ${pages + 1} isn't asked for (${count} rows, scrolled ${Math.round(el.scrollTop)})` };
      await frames(4);
      const seen = rows().map((row) => ({ row, top: placeOf(row) })).filter(({ row, top }) => top < el.clientHeight && top + row.getBoundingClientRect().height > 0);
      at.dispatchEvent(new Event("read-on"));
      if (!await until(() => from() !== start)) return { problem: `page ${pages + 1} didn't come (${count} rows)` };
      let worst = 0, stayed = 0;
      for (let i = 0; i < 30; i++) {
        const kept = seen.filter(({ row }) => row.isConnected);
        stayed = kept.length;
        for (const { row, top } of kept) worst = Math.max(worst, Math.abs(placeOf(row) - top));
        await frames(1);
      }
      if (stayed === 0) return { problem: `page ${pages + 1}: none of the rows in sight is there any more` };
      if (worst > MOVES) return { problem: `page ${pages + 1}: what is read moved by ${worst.toFixed(1)} px (at most ${MOVES}; ${seen.length} rows in sight)` };
      if (from() !== Math.max(0, start - PAGE)) return { problem: `page ${pages + 1} brought ${start - from()} messages, not ${Math.min(PAGE, start)}` };
      if (at.dataset.asked !== undefined && el.scrollTop > el.clientHeight) return { problem: `page ${pages + 2} was asked for with the reader ${Math.round(el.scrollTop)} px from the top` };
      said.push(`${rows().length - count} rows in, ${worst.toFixed(2)} px`);
    }
    story.dataset.readBack = "";
    document.documentElement.style.overflowAnchor = "";
    return { pages, all, first: rows()[0]?.textContent?.slice(0, 60) ?? "", said };
  }, { id, MOVES, PAGE, LATE });
  if (got.again) { console.log(`  ${theme}/${id}: read back in the other theme on this page`); return []; }
  if (got.problem !== undefined) return [`${theme}/${id}: ${got.problem}`];
  console.log(`  ${theme}/${id}: ${got.pages} pages back to "${got.first}": ${got.said.join("; ")}`);
  const want = Math.ceil(got.all / PAGE);
  return want < 3 || got.pages !== want || !got.first.includes("The first message") ? [`${theme}/${id}: ${got.pages} pages of ${want}, and the first row is "${got.first}"`] : [];
}
