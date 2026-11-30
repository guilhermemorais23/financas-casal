// Começos alternativos ("ganchos") dos vídeos verticais, pra testar qual prende
// mais nos 2 primeiros segundos. Na URL: ?gancho=1 (ou 2, 3). Sem o parâmetro, o
// vídeo começa como antes.
//
// Cada gancho é uma fala de id g1/g2/g3 no falas.json (com "destaque": a palavra
// que fica amarela). Ele toca antes de tudo, com a frase gigante já no primeiro
// quadro (que também vira a capa do vídeo), e o resto do vídeo anda pra frente.
//
// Na página: for (const f of falasDoVideo(FALAS)) ...  e  desenhaGancho(t, AGENDA)
(function () {
  const m = location.search.match(/[?&]gancho=(\d)/);
  window.GANCHO = m ? "g" + m[1] : null;
  const css = `
    #gancho { position: absolute; inset: 0; display: grid; place-items: center; padding: 0 56px 150px 30px; z-index: 20;
      background: rgba(15, 23, 42, .62); backdrop-filter: blur(3px); opacity: 0; pointer-events: none; }
    #gancho .gt { text-align: center; font: 900 72px/1.04 "Inter Display", Inter, sans-serif; letter-spacing: -.03em; color: #fff;
      -webkit-text-stroke: 14px #16161d; paint-order: stroke fill; text-shadow: 0 8px 0 #16161d; }
    #gancho .gt span { display: inline-block; margin: 0 8px; opacity: .55; }
    #gancho .gt span.dito { opacity: 1; }
    #gancho .gt span.dest { color: #ffd84a; }`;
  const st = document.createElement("style");
  st.textContent = css;
  document.head.appendChild(st);
})();

window.falasDoVideo = (falas) => falas.filter((f) => !/^g\d/.test(f.id) || f.id === window.GANCHO);
window.ehGancho = (id) => /^g\d/.test(id);

window.desenhaGancho = function (t, agenda) {
  const a = window.GANCHO && agenda.find((x) => x.id === window.GANCHO);
  if (!a) return;
  let el = document.getElementById("gancho");
  const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[^a-z0-9]/g, "");
  const palavras = a.grupos.flat();
  if (!el) {
    el = document.createElement("div");
    el.id = "gancho";
    el.innerHTML = `<div class="gt">${palavras.map((p) => `<span class="${a.destaque && norm(p.w).startsWith(norm(a.destaque)) ? "dest" : ""}">${p.w}</span>`).join(" ")}</div>`;
    document.getElementById("stage").appendChild(el);
  }
  const clamp = (x) => Math.min(1, Math.max(0, x));
  // aparece já no quadro 0 e sai logo depois da última palavra
  el.style.opacity = 1 - clamp((t - (a.fim + 80)) / 280);
  const spans = el.querySelectorAll(".gt span");
  palavras.forEach((p, i) => {
    const r = t - (a.start + p.t);
    const dito = i === 0 || r >= -40;
    spans[i].classList.toggle("dito", dito);
    const pop = clamp((r + 40) / 140);
    spans[i].style.transform = r > -40 && r < 220 ? `scale(${1 + 0.14 * Math.sin(pop * Math.PI)})` : "";
  });
  const sai = clamp((t - (a.fim + 80)) / 280);
  el.querySelector(".gt").style.transform = `scale(${1 + sai * 0.25})`;
};
