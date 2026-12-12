export const TOKENS: readonly string[] = [];
export const cssVariable = (token: string) => `--moss-${token.replace(/-/g, "_").replace(/\./g, "-")}`;
