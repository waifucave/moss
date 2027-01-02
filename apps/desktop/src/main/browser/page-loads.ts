// A page load that ended before the network filter had answered it is made once more, and nobody sees the first. It isn't about the page:
// the system refuses Chromium the socket to the filter for an instant (seen on Windows: 10055 "no buffer space", 1 page in 27 000 on CI's
// machines, 2026-12-29; its cause is turned off since, `packages/app-release/src/chromium-features.ts`), or the connection to the filter ended with no answer (1 in as many, as the proxy setting changed). No request has left
// the browser at that point, so nothing is asked twice. Plain Node: the tab says what it loads and what failed.

/** Whether a load that failed with `said` never had the filter's answer. `why`: what the filter knows of it, `said` itself when nothing. */
function neverAnswered(said: string, why: string): boolean {
  // (Chromium says the first when it had no connection to the filter at all: what the filter knows then is of an earlier load.)
  return said === "ERR_PROXY_CONNECTION_FAILED" || (said === "ERR_SOCKS_CONNECTION_FAILED" && why === said);
}

const address = (url: string): string => (URL.canParse(url) ? new URL(url).href : url);

export class PageLoads {
  /** The address the tab was sent to, until a page is there. */
  private first: string | undefined;

  constructor(private readonly why: (url: string, said: string) => string, private readonly log?: (line: string) => void) {}

  /** The tab is sent to `url`. What it gives back is called when that load is over. */
  asked(url: string): () => void {
    const mine = (this.first = address(url));
    return () => { if (this.first === mine) this.first = undefined; };
  }

  /** A page has come. What fails from now on is something done in it (a form sent to the page's own address, say): that is the tab's to say, never made again. */
  reached(): void { this.first = undefined; }

  /** Asked at a page's failure, `said` in Chromium's word: whether to load it once more. Then the failure isn't the tab's. */
  again(url: string, said: string): boolean {
    // (A page that sent it on to another address was reached: that one's failure is said.)
    if (this.first !== address(url) || !neverAnswered(said, this.why(url, said))) return false;
    this.first = undefined;
    this.log?.(`browser: a page didn't reach the network filter (${said}) and is loaded once more`);
    return true;
  }
}
