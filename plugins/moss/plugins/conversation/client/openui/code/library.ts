import "../no-devtools";
import { createLibrary, defineComponent } from "@openuidev/lang-core";
import type { ComponentRenderer } from "@openuidev/react-lang";
import { ROOT } from "../catalog";
import { RENDERERS } from "../components";
import { codeComponents, codeGroups } from "./catalog";
import { learningTools } from "./learning";
import { mediaTools } from "./media";
import { connectedTools } from "./connected";
import { localTools } from "./local";

export const codeRenderers: typeof RENDERERS = { ...RENDERERS, ...learningTools, ...mediaTools, ...connectedTools, ...localTools, };
export const codeLibrary = createLibrary<ComponentRenderer<any>>({
  components: codeComponents.map(c => defineComponent({
    name: c.name, description: c.description, props: c.props,
    component: codeRenderers[c.name] as ComponentRenderer<any>,
  })),
  componentGroups: codeGroups, root: ROOT, id: "moss-code-replies",
});
