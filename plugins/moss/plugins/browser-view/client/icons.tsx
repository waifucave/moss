import { iconComponent, MossIcon } from "@waifucave/moss-plugin-sdk/ui";

export const IconBack = iconComponent("arrow-left", 18, "cl-browser-icon");
export const IconForward = iconComponent("arrow-right", 18, "cl-browser-icon");
export const IconReload = iconComponent("refresh", 18, "cl-browser-icon");
export const IconPlus = iconComponent("plus", 18, "cl-browser-icon");
export const IconPointer = iconComponent("pointer", 18, "cl-browser-icon");
export const IconPen = iconComponent("pencil", 18, "cl-browser-icon");
export const IconBox = iconComponent("square", 18, "cl-browser-icon");
export const IconText = iconComponent("type", 18, "cl-browser-icon");
export const IconDevice = iconComponent("phone", 18, "cl-browser-icon");
export const IconRotate = iconComponent("rotate-device", 18, "cl-browser-icon");
export const IconStop = iconComponent("close", 18, "cl-browser-icon");

// Rows: a tab, and a line of text.
export const IconGlobe = iconComponent("browser", 16, "cl-browser-icon");
export const IconClose = iconComponent("close", 14, "cl-browser-icon");
export const IconAlert = iconComponent("alert", 16, "cl-browser-icon");
export const IconPause = iconComponent("pause", 16, "cl-browser-icon");
export const IconScreen = iconComponent("monitor", 16, "cl-browser-icon");
export const IconHeld = iconComponent("hand", 14, "cl-browser-icon");
export const IconMore = iconComponent("more", 18, "cl-browser-icon");
/** On an empty page, and one that didn't load. */
export const IconPage = iconComponent("browser", 27, "cl-browser-icon");
/** A tab's spinner while its page loads; the stylesheet turns it. */
export const IconLoading = () => <MossIcon name="spinner" size={16} className="cl-browser-icon" data-spin="" />;
