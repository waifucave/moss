// The real guides need different window styles and bridges. Each story gets its own
// document. Only the gallery's fixture entry is loaded, never an Electron preload.
import type { Story } from "./story";

const common = ["welcome", "providers", "more", "models", "advanced", "sign", "key", "local", "model", "level", "sandbox", "inherit", "join", "relay"];
export const guideStories: Story[] = (["bot", "code"] as const).flatMap(app =>
  [...common, ...(app === "bot" ? ["done", "face", "devices"] : ["shard", "project"])].map(step => {
    const title = (app === "bot" ? "MOSS" : "MOSS Code") + " · " + step;
    return {
      id: `daybreak/${app}-${step}`, title, width: 1000, height: 710, subject: ".guide-frame",
      render: () => <iframe className="guide-frame" loading="lazy" title={title} src={`guide-${app}.html?step=${step}`} />,
    };
  }));
