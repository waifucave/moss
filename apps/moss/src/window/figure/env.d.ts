// The renderers import their stylesheet as text.
declare module "*.css" {
  const text: string;
  export default text;
}
