import { ContractError } from "../contracts/common";
import type { Settings } from "../settings";
import { isTimeZone } from "./zone";

function checked(zone: string): string {
  if (!zone || zone.length > 64 || !isTimeZone(zone)) throw new ContractError("invalid", "Choose a time zone.");
  return zone;
}

// Reports and pins travel as separate settings. The existing settings stream orders
// reports across environments. A report can never replace the person's pin.
export function personZone(s?: Settings | null): string {
  return s?.timeZone ?? s?.deviceTimeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function reportZone(s: Settings, zone: string): Settings {
  return { ...s, deviceTimeZone: checked(zone) };
}

export function pinZone(s: Settings, zone: string): Settings {
  if (zone !== "auto") return { ...s, timeZone: checked(zone) };
  const { timeZone: _pin, ...next } = s;
  return next;
}
