// Remote control of this computer's screen from another of the person's devices (protocol `screen.ts`).
export { screenBinaryName, bundledScreenBinary, screenHelperFor, type ScreenHelperChoice } from "./binary";
export { ScreenHost, ScreenError, DEFAULT_SCREEN_TUNING, windowOf, LineReader, type ScreenHostOptions, type ScreenSessionInfo, type ScreenTuning, type ScreenErrorCode, type WatchAnswer } from "./host";
export { HelperClient, HelperError, type HelperIo, type HelperProcess, type SpawnHelper, type ScreenHelperStart } from "./helper";
export { screenMethodHandlers, type ScreenMethodOptions } from "./methods";
export { mountScreen, type MountScreenOptions, type MountedScreen } from "./mount";
export { screenPartApp } from "./part";
export { encodeScreenAck, ScreenAckReader } from "./ack";
export { encodeControl, encodeWire, peekFrame, WireReader, WIRE_CONTROL, WIRE_VIDEO } from "./wire";
export { ScreenRemote, ScreenRemoteError, FrameSplitter, encodeJsonFrame, type ScreenRemoteOptions } from "./remote";
export { screenRemoteHandlers } from "./remote-methods";
export { RemoteHubPorts, screenStreamOffer } from "./hub-port";
export { readDesktopSession, desktopSessionFrom, parseShowEnvironment, NO_DESKTOP_SESSION, DESKTOP_SESSION_VARS, type DesktopSession } from "./desktop-session";
export { fileRestoreTokenStore, memoryRestoreTokenStore, restoreTokenPath, validRestoreToken, RESTORE_TOKEN_MAX, type RestoreTokenStore } from "./restore-token";
