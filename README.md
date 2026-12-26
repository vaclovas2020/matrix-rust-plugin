# Rust for Matrix

A [Matrix](https://github.com/vaclovas2020/matrix) plugin for Rust. It runs
[rust-analyzer](https://rust-analyzer.github.io) where the workspace is, on the SSH host when
one is connected, else on this Mac, and adds:

- errors and warnings: rust-analyzer's own as you type, and those of `cargo check`, such as the
  borrow checker's, when the project opens and when you save
- completion, hover and signature help
- go to definition, also into files that aren't open, crates and the standard library
- Format Document, with rustfmt
- the outline (⇧⌘O)

It needs Matrix 1.12.2 or later: older ones lose `cargo check`'s errors as soon as they come.

> rust-analyzer runs the build scripts and procedural macros of a project and its crates when
> the project's first Rust file opens, as `cargo build` does. Open only projects you trust.

## Install

From the marketplace, on Matrix's Plugins page, once it is listed there. Or build it and pick
the `dist` folder, or the zip, in **Plugins › Install from File…**.

### rust-analyzer

The plugin runs the first `rust-analyzer` that works in the login shell's `PATH`,
`~/.cargo/bin` or Homebrew's rustup, else the one of rustup's stable toolchain. When there is
none, Matrix offers to:

- **Install rust-analyzer**, and the standard library's source, which it reads:
  - with rustup, into the project's toolchain, or into stable when that one doesn't have it
  - for a Rust without rustup, from Homebrew, apt, dnf, pacman or apk, with `sudo` unless you
    are root (never for Homebrew). Older releases, such as Debian 12, don't have the package:
    use [rustup](https://rustup.rs) there.
  - without Rust, with Rust itself, by rustup's installer, which asks before it does anything
- **Run in Docker** (or Podman): builds an image of Rust with rust-analyzer. What cargo
  downloads and builds stays in volumes of its own, not in the project's `target`. Only the
  workspace is in the container, so crates in folders outside it, and C libraries, aren't found.

Cargo needs a linker for build scripts and macros: on a Mac, the Command Line Tools
(`xcode-select --install`); on Linux, gcc.

## Set up a project

Open the folder with the project's `Cargo.toml`, or the one right above it. A file that no
`Cargo.toml` leads to gets little more than syntax errors.

**Toolchain**: a `rust-toolchain.toml` picks the project's Rust, and rust-analyzer uses it. Name
its parts there too, so everyone gets them:

```toml
[toolchain]
channel = "stable"
components = ["rust-analyzer", "rust-src", "rustfmt", "clippy"]
```

**Style and lints**: Format Document goes by the project's `rustfmt.toml`, and warnings by
`[lints]` in `Cargo.toml`. Clippy's lints don't show in the editor: run `cargo clippy` in a
terminal.

`cargo check` and a `cargo build` in a terminal wait for each other, as both use `target`.

## Develop

```sh
npm install
npm test           # vitest; the test with a real rust-analyzer is skipped without one
npm run typecheck
npm run lint
npm run build      # dist/: plugin.json and index.js
npm run zip        # rust-<version>.zip
```

`TEST_DOCKER=1 npm test` also builds the Docker image and runs rust-analyzer in it, as CI does.

`src/rust-analyzer.ts` says how rust-analyzer is found, started and installed. Matrix does the
rest, through `api.languages.registerServer`.

## Release

Raise `version` in `plugin.json` and `package.json`, then push a tag `v<version>`. The
release workflow tests, builds and publishes a GitHub release with `rust-<version>.zip`
attached, which the marketplace picks up.
