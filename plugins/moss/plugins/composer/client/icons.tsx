import { iconComponent } from "@waifucave/moss-plugin-sdk/ui";

export const IconPlus = iconComponent("plus", 18, "cl-composer-icon");
/** In a menu's row, as wide as the signs of the other rows, so all the words begin on one line. */
export const IconPlusRow = iconComponent("plus", 16, "cl-composer-icon");
export const IconArrowUp = iconComponent("arrow-up", 16, "cl-composer-icon");
/** The square of the look reference: 12 wide, its corners 3. */
export const IconStop = () => <span className="cl-composer__square" aria-hidden="true" />;
export const IconMic = iconComponent("microphone", 18, "cl-composer-icon");
export const IconMicSmall = iconComponent("microphone", 17, "cl-composer-icon");
export const IconMicOff = iconComponent("microphone-off", 17, "cl-composer-icon");
export const IconSpeakerOff = iconComponent("mute", 17, "cl-composer-icon");
export const IconCross = iconComponent("close", 12, "cl-composer-icon");
/** Takes a session's own level back: the cross in its box. */
export const IconBack = iconComponent("close", 17, "cl-composer-icon");
export const IconFile = iconComponent("file", 16, "cl-composer-icon");
export const IconChevronRight = iconComponent("chevron-right", 14, "cl-composer-icon");
export const IconGauge = iconComponent("speed", 18, "cl-composer-icon");
export const IconChevronDown = iconComponent("chevron-down", 14, "cl-composer-icon");
export const IconBranch = iconComponent("branch", 16, "cl-composer-icon");
export const IconFolder = iconComponent("folder", 16, "cl-composer-icon");
export const IconAttach = iconComponent("paperclip", 16, "cl-composer-icon");
export const IconImage = iconComponent("image", 16, "cl-composer-icon");
export const IconModel = iconComponent("chip", 16, "cl-composer-icon");
export const IconPlugins = iconComponent("plugin", 16, "cl-composer-icon");
export const IconSlash = iconComponent("terminal", 16, "cl-composer-icon");
/** The Return key's sign, the same strokes as on the permission card's button. */
export const IconReturn = () => <svg className="cl-composer__return" width="14" height="14" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8.6 1.8v2.4a1.6 1.6 0 0 1-1.6 1.6H1.6M3.7 3.6 1.5 5.8l2.2 2.2" /></svg>;
export const IconCheck = iconComponent("check", 14, "cl-composer-icon");
export const IconMoon = iconComponent("moon", 16, "cl-composer-icon");
export const IconShield = iconComponent("shield", 16, "cl-composer-icon");
/** An environment's kind on the attached pill: a cloud computer, a phone, a headless server, else a computer with a screen. */
export const IconCloud = iconComponent("cloud", 16, "cl-composer-icon");
export const IconPhone = iconComponent("phone", 16, "cl-composer-icon");
export const IconServer = iconComponent("server", 16, "cl-composer-icon");
export const IconMonitor = iconComponent("monitor", 16, "cl-composer-icon");
