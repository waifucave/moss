// Standalone pages keep the two apps' styles, focus and scroll measurements independent.
import { createRoot } from "react-dom/client";
import { onCaughtError } from "../../../../../packages/app-release/src/reply-log";
import { conversationChrome, faceMotion, shardMotion } from "@waifucave/moss-plugin-sdk/ui";
import { BotList } from "../../../../../apps/moss/src/window/list/BotList";
import { Conversation } from "../../../../../apps/moss/src/window/conversation/Conversation";
import { Bell } from "../../../../../apps/moss/src/window/Bell";
import { SideButton } from "../../../../../apps/moss/src/window/SideStrip";
import type { BotRow, Message, MossBridge } from "../../../../../apps/moss/src/shared/view";
import { at, bot, user } from "../../conversation/gallery/fixtures";
import { installOwnIcons } from "./own-icons";
import { installPluginAssetRewrite } from "./plugin-assets";
import { CodeConversation } from "./screens";
import { NOW } from "./world";
import { sample } from "./throw-reader";

Date.now = () => NOW;
faceMotion.calm = shardMotion.calm = true;
installOwnIcons();
installPluginAssetRewrite();
const isCode = location.pathname.endsWith("chrome-code.html");
document.documentElement.dataset.theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
if (!isCode) document.documentElement.setAttribute("data-translucent", "");
const turns = [
  "What would you put on the first page of the garden journal?",
  "Start with a small map of the beds. Leave a line under each name for the sowing date and the first signs of growth. A photograph from the same spot every week makes it easy to compare changes.",
  "Can we keep the notes and photos together?",
  "Yes. Each entry can hold a photograph, a date and a few lines about watering or new growth. The list can show the latest note beside a small preview.",
  "How should the calendar handle plants that need two different reminders?",
  "Keep each reminder separate. For the tomatoes, check the soil every morning and feed them every other Friday. Both reminders can open the same plant record.",
  "What happens when I move a plant?",
  "Record the new bed on the day of the move. Older entries keep the original location, so you can still compare how the plant did in each spot.",
  "I found a notebook from last year. Which details are worth copying over?",
  "Keep the first and last harvest dates, notes about pests, and anything you would do differently. One useful sentence per crop is plenty.",
  "The peas did really well on the back fence. Can we mark that on the map?",
  "Yes. I’d label the fence and put a short note beside the pea bed. That gives you a place to record the height of the support and when the vines reached the top.",
  "What would a weekly entry look like?",
  "Monday, north bed. The first beans have sprouted. Two empty spots near the gate. Check those again on Thursday before sowing more.",
  "Could we keep a separate list of seeds I need to order?",
  "A small list at the back would work. Add the variety, how much is left and the month you plan to sow it. Leave space beside each entry for the bed you’ve chosen. Before you order the seeds, look back at last year’s notes to see which varieties grew well and which ones you’d like to replace.",
  "What should I photograph this afternoon?",
  "Take one wide picture of each bed, then a close-up of the first blossoms. A label in the corner makes it easier to match the photos to your notes later.",
  "Can I share just the herb bed with my neighbour?",
  "Choose the herb bed and export its entries for this season. You can leave out the rest of the map and your shopping list.",
  "How do I keep track of the cuttings on the windowsill?",
  "Give the tray a name and number its rows. Add a date when you take each cutting and another when it starts showing new growth.",
];
const messages: Message[] = Array.from({ length: 64 }, (_, i) => ({
  id: String(i), from: i % 2 ? "bot" : "user", text: turns[i % turns.length]!, at: at(0, 10, i),
}));
if (location.search === "?reply-catch") {
  messages[60]!.text = "What would a weekly entry look like?";
  messages[61]!.text = sample;
  messages[62]!.text = "Can we keep a list of the seeds I need to order, too?";
  messages[63]!.text = "Yes. I’ll keep the **seed list** on the last page, beside the map.";
  messages.splice(0, 58);
}
const bots: BotRow[] = ["Fern", "Maple", "Cedar", "Pip"].map((name, i) => ({
  id: name, name, mood: i === 0 ? "done" : "idle", unread: false, last: { from: "bot", text: turns[2 * i + 1]!, at: at(0, 11 - i, 3) },
}));
const noop = () => {};
if (!isCode) window.moss = {
  onMessage: () => noop, markRead: noop, conversation: async () => ({ messages, hasMore: false }),
} as unknown as MossBridge;
const root = document.getElementById("root")!;
createRoot(root, { onCaughtError }).render(isCode
  ? <CodeConversation items={messages.map(m => (m.from === "bot" ? bot : user)(m.at, m.text))} />
  : <div className="window">
      <BotList view={{ bots, cards: [], connection: { kind: "connected" }, pieces: {} }} page={{ bot: "Fern" }} onPage={noop} />
      <div className="middle"><Conversation bot={bots[0]!} cards={[]} panelOpen={false} onSettings={noop} onPanel={noop}
        corner={<><Bell cards={[]} bots={bots} /><SideButton open={false} onOpen={noop} /></>} /></div>
    </div>);

document.addEventListener("bar-weight", event => {
  const target = root.querySelector<HTMLElement>(".conversation, .cl-window")!;
  const weight = (event as CustomEvent<string>).detail === "thin" ? "thin" : "ultra-thin";
  for (const [key, value] of Object.entries(conversationChrome(weight))) target.style.setProperty(key, String(value));
});
