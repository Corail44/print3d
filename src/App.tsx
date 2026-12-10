import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import Viewer from "./components/Viewer";
import SettingsDialog from "./components/SettingsDialog";
import {
  A1_MINI,
  api,
  newId,
  slug,
  type ImageAttachment,
  type Msg,
  type Project,
  type ProjectSummary,
  type Settings,
} from "./lib/api";
import { compileScad, extractScad, stlInfo } from "./lib/openscad";

const MAX_AUTO_FIX = 2;

function emptyProject(): Project {
  return { id: newId(), name: "Nouvelle pièce", updatedAt: Date.now(), messages: [], scad: "" };
}

/** Texte affiché dans le chat : le bloc de code est remplacé par une étiquette. */
function displayText(m: Msg) {
  if (m.role === "user") return m.text;
  return m.text.replace(/```(?:openscad|scad)\s*\n[\s\S]*?```/gi, "⟨ code OpenSCAD mis à jour ⟩").trim();
}

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [hasKey, setHasKey] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [project, setProject] = useState<Project>(emptyProject);

  const [input, setInput] = useState("");
  const [images, setImages] = useState<ImageAttachment[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [stl, setStl] = useState<ArrayBuffer | null>(null);
  const [compileMs, setCompileMs] = useState(0);
  const [compileError, setCompileError] = useState<string | null>(null);
  const [tab, setTab] = useState<"view" | "code">("view");
  const [codeDraft, setCodeDraft] = useState("");
  const [usage, setUsage] = useState({ input: 0, output: 0 });

  const chatEnd = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const info = useMemo(() => (stl ? stlInfo(stl) : null), [stl]);
  const fits = !info || info.size.every((s) => s <= A1_MINI + 0.01);

  // ------------------------------------------------------------ chargement
  useEffect(() => {
    (async () => {
      const [s, k, p] = await Promise.all([api.getSettings(), api.apiKeyStatus(), api.listProjects()]);
      setSettings(s);
      setHasKey(k);
      setProjects(p);
      if (!k) setShowSettings(true);
    })().catch((e) => setError(String(e)));
  }, []);

  useEffect(() => {
    chatEnd.current?.scrollIntoView({ behavior: "smooth" });
  }, [project.messages, busy]);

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
    setBusy("Compilation OpenSCAD…");
    const res = await compileScad(code);
    setBusy(null);
    setCompileMs(res.ms);
    if (res.ok) {
      setStl(res.stl);
      setCompileError(null);
      return null;
    }
    setCompileError(res.error);
    return res.error;
  }, []);

  // ------------------------------------------------------------ chat
  async function send() {
    const text = input.trim();
    if ((!text && images.length === 0) || busy) return;
    if (!hasKey) {
      setShowSettings(true);
      return;
    }
    setError(null);
    setNotice(null);

    let p: Project = {
      ...project,
      name: project.messages.length === 0 ? text.slice(0, 48) || "Pièce depuis une image" : project.name,
      messages: [...project.messages, { role: "user", text, images: images.length ? images : undefined }],
    };
    setProject(p);
    setInput("");
    setImages([]);

    try {
      for (let attempt = 0; attempt <= MAX_AUTO_FIX; attempt++) {
        setBusy(attempt === 0 ? "Claude conçoit la pièce…" : `Claude corrige l'erreur (essai ${attempt})…`);
        const reply = await api.chat(p.messages);
        setUsage((u) => ({ input: u.input + reply.inputTokens, output: u.output + reply.outputTokens }));
        p = { ...p, messages: [...p.messages, { role: "assistant", text: reply.text }] };
        setProject(p);

        if (reply.stopReason === "max_tokens")
          setNotice("Réponse coupée (longueur max. atteinte). Augmente la limite dans Réglages.");

        const code = extractScad(reply.text);
        if (!code) break; // simple réponse texte

        p = { ...p, scad: code };
        setProject(p);
        setCodeDraft(code);
        const err = await compile(code);
        if (!err) break;
        if (attempt === MAX_AUTO_FIX) {
          setNotice("La compilation échoue encore. Décris le problème à Claude ou corrige le code à la main.");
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

  async function attach(files: FileList | null) {
    if (!files) return;
    const out: ImageAttachment[] = [];
    for (const f of Array.from(files).slice(0, 4)) {
      if (!/^image\/(png|jpeg|webp|gif)$/.test(f.type)) continue;
      if (f.size > 5 * 1024 * 1024) {
        setError(`${f.name} dépasse 5 Mo.`);
        continue;
      }
      const data = await new Promise<string>((res) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result).split(",")[1]);
        r.readAsDataURL(f);
      });
      out.push({ mediaType: f.type, data });
    }
    setImages((prev) => [...prev, ...out].slice(0, 4));
  }

  // ------------------------------------------------------------ projets
  async function openProject(id: string) {
    if (busy) return;
    const p = await api.loadProject(id);
    setProject(p);
    setCodeDraft(p.scad);
    setStl(null);
    setCompileError(null);
    setError(null);
    setNotice(null);
    if (p.scad) compile(p.scad);
  }

  function newProject() {
    if (busy) return;
    setProject(emptyProject());
    setCodeDraft("");
    setStl(null);
    setCompileError(null);
    setError(null);
    setNotice(null);
  }

  async function removeProject(id: string) {
    if (!confirm("Supprimer ce projet ?")) return;
    await api.deleteProject(id);
    if (id === project.id) newProject();
    refreshList();
  }

  async function renameProject() {
    const name = prompt("Nom du projet", project.name);
    if (!name) return;
    const p = { ...project, name };
    setProject(p);
    persist(p);
  }

  // ------------------------------------------------------------ code manuel
  async function recompileDraft() {
    const p = { ...project, scad: codeDraft };
    setProject(p);
    const err = await compile(codeDraft);
    if (!err) setTab("view");
    persist(p);
  }

  // ------------------------------------------------------------ exports
  async function exportStl() {
    if (!stl) return;
    const path = await save({
      defaultPath: `${slug(project.name)}.stl`,
      filters: [{ name: "STL", extensions: ["stl"] }],
    });
    if (path) {
      await api.writeFile(path, new Uint8Array(stl));
      setNotice("STL exporté.");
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
      setNotice("Fichier .scad exporté.");
    }
  }

  async function sendToBambu() {
    if (!stl) return;
    setError(null);
    try {
      await api.openInBambu(`${slug(project.name)}.stl`, new Uint8Array(stl));
      setNotice("Ouvert dans Bambu Studio : tranche puis « Imprimer » pour envoyer à l'A1 mini.");
    } catch (e) {
      setError(String(e));
    }
  }

  // ------------------------------------------------------------ rendu
  return (
    <div className="app">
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
            >
              <span className="pname">{p.name}</span>
              <button
                className="x"
                title="Supprimer"
                onClick={(e) => {
                  e.stopPropagation();
                  removeProject(p.id);
                }}
              >
                ×
              </button>
            </div>
          ))}
          {projects.length === 0 && <p className="hint">Tes pièces apparaîtront ici.</p>}
        </div>
        <div className="side-foot">
          <button className="ghost" onClick={() => setShowSettings(true)}>
            ⚙ Réglages
          </button>
          {(usage.input > 0 || usage.output > 0) && (
            <p className="hint">
              Session : {usage.input.toLocaleString("fr-FR")} tokens envoyés, {usage.output.toLocaleString("fr-FR")}{" "}
              reçus
            </p>
          )}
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
                côté ». Tu peux joindre une photo.
              </p>
            </div>
          )}
          {project.messages.map((m, i) => (
            <div key={i} className={`msg ${m.role}${m.auto ? " auto" : ""}`}>
              {m.images?.map((img, j) => (
                <img key={j} src={`data:${img.mediaType};base64,${img.data}`} alt="" />
              ))}
              <div className="text">{m.auto ? "⚠ Erreur de compilation renvoyée à Claude" : displayText(m)}</div>
            </div>
          ))}
          {busy && <div className="msg assistant busy">{busy}</div>}
          <div ref={chatEnd} />
        </div>

        {error && <div className="banner error">{error}</div>}
        {notice && <div className="banner">{notice}</div>}

        <div className="composer">
          {images.length > 0 && (
            <div className="thumbs">
              {images.map((img, i) => (
                <div key={i} className="thumb">
                  <img src={`data:${img.mediaType};base64,${img.data}`} alt="" />
                  <button onClick={() => setImages(images.filter((_, j) => j !== i))}>×</button>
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
              const files = e.clipboardData.files;
              if (files.length) attach(files);
            }}
            rows={3}
          />
          <div className="row">
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              hidden
              onChange={(e) => {
                attach(e.target.files);
                e.target.value = "";
              }}
            />
            <button className="ghost" onClick={() => fileInput.current?.click()} disabled={!!busy}>
              📎 Image
            </button>
            <span className="grow" />
            <button onClick={send} disabled={!!busy || (!input.trim() && images.length === 0)}>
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
            Code OpenSCAD
          </button>
          <span className="grow" />
          {info && (
            <span className={"dims" + (fits ? "" : " bad")}>
              {info.size.map((s) => s.toFixed(1)).join(" × ")} mm
              {fits ? " · tient sur l'A1 mini" : " · TROP GRAND pour l'A1 mini (180 mm)"}
            </span>
          )}
        </div>

        <div className="stage">
          <div style={{ display: tab === "view" ? "block" : "none", height: "100%" }}>
            <Viewer stl={stl} fits={fits} />
            {!stl && !compileError && <div className="overlay">L'aperçu apparaîtra ici.</div>}
            {compileError && (
              <div className="overlay error">
                <strong>Erreur de compilation</strong>
                <pre>{compileError}</pre>
              </div>
            )}
          </div>
          {tab === "code" && (
            <div className="code">
              <textarea value={codeDraft} onChange={(e) => setCodeDraft(e.target.value)} spellCheck={false} />
              <div className="row">
                <span className="hint">Tu peux modifier le code directement.</span>
                <span className="grow" />
                <button onClick={recompileDraft} disabled={!!busy || !codeDraft.trim()}>
                  Recompiler
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="actions">
          <span className="hint">
            {info ? `${info.triangles.toLocaleString("fr-FR")} triangles · compilé en ${(compileMs / 1000).toFixed(1)} s` : ""}
          </span>
          <span className="grow" />
          <button className="ghost" onClick={exportScad} disabled={!project.scad}>
            Exporter .scad
          </button>
          <button className="ghost" onClick={exportStl} disabled={!stl}>
            Exporter STL
          </button>
          <button className="primary" onClick={sendToBambu} disabled={!stl || !fits}>
            Ouvrir dans Bambu Studio →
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
        />
      )}
    </div>
  );
}
