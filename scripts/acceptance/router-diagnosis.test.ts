import { expect, test } from "bun:test";
import { routerDiagnosis } from "./router-diagnosis";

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

test("only the last 8 lines, each cut short", () => {
  const log = Array.from({ length: 20 }, (_, n) => `router: ${ID} placed strip n${n} ${"x".repeat(300)}`).join("\n");
  const text = routerDiagnosis({ appLog: log, cardId: ID, documents: [], silent: [] });
  expect(text).toContain("(20, the last 8)");
  expect(text).toContain("n19");
  expect(text).not.toContain("n11 ");
  expect(text.length).toBeLessThan(2_000);
});
