// `app.openIn`'s rule (spec revision 20, §9.5 "Bots and the other program"; the contract is `contracts/program-opener.ts`,
// whose conformance suite `ipc/tests/program-opener.test.ts` runs against this). A window's main process asks, on the
// person's own press in a part, for a place in the OTHER program of the pair; the engine routes it to that program's window
// connection as `app.show`, starting the program first when it isn't running, and answers once the window took it.
//   * Only a place that program opens (`OPEN_IN_PLACES`), never the caller's own program (that is `shell.go`'s), never the host.
//   * Starts are single-flight per program: two presses while MOSS starts wait for the one start, then each is shown once.
//   * A start that never connects within `OPEN_IN_START_MS` answers refused; so does a window that refuses the place.
import { OPEN_IN_PLACES, type AppOpenInResult, type AppShowWhat, type WindowProgram } from "@waifucave/moss-protocol";
import { OPEN_IN_START_MS, type ProgramOpener, type ProgramOpenerWorld } from "../contracts/program-opener";

const NAME: Readonly<Record<WindowProgram, string>> = { moss: "MOSS", code: "MOSS Code" };

/** What an app's hello lists when it opens the places it is asked for. */
const OPENS_PLACES = "app.show";

/** The connection of a program that opens a place. A program can have more than one: an older copy that is still leaving, or one that only talks to the
 *  engine and draws no window. The newest that says it opens places; without one, the newest there is. `conns` is in the order they said hello. */
export function placeWindow<C extends { role: string; program?: string; features: readonly string[] }>(conns: Iterable<C>, program: WindowProgram): C | undefined {
  const own = [...conns].filter((c) => c.role === "app" && c.program === program);
  return own.findLast((c) => c.features.includes(OPENS_PLACES)) ?? own.at(-1);
}

/** Whether a program runs that can be sent to a place. A connection of it that opens none (one that draws no window) is no app to lead the person to: it is started. */
export const opensPlaces = (conns: Iterable<{ role: string; program?: string; features: readonly string[] }>, program: WindowProgram): boolean =>
  placeWindow(conns, program)?.features.includes(OPENS_PLACES) === true;

/** A pairing code belongs in the requesting conversation. Bring it forward even when the
 *  app is still connected with its last window closed, then look up the newly connected window. */
export async function showSetupStep<C extends { role: string; program?: string; features: readonly string[] }>(
  server: {
    openPlace(program: WindowProgram, what: AppShowWhat): Promise<void>;
    connections(): readonly C[];
    ask(app: C, method: string, params: unknown, timeoutMs: number): Promise<unknown>;
  },
  step: { bot: string; provider?: string; index?: number },
): Promise<unknown> {
  try {
    await server.openPlace("moss", { kind: "bot", bot: step.bot });
    const app = placeWindow(server.connections(), "moss");
    if (app) return await server.ask(app, "app.setupStep", step, 45_000);
  } catch { /* No window took the request. Never pass a sign-in error to chat. */ }
  return { ok: false };
}

export class EngineProgramOpener implements ProgramOpener {
  readonly #starting = new Map<WindowProgram, Promise<boolean>>();

  constructor(private readonly world: ProgramOpenerWorld, private readonly startMs: number = OPEN_IN_START_MS) {}

  async openIn(caller: WindowProgram, program: WindowProgram, what: AppShowWhat): Promise<AppOpenInResult> {
    if (caller === program) return { opened: false, refused: "That place is in this program's own window: show it there." };
    if (!Object.hasOwn(OPEN_IN_PLACES, program)) return { opened: false, refused: "That isn't a program with a window." };
    if (!OPEN_IN_PLACES[program].includes(what.kind)) return { opened: false, refused: `${NAME[program]} doesn't open a ${what.kind}.` };
    const started = !this.world.connected(program);
    if (!(await this.#up(program))) return { opened: false, refused: `${NAME[program]} didn't start.` };
    try {
      await this.world.show(program, what);
    } catch (err) {
      // The window said no (a bot it doesn't have), or went away between: refused with its own words, capped.
      return { opened: false, refused: (err instanceof Error ? err.message : `${NAME[program]} didn't take it.`).slice(0, 300) };
    }
    return { opened: true, started };
  }

  /** A place the engine itself leads the person to, after their yes on its own card. */
  async open(program: WindowProgram, what: AppShowWhat): Promise<void> {
    if (!(await this.#up(program))) throw new Error(`${NAME[program]} didn't start.`);
    await this.world.show(program, what);
  }

  /** The program's window is connected, started first where it wasn't. */
  async #up(program: WindowProgram): Promise<boolean> {
    if (this.world.connected(program)) return true;
    let start = this.#starting.get(program);
    if (start === undefined) {
      start = this.world.start(program, this.startMs).catch(() => false).finally(() => this.#starting.delete(program));
      this.#starting.set(program, start);
    }
    return start;
  }
}
