// A file of the person's own edited in a Craft editor outside a session (the `file.edit` spot: the library's New, and a file made
// there). It is the panel's editor as it is, but for where a save goes: a new document's first save asks the part that shows it for
// a place (a free name in the person's folder) instead of opening a picker, and is that file from then on.

/** writeLarge asks for the first chunk after writeBegin has captured the target revision.
 * Check the open document inside that interval, so even a save completed just before begin is noticed. */
export async function* checkedBytes(bytes: Uint8Array, check: () => Promise<void>): AsyncIterable<Uint8Array> {
  await check();
  yield bytes;
}

export interface EditProps {
  /** Another one: another document. */
  id: string;
  extension: string;
  /** The file's tree path; none for a new one. */
  path?: string;
  /** What `onPlace` was answered: no `path`, not saved. */
  place?: { ask: number; path?: string; name?: string };
  /** The person puts the file away with its changes: the editor lets its copy of them go (plugins/office/client/kept.ts) and says it holds nothing any more. */
  closing?: boolean;
  /** Another number: the person pressed Save outside the editor. */
  save?: number;
  onPlace?: (id: string, ask: number, extension: string) => void;
  /** `saved`: the `save` that is through; `dirty` then says whether it was saved. `kept`: the changes have their copy, or one that is behind them for longer (plugins/office/client/kept.ts). */
  onState?: (id: string, state: { dirty: boolean; saved?: number; kept?: boolean | "older" }) => void;
  /** The person gave the file another name in the editor: it lies at `path` now, and is the same document still. */
  onRenamed?: (id: string, path: string) => void;
  /** A completed open or save. Lets the host distinguish its own writes from changes on disk. */
  onFile?: (path: string, version?: string) => void;
}

/** `path`: where the file lies, as the page said it. A file from the picker has none. */
type Grant = { token: string; path: string; name: string; kind: "file"; access: "write" };
type Picked = { grants: Grant[] } | { cancelled: true };
interface PickOptions { suggestedName?: string; filters?: { extensions: string[] }[] }

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const grantOf = (path: string, name = nameOf(path)): Grant => ({ token: path, path, name, kind: "file", access: "write" });
const extOf = (name: string) => (name.lastIndexOf(".") <= 0 ? "" : name.slice(name.lastIndexOf(".") + 1).toLowerCase());

export class EditPlace {
  #ask = Date.now();
  #waits?: (to: Picked) => void;
  #file?: Grant;
  /** It was written there: from then on Save as… is a picker's again. */
  #written = false;

  /** `overwrites`: the editor saves such a file only through its Save as, which then goes to the same file again. */
  constructor(private readonly props: () => EditProps, private readonly overwrites: (extension: string) => boolean) {
    const path = props().path ?? props().place?.path;
    if (path !== undefined) this.#file = grantOf(path);
    this.#written = path !== undefined;
  }

  /** The document holds nothing unsaved. */
  saved(): void { if (this.#file !== undefined) this.#written = true; }

  /** The file has another name: saves go there from now on. The page goes along; the document stays open as it is. */
  renamed(path: string): void {
    this.#file = grantOf(path);
    this.props().onRenamed?.(this.props().id, path);
  }

  /** Its file isn't there any more: the document is a new one again, and its next save asks the page for a place. */
  lost(): void { this.#file = undefined; this.#written = false; }

  file(path: string, version?: string): void { this.props().onFile?.(path, version); }

  /** The page's answer. */
  given(place: EditProps["place"]): void {
    if (place === undefined || place.ask !== this.#ask || this.#waits === undefined) return;
    const done = this.#waits;
    this.#waits = undefined;
    if (place.path === undefined) return done({ cancelled: true });
    this.#file = grantOf(place.path, place.name);
    done({ grants: [this.#file] });
  }

  end(): void { this.#waits?.({ cancelled: true }); this.#waits = undefined; }

  /** The plugin's API with this in place of its save picker, but for a Save as… of a file that has its place. */
  api<T extends object>(api: T): T {
    const files = (api as { files?: { pickSave?(o: PickOptions): Promise<Picked> } }).files;
    if (files === undefined) return api;
    const pickSave = (o: PickOptions = {}): Promise<Picked> => {
      const ext = extOf(o.suggestedName ?? "") || (o.filters?.[0]?.extensions[0] ?? this.props().extension);
      if (this.#file !== undefined) return extOf(this.#file.name) === ext && (!this.#written || this.overwrites(ext)) ? Promise.resolve({ grants: [this.#file] }) : files.pickSave!(o);
      this.#waits?.({ cancelled: true });
      return new Promise((resolve) => { this.#waits = resolve; this.props().onPlace?.(this.props().id, ++this.#ask, ext); });
    };
    return Object.create(api, { files: { value: Object.create(files, { pickSave: { value: pickSave } }) } }) as T;
  }
}
