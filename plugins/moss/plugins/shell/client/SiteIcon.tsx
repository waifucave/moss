// A browser tab's picture: its site's own icon (`TabView.icon`, a data: URL the app made from the icon the page declares),
// else the tab type's icon. The site's icon is only ever an image (`<img src>`), never markup put in the page, so an SVG
// one runs nothing; and only a data: URL of an image type is drawn, so nothing is ever fetched from here.
import { useEffect, useState, type ReactNode } from "react";

/** A base64 data: URL of one of the icon types a tab may carry (the protocol's `TAB_ICON_TYPES`), within its cap. */
const DRAWN = /^data:image\/(?:png|x-icon|vnd\.microsoft\.icon|svg\+xml|gif|webp|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;
const DRAWN_MAX = 16 * 1024;

/** Whether the shell draws this as a site's icon. */
export const drawsSiteIcon = (icon: unknown): icon is string => typeof icon === "string" && icon.length <= DRAWN_MAX && DRAWN.test(icon);

/** The icon's size, as the shell's own icons are drawn. */
const SIZE = 18;

export function SiteIcon({ icon, fallback }: { icon: string | undefined; fallback: ReactNode }) {
  const [bad, setBad] = useState<string | undefined>(undefined);
  useEffect(() => setBad(undefined), [icon]);
  if (!drawsSiteIcon(icon) || bad === icon) return <>{fallback}</>;
  return (
    <img
      src={icon}
      alt=""
      aria-hidden="true"
      width={SIZE}
      height={SIZE}
      draggable={false}
      data-site-icon=""
      style={{ flex: "none", objectFit: "contain", borderRadius: 3 }}
      onError={() => setBad(icon)}
    />
  );
}
