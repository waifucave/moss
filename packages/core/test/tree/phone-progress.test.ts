import { expect, test } from "bun:test";
import { PHONE_FILES_LIST_MAX, type PhoneFilesMethod } from "@waifucave/moss-protocol";
import { PhoneHolder } from "../../src/tree/phone-holder";
import type { PhoneLink } from "../../src/tree/phone-link";

const user = { as: { kind: "user", client: "app" } } as const;
const folder = "home/Phone/trip";
const phone = (ask: (method: PhoneFilesMethod, params: Record<string, unknown>) => unknown) => new PhoneHolder({
  link: { ask: (async (_phone, method, params) => ask(method, params)) as PhoneLink["ask"] },
  name: () => "Phone", level: () => undefined, now: Date.now, userHome: "/home/test",
});

test("a full phone folder with another page left is never transferred as complete", async () => {
  let page = 0;
  const holder = phone((method) => {
    if (method === "files.stat") return { entry: { path: "trip", type: "dir", size: 0, modifiedAt: 1 } };
    if (method !== "files.list") throw new Error(method);
    const first = page++ * PHONE_FILES_LIST_MAX;
    return { more: true, entries: Array.from({ length: PHONE_FILES_LIST_MAX }, (_, i) =>
      ({ path: `trip/${first + i}.txt`, type: "file", size: 1, modifiedAt: 1 })) };
  });
  await expect(holder.source(folder, user)).rejects.toThrow("more than");
  expect(page * PHONE_FILES_LIST_MAX).toBe(20_000);
});
