// A question in the person's own terminal, for the commands that ask one.
import { createInterface } from "node:readline";

export interface AskStreams { input: NodeJS.ReadableStream; output: NodeJS.WritableStream }

/** The line typed. Undefined when the person ends the input (Ctrl+D) or stops the question (Ctrl+C): the promise of
 *  `readline/promises` never settles on the first, and the command stood there for good. */
export function askLine(question: string, io: AskStreams = { input: process.stdin, output: process.stdout }, signal?: AbortSignal): Promise<string | undefined> {
  if (signal?.aborted) return Promise.resolve(undefined);
  const rl = createInterface({ input: io.input, output: io.output });
  return new Promise((done) => {
    let answered = false;
    rl.on("SIGINT", () => rl.close());
    const leave = () => rl.close();
    signal?.addEventListener("abort", leave, { once: true });
    rl.once("close", () => {
      signal?.removeEventListener("abort", leave);
      if (answered) return;
      io.output.write("\n");
      done(undefined);
    });
    rl.question(question, (line) => { answered = true; rl.close(); done(line); });
  });
}

/** A [y/N] question: only a yes is one. */
export async function askYes(question: string, io?: AskStreams): Promise<boolean> {
  return /^y(es)?$/i.test((await askLine(question, io))?.trim() ?? "");
}
