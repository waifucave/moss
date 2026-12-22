// What a terminal's tab is titled with: what the terminal shows. The title the program running in it set (the OSC 0 and 2
// escapes a shell or an editor sends: often the command or the folder), else the name of the folder it was opened in.

/** The last window title a piece of output sets (`ESC ] 0 ;` or `ESC ] 2 ;`, ended by BEL or `ESC \`); undefined when it
 *  sets none. A title split across two pieces is missed; the program's next one is read. */
export function oscTitle(data: string): string | undefined {
  let last: string | undefined;
  const re = /\u001b\][02];([^\u0007\u001b]*)(?:\u0007|\u001b\\)/g;
  for (let m = re.exec(data); m !== null; m = re.exec(data)) last = m[1]!;
  return last;
}

/** A folder's own name: the last part of its path ("/Users/me/Projects/moss" → "moss"), "/" for the root. */
export function folderName(path: string | undefined): string | undefined {
  if (path === undefined || path === "") return undefined;
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts.at(-1) ?? "/";
}
