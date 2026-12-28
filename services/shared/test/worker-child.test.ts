// The worker harness's own rows, against a fake child: a Worker that ends early is reported at once with its
// exit code or signal, how long it lived and its last (cut) lines, and a promise through `guard()` fails with
// that reason at once; one the test closes itself is not reported; and stdout keeps being read past the first
// line, so no pipe is left for the child to fill.
import { afterAll, afterEach, describe, expect, test } from "bun:test";

import { watchWorkerChild, type SpawnedChild } from "../testing/worker-child";

const encoder = new TextEncoder();

class FakeChild implements SpawnedChild {
  readonly pid = 4242;
  exitCode: number | null = null;
  signalCode: string | null = null;
  stdinEnded = false;
  readonly stdin = {
    end: async () => {
      this.stdinEnded = true;
    },
    write: () => 1,
    flush: async () => undefined,
  };
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  readonly exited: Promise<number>;
  #stdoutEnd!: () => void;
  #stderrEnd!: () => void;
  #resolveExited!: (code: number) => void;

  constructor() {
    let stdoutController!: ReadableStreamDefaultController<Uint8Array>;
    let stderrController!: ReadableStreamDefaultController<Uint8Array>;
    this.stdout = new ReadableStream<Uint8Array>({
      start: (controller) => {
        stdoutController = controller;
        this.#stdoutEnd = () => {
          try {
            controller.close();
          } catch {
            // Already closed.
          }
        };
      },
    });
    this.stderr = new ReadableStream<Uint8Array>({
      start: (controller) => {
        stderrController = controller;
        this.#stderrEnd = () => {
          try {
            controller.close();
          } catch {
            // Already closed.
          }
        };
      },
    });
    this.exited = new Promise<number>((resolve) => (this.#resolveExited = resolve));
    this.say = (stream, text) => (stream === "stdout" ? stdoutController : stderrController).enqueue(encoder.encode(text));
  }

  readonly say: (stream: "stdout" | "stderr", text: string) => void;

  die(code: number | null, signal: string | null = null): void {
    this.exitCode = code;
    this.signalCode = signal;
    this.#stdoutEnd();
    this.#stderrEnd();
    this.#resolveExited(code ?? 1);
  }

  kill(): void {
    this.die(null, "SIGTERM");
  }
}

let written: string[] = [];
const realWrite = process.stderr.write.bind(process.stderr);
process.stderr.write = ((chunk: unknown) => {
  written.push(String(chunk));
  return true;
}) as typeof process.stderr.write;

afterEach(() => {
  written = [];
});

afterAll(() => {
  process.stderr.write = realWrite;
});

const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("watchWorkerChild", () => {
  test("a Worker that ends early is reported with its code, how long it lived and its last lines, and a guarded row fails at once", async () => {
    let clock = 10_000;
    const child = new FakeChild();
    const watch = watchWorkerChild(child, { label: "handshake", echoStderr: false, now: () => clock });
    child.say("stdout", '{"url":"http://127.0.0.1:1"}\n');
    expect(await watch.nextLine()).toBe('{"url":"http://127.0.0.1:1"}');
    child.say("stderr", "the Worker is up\n");
    child.say("stderr", "a bracket undone\n");
    await settled();

    const running = watch.guard(new Promise<never>(() => undefined));
    running.catch(() => undefined);
    const waitingForALine = watch.nextLine();
    waitingForALine.catch(() => undefined);
    clock += 450;
    child.die(3);
    await settled();

    const said = written.join("");
    expect(said).toContain("handshake harness: the Worker ended on its own — exit code 3, lived 450 ms, pid 4242");
    expect(said).toContain("  | the Worker is up");
    expect(said).toContain("  | a bracket undone");
    expect(watch.failure()?.message).toContain("exit code 3, lived 450 ms");
    expect(watch.failure()?.message).toContain("a bracket undone");

    // The row that was running fails with that reason now, not at its own timeout.
    const outcome = await Promise.race([running.then(() => "passed", (err: unknown) => String((err as Error).message)), settled().then(() => "still running")]);
    expect(outcome).toContain("ended on its own (exit code 3, lived 450 ms");
    await expect(waitingForALine).rejects.toThrow("exit code 3");
    // And it is never started again: a later row fails with the same reason at once.
    await expect(watch.guard(Promise.resolve(1))).rejects.toThrow("exit code 3");
  });

  test("a Worker ended by a signal is reported by its signal", async () => {
    const child = new FakeChild();
    const watch = watchWorkerChild(child, { label: "cloud", echoStderr: false });
    child.say("stderr", "workerd is going away\n");
    await settled();
    child.die(null, "SIGKILL");
    await settled();
    expect(written.join("")).toContain("signal SIGKILL");
    expect(watch.failure()?.message).toContain("signal SIGKILL");
    expect(watch.lastLines()).toContain("workerd is going away");
  });

  test("one closed by the test itself is not reported", async () => {
    const child = new FakeChild();
    const watch = watchWorkerChild(child, { label: "handshake", echoStderr: false });
    child.say("stdout", '{"url":"http://127.0.0.1:1"}\n');
    expect(await watch.nextLine()).toContain("127.0.0.1");
    const stopping = watch.stop();
    expect(child.stdinEnded).toBe(true);
    child.die(0);
    await stopping;
    await settled();
    expect(written.join("")).not.toContain("ended on its own");
    expect(watch.failure()).toBeNull();
    // A guarded row still runs its course after an asked-for close.
    await expect(watch.guard(Promise.resolve("done"))).resolves.toBe("done");
  });

  test("stdout keeps being read past the first line, and a secret-like value is cut from the last lines", async () => {
    const child = new FakeChild();
    const watch = watchWorkerChild(child, { label: "forwarder", echoStderr: false });
    child.say("stdout", '{"url":"http://127.0.0.1:1"}\n');
    expect(await watch.nextLine()).toContain("127.0.0.1");
    // Fifty lines nobody asked for yet: the pipe drains them, the protocol lines still arrive in order.
    for (let i = 0; i < 50; i++) child.say("stdout", `noise ${i}\n`);
    child.say("stdout", '{"ok":true}\n');
    await settled();
    expect(watch.lastLines()).toHaveLength(40);
    expect(watch.lastLines().at(-1)).toBe('{"ok":true}');
    expect(await watch.nextLine()).toBe("noise 0");
    expect(await watch.nextLine()).toBe("noise 1");

    const secret = "supersecretvalue1234567890";
    child.say("stderr", `the ticketSecret=${secret} was handed to the Worker\n`);
    child.say("stderr", `bearer ${secret}\n`);
    await settled();
    const lines = watch.lastLines();
    expect(lines.join("\n")).not.toContain(secret);
    expect(lines.at(-1)).toContain("[cut: a secret-like value follows]");
  });

  test("a start that never gets its line fails with the child's end, last lines included", async () => {
    const child = new FakeChild();
    const watch = watchWorkerChild(child, { label: "accounts", echoStderr: false });
    const starting = watch.nextLine();
    starting.catch(() => undefined);
    child.say("stderr", "wrangler could not start the Worker: no such port\n");
    await settled();
    child.die(1);
    await expect(starting).rejects.toThrow("exit code 1");
    await expect(starting).rejects.toThrow("wrangler could not start the Worker");
    expect(written.join("")).toContain("exit code 1");
  });
});
