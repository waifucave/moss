// Which programs hold a file open, asked of Windows' Restart Manager (rstrtmgr.dll), for the engine log and the person's words when a
// write is refused because the file is open (`files-pieced/held.ts`).
import { basename } from "node:path";
import { ffiLib, ffiPtr as ptr } from "../platform/ffi";

const RM_PROCESS_INFO = 668; // RM_UNIQUE_PROCESS (pid, start time: 12 bytes), name (256 wide), service (64 wide), 4 more DWORDs
const ERROR_MORE_DATA = 234;

/** One program that holds a file open: its process id, `name (pid N)` for a log line, and the name a person knows it by. */
export interface FileHolder {
  pid: number;
  text: string;
  name?: string;
}

/** The programs that hold `file` open; null when Windows doesn't say (or off Windows). */
export function holdersOf(file: string, platform: NodeJS.Platform = process.platform): FileHolder[] | null {
  if (platform !== "win32") return null;
  try {
    return ask(file);
  } catch {
    return null;
  }
}

/** Holders as one log text: each `name (pid N)` joined by ", "; "holder unknown" when there are none to name. */
export function holdersText(holders: readonly FileHolder[] | null): string {
  return holders === null || holders.length === 0 ? "holder unknown" : holders.map((h) => h.text).join(", ");
}

/** `name (pid N)` for each program that holds `file` open, joined by ", "; "holder unknown" when Windows doesn't say (or off Windows). */
export function holdersOfFile(file: string, platform: NodeJS.Platform = process.platform): string {
  return holdersText(holdersOf(file, platform));
}

function ask(file: string): FileHolder[] | null {
  const rm = ffiLib("tree-restart-manager", "rstrtmgr.dll", {
    RmStartSession: { args: ["ptr", "u32", "ptr"], returns: "u32" },
    RmRegisterResources: { args: ["u32", "u32", "ptr", "u32", "ptr", "u32", "ptr"], returns: "u32" },
    RmGetList: { args: ["u32", "ptr", "ptr", "ptr", "ptr"], returns: "u32" },
    RmEndSession: { args: ["u32"], returns: "u32" },
  });
  const k = ffiLib("tree-restart-manager-k32", "kernel32.dll", {
    OpenProcess: { args: ["u32", "i32", "u32"], returns: "u64" },
    QueryFullProcessImageNameW: { args: ["u64", "u32", "ptr", "ptr"], returns: "i32" },
    CloseHandle: { args: ["u64"], returns: "i32" },
  });
  if (!rm) return null;
  const session = Buffer.alloc(4);
  if ((rm.RmStartSession!(ptr(session), 0, ptr(Buffer.alloc(66))) as number) !== 0) return null;
  const id = session.readUInt32LE(0);
  try {
    const name = Buffer.from(`${file}\0`, "utf16le");
    const list = Buffer.alloc(8);
    list.writeBigUInt64LE(BigInt(ptr(name) as number | bigint));
    if ((rm.RmRegisterResources!(id, 1, ptr(list), 0, null, 0, null) as number) !== 0) return null;
    const needed = Buffer.alloc(4), have = Buffer.alloc(4), reasons = Buffer.alloc(4);
    let infos = Buffer.alloc(0);
    let rc = rm.RmGetList!(id, ptr(needed), ptr(have), null, ptr(reasons)) as number;
    for (let tries = 0; rc === ERROR_MORE_DATA && tries < 3; tries++) {
      const room = needed.readUInt32LE(0) + 4;
      infos = Buffer.alloc(room * RM_PROCESS_INFO);
      have.writeUInt32LE(room, 0);
      rc = rm.RmGetList!(id, ptr(needed), ptr(have), ptr(infos), ptr(reasons)) as number;
    }
    if (rc !== 0) return null;
    const n = Math.min(have.readUInt32LE(0), infos.length / RM_PROCESS_INFO);
    if (n === 0) return null;
    const out: FileHolder[] = [];
    for (let i = 0; i < n; i++) {
      const at = i * RM_PROCESS_INFO;
      const pid = infos.readUInt32LE(at);
      const app = infos.subarray(at + 12, at + 12 + 512).toString("utf16le").split("\0")[0] ?? "";
      const exe = k ? imageName(k, pid) : "";
      out.push({ pid, text: `${exe !== "" ? exe : app !== "" ? app : "a program"}${exe !== "" && app !== "" ? ` "${app}"` : ""} (pid ${pid})`, ...(app !== "" || exe !== "" ? { name: app !== "" ? app : exe } : {}) });
    }
    return out;
  } finally {
    rm.RmEndSession!(id);
  }
}

function imageName(k: NonNullable<ReturnType<typeof ffiLib>>, pid: number): string {
  const h = BigInt(k.OpenProcess!(0x1000, 0, pid) as number | bigint); // PROCESS_QUERY_LIMITED_INFORMATION
  if (h === 0n) return "";
  try {
    const buf = Buffer.alloc(32_768 * 2), size = Buffer.alloc(4);
    size.writeUInt32LE(32_768, 0);
    if ((k.QueryFullProcessImageNameW!(h, 0, ptr(buf), ptr(size)) as number) === 0) return "";
    return basename(buf.subarray(0, size.readUInt32LE(0) * 2).toString("utf16le"));
  } finally {
    k.CloseHandle!(h);
  }
}
