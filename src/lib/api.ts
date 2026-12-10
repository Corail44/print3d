import { invoke } from "@tauri-apps/api/core";

export type Settings = {
  model: string;
  bambuPath: string | null;
  maxTokens: number;
  eurRate: number;
  monthlyCapEur: number;
};
export type ImageAttachment = { mediaType: string; data: string };
export type DocAttachment = { name: string; data: string }; // PDF
export type Msg = {
  role: "user" | "assistant";
  text: string;
  images?: ImageAttachment[];
  docs?: DocAttachment[];
  auto?: boolean; // message généré par l'appli (erreur de compilation renvoyée à Claude)
};
export type Project = {
  id: string;
  name: string;
  updatedAt: number;
  messages: Msg[];
  scad: string;
  history?: string[]; // versions précédentes du code (pour « Annuler »)
};
export type ProjectSummary = { id: string; name: string; updatedAt: number };
export type ChatReply = {
  text: string;
  stopReason: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  monthUsd: number;
};
export type Usage = { month: string; usd: number; requests: number };
export type PhoneInfo = { url: string; qrSvg: string };
export type PhoneFile = { name: string; mediaType: string; data: string };

export const MODELS = [
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 (rapide, recommandé)" },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5 (plus précis, plus cher)" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 (très rapide, pièces simples)" },
];

export const A1_MINI = 180;

function toApiMessages(msgs: Msg[]) {
  return msgs.map((m) => ({
    role: m.role,
    content: [
      ...(m.docs ?? []).map((d) => ({
        type: "document",
        source: { type: "base64", media_type: "application/pdf", data: d.data },
        title: d.name,
      })),
      ...(m.images ?? []).map((img) => ({
        type: "image",
        source: { type: "base64", media_type: img.mediaType, data: img.data },
      })),
      { type: "text", text: m.text || "(image)" },
    ],
  }));
}

export const api = {
  apiKeyStatus: () => invoke<boolean>("api_key_status"),
  setApiKey: (key: string) => invoke<void>("set_api_key", { key }),
  deleteApiKey: () => invoke<void>("delete_api_key"),
  getSettings: () => invoke<Settings>("get_settings"),
  saveSettings: (settings: Settings) => invoke<void>("save_settings", { settings }),
  chat: (msgs: Msg[]) => invoke<ChatReply>("claude_chat", { messages: toApiMessages(msgs) }),
  listProjects: () => invoke<ProjectSummary[]>("list_projects"),
  loadProject: (id: string) => invoke<Project>("load_project", { id }),
  saveProject: (project: Project) => invoke<void>("save_project", { project }),
  deleteProject: (id: string) => invoke<void>("delete_project", { id }),
  writeFile: (path: string, bytes: Uint8Array) => invoke<void>("write_file", { path, base64: toBase64(bytes) }),
  getUsage: () => invoke<Usage>("get_usage"),
  phoneStart: () => invoke<PhoneInfo>("phone_start"),
  phoneStop: () => invoke<void>("phone_stop"),
  detectBambu: () => invoke<string | null>("detect_bambu_studio"),
  openInBambu: (files: { name: string; bytes: Uint8Array }[]) =>
    invoke<string[]>("open_in_bambu", {
      files: files.map((f) => ({ name: f.name, base64: toBase64(f.bytes) })),
    }),
};

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(s);
}

export function newId() {
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
}

export function slug(name: string) {
  return (
    name
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_|_$/g, "")
      .slice(0, 40)
      .toLowerCase() || "piece"
  );
}

export function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function euros(usd: number, rate: number) {
  return (usd * rate).toLocaleString("fr-FR", { style: "currency", currency: "EUR", minimumFractionDigits: 2 });
}
