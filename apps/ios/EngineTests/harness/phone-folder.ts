// The MOSS folder of the phone that is connected, as this engine reaches it: through its folder tree, `home/<Phone>/…`, over the real link.
// Both apps' engine tests use it (the iPhone's harness here, Android's in apps/android/engine/e2e). The calls are the engine's own, so no level
// or card is asked (packages/core/test/tree/phone-files.test.ts holds those).
interface Tree {
  read(path: string, o: unknown): Promise<{ text?: string }>;
  write(path: string, data: unknown, o: unknown): Promise<void>;
  list(path: string, o: unknown): Promise<{ path: string }[]>;
}
type Phones = () => readonly { name: string; online: boolean }[];
const CORE = { as: { kind: "core" } };

export class PhoneFolderHarness {
  #tree?: Tree;
  #phones?: Phones;
  /** From what a bot's drivers are given (`DaemonBotsInput.drivers`), at each start of the engine. */
  use(parts: { node?: { tree: unknown } | undefined; phones?: unknown }): void {
    this.#tree = parts.node?.tree as Tree;
    this.#phones = parts.phones as Phones;
  }
  async #at(path: string): Promise<string> {
    for (const end = Date.now() + 60_000; ; await Bun.sleep(100)) {
      const phone = this.#phones?.().find((p) => p.online);
      if (phone !== undefined) return `home/${phone.name}${path === "" ? "" : `/${path}`}`;
      if (Date.now() > end) throw new Error("no phone with a MOSS folder is connected");
    }
  }
  async write(path: string, text: string): Promise<true> { await this.#tree!.write(await this.#at(path), { encoding: "utf8", text }, CORE); return true; }
  async read(path: string): Promise<string> { return (await this.#tree!.read(await this.#at(path), { ...CORE, encoding: "utf8" })).text ?? ""; }
  async names(): Promise<string[]> { return (await this.#tree!.list(await this.#at(""), CORE)).map((e) => e.path.split("/").at(-1)!).sort(); }
}
