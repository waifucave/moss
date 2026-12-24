// What is said of an environment that a call needs and that doesn't answer: one place for both sentences. It is off or can't be reached, and comes
// back; or it isn't one of the person's any more (it left or was removed, or this one was), and nothing but a new pairing brings it back.
import type { StartAbout } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";

/** Whether an environment of this name was one of the person's and isn't any more (`outOfDevices`, links/bot-relay.ts). */
export type OutOf = (computer: string) => boolean;

/** That it isn't one of the person's any more, alone. */
export const outWords = (computer: string): string => `${computer} isn't one of your environments any more.`;

/** `there`: what is on it, in words ("this session is there"). `then`: what the person can do once it is back. `out` is asked of every caller, so that none
 *  tells the person to wait for one that doesn't come back; undefined only where that can't be known. */
export function awayWords(computer: string, o: { out: OutOf | undefined; there?: string; then?: string }): string {
  const there = o.there === undefined ? "" : `, and ${o.there}`;
  if (o.out?.(computer) === true) return `${outWords(computer).slice(0, -1)}${there}.`;
  return `${computer} can't be reached now${there}. ${o.then ?? "Try again when it is back."}`;
}

/** `about`: what a refused start is about, so a page says it at the right place (`START_ABOUT`). */
export const awayError = (computer: string, { about, ...o }: Parameters<typeof awayWords>[1] & { about?: StartAbout }): ContractError => new ContractError("computer_offline", awayWords(computer, o), about === undefined ? undefined : { about });

/** A call about `computer` that the one door left here: it is this one, or none of the person's. */
export function namedHere(computer: string | undefined, self: (() => string) | undefined): void {
  if (computer === undefined || self === undefined || computer.toLowerCase() === self().toLowerCase()) return;
  throw new ContractError("not_found", `There's no environment called ${computer.slice(0, 128)} among yours.`, { about: "environment" });
}
