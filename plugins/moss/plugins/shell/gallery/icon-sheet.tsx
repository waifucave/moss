import { MossIcon, mossIconNames } from "../../../../../packages/plugin-sdk/src/ui/icons";
import type { Story } from "./story";

// Keep the large drawings free of boxes. The second pass puts the same silhouettes side by side at the
// sizes used by the desktop controls, the mobile controls and the session picker.
const sizes = [12, 14, 15, 16, 17, 18, 20, 24, 26, 28];
const muted = "var(--moss-color-text-muted)";
const rule = "1px solid var(--moss-color-hairline)";

function Sheet() {
  const columns = Math.ceil(mossIconNames.length / Math.ceil(mossIconNames.length / 7));
  return (
    <div data-icon-sheet="objects" style={{ fontFamily: "var(--moss-font-sans)", color: "var(--moss-color-text)", background: "var(--moss-color-surface)", padding: "24px 28px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", paddingBottom: 16, borderBottom: rule }}>
        <strong style={{ fontSize: 18, fontWeight: 600 }}>MOSS icons</strong>
        <span style={{ fontSize: 12, color: muted }}>48 px</span>
      </div>
      <div data-icon-masters="" style={{ display: "grid", gridTemplateColumns: `repeat(${columns}, 1fr)`, rowGap: 22, padding: "24px 0" }}>
        {mossIconNames.map(name => (
          <div key={name} style={{ display: "grid", justifyItems: "center", gap: 8 }}>
            <MossIcon name={name} size={48} />
            <span style={{ fontSize: 12, textTransform: "capitalize", color: muted }}>{name}</span>
          </div>
        ))}
      </div>
      <div style={{ borderTop: rule, paddingTop: 12 }}>
        {sizes.map(size => (
          <div key={size} style={{ display: "grid", gridTemplateColumns: `40px repeat(${mossIconNames.length}, 1fr)`, alignItems: "center", justifyItems: "center", height: 36 }}>
            <span style={{ justifySelf: "start", fontSize: 12, fontVariantNumeric: "tabular-nums", color: muted }}>{size} px</span>
            {mossIconNames.map(name => <MossIcon key={name} name={name} size={size} />)}
          </div>
        ))}
      </div>
    </div>
  );
}

export const iconSheet: Story = {
  id: "icons/objects", title: "MOSS icons", width: 744, subject: "[data-icon-sheet]", render: () => <Sheet />,
};
