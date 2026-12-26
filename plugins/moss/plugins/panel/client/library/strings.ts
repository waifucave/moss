import type { LibraryFilter, LibraryFrom, LibraryKind, LibrarySort } from "./types";

const FROM: Record<LibraryFrom, string> = { all: "All", sessions: "From agents", own: "Yours", "by.bots": "From your bots", "by.sessions": "From sessions", "by.person": "Yours" };
const SORTS: Record<LibrarySort, string> = { newest: "Newest first", oldest: "Oldest first", name: "By name" };
const FILTERS: Record<LibraryFilter, string> = { all: "All types", page: "Pages", document: "Documents", sheet: "Sheets", slides: "Slides", picture: "Pictures", video: "Videos", other: "Other" };
const KINDS: Record<LibraryKind, string> = { page: "Page", document: "Document", sheet: "Sheet", slides: "Slides", picture: "Picture", video: "Video", sound: "Sound", file: "File" };

export const L = {
  title: "Library",
  search: "Search",
  from: FROM,
  whose: "Whose",
  bots: "All bots",
  sort: "Sort",
  sorts: SORTS,
  filters: "Type",
  filter: FILTERS,
  kind: KINDS,
  look: "Layout",
  grid: "Grid",
  list: "List",
  files: "Files",
  none: "What your agents make shows here.",
  noneMade: "What this session makes shows here.",
  noMatch: "Nothing matches.",
  loading: "Loading",
  more: "Show more",
  off: (computer: string) => `${computer} is off`,
  untitled: "Untitled session",
  untitledChat: "New chat",
  close: "Close",
  open: "Open",
  openPage: "Open in browser",
  source: "Source",
  partsAway: "Parts of this page come from the internet and show only in the browser.",
  reveal: "Show in folder",
  session: "Go to session",
  chat: "Go to chat",
  create: "New",
  makeNew: "Make something new",
  plugins: "Add plugins",
  yours: "Yours",
  yourHome: (folder: string) => `In your home, ${folder}`,
  start: "Start a session with it",
  name: "Name",
  notSaved: "Not saved yet",
  untitledFile: (title: string) => `Untitled ${title.toLowerCase().replace(/s$/, "")}`,
  unsaved: (name: string) => `${name} has changes that aren't saved.`,
  stay: "Keep editing",
  save: "Save",
  nameIt: "Its name",
  leave: "Leave without saving",
  byYou: "Sent by you",
  noConversation: "Conversation deleted",
  remove: "Delete",
  keep: "Keep it",
  removeAsk: (name: string, on: string) => `Delete ${name} from the library on ${on}? Its messages can't open it any more.`,
  removeFailed: "It wasn't deleted. Try again.",
  space: (bytes: number, on: string) => `${sizeOf(bytes)} kept on ${on}`,
  offLong: (name: string, computer: string) => `${name} is on ${computer}, which can't be reached now.`,
  noView: "Files of this kind aren't shown here.",
  noPage: "This page can't be shown here. Open it in the browser, or look at its source.",
  cut: "Only the beginning is shown.",
  failed: "It couldn't be read.",
};

/** "just now", "5 min ago", "3 h ago", "4 d ago", then a date. */
export function when(at: number, now: number): string {
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 24 * 60) return `${Math.floor(min / 60)} h ago`;
  if (min < 7 * 24 * 60) return `${Math.floor(min / (24 * 60))} d ago`;
  const year = new Date(at).getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", ...(year ? {} : { year: "numeric" }) }).format(at);
}

export function sizeOf(bytes: number): string {
  if (bytes < 1_000) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let n = bytes / 1_000, u = 0;
  while (n >= 999.5 && u < units.length - 1) { n /= 1_000; u++; }
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[u]}`;
}
