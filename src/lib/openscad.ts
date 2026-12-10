import type { CompileRequest, CompileResult } from "./openscad.worker";

const TIMEOUT_MS = 180_000;

/** Compile dans un worker neuf (libère toute la mémoire WASM à la fin). */
export function compileScad(code: string, defines?: Record<string, string>): Promise<CompileResult> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL("./openscad.worker.ts", import.meta.url), { type: "module" });
    const timer = setTimeout(() => {
      worker.terminate();
      resolve({ ok: false, error: "Compilation trop longue (> 3 min), interrompue.", logs: [], ms: TIMEOUT_MS });
    }, TIMEOUT_MS);
    worker.onmessage = (e: MessageEvent<CompileResult>) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(e.data);
    };
    worker.onerror = (e) => {
      clearTimeout(timer);
      worker.terminate();
      resolve({ ok: false, error: e.message || "Erreur du worker OpenSCAD", logs: [], ms: 0 });
    };
    const req: CompileRequest = { code, defines };
    worker.postMessage(req);
  });
}

/** Dernier bloc ```openscad (ou ```scad) d'une réponse. */
export function extractScad(text: string): string | null {
  const re = /```(?:openscad|scad)\s*\n([\s\S]*?)```/gi;
  let last: string | null = null;
  for (const m of text.matchAll(re)) last = m[1];
  return last ? last.trim() + "\n" : null;
}

/** Dimensions d'un STL binaire. */
export function stlInfo(buf: ArrayBuffer) {
  const dv = new DataView(buf);
  const n = dv.getUint32(80, true);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    const base = 84 + i * 50 + 12;
    for (let v = 0; v < 3; v++)
      for (let a = 0; a < 3; a++) {
        const x = dv.getFloat32(base + v * 12 + a * 4, true);
        if (x < min[a]) min[a] = x;
        if (x > max[a]) max[a] = x;
      }
  }
  return { triangles: n, size: [0, 1, 2].map((a) => max[a] - min[a]) as [number, number, number] };
}
