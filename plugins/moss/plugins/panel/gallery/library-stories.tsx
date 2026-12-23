// The library's states.
import { useState } from "react";
import { Library } from "../client/library/Library";
import type { LibraryFilter, LibraryItem, LibraryLook, LibraryShown } from "../client/library/types";
import { FILES, NOW, pictureUrl, previewOf, textOf } from "./library-fixtures";
import type { Story } from "./story";

const nothing = () => undefined;
const shownOf = (i: LibraryItem): LibraryShown => (i.kind === "picture" ? { url: pictureUrl, mediaType: "image/jpeg" } : textOf(i.name) === undefined ? {} : { text: textOf(i.name)! });

function Demo({ items = FILES, look = "grid", filter = "all", query = "", pick, loading = false }: { items?: LibraryItem[]; look?: LibraryLook; filter?: LibraryFilter; query?: string; pick?: string; loading?: boolean }) {
  const [is, setLook] = useState(look);
  const [kind, setKind] = useState(filter);
  const [words, setWords] = useState(query);
  const [at, setAt] = useState(items.find((i) => i.name === pick));
  return <div className="story-library"><Library items={items} loading={loading} more={false} onMore={nothing} query={words} onQuery={setWords} filter={kind} onFilter={setKind} look={is} onLook={setLook} preview={previewOf} {...(at === undefined ? {} : { selected: at, shown: shownOf(at) })} onSelect={setAt} onOpen={nothing} onSession={nothing} now={NOW} /></div>;
}

export const libraryStories: Story[] = [
  { id: "panel/library-grid", title: "The library", notes: "What every session made, newest first: a small preview, its name, the session and when. One on an environment that is off says so.", width: 1180, height: 820, render: () => <Demo /> },
  { id: "panel/library-list", title: "The library as a list", width: 1180, height: 560, render: () => <Demo look="list" /> },
  { id: "panel/library-picked", title: "A document picked", notes: "It shows beside the list, with the way to its session first, then the ways to open it.", width: 1180, height: 720, render: () => <Demo pick="garden-plan.md" /> },
  { id: "panel/library-picked-picture", title: "A picture picked", width: 1180, height: 720, render: () => <Demo pick="beds-from-above.png" /> },
  { id: "panel/library-picked-off", title: "One that is on an environment that is off", notes: "No way to open it: only to its session.", width: 1180, height: 520, render: () => <Demo look="list" pick="timelapse.mp4" /> },
  { id: "panel/library-picked-other", title: "A kind that isn't shown here", width: 1180, height: 520, render: () => <Demo look="list" pick="harvest-talk.pptx" /> },
  { id: "panel/library-empty", title: "Nothing made yet", width: 1180, height: 420, render: () => <Demo items={[]} /> },
  { id: "panel/library-no-match", title: "Nothing matches", width: 1180, height: 420, render: () => <Demo items={[]} query="tulips" filter="video" /> },
  { id: "panel/library-narrow", title: "In a narrow window", width: 620, height: 720, render: () => <Demo /> },
];
