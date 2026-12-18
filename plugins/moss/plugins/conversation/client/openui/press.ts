// Where a press inside a reply's interface goes: the host's send of the person's own message, as plain text. The
// conversation view provides it (`ConversationView`'s `onVisualPress`); `MarkdownText` takes it as `onAction`. No
// OpenUI code here, so a part can wire a press without loading the renderer.
import { createContext, useContext } from "react";

/** Sends `text` as the person's next message. Called only inside a real press (`isTrusted`), so a host that counts a
 *  send only within the person's own click (`useUserSend`) sees it there. */
export type VisualPress = (text: string) => void;

/** Whether the conversation's turn is still running. A reply's buttons wait for the TURN to end, not only for their own
 *  message to finish (a press mid-turn would be a message into the running turn). The conversation entry provides it. */
export const TurnLiveContext = createContext(false);

export const VisualPressContext = createContext<VisualPress | undefined>(undefined);

export function useVisualPress(): VisualPress | undefined {
  return useContext(VisualPressContext);
}
