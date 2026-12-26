// How Matrix finds, starts and installs rust-analyzer.
import type { ServerSpec } from "./matrix";

/**
 * Where rustup puts its commands, which a login shell's PATH may lack: its own folder, and
 * Homebrew's, which isn't linked into the usual one. rust-analyzer runs cargo and rustc, and
 * finds them there too.
 */
const PATHS = ["$HOME/.cargo/bin", "/opt/homebrew/opt/rustup/bin", "/usr/local/opt/rustup/bin"];

/**
 * Starts the first rust-analyzer on PATH that runs. rustup has a command of that name even
 * when the project's toolchain is without rust-analyzer, and it only fails then, so each is
 * tried first. The check gets no input, as what comes in is already Matrix's first message
 * to the server. Else it is the stable toolchain's, run by its own path: through rustup,
 * the project would be compiled with that toolchain too. Nothing found exits as a missing
 * command does (127), so Matrix offers the install.
 */
export const LAUNCHER = [
  'runs() { [ -f "$1" ] && [ -x "$1" ] && "$1" --version </dev/null >/dev/null 2>&1; }',
  "set -f",
  "IFS=:",
  "for d in $PATH; do",
  '  if runs "$d/rust-analyzer"; then exec "$d/rust-analyzer"; fi',
  "done",
  "c=$(rustup which --toolchain stable rust-analyzer </dev/null 2>/dev/null)",
  'if runs "$c"; then exec "$c"; fi',
  "exit 127",
].join("\n");

/**
 * Installs rust-analyzer, and the standard library's source, which it reads: with rustup into
 * the project's toolchain, or into stable when that one has none; else, for a Rust from a
 * package manager, that one's packages; else with Rust itself, by rustup's installer, which
 * asks before it does anything. Matrix types it into a terminal, whose shell may be any, so
 * it is one line for sh, in single quotes, and so has none inside, nor a backslash or an
 * exclamation mark.
 */
export const INSTALL = `sh -c '${[
  "has() { command -v $1 >/dev/null 2>&1; }",
  `PATH=$PATH:${PATHS.join(":")}`,
  "s=sudo",
  'if [ "$(id -u)" = 0 ]; then s=; fi',
  'p="rust-analyzer rust-src"',
  'c="-c rust-analyzer -c rust-src"',
  "u=https://sh.rustup.rs",
  "if has rustup; then rustup component add $p || rustup toolchain install stable $c",
  "elif has cargo && has brew; then brew install rust-analyzer",
  "elif has cargo && has apt-get; then $s apt-get update; $s apt-get install -y $p",
  "elif has cargo && has dnf; then $s dnf install -y $p",
  "elif has cargo && has pacman; then $s pacman -S --needed $p",
  "elif has cargo && has apk; then $s apk add $p",
  "elif has curl; then curl -sSf $u | sh -s -- $c",
  "elif has wget; then wget -qO- $u | sh -s -- $c",
  'else echo "Neither curl nor wget is here. See https://rustup.rs" >&2; exit 1; fi',
].join("; ")}'`;

/** Where the container keeps what cargo builds, in a volume. */
const BUILD = "/var/cache/matrix-rust";

/**
 * Rust's own image, which has gcc for linking build scripts and macros, with rust-analyzer
 * and the parts of Rust it uses. rust-analyzer gets a name outside rustup, so it also runs in a
 * project that picks a toolchain without it. Docker gives a new volume the permissions its
 * folder has in the image, and any user may be the workspace's owner, so all may write.
 */
export const DOCKERFILE = [
  "FROM docker.io/library/rust:slim",
  "RUN rustup component add rust-analyzer rust-src rustfmt clippy" +
    ' && ln -s "$(rustup which rust-analyzer)" /usr/local/bin/rust-analyzer' +
    ` && mkdir -p "$CARGO_HOME/registry" "$CARGO_HOME/git" ${BUILD}` +
    ` && chmod -R a+w "$RUSTUP_HOME" "$CARGO_HOME" ${BUILD}`,
  "",
].join("\n");

/**
 * cargo builds into a folder of the project's own in the volume, not into its `target`: that
 * holds what the machine itself builds, which on a Mac is for another system. It may still
 * write a Cargo.lock, and a container runs as root, so on Linux root would own that. It runs
 * as the workspace's owner instead, who is root already in Podman without root, where it
 * stands for the user.
 */
export const DOCKER_LAUNCHER = [
  "r=/usr/local/bin/rust-analyzer",
  `export CARGO_TARGET_DIR="${BUILD}/$(pwd | cksum | cut -d ' ' -f 1)"`,
  "u=$(stat -c %u .)",
  "g=$(stat -c %g .)",
  'if [ "$u" = 0 ]; then exec "$r"; fi',
  "export HOME=/tmp",
  'exec setpriv --reuid "$u" --regid "$g" --clear-groups "$r"',
].join("\n");

export const RUST_ANALYZER = {
  id: "rust-analyzer",
  name: "rust-analyzer",
  languages: ["rust"],
  command: "sh",
  args: ["-c", LAUNCHER],
  paths: PATHS,
  install: { command: INSTALL, label: "Install rust-analyzer" },
  docker: {
    image: "matrix-lsp/rust-analyzer",
    dockerfile: DOCKERFILE,
    args: ["-c", DOCKER_LAUNCHER],
    // What cargo downloads and builds is kept between containers.
    volumes: ["matrix-cargo-registry:/usr/local/cargo/registry", "matrix-cargo-git:/usr/local/cargo/git", `matrix-rust-build:${BUILD}`],
  },
} satisfies ServerSpec;
