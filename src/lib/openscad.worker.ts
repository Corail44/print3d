/// <reference lib="webworker" />
// Compile du code OpenSCAD en STL binaire, dans un worker pour ne pas figer l'interface.
import { createOpenSCAD } from "openscad-wasm-prebuilt";

const FONT_FILES = [
  "LiberationSans-Regular.ttf",
  "LiberationSans-Bold.ttf",
  "LiberationSans-Italic.ttf",
  "LiberationSans-BoldItalic.ttf",
];
const FONTS_CONF = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig><dir>/fonts</dir><cachedir>/tmp/fontcache</cachedir></fontconfig>`;

let fontCache: { name: string; data: Uint8Array }[] | null = null;

async function loadFonts() {
  if (fontCache) return fontCache;
  fontCache = await Promise.all(
    FONT_FILES.map(async (name) => {
      const res = await fetch(new URL(`/fonts/${name}`, self.location.href));
      return { name, data: new Uint8Array(await res.arrayBuffer()) };
    }),
  );
  return fontCache;
}

function mkdirp(FS: any, path: string) {
  let cur = "";
  for (const part of path.split("/").filter(Boolean)) {
    cur += "/" + part;
    try {
      FS.mkdir(cur);
    } catch {
      /* existe déjà */
    }
  }
}

export type CompileRequest = { code: string; defines?: Record<string, string> };
export type CompileResult =
  | { ok: true; stl: ArrayBuffer; logs: string[]; ms: number }
  | { ok: false; error: string; logs: string[]; ms: number };

self.onmessage = async (e: MessageEvent<CompileRequest>) => {
  const t0 = performance.now();
  const logs: string[] = [];
  try {
    const fonts = await loadFonts();
    const o = await createOpenSCAD({
      noInitialRun: true,
      print: (t: string) => logs.push(t),
      printErr: (t: string) => logs.push(t),
    });
    const inst: any = o.getInstance();
    const FS = inst.FS;
    mkdirp(FS, "/fonts");
    mkdirp(FS, "/etc/fonts");
    mkdirp(FS, "/tmp/fontcache");
    for (const f of fonts) FS.writeFile(`/fonts/${f.name}`, f.data);
    FS.writeFile("/fonts/fonts.conf", FONTS_CONF);
    FS.writeFile("/etc/fonts/fonts.conf", FONTS_CONF);
    FS.writeFile("/input.scad", e.data.code);

    const args = ["/input.scad", "--backend=manifold", "--export-format=binstl", "-o", "/output.stl"];
    for (const [k, v] of Object.entries(e.data.defines ?? {})) args.push("-D", `${k}=${v}`);

    let rc = 0;
    try {
      rc = inst.callMain(args);
    } catch (err: any) {
      rc = typeof err?.status === "number" ? err.status : 1;
    }

    let stl: Uint8Array | null = null;
    try {
      stl = FS.readFile("/output.stl") as Uint8Array;
    } catch {
      stl = null;
    }

    if (rc !== 0 || !stl || stl.length <= 84) {
      const errs = logs.filter((l) => /ERROR|WARNING|error/i.test(l) && !/fontconfig/i.test(l));
      const msg = errs.length
        ? errs.join("\n")
        : stl && stl.length <= 84
          ? "Le modèle est vide (aucune géométrie produite)."
          : `OpenSCAD a échoué (code ${rc}).`;
      const res: CompileResult = { ok: false, error: msg, logs, ms: performance.now() - t0 };
      self.postMessage(res);
      return;
    }

    const buf = stl.slice().buffer as ArrayBuffer;
    const res: CompileResult = { ok: true, stl: buf, logs, ms: performance.now() - t0 };
    self.postMessage(res, [buf]);
  } catch (err: any) {
    const res: CompileResult = {
      ok: false,
      error: String(err?.message ?? err),
      logs,
      ms: performance.now() - t0,
    };
    self.postMessage(res);
  }
};
