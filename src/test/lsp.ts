// A small LSP client, to talk to a real rust-analyzer as Matrix does.
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

type Message = { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { message: string } };
export type Diagnostic = { message: string; severity: number; code?: string | number; source?: string };

export class Server {
  private proc;
  private buf = Buffer.alloc(0);
  private next = 1;
  private pending = new Map<number | string, { resolve: (v: never) => void; reject: (e: Error) => void }>();
  /** What cargo finds, which the server sends, and its own errors, which it is asked for. */
  private sent = new Map<string, Diagnostic[]>();
  private answered = new Map<string, Diagnostic[]>();
  private opened = new Set<string>();
  readonly exited: Promise<number | null>;
  stderr = "";

  constructor(command: string, args: string[], private cwd: string) {
    this.proc = spawn(command, args, { cwd });
    this.proc.stdout.on("data", (d: Buffer) => this.read(d));
    this.proc.stderr.on("data", (d: Buffer) => (this.stderr += d));
    this.exited = new Promise((resolve) => this.proc.on("close", resolve));
    void this.exited.then((code) => {
      for (const p of this.pending.values()) p.reject(new Error(`exited with ${code}: ${this.stderr}`));
    });
  }

  private read(d: Buffer) {
    this.buf = Buffer.concat([this.buf, d]);
    for (;;) {
      const head = this.buf.indexOf("\r\n\r\n");
      if (head < 0) return;
      const start = head + 4;
      const end = start + Number(/Content-Length: (\d+)/i.exec(this.buf.toString("utf8", 0, head))?.[1]);
      if (this.buf.length < end) return;
      const m = JSON.parse(this.buf.toString("utf8", start, end)) as Message;
      this.buf = this.buf.subarray(end);
      if (m.method === "textDocument/publishDiagnostics") {
        const { uri, diagnostics } = m.params as { uri: string; diagnostics: Diagnostic[] };
        this.sent.set(uri, diagnostics);
      } else if (m.method && m.id !== undefined) {
        this.send({ id: m.id, result: null });
        if (m.method === "workspace/diagnostic/refresh") for (const uri of this.opened) void this.pull(uri);
      } else if (m.id !== undefined) {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) p?.reject(new Error(m.error.message));
        else p?.resolve(m.result as never);
      }
    }
  }

  private send(m: Message) {
    const body = JSON.stringify({ jsonrpc: "2.0", ...m });
    this.proc.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  }

  request<R>(method: string, params?: unknown): Promise<R> {
    const id = this.next++;
    return new Promise<R>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ id, method, params });
    });
  }

  uri = (file: string) => pathToFileURL(`${this.cwd}/${file}`).href;

  async initialize() {
    const uri = pathToFileURL(this.cwd).href;
    const r = await this.request<{ capabilities: Record<string, unknown> }>("initialize", {
      processId: null,
      rootUri: uri,
      workspaceFolders: [{ uri, name: "test" }],
      initializationOptions: null,
      capabilities: {
        general: { positionEncodings: ["utf-16"] },
        textDocument: {
          synchronization: { didSave: true, dynamicRegistration: false },
          definition: { linkSupport: true },
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
          hover: { contentFormat: ["markdown", "plaintext"] },
          publishDiagnostics: {},
          diagnostic: { dynamicRegistration: false, relatedDocumentSupport: false },
        },
        workspace: { configuration: true, workspaceFolders: true, diagnostics: { refreshSupport: true } },
      },
    });
    this.send({ method: "initialized", params: {} });
    return r.capabilities;
  }

  open(file: string, text: string) {
    const uri = this.uri(file);
    this.opened.add(uri);
    this.send({ method: "textDocument/didOpen", params: { textDocument: { uri, languageId: "rust", version: 1, text } } });
    void this.pull(uri);
  }

  private async pull(uri: string) {
    // One it cancels, as when the project loads meanwhile, is followed by a refresh.
    const report = await this.request<{ items: Diagnostic[] }>("textDocument/diagnostic", { textDocument: { uri } }).catch(() => null);
    if (report) this.answered.set(uri, report.items);
  }

  /** A file's diagnostics by now, as Matrix shows them: those asked for and those sent. */
  diagnostics(file: string): Diagnostic[] {
    const uri = this.uri(file);
    return [...(this.answered.get(uri) ?? []), ...(this.sent.get(uri) ?? [])];
  }

  async stop() {
    await this.request("shutdown");
    this.send({ method: "exit" });
    return this.exited;
  }

  kill() {
    this.proc.kill("SIGKILL");
  }
}
