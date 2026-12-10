// Lecture / réécriture des paramètres en tête d'un fichier OpenSCAD,
// avec la syntaxe du Customizer :  var = valeur; // [a, b, c]  |  // [min:max]  |  // [min:pas:max]
// Les sections /* [Nom] */ regroupent les paramètres ; /* [Hidden] */ masque la suite.

export type ParamKind = "number" | "string" | "bool" | "select" | "range";

export type Param = {
  name: string;
  line: number; // index de ligne dans le fichier
  raw: string; // valeur telle qu'écrite
  value: string | number | boolean;
  kind: ParamKind;
  options?: { value: string | number; label: string }[];
  min?: number;
  max?: number;
  step?: number;
  description: string;
  section: string;
};

const ASSIGN = /^(\s*)([A-Za-z_][A-Za-z0-9_]*)(\s*=\s*)(.+?)(\s*;)(\s*\/\/\s*(.*))?\s*$/;

function parseValue(raw: string): { value: string | number | boolean; kind: ParamKind } | null {
  const t = raw.trim();
  if (/^-?\d+(\.\d+)?$/.test(t)) return { value: Number(t), kind: "number" };
  if (t === "true" || t === "false") return { value: t === "true", kind: "bool" };
  const s = t.match(/^"((?:[^"\\]|\\.)*)"$/);
  if (s) return { value: s[1], kind: "string" };
  return null; // vecteurs, expressions : non éditables
}

function parseOptions(spec: string, isString: boolean) {
  return spec.split(",").map((part) => {
    const [v, ...rest] = part.split(":");
    const vt = v.trim().replace(/^"|"$/g, "");
    const value = isString ? vt : Number(vt);
    return { value, label: rest.length ? rest.join(":").trim() : vt };
  });
}

export function parseParams(code: string): Param[] {
  const lines = code.split("\n");
  const out: Param[] = [];
  let depth = 0;
  let section = "Paramètres";
  let lastComment = "";

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const sec = line.match(/\/\*\s*\[([^\]]+)\]\s*\*\//);
    if (depth === 0 && sec) {
      if (/^hidden$/i.test(sec[1].trim())) break;
      section = sec[1].trim();
      continue;
    }
    // le premier module/fonction termine la zone de paramètres
    if (depth === 0 && /^\s*(module|function)\s/.test(line)) break;

    if (depth === 0) {
      const m = line.match(ASSIGN);
      if (m) {
        const pv = parseValue(m[4]);
        if (pv && !m[2].startsWith("$")) {
          const comment = (m[7] ?? "").trim();
          const p: Param = {
            name: m[2],
            line: i,
            raw: m[4],
            value: pv.value,
            kind: pv.kind,
            description: "",
            section,
          };
          const spec = comment.match(/^\[([^\]]*)\]\s*(.*)$/);
          if (spec) {
            const inner = spec[1].trim();
            const range = inner.match(/^(-?[\d.]+)\s*:\s*(-?[\d.]+)(?:\s*:\s*(-?[\d.]+))?$/);
            if (range && pv.kind === "number") {
              p.kind = "range";
              if (range[3] !== undefined) {
                p.min = Number(range[1]);
                p.step = Number(range[2]);
                p.max = Number(range[3]);
              } else {
                p.min = Number(range[1]);
                p.max = Number(range[2]);
                p.step = Number.isInteger(p.value as number) ? 1 : 0.1;
              }
            } else if (inner.includes(",") && pv.kind !== "bool") {
              p.kind = "select";
              p.options = parseOptions(inner, pv.kind === "string");
            }
            p.description = spec[2] || lastComment;
          } else {
            p.description = comment || lastComment;
          }
          out.push(p);
        }
      }
      const c = line.match(/^\s*\/\/\s*(.+)$/);
      lastComment = c ? c[1].trim() : m ? "" : lastComment;
    }

    for (const ch of line.replace(/\/\/.*$/, "").replace(/"(?:[^"\\]|\\.)*"/g, "")) {
      if (ch === "{") depth++;
      else if (ch === "}") depth = Math.max(0, depth - 1);
    }
  }
  return out;
}

function formatValue(p: Param, v: string | number | boolean): string {
  if (p.kind === "bool") return v ? "true" : "false";
  if (typeof p.value === "string") return JSON.stringify(String(v));
  return String(Number(v));
}

/** Réécrit la valeur d'un paramètre dans le code, en gardant le commentaire. */
export function setParam(code: string, p: Param, v: string | number | boolean): string {
  const lines = code.split("\n");
  const m = lines[p.line]?.match(ASSIGN);
  if (!m || m[2] !== p.name) return code;
  lines[p.line] = `${m[1]}${m[2]}${m[3]}${formatValue(p, v)}${m[5]}${m[6] ?? ""}`;
  return lines.join("\n");
}

/** Paramètre « part » (ou « piece ») listant les pièces à exporter séparément. */
export function partParam(params: Param[]): Param | null {
  return (
    params.find((p) => /^(part|piece|pièce|partie)$/i.test(p.name) && p.kind === "select" && p.options?.length) ??
    null
  );
}

export const COMBINED_PART = /^(all|tout|toutes|preview|aper[cç]u|assembly|assemblage|ensemble|plateau)$/i;

/** Valeur de -D pour forcer un paramètre à la compilation. */
export function defineValue(p: Param, v: string | number | boolean) {
  return formatValue(p, v);
}
