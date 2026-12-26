/** Extensions a Library editor can make have up to sixteen characters. */
export const endOf = (name: string): string => (/(?<=.)\.([a-z0-9]{1,16})$/i.exec(name)?.[1] ?? "").toLowerCase();
/** A file's name without its type, for a tab and for where the type stands beside it. */
export const shortName = (name: string): string => {
  const ext = endOf(name);
  return ext ? name.slice(0, -ext.length - 1) : name;
};
