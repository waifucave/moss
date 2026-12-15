// The catalogue's components with their renderers: the library OpenUI's Renderer draws with. Same names, descriptions
// and schemas as `catalog.ts` (a test holds them equal), so the prompt a bot is given and what the view draws can't
// drift apart.
//
// Built with lang-core's framework-generic `createLibrary` and `defineComponent` (react-lang's own are these plus a
// development-only registration for OpenUI's inspector, which reads `process.env` bare: in the app's window there is no
// `process`, and loading this file would fail). react-lang's `Library` is exactly this type with React renderers.
import "./no-devtools";
import { createLibrary, defineComponent } from "@openuidev/lang-core";
import type { ComponentRenderer } from "@openuidev/react-lang";
import { COMPONENTS, GROUPS, ROOT } from "./catalog";
import { RENDERERS } from "./components";

export const library = createLibrary<ComponentRenderer<any>>({
  components: COMPONENTS.map((c) =>
    defineComponent({
      name: c.name,
      description: c.description,
      props: c.props,
      component: RENDERERS[c.name] as unknown as ComponentRenderer<any>,
    }),
  ),
  componentGroups: GROUPS,
  root: ROOT,
  id: "moss-visual-answers",
});
