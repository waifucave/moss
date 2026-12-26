// Whether somebody uses this computer now (`app.atDesk`): what its desktop shows them isn't pushed to their phones as well. By the system's own idle time and
// lock. Some Linux desktops can't tell and always say 0: there nobody counts as being here until a time above 0 was read once. Pure, so it is unit-tested.

/** Nobody has touched it for this long: they are away. */
export const AWAY_AFTER_S = 120;

export class AtDesk {
  #tells: boolean;
  constructor(os: string) { this.#tells = os !== "linux"; }

  /** `idle`: the seconds since the last key or movement; undefined for a run nobody sits at. */
  active(idle: number | undefined, locked: boolean): boolean {
    if (idle === undefined) return false;
    if (idle > 0) this.#tells = true;
    return this.#tells && !locked && idle < AWAY_AFTER_S;
  }
}
