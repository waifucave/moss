import { createElement, type ComponentPropsWithRef } from "react";

/** Use the actual control as the material. Adding a containing layer would
 * change drag regions, stacking and the visibility of embedded frames. */
export type UltraThinMaterialProps = (
  | ({ as?: "div" } & ComponentPropsWithRef<"div">)
  | ({ as: "nav" | "header" } & ComponentPropsWithRef<"header">)
) & { surface: "sidebar" | "bar" | "composer"; underlay?: boolean };

/** The SDK sheet supplies the paint. The host chooses when a surface floats
 * and whether to put its paint on the element or an empty pseudo-element. */
export function UltraThinMaterial({ as = "div", surface, underlay, ...props }: UltraThinMaterialProps) {
  const control = createElement(as, { ...props, "data-moss-material": surface, "data-material-underlay": underlay || undefined });
  // An empty layer below the title can tone the log without filtering the
  // title itself or adding a containing block around the window's controls.
  return surface === "bar" ? <><div className="cl-title-tone" aria-hidden="true" />{control}</> : control;
}
