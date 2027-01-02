// The Chromium features MOSS starts without, in both its apps and in the browser where no app runs (`packages/core/src/browser/headless/flags.ts`
// has the same name in its list, which a test keeps so). Plain Node, no Electron.

/** Windows 11 (22H2 on) refuses a connection made with `SO_RANDOMIZE_PORT` whenever the port it draws is the last one, 65535: error 10055, "no buffer
 *  space" (Chromium's issue 572515601). Chromium asks for it on every connection, and up to 156 doesn't try again: one in some 20,000 isn't made (6 of
 *  120,000 counted, none of 120,000 without it; `apps/desktop/test/browser-ports.test.ts`). A page of the built-in browser was loaded once more
 *  (`apps/desktop/src/main/browser/page-loads.ts`), but a WebSocket, a picture or a request of a page just failed. Without it Windows gives the ports in
 *  turn. No site sees them: the built-in browser's connections end at MOSS's own network filter on this computer, which makes the ones that go out. */
export const PORT_DRAWING = "TcpPortRandomizationWin";

/** `--disable-features` with MOSS's own added to what the command line has already: Chromium reads only the last one it is given. */
export function disabledFeatures(given: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const all = [...new Set([...given.split(",").map((f) => f.trim()).filter((f) => f !== ""), ...(platform === "win32" ? [PORT_DRAWING] : [])])];
  return all.length === 0 ? undefined : all.join(",");
}
