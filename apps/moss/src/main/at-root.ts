/** A preload can run before the document has a root. An update from main can
 *  then arrive with the root present but before DOMContentLoaded. Apply the
 *  latest value once, so an older value never undoes a change on the page. */
export function atRoot(doc: { readonly documentElement: unknown; addEventListener(type: "DOMContentLoaded", fn: () => void, options: { once: true }): void }, apply: (value: unknown) => void) {
  let version = 0;
  return (value: unknown): void => {
    const mine = ++version;
    if (doc.documentElement !== null) apply(value);
    else doc.addEventListener("DOMContentLoaded", () => { if (mine === version) apply(value); }, { once: true });
  };
}
