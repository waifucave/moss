// The same grant routes used by MOSS Code, with a temporary picked folder.
// The existing plugin-app unit also opens and saves through the editor frame.
import { createHash } from "node:crypto";
import { expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { filesApiRoutes } from "../../packages/core/src/computers/api";
import { MossFence } from "../../packages/core/src/fence/fence";
import { grantFiles, PluginGrants } from "../../packages/core/src/fence/plugin-grants";
import type { CoreTree } from "../../packages/core/src/tree/tree";
import type { PickedFiles } from "../../plugins/mochi-maker/host/project-channel";
import { MossDesktop, type FilesLike } from "../../plugins/mochi-maker/client/editor-files";
import { start, stop } from "../../plugins/mochi-maker/host";
import { channelFor } from "../../plugins/mochi-maker/test/fakes";

test("Mochi Maker opens and saves a changed project through the engine's picked-folder routes", async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "mochi-route-")));
  const folder = join(home, "絵.mochi"), mossHome = join(home, ".moss"), pluginId = "mochi-maker";
  const token = "grant:11111111-1111-4111-8111-111111111111";
  try {
    await mkdir(join(mossHome, "plugins-state"), { recursive: true });
    await mkdir(join(folder, "meshes"), { recursive: true });
    await writeFile(join(folder, "mochi-project.json"), "{}");
    await writeFile(join(folder, "meshes/a.json"), '{"kind":"artMesh","uid":"a"}');
    await writeFile(join(folder, "meshes/notes.json"), "{}");
    await writeFile(join(folder, "notes.txt"), "mine");
    // Worked out once: nothing in this home changes what is fenced, and building it anew at each of some 260 looks was half of this row's time.
    let fenced: ReturnType<MossFence["fencedSet"]> | undefined;
    const grants = new PluginGrants({ userHome: home, mossHome, installed: id => id === pluginId,
      fenced: () => (fenced ??= new MossFence({ home, mossHome }).fencedSet()) });
    const picked = grantFiles(grants);
    const routes = filesApiRoutes({} as CoreTree, () => picked);
    delete routes["files.path"]; // No direct host access to the folder.
    const files = Object.fromEntries(Object.entries(routes).map(([name, route]) =>
      [name.slice("files.".length), (...args: unknown[]) => route(args, { pluginId } as never)])) as unknown as FilesLike & PickedFiles;
    files.pickFolder = async (options) => {
      const access = options?.forWriting ? "write" : "read";
      grants.add({ pluginId, token, path: folder, kind: "folder", access });
      await grants.kept();
      return { grants: [{ name: "絵", kind: "folder", token, access }] };
    };
    const hub = { callSession: "editor", panels: [], sent: [], dataFolder: join(mossHome, "data"), listeners: new Set() };
    start({ ui: { send() {} }, storage: { dataFolder: hub.dataFolder }, files });
    const questions: string[] = [];
    let accept = false;
    const link = channelFor(hub), desktop = new MossDesktop({ files, channel: link.channel, press: async (ask, go) => {
      if (ask.careful) {
        questions.push(ask.button);
        if (!accept) return undefined;
      }
      return go();
    } });
    const opened = await desktop.openProject();
    expect(opened?.dir).toBe("絵");
    await expect(files.remove(token + "/meshes/a.json")).rejects.toThrow("picked file");
    await desktop.saveProject("絵", "絵", [["mochi-project.json", new TextEncoder().encode('{"v":2}')]], "k");
    expect(await readFile(join(folder, "mochi-project.json"), "utf8")).toBe('{"v":2}');
    expect(await readFile(join(folder, "notes.txt"), "utf8")).toBe("mine");
    expect(await readdir(join(folder, "meshes"))).toEqual(["notes.json"]);
    expect(await readFile(join(folder, "meshes/notes.json"), "utf8")).toBe("{}");
    expect((await readdir(folder)).filter(f => f.startsWith(".mochi-"))).toEqual([]);
    const sha = (s: string) => createHash("sha256").update(s).digest("hex");
    const picture = "assets/sha256-" + "a".repeat(64) + ".png";
    const marker = join(folder, ".mochi-save.json");
    const andNewPicture = JSON.stringify({ version: 1, files: [
      { path: "mochi-project.json", text: '{"v":3}', oldHash: sha('{"v":2}'), newHash: sha('{"v":3}') },
    ], unchanged: { "meshes/notes.json": sha("{}"), [picture]: "a".repeat(64) } });
    await writeFile(marker, andNewPicture);
    await expect(desktop.openRecent("絵")).rejects.toThrow(picture);
    expect(questions).toEqual(["Open the last saved version"]);
    expect(await readFile(marker, "utf8")).toBe(andNewPicture);
    // One replacement has already landed. No old version can be offered.
    await writeFile(join(folder, "mochi-project.json"), '{"v":3}');
    accept = true;
    await expect(desktop.openRecent("絵")).rejects.toThrow(picture);
    expect(questions).toHaveLength(1);
    expect(await readFile(marker, "utf8")).toBe(andNewPicture);
    await writeFile(join(folder, "mochi-project.json"), '{"v":2}');
    const previous = await desktop.openRecent("絵");
    expect(questions).toHaveLength(2);
    expect(new TextDecoder().decode(new Map(previous.files).get("mochi-project.json"))).toBe('{"v":2}');
    const backups = (await readdir(folder)).filter(f => f.endsWith(".ignored"));
    expect(backups).toHaveLength(1);
    expect(await readFile(join(folder, backups[0]!), "utf8")).toBe(andNewPicture);
    await desktop.saveProject("絵", "絵", [["mochi-project.json", new TextEncoder().encode('{"v":4}')]], "k");
    expect(await readFile(join(folder, backups[0]!), "utf8")).toBe(andNewPicture);
    expect(await readFile(join(folder, "notes.txt"), "utf8")).toBe("mine");
    // A file the person marked read-only is left as it is, and they hear which and where, in words.
    await chmod(join(folder, "mochi-project.json"), 0o444);
    await expect(desktop.saveProject("絵", "絵", [["mochi-project.json", new TextEncoder().encode('{"v":5}')]], "k")).rejects.toThrow("mochi-project.json is read-only on this environment");
    expect(await readFile(join(folder, "mochi-project.json"), "utf8")).toBe('{"v":4}');
    await chmod(join(folder, "mochi-project.json"), 0o644);
    link.close();
  } finally { await stop(); await rm(home, { recursive: true, force: true }); }
});
