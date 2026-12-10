import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open as openDialog, save } from "@tauri-apps/plugin-dialog";
import { join } from "@tauri-apps/api/path";
import { listen } from "@tauri-apps/api/event";
import Viewer, { type ViewName } from "./components/Viewer";
import SettingsDialog from "./components/SettingsDialog";
import ParamsPanel from "./components/ParamsPanel";
import PhoneDialog from "./components/PhoneDialog";
import BambuGuide from "./components/BambuGuide";
import UpdateDialog from "./components/UpdateDialog";
import { check, type Update } from "@tauri-apps/plugin-updater";
import {
  A1_MINI,
  api,
  euros,
  fromBase64,
  newId,
  slug,
  toBase64,
  type DocAttachment,
  type ImageAttachment,
  type Msg,
  type PhoneFile,
  type Project,
  type ProjectSummary,
  type Settings,
} from "./lib/api";
import { compileScad, extractScad, stlInfo } from "./lib/openscad";
import { COMBINED_PART, defineValue, parseParams, partParam, setParam, type Param } from "./lib/params";

const MAX_AUTO_FIX = 2;
const MAX_IMAGES = 6;
const MAX_HISTORY = 40;
const GUIDE_KEY = "print3d.hideBambuGuide";

function emptyProject(): Project {
  return { id: newId(), name: "Nouvelle pièce", updatedAt: Date.now(), messages: [], scad: "", history: [] };
}

/** Texte affiché dans le chat : le bloc de code est remplacé par une étiquette. */
function displayText(m: Msg) {
  if (m.role === "user") return m.text.replace(/\n*\[Code actuel[\s\S]*$/, "").trim();
  return m.text.replace(/```(?:openscad|scad)\s*\n[\s\S]*?```/gi, "⟨ pièce mise à jour ⟩").trim();
}

function storageGet(k: string) {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function storageSet(k: string, v: string) {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* stockage indisponible : sans conséquence */
  }
}

async function readAsBase64(f: File): Promise<string> {
  return toBase64(new Uint8Array(await f.arrayBuffer()));
}

export default function App() {
  // ------------------------------------------------------------ état
  const [settings, setSettings] = useState<Settings | null>(null);
  const [hasKey, setHasKey] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [project, setProject] = useState<Project>(emptyProject);
  const [future, setFuture] = useState<string[]>([]); // pour « Rétablir »

  const [input, setInput] = useState("");
  const [images, setImages] = useState<ImageAttachment[]>([]);
  const [docs, setDocs] = useState<DocAttachment[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const [stl, setStl] = useState<ArrayBuffer | null>(null);
  const [importedName, setImportedName] = useState<string | null>(null);
  const [compileMs, setCompileMs] = useState(0);
  const [compileError, setCompileError] = useState<string | null>(null);
  const [tab, setTab] = useState<"view" | "code">("view");
  const [codeDraft, setCodeDraft] = useState("");
  const [showParams, setShowParams] = useState(true);
  const [showDims, setShowDims] = useState(true);
  const [view, setView] = useState<{ name: ViewName; n: number }>({ name: "3d", n: 0 });

  const [monthUsd, setMonthUsd] = useState(0);
  const [lastCostUsd, setLastCostUsd] = useState<number | null>(null);
  const [showPhone, setShowPhone] = useState(false);
  const [phoneReceived, setPhoneReceived] = useState<string[]>([]);
  const [guideCount, setGuideCount] = useState(0);
  const [update, setUpdate] = useState<Update | null>(null);

  const chatEnd = useRef<HTMLDivElement>(null);
  const compileSeq = useRef(0);
  const paramTimer = useRef<number | undefined>(undefined);
  const lastParamPush = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const projectRef = useRef(project);
  projectRef.current = project;

  const info = useMemo(() => (stl ? stlInfo(stl) : null), [stl]);
  const fits = !info || info.size.every((s) => s <= A1_MINI + 0.01);
  const params = useMemo(() => parseParams(project.scad), [project.scad]);
  const part = useMemo(() => partParam(params), [params]);
  const separateParts = useMemo(
    () => (part?.options ?? []).filter((o) => !COMBINED_PART.test(String(o.value))),
    [part],
  );
  const history = project.history ?? [];
  const rate = settings?.eurRate ?? 0.92;
  const cap = settings?.monthlyCapEur ?? 0;
  const monthEur = monthUsd * rate;

  // ------------------------------------------------------------ chargement
  useEffect(() => {
    (async () => {
      const [s, k, p, u] = await Promise.all([
        api.getSettings(),
        api.apiKeyStatus(),
        api.listProjects(),
        api.getUsage(),
      ]);
      setSettings(s);
      setHasKey(k);
      setProjects(p);
      setMonthUsd(u.usd);
      if (!k) setShowSettings(true);
    })().catch((e) => setError(String(e)));
  }, []);

  // ------------------------------------------------------------ mises à jour automatiques
  useEffect(() => {
    const look = () =>
      check()
        .then((u) => u && setUpdate(u))
        .catch(() => {
          /* hors ligne ou pas encore de version publiée : on réessaiera */
        });
    const first = window.setTimeout(look, 4000);
    const every = window.setInterval(look, 6 * 3600 * 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, []);

  useEffect(() => {
    chatEnd.current?.scrollIntoView({ behavior: "smooth" });
  }, [project.messages, busy]);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 8000);
    return () => window.clearTimeout(t);
  }, [notice]);

  const refreshList = useCallback(() => api.listProjects().then(setProjects), []);

  const persist = useCallback(
    async (p: Project) => {
      if (p.messages.length === 0 && !p.scad) return;
      await api.saveProject({ ...p, updatedAt: Date.now() });
      refreshList();
    },
    [refreshList],
  );

  // ------------------------------------------------------------ compilation
  const compile = useCallback(async (code: string) => {
    const seq = ++compileSeq.current;
    setBusy("Je dessine la pièce…");
    const res = await compileScad(code);
    if (seq !== compileSeq.current) return null;
    setBusy(null);
    setCompileMs(res.ms);
    if (res.ok) {
      setStl(res.stl);
      setImportedName(null);
      setCompileError(null);
      return null;
    }
    setCompileError(res.error);
    return res.error;
  }, []);

  /** Nouvelle version du code, en gardant l'ancienne pour « Annuler ». */
  function withVersion(p: Project, code: string, coalesce = false): Project {
    if (code === p.scad) return p;
    let hist = p.history ?? [];
    const now = Date.now();
    if (p.scad && !(coalesce && now - lastParamPush.current < 1500)) {
      hist = [...hist, p.scad].slice(-MAX_HISTORY);
    }
    if (coalesce) lastParamPush.current = now;
    setFuture([]);
    return { ...p, scad: code, history: hist };
  }

  // ------------------------------------------------------------ fichiers entrants (téléphone, glisser-déposer, bouton)
  const addIncoming = useCallback(
    async (name: string, mediaType: string, data: string) => {
      const lower = name.toLowerCase();
      if (/^image\/(png|jpeg|webp|gif)$/.test(mediaType)) {
        setImages((prev) => [...prev, { mediaType, data }].slice(0, MAX_IMAGES));
        return `photo « ${name} »`;
      }
      if (mediaType === "application/pdf" || lower.endsWith(".pdf")) {
        setDocs((prev) => [...prev, { name, data }].slice(0, 3));
        return `document « ${name} »`;
      }
      if (lower.endsWith(".stl")) {
        const bytes = fromBase64(data);
        setStl(bytes.buffer as ArrayBuffer);
        setImportedName(name.replace(/\.stl$/i, ""));
        setCompileError(null);
        setTab("view");
        return `modèle 3D « ${name} » (affiché dans l'aperçu)`;
      }
      if (mediaType.startsWith("image/")) {
        setError(`Format de photo non pris en charge (${mediaType}). Utilise JPEG ou PNG.`);
        return null;
      }
      setError(`« ${name} » : seuls les photos, les PDF et les fichiers .stl sont acceptés.`);
      return null;
    },
    [],
  );

  useEffect(() => {
    const un = listen<PhoneFile>("phone-file", async (e) => {
      const label = await addIncoming(e.payload.name, e.payload.mediaType, e.payload.data);
      if (label) {
        setPhoneReceived((r) => [...r, label]);
        setNotice(`📱 Reçu du téléphone : ${label}`);
      }
    });
    return () => {
      un.then((f) => f());
    };
  }, [addIncoming]);

  async function addFiles(files: FileList | File[] | null) {
    if (!files) return;
    for (const f of Array.from(files)) {
      if (f.size > 30 * 1024 * 1024) {
        setError(`${f.name} est trop gros (30 Mo max).`);
        continue;
      }
      const type = f.type || (f.name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "");
      await addIncoming(f.name, type, await readAsBase64(f));
    }
  }

  // ------------------------------------------------------------ chat
  async function send() {
    const text = input.trim();
    if ((!text && images.length === 0 && docs.length === 0) || busy) return;
    if (!hasKey) {
      setShowSettings(true);
      return;
    }
    if (cap > 0 && monthEur >= cap) {
      const ok = confirm(
        `Le budget de ${euros(cap / rate, rate)} prévu pour ce mois est atteint (${euros(monthUsd, rate)} dépensés).\n\nContinuer quand même ?`,
      );
      if (!ok) return;
    }
    setError(null);
    setNotice(null);

    const lastClaudeCode = [...project.messages]
      .reverse()
      .map((m) => (m.role === "assistant" ? extractScad(m.text) : null))
      .find((c) => c);
    const codeNote =
      project.scad && lastClaudeCode && project.scad.trim() !== lastClaudeCode.trim()
        ? `\n\n[Code actuel dans l'appli, modifié depuis ta dernière version — pars de celui-ci]\n\`\`\`openscad\n${project.scad}\`\`\``
        : "";

    let p: Project = {
      ...project,
      name:
        project.messages.length === 0
          ? text.slice(0, 48) || (images.length ? "Pièce depuis une photo" : "Nouvelle pièce")
          : project.name,
      messages: [
        ...project.messages,
        {
          role: "user",
          text: text + codeNote,
          images: images.length ? images : undefined,
          docs: docs.length ? docs : undefined,
        },
      ],
    };
    setProject(p);
    setInput("");
    setImages([]);
    setDocs([]);

    try {
      for (let attempt = 0; attempt <= MAX_AUTO_FIX; attempt++) {
        setBusy(attempt === 0 ? "Claude réfléchit à ta pièce…" : "Petit souci dans le dessin, Claude corrige…");
        const reply = await api.chat(p.messages);
        setMonthUsd(reply.monthUsd);
        setLastCostUsd(reply.costUsd);
        p = { ...p, messages: [...p.messages, { role: "assistant", text: reply.text }] };
        setProject(p);

        if (reply.stopReason === "max_tokens")
          setNotice("La réponse a été coupée car elle était trop longue. Demande « continue » ou une pièce plus simple.");

        const code = extractScad(reply.text);
        if (!code) break;

        p = withVersion(p, code);
        setProject(p);
        setCodeDraft(code);
        const err = await compile(code);
        if (!err) break;
        if (attempt === MAX_AUTO_FIX) {
          setNotice("La pièce n'arrive pas à se dessiner. Décris le problème à Claude avec d'autres mots, ou clique « Annuler ».");
          break;
        }
        p = {
          ...p,
          messages: [
            ...p.messages,
            {
              role: "user",
              auto: true,
              text: `La compilation OpenSCAD a échoué :\n\`\`\`\n${err.slice(0, 3000)}\n\`\`\`\nCorrige et renvoie le fichier complet.`,
            },
          ],
        };
        setProject(p);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
      await persist(p);
    }
  }

  // ------------------------------------------------------------ annuler / rétablir
  function undo() {
    if (busy || history.length === 0) return;
    const prev = history[history.length - 1];
    const p = { ...project, scad: prev, history: history.slice(0, -1) };
    setFuture((f) => [project.scad, ...f]);
    setProject(p);
    setCodeDraft(prev);
    compile(prev);
    persist(p);
    setNotice("↶ Version précédente rétablie.");
  }

  function redo() {
    if (busy || future.length === 0) return;
    const next = future[0];
    const p = { ...project, scad: next, history: [...history, project.scad].slice(-MAX_HISTORY) };
    setFuture((f) => f.slice(1));
    setProject(p);
    setCodeDraft(next);
    compile(next);
    persist(p);
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === "TEXTAREA" || t.tagName === "INPUT") return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ------------------------------------------------------------ projets
  async function openProject(id: string) {
    if (busy) return;
    const p = await api.loadProject(id);
    setProject({ history: [], ...p });
    setFuture([]);
    setCodeDraft(p.scad);
    setStl(null);
    setImportedName(null);
    setCompileError(null);
    setError(null);
    setNotice(null);
    if (p.scad) compile(p.scad);
  }

  function newProject() {
    if (busy) return;
    setProject(emptyProject());
    setFuture([]);
    setCodeDraft("");
    setStl(null);
    setImportedName(null);
    setCompileError(null);
    setError(null);
    setNotice(null);
  }

  async function removeProject(id: string, name: string) {
    if (!confirm(`Supprimer « ${name} » ? Cette pièce et sa conversation seront effacées.`)) return;
    await api.deleteProject(id);
    if (id === project.id) newProject();
    refreshList();
  }

  async function renameProject() {
    const name = prompt("Nom de la pièce", project.name);
    if (!name) return;
    const p = { ...project, name };
    setProject(p);
    persist(p);
  }

  // ------------------------------------------------------------ paramètres
  function changeParam(prm: Param, v: string | number | boolean) {
    const p = withVersion(projectRef.current, setParam(projectRef.current.scad, prm, v), true);
    setProject(p);
    setCodeDraft(p.scad);
    window.clearTimeout(paramTimer.current);
    paramTimer.current = window.setTimeout(() => {
      compile(p.scad);
      persist(p);
    }, 350);
  }

  async function buildAllParts() {
    if (!part) return [];
    const out: { name: string; bytes: Uint8Array }[] = [];
    for (let i = 0; i < separateParts.length; i++) {
      const o = separateParts[i];
      setBusy(`Préparation des pièces ${i + 1}/${separateParts.length}…`);
      const res = await compileScad(project.scad, { [part.name]: defineValue(part, o.value) });
      if (!res.ok) throw new Error(`La pièce « ${o.label} » n'a pas pu être dessinée.`);
      out.push({ name: `${slug(project.name)}_${slug(String(o.value))}.stl`, bytes: new Uint8Array(res.stl) });
    }
    return out;
  }

  async function exportAllParts() {
    const dir = await openDialog({ directory: true, title: "Dans quel dossier enregistrer les pièces ?" });
    if (typeof dir !== "string") return;
    setError(null);
    try {
      const files = await buildAllParts();
      for (const f of files) await api.writeFile(await join(dir, f.name), f.bytes);
      setNotice(`✓ ${files.length} pièces enregistrées.`);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  function showGuide(count: number) {
    if (storageGet(GUIDE_KEY) !== "1") setGuideCount(count);
  }

  async function openAllInBambu() {
    setError(null);
    try {
      const files = await buildAllParts();
      await api.openInBambu(files);
      showGuide(files.length);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  // ------------------------------------------------------------ code manuel
  async function recompileDraft() {
    const p = withVersion(project, codeDraft);
    setProject(p);
    const err = await compile(codeDraft);
    if (!err) setTab("view");
    persist(p);
  }

  // ------------------------------------------------------------ exports
  const baseName = importedName ?? slug(project.name);

  async function exportStl() {
    if (!stl) return;
    const path = await save({ defaultPath: `${baseName}.stl`, filters: [{ name: "Modèle 3D", extensions: ["stl"] }] });
    if (path) {
      await api.writeFile(path, new Uint8Array(stl));
      setNotice("✓ Fichier enregistré.");
    }
  }

  async function exportScad() {
    if (!project.scad) return;
    const path = await save({
      defaultPath: `${slug(project.name)}.scad`,
      filters: [{ name: "OpenSCAD", extensions: ["scad"] }],
    });
    if (path) {
      await api.writeFile(path, new TextEncoder().encode(project.scad));
      setNotice("✓ Code enregistré.");
    }
  }

  async function sendToBambu() {
    if (!stl) return;
    setError(null);
    try {
      await api.openInBambu([{ name: `${baseName}.stl`, bytes: new Uint8Array(stl) }]);
      showGuide(1);
    } catch (e) {
      setError(String(e));
    }
  }

  // ------------------------------------------------------------ rendu
  const capPct = cap > 0 ? Math.min(100, (monthEur / cap) * 100) : 0;

  return (
    <div
      className={"app" + (dragOver ? " dragging" : "")}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        addFiles(e.dataTransfer.files);
      }}
    >
      <aside className="sidebar">
        <div className="brand">
          Print3D <span>Claude</span>
        </div>
        <button className="new" onClick={newProject} disabled={!!busy}>
          + Nouvelle pièce
        </button>
        <div className="projects">
          {projects.map((p) => (
            <div
              key={p.id}
              className={"project" + (p.id === project.id ? " active" : "")}
              onClick={() => openProject(p.id)}
              title={p.name}
            >
              <span className="pname">{p.name}</span>
              <button
                className="x"
                title="Supprimer"
                onClick={(e) => {
                  e.stopPropagation();
                  removeProject(p.id, p.name);
                }}
              >
                ×
              </button>
            </div>
          ))}
          {projects.length === 0 && <p className="hint">Tes pièces apparaîtront ici.</p>}
        </div>
        <div className="side-foot">
          <div className="budget" title="Coût approximatif des demandes à Claude ce mois-ci">
            <div className="budget-row">
              <span>Ce mois-ci</span>
              <b>
                {euros(monthUsd, rate)}
                {cap > 0 ? ` / ${cap.toLocaleString("fr-FR")} €` : ""}
              </b>
            </div>
            {cap > 0 && (
              <div className="bar">
                <div className={capPct >= 100 ? "full" : capPct >= 80 ? "warn" : ""} style={{ width: `${capPct}%` }} />
              </div>
            )}
            {lastCostUsd !== null && <span className="hint">Dernière demande : {euros(lastCostUsd, rate)}</span>}
          </div>
          <button className="ghost" onClick={() => setShowSettings(true)}>
            ⚙ Réglages
          </button>
        </div>
      </aside>

      <section className="chat">
        <header onDoubleClick={renameProject} title="Double-clic pour renommer">
          {project.name}
        </header>
        <div className="messages">
          {project.messages.length === 0 && (
            <div className="empty">
              <h3>Décris la pièce à imprimer</h3>
              <p>
                Ex. : « Boîte pour un paquet de cartes 89 × 56 × 60 mm avec couvercle coulissant et UNO gravé sur le
                côté ».
              </p>
              <p>Tu peux joindre une photo, ou en envoyer une depuis ton téléphone 📱.</p>
            </div>
          )}
          {project.messages.map((m, i) => (
            <div key={i} className={`msg ${m.role}${m.auto ? " auto" : ""}`}>
              {m.images?.map((img, j) => (
                <img key={j} src={`data:${img.mediaType};base64,${img.data}`} alt="" />
              ))}
              {m.docs?.map((d, j) => (
                <div key={j} className="doc-chip">
                  📄 {d.name}
                </div>
              ))}
              <div className="text">{m.auto ? "⚠ Petit souci dans le dessin, renvoyé à Claude" : displayText(m)}</div>
            </div>
          ))}
          {busy && <div className="msg assistant busy">{busy}</div>}
          <div ref={chatEnd} />
        </div>

        {error && (
          <div className="banner error">
            {error}
            <button className="x" onClick={() => setError(null)}>
              ×
            </button>
          </div>
        )}
        {notice && <div className="banner">{notice}</div>}

        <div className="composer">
          {(images.length > 0 || docs.length > 0) && (
            <div className="thumbs">
              {images.map((img, i) => (
                <div key={i} className="thumb">
                  <img src={`data:${img.mediaType};base64,${img.data}`} alt="" />
                  <button title="Retirer" onClick={() => setImages(images.filter((_, j) => j !== i))}>
                    ×
                  </button>
                </div>
              ))}
              {docs.map((d, i) => (
                <div key={i} className="thumb doc">
                  <span>📄 {d.name}</span>
                  <button title="Retirer" onClick={() => setDocs(docs.filter((_, j) => j !== i))}>
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
          <textarea
            value={input}
            placeholder={project.messages.length ? "Demande une modification…" : "Décris la pièce…"}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
            onPaste={(e) => {
              if (e.clipboardData.files.length) addFiles(e.clipboardData.files);
            }}
            rows={3}
          />
          <div className="row">
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,.pdf,.stl"
              multiple
              hidden
              onChange={(e) => {
                addFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <button className="ghost" onClick={() => fileInput.current?.click()} disabled={!!busy} title="Photo, PDF ou .stl">
              📎 Fichier
            </button>
            <button
              className="ghost"
              onClick={() => {
                setPhoneReceived([]);
                setShowPhone(true);
              }}
              title="Envoyer des photos depuis l'iPhone"
            >
              📱 Téléphone
            </button>
            <span className="grow" />
            <button onClick={send} disabled={!!busy || (!input.trim() && images.length === 0 && docs.length === 0)}>
              Envoyer
            </button>
          </div>
        </div>
      </section>

      <section className="preview">
        <div className="tabs">
          <button className={tab === "view" ? "on" : ""} onClick={() => setTab("view")}>
            Aperçu 3D
          </button>
          <button className={tab === "code" ? "on" : ""} onClick={() => setTab("code")}>
            Code
          </button>
          <span className="sep" />
          <button className="icon" onClick={undo} disabled={!!busy || history.length === 0} title="Annuler (Ctrl+Z)">
            ↶ Annuler
          </button>
          <button className="icon" onClick={redo} disabled={!!busy || future.length === 0} title="Rétablir (Ctrl+Maj+Z)">
            ↷ Rétablir
          </button>
          {project.scad && !showParams && (
            <button onClick={() => setShowParams(true)}>Paramètres ({params.length})</button>
          )}
          <span className="grow" />
          {info && (
            <span className={"dims" + (fits ? "" : " bad")}>
              {info.size.map((s) => s.toFixed(1)).join(" × ")} mm
              {fits ? " · ✓ tient sur l'imprimante" : " · ✗ trop grand pour l'imprimante (18 cm max)"}
            </span>
          )}
        </div>

        <div className="stage-wrap">
          <div className="stage">
            <div style={{ display: tab === "view" ? "block" : "none", height: "100%" }}>
              <Viewer stl={stl} fits={fits} showDims={showDims} view={view} />
              {stl && (
                <div className="view-bar">
                  {(
                    [
                      ["3d", "3D"],
                      ["dessus", "Dessus"],
                      ["face", "Face"],
                      ["cote", "Côté"],
                      ["plateau", "Plateau"],
                    ] as [ViewName, string][]
                  ).map(([n, l]) => (
                    <button key={n} onClick={() => setView((v) => ({ name: n, n: v.n + 1 }))}>
                      {l}
                    </button>
                  ))}
                  <button className={showDims ? "on" : ""} onClick={() => setShowDims((d) => !d)}>
                    📏 Cotes
                  </button>
                </div>
              )}
              {importedName && stl && <div className="imported">Modèle importé : {importedName}</div>}
              {!stl && !compileError && (
                <div className="overlay">
                  {dragOver ? "Dépose le fichier ici" : "L'aperçu de la pièce apparaîtra ici."}
                </div>
              )}
              {compileError && (
                <div className="overlay error">
                  <strong>La pièce n'a pas pu être dessinée.</strong>
                  <p>Demande à Claude de corriger, ou clique « ↶ Annuler » pour revenir à la version d'avant.</p>
                  <details>
                    <summary>Détails techniques</summary>
                    <pre>{compileError}</pre>
                  </details>
                </div>
              )}
            </div>
            {tab === "code" && (
              <div className="code">
                <textarea value={codeDraft} onChange={(e) => setCodeDraft(e.target.value)} spellCheck={false} />
                <div className="row">
                  <span className="hint">Modification manuelle du code (pour les connaisseurs).</span>
                  <span className="grow" />
                  <button onClick={recompileDraft} disabled={!!busy || !codeDraft.trim()}>
                    Recompiler
                  </button>
                </div>
              </div>
            )}
          </div>
          {project.scad && showParams && (
            <aside className="params-col">
              <div className="params-head">
                <strong>Réglages de la pièce</strong>
                <button className="x" title="Masquer" onClick={() => setShowParams(false)}>
                  ×
                </button>
              </div>
              <ParamsPanel params={params} disabled={false} onChange={changeParam} />
              {separateParts.length > 1 && (
                <div className="parts-box">
                  <p className="hint">{separateParts.length} pièces séparées : un fichier par pièce.</p>
                  <button className="ghost" onClick={exportAllParts} disabled={!!busy}>
                    Enregistrer les {separateParts.length} pièces
                  </button>
                  <button onClick={openAllInBambu} disabled={!!busy}>
                    Toutes dans Bambu Studio
                  </button>
                </div>
              )}
            </aside>
          )}
        </div>

        <div className="actions">
          <span className="hint">{info && !importedName ? `Dessinée en ${(compileMs / 1000).toFixed(1)} s` : ""}</span>
          <span className="grow" />
          <button className="ghost" onClick={exportScad} disabled={!project.scad}>
            Enregistrer le code
          </button>
          <button className="ghost" onClick={exportStl} disabled={!stl}>
            Enregistrer le fichier 3D
          </button>
          <button className="primary" onClick={sendToBambu} disabled={!stl || !fits}>
            🖨️ Ouvrir dans Bambu Studio
          </button>
        </div>
      </section>

      {showSettings && settings && (
        <SettingsDialog
          settings={settings}
          hasKey={hasKey}
          onClose={() => setShowSettings(false)}
          onSaved={(s, k) => {
            setSettings(s);
            setHasKey(k);
            setShowSettings(false);
          }}
          onUpdateFound={(u) => {
            setShowSettings(false);
            setUpdate(u);
          }}
        />
      )}
      {update && <UpdateDialog update={update} busy={!!busy} onLater={() => setUpdate(null)} />}
      {showPhone && (
        <PhoneDialog
          received={phoneReceived}
          onClose={() => {
            setShowPhone(false);
            api.phoneStop();
          }}
        />
      )}
      {guideCount > 0 && (
        <BambuGuide
          count={guideCount}
          onClose={(never) => {
            if (never) storageSet(GUIDE_KEY, "1");
            setGuideCount(0);
          }}
        />
      )}
    </div>
  );
}
