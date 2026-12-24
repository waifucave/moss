// A PDF of one scanned page, made on the runner: a sheet of paper photographed on a dark table, a little askew, and nothing
// else on the page. No word of it is text, as in a scan nobody has recognized.
const WRITTEN = [["Minutes of the garden club", "bold 58px sans-serif", 80, 160],
  ...["The gate stays open until eight in summer.", "Nine members bring their own tools.", "The old pear tree is cut back in March.", "Seeds are shared on the first Sunday."].map((line, i) => [line, "32px sans-serif", 80, 270 + i * 64])];

/** Where its words stand, line by line, `[word, left, top, right, bottom]` on a page 1240 wide: what a text recognition finds. */
export async function scannedWords(context) {
  const page = await context.newPage();
  const lines = await page.evaluate(written => {
    const g = document.createElement("canvas").getContext("2d");
    const m = new DOMMatrix().translate(120, 150).rotate(-0.035 * 180 / Math.PI);
    return written.map(([text, font, x, y]) => {
      g.font = font;
      const size = parseFloat(/(\d+)px/.exec(font)[1]);
      let at = 0;
      return text.split(" ").map(word => {
        const from = x + g.measureText(text.slice(0, at)).width, to = from + g.measureText(word).width;
        at += word.length + 1;
        const p = [[from, y - size * 0.8], [to, y - size * 0.8], [from, y + size * 0.2], [to, y + size * 0.2]].map(([a, b]) => m.transformPoint({ x: a, y: b }));
        return [word, Math.min(...p.map(q => q.x)), Math.min(...p.map(q => q.y)), Math.max(...p.map(q => q.x)), Math.max(...p.map(q => q.y))];
      });
    });
  }, WRITTEN);
  await page.close();
  return lines;
}

// `kind`: true for one page, a number for so many of them, "large" for one as an A4 sheet at 600 dpi.
export async function scannedPage(context, kind = true) {
  const large = kind === "large", pages = typeof kind === "number" ? kind : 1;
  const [width, height] = large ? [4960, 7016] : [1240, 1604];
  const page = await context.newPage();
  const jpeg = Buffer.from(await page.evaluate(([width, height, written]) => {
    const c = Object.assign(document.createElement("canvas"), { width, height }), g = c.getContext("2d");
    g.fillStyle = "#4a443d"; g.fillRect(0, 0, c.width, c.height);
    g.scale(width / 1240, width / 1240);
    g.translate(120, 150); g.rotate(-0.035);
    g.fillStyle = "#f1eee6"; g.fillRect(0, 30, 1000, 1330);
    g.fillStyle = "#26241f";
    for (const [text, font, x, y] of written) { g.font = font; g.fillText(text, x, y); }
    return c.toDataURL("image/jpeg", 0.9).split(",")[1];
  }, [width, height, WRITTEN]), "base64");
  await page.close();
  const draw = "q 612 0 0 792 0 0 cm /Scan Do Q";
  const leaf = Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /XObject << /Scan 5 0 R >> >> >>");
  const objects = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from(`<< /Type /Pages /Kids [${["3 0 R", ...Array.from({ length: pages - 1 }, (_, i) => `${6 + i} 0 R`)].join(" ")}] /Count ${pages} >>`),
    leaf,
    Buffer.from(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`),
    Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`), jpeg, Buffer.from("\nendstream")]),
    ...Array.from({ length: pages - 1 }, () => leaf),
  ];
  const parts = [Buffer.from("%PDF-1.7\n")], offsets = [];
  let at = parts[0].length;
  const put = b => { parts.push(b); at += b.length; };
  objects.forEach((o, i) => { offsets.push(at); put(Buffer.from(`${i + 1} 0 obj\n`)); put(o); put(Buffer.from("\nendobj\n")); });
  const xref = at;
  put(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  return Buffer.concat(parts);
}

/** A name written by hand, on nothing: the picture a person has of a signature. With `paper`, on a sheet photographed in warm light. */
export async function signaturePicture(context, paper = false) {
  const page = await context.newPage();
  const png = await page.evaluate(paper => {
    const c = Object.assign(document.createElement("canvas"), { width: 600, height: paper ? 400 : 200 }), g = c.getContext("2d");
    if (paper) {
      const light = g.createLinearGradient(0, 0, 600, 400);
      light.addColorStop(0, "#efe9dc"); light.addColorStop(1, "#d8d0c0");
      g.fillStyle = light; g.fillRect(0, 0, 600, 400); g.translate(0, 100);
    }
    g.lineWidth = 8; g.lineCap = "round"; g.strokeStyle = "#1f1f1f";
    g.beginPath(); g.moveTo(40, 150); g.bezierCurveTo(120, -40, 170, 220, 230, 110); g.bezierCurveTo(300, 20, 330, 190, 400, 110); g.lineTo(560, 120); g.stroke();
    return c.toDataURL("image/png").split(",")[1];
  }, paper);
  await page.close();
  return Buffer.from(png, "base64");
}
