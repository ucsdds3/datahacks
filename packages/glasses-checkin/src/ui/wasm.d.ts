// WebAssembly files imported for their URL (Bun's file loader).
declare module "*.wasm" {
  const url: string;
  export default url;
}
