import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { getVersion } from "@tauri-apps/api/app";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { api, MODELS, type Settings } from "../lib/api";

type Props = {
  settings: Settings;
  hasKey: boolean;
  onClose: () => void;
  onSaved: (s: Settings, hasKey: boolean) => void;
  onUpdateFound: (u: Update) => void;
};

export default function SettingsDialog({ settings, hasKey, onClose, onSaved, onUpdateFound }: Props) {
  const [key, setKey] = useState("");
  const [keySaved, setKeySaved] = useState(hasKey);
  const [model, setModel] = useState(settings.model);
  const [custom, setCustom] = useState(!MODELS.some((m) => m.id === settings.model));
  const [bambuPath, setBambuPath] = useState(settings.bambuPath ?? "");
  const [maxTokens, setMaxTokens] = useState(settings.maxTokens);
  const [cap, setCap] = useState(settings.monthlyCapEur);
  const [rate, setRate] = useState(settings.eurRate);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const [version, setVersion] = useState("");
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    getVersion().then(setVersion).catch(() => {});
  }, []);

  async function checkUpdate() {
    setError(null);
    setInfo(null);
    setChecking(true);
    try {
      const u = await check();
      if (u) onUpdateFound(u);
      else setInfo(`Print3D est à jour (version ${version}).`);
    } catch {
      setError("Impossible de vérifier les mises à jour (pas d'internet, ou aucune version publiée).");
    } finally {
      setChecking(false);
    }
  }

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
    const s: Settings = {
      model: model.trim(),
      bambuPath: bambuPath.trim() || null,
      maxTokens,
      monthlyCapEur: Math.max(0, cap),
      eurRate: rate > 0 ? rate : 0.92,
    };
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
          <label>Budget mensuel</label>
          <p className="hint">
            Au-delà, l'appli demande confirmation avant chaque demande à Claude. 0 = pas de limite. Le coût affiché est une
            estimation à partir des tarifs publics.
          </p>
          <div className="row small">
            <span>Plafond</span>
            <input type="number" min={0} step={1} value={cap} onChange={(e) => setCap(Number(e.target.value) || 0)} />
            <span>€ par mois</span>
            <span className="grow" />
            <span>1 $ =</span>
            <input
              type="number"
              min={0.5}
              max={1.5}
              step={0.01}
              value={rate}
              onChange={(e) => setRate(Number(e.target.value) || 0.92)}
            />
            <span>€</span>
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

        <section>
          <label>Mises à jour</label>
          <div className="row small">
            <span>Version installée : {version || "…"}</span>
            <span className="grow" />
            <button className="ghost" onClick={checkUpdate} disabled={checking}>
              {checking ? "Recherche…" : "Rechercher une mise à jour"}
            </button>
          </div>
          <p className="hint">L'appli vérifie aussi toute seule au démarrage.</p>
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
