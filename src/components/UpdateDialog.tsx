import { useState } from "react";
import type { Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";

type Props = { update: Update; busy: boolean; onLater: () => void };

/** Proposition de mise à jour : téléchargement avec progression, installation, redémarrage. */
export default function UpdateDialog({ update, busy, onLater }: Props) {
  const [phase, setPhase] = useState<"ask" | "download" | "install" | "error">("ask");
  const [done, setDone] = useState(0);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);

  async function install() {
    setPhase("download");
    try {
      let got = 0;
      await update.downloadAndInstall((ev) => {
        if (ev.event === "Started") setTotal(ev.data.contentLength ?? 0);
        else if (ev.event === "Progress") {
          got += ev.data.chunkLength;
          setDone(got);
        } else if (ev.event === "Finished") setPhase("install");
      });
      await relaunch(); // sous Windows, l'installeur relance déjà l'appli
    } catch (e) {
      setError(String(e));
      setPhase("error");
    }
  }

  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  const mb = (n: number) => (n / 1024 / 1024).toLocaleString("fr-FR", { maximumFractionDigits: 1 });

  return (
    <div className="modal-backdrop">
      <div className="modal update">
        <h2>✨ Nouvelle version disponible</h2>
        <p>
          La version <b>{update.version}</b> de Print3D est prête
          {update.currentVersion ? ` (tu as la ${update.currentVersion})` : ""}.
        </p>
        {update.body && phase === "ask" && <div className="notes">{update.body}</div>}

        {phase === "ask" && busy && (
          <p className="hint">Une pièce est en cours de préparation : attends qu'elle soit finie pour mettre à jour.</p>
        )}

        {(phase === "download" || phase === "install") && (
          <div className="progress">
            <div className="bar big">
              <div style={{ width: phase === "install" ? "100%" : `${pct}%` }} />
            </div>
            <p className="hint">
              {phase === "install"
                ? "Installation… l'appli va redémarrer toute seule."
                : total > 0
                  ? `Téléchargement : ${mb(done)} / ${mb(total)} Mo (${pct} %)`
                  : "Téléchargement…"}
            </p>
          </div>
        )}

        {phase === "error" && (
          <p className="error">
            La mise à jour n'a pas pu s'installer. Vérifie la connexion internet et réessaie plus tard.
            <br />
            <small>{error}</small>
          </p>
        )}

        <div className="row end">
          {(phase === "ask" || phase === "error") && (
            <button className="ghost" onClick={onLater}>
              Plus tard
            </button>
          )}
          {phase === "ask" && (
            <button onClick={install} disabled={busy}>
              Mettre à jour maintenant
            </button>
          )}
          {phase === "error" && <button onClick={install}>Réessayer</button>}
        </div>
      </div>
    </div>
  );
}
