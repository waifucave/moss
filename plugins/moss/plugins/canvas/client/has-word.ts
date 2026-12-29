import { plainWords } from "@waifucave/moss-plugin-sdk/plain";

/** Whether a name holds what was typed: case, accents and the way a Mac spells a name don't matter. */
export const has = (text: string, word: string): boolean => plainWords(text).includes(plainWords(word).trim());
