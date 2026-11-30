// Lane MQ (mq-15): the refusal for a bubblewrap that can't make its namespaces says the cause and the way out where Ubuntu's restriction
// is on and no profile attaches to bwrap, and nowhere else; the .deb is named only for an AppImage.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BWRAP_ATTACH, profileAttachesToBwrap, runsFromAppImage, userNamespacesRestricted, usernsRefusal, USERNS_DOCS } from "../../src/fence/linux-userns-hint";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const temp = (): string => { const d = realpathSync.native(mkdtempSync(join(tmpdir(), "mq15-userns-"))); temps.push(d); return d; };

describe("which profile text attaches to bwrap", () => {
  const yes = [
    "profile bwrap /usr/bin/bwrap flags=(attach_disconnected,mediate_deleted) {",
    "/usr/bin/bwrap {",
    "/usr/bin/bwrap flags=(unconfined) {",
    "profile x /{,usr/}bin/bwrap {",
    "  profile moss @{bin}/bwrap flags=(complain) {",
    'profile x "/usr/bin/bwrap" {',
    "\t/usr/bin/bwrap",
  ];
  const no = [
    "  /usr/bin/bwrap ix,",
    "  /usr/bin/bwrap Px -> flatpak,",
    "# profile x /usr/bin/bwrap {",
    "profile bwrap {",
    "profile x /usr/bin/bwrapper {",
    "profile x /usr/bin/other flags=(unconfined) {",
  ];
  for (const line of yes) test(`attaches: ${line.trim()}`, () => expect(BWRAP_ATTACH.test(`abi <abi/4.0>,\n${line}\n  userns,\n}\n`)).toBe(true));
  for (const line of no) test(`does not: ${line.trim()}`, () => expect(BWRAP_ATTACH.test(`abi <abi/4.0>,\n${line}\n  userns,\n}\n`)).toBe(false));
});

describe("the folder scan", () => {
  test("a file that attaches counts; backups, subfolders and unrelated files do not", () => {
    const d = temp();
    writeFileSync(join(d, "chromium"), "profile chromium /usr/bin/chromium flags=(unconfined) {\n  userns,\n}\n");
    mkdirSync(join(d, "local"));
    writeFileSync(join(d, "local", "bwrap"), "profile x /usr/bin/bwrap {\n}\n");
    writeFileSync(join(d, "bwrap.dpkg-old"), "profile x /usr/bin/bwrap {\n}\n");
    writeFileSync(join(d, "moss-bwrap.new"), "profile x /usr/bin/bwrap {\n}\n");
    expect(profileAttachesToBwrap(d)).toBe(false);
    writeFileSync(join(d, "bwrap-userns-restrict"), "abi <abi/4.0>,\nprofile bwrap /usr/bin/bwrap flags=(attach_disconnected) {\n}\n");
    expect(profileAttachesToBwrap(d)).toBe(true);
    expect(profileAttachesToBwrap(join(d, "nope"))).toBe(false);
  });

  test("the sysctl reads 1 only for 1", () => {
    const d = temp();
    const f = join(d, "s");
    writeFileSync(f, "1\n");
    expect(userNamespacesRestricted(f)).toBe(true);
    writeFileSync(f, "0\n");
    expect(userNamespacesRestricted(f)).toBe(false);
    expect(userNamespacesRestricted(join(d, "none"))).toBe(false);
  });
});

describe("the refusal", () => {
  const said = "bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted";
  test("restricted and nothing attaches, from an AppImage: the cause, the .deb, no command to run, the docs", () => {
    const r = usernsRefusal({ said, mossHome: "/nowhere", restricted: true, attached: false, appImage: true });
    expect(r).toContain("Your bots' commands can't run here: Ubuntu restricts the user namespaces MOSS's sandbox needs (kernel.apparmor_restrict_unprivileged_userns), and the AppImage can't install the AppArmor profile that allows them.");
    expect(r).toContain("Install MOSS from the .deb package, which adds that profile, restricted as Ubuntu's own is.");
    expect(r).toContain(USERNS_DOCS);
    expect(r).toContain(said);
    expect(r).not.toContain("sudo");
  });

  test("restricted and nothing attaches, not an AppImage: the cause and the docs, never the .deb", () => {
    const r = usernsRefusal({ said, mossHome: "/nowhere", restricted: true, attached: false, appImage: false });
    expect(r).toContain("kernel.apparmor_restrict_unprivileged_userns");
    expect(r).toContain(USERNS_DOCS);
    expect(r).not.toContain(".deb");
    expect(r).not.toContain("AppImage");
  });

  test("not restricted, or a profile attaches: bubblewrap's own words, as before", () => {
    expect(usernsRefusal({ said, mossHome: "/nowhere", restricted: false, attached: false })).toBe(`bubblewrap can't make its namespaces here (${said})`);
    expect(usernsRefusal({ said, mossHome: "/nowhere", restricted: true, attached: true })).toBe(`bubblewrap can't make its namespaces here (${said})`);
  });

  test("the engine knows an AppImage from APPIMAGE in its environment or an app marker; a package marker is not one", () => {
    const home = temp();
    expect(runsFromAppImage(home, {}, join(home, "bin", "moss-core"))).toBe(false);
    expect(runsFromAppImage(home, { APPIMAGE: "/x/MOSS.AppImage" }, join(home, "bin", "moss-core"))).toBe(true);
    writeFileSync(join(home, "install.json"), '{"kind":"app"}\n');
    expect(runsFromAppImage(home, {}, join(home, "bin", "moss-core"))).toBe(true);
    writeFileSync(join(home, "install.json"), '{"kind":"package"}\n');
    expect(runsFromAppImage(home, {}, join(home, "bin", "moss-core"))).toBe(false);
  });
});
