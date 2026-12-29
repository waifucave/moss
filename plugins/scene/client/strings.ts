// Every string the 3D panel and the model preview show, in the window's language (locales/).
import { windowLanguage, windowWords } from "@waifucave/moss-plugin-sdk/ui";
import { UNREADABLE } from "../shared/contract";
import type { Shape } from "../shared/doc";
import en from "../locales/en.json" with { type: "json" };

export const t = windowWords(en.strings);

interface Place { by: string; at: number }
/** An environment's name and a time, as a sentence takes them; a build before the names told neither. */
const where = ({ by, at }: Place): { by: string; time: string } => ({
  by: by === "" ? t("scene.anotherEnvironment") : by,
  time: at > 0 ? new Date(at).toLocaleString(windowLanguage(), { dateStyle: "medium", timeStyle: "short" }) : t("scene.earlier"),
});

export const S = {
  get panel() { return t("scene.panel"); },
  get preview() { return t("scene.preview"); },
  get viewport() { return t("scene.viewport"); },
  get noScope() { return t("scene.noScope"); },
  get noGpu() { return t("scene.noGpu"); },
  loading: (n: number) => (n === 1 ? t("scene.loadingOne") : t("scene.loadingMany", { n })),
  get empty() { return t("scene.empty"); },
  get addLabel() { return t("scene.addLabel"); },
  get addPlaceholder() { return t("scene.addPlaceholder"); },
  shapes: {
    get box() { return t("scene.shapes.box"); },
    get sphere() { return t("scene.shapes.sphere"); },
    get cylinder() { return t("scene.shapes.cylinder"); },
    get cone() { return t("scene.shapes.cone"); },
    get torus() { return t("scene.shapes.torus"); },
    get plane() { return t("scene.shapes.plane"); },
    get capsule() { return t("scene.shapes.capsule"); },
  } satisfies Record<Shape, string>,
  get group() { return t("scene.group"); },
  get saveFailed() { return t("scene.saveFailed"); },
  tooBig: (mb: number) => t("scene.tooBig", { mb }),
  get fit() { return t("scene.fit"); },
  modes: {
    get translate() { return t("scene.modes.translate"); },
    get rotate() { return t("scene.modes.rotate"); },
    get scale() { return t("scene.modes.scale"); },
  },
  get tree() { return t("scene.tree"); },
  get remove() { return t("scene.remove"); },
  get clear() { return t("scene.clear"); },
  select: (name: string) => t("scene.select", { name }),
  hide: (name: string) => t("scene.hide", { name }),
  show: (name: string) => t("scene.show", { name }),
  get properties() { return t("scene.properties"); },
  get none() { return t("scene.none"); },
  get name() { return t("scene.name"); },
  get position() { return t("scene.position"); },
  get rotation() { return t("scene.rotation"); },
  get scaleField() { return t("scene.scaleField"); },
  axes: ["X", "Y", "Z"] as const,
  get visible() { return t("scene.visible"); },
  get material() { return t("scene.material"); },
  get color() { return t("scene.color"); },
  get noColor() { return t("scene.noColor"); },
  get metalness() { return t("scene.metalness"); },
  get roughness() { return t("scene.roughness"); },
  get opacity() { return t("scene.opacity"); },
  get resetMaterial() { return t("scene.resetMaterial"); },
  modelFailed: (name: string, why: string) => t("scene.modelFailed", { name, why }),
  notAModel: (name: string) => t("scene.notAModel", { name }),
  get openIn3d() { return t("scene.openIn3d"); },
  get addedTo3d() { return t("scene.addedTo3d"); },
  get previewFailed() { return t("scene.previewFailed"); },
  refused: (why: string): string => (why === UNREADABLE ? t("scene.unreadable") : why),
  removedOne: (name: string) => t("scene.removedOne", { name }),
  removedMany: (n: number) => t("scene.removedMany", { n }),
  both: (c: Place) => t("scene.both", where(c)),
  copy: (c: Place) => t("scene.copy", where(c)),
  get showOther() { return t("scene.showOther"); },
  get ok() { return t("scene.ok"); },
  get copies() { return t("scene.copies"); },
  elsewhere: (e: Place) => t("scene.elsewhere", where(e)),
  newerElsewhere: (e: Place) => t("scene.newerElsewhere", where(e)),
  get undo() { return t("scene.undo"); },
  get strokesGone() { return t("scene.strokesGone"); },
  get stillLoading() { return t("scene.stillLoading"); },
  notLoaded: (name: string) => t("scene.notLoaded", { name }),
  get nothing() { return t("scene.nothing"); },
  get noFilesPlugin() { return t("scene.noFilesPlugin"); },
  get callFailed() { return t("scene.callFailed"); },
};
