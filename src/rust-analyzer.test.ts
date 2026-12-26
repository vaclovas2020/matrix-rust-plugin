import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activate } from ".";
import type { MatrixPluginAPI } from "./matrix";
import { DOCKERFILE, DOCKER_LAUNCHER, INSTALL, LAUNCHER, RUST_ANALYZER } from "./rust-analyzer";
import { Server } from "./test/lsp";

/** The workspace's folder. */
let dir: string;
/** The first folder on the PATH of `run`. */
let bin: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "matrix-rust-")));
  bin = join(dir, "bin");
  mkdirSync(bin);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Writes a file of the workspace. */
function write(file: string, text: string) {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}

/** Puts a command in a folder of the workspace, by default the one on PATH. */
function stub(name: string, body = `echo ${name} "$@"`, folder = "bin") {
  write(`${folder}/${name}`, `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, folder, name), 0o755);
}

/** Runs a script as Matrix does, in the workspace's folder, with only stubs on PATH. */
function run(script: string, { path = bin, input = "" } = {}) {
  const r = spawnSync("/bin/sh", ["-c", script], { cwd: dir, env: { PATH: path, HOME: dir }, input, encoding: "utf8" });
  return { code: r.status, out: r.stdout.trim() };
}

describe("the plugin", () => {
  it("registers rust-analyzer for Rust", () => {
    const registerServer = vi.fn<MatrixPluginAPI["languages"]["registerServer"]>(() => () => {});
    activate({ languages: { registerServer } });
    expect(registerServer).toHaveBeenCalledExactlyOnceWith(RUST_ANALYZER);
    expect(RUST_ANALYZER.languages).toEqual(["rust"]);
  });

  it("has the same version in plugin.json and package.json", () => {
    const version = (f: string) => (JSON.parse(readFileSync(f, "utf8")) as { version: string }).version;
    expect(version("plugin.json")).toBe(version("package.json"));
  });
});

describe("the launcher", () => {
  /** A rust-analyzer that says which one it is. */
  const server = (name: string, folder?: string) => stub("rust-analyzer", `echo ${name} "$@"`, folder);
  /** rustup's, for a toolchain without the component. */
  const proxy = () => stub("rust-analyzer", "exit 1");

  it("runs the first on PATH", () => {
    server("first");
    server("second", "more bin");
    expect(run(LAUNCHER, { path: `${bin}:${dir}/more bin` })).toEqual({ code: 0, out: "first" });
  });

  it("passes over rustup's when the toolchain is without it", () => {
    proxy();
    server("second", "more bin");
    expect(run(LAUNCHER, { path: `${bin}:${dir}/more bin` })).toEqual({ code: 0, out: "second" });
  });

  it("falls back to the stable toolchain's, by its own path", () => {
    proxy();
    server("stable", "toolchains/stable");
    stub("rustup", `[ "$*" = "which --toolchain stable rust-analyzer" ] && echo "${dir}/toolchains/stable/rust-analyzer"`);
    expect(run(LAUNCHER)).toEqual({ code: 0, out: "stable" });
  });

  it("leaves Matrix's first message to the server", () => {
    stub("rust-analyzer", 'read -r line; echo "$line"');
    expect(run(LAUNCHER, { input: "initialize\n" }).out).toBe("initialize");
    proxy();
    stub("rust-analyzer", 'read -r line; echo "$line"', "stable");
    stub("rustup", `read -r line; echo "${dir}/stable/rust-analyzer"`);
    expect(run(LAUNCHER, { input: "initialize\n" }).out).toBe("initialize");
  });

  it("exits as a missing command does without any", () => {
    expect(run(LAUNCHER)).toEqual({ code: 127, out: "" });
    proxy();
    stub("rustup", "exit 1");
    expect(run(LAUNCHER)).toEqual({ code: 127, out: "" });
  });
});

describe("the install command", () => {
  beforeEach(() => {
    // With input, as after a pipe, it says what it was given.
    stub("sh", 'if [ "$1" = -s ]; then read -r l; echo "$l |" "$@"; else exec /bin/sh "$@"; fi');
    stub("id", "echo 0");
  });

  it("is one line that any shell takes as one quoted word", () => {
    expect(INSTALL).toMatch(/^sh -c '[^'\\!\n]*'$/);
  });

  it("fits in a line typed into a terminal, which macOS cuts at 1024 bytes", () => {
    // Matrix types "; exit" after it.
    expect(Buffer.byteLength(INSTALL)).toBeLessThan(1000);
  });

  it("adds it to the project's toolchain with rustup", () => {
    for (const c of ["rustup", "cargo", "brew", "curl"]) stub(c);
    expect(run(INSTALL)).toEqual({ code: 0, out: "rustup component add rust-analyzer rust-src" });
  });

  it("finds a rustup that isn't on PATH", () => {
    stub("rustup", undefined, ".cargo/bin");
    expect(run(INSTALL).out).toBe("rustup component add rust-analyzer rust-src");
  });

  it("adds it to stable when the project's toolchain has none", () => {
    stub("rustup", 'echo "$@"; [ "$1" != component ]');
    expect(run(INSTALL)).toEqual({ code: 0, out: "component add rust-analyzer rust-src\ntoolchain install stable -c rust-analyzer -c rust-src" });
  });

  it.each([
    ["brew", "brew install rust-analyzer"],
    ["apt-get", "apt-get update\napt-get install -y rust-analyzer rust-src"],
    ["dnf", "dnf install -y rust-analyzer rust-src"],
    ["pacman", "pacman -S --needed rust-analyzer rust-src"],
    ["apk", "apk add rust-analyzer rust-src"],
  ])("uses %s for a Rust without rustup, without sudo for root", (manager, out) => {
    for (const c of ["cargo", "curl", manager]) stub(c);
    expect(run(INSTALL)).toEqual({ code: 0, out });
  });

  it("uses sudo for anyone else, but not for Homebrew", () => {
    stub("id", "echo 501");
    for (const c of ["cargo", "sudo", "dnf"]) stub(c);
    expect(run(INSTALL).out).toBe("sudo dnf install -y rust-analyzer rust-src");
    stub("brew");
    expect(run(INSTALL).out).toBe("brew install rust-analyzer");
  });

  it.each([
    ["curl", "-sSf"],
    ["wget", "-qO-"],
  ])("installs Rust too where there is none, got with %s", (command, flags) => {
    for (const c of [command, "brew", "apt-get"]) stub(c);
    expect(run(INSTALL)).toEqual({ code: 0, out: `${command} ${flags} https://sh.rustup.rs | -s -- -c rust-analyzer -c rust-src` });
  });

  it("says where to look without any of them", () => {
    expect(run(INSTALL).code).toBe(1);
  });
});

describe("the launcher in Docker", () => {
  /** With a stub for the rust-analyzer of the image, which is at a fixed path. */
  const inDocker = () => {
    stub("rust-analyzer", 'echo "$HOME $CARGO_TARGET_DIR"');
    stub("setpriv", 'echo "$HOME $CARGO_TARGET_DIR" "$@"');
    return run(DOCKER_LAUNCHER.replace("/usr/local/bin", bin), { path: `${bin}:/usr/bin:/bin` }).out;
  };

  it("runs as the workspace's owner, and builds outside the workspace", () => {
    stub("stat", "case $2 in %u) echo 1000;; %g) echo 100;; esac");
    expect(inDocker()).toMatch(/^\/tmp \/var\/cache\/matrix-rust\/\d+ --reuid 1000 --regid 100 --clear-groups .*\/rust-analyzer$/);
  });

  it("stays root when root owns it", () => {
    stub("stat", "echo 0");
    expect(inDocker()).toMatch(/^\S+matrix-rust-\S+ \/var\/cache\/matrix-rust\/\d+$/);
  });
});

// ---------- with a real rust-analyzer ----------

const CARGO = '[package]\nname = "hello"\nversion = "0.1.0"\nedition = "2021"\n';
const GREETER = 'pub struct Greeter;\n\nimpl Greeter {\n    /// Says hello.\n    pub fn greet(&self, name: &str) -> String {\n        format!("Hi {name}")\n    }\n}\n';
// A name that rust-analyzer itself warns about, and a use after a move, which only cargo finds.
const MAIN = 'mod greeter;\nuse greeter::Greeter;\n\nfn main() {\n    let g = Greeter;\n    let badName = g.greet("Ada");\n    let moved = badName;\n    println!("{badName}{moved}");\n}\n';

type Link = { uri?: string; targetUri?: string };
type Item = { label: string };

/** Loading a project and running cargo take a while, above all where nothing is built yet. */
const slow = { timeout: 90_000, interval: 200 };

/** Runs a server in the workspace while `use` talks to it, and checks that it then ends well. */
async function serve(server: Server, use: (caps: string[]) => Promise<void>) {
  try {
    const caps = await server.initialize();
    await use(Object.keys(caps).filter((c) => caps[c]));
    expect(await server.stop()).toBe(0);
  } finally {
    server.kill();
  }
}

/** Checks what Matrix asks of a server, in a Cargo project. */
async function expectServed(server: Server) {
  write("Cargo.toml", CARGO);
  write("src/greeter.rs", GREETER);
  write("src/main.rs", MAIN);
  await serve(server, async (caps) => {
    expect(caps).toEqual(
      expect.arrayContaining(["completionProvider", "hoverProvider", "signatureHelpProvider", "definitionProvider", "documentFormattingProvider", "documentSymbolProvider"]),
    );
    server.open("src/main.rs", MAIN);
    // Its own and cargo's, at the same time.
    await vi.waitFor(() => {
      const found = server.diagnostics("src/main.rs");
      expect(found).toContainEqual(expect.objectContaining({ source: "rust-analyzer", code: "non_snake_case" }));
      expect(found).toContainEqual(expect.objectContaining({ source: "rustc", code: "E0382", severity: 1 }));
    }, slow);

    const textDocument = { uri: server.uri("src/main.rs") };
    const at = (line: number, character: number) => ({ textDocument, position: { line, character } });
    // Into a file that isn't open.
    const links = await server.request<Link[]>("textDocument/definition", at(5, 21));
    expect(links.map((l) => l.targetUri ?? l.uri)).toEqual([server.uri("src/greeter.rs")]);
    const hover = await server.request<{ contents: { value: string } }>("textDocument/hover", at(5, 21));
    expect(hover.contents.value).toContain("Says hello.");
    const completion = await server.request<{ items: Item[] } | Item[]>("textDocument/completion", at(5, 20));
    expect((Array.isArray(completion) ? completion : completion.items).map((i) => i.label)).toContainEqual(expect.stringMatching(/^greet\b/));
    const help = await server.request<{ signatures: Item[] }>("textDocument/signatureHelp", at(5, 26));
    expect(help.signatures[0].label).toContain("name: &str");

    server.open("src/greeter.rs", GREETER.replace("    pub fn", "pub   fn"));
    const edits = await server.request<{ newText: string }[]>("textDocument/formatting", {
      textDocument: { uri: server.uri("src/greeter.rs") },
      options: { tabSize: 4, insertSpaces: true },
    });
    expect(edits.length).toBeGreaterThan(0);
  });
}

const start = () => new Server(RUST_ANALYZER.command, RUST_ANALYZER.args, dir);

// The launcher, ending where it would start one: without a client, rust-analyzer waits forever.
const has = spawnSync("sh", ["-c", LAUNCHER.replace(/exec "[^"]+"/g, "exit 0")]).status === 0;

describe.skipIf(!has)("rust-analyzer", () => {
  it("serves a project", { timeout: 120_000 }, () => expectServed(start()));
});

// Builds the image, so only where asked for, as in CI.
it.skipIf(!process.env.TEST_DOCKER)("serves a project in Docker, leaving no files of root's and no target folder", { timeout: 900_000 }, async () => {
  const { image, args, volumes } = RUST_ANALYZER.docker;
  execFileSync("docker", ["build", "--pull", "-t", image, "-"], { input: DOCKERFILE, stdio: ["pipe", "inherit", "inherit"] });
  // As Matrix runs it.
  const mounts = [`${dir}:${dir}`, ...volumes].flatMap((v) => ["-v", v]);
  await expectServed(new Server("docker", ["run", "--rm", "-i", "--init", "--security-opt", "label=disable", ...mounts, "-w", dir, image, RUST_ANALYZER.command, ...args], dir));
  expect(statSync(join(dir, "Cargo.lock")).uid).toBe(statSync(dir).uid);
  expect(existsSync(join(dir, "target"))).toBe(false);
});
