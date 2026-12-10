import { invoke } from "@tauri-apps/api/core";

export type Settings = { model: string; bambuPath: string | null; maxTokens: number };
export type ImageAttachment = { mediaType: string; data: string };
export type Msg = {
  role: "user" | "assistant";
  text: string;
  images?: ImageAttachment[];
  auto?: boolean; // message généré par l'appli (erreur de compilation renvoyée à Claude)
};
export type Project = { id: string; name: string; updatedAt: number; messages: Msg[]; scad: string };
export type ProjectSummary = { id: string; name: string; updatedAt: number };
export type ChatReply = { text: string; stopReason: string; inputTokens: number; outputTokens: number };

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
  detectBambu: () => invoke<string | null>("detect_bambu_studio"),
  openInBambu: (fileName: string, bytes: Uint8Array) =>
    invoke<string>("open_in_bambu", { fileName, base64: toBase64(bytes) }),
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
