// Temporary: other work beside a measurement, until this process is ended by its pid (or ten minutes pass).
import { closeSync, fsyncSync, mkdtempSync, openSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const until = Date.now() + 10 * 60_000;
if (process.argv[2] === "disk") {
  const dir = mkdtempSync(join(tmpdir(), "probe-load-")), block = new Uint8Array(8 * 1024 * 1024).fill(7);
  for (let n = 0; Date.now() < until; n++) {
    const fd = openSync(join(dir, String(n % 4)), "w");
    for (let i = 0; i < 32; i++) writeSync(fd, block);
    fsyncSync(fd);
    closeSync(fd);
  }
} else {
  while (Date.now() < until) for (let i = 0, x = 0; i < 1e8; i++) x = (x + i) | 0;
}
