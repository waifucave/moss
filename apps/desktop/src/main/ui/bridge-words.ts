// What a page reads when a call of its own failed: the reason alone. Electron puts "Error invoking remote method '<channel>':" and the
// error's class name before every message that crosses to a page, and whatever shows the message showed a person those words too.
import { NOT_YET_ERROR } from "@waifucave/moss-plugin-sdk/ui/bridge";

/** The message without what the bridge put before it. A side that is still starting keeps its name: that is how a page knows to ask again. */
export function bridgeWords(message: string): string {
  const bare = message.replace(/^Error invoking remote method '[^']*':\s*/, "");
  return bare.startsWith(`${NOT_YET_ERROR}: `) ? bare : bare.replace(/^(?:[A-Za-z]*Error:\s*)+/, "");
}
