// The plugins' stylesheets are read as text (`with { type: "text" }`) by the layout rows that lay their cards out.
declare module "*.css" {
  const text: string;
  export default text;
}
