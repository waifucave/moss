// A write root on Windows never holds a credential name (lane PW, the fully automatic level): the folders that can hold
// one are written out by their entries, down to the name, and the name is never a root.
import { describe, expect, test } from "bun:test";
import { win32 } from "node:path";
import { credentialPlaces, withoutCredentialHolders } from "../../src/fence/win-credential-roots";
import { windowsRoots } from "../../src/fence/win-fenced";

const HOME = "C:\\Users\\me";
type Kind = "folder" | "file" | "link" | "other";
/** A fake tree: folded path to its entries. */
function tree(entries: Record<string, Record<string, Kind>>) {
  const map = new Map(Object.entries(entries).map(([k, v]) => [k.toLowerCase(), v]));
  return (dir: string) => { const e = map.get(dir.toLowerCase()); return e === undefined ? undefined : Object.entries(e).map(([name, kind]) => ({ name, kind })); };
}
const places = credentialPlaces(HOME);
const j = (...p: string[]) => win32.join(HOME, ...p);

describe("withoutCredentialHolders", () => {
  test("the credential places include every CREDENTIAL_FILES name under the home", () => {
    for (const rel of [".cargo\\credentials", ".cargo\\credentials.toml", ".docker\\config.json", ".config\\gh", ".config\\git\\credentials", ".npmrc", ".netrc", ".local\\share\\uv\\credentials", ".bun\\install\\credentials", ".ssh", ".aws"]) {
      expect(places.map((p) => p.toLowerCase())).toContain(j(rel).toLowerCase());
    }
  });

  test("~\\.cargo as a root: written out by its entries, the credential names never roots (existing or not)", () => {
    const list = tree({ [j(".cargo")]: { registry: "folder", bin: "folder", "config.toml": "file", credentials: "file", "credentials.toml": "file" } });
    expect(withoutCredentialHolders([j(".cargo")], places, { list })).toEqual([j(".cargo", "registry"), j(".cargo", "bin"), j(".cargo", "config.toml")]);
    // An empty .cargo: no root at all (a credentials file made later is under no root).
    expect(withoutCredentialHolders([j(".cargo")], places, { list: tree({ [j(".cargo")]: {} }) })).toEqual([]);
  });

  test("deeper holders (.config\\git\\credentials, .local\\share\\uv\\credentials) are written out level by level; links are never roots", () => {
    const list = tree({
      [j(".config")]: { git: "folder", gh: "folder", nvim: "folder", "settings.json": "file", lnk: "link" },
      [j(".config", "git")]: { config: "file", credentials: "file", ignore: "file" },
      [j(".local")]: { share: "folder", state: "folder" },
      [j(".local", "share")]: { uv: "folder", fonts: "folder" },
      [j(".local", "share", "uv")]: { python: "folder", credentials: "folder" },
    });
    expect(withoutCredentialHolders([j(".config"), j(".local")], places, { list }).sort()).toEqual([
      j(".config", "git", "config"), j(".config", "git", "ignore"), j(".config", "nvim"), j(".config", "settings.json"),
      j(".local", "share", "fonts"), j(".local", "share", "uv", "python"), j(".local", "state"),
    ].sort());
  });

  test("a root at or inside a credential name is dropped; one that holds none is kept untouched (never listed)", () => {
    const list = () => { throw new Error("listed"); };
    expect(withoutCredentialHolders([j(".npmrc"), j(".ssh"), j(".aws", "x"), j("Documents"), "D:\\work"], places, { list })).toEqual([j("Documents"), "D:\\work"]);
  });

  test("a holder that can't be read is no root (fails closed)", () => {
    expect(withoutCredentialHolders([j(".docker")], places, { list: () => undefined })).toEqual([]);
  });

  test("windowsRoots applies it: the fully automatic level's home entries never hold a credential name", () => {
    const list = tree({ [j(".cargo")]: { registry: "folder", credentials: "file" }, [j(".docker")]: {} });
    const o = { home: HOME, temp: j("AppData", "Local", "Temp"), sessionTemp: j("AppData", "Local", "Temp", "moss-s"), homeFolders: () => [], list };
    expect(windowsRoots([j(".cargo"), j(".docker"), j("Projects"), j(".npmrc")], o)).toEqual([j(".cargo", "registry"), j("Projects")]);
  });
});
