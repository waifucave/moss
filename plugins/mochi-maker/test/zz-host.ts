// Temporary: a plugin's host process for the measurement. It writes a 40 MB file over the engine's own link, in the piece size asked.
import { writeLarge } from "@waifucave/moss-plugin-sdk";
import { linesOf, streamPeer } from "../../../packages/core/src/plugin-host/link";

const big = new Uint8Array(40 * 1024 * 1024).fill(9);
const peer = streamPeer(linesOf(Bun.stdin.stream()), (line) => void process.stdout.write(line + "\n"));
const call = (name: string, ...args: unknown[]) => peer.request(name, { args }) as Promise<any>;
peer.handle("go", async ({ token, path, piece }: any) => {
  const { handle } = await call("files.folderSave", token, { action: "begin", name: "mochi" });
  const files = {
    writeBegin: (p: string, o: unknown) => call("files.writeBegin", p, o),
    writePiece: (h: string, d: Uint8Array, at: number) => call("files.writePiece", h, d, at),
    writeEnd: (h: string, o: unknown) => call("files.writeEnd", h, o),
  };
  const t = performance.now();
  await writeLarge(files as never, path, big, { createDirs: true, saveHandle: handle, expectedHash: null, pieceSize: piece });
  const ms = performance.now() - t;
  await call("files.folderSave", token, { action: "release", handle });
  return { ms };
});
