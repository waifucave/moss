import { describe, expect, test } from "bun:test";
import { RETRIED_REFUSAL, helperReason } from "../../src/mount/refusal-line";

/** manager.ts's start loop pattern, copied: the shared forms must match it for each form (manager.ts is another lane's). */
const MANAGER = /mount was refused|input\/output error|timed out/i;

describe("helperReason", () => {
  test("each retried form matches the manager's pattern", () => {
    for (const form of ["the mount was refused (x)", "Input/output error", "the request timed out"]) {
      expect(RETRIED_REFUSAL.test(form)).toBe(true);
      expect(MANAGER.test(form)).toBe(true);
    }
  });
  test("a refusal behind trace lines is the reason", () => {
    expect(helperReason("moss-mount trace: a\nmoss-mount trace: b\nmoss-mount: the mount was refused (x)\n")).toBe("moss-mount: the mount was refused (x)");
  });
  test("a refusal behind the Windows status lines is the reason, and is retried", () => {
    const why = helperReason("moss-mount: deadline 2000 ms a request, the kernel's limit 9000 ms a request\r\nmoss-mount: hardened: ok\r\nmoss-mount: kept for 1000 ms: file information\r\nmoss-mount: creating the volume: input/output error\r\n")!;
    expect(why).toContain("input/output error");
    expect(MANAGER.test(why)).toBe(true);
  });
  test("another error behind status and trace lines is that error, never a status line", () => {
    const why = helperReason("moss-mount trace: x\nmoss-mount: deadline 2000 ms a request, the kernel's limit 9000 ms a request\nmoss-mount: hardened: ok\nmoss-mount: kept for 1000 ms: file information and attributes\nmoss-mount: WinFsp isn't installed\n");
    expect(why).toBe("moss-mount: WinFsp isn't installed");
    expect(MANAGER.test(why!)).toBe(false);
  });
  test("no trace lines: the first line, as before; nothing: undefined", () => {
    expect(helperReason("\nmount_nfs: can't mount: Operation not permitted\nmore")).toBe("mount_nfs: can't mount: Operation not permitted");
    expect(helperReason("  \n")).toBeUndefined();
    expect(helperReason("moss-mount trace: x\nmoss-mount: deadline 2000 ms a request, the kernel's limit 9000 ms a request\nmoss-mount: hardened: ok\n")).toBeUndefined();
  });
});
