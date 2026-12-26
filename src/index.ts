// The Rust plugin for Matrix: runs rust-analyzer where the workspace is, for errors,
// completion, hover, go to definition, signature help, formatting and the outline.
import type { MatrixPluginAPI } from "./matrix";
import { RUST_ANALYZER } from "./rust-analyzer";

export function activate(api: MatrixPluginAPI) {
  api.languages.registerServer(RUST_ANALYZER);
}
