// The library's sample files.
import type { LibraryItem, LibraryPreview } from "../client/library/types";

export const NOW = Date.UTC(2026, 11, 23, 14, 0);
const H = 3_600_000;
const f = (n: number, name: string, kind: LibraryItem["kind"], ago: number, session: string, more: Partial<LibraryItem> = {}): LibraryItem => ({ id: `o.s${n}.${name}`, name, kind, at: NOW - ago * H, size: 1_400 * (n + 3) ** 3, session: `s${n}`, title: session, computer: "Studio", ...more });

export const FILES: LibraryItem[] = [
  f(1, "garden-plan.md", "document", 0.6, "Plan the vegetable garden"),
  f(2, "beds-from-above.png", "picture", 2, "Plan the vegetable garden"),
  f(3, "seed-prices.csv", "sheet", 3, "Compare the seed shops", { computer: "Laptop" }),
  f(4, "A very long name for a page about watering in the hottest weeks of the summer.html", "page", 5, "Watering guide"),
  f(5, "harvest-talk.pptx", "slides", 26, "Slides for the garden club"),
  f(6, "timelapse.mp4", "video", 50, "Cut the time-lapse", { computer: "Workshop", off: true }),
  f(7, "frost-dates.txt", "document", 75, "Look up the frost dates"),
  f(8, "beds.zip", "file", 200, "Export everything", { project: { id: "p1", name: "Garden" } }),
  f(9, "logo-sketch.png", "picture", 400, "A sign for the gate"),
];
/** What chats made, not sessions. */
export const CHAT_FILES: LibraryItem[] = [
  { id: "o.chat-trip.trip-costs.csv", name: "trip-costs.csv", kind: "sheet", at: NOW - 0.2 * H, size: 96, session: "chat-trip", title: "Costs of the trip", chat: true, computer: "Studio" },
  { id: "o.chat-reader.lease-notes.md", name: "lease-notes.md", kind: "document", at: NOW - 0.4 * H, size: 310, session: "chat-reader", title: "Questions about a lease", chat: true, computer: "Studio" },
];
const TEXT: Record<string, string> = {
  "trip-costs.csv": "day,what,amount\n1,food,42.10\n1,train,18.00\n2,food,38.50\n3,food,27.90\n",
  "lease-notes.md": "# The lease in short\n\nThe rent is fixed for the first year.\n\n- A raise needs three months' notice in writing\n- The deposit is two months' rent\n- Small repairs are the landlord's\n",
  "garden-plan.md": "# Garden plan\n\nFour beds, each 1.2 by 3 metres, running north to south.\n\n- Bed 1: tomatoes, basil\n- Bed 2: beans, sweetcorn, squash\n- Bed 3: carrots, onions\n- Bed 4: left empty this year\n\nWater early, before nine. In August every day, otherwise every third.\n",
  "seed-prices.csv": "seed,shop,price\ntomato,North,2.40\ntomato,Mill,2.10\nbean,North,1.80\nbean,Mill,1.95\ncarrot,North,1.20\n",
  "frost-dates.txt": "Last frost: 18 April\nFirst frost: 27 October\n",
};
const PICTURE = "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";
export const pictureUrl = `data:image/jpeg;base64,${PICTURE}`;
export const textOf = (name: string): string | undefined => TEXT[name];
export const previewOf = async (i: LibraryItem): Promise<LibraryPreview> => (i.kind === "picture" ? { picture: PICTURE } : TEXT[i.name] === undefined ? {} : { text: TEXT[i.name]! });
