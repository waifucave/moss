// Every string the mesh-editing bar shows, in the window's language (locales/).
import { kitText as viewText, windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
import { t } from "../strings";
import type { SculptTool } from "./editor";

const count = (n: number): string => n.toLocaleString(windowLanguage());

export const E = {
  get edit() { return t("scene.mesh.edit"); },
  get bar() { return t("scene.mesh.bar"); },
  get part() { return t("scene.mesh.part"); },
  partOption: (name: string, tris: number, refusal?: string) => (refusal === undefined ? t("scene.mesh.partOption", { name, n: count(tris) }) : t("scene.mesh.partRefused", { name, n: count(tris), why: refusal })),
  get noMesh() { return t("scene.mesh.noMesh"); },
  get noParts() { return t("scene.mesh.noParts"); },
  get noView() { return t("scene.mesh.noView"); },
  modes: {
    get sculpt() { return t("scene.mesh.modes.sculpt"); },
    get paint() { return t("scene.mesh.modes.paint"); },
    get simplify() { return t("scene.mesh.modes.simplify"); },
  },
  get brush() { return t("scene.mesh.brush"); },
  tools: {
    get clay() { return t("scene.mesh.tools.clay"); },
    get brush() { return t("scene.mesh.tools.brush"); },
    get inflate() { return t("scene.mesh.tools.inflate"); },
    get smooth() { return t("scene.mesh.tools.smooth"); },
    get flatten() { return t("scene.mesh.tools.flatten"); },
    get pinch() { return t("scene.mesh.tools.pinch"); },
    get crease() { return t("scene.mesh.tools.crease"); },
    get drag() { return t("scene.mesh.tools.drag"); },
    get scale() { return t("scene.mesh.tools.scale"); },
  } satisfies Record<SculptTool, string>,
  get size() { return t("scene.mesh.size"); },
  get strength() { return t("scene.mesh.strength"); },
  get invert() { return t("scene.mesh.invert"); },
  get detail() { return viewText("moss.kit.scene.detail"); },
  get detailHint() { return t("scene.mesh.detailHint"); },
  get noSymmetry() { return t("scene.mesh.noSymmetry"); },
  get dragHint() { return t("scene.mesh.dragHint"); },
  get undo() { return t("scene.mesh.undo"); },
  get redo() { return t("scene.mesh.redo"); },
  get colour() { return t("scene.mesh.colour"); },
  get radius() { return t("scene.mesh.radius"); },
  get fill() { return t("scene.mesh.fill"); },
  get paintHint() { return t("scene.mesh.paintHint"); },
  get keep() { return t("scene.mesh.keep"); },
  get simplify() { return t("scene.mesh.simplify"); },
  triangles: (n: number) => t("scene.mesh.triangles", { n: count(Math.round(n)) }),
  get boolean() { return t("scene.mesh.boolean"); },
  get booleanNone() { return t("scene.mesh.booleanNone"); },
  get save() { return t("scene.mesh.save"); },
  get saveTitle() { return t("scene.mesh.saveTitle"); },
  get unsaved() { return t("scene.mesh.unsaved"); },
  savedAs: (name: string) => t("scene.mesh.savedAs", { name }),
  get saveFailed() { return t("scene.mesh.saveFailed"); },
  get working() { return t("scene.mesh.working"); },
};
