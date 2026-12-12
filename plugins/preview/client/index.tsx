import type { Decoders } from "@waifucave/moss-plugin-sdk/screen-viewer";
export const screenDecoders: { current: () => Decoders } = { current: () => ({ decodeImage: async () => { throw new Error("not implemented"); } }) };
export function PreviewPanel(_p: { props: { session?: string } }) {
  return null;
}
