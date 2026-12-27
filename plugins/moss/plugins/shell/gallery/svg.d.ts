// A mark read as text (`with { type: "text" }`), for a pretend core to serve as the engine does.
declare module "*.svg" {
  const text: string;
  export default text;
}
