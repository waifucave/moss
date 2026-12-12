// Opening a sign-in page for the person: the address is always printed first (it is the way in on a machine with no
// browser, no opener, or a terminal over ssh), then handed to the OS's own opener. A missing or failing opener is not
// an error: the printed address stands.

/** The argv that opens `url` in the person's browser on `platform`: macOS `open`, Windows the shell's own URL handler
 *  (`rundll32 url.dll,FileProtocolHandler`, run directly so no `cmd` quoting touches an `&` in the address), Linux and
 *  the other Unixes `xdg-open`. */
export function openerArgv(url: string, platform: NodeJS.Platform = process.platform): string[] {
  if (platform === "darwin") return ["open", url];
  if (platform === "win32") return ["rundll32", "url.dll,FileProtocolHandler", url];
  return ["xdg-open", url];
}

export interface OpenUrlDeps {
  platform?: NodeJS.Platform;
  /** Starts the opener; may throw (no such program) or reject. Default: a detached `Bun.spawn` with its output dropped. */
  run?: (argv: string[]) => void | Promise<void>;
  /** Where the line with the address goes. Default: the console. */
  print?: (line: string) => void;
}

const spawnOpener = (argv: string[]): void => {
  const p = Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true });
  // A program that isn't there surfaces as an exit, never as an error of the sign-in.
  void p.exited.catch(() => undefined);
  p.unref();
};

/** Prints the address, then opens it. Never throws; gives back the argv it tried. */
export async function printAndOpenUrl(url: string, deps: OpenUrlDeps = {}): Promise<{ argv: string[] }> {
  const print = deps.print ?? ((line: string) => console.log(line));
  print(`Open this address to sign in: ${url}`);
  const argv = openerArgv(url, deps.platform);
  try {
    await (deps.run ?? spawnOpener)(argv);
  } catch {
    // The address is printed above.
  }
  return { argv };
}
