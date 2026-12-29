// A page load that ended before the network filter had answered it is made once more, and nobody sees the first. It isn't about the page:
// the system refuses Chromium the socket to the filter for an instant (seen on Windows: 10055 "no buffer space", 1 page in 27 000 on CI's
// machines, 2026-12-29), or the connection to the filter ended with no answer (1 in as many, as the proxy setting changed). No request has left the browser at that point, so nothing is asked twice. Plain Node: the tab gives it what it loads with.

/** Whether a load that failed with `said` never had the filter's answer. `why`: what the filter knows of it, `said` itself when nothing. */
export function neverAnswered(said: string, why: string): boolean {
  // (Chromium says the first when it had no connection to the filter at all: what the filter knows then is of an earlier load.)
  return said === "ERR_PROXY_CONNECTION_FAILED" || (said === "ERR_SOCKS_CONNECTION_FAILED" && why === said);
}

const address = (url: string): string => (URL.canParse(url) ? new URL(url).href : url);

export class PageLoads {
  /** The load the tab was asked for last, while it runs for the first time. */
  private first: { url: string } | undefined;

  constructor(private readonly why: (url: string, said: string) => string, private readonly log?: (line: string) => void) {}

  /** Loads a page; a load that comes after it takes its place. `load` fails as `webContents.loadURL` does, with Chromium's word as `code`. */
  async go(url: string, load: () => Promise<void>): Promise<void> {
    const mine = (this.first = { url: address(url) });
    try {
      await load();
    } catch (e) {
      const { code, url: at } = (e ?? {}) as { code?: unknown; url?: unknown };
      const said = String(code);
      if (this.first !== mine || !this.repeats(String(at ?? url), said)) return;
      this.first = undefined;
      this.log?.(`browser: a page didn't reach the network filter (${said}) and was loaded once more`);
      await load().catch(() => undefined);
    } finally {
      if (this.first === mine) this.first = undefined;
    }
  }

  /** Asked at a page's failure: whether it is loaded once more, so the failure isn't the tab's. */
  repeats(url: string, said: string): boolean {
    // (A page that sent it on to another address was reached: that one's failure is said.)
    return this.first?.url === address(url) && neverAnswered(said, this.why(url, said));
  }
}
