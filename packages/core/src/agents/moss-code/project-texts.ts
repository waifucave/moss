// What MOSS's coding agent is told of the person and of each project, and what it noted of it, as Settings and MOSS's tools show and
// change them: the person's own instructions, each project's instruction file (the one that counts, `instruction-files.ts`) and the
// notes in its memory folder. The projects are the folders of the coding sessions on this environment; nothing else is reached.
import { chmod, mkdir, open, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { CODING_METHODS, CODING_TEXT_MAX, type CodingProject, type CodingTextOf } from "@waifucave/moss-protocol";
import { inUseSaid, whileHeld } from "../../files-pieced/held";
import { ContractError } from "../../contracts/common";
import { handler, requireUser, type MethodHandler } from "../../rpc/handler";
import { projectRootsOffLoop } from "../../runtime-sdk/project-keys";
import { gitRootFor } from "../../runtime-sdk/run-home-input";
import { instructionsIn, ownInstructionsPath } from "./instruction-files";

export interface ProjectTextsOptions {
  /** The MOSS home. */
  home: string;
  /** The folders of the coding sessions here, the newest first. */
  roots(): Promise<readonly string[]>;
  /** A project's memory folder, whether memory is on or not. */
  memoryFolder(root: string): string;
  changed?(): void;
}

interface Project extends CodingProject { folder: string; memory: string }
const PROJECTS_MAX = 100;
const NOTES_MAX = 200;
const NOTE = /^[^/\\\0]{1,200}\.md$/i;

async function textOf(path: string): Promise<string | undefined> {
  const file = await open(path, "r").catch(() => undefined);
  if (file === undefined) return undefined;
  try {
    const st = await file.stat();
    if (!st.isFile()) return undefined;
    if (st.size > CODING_TEXT_MAX) throw new ContractError("refused", `${basename(path)} is too long to change here. Open the file itself.`);
    return await file.readFile("utf8");
  } finally { await file.close(); }
}

/** Written whole or not at all; a link at the place is followed to the file it names, as an editor does. A file that is there keeps its
 *  mode; `first` is a new one's, less what the system takes off every new file. */
async function write(path: string, text: string, first: number): Promise<void> {
  const real = await realpath(path).catch(() => path);
  await mkdir(dirname(real), { recursive: true });
  const kept = await stat(real).then((st) => st.mode & 0o777, () => undefined);
  const next = `${real}.${randomUUID()}.tmp`;
  try {
    await writeFile(next, text, { mode: kept ?? first });
    if (kept !== undefined) await chmod(next, kept);
    await whileHeld(real, () => rename(next, real), { doing: "project text: replacing", from: next });
  } catch (err) {
    await rm(next, { force: true });
    throw inUseSaid(err, basename(real), "this environment");
  }
}

export class ProjectTexts {
  constructor(private readonly o: ProjectTextsOptions) {}

  async #projects(): Promise<Project[]> {
    const out = new Map<string, Project>();
    for (const root of await this.o.roots()) {
      if (out.size === PROJECTS_MAX) break;
      if (out.has(root)) continue;
      // One nobody could say the project of just now is left out of the list, never asked for on the engine's own thread.
      if (!await projectRootsOffLoop(root).then(() => true, () => false)) continue;
      const folder = gitRootFor(root) ?? root;
      if (out.has(folder)) continue;
      const file = await instructionsIn(folder);
      const memory = this.o.memoryFolder(root);
      const notes = (await readdir(memory).catch(() => [] as string[])).filter((n) => NOTE.test(n)).sort((a, b) => Number(b === "MEMORY.md") - Number(a === "MEMORY.md") || a.localeCompare(b));
      out.set(folder, { project: folder, name: basename(folder) || folder, ...(file === undefined ? {} : { file }), notes: notes.slice(0, NOTES_MAX), folder, memory });
    }
    return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  async list(): Promise<CodingProject[]> {
    return (await this.#projects()).map(({ folder: _f, memory: _m, ...p }) => p);
  }

  async #pathOf(of: CodingTextOf): Promise<string> {
    if (of.project === undefined) return ownInstructionsPath(this.o.home);
    const p = (await this.#projects()).find((x) => x.project === of.project);
    if (p === undefined) throw new ContractError("not_found", "No coding session here works in that project any more.");
    if (of.note === undefined) return join(p.folder, p.file ?? "MOSS.md");
    if (!NOTE.test(of.note)) throw new ContractError("invalid", "That isn't one of its notes.");
    return join(p.memory, of.note);
  }

  async read(of: CodingTextOf): Promise<string> {
    return await textOf(await this.#pathOf(of)) ?? "";
  }

  /** `null` takes a note away; empty instructions leave an empty file. */
  async set(of: CodingTextOf, text: string | null): Promise<void> {
    const path = await this.#pathOf(of);
    if (text === null) {
      if (of.note === undefined) throw new ContractError("invalid", "Only a note can be removed.");
      await rm(path, { force: true });
    } else if (of.note !== undefined && await textOf(path) === undefined) throw new ContractError("not_found", "That note is gone.");
    // A project's own file is a file of its repository like any other; what is in the MOSS home is the person's alone.
    else await write(path, text, of.project !== undefined && of.note === undefined ? 0o666 : 0o600);
    this.o.changed?.();
  }
}

/** Settings' own door, from the person's window or phone. */
export function projectTextMethods(texts: ProjectTexts): Record<string, MethodHandler> {
  const M = CODING_METHODS;
  return {
    [M.projects.name]: handler(M.projects, async (_p, ctx) => {
      requireUser(ctx, "read these");
      return { projects: await texts.list() };
    }),
    [M.text.name]: handler(M.text, async (of, ctx) => {
      requireUser(ctx, "read this");
      return { text: await texts.read(of) };
    }),
    [M.setText.name]: handler(M.setText, async ({ text, ...of }, ctx) => {
      requireUser(ctx, "change this");
      await texts.set(of, text);
      return { ok: true as const };
    }),
  };
}
