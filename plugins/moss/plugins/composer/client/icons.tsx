import { iconComponent, MossIcon } from "@waifucave/moss-plugin-sdk/ui";

export const IconPlus = iconComponent("plus", 18, "cl-composer-icon");
export const IconArrowUp = iconComponent("arrow-up", 16, "cl-composer-icon");
export const IconStop = () => <MossIcon name="stop" className="cl-composer-icon" size={19} selected />;
export const IconMic = iconComponent("microphone", 18, "cl-composer-icon");
export const IconCross = iconComponent("close", 12, "cl-composer-icon");
/** Takes a session's own level back: the cross in its box. */
export const IconBack = iconComponent("close", 17, "cl-composer-icon");
export const IconFile = iconComponent("file", 16, "cl-composer-icon");
export const IconChevronRight = iconComponent("chevron-right", 14, "cl-composer-icon");
export const IconBranch = iconComponent("branch", 16, "cl-composer-icon");
export const IconFolder = iconComponent("folder", 16, "cl-composer-icon");
export const IconAttach = iconComponent("paperclip", 16, "cl-composer-icon");
export const IconImage = iconComponent("image", 16, "cl-composer-icon");
export const IconModel = iconComponent("chip", 16, "cl-composer-icon");
export const IconPlugins = iconComponent("plugin", 16, "cl-composer-icon");
export const IconSlash = iconComponent("terminal", 16, "cl-composer-icon");
export const IconCheck = iconComponent("check", 14, "cl-composer-icon");
export const IconMoon = iconComponent("moon", 16, "cl-composer-icon");
export const IconShield = iconComponent("shield", 16, "cl-composer-icon");
/** An environment's kind on the attached pill: a cloud computer, a phone, a headless server, else a computer with a screen. */
export const IconCloud = iconComponent("cloud", 16, "cl-composer-icon");
export const IconPhone = iconComponent("phone", 16, "cl-composer-icon");
export const IconServer = iconComponent("server", 16, "cl-composer-icon");
export const IconMonitor = iconComponent("monitor", 16, "cl-composer-icon");
