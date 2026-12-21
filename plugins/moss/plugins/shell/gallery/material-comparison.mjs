// Chromium on the gallery runner has no desktop material. Supply one simulated
// backing behind the window. The two samples in the log scroll with its rows.
const wallpaper = `
  html, body { background: transparent !important }
  body::before {
    content: ""; position: fixed; inset: -60px; z-index: -1;
    background:
      radial-gradient(ellipse at 2% 2%, #fe6e52 0 17%, transparent 32%),
      radial-gradient(ellipse at 22% 56%, #4fdab5 0 10%, transparent 30%),
      linear-gradient(137deg,#ffb93d 22%,#2778ee 37%,#9654dd 51%,#e86c9a 67%);
    filter: blur(28px);
  }
  body::after {
    content: ""; position: fixed; inset: 0; z-index: -1;
    background: light-dark(rgb(255 255 255 / 62%), rgb(14 14 14 / 53%));
  }
  .garden-palette {
    flex: none; width: min(440px, 85%); height: 108px; border-radius: 16px;
    background: linear-gradient(106deg, #ed5841 0 24%, #ffbd51 24% 48%, #20b99a 48% 74%, #4466cf 74%);
  }
`;

// Both treatments use the same material. Only this gallery changes its inputs.
const quiet = `
  :root { --cl-desktop-share: 60%; --cl-bar-colour: 1.4; --cl-input-colour: 1.05 }
  .conversation, .cl-window { --cl-control-weight: 74% !important; --cl-bar-cover: 96% !important }
`;

function placeSamples() {
  const box = el => el.getBoundingClientRect();
  const bar = document.querySelector('[data-moss-material="bar"]');
  const composer = document.querySelector('[data-moss-material="composer"]');
  const side = document.querySelector('[data-moss-material="sidebar"]');
  if (!side?.closest("[data-translucent]")) throw new Error("Missing window material");
  const log = document.querySelector(".messages, .cl-conv__viewport");
  const rows = [...log.querySelectorAll(".messages > .bubble-row, .cl-conv__column > .cl-conv__unit")];
  const sample = before => {
    const el = document.createElement("div");
    el.className = "garden-palette";
    before.before(el);
    return el;
  };
  const top = sample(rows[12]);
  // Show the lower part of the first swatch, and the upper part of the
  // second. Fit whole intervening messages at either app's line height.
  const span = box(composer).top - box(bar).bottom + 30;
  const last = rows.slice(13).filter(row => box(row).top - box(top).top < span).at(-1);
  const bottom = sample(last);
  bottom.style.alignSelf = "flex-end";
  top.style.height = (box(top).height + span - (box(bottom).top - box(top).top)) + "px";
  log.scrollTop += box(top).top - box(bar).bottom + 68;
}

function checkSamples() {
  const rect = el => el.getBoundingClientRect();
  const [first, last] = document.querySelectorAll(".garden-palette");
  const bar = document.querySelector('[data-moss-material="bar"]');
  const editor = document.querySelector('[data-moss-material="composer"]');
  const ground = getComputedStyle(editor, editor.matches(".cl-composer__box") ? "::before" : null);
  const filters = [getComputedStyle(bar).backdropFilter, ground.backdropFilter];
  if (!filters.every(f => f.includes("blur(") && f.includes("saturate("))) throw new Error("Missing material " + filters);
  if (rect(first).top >= rect(bar).top || rect(first).bottom <= rect(bar).bottom ||
      rect(last).top >= rect(editor).top || rect(last).bottom <= rect(editor).top) throw new Error("Palette missed the glass");
  const point = (swatch, y) => [rect(swatch).left + rect(swatch).width * .14, y];
  return { scroll: document.querySelector(".messages, .cl-conv__viewport").scrollTop, filters,
    points: [point(first, rect(bar).bottom - 18), point(last, rect(editor).top + 9),
      [rect(document.querySelector('[data-moss-material="sidebar"]')).left + 6, 420]] };
}

// Read the finished pixels over the coral swatches and at the sidebar margin.
// Use a small median patch so an icon or a single glyph can't pass the check.
async function chroma({ data, points }) {
  const img = new Image();
  img.src = "data:image/png;base64," + data;
  await img.decode();
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const scale = img.width / innerWidth;
  return points.map(([x, y]) => {
    ctx.drawImage(img, Math.round(x * scale) - 5, Math.round(y * scale) - 5, 11, 11, 0, 0, 11, 11);
    const pixels = ctx.getImageData(0, 0, 11, 11).data;
    const values = [];
    for (let i = 0; i < pixels.length; i += 4) {
      const rgb = pixels.subarray(i, i + 3);
      values.push(Math.max(...rgb) - Math.min(...rgb));
    }
    return values.sort((a, b) => a - b)[60];
  });
}

export async function compareMaterials(browser, page, app, theme, capture) {
  const sheet = await page.addStyleTag({ content: wallpaper });
  await page.evaluate(placeSamples);
  const board = await browser.newPage({ viewport: { width: 2800, height: 960 }, colorScheme: theme });
  try {
    const pair = [];
    let scroll;
    const colour = [];
    for (const look of ["colour", "neutral"]) {
      if (look === "neutral") await sheet.evaluate((el, css) => { el.textContent += css; }, quiet);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const info = await page.evaluate(checkSamples);
      console.log(`MATERIAL ${app} ${theme} ${look} ${JSON.stringify(info)}`);
      if (scroll !== undefined && scroll !== info.scroll) throw new Error("Conversation moved between samples");
      scroll = info.scroll;
      const png = await capture(`material--${app}-${look}.png`);
      pair.push(png);
      colour.push(await page.evaluate(chroma, { data: png.toString("base64"), points: info.points }));
    }
    const label = app === "bot" ? "MOSS" : "MOSS Code";
    await board.setContent(`<!doctype html><meta name="color-scheme" content="light dark">
      <style>
        body { margin: 0; padding: 28px; display: flex; gap: 24px; font: 20px system-ui; background: light-dark(#ececee,#101011) }
        section { width: 1360px } header { display: flex; justify-content: space-between; align-items: baseline; margin: 0 4px 20px }
        b { font-size: 26px } span { opacity: .7 } img { display: block; width: 100%; border-radius: 17px; box-shadow: 0 6px 21px #0002 }
      </style>` + pair.map((png, i) => `<section><header><b>${i ? "B   ·   Neutral" : "A   ·   More colour"}</b>
      <span>${label}  /  ${theme}  /  simulated desktop</span></header>
      <img src="data:image/png;base64,${png.toString("base64")}"></section>`).join(""));
    await board.evaluate(() => Promise.all(Array.from(document.images, img => img.decode())));
    await capture(`material--${app}-pair.png`, board);
    console.log(`MATERIAL_COLOUR ${app} ${theme} bar/input/sidebar ${JSON.stringify(colour)}`);
    if (colour[0].some((value, i) => value < 3 || value <= colour[1][i])) {
      throw new Error("Colour must come through all three surfaces more strongly in A");
    }
  } finally {
    await board.close();
    await sheet.evaluate(el => el.remove());
    await page.evaluate(() => document.querySelectorAll(".garden-palette").forEach(el => el.remove()));
  }
}
