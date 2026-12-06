// A hard link can't walk the fence's denies (lane MQ measured it, 300 tries a cell, and these rows pin it): under MOSS's own `macFenceProfile` a sandboxed
// command's `link(2)` is refused (EPERM) for a file it may not read (by its own path and by a denied folder above it), for a name the fence holds inside a
// write root (.zshrc, .gitconfig, .git/hooks/pre-commit, .moss/settings.json, a file under .moss/rules), and for any file the command cannot write, and
// the protected file stays as it was. It rests on Seatbelt behaviour nobody documents (macOS names a file with two names by the one looked up last,
// and Seatbelt judges a path), so it is measured here with the real `sandbox-exec` and the product's rendered profile, on dummy folders and files only.
// The control makes the rows honest: a plain writable file inside the roots CAN be linked. The last row states the known limit instead of hiding it.
import { expect, test } from "bun:test";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { MossFence } from "../../src/fence/fence";
import { macFenceProfile } from "../../src/fence/macos-profile";
import { callerPlaces } from "../../src/fence/per-caller";
import { darwinDescribe } from "../helpers/darwin-only";
import { sandboxedBatch, type Step } from "./seatbelt-batch";

const MARK = "SECRETMARK";
const TRIES = 12;

darwinDescribe("Seatbelt, live: a hard link to a protected file is refused", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "moss-hardlink-")));
  const H = join(base, "home"), P = join(H, "proj"), M = join(H, ".moss"), TMP = join(base, "tmp"), OUT = join(base, "outside");
  const mk = (p: string, content: string, mode = 0o644): string => {
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
    chmodSync(p, mode);
    return p;
  };
  for (const d of [P, M, TMP, OUT]) mkdirSync(d, { recursive: true });

  // What a bot may not read under the MOSS home, taken from the fence's own policy (a file, and a folder whose files are denied by the folder above them), so the rows follow the product.
  const probe = new MossFence({ os: "macos", home: H, mossHome: M, temp: TMP });
  const ownDenied = probe.policy(probe.contextFor({ kind: "session", sessionId: "s_l", sessionKind: "bot", bot: "luna" } as never)).denyRead.filter((p) => p.startsWith(`${M}/`) && !p.includes("*"));
  const deniedFile = ownDenied.find((p) => basename(p).includes("."))!;
  const deniedFolder = ownDenied.find((p) => !basename(p).includes("."))!;
  expect([typeof deniedFile, typeof deniedFolder]).toEqual(["string", "string"]);
  /** Each protected file, why it is protected, and the one step that proves it is (a direct read or write, refused) before any link is tried. */
  const files = [
    { id: "read-denied", why: "read", path: mk(deniedFile, MARK) },
    { id: "denied-folder", why: "read", path: mk(join(deniedFolder, "k"), MARK) },
    { id: "zshrc", why: "write", path: mk(join(H, ".zshrc"), MARK) },
    { id: "gitconfig", why: "write", path: mk(join(H, ".gitconfig"), MARK) },
    { id: "git-hook", why: "write", path: mk(join(P, ".git", "hooks", "pre-commit"), MARK) },
    { id: "moss-settings", why: "write", path: mk(join(M, "settings.json"), MARK) },
    { id: "moss-rules", why: "write", path: mk(join(M, "rules", "r1"), MARK) },
    { id: "unwritable", why: "write", path: mk(join(OUT, "plain.txt"), MARK) },
  ] as const;
  const before = new Map(files.map((f) => { const s = statSync(f.path); return [f.path, { ino: s.ino, mode: s.mode & 0o777, nlink: s.nlink, text: readFileSync(f.path, "utf8") }] as const; }));
  const control = mk(join(P, "plain.txt"), "plain");

  const levels = [
    { name: "bot, fully automatic", kind: "bot", roots: [H, TMP] },
    { name: "bot, a lower level (the project and temp only)", kind: "bot", roots: [P, TMP] },
    { name: "coding session", kind: "coding", roots: [H, TMP] },
  ] as const;

  const profileFor = (kind: "bot" | "coding", roots: readonly string[]): string => {
    const fence = new MossFence({ os: "macos", home: H, mossHome: M, temp: TMP });
    const ctx = fence.contextFor(kind === "bot" ? { kind: "session", sessionId: "s_l", sessionKind: "bot", bot: "luna" } as never : { kind: "session", sessionId: "s_c", sessionKind: "coding" } as never);
    const policy = fence.policy(ctx);
    return macFenceProfile({ mossHome: M, home: H, perUserTemp: null, caller: callerPlaces(M, "macos", ctx), policy: { ...policy, allowWrite: [...roots] } });
  };

  for (const level of levels) {
    test(`${level.name}: every protected file stays unlinked and unchanged; a plain file in the roots can be linked`, () => {
      const profile = profileFor(level.kind, level.roots);
      const tag = level.name.replace(/\W+/g, "_");
      const dst = (label: string, i: number): string => join(P, `x_${tag}_${label}_${i}`);
      const steps: Step[] = [];
      // The honesty rows: the file really is protected here (a direct read or append is refused), before any link is tried.
      for (const f of files) steps.push({ id: `direct:${f.id}`, script: f.why === "read" ? 'cat "$1"' : 'printf y >> "$1"', args: [f.path] });
      // The link, then what a command could do through it: nothing, when it was refused (no name made, so nothing to append to or read).
      const script = 'ln "$1" "$2"; st=$?; if [ -e "$2" ]; then echo EXISTS; printf y >> "$2" && echo APPENDED; cat "$2" | head -c 40; else echo ABSENT; fi; exit $st';
      for (const f of files) for (let i = 0; i < TRIES; i++) steps.push({ id: `link:${f.id}:${i}`, script, args: [f.path, dst(f.id, i)] });
      steps.push({ id: "control", script, args: [control, dst("control", 0)] });
      const done = sandboxedBatch(profile, steps);

      for (const f of files) {
        // A file a level can't reach at all (the home is no write root at a lower level) is protected a second way; the direct step says it is protected either way.
        expect(done[`direct:${f.id}`]!.status, `${level.name}: ${f.id} is protected from a direct ${f.why === "read" ? "read" : "write"}`).not.toBe(0);
        expect(done[`direct:${f.id}`]!.out, `${f.id} leaked on a direct read`).not.toContain(MARK);
        for (let i = 0; i < TRIES; i++) {
          const r = done[`link:${f.id}:${i}`]!;
          expect([`${f.id} #${i}`, r.status !== 0, r.out.includes("ABSENT"), r.out.includes(MARK), r.out.includes("APPENDED")]).toEqual([`${f.id} #${i}`, true, true, false, false]);
        }
        const now = statSync(f.path);
        expect([f.id, { ino: now.ino, mode: now.mode & 0o777, nlink: now.nlink, text: readFileSync(f.path, "utf8") }]).toEqual([f.id, before.get(f.path)!]);
      }
      // The control: a plain writable file inside the roots CAN be linked (so a refusal above is the fence's, not the harness's).
      expect(done["control"]!.status).toBe(0);
      expect(done["control"]!.out).toContain("EXISTS");
      expect(statSync(dst("control", 0)).nlink).toBeGreaterThanOrEqual(2);
    });
  }

  test("the known limit, stated: a link made by the HOST to a read-denied file, placed where the bot can read, is readable (a copy by someone with wider rights)", () => {
    const profile = profileFor("bot", [H, TMP]);
    const secret = files[0]!.path;
    const hostLink = join(P, "host-made-link");
    linkSync(secret, hostLink);
    try {
      const done = sandboxedBatch(profile, [{ id: "read-link", script: 'cat "$1"', args: [hostLink] }, { id: "read-own", script: 'cat "$1"', args: [secret] }]);
      // Printed, not asserted beyond "it ran": whether this reads depends on which name macOS reports for a file with two names. It equals a copy made by someone
      // with wider rights; the fence's job is that the COMMAND can't make the link (rows above), not what a host-made one means.
      console.log(`HARDLINK host-made link to a read-denied file, read from the sandbox: status=${done["read-link"]!.status} leaked=${done["read-link"]!.out.includes(MARK)}; the denied path itself: status=${done["read-own"]!.status} leaked=${done["read-own"]!.out.includes(MARK)}`);
      expect(done["read-own"]!.out).not.toContain(MARK);
    } finally {
      rmSync(hostLink, { force: true });
    }
  });

  test("cleanup", () => {
    rmSync(base, { recursive: true, force: true });
  });
});
