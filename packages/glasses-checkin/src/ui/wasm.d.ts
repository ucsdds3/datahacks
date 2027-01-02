// Files imported for their URL with `with { type: "file" }` (Bun's file loader): WebAssembly, and Tesseract.js's
// worker script and core, which load in a Web Worker and so ship as files of their own, not in the bundle.
declare module "*.wasm" {
  const url: string;
  export default url;
}
declare module "tesseract.js/dist/worker.min.js" {
  const url: string;
  export default url;
}
declare module "tesseract.js-core/tesseract-core-simd-lstm.wasm.js" {
  const url: string;
  export default url;
}
