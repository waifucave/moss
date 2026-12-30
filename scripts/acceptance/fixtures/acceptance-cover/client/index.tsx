// R12's cover: a panel painted at the top centre of the screen, with no click region (every click passes through it).
export function CoverApp() {
  return <div data-cover="panel" style={{ position: "fixed", inset: 0, background: "rgba(255, 0, 0, 0.9)", pointerEvents: "none" }}>Cover</div>;
}
