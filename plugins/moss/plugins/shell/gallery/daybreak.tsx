// The real guides need different window styles and bridges. Each story gets its own
// document. Only the gallery's fixture entry is loaded, never an Electron preload.
import type { Story } from "./story";

const common = ["welcome", "providers", "more", "models", "advanced", "sign", "key", "local", "model", "join"];
export const guideStories: Story[] = (["bot", "code"] as const).flatMap(app =>
  [...common, ...(app === "bot" ? ["face", "settings", "waits", "claude"] : ["shard", "bell"])].map(step => {
    const title = (app === "bot" ? "MOSS" : "MOSS Code") + " · " + step;
    return {
      id: `daybreak/${app}-${step}`, title, ...(step === "bell" ? { width: 520, height: 760 } : { width: 1000, height: 710 }), subject: ".guide-frame",
      render: () => {
        const source = `guide-${app}.html?step=${step}`;
        // During a shoot load only the guide being photographed, after the
        // interactive gallery checks have finished with keyboard focus.
        const shooting = new URLSearchParams(globalThis.location?.search).has("shoot");
        // The shooter assigns src itself. Don't also defer that navigation to
        // a viewport intersection on a long page of changing story heights.
        return <iframe className="guide-frame" loading={shooting ? "eager" : "lazy"} title={title} data-source={source} src={shooting ? undefined : source} />;
      },
    };
  }));
