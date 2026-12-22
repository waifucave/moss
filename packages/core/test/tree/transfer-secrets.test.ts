// Lane XC's C: a cp or mv across computers never reads or changes this computer's secret places (keys, cloud
// credentials, sign-ins). The bot's own shell and file tools can't (the sandbox's secret reads, the file fence), and the
// holder's judge looks only at another computer's calls, so the transfer checks this computer's ends itself: through a
// planted link, in any letter case, and a source folder that holds one.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Cluster } from "./cluster-support";
import { JUDGED } from "./here-support";

let cluster: Cluster;
afterEach(() => cluster?.close());

const DUMMY = "PROBE_SECRET=dummy123\n";

async function two() {
  cluster = new Cluster();
  const studio = await cluster.add("Studio");
  const laptop = await cluster.add("Laptop1");
  await cluster.get("Laptop1").node.registry.setLevel("Laptop1", "automatic", { via: "terminal" });
  await cluster.get("Studio").node.registry.setLevel("Studio", "automatic", { via: "terminal" });
  await cluster.join();
  mkdirSync(join(studio.home, ".ssh"), { recursive: true });
  writeFileSync(join(studio.home, ".ssh", "id_probe"), DUMMY);
  mkdirSync(join(studio.home, "work"), { recursive: true });
  writeFileSync(join(studio.home, "work", "ok.txt"), "fine\n");
  return { studio, laptop };
}
const ctx = { session: "s_alpha", sessionKind: "bot" as const, bot: "alpha", callId: "c1", cwd: "home/Studio", here: JUDGED };

describe.skipIf(process.platform === "win32")("transfers and this environment's secret places", () => {
  test("cp or mv out of .ssh, in any case or through a link, is refused and nothing lands on the other environment", async () => {
    const { studio, laptop } = await two();
    symlinkSync(join(studio.home, ".ssh"), join(studio.home, "work", "keys"));
    const commands = [
      "cp home/Studio/.ssh/id_probe home/Laptop1/a",
      "cp home/Studio/.SSH/id_probe home/Laptop1/b",
      "mv home/Studio/.ssh/id_probe home/Laptop1/c",
      "cp home/Studio/work/keys/id_probe home/Laptop1/d",
      "cp -r home/Studio/work/keys home/Laptop1/e",
      "cp -r home/Studio home/Laptop1/f",
    ];
    let n = 0;
    for (const command of commands) {
      const r = await studio.node.tools.run("Bash", { command }, { ...ctx, callId: `c${++n}` });
      expect([command, r.isError]).toEqual([command, true]);
      // Linux names are case-sensitive: there .SSH is another folder, which isn't there.
      const other = process.platform === "linux" && command.includes(".SSH");
      expect([command, String(r.output)]).toEqual([command, expect.stringMatching(other ? /No such file or directory/ : /a place no bot reads/)]);
    }
    for (const f of ["a", "b", "c", "d", "e", "f"]) expect([f, existsSync(join(laptop.home, f))]).toEqual([f, false]);
    expect(existsSync(join(studio.home, ".ssh", "id_probe"))).toBe(true);
  });

  test("cp into .ssh from the other environment is refused, as is a write through a link to it; a folder without one copies", async () => {
    const { studio, laptop } = await two();
    writeFileSync(join(laptop.home, "key.pub"), "ssh-ed25519 AAAA dummy\n");
    symlinkSync(join(studio.home, ".ssh"), join(studio.home, "work", "keys"));
    for (const command of ["cp home/Laptop1/key.pub home/Studio/.ssh/authorized_keys", "cp home/Laptop1/key.pub home/Studio/work/keys/authorized_keys"]) {
      const r = await studio.node.tools.run("Bash", { command }, ctx);
      // Written as .ssh: this check; through the link: the file fence, when the holder names the real path.
      expect([command, r.isError]).toEqual([command, true]);
      expect(JSON.stringify(r.output)).toMatch(/a place no bot reads or changes|the fence keeps bots out of/);
    }
    expect(existsSync(join(studio.home, ".ssh", "authorized_keys"))).toBe(false);
    // A secret place the fence itself doesn't name, reached through a link to a file not there yet: this check, by the
    // nearest folder that is there (the link's target), never the path as written.
    mkdirSync(join(studio.home, ".aws"), { recursive: true });
    symlinkSync(join(studio.home, ".aws"), join(studio.home, "work", "cloud"));
    const aws = await studio.node.tools.run("Bash", { command: "cp home/Laptop1/key.pub home/Studio/work/cloud/credentials" }, { ...ctx, callId: "c8" });
    expect([aws.isError, String(aws.output)]).toEqual([true, expect.stringMatching(/is in a place no bot reads or changes in this environment/)]);
    expect(existsSync(join(studio.home, ".aws", "credentials"))).toBe(false);
    const ok = await studio.node.tools.run("Bash", { command: "cp home/Studio/work/ok.txt home/Laptop1/ok.txt" }, { ...ctx, callId: "c9" });
    expect(ok.isError).toBe(false);
    expect(existsSync(join(laptop.home, "ok.txt"))).toBe(true);
  });
});
