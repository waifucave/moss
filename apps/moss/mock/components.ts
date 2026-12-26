// Every component a bot can put in a reply, one after the other, for one conversation of the mockup.
const block = (tag: string, body: string): string => `\`\`\`${tag}\n${body}\n\`\`\``;
const form = (part: unknown): string => block("moss-bot", JSON.stringify(part));

/** The pictures the photos show, by their files in mock/pictures. */
export const PICTURES: [name: string, picture: string][] = [["Harbour house.jpg", "harbour"], ["Dune cabin.jpg", "dunes"], ["Lighthouse room.jpg", "lighthouse"]];

export const components: { text: string; files?: "pictures" | "document" }[] = [
  { text: "**Links in words**\n\nThe [coast timetable](https://example.com/coast/timetable) has the trains, and the [Dune cabin](https://example.com/dune-cabin) is free on Friday.\n\nOne written out: https://example.com/dune-cabin/book" },
  { text: `**Links**\n\n${form({ type: "links", items: [{ title: "Coast timetable", caption: "Trains on Friday and Saturday", url: "https://example.org/timetable/coast" }, { title: "Dune cabin", caption: "Two nights, two guests", url: "https://example.com/stays/dune-cabin" }] })}` },
  { text: `**Coding sessions**\n\n${form({ type: "session", id: "a1", title: "Read the receipts into one table", more: [{ id: "a2", title: "Check the totals against the bank" }, { id: "a4", title: "Tidy the scans folder" }] })}` },
  { text: `**Photos**\n\n${form({ type: "photos", items: [{ file: 1, title: "Harbour house", caption: "Two rooms, right at the water" }, { file: 2, title: "Dune cabin" }, { file: 3, title: "Lighthouse room" }] })}`, files: "pictures" },
  { text: `**Map**\n\n${form({ type: "map", items: [{ title: "Museum", caption: "West entrance", lat: 38.696, lon: -9.207 }, { title: "Gardens", caption: "Main gate", lat: 38.699, lon: -9.203 }, { title: "Tower", lat: 38.692, lon: -9.216 }] })}` },
  { text: "**Table**\n\n| Kind | Receipts | Total |\n|---|---|---|\n| Travel | 5 | $238.10 |\n| Food | 7 | $131.50 |" },
  { text: "**Code**\n\n```ts\nconst total = receipts.reduce((sum, r) => sum + r.amount, 0);\n```" },
  { text: "**File**", files: "document" },
  { text: "**Question**" },
];
