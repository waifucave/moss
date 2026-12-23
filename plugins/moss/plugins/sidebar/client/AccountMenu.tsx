// The account's menu and the plan's ring at the sidebar's foot (the look reference of 2026-12-22): what is left of the plan in use, as the
// person's own coding apps say it, and the way to where it is told in full.
import { ChoiceMenu, type MenuItem } from "@waifucave/moss-plugin-sdk/choice-menu";
import type { RefObject } from "react";
import { IconChart, IconGear } from "./icons";
import { MenuPlace } from "./SessionMenu";
import { S } from "./strings";
import type { PlanUse } from "./types";

/** The reading that says most: the fullest window still running, of the plans MOSS can read. */
export function fullest(readings: readonly PlanUse[], now: number): PlanUse | undefined {
  return readings.filter((r) => r.resetsAt === undefined || r.resetsAt > now).sort((a, b) => b.usedPercent - a.usedPercent)[0];
}

/** `43% · resets Thu`; within a day, the hour. */
export function planLine(use: PlanUse, now: number): string {
  const pct = `${Math.round(use.usedPercent)}%`;
  if (use.resetsAt === undefined) return pct;
  const when = new Date(use.resetsAt).toLocaleString(undefined, use.resetsAt - now < 86_400_000 ? { hour: "numeric", minute: "2-digit" } : { weekday: "short" });
  return `${pct} · ${S.resets(when)}`;
}

export function PlanRing({ use, onOpen }: { use: PlanUse; onOpen: () => void }) {
  const part = Math.min(100, Math.max(0, use.usedPercent));
  const label = S.planUse(planLine(use, Date.now()));
  return (
    <button type="button" className="cl-sidebar__icon-button cl-sidebar__plan" aria-label={label} title={label} data-full={part >= 90 || undefined} onClick={onOpen}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <circle className="cl-sidebar__plan-ground" cx="8" cy="8" r="6.5" pathLength="100" />
        <circle className="cl-sidebar__plan-part" cx="8" cy="8" r="6.5" pathLength="100" strokeDasharray={`${part} 100`} transform="rotate(-90 8 8)" />
      </svg>
    </button>
  );
}

export function AccountMenu({ opener, name, use, onSettings, onUsage, onClose }: { opener: RefObject<HTMLButtonElement | null>; name: string; use?: PlanUse; onSettings: () => void; onUsage?: () => void; onClose: () => void }) {
  const items: MenuItem[] = [
    { id: "settings", label: S.settings, action: true, icon: <IconGear />, onPick: onSettings },
    ...(onUsage === undefined ? [] : [{ id: "usage", label: S.usage, action: true, icon: <IconChart />, onPick: onUsage, ...(use === undefined ? {} : { value: planLine(use, Date.now()) }) }]),
  ];
  return (
    <MenuPlace opener={opener} beside=".cl-sidebar__footer" width={280}>
      <ChoiceMenu label={S.account(name)} side="start" sections={[{ items }]} opener={opener} onClose={onClose} />
    </MenuPlace>
  );
}
