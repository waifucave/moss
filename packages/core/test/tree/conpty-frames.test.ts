// The engine's half of moss-conpty's wire (tree/conpty.ts), on every OS: the frames both ways, the helper's argv and where
// the helper is found. The helper's own half is tested in Rust (native/conpty), and the two together on a Windows runner
// (conpty-windows.test.ts).
import { describe, expect, test } from "bun:test";
import { outputPacer, type TerminalOutput } from "../../src/tree/terminals";
import { bundledConptyBinary, conptyArgv, CONPTY_PAYLOAD_MAX, HelperFrames, inputFrames, isAbsoluteProgram, resizeFrame } from "../../src/tree/conpty";

const asIs = (p: string): string => p;
const helperFrame = (kind: string, payload: number[] | Uint8Array): Uint8Array => {
  const p = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
  const out = new Uint8Array(5 + p.length);
  new DataView(out.buffer).setUint32(0, p.length + 1);
  out[4] = kind.charCodeAt(0);
  out.set(p, 5);
  return out;
};

describe("the frames to the helper", () => {
  test("input is a length, `d` and the bytes as they are", () => {
    const bytes = new TextEncoder().encode("é日\u001b[A\r\u0003");
    const [f, ...rest] = inputFrames(bytes);
    expect(rest).toEqual([]);
    expect([...f!.slice(0, 5)]).toEqual([0, 0, 0, bytes.length + 1, 0x64]);
    expect(f!.slice(5)).toEqual(bytes);
  });

  test("a long paste goes as several frames of at most 64 KiB, nothing lost", () => {
    const big = new Uint8Array(200_000).map((_, i) => i % 251);
    const frames = inputFrames(big);
    expect(frames.length).toBe(4);
    for (const f of frames) expect(f.length - 5).toBeLessThanOrEqual(64 * 1024);
    const joined = new Uint8Array(frames.reduce((n, f) => n + f.length - 5, 0));
    let at = 0;
    for (const f of frames) { joined.set(f.slice(5), at); at += f.length - 5; }
    expect(joined).toEqual(big);
    expect(inputFrames(new Uint8Array(0))).toEqual([]);
  });

  test("a resize is `r` and two big-endian u16s, kept between 1 and 32767", () => {
    expect([...resizeFrame(120, 40)]).toEqual([0, 0, 0, 5, 0x72, 0, 120, 0, 40]);
    expect([...resizeFrame(0, 99999)]).toEqual([0, 0, 0, 5, 0x72, 0, 1, 0x7f, 0xff]);
  });
});

describe("the frames from the helper", () => {
  test("ready, data, exit and refused, across any split of the stream", () => {
    const stream = new Uint8Array([
      ...helperFrame("R", [0, 0, 0x30, 0x39]),
      ...helperFrame("D", new TextEncoder().encode("\u001b[31mred日")),
      ...helperFrame("X", [0xc0, 0, 0x01, 0x3a]),
    ]);
    for (let cut = 0; cut <= stream.length; cut++) {
      const r = new HelperFrames();
      const got = [...r.push(stream.slice(0, cut)), ...r.push(stream.slice(cut))];
      expect(got).toEqual([
        { kind: "ready", pid: 12345 },
        { kind: "data", bytes: new TextEncoder().encode("\u001b[31mred日") },
        { kind: "exit", code: 0xc000013a },
      ]);
    }
    expect(new HelperFrames().push(helperFrame("E", new TextEncoder().encode("no pseudo-console")))).toEqual([{ kind: "refused", reason: "no pseudo-console" }]);
  });

  test("a frame of 1 MiB in many small chunks is read whole, each chunk taken once", () => {
    const big = new Uint8Array(1 << 20).map((_, i) => i % 253);
    const stream = new Uint8Array([...helperFrame("D", big), ...helperFrame("X", [0, 0, 0, 0])]);
    const r = new HelperFrames();
    const got = [];
    for (let at = 0; at < stream.length; at += 4093) got.push(...r.push(stream.subarray(at, at + 4093)));
    expect(got.length).toBe(2);
    expect((got[0] as { bytes: Uint8Array }).bytes).toEqual(big);
    expect(got[1]).toEqual({ kind: "exit", code: 0 });
  });

  test("a frame the helper never sends throws", () => {
    expect(() => new HelperFrames().push(new Uint8Array([0, 0, 0, 0]))).toThrow();
    const tooLong = new Uint8Array(4);
    new DataView(tooLong.buffer).setUint32(0, CONPTY_PAYLOAD_MAX + 2);
    expect(() => new HelperFrames().push(tooLong)).toThrow();
    expect(() => new HelperFrames().push(helperFrame("d", [1]))).toThrow();
    expect(() => new HelperFrames().push(helperFrame("R", [1, 2]))).toThrow();
    expect(() => new HelperFrames().push(helperFrame("X", [1, 2, 3, 4, 5]))).toThrow();
  });
});

describe("a terminal on pipes says so to another environment too (the pacer)", () => {
  test("the mark goes once on a frame of its own, then on every frame after it, the exit included", async () => {
    const got: TerminalOutput[] = [];
    const pace = outputPacer((o) => got.push(o));
    pace({ terminalId: "t", data: "", pipes: true });
    pace({ terminalId: "t", data: "hi", pipes: true });
    pace({ terminalId: "t", data: "", exited: { code: 0 }, pipes: true });
    const end = Date.now() + 5_000;
    while (!got.some((o) => o.exited) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    expect(got).toEqual([
      { terminalId: "t", data: "", pipes: true },
      { terminalId: "t", data: "hi", pipes: true },
      { terminalId: "t", data: "", exited: { code: 0 }, pipes: true },
    ]);
  });

  test("a terminal on a console carries no mark", async () => {
    const got: TerminalOutput[] = [];
    const pace = outputPacer((o) => got.push(o));
    pace({ terminalId: "t", data: "hi" });
    pace({ terminalId: "t", data: "", exited: { code: 0 } });
    const end = Date.now() + 5_000;
    while (!got.some((o) => o.exited) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    expect(got.every((o) => o.pipes === undefined)).toBe(true);
  });
});

describe("the helper's argv and where it is", () => {
  test("the size, the folder, then the shell's own argv after --", () => {
    expect(conptyArgv("C:\\m\\moss-conpty.exe", ["C:\\Program Files\\PowerShell\\7\\pwsh.exe", "-NoLogo"], "C:\\work dir", { cols: 100, rows: 30 }))
      .toEqual(["C:\\m\\moss-conpty.exe", "--cols", "100", "--rows", "30", "--cwd", "C:\\work dir", "--", "C:\\Program Files\\PowerShell\\7\\pwsh.exe", "-NoLogo"]);
  });

  test("the shell's program is taken only as an absolute path from a drive or a share", () => {
    for (const p of ["C:\\Windows\\System32\\cmd.exe", "c:/x/pwsh.exe", "\\\\srv\\share\\sh.exe"]) expect(isAbsoluteProgram(p), p).toBe(true);
    for (const p of ["cmd.exe", ".\\cmd.exe", "\\Windows\\cmd.exe", "C:cmd.exe", ""]) expect(isAbsoluteProgram(p), p).toBe(false);
  });

  test("beside the engine's executable, links resolved first", () => {
    expect(bundledConptyBinary("C:\\Users\\a\\AppData\\Local\\Programs\\MOSS Code\\resources\\daemon\\moss-core.exe", asIs))
      .toBe("C:\\Users\\a\\AppData\\Local\\Programs\\MOSS Code\\resources\\daemon\\moss-conpty.exe");
    expect(bundledConptyBinary("C:\\link\\moss.exe", () => "C:\\home\\bin\\daemon\\moss-core.exe")).toBe("C:\\home\\bin\\daemon\\moss-conpty.exe");
  });
});
