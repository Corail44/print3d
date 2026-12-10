import { useMemo } from "react";
import type { Param } from "../lib/params";

type Props = {
  params: Param[];
  disabled: boolean;
  onChange: (p: Param, v: string | number | boolean) => void;
};

/** Panneau de paramètres (équivalent du Customizer d'OpenSCAD, intégré à l'appli). */
export default function ParamsPanel({ params, disabled, onChange }: Props) {
  const sections = useMemo(() => {
    const map = new Map<string, Param[]>();
    for (const p of params) map.set(p.section, [...(map.get(p.section) ?? []), p]);
    return [...map.entries()];
  }, [params]);

  if (params.length === 0)
    return (
      <div className="params empty-params">
        <p>Aucun paramètre réglable dans ce modèle.</p>
        <p className="hint">Demande à Claude : « mets les dimensions en paramètres ».</p>
      </div>
    );

  return (
    <div className="params">
      {sections.map(([name, list]) => (
        <section key={name}>
          <h4>{name}</h4>
          {list.map((p) => (
            <div className="param" key={p.name}>
              <label title={p.name}>
                <span className="pn">{p.name.replace(/_/g, " ")}</span>
                {p.description && <span className="pd">{p.description}</span>}
              </label>
              <Control p={p} disabled={disabled} onChange={(v) => onChange(p, v)} />
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

function Control({
  p,
  disabled,
  onChange,
}: {
  p: Param;
  disabled: boolean;
  onChange: (v: string | number | boolean) => void;
}) {
  switch (p.kind) {
    case "bool":
      return (
        <input
          type="checkbox"
          className="check"
          checked={Boolean(p.value)}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
      );
    case "select":
      return (
        <select
          value={String(p.value)}
          disabled={disabled}
          onChange={(e) => {
            const opt = p.options!.find((o) => String(o.value) === e.target.value);
            onChange(opt ? opt.value : e.target.value);
          }}
        >
          {!p.options!.some((o) => String(o.value) === String(p.value)) && (
            <option value={String(p.value)}>{String(p.value)}</option>
          )}
          {p.options!.map((o) => (
            <option key={String(o.value)} value={String(o.value)}>
              {o.label}
            </option>
          ))}
        </select>
      );
    case "range":
      return (
        <div className="range">
          <input
            type="range"
            min={p.min}
            max={p.max}
            step={p.step}
            value={Number(p.value)}
            disabled={disabled}
            onChange={(e) => onChange(Number(e.target.value))}
          />
          <NumberInput value={Number(p.value)} step={p.step} disabled={disabled} onCommit={onChange} />
        </div>
      );
    case "number":
      return <NumberInput value={Number(p.value)} disabled={disabled} onCommit={onChange} />;
    default:
      return (
        <input
          defaultValue={String(p.value)}
          key={String(p.value)}
          disabled={disabled}
          onBlur={(e) => e.target.value !== p.value && onChange(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        />
      );
  }
}

/** Champ numérique validé à la sortie du champ ou sur Entrée (évite une recompilation par touche). */
function NumberInput({
  value,
  step,
  disabled,
  onCommit,
}: {
  value: number;
  step?: number;
  disabled: boolean;
  onCommit: (v: number) => void;
}) {
  return (
    <input
      type="number"
      className="num"
      defaultValue={value}
      key={value}
      step={step ?? "any"}
      disabled={disabled}
      onBlur={(e) => {
        const v = Number(e.target.value);
        if (!Number.isNaN(v) && v !== value) onCommit(v);
      }}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
    />
  );
}
