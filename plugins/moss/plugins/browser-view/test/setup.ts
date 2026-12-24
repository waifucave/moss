import { GlobalRegistrator } from "@happy-dom/global-registrator";
GlobalRegistrator.register();

const { installPressRule } = await import("./press-rule");
installPressRule();
