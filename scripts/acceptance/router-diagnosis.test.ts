import { expect, test } from "bun:test";
import { routerDiagnosis, stripRead } from "./router-diagnosis";

const ID = "card-abc123";
const LOG = [
  "[moss-app] router: card-other placed strip (code main)",
  `[moss-app] router: ${ID} placed strip (code main)`,
  `[moss-app] sealed: press on ${ID} own in moss-code#main`,
  `[moss-app] router: ${ID} placed island from strip`,
  `[moss-app] sealed: card ${ID} said "Always allow: write secret.txt" here`,
  "[moss-app] something else mentioning card-abc123 that is no router or sealed line",
  `[moss-app] router: ${ID} placed strip (code main) from island`,
].join("\n");

test("the card's own lines, its documents and the counts are named; card words are cut out", () => {
  const text = routerDiagnosis({
    appLog: LOG, cardId: ID,
    documents: [{ url: `moss-sealed://card/${ID}/own` }, { url: "moss-plugin://moss/shell" }],
    silent: [{ url: `moss-sealed://card/${ID}/field:code`, type: "iframe" }],
  });
  expect(text).toContain(`router: ${ID} placed island from strip`);
  expect(text).toContain("(5, the last 5)");
  expect(text).not.toContain("secret.txt");
  expect(text).not.toContain("something else");
  expect(text).not.toContain("card-other");
  expect(text).toContain(`documents with its id: moss-sealed://card/${ID}/own;`);
  expect(text).toContain(`moss-sealed://card/${ID}/field:code (iframe)`);
  expect(text).toContain("documents listed 2, silent 1");
  expect(text).toContain("placed again: strip (code main) from island");
});

test("a card the router did not place again, and one with no lines at all", () => {
  const once = routerDiagnosis({ appLog: `[moss-app] router: ${ID} placed island from strip`, cardId: ID, documents: [], silent: [] });
  expect(once).toContain("no placement after the island line");
  expect(once).toContain("documents with its id: none");
  const none = routerDiagnosis({ appLog: "", cardId: ID, documents: [], silent: [] });
  expect(none).toContain("(0, the last 0): none");
  expect(none).toContain("the island line was not in the log");
});

test("the app's card lines for the card are named (the last 4), another card's are not", () => {
  const log = [
    `[moss-app] card: the window's strip for ${ID} (plugin-ok) is drawn offscreen for the test's press (not shown)`,
    `[moss-app] card: ${ID} moved to the island (window not foreground)`,
    "[moss-app] card: card-other moved to the island (window not foreground)",
    `[moss-app] card: ${ID} fallback timer armed (a button stopped showing in moss/island#island)`,
    `[moss-app] card: the fallback card for ${ID} (plugin-ok) is drawn offscreen for the test's press (not shown)`,
    `[moss-app] card: ${ID} moved to the window (window foreground)`,
  ].join("\n");
  const text = routerDiagnosis({ appLog: log, cardId: ID, documents: [], silent: [] });
  expect(text).toContain("the app's card lines for it (5, the last 4)");
  expect(text).toContain(`card: the fallback card for ${ID} (plugin-ok)`);
  expect(text).not.toContain("card-other");
  expect(text).not.toContain(`the window's strip for ${ID}`);
  expect(routerDiagnosis({ appLog: "", cardId: ID, documents: [], silent: [] })).toContain("the app's card lines for it (0, the last 0): none");
});

const own = (token: string) => `moss-sealed://card/${ID}/own?token=${token}`;
const island = (what: "visible" | "not visible", button = "approve") => `[moss-app] sealed: ${ID} button:${button} ${what} in moss/island#island`;
const HIDDEN = `[moss-app] sealed: ${ID} button:deny in moss/island#island said nothing visible 700 ms after it loaded: its frame was hidden and shown again`;

test("the strip is told by the token step 1 saw: still up when listed or silent, gone when no own page is up", () => {
  const base = { appLog: "", cardId: ID, stripUrl: own("se_strip") };
  expect(stripRead({ ...base, documents: [{ url: own("se_strip") }], silent: [] }).state).toBe("up");
  expect(stripRead({ ...base, documents: [], silent: [{ url: own("se_strip") }] }).state).toBe("up");
  expect(stripRead({ ...base, documents: [{ url: `moss-sealed://card/${ID}/own` }], silent: [] }).state).toBe("up");
  expect(stripRead({ ...base, stripUrl: `moss-sealed://card/${ID}/own`, documents: [{ url: own("se_net") }], silent: [] }).state).toBe("up");
  const gone = stripRead({ ...base, documents: [{ url: "moss-plugin://moss/shell" }, { url: `moss-sealed://card/${ID}/button:approve?token=se_island` }], silent: [] });
  expect(gone).toEqual({ state: "gone", note: "the window's strip let go" });
});

test("another own page with the island's last report not visible (or none) is the safety net's card; with it visible, two live cards", () => {
  const net = stripRead({ appLog: [island("not visible"), HIDDEN, island("visible"), island("not visible")].join("\n"), cardId: ID, stripUrl: own("se_strip"), documents: [{ url: own("se_net") }], silent: [] });
  expect(net.state).toBe("net");
  expect(net.note).toBe("the safety net's card came up after the island's buttons stopped showing: the island's frame hidden and shown again 1 time(s) for this card, its buttons reported not visible 2 time(s)");
  const none = stripRead({ appLog: "", cardId: ID, stripUrl: own("se_strip"), documents: [], silent: [{ url: own("se_net") }] });
  expect(none).toEqual({ state: "net", note: "the safety net's card came up: the island never reported this card's buttons" });
  const two = stripRead({ appLog: [island("not visible"), island("visible")].join("\n"), cardId: ID, stripUrl: own("se_strip"), documents: [{ url: own("se_net") }], silent: [] });
  expect(two.state).toBe("two-cards");
  expect(two.note).toContain("two live cards for one question");
  // Each button's own last report counts, in whatever order the buttons wrote them.
  const deny = (what: "visible" | "not visible") => island(what, "deny");
  expect(stripRead({ appLog: [deny("visible"), island("not visible")].join("\n"), cardId: ID, stripUrl: own("se_strip"), documents: [{ url: own("se_net") }], silent: [] }).state).toBe("two-cards");
  expect(stripRead({ appLog: [island("visible"), deny("visible"), island("not visible"), deny("not visible")].join("\n"), cardId: ID, stripUrl: own("se_strip"), documents: [{ url: own("se_net") }], silent: [] }).state).toBe("net");
  const other = stripRead({ appLog: `[moss-app] sealed: card-other button:approve visible in moss/island#island`, cardId: ID, stripUrl: own("se_strip"), documents: [{ url: own("se_net") }], silent: [] });
  expect(other.state).toBe("net");
});

test("only the last 8 lines, each cut short", () => {
  const log = Array.from({ length: 20 }, (_, n) => `router: ${ID} placed strip n${n} ${"x".repeat(300)}`).join("\n");
  const text = routerDiagnosis({ appLog: log, cardId: ID, documents: [], silent: [] });
  expect(text).toContain("(20, the last 8)");
  expect(text).toContain("n19");
  expect(text).not.toContain("n11 ");
  expect(text.length).toBeLessThan(2_000);
});
