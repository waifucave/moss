import { describe, expect, test } from "bun:test";
import { isSecondaryApprove, orderCardOptions } from "../src/card-order";

const once = { id: "once", kind: "approve" as const };
const folder = { id: "folder", kind: "approve" as const };
const always = { id: "always", kind: "approve" as const, remember: "always" as const };
const deny = { id: "deny", kind: "deny" as const };

describe("the order of a card with more than one plain approve", () => {
  test("the first plain approve is last, the deny just before it, every other approve before the deny", () => {
    expect(orderCardOptions([once, folder, deny]).map((o) => o.id)).toEqual(["folder", "deny", "once"]);
    expect(orderCardOptions([once, always, folder, deny]).map((o) => o.id)).toEqual(["always", "folder", "deny", "once"]);
  });
  test("a card with one plain approve or none is given back as it came", () => {
    expect(orderCardOptions([once, deny])).toEqual([once, deny]);
    expect(orderCardOptions([once, always, deny]).map((o) => o.id)).toEqual(["once", "always", "deny"]);
    expect(orderCardOptions([deny])).toEqual([deny]);
  });
  test("only the plain approves after the first are secondary", () => {
    const all = [once, folder, always, deny];
    expect(all.map((o) => isSecondaryApprove(all, o.id))).toEqual([false, true, false, false]);
    expect([once, always, deny].map((o) => isSecondaryApprove([once, always, deny], o.id))).toEqual([false, false, false]);
  });
});
