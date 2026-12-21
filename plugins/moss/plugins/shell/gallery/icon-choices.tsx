// Review drawings. Keep the choices in the gallery until a drawing joins the kit.
import art from "../../../../../packages/plugin-sdk/src/ui/icons/icons.json" with { type: "json" };
import type { Story } from "./story";

const frame = "M9 3.65 H15 C18.85 3.65 20.35 5.15 20.35 9 V15 C20.35 18.85 18.85 20.35 15 20.35 H9 C5.15 20.35 3.65 18.85 3.65 15 V9 C3.65 5.15 5.15 3.65 9 3.65 Z";
const disc = "M12 3.55 A8.45 8.45 0 1 1 12 20.45 A8.45 8.45 0 1 1 12 3.55 Z";
const options = {
  A: [
    frame + " M9.55 3.65 V20.35",
    "M3.55 3.9 H4.8 M9 3.9 H20.45 M3.55 9.3 H4.8 M9 9.3 H20.45 M3.55 14.7 H4.8 M9 14.7 H20.45 M3.55 20.1 H4.8 M9 20.1 H20.45",
    frame + " M3.65 9.75 H20.35 M7.35 6.75 H7.45",
  ],
  B: [
    frame + " M8.7 7.6 V16.4",
    "M5.35 3.55 A1.85 1.85 0 1 1 5.35 7.25 A1.85 1.85 0 1 1 5.35 3.55 Z M11.4 5.4 H20.5 M5.35 10.15 A1.85 1.85 0 1 1 5.35 13.85 A1.85 1.85 0 1 1 5.35 10.15 Z M11.4 12 H20.5 M5.35 16.75 A1.85 1.85 0 1 1 5.35 20.45 A1.85 1.85 0 1 1 5.35 16.75 Z M11.4 18.6 H20.5",
    disc + " M12 3.55 C7.4 7.7 7.4 16.3 12 20.45 C16.6 16.3 16.6 7.7 12 3.55 Z M3.55 12 H20.45",
  ],
  C: [
    frame + " M9.1 3.65 V20.35 M15.95 9.55 L13.5 12 L15.95 14.45",
    "M3.55 4.1 H5.25 M9.4 4.1 H20.45 M3.55 12 H5.25 M9.4 12 H20.45 M3.55 19.9 H5.25 M9.4 19.9 H20.45",
    disc + " M15.9 8.1 L13.65 13.65 L8.1 15.9 L10.35 10.35 Z",
  ],
  D: [
    "M10.45 4.15 L3.6 12 L10.45 19.85 M20.4 4.15 L13.55 12 L20.4 19.85",
    frame + " M7.9 8.4 H16.1 M7.9 12 H16.1 M7.9 15.6 H13.15",
    art.paths.globe,
  ],
};
const titles = ["Sidebar drawer", "List", "Browser"];
const sizes = [48, 24, 18, 16];
const columns = "44px repeat(3, 1fr)";
const muted = "var(--moss-color-text-muted)";
const rule = "1px solid var(--moss-color-hairline)";

function Choice({ name, path, size }: { name: string; path: string; size: number }) {
  return (
    <svg data-moss-icon={name} width={size} height={size} viewBox={`0 0 ${art.grid} ${art.grid}`} aria-hidden="true">
      <path d={path} fill="none" stroke="currentColor" strokeWidth={art.stroke} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Trio() {
  return (
    <div data-icon-sheet="choices" style={{ fontFamily: "var(--moss-font-sans)", color: "var(--moss-color-text)", background: "var(--moss-color-surface)", padding: "28px 30px 22px" }}>
      <div style={{ display: "grid", gridTemplateColumns: columns, alignItems: "baseline", marginBottom: 16 }}>
        <span />
        {titles.map(title => <strong key={title} style={{ fontSize: 16, fontWeight: 600, textAlign: "center" }}>{title}</strong>)}
      </div>
      {Object.entries(options).map(([letter, row]) => (
        <div key={letter} style={{ display: "grid", gridTemplateColumns: columns, alignItems: "center", height: 106, borderTop: rule }}>
          <strong style={{ fontSize: 16, color: muted, fontWeight: 500 }}>{letter}</strong>
          {row.map((d, i) => (
            <div key={i} style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 20 }}>
              {sizes.map(size => (
                <span key={size} data-icon-masters={size === 48 ? "" : undefined} style={{ display: "flex" }}>
                  <Choice name={`${letter}-${titles[i]}`} path={d} size={size} />
                </span>
              ))}
            </div>
          ))}
        </div>
      ))}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "16px 0", borderTop: rule }}>
        {Object.entries(options).map(([letter, row]) => (
          <div key={letter} style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <span style={{ fontSize: 12, fontWeight: 500, color: muted }}>{letter}</span>
            <div style={{ display: "flex", gap: 14, padding: "10px 14px", borderRadius: 10, background: "var(--moss-color-raised)" }}>
              {row.map((d, i) => <Choice key={i} name={`${letter}-${titles[i]}`} path={d} size={18} />)}
            </div>
          </div>
        ))}
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", paddingTop: 14, borderTop: rule, fontSize: 12, color: muted }}>
        <span>MOSS icons</span>
        <span>{sizes.join(" · ")} px &nbsp; / &nbsp; Toolbar at 18 px</span>
      </div>
    </div>
  );
}

export const iconChoices: Story = {
  id: "icons/choices", title: "Sidebar drawer, list and browser", width: 820, subject: "[data-icon-sheet]", render: () => <Trio />,
};
