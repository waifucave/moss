// A bot's character for both phones' harnesses (Android's is apps/android/engine/e2e/engine.ts): the page MOSS has for a phone, built from
// source, and the repository's own figure, served by the engine's own calls (`bot.figure`, `bot.figureRead`). The plugin's own handler says which
// character a bot has; only its settings are this harness's.
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "../../../.."), moss = join(repo, "plugins/moss/plugins");
const { buildPluginModule } = await import(join(repo, "packages/core/src/registry/build")) as typeof import("../../../../packages/core/src/registry/build");
const { phoneFigure } = await import(join(moss, "character/server/index")) as typeof import("../../../../plugins/moss/plugins/character/server/index");

const AVATAR = "moss/character", PACK = "moss/alpha-figure", PACKS = "moss.character.packs";
type Manifest = { name: string; contributes: Record<string, unknown> };

export class CharacterHarness {
  /** By bot: the entry of the repository's pack it has. */
  readonly #has = new Map<string, string>();
  /** For `FakePluginRegistry`: the two plugins, as an installed MOSS holds them. */
  plugins: unknown[] = [];
  #packs: { id: string }[] = [];

  async build(root: string): Promise<void> {
    const pack = join(root, "alpha-figure");
    mkdirSync(join(root, "phone"), { recursive: true });
    const page = await buildPluginModule({ entry: join(repo, "plugins/moss/phone/page.tsx"), outFile: join(root, "phone/page.js"), side: "page" });
    writeFileSync(join(root, "phone/page.js"), page.source);
    cpSync(join(moss, "alpha-figure"), pack, { recursive: true });
    const parent = await Bun.file(join(repo, "plugins/moss/moss.json")).json() as Manifest, its = await Bun.file(join(moss, "character/moss.json")).json() as Manifest, packed = await Bun.file(join(pack, "moss.json")).json() as Manifest;
    const [figure] = parent.contributes.figures as Record<string, unknown>[];
    const point = (its.contributes.ui as { declares?: Record<string, unknown> }[]).map((u) => u.declares?.[PACKS]).find((d) => d !== undefined);
    this.#packs = packed.contributes[PACKS] as { id: string }[];
    this.plugins = [
      { id: "moss", source: "bundled", folder: root, manifest: { manifest: 1, name: "MOSS", contributes: { figures: [{ ...figure, page: "phone/page.js" }] } } },
      // (The point of packs alone: its windows and tools are the computer's.)
      { id: AVATAR, source: "bundled", folder: join(moss, "character"), manifest: { manifest: 1, name: its.name, host: { entry: "server/index.ts", runtime: "bun", declares: { [PACKS]: point } } } },
      { id: PACK, source: "bundled", folder: pack, manifest: packed },
    ];
  }

  /** `figure`: an entry of the repository's pack (`alpha`, `alpha-vrm`), or none. */
  give(bot: string, figure: string | undefined): void { if (figure === undefined) this.#has.delete(bot); else this.#has.set(bot, `pack:${PACK}#${figure}`); }

  /** The one handler the engine asks here. */
  readonly host = {
    invoke: async (r: { pluginId: string; handler: string; args?: unknown }): Promise<unknown> => {
      if (r.pluginId !== AVATAR || r.handler !== "phoneFigure") throw new Error("no such handler in this harness");
      const settings = { get: async (key: string, of?: { bot?: string }) => (key === "botFigure" ? this.#has.get(of?.bot ?? "") : undefined) };
      const points = { entries: async (point: string) => (point === PACKS ? this.#packs.map((value) => ({ pluginId: PACK, entryId: value.id, value })) : []) };
      return phoneFigure(r.args, { api: { settings, points } } as never);
    },
  };
}
