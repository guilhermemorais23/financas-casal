// Manda pro servidor o erro que aconteceu na tela de alguém, pro dono ver em
// Admin > Logs sem depender de a pessoa reclamar. Nunca atrapalha o app: se o
// envio falhar, fica por isso mesmo.
import { ApiError } from "../api/client";
import { isChunkLoadError } from "./appRecovery";

const API_URL = import.meta.env.VITE_API_URL;
// Por abertura do app: o mesmo erro vai uma vez, e no máximo cinco diferentes.
const MAX_REPORTS = 5;
const sent = new Set<string>();

// Não é defeito do app: a internet caiu, a pessoa saiu da tela no meio do
// pedido, o servidor já respondeu (e já anotou) o erro, ou o navegador avisa
// de algo que não quebra nada.
const NOISE = /failed to fetch|load failed|networkerror|network request failed|network-request-failed|aborterror|aborted|resizeobserver|^script error/i;

// O endereço do convite e do relatório compartilhado traz um código secreto,
// e a mensagem pode citar um e-mail: nenhum dos dois sai daqui.
export function cleanPath(path: string): string {
  return path.replace(/^\/(r|invite)\/.+/, "/$1/...").split("?")[0];
}
const cleanText = (value: string) => value.replace(/[^\s@"'<>]+@[^\s@"'<>]+/g, "(email)").replace(/\/(r|invite)\/[^\s"')]+/g, "/$1/...");

export function reportError(error: unknown): void {
  if (error instanceof ApiError) return;
  const message = error instanceof Error ? `${error.name}: ${error.message}` : typeof error === "string" ? error : "";
  if (!message || NOISE.test(message) || sent.size >= MAX_REPORTS || sent.has(message)) return;
  sent.add(message);
  void fetch(`${API_URL}/client-errors`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    // keepalive: o app costuma recarregar logo depois de um erro.
    keepalive: true,
    body: JSON.stringify({
      message: cleanText(message).slice(0, 300),
      stack: error instanceof Error ? cleanText(error.stack ?? "").slice(0, 2000) : "",
      page: cleanPath(window.location.pathname),
      version: __APP_VERSION__,
    }),
  }).catch(() => undefined);
}

export function resetReports(): void {
  sent.clear();
}

// Chamar uma vez ao iniciar. Aba com versão antiga depois de um deploy não
// conta: a recuperação (appRecovery.ts) já cuida e recarrega sozinha.
export function initErrorReports(): void {
  window.addEventListener("error", (event) => {
    if (event.error && !isChunkLoadError(event.error)) reportError(event.error);
  });
  window.addEventListener("unhandledrejection", (event) => {
    if (!isChunkLoadError(event.reason)) reportError(event.reason);
  });
}
