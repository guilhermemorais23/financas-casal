import { FirebaseError } from "firebase/app";
import { ApiError } from "../api/client";
import { reportError } from "../utils/reportError";

const MESSAGES: Record<string, string> = {
  "auth/email-already-in-use": "Esse email já tem uma conta.",
  "auth/invalid-credential": "Email ou senha incorretos.",
  "auth/invalid-email": "Email inválido.",
  "auth/weak-password": "Senha muito fraca (mínimo 6 caracteres).",
  "auth/popup-closed-by-user": "Login cancelado.",
  "auth/cancelled-popup-request": "Login cancelado.",
  "auth/network-request-failed": "Falha de conexão. Tente de novo.",
  "auth/too-many-requests": "Muitas tentativas. Espere um pouco e tente de novo.",
  "auth/wrong-password": "Senha incorreta.",
  "auth/requires-recent-login": "Por segurança, confirme sua senha atual pra trocar o email.",
  "auth/operation-not-allowed": "Sua conta usa login do Google -- o email é gerenciado por lá.",
  "auth/email-already-exists": "Esse email já está em uso por outra conta.",
  "auth/user-disabled": "Essa conta foi bloqueada. Se achar que foi engano, escreva pra gente.",
};

export function authErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof FirebaseError) {
    // Erro de login que o app não conhece: a pessoa ficou de fora sem saber
    // por quê, então o dono precisa saber.
    if (!MESSAGES[err.code]) reportError(err);
    return MESSAGES[err.code] ?? fallback;
  }
  if (err instanceof ApiError) {
    return err.message;
  }
  reportError(err);
  return fallback;
}
