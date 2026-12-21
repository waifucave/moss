import { expect, test } from "bun:test";
import { deltaX, fitZoom, parseBasicReply, project } from "../src/shared/basic-reply";

test("the bot catalogue accepts five bounded data types, never a coding widget", () => {
  for (const value of [
    { type: "chart", items: ["Monday"] }, { type: "choices", items: [] },
    { type: "photos", items: [{ file: 0 }] }, { type: "links", items: [{ title: "Site", url: "not a URL" }] },
    { type: "session", id: "", title: "Empty" }, { type: "map", items: [{ title: "Bad latitude", lat: 130, lon: 9 }] },
  ]) expect(parseBasicReply(JSON.stringify(value))).toBeUndefined();
});

test("nearby points on opposite sides of the date line remain close at initial zoom", () => {
  const places = [{ title: "A", lat: 5, lon: 179.99 }, { title: "B", lat: 5, lon: -179.99 }];
  const z = fitZoom(places);
  expect(z).toBeGreaterThan(8);
  expect(Math.abs(deltaX(project(places[0]!, z).x - project(places[1]!, z).x, z))).toBeLessThan(0.5);
});
