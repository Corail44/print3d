import { useEffect, useState } from "react";
import { api, type PhoneInfo } from "../lib/api";

type Props = { received: string[]; onClose: () => void };

/** QR code à scanner avec l'iPhone pour envoyer photos et fichiers à l'appli. */
export default function PhoneDialog({ received, onClose }: Props) {
  const [info, setInfo] = useState<PhoneInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.phoneStart().then(setInfo).catch((e) => setError(String(e)));
  }, []);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal phone" onClick={(e) => e.stopPropagation()}>
        <h2>📱 Envoyer depuis le téléphone</h2>
        {error && <p className="error">{error}</p>}
        {!info && !error && <p className="hint">Préparation…</p>}
        {info && (
          <div className="phone-body">
            <div className="qr" dangerouslySetInnerHTML={{ __html: info.qrSvg }} />
            <ol className="steps">
              <li>
                Ouvre l'<b>appareil photo</b> de l'iPhone.
              </li>
              <li>Vise ce carré noir et blanc.</li>
              <li>
                Touche le <b>lien jaune</b> qui apparaît.
              </li>
              <li>Prends une photo ou choisis tes photos et fichiers : ils arrivent ici tout seuls.</li>
            </ol>
          </div>
        )}
        <p className="hint">
          Le téléphone et l'ordinateur doivent être sur le <b>même Wi-Fi</b>. Si Windows demande une autorisation
          réseau, clique sur « Autoriser ».
        </p>
        {received.length > 0 && (
          <div className="received">
            <strong>Reçu :</strong>
            {received.map((r, i) => (
              <div key={i}>✓ {r}</div>
            ))}
          </div>
        )}
        {info && (
          <details className="hint">
            <summary>Le QR code ne marche pas ?</summary>
            Tape cette adresse dans Safari sur le téléphone : <code>{info.url}</code>
          </details>
        )}
        <div className="row end">
          <button onClick={onClose}>{received.length ? "Terminé" : "Fermer"}</button>
        </div>
      </div>
    </div>
  );
}
