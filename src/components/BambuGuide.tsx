import { useState } from "react";

type Props = { count: number; onClose: (dontShowAgain: boolean) => void };

/** Étapes à suivre dans Bambu Studio après l'ouverture de la pièce. */
export default function BambuGuide({ count, onClose }: Props) {
  const [never, setNever] = useState(false);
  return (
    <div className="modal-backdrop" onClick={() => onClose(never)}>
      <div className="modal guide" onClick={(e) => e.stopPropagation()}>
        <h2>🖨️ Dernière étape, dans Bambu Studio</h2>
        <p className="hint">
          {count > 1 ? `Les ${count} pièces s'ouvrent` : "La pièce s'ouvre"} dans Bambu Studio (ça peut prendre quelques
          secondes). Ensuite :
        </p>
        <ol className="steps big">
          <li>
            Si Bambu Studio demande s'il faut charger le fichier comme un <b>projet</b> ou des <b>objets</b>, choisis
            <b> objets</b>.
          </li>
          <li>
            En haut à gauche, vérifie que l'imprimante est <b>Bambu Lab A1 mini</b> et le filament <b>PLA</b>.
          </li>
          <li>
            Clique sur <b>« Découper la plaque »</b> (bouton en haut à droite, <i>Slice plate</i> en anglais) et attends la
            fin.
          </li>
          <li>
            Clique sur <b>« Imprimer la plaque »</b> (<i>Print plate</i>), choisis l'imprimante puis <b>Envoyer</b>.
          </li>
        </ol>
        <p className="hint">
          Pense à vérifier que le plateau de l'imprimante est propre et vide avant de lancer l'impression.
        </p>
        <div className="row end">
          <label className="never">
            <input type="checkbox" checked={never} onChange={(e) => setNever(e.target.checked)} /> Ne plus afficher
          </label>
          <span className="grow" />
          <button onClick={() => onClose(never)}>J'ai compris</button>
        </div>
      </div>
    </div>
  );
}
