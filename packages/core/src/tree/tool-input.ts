// The input of a command another computer started with `stdin: true` (`tool.run`), fed by its `tool.input` calls. The
// holder keeps one per running call (`service.ts`); the run (`fence/spawn.ts` `runCommand`) attaches the writer to the
// child's stdin. Writes go in order, one at a time, so the caller's pieces of a large write arrive as it sent them. Nothing
// here judges: the command was judged once, at `tool.run`, and its input reaches only that process.
import { ContractError } from "../contracts/common";
import type { StdinPort, StdinWriter } from "../fence/spawn";

/** What a refused input says, for a command that has ended, whose input was closed (`eof`), or that isn't this caller's. */
export const TOOL_INPUT_CLOSED = "that command has ended or its input is closed; it takes no more input";

/** The most bytes held for a command that has not yet attached its writer (it is still starting). */
const BEFORE_START_MAX = 1024 * 1024;

export class ToolInput implements StdinPort {
  #w: StdinWriter | undefined;
  #before: Uint8Array[] = [];
  #beforeBytes = 0;
  #eof = false;
  #ended = false;
  #chain: Promise<void> = Promise.resolve();

  /** Whether more input is taken: neither `eof` came nor the command ended. */
  get open(): boolean {
    return !this.#eof && !this.#ended;
  }

  attach(w: StdinWriter): void {
    this.#w = w;
    for (const d of this.#before.splice(0)) this.#chain = this.#chain.then(() => w.write(d)).catch(() => {});
    this.#beforeBytes = 0;
    if (this.#eof) this.#chain = this.#chain.then(() => w.end());
  }

  /** The command ended: nothing more is taken. */
  ended(): void {
    this.#ended = true;
  }

  /** Writes `data` after everything written before it; resolves when the child's stdin took it. */
  write(data: Uint8Array): Promise<void> {
    if (!this.open) return Promise.reject(new ContractError("refused", TOOL_INPUT_CLOSED));
    const w = this.#w;
    if (w === undefined) {
      if (this.#beforeBytes + data.length > BEFORE_START_MAX) return Promise.reject(new ContractError("busy", "that command is still starting; send its input again in a moment"));
      this.#before.push(data);
      this.#beforeBytes += data.length;
      return Promise.resolve();
    }
    const next = this.#chain.then(() => w.write(data));
    this.#chain = next.catch(() => {});
    return next.catch(() => { throw new ContractError("refused", TOOL_INPUT_CLOSED); });
  }

  /** Closes the command's stdin after what was written. */
  eof(): void {
    if (this.#eof) return;
    this.#eof = true;
    const w = this.#w;
    if (w !== undefined) this.#chain = this.#chain.then(() => w.end());
  }
}
