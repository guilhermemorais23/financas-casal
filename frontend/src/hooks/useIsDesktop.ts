import { useSyncExternalStore } from "react";

// PC (menu lateral à vista, a partir de 1024px, igual ao CSS). Pras telas que
// têm um desenho próprio pro computador, e não o do celular esticado.
const query = typeof window === "undefined" ? null : window.matchMedia("(min-width: 1024px)");

function subscribe(onChange: () => void) {
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
}

export function useIsDesktop(): boolean {
  return useSyncExternalStore(subscribe, () => query?.matches ?? false);
}
