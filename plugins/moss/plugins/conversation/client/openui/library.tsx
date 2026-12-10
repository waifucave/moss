// The catalogue's components with their renderers, as react-lang's library: what the Renderer draws with. Same names,
// descriptions and schemas as `catalog.ts` (a test holds them equal), so the prompt a bot is given and what the view
// draws can't drift apart.
import "./no-devtools";
import { createLibrary, defineComponent } from "@openuidev/react-lang";
import { COMPONENTS, GROUPS, ROOT } from "./catalog";
import { RENDERERS } from "./components";

export const library = createLibrary({
  components: COMPONENTS.map((c) =>
    defineComponent({
      name: c.name,
      description: c.description,
      props: c.props,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      component: RENDERERS[c.name] as any,
    }),
  ),
  componentGroups: GROUPS,
  root: ROOT,
  id: "moss-visual-answers",
});
