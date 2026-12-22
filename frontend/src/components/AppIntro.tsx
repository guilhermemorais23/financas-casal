import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";

const PLAYED_KEY = "par:intro";
// Um pouco mais que a animação do CSS (.app-intro em ui-v2.css).
const INTRO_MS = 1750;

function readPlayed(): boolean {
  try {
    return sessionStorage.getItem(PLAYED_KEY) === "1";
  } catch {
    return false;
  }
}

function savePlayed() {
  try {
    sessionStorage.setItem(PLAYED_KEY, "1");
  } catch {
    // Sem storage: no máximo a abertura toca de novo.
  }
}

// Abertura do app: os dois quadrados da marca se encontram e o quadrado de
// linha vira a janela que abre o Painel. Toca uma vez por abertura do app e
// depois de cada login; o Painel carrega por baixo, então não atrasa nada.
// Tocar na tela pula.
export function AppIntro() {
  const { user, isLoading } = useAuth();
  const { pathname } = useLocation();
  const [playing, setPlaying] = useState(false);
  const wasOut = useRef(false);

  useEffect(() => {
    if (isLoading) return;
    if (!user) {
      wasOut.current = true;
      return;
    }
    if (!user.groupId || pathname !== "/dashboard" || (readPlayed() && !wasOut.current)) return;
    wasOut.current = false;
    savePlayed();
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    setPlaying(true);
  }, [user, isLoading, pathname]);

  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => setPlaying(false), INTRO_MS);
    return () => clearTimeout(timer);
  }, [playing]);

  if (!playing) return null;
  return (
    <div className="app-intro" aria-hidden="true" onPointerDown={() => setPlaying(false)}>
      <div className="app-intro-mark">
        <i className="app-intro-fill" />
        <i className="app-intro-line" />
      </div>
      <strong className="app-intro-name">
        PAR<span>.</span>
      </strong>
    </div>
  );
}
