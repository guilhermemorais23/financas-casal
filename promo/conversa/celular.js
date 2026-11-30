// Telas reais do app dentro do celular dos vídeos (promo/telas/v2-*.png, tiradas
// por promo/telas/capturar.mjs). Cada tela tem o conteúdo (que rola) e as barras
// fixas de cima e de baixo, que ficam paradas como no celular de verdade.
//
// Uso na página:
//   <div id="app"></div>                      (290 x 628, dentro do #phone)
//   const tela = telaReal("#app", "v2-par");  // caminho relativo a promo/telas/
//   tela.mostrar(1); tela.rolar(320);         // rolar: px da tela do celular (390 de largura)
(function () {
  const BASE = (document.currentScript?.src ?? "").replace(/conversa\/celular\.js.*$/, "telas/");
  const K = 290 / 390;
  const STATUS = 24;
  const css = `
    .tr { position: absolute; inset: 0; opacity: 0; background: #f5f7fb; overflow: hidden; }
    .tr .st { position: absolute; left: 0; right: 0; top: 0; height: ${STATUS}px; background: #fff; z-index: 3;
      display: flex; align-items: center; justify-content: space-between; padding: 0 22px 0 26px; font: 700 11px "Plus Jakarta Sans", Inter, sans-serif; color: #0f172a; }
    .tr .st i { display: inline-block; width: 18px; height: 9px; border: 1.5px solid #0f172a; border-radius: 3px; position: relative; }
    .tr .st i::after { content: ""; position: absolute; inset: 1px 4px 1px 1px; background: #0f172a; border-radius: 1px; }
    .tr .cont { position: absolute; left: 0; top: ${STATUS}px; width: 290px; will-change: transform; }
    .tr .cont img, .tr .topo img, .tr .barra img { width: 290px; display: block; }
    .tr .topo { position: absolute; left: 0; top: ${STATUS}px; z-index: 2; }
    .tr .barra { position: absolute; left: 0; bottom: 0; z-index: 2; }
    .tr .marca { position: absolute; left: 0; border-radius: 12px; box-shadow: 0 0 0 3px #2563eb, 0 0 0 7px rgba(37,99,235,.25); opacity: 0; z-index: 1; }
    .tr .toque { position: absolute; width: 46px; height: 46px; margin: -23px 0 0 -23px; border-radius: 50%; background: rgba(37,99,235,.3); border: 3px solid rgba(37,99,235,.8); opacity: 0; z-index: 4; }
  `;
  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);

  window.telaReal = function (alvo, nome, { barras = true } = {}) {
    const el = document.createElement("div");
    el.className = "tr";
    el.innerHTML = `<div class="st"><span>9:41</span><i></i></div>
      <div class="cont"><img src="${BASE}${nome}.png" alt=""><div class="marca"></div></div>
      ${barras ? `<div class="topo"><img src="${BASE}${nome}-topo.png" alt="" onerror="this.remove()"></div>
      <div class="barra"><img src="${BASE}${nome}-barra.png" alt="" onerror="this.remove()"></div>` : ""}
      <div class="toque"></div>`;
    document.querySelector(alvo).appendChild(el);
    const cont = el.querySelector(".cont"), img = cont.querySelector("img"), marca = el.querySelector(".marca"), toque = el.querySelector(".toque");
    return {
      el,
      mostrar(o) { el.style.opacity = o; },
      // y em px da tela de 390 de largura; não passa do fim da página
      rolar(y) {
        const max = Math.max(0, (img.naturalHeight / 2) * K - (628 - STATUS));
        cont.style.transform = `translateY(${-Math.min(max, Math.max(0, y * K))}px)`;
      },
      // destaca um retângulo da página (px da tela de 390), o: 0..1
      marcar(x, y, w, h, o) {
        Object.assign(marca.style, { left: x * K + "px", top: y * K + "px", width: w * K + "px", height: h * K + "px", opacity: o });
      },
      // toque na tela (px da tela de 390 visível, a partir do topo), p: 0..1
      tocar(x, y, p) {
        Object.assign(toque.style, { left: x * K + "px", top: STATUS + y * K + "px", opacity: Math.sin(Math.min(1, Math.max(0, p)) * Math.PI), transform: `scale(${0.5 + p})` });
      },
    };
  };
})();
