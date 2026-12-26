// What the person can make new, as coloured tiles: a picture of the kind on its own ground, its name under it. The same picture in the same
// colour stands before the kind in a menu.
import type { CSSProperties, ReactNode } from "react";
import { MossIcon, type MossIconName } from "@waifucave/moss-plugin-sdk/ui";

interface Make { icon: MossIconName; ground: string; ink: string; /** A few loose lines behind the picture, on a field of 120 by 84. */ lines: string }
/** By the ending of the file it makes. */
const MAKES: Readonly<Record<string, Make>> = {
  whiteboard: { icon: "board", ground: "light-dark(#FAE9BA, #553F12)", ink: "light-dark(#885909, #F6CF7A)", lines: "M-3 15h32v29H-3M91 46h32v30H91zM11 44v20h26M90 13h18v18M78 26l12-13" },
  datapage: { icon: "chart", ground: "light-dark(#D5EAE1, #194A3B)", ink: "light-dark(#1C644F, #A3DDC6)", lines: "M8 80V52h12v28M26 80V32h12v48M84 80V22h12v58M102 80V6h12v74M-2 80h126" },
  docx: { icon: "file", ground: "light-dark(#D3EDE9, #0A4F4A)", ink: "light-dark(#0F6F67, #97E0D6)", lines: "M12 26c4 16 6 30 12 30s8-22 14-20 4 26 10 26M76 62c8 6 10-22 16-24s6 28 12 28 6-14 20-20M-4 80c10-6 24 8 38-2" },
  pptx: { icon: "presenter-view", ground: "light-dark(#FBE0CF, #612504)", ink: "light-dark(#A8480F, #FABB9B)", lines: "M-4 44C20 38 44 34 70 32M-4 58c30-4 62-6 90-4 8 1 8 10 9 34M14 74h46M14 78h46" },
  xlsx: { icon: "sheet", ground: "light-dark(#D5EFD6, #0B4F10)", ink: "light-dark(#23762B, #99E194)", lines: "M9 0v74M45 0v74M80 0v74M-4 18h108M-4 48h108" },
  svg: { icon: "vector", ground: "light-dark(#F9DAE7, #621737)", ink: "light-dark(#A92F69, #FCB2D0)", lines: "M-4 50h30v30H-4M26 66C54 62 74 44 106 20M88 22l20-6 2 20" },
  figcraft: { icon: "design", ground: "light-dark(#E3DDFB, #382682)", ink: "light-dark(#5B40C2, #D2C6FF)", lines: "M8 10h12v12H8zM94 6h12v12H94zM10 66h12v12H10zM20 15l74-3M14 22l1 44M100 18l2 46M22 71l70-4" },
};

/** The picture of a kind in its colour, for a menu's row. */
export function MakeMark({ makes, size = 16 }: { makes: string; size?: number }) {
  const m = MAKES[makes];
  return <span style={{ display: "inline-flex", flex: "none", color: m?.ink }} aria-hidden="true"><MossIcon name={m?.icon ?? "file"} size={size} /></span>;
}

export function MakeTiles({ title, makes, onMake, end }: { title: string; /** `makes`: the ending of the file it makes. */ makes: readonly { id: string; title: string; makes: string }[]; onMake(id: string): void; /** After the last tile. */ end?: { label: string; icon: ReactNode; onPick(): void } }) {
  return (
    <section className="cl-page__makes" aria-label={title}>
      <h2 className="cl-page__makes-title">{title}</h2>
      <div className="cl-page__tiles">
        {makes.map((m) => {
          const look = MAKES[m.makes];
          return (
            <button key={m.id} type="button" className="cl-page__make" onClick={() => onMake(m.id)}>
              <span className="cl-page__tile" style={{ background: look?.ground, color: look?.ink } as CSSProperties} aria-hidden="true">
                {look !== undefined && <svg className="cl-page__tile-lines" viewBox="0 0 120 84" preserveAspectRatio="xMidYMid slice" focusable="false"><path d={look.lines} /></svg>}
                <MossIcon name={look?.icon ?? "file"} size={40} />
              </span>
              <span className="cl-page__make-name">{m.title}</span>
            </button>
          );
        })}
        {end !== undefined && <button type="button" className="cl-page__tile" data-end="" aria-label={end.label} title={end.label} onClick={end.onPick}>{end.icon}</button>}
      </div>
    </section>
  );
}
