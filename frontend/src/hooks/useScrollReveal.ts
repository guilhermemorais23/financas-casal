import { useEffect, type RefObject } from "react";

// O que entra suave quando a tela desce: cards, dias do extrato e linhas de conta.
const REVEAL = ".ui-day, .ui-sec, .card, .bill-row, .ui-card-tile-box";

// Ao descer a tela, o que ainda não tinha aparecido sobe um pouquinho enquanto
// entra. Nada fica escondido esperando: a animação só roda no momento em que
// o item entra, então se algo falhar ele aparece normal. O que já está à
// vista quando a tela abre não se mexe, e cada item anima uma vez só.
export function useScrollReveal(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = ref.current;
    if (!root || typeof IntersectionObserver === "undefined" || typeof root.animate !== "function") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

    const seen = new WeakSet<Element>();
    const waiting = new WeakSet<Element>();
    const onScreen = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) {
          waiting.add(entry.target);
          continue;
        }
        onScreen.unobserve(entry.target);
        // Só quem estava embaixo da dobra; subindo de volta não anima.
        if (waiting.has(entry.target) && entry.boundingClientRect.top > 0) {
          entry.target.animate(
            [
              { opacity: 0.2, transform: "translateY(18px) scale(0.985)" },
              { opacity: 1, transform: "none" },
            ],
            { duration: 420, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
          );
        }
      }
    });

    function watch() {
      for (const element of root!.querySelectorAll(REVEAL)) {
        if (seen.has(element)) continue;
        seen.add(element);
        // Um card dentro de um dia já sobe junto com o dia.
        if (!element.parentElement?.closest(REVEAL)) onScreen.observe(element);
      }
    }
    watch();
    const changes = new MutationObserver(watch);
    changes.observe(root, { childList: true, subtree: true });
    return () => {
      changes.disconnect();
      onScreen.disconnect();
    };
  }, [ref]);
}
