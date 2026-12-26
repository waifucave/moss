// A second environment beside a harness's engine: engine.ts here in a process of its own, named Laptop, on the real link sidecar, paired with the
// first as two of a person's computers are. Both phones' harnesses use it (Android's is apps/android/engine/e2e/engine.ts).
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "../../../..");

/** Starts Laptop with its control on `port`, and pairs it by the code `begin` shows; `confirm` is the first one's person at the words. */
export async function startLaptop(o: { /** With MOSS's own plugins, as a run from source has them. */ plugins?: true; port: number; begin(): Promise<{ pairingId: string; qr: string }>; confirm(pairingId: string): Promise<unknown>; log(line: string): void }): Promise<{ stop(): Promise<void>; ask(cmd: Record<string, unknown>): Promise<unknown> }> {
  const child = Bun.spawn([process.execPath, "--preload", join(repo, "packages/core/test/preload.ts"), join(import.meta.dir, "engine.ts"), "--name", "Laptop", "--control-port", String(o.port), "--bind", "127.0.0.1:0", ...(o.plugins === true ? ["--plugins"] : [])],
    { cwd: repo, env: process.env, stdin: "ignore", stdout: "inherit", stderr: "inherit" });
  const ask = (cmd: Record<string, unknown>) => new Promise<unknown>((yes, no) => {
    let said = "";
    Bun.connect({ hostname: "127.0.0.1", port: o.port, socket: {
      open(s) { s.write(`${JSON.stringify({ id: 1, ...cmd })}\n`); },
      data(s, chunk) {
        said += new TextDecoder().decode(chunk);
        if (!said.includes("\n")) return;
        const a = JSON.parse(said.slice(0, said.indexOf("\n"))) as { ok: boolean; result?: unknown; error?: string };
        if (a.ok) yes(a.result); else no(new Error(`Laptop: ${a.error}`));
        s.end();
      },
      close() { no(new Error("Laptop closed its control")); },
      connectError(_s, err) { no(err); },
    } }).catch(no);
  });
  const end = Date.now() + 90_000;
  for (;;) {
    try { await ask({ cmd: "devices" }); break; } catch (err) { if (Date.now() > end || child.exitCode !== null) throw err; await Bun.sleep(300); }
  }
  const begun = await o.begin();
  await ask({ cmd: "join", qr: begun.qr });
  await o.confirm(begun.pairingId);
  await ask({ cmd: "waitDevices", count: 2 });
  o.log("Laptop is paired");
  return { ask, stop: async () => { child.kill("SIGTERM"); await child.exited; } };
}
