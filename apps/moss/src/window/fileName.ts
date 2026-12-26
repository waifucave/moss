/** A file's name without its type, for a tab and for where the type stands beside it. */
export const shortName = (name: string): string => name.replace(/(?<=.)\.[a-z0-9]{1,8}$/i, "");
