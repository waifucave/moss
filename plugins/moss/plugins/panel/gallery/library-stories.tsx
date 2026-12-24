// The library's states.
import { useState, type ReactNode } from "react";
import { Library } from "../client/library/Library";
import type { LibraryFilter, LibraryFrom, LibraryItem, LibraryLook, LibraryProps, LibraryShown, LibrarySort } from "../client/library/types";
import { FILES, NOW, pictureUrl, previewOf, textOf } from "./library-fixtures";
import type { Story } from "./story";

const PAGE = "A very long name for a page about watering in the hottest weeks of the summer.html";
/** Stands where the app draws the page itself, or a plugin its editor: neither draws in a gallery. */
const Sheet = ({ title, children }: { title: string; children: ReactNode }) => (
  <div style={{ flex: "1 1 0", minHeight: 0, overflow: "auto", padding: "28px 32px", background: "#fff", color: "#1c1c1c", fontSize: 14, lineHeight: 1.6 }}><h1 style={{ margin: "0 0 12px", fontSize: 24 }}>{title}</h1>{children}</div>
);
const SOURCE = '<!doctype html>\n<title>Watering guide</title>\n<h1>Watering in the hottest weeks</h1>\n<p>Early in the morning, slowly, at the roots.</p>\n';

const NEWS = [["Documents", "docx"], ["Slides", "pptx"], ["Sheets", "xlsx"], ["Design", "figcraft"], ["Vector", "svg"]].map(([title, makes]) => ({ id: title!, title: title!, makes: makes! }));
const OWN: LibraryItem = { id: "p.Studio/Planting budget.xlsx", name: "Planting budget.xlsx", kind: "sheet", at: NOW - 60_000 * 4, size: 9_800, computer: "Studio", own: { folder: "MOSS/Library", path: "home/Studio/MOSS/Library/Planting budget.xlsx" } };
const Budget = <Sheet title="Planting budget"><p>Seeds 24.00 · Compost 31.50 · Stakes 12.80</p></Sheet>;

const SPACE = { bytes: 1_240_000_000, on: "Studio" };
const keptId = (n: number) => `file_${String(n).repeat(32)}`;
const KEPT: LibraryItem[] = [
  ...FILES.filter((i) => i.off !== true).slice(0, 4).map((i, n): LibraryItem => ({ ...i, computer: "Studio", kept: { files: [keptId(n)] } })),
  { id: `k.${keptId(7)}`, name: "balcony.jpg", kind: "picture", at: NOW - 60_000 * 90, size: 2_300_000, computer: "Studio", kept: { files: [keptId(7)], attached: true } },
  { id: `k.${keptId(8)}`, name: "last-years-notes.md", kind: "document", at: NOW - 60_000 * 60 * 30, size: 14_200, computer: "Studio", kept: { files: [keptId(8)] } },
];

const nothing = () => undefined;
const shownOf = (i: LibraryItem): LibraryShown => (i.kind === "picture" ? { url: pictureUrl, mediaType: "image/jpeg" } : textOf(i.name) !== undefined ? { text: textOf(i.name)! } : i.kind === "page" ? { text: SOURCE } : {});

function Demo({ space, deleting = false, items = FILES, look = "grid", filter = "all", query = "", pick, loading = false, viewer, source = false, naming, leaving = false, menuOpen }: { space?: LibraryProps["space"]; deleting?: boolean; menuOpen?: NonNullable<LibraryProps["menuOpen"]>; naming?: string; leaving?: boolean; viewer?: ReactNode; source?: boolean; items?: LibraryItem[]; look?: LibraryLook; filter?: LibraryFilter; query?: string; pick?: string; loading?: boolean }) {
  const [is, setLook] = useState(look);
  const [from, setFrom] = useState<LibraryFrom>("all");
  const [sort, setSort] = useState<LibrarySort>("newest");
  const [kind, setKind] = useState(filter);
  const [words, setWords] = useState(query);
  const [asSource, setAsSource] = useState(source);
  const [at, setAt] = useState(items.find((i) => i.name === pick));
  return <div className="story-library"><Library news={NEWS} {...(menuOpen === undefined ? {} : { menuOpen })} onPlugins={nothing} {...(space === undefined ? {} : { space, onAskDelete: nothing })} {...(deleting ? { deleting: { onKeep: nothing, onDelete: nothing } } : {})} from={from} onFrom={setFrom} sort={sort} onSort={setSort} onNew={nothing} onStart={nothing} {...(at?.own === undefined ? {} : { editing: { onName: nothing, ...(naming === undefined ? {} : { name: naming }) } })} {...(leaving ? { leaving: { onStay: nothing, onLeave: nothing, onSave: nothing } } : {})} {...(viewer === undefined || at?.name !== pick || asSource ? {} : { viewer })} {...(at?.kind === "page" ? { source: { on: asSource, onChange: setAsSource } } : {})} items={items} loading={loading} more={false} onMore={nothing} query={words} onQuery={setWords} filter={kind} onFilter={setKind} look={is} onLook={setLook} preview={previewOf} {...(at === undefined ? {} : { selected: at, shown: shownOf(at) })} onSelect={setAt} onOpen={nothing} onSession={nothing} now={NOW} /></div>;
}

export const libraryStories: Story[] = [
  { id: "panel/library-grid", title: "The library", notes: "What every session made, newest first: a small preview, its name, the session and when. One on an environment that is off says so.", width: 1180, height: 820, render: () => <Demo /> },
  { id: "panel/library-space", title: "What the kept files take", notes: "One quiet line under the last file. One the person sent and one whose conversation is deleted are listed too.", width: 1180, height: 640, render: () => <Demo look="list" space={SPACE} items={KEPT} /> },
  { id: "panel/library-delete", title: "A kept file before it is deleted", width: 1180, height: 640, render: () => <Demo look="list" space={SPACE} items={KEPT} pick={KEPT[0]!.name} deleting /> },
  { id: "panel/library-list", title: "The library as a list", width: 1180, height: 560, render: () => <Demo look="list" /> },
  { id: "panel/library-picked", title: "A document picked", notes: "It shows beside the list, with the way to its session first, then the ways to open it.", width: 1180, height: 720, render: () => <Demo pick="garden-plan.md" /> },
  { id: "panel/library-picked-picture", title: "A picture picked", width: 1180, height: 720, render: () => <Demo pick="beds-from-above.png" /> },
  { id: "panel/library-picked-page", title: "A page picked", notes: "The page itself, kept to itself: it reaches neither the internet nor MOSS. Its source is a press away.", width: 1180, height: 720, render: () => <Demo pick={PAGE} viewer={<Sheet title="Watering in the hottest weeks"><p>Early in the morning, slowly, at the roots.</p><p>Beds 1 and 2 every day, bed 3 every other day.</p></Sheet>} /> },
  { id: "panel/library-picked-source", title: "The page's source", width: 1180, height: 560, render: () => <Demo pick={PAGE} source /> },
  { id: "panel/library-picked-viewer", title: "Slides in their editor", notes: "The editor MOSS has for the kind, only looking.", width: 1180, height: 720, render: () => <Demo look="list" pick="harvest-talk.pptx" viewer={<Sheet title="Harvest talk"><p>What we grew, what we learned, what comes next.</p></Sheet>} /> },
  { id: "panel/library-picked-off", title: "One that is on an environment that is off", notes: "No way to open it: only to its session.", width: 1180, height: 520, render: () => <Demo look="list" pick="timelapse.mp4" /> },
  { id: "panel/library-picked-other", title: "A kind that isn't shown here", width: 1180, height: 520, render: () => <Demo look="list" pick="harvest-talk.pptx" /> },
  { id: "panel/library-new-menu", title: "What New makes", width: 1180, height: 560, render: () => <Demo menuOpen="new" /> },
  { id: "panel/library-type", title: "The types", width: 1180, height: 560, render: () => <Demo menuOpen="type" /> },
  { id: "panel/library-sort", title: "The order", width: 1180, height: 560, render: () => <Demo menuOpen="sort" /> },
  { id: "panel/library-new", title: "A new sheet", notes: "From New. It has a name to give and nothing on the disk until its first save.", width: 1180, height: 720, render: () => <Demo look="list" items={[{ ...OWN, id: "new", name: "Untitled sheet" }, ...FILES]} pick="Untitled sheet" naming="" viewer={Budget} /> },
  { id: "panel/library-own", title: "The person's own file", notes: "Where it lies, a session with it, and its editor.", width: 1180, height: 720, render: () => <Demo look="list" items={[OWN, ...FILES]} pick="Planting budget.xlsx" viewer={Budget} /> },
  { id: "panel/library-unsaved", title: "Another file picked with changes not saved", width: 1180, height: 720, render: () => <Demo look="list" items={[OWN, ...FILES]} pick="Planting budget.xlsx" leaving viewer={Budget} /> },
  { id: "panel/library-unsaved-new", title: "A new sheet left before its first save", notes: "It has no name yet: it is given one here.", width: 1180, height: 720, render: () => <Demo look="list" items={[{ ...OWN, id: "new", name: "Untitled sheet" }, ...FILES]} pick="Untitled sheet" naming="" leaving viewer={Budget} /> },
  { id: "panel/library-empty", title: "Nothing made yet", width: 1180, height: 420, render: () => <Demo items={[]} /> },
  { id: "panel/library-no-match", title: "Nothing matches", width: 1180, height: 420, render: () => <Demo items={[]} query="tulips" filter="video" /> },
  { id: "panel/library-narrow", title: "In a narrow window", width: 620, height: 720, render: () => <Demo /> },
];
