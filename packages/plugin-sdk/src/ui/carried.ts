// What a part holds in memory only (the files a person attached), handed to the document that replaces this one when the window loads again. For the app's own
// parts: an installed plugin's module gets `…/ui` alone, and this isn't there. What fits in the window's storage uses `useKept`.
import { useEffect, useRef, useState } from "react";
import { leavingDoc } from "./hand-over";

const here = globalThis as { __mossCarried?: Map<string, () => unknown> };

/** `read` gives what is held, data only (bytes too); the part that begins under the same name in the document that replaces this one gets a copy of it back, once,
 *  as it was then. Undefined in every other case. */
export function useCarried<T>(name: string, read: () => T | undefined): T | undefined {
  const [came] = useState(() => {
    const v = leavingDoc()?.__mossCarried?.get(name)?.();
    return v === undefined ? undefined : (structuredClone(v) as T);
  });
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    const all = (here.__mossCarried ??= new Map()), give = () => latest.current();
    all.set(name, give);
    return () => { if (all.get(name) === give) all.delete(name); };
  }, [name]);
  return came;
}
