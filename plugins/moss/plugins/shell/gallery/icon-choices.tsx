// Study only. The drawer, list and browser are the selected drawings from the kit.
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import art from "../../../../../packages/plugin-sdk/src/ui/icons/icons.json" with { type: "json" };
import type { Story } from "./story";

const options = {
  A: "M6.15 3.5 A2.65 2.65 0 1 1 6.15 8.8 A2.65 2.65 0 1 1 6.15 3.5 Z M17.85 3.5 A2.65 2.65 0 1 1 17.85 8.8 A2.65 2.65 0 1 1 17.85 3.5 Z M6.15 15.2 A2.65 2.65 0 1 1 6.15 20.5 A2.65 2.65 0 1 1 6.15 15.2 Z M17.85 15.2 A2.65 2.65 0 1 1 17.85 20.5 A2.65 2.65 0 1 1 17.85 15.2 Z M8.024 15.976 L15.976 8.024",
  B: "M6.65 3.45 A3.2 3.2 0 1 1 6.65 9.85 A3.2 3.2 0 1 1 6.65 3.45 Z M17.35 3.45 A3.2 3.2 0 1 1 17.35 9.85 A3.2 3.2 0 1 1 17.35 3.45 Z M6.65 14.15 A3.2 3.2 0 1 1 6.65 20.55 A3.2 3.2 0 1 1 6.65 14.15 Z M17.35 14.15 A3.2 3.2 0 1 1 17.35 20.55 A3.2 3.2 0 1 1 17.35 14.15 Z M8.913 15.087 L15.087 8.913",
  C: "M6.25 3.5 A2.75 2.75 0 1 1 6.25 9 A2.75 2.75 0 1 1 6.25 3.5 Z M17.75 3.5 A2.75 2.75 0 1 1 17.75 9 A2.75 2.75 0 1 1 17.75 3.5 Z M6.25 15 A2.75 2.75 0 1 1 6.25 20.5 A2.75 2.75 0 1 1 6.25 15 Z M17.75 15 A2.75 2.75 0 1 1 17.75 20.5 A2.75 2.75 0 1 1 17.75 15 Z M8.97 17.75 C14.15 17.75 9.85 6.25 15.03 6.25",
  D: "M6.05 3.5 A2.55 2.55 0 1 1 6.05 8.6 A2.55 2.55 0 1 1 6.05 3.5 Z M17.95 3.5 A2.55 2.55 0 1 1 17.95 8.6 A2.55 2.55 0 1 1 17.95 3.5 Z M6.05 15.4 A2.55 2.55 0 1 1 6.05 20.5 A2.55 2.55 0 1 1 6.05 15.4 Z M17.95 15.4 A2.55 2.55 0 1 1 17.95 20.5 A2.55 2.55 0 1 1 17.95 15.4 Z M8.6 6.05 H15.4 M16.15 7.85 L7.85 16.15 M8.6 17.95 H15.4",
  E: "M6.3 3.45 A2.85 2.85 0 1 1 6.3 9.15 A2.85 2.85 0 1 1 6.3 3.45 Z M17.7 14.85 A2.85 2.85 0 1 1 17.7 20.55 A2.85 2.85 0 1 1 17.7 14.85 Z M14.7 5.85 Q14.7 3.45 17.1 3.45 H18.15 Q20.55 3.45 20.55 5.85 V6.9 Q20.55 9.3 18.15 9.3 H17.1 Q14.7 9.3 14.7 6.9 Z M3.45 17.1 Q3.45 14.7 5.85 14.7 H6.9 Q9.3 14.7 9.3 17.1 V18.15 Q9.3 20.55 6.9 20.55 H5.85 Q3.45 20.55 3.45 18.15 Z M8.7 15.3 L15.3 8.7",
  F: "M6.2 3.5 A2.7 2.7 0 1 1 6.2 8.9 A2.7 2.7 0 1 1 6.2 3.5 Z M17.8 3.5 A2.7 2.7 0 1 1 17.8 8.9 A2.7 2.7 0 1 1 17.8 3.5 Z M6.2 15.1 A2.7 2.7 0 1 1 6.2 20.5 A2.7 2.7 0 1 1 6.2 15.1 Z M17.8 15.1 A2.7 2.7 0 1 1 17.8 20.5 A2.7 2.7 0 1 1 17.8 15.1 Z M8.9 6.2 H15.1 M6.2 8.9 V15.1 M8.9 17.8 H15.1",
};
const sizes = [48, 24, 18, 16];
const columns = "32px 260px 182px 190px";
const muted = "var(--moss-color-text-muted)";
const rule = "1px solid var(--moss-color-hairline)";

function Choice({ name, path, size }: { name: string; path: string; size: number }) {
  return (
    <svg data-moss-icon={name} width={size} height={size} viewBox={`0 0 ${art.grid} ${art.grid}`} aria-hidden="true">
      <path d={path} fill="none" stroke="currentColor" strokeWidth={art.stroke} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Choices() {
  return (
    <div data-icon-sheet="choices" style={{ fontFamily: "var(--moss-font-sans)", color: "var(--moss-color-text)", background: "var(--moss-color-surface)", padding: "24px 28px 16px" }}>
      <div style={{ display: "grid", gridTemplateColumns: columns, alignItems: "baseline", marginBottom: 16 }}>
        <span />
        <strong style={{ fontSize: 16, fontWeight: 600, textAlign: "center" }}>MOSS tools</strong>
        <span style={{ fontSize: 13, color: muted, textAlign: "center" }}>In a row · 16 px</span>
        <span style={{ fontSize: 13, color: muted, textAlign: "center" }}>Toolbar · 18 px</span>
      </div>
      {Object.entries(options).map(([letter, d]) => (
        <div key={letter} style={{ display: "grid", gridTemplateColumns: columns, alignItems: "center", height: 85, borderTop: rule }}>
          <strong style={{ fontSize: 16, color: muted, fontWeight: 500 }}>{letter}</strong>
          <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 23 }}>
            {sizes.map(size => (
              <span key={size} data-icon-masters={size === 48 ? "" : undefined} style={{ display: "flex" }}>
                <Choice name={letter} path={d} size={size} />
              </span>
            ))}
          </div>
          <div style={{ display: "flex", gap: 9, alignItems: "center", justifySelf: "center", fontSize: 14 }}>
            <Choice name={letter} path={d} size={16} />
            <span>Tools</span>
          </div>
          <div style={{ display: "flex", gap: 14, padding: "10px 14px", borderRadius: 10, background: "var(--moss-color-raised)", justifySelf: "center" }}>
            <MossIcon name="sidebar" size={18} />
            <MossIcon name="list" size={18} />
            <MossIcon name="browser" size={18} />
            <Choice name={letter} path={d} size={18} />
          </div>
        </div>
      ))}
      <div style={{ paddingTop: 12, borderTop: rule, fontSize: 12, color: muted }}>{sizes.join(" · ")} px</div>
    </div>
  );
}

export const iconChoices: Story = {
  id: "icons/tools", title: "Tools", width: 720, subject: "[data-icon-sheet]", render: () => <Choices />,
};
