// Review drawings. Keep the choices in the gallery until a drawing joins the kit.
import art from "../../../../../packages/plugin-sdk/src/ui/icons/icons.json" with { type: "json" };
import type { Story } from "./story";

const options = {
  A: [
    "M5.35 4 A1.85 1.85 0 1 1 5.35 7.7 A1.85 1.85 0 1 1 5.35 4 Z M11.4 5.85 H20.5 M5.35 16.3 A1.85 1.85 0 1 1 5.35 20 A1.85 1.85 0 1 1 5.35 16.3 Z M11.4 18.15 H20.5",
    "M17.05 3.8 L13.7 7.15 L16.85 10.3 L20.2 6.95 C21.8 11.7 18.15 15.5 13.65 14.35 L8.55 19.45 C5.6 22.4 1.6 18.4 4.55 15.45 L9.65 10.35 C8.5 5.85 12.3 2.2 17.05 3.8 Z M6.5 17.5 L6.7 17.3",
  ],
  B: [
    "M6 3.65 A2.5 2.5 0 1 1 6 8.65 A2.5 2.5 0 1 1 6 3.65 Z M12.45 6.15 H20.5 M6 15.35 A2.5 2.5 0 1 1 6 20.35 A2.5 2.5 0 1 1 6 15.35 Z M12.45 17.85 H20.5",
    "M3.4 10.6 Q3.4 6.75 7.3 6.75 H16.7 Q20.6 6.75 20.6 10.6 V16.55 Q20.6 20.4 16.7 20.4 H7.3 Q3.4 20.4 3.4 16.55 Z M8.1 6.75 V5.75 Q8.1 3.45 10.5 3.45 H13.5 Q15.9 3.45 15.9 5.75 V6.75 M3.4 12.65 H20.6 M12 11.4 V14.8",
  ],
  C: [
    "M6.7 3.45 A3.2 3.2 0 1 1 6.7 9.85 A3.2 3.2 0 1 1 6.7 3.45 Z M13.7 6.65 H20.5 M6.7 14.15 A3.2 3.2 0 1 1 6.7 20.55 A3.2 3.2 0 1 1 6.7 14.15 Z M13.7 17.35 H20.5",
    "M7.3 3.65 H6.6 Q3.5 3.65 3.5 6.9 V17.1 Q3.5 20.35 6.6 20.35 H7.3 M16.7 3.65 H17.4 Q20.5 3.65 20.5 6.9 V17.1 Q20.5 20.35 17.4 20.35 H16.7 M12 7.2 Q12.85 11.15 16.8 12 Q12.85 12.85 12 16.8 Q11.15 12.85 7.2 12 Q11.15 11.15 12 7.2 Z",
  ],
  D: [
    "M6 4 A2.5 2.5 0 1 1 6 9 A2.5 2.5 0 1 1 6 4 Z M12.45 4.65 H20.5 M12.45 8.35 H17 M6 15 A2.5 2.5 0 1 1 6 20 A2.5 2.5 0 1 1 6 15 Z M12.45 15.65 H20.5 M12.45 19.35 H17",
    "M9.7 3.5 H14.3 Q16.55 3.5 17.8 5.6 L20.35 10.05 Q21.45 12 20.35 13.95 L17.8 18.4 Q16.55 20.5 14.3 20.5 H9.7 Q7.45 20.5 6.2 18.4 L3.65 13.95 Q2.55 12 3.65 10.05 L6.2 5.6 Q7.45 3.5 9.7 3.5 Z M12 8.6 A3.4 3.4 0 1 1 12 15.4 A3.4 3.4 0 1 1 12 8.6 Z",
  ],
};
const titles = ["List", "Tools"];
const sizes = [48, 24, 18, 16];
const columns = "44px repeat(2, 1fr) 218px";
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
    <div data-icon-sheet="choices" style={{ fontFamily: "var(--moss-font-sans)", color: "var(--moss-color-text)", background: "var(--moss-color-surface)", padding: "28px 30px 22px" }}>
      <div style={{ display: "grid", gridTemplateColumns: columns, alignItems: "baseline", marginBottom: 16 }}>
        <span />
        {[...titles, "Toolbar · 18 px"].map(title => <strong key={title} style={{ fontSize: 16, fontWeight: 600, textAlign: "center" }}>{title}</strong>)}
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
          <div style={{ display: "flex", gap: 14, padding: "10px 14px", borderRadius: 10, background: "var(--moss-color-raised)", justifySelf: "center" }}>
            <Choice name="sidebar" path={art.paths.sidebar} size={18} />
            <Choice name={letter + "-list"} path={row[0]!} size={18} />
            <Choice name="browser" path={art.paths.browser} size={18} />
            <Choice name={letter + "-tools"} path={row[1]!} size={18} />
          </div>
        </div>
      ))}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", paddingTop: 14, borderTop: rule, fontSize: 12, color: muted }}>
        <span>MOSS icons</span>
        <span>{sizes.join(" · ")} px</span>
      </div>
    </div>
  );
}

export const iconChoices: Story = {
  id: "icons/list-tools", title: "Two-row lists and tool calls", width: 820, subject: "[data-icon-sheet]", render: () => <Choices />,
};
