// Every string the terminal panel shows, for the move to `moss.` keys (plan, F-M3).
export const S = {
  terminals: "Terminals",
  newTerminal: "New terminal",
  close: (title: string) => `Close ${title}`,
  output: (title: string) => `${title} output`,
  exited: (code: number) => `Exited with code ${code}`,
  leaveHint: "The terminal keeps Tab. F6 leaves it.",
  away: (environment: string) => `${environment} can't be reached now.`,
  noConsole: "This terminal is running without a console: no colours or full-screen programs.",
};
