import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, MODELS, type Settings } from "../lib/api";

type Props = {
  settings: Settings;
  hasKey: boolean;
  onClose: () => void;
  onSaved: (s: Settings, hasKey: boolean) => void;
};

export default function SettingsDialog({ settings, hasKey, onClose, onSaved }: Props) {
  const [key, setKey] = useState("");
  const [keySaved, setKeySaved] = useState(hasKey);
  const [model, setModel] = useState(settings.model);
  const [custom, setCustom] = useState(!MODELS.some((m) => m.id === settings.model));
  const [bambuPath, setBambuPath] = useState(settings.bambuPath ?? "");
  const [maxTokens, setMaxTokens] = useState(settings.maxTokens);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    if (!bambuPath) api.detectBambu().then((p) => p && setBambuPath(p));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function saveKey() {
    setError(null);
    try {
      await api.setApiKey(key);
      setKey("");
      setKeySaved(true);
      setInfo("Clé enregistrée dans le trousseau du système.");
    } catch (e) {
      setError(String(e));
    }
  }

  async function removeKey() {
    await api.deleteApiKey();
    setKeySaved(false);
    setInfo("Clé supprimée.");
  }

  async function browse() {
    const p = await open({ multiple: false, directory: false, title: "Emplacement de Bambu Studio" });
    if (typeof p === "string") setBambuPath(p);
  }

  async function detect() {
    const p = await api.detectBambu();
    if (p) {
      setBambuPath(p);
      setInfo("Bambu Studio trouvé.");
    } else setError("Bambu Studio introuvable aux emplacements habituels.");
  }

  async function save() {
    const s: Settings = { model: model.trim(), bambuPath: bambuPath.trim() || null, maxTokens };
    await api.saveSettings(s);
    onSaved(s, keySaved);
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Réglages</h2>

        <section>
          <label>Clé API Claude</label>
          <p className="hint">
            {keySaved ? "✓ Une clé est enregistrée dans le trousseau." : "Aucune clé enregistrée."} Crée une clé sur
            console.anthropic.com → API Keys.
          </p>
          <div className="row">
            <input
              type="password"
              placeholder="sk-ant-…"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              autoComplete="off"
            />
            <button onClick={saveKey} disabled={!key.trim()}>
              Enregistrer
            </button>
            {keySaved && (
              <button className="ghost" onClick={removeKey}>
                Supprimer
              </button>
            )}
          </div>
        </section>

        <section>
          <label>Modèle</label>
          <select
            value={custom ? "__custom" : model}
            onChange={(e) => {
              if (e.target.value === "__custom") setCustom(true);
              else {
                setCustom(false);
                setModel(e.target.value);
              }
            }}
          >
            {MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
            <option value="__custom">Autre (identifiant libre)…</option>
          </select>
          {custom && <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="claude-…" />}
          <div className="row small">
            <span>Longueur max. de réponse</span>
            <input
              type="number"
              min={2000}
              max={64000}
              step={1000}
              value={maxTokens}
              onChange={(e) => setMaxTokens(Number(e.target.value) || 16000)}
            />
            <span>tokens</span>
          </div>
        </section>

        <section>
          <label>Bambu Studio</label>
          <div className="row">
            <input
              value={bambuPath}
              onChange={(e) => setBambuPath(e.target.value)}
              placeholder="/Applications/BambuStudio.app ou C:\Program Files\Bambu Studio\bambu-studio.exe"
            />
            <button className="ghost" onClick={detect}>
              Détecter
            </button>
            <button className="ghost" onClick={browse}>
              Parcourir
            </button>
          </div>
        </section>

        {error && <p className="error">{error}</p>}
        {info && !error && <p className="ok">{info}</p>}

        <div className="row end">
          <button className="ghost" onClick={onClose}>
            Annuler
          </button>
          <button onClick={save}>Enregistrer les réglages</button>
        </div>
      </div>
    </div>
  );
}
