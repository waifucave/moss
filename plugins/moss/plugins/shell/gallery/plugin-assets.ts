// A plugin's own picture is the app's `/_t/<plugin>/<path>` route, which the gallery's static page has no server for. The built page
// carries the pictures its stories use as files beside index.html (`plugin-assets/<plugin>/<path>`, copied by build.ts), and an
// `<img>`'s `src` in that route is pointed there as it is set, before the browser asks for it. OpenSky's comes by the app's `/_icon/<id>` route, as it
// has no UI of its own.

/** Where the built page keeps a plugin's picture: `/_t/<plugin>/<path>` becomes `plugin-assets/<plugin>/<path>`, the `/` in a plugin's id a `-`; any other value as it is. */
export function pluginAssetSrc(value: string): string {
  if (value === "/_icon/moss%2Fopensky") return "plugin-assets/moss-opensky/assets/icon.png";
  return value.startsWith("/_t/") ? `plugin-assets/${value.slice(4).replace(/^([^/%]+)%2F/i, "$1-")}` : value;
}

/** The rewrite for every way React gives an image its `src`: `setAttribute` (when it makes the element) and the `src` property (at mount). */
export function installPluginAssetRewrite(): void {
  const setAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (this: Element, name: string, value: string) {
    return setAttribute.call(this, name, this instanceof HTMLImageElement && name === "src" ? pluginAssetSrc(value) : value);
  };
  // React 19 sets `src` a second time at mount, as a property (`instance.src = …`), which does not pass through `setAttribute`.
  const own = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
  if (own?.get !== undefined && own.set !== undefined) {
    const { get, set } = own;
    Object.defineProperty(HTMLImageElement.prototype, "src", { ...own, set(this: HTMLImageElement, value: string) { set.call(this, pluginAssetSrc(String(value))); }, get });
  }
}
