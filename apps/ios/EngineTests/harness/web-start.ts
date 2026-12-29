// Whether the test Mac gave the phone's web programs the time to start.
//
// Every new tab of the phone's browser starts a program of iOS's web engine; in the simulator that takes about a second of processor time, and only then is a
// page asked for. On a Mac that swapped, one stood for 22 s with 0.02 s of processor (run 52565472261), longer than a bot's step has, and then loaded its page.
// That is told apart here from a page that doesn't load: there the program has had its second.

/** One look at one of the web engine's programs: how long ago it started, and the processor time it has had, both in seconds. */
export interface WebProgram { pid: number; age: number; cpu: number }

/** What `ps -Axo pid=,etime=,time=,ucomm=` says of the web engine's programs (`ucomm` has 16 letters: "com.apple.WebKit"). */
export function webPrograms(ps: string): WebProgram[] {
  // `[[days-]hours:]minutes:seconds[.hundredths]`
  const seconds = (clock: string): number => {
    const [days, rest] = clock.includes("-") ? clock.split("-") as [string, string] : ["0", clock];
    return Number(days) * 86_400 + rest.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
  };
  return ps.split("\n").flatMap((line) => {
    const [pid, age, cpu, name] = line.trim().split(/\s+/);
    return name === "com.apple.WebKit" ? [{ pid: Number(pid), age: seconds(age!), cpu: seconds(cpu!) }] : [];
  });
}

/** A start needs about a second (0.5 to 1.5 measured): one that had less than this after `STOOD_S` had not begun. */
const HARDLY_S = 0.3;
const STOOD_S = 10;

/** The web program started within the step (`stepS` seconds long at this look) that stood longest with next to no processor time; none: undefined. */
export function stoodStill(looks: readonly { stepS: number; programs: readonly WebProgram[] }[]): WebProgram | undefined {
  return looks
    .flatMap(({ stepS, programs }) => programs.filter((p) => p.age <= stepS + 1 && p.age >= STOOD_S && p.cpu < HARDLY_S))
    .sort((a, b) => b.age - a.age)[0];
}

export const lateStartWords = (p: WebProgram): string =>
  `the test Mac did not give the web program time: ${Math.round(p.age)} s with ${p.cpu.toFixed(2)} s of processor`;
