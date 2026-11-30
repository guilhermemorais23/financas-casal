// Personagens do PAR. (Ana, Léo, Rafa) em SVG com contorno grosso, usados pelos
// vídeos verticais (vertical.html e ../historia/historia.html).
// Precisa de, antes: lerp/ease (util da página) e, na hora de desenhar, das
// funções falando(quem, t), voz(quem, t) e caraDe(quem, t) da linha do tempo.
const O = "#2b2233";
// ------------------------------------------------------------------ personagens
const PERS = {
  ana:  { pele: "#d9a07a", camisa: "#7b63f0", calca: "#2f4f86", tenis: "#e2483d", cabelo: "#3a2418", tipo: "ana" },
  leo:  { pele: "#f0c4a0", camisa: "#5b8fd6", calca: "#4a4a55", tenis: "#7a4a2a", cabelo: "#7a4524", tipo: "leo" },
  leoF: { pele: "#f0c4a0", camisa: "#2f6fd6", calca: "#1d3f80", tenis: "#22222b", cabelo: "#7a4524", tipo: "leo", fut: "7", nr: "#fff" },
  bia:  { pele: "#f3c9a8", camisa: "#ff8a5b", calca: "#2f8f86", tenis: "#ffffff", cabelo: "#c2462a", tipo: "bia" },
  rafa: { pele: "#8d5a3b", camisa: "#f6c744", calca: "#1f8a55", tenis: "#22222b", cabelo: "#1d140e", tipo: "rafa", fut: "10", nr: "#1f7a4d" },
};
// sobrancelhas (esquerda; a direita é espelhada) e boca fechada de cada expressão
const SOBR = {
  neutra: "M66 134 Q87 124 108 131", feliz: "M66 128 Q87 114 108 124", preocupada: "M66 136 Q90 134 108 120",
  brava: "M66 122 Q90 126 110 138", surpresa: "M66 120 Q87 102 108 114",
};
const espelha = (d) => d.replace(/(-?\d+\.?\d*) (-?\d+\.?\d*)/g, (_, x, y) => `${240 - +x} ${y}`);
const BOCA = {
  neutra: `<path d="M104 219 Q120 228 136 219" fill="none" stroke="${O}" stroke-width="5" stroke-linecap="round"/>`,
  feliz: `<path d="M98 212 Q120 244 142 212 Z" fill="#7a2335" stroke="${O}" stroke-width="5" stroke-linejoin="round"/><path d="M104 214 H136" stroke="#fff" stroke-width="5"/>`,
  preocupada: `<path d="M100 224 q5 -7 10 0 t10 0 t10 0 t10 0" fill="none" stroke="${O}" stroke-width="5" stroke-linecap="round"/>`,
  brava: `<path d="M104 226 Q120 214 136 226" fill="none" stroke="${O}" stroke-width="5" stroke-linecap="round"/>`,
  surpresa: `<ellipse cx="120" cy="222" rx="10" ry="13" fill="#7a2335" stroke="${O}" stroke-width="5"/>`,
};

function boneco(p) {
  const st = `stroke="${O}" stroke-width="6" stroke-linejoin="round"`;
  const fut = !!p.fut;
  let costas = "", cabelo = "", barba = "";
  if (p.tipo === "ana") {
    const atras = [[34, 150], [26, 196], [34, 242], [50, 282], [206, 150], [214, 196], [206, 242], [190, 282], [44, 104], [196, 104], [70, 66], [170, 66], [120, 50], [94, 54], [146, 54], [64, 300], [176, 300]];
    costas = atras.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="30" fill="${p.cabelo}" ${st}/>`).join("");
    cabelo = [[58, 108, 22], [82, 84, 22], [108, 74, 22], [134, 74, 22], [160, 84, 22], [182, 108, 22]]
      .map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${p.cabelo}" stroke="${O}" stroke-width="5"/>`).join("");
  } else if (p.tipo === "bia") {
    // cabelo chanel com franja
    costas = `<path d="M24 170 Q14 50 120 44 Q226 50 216 170 L222 258 Q186 274 162 256 L78 256 Q54 274 18 258 Z" fill="${p.cabelo}" ${st}/>`;
    cabelo = `<path d="M34 150 Q30 58 120 54 Q210 58 206 150 Q190 112 150 110 Q140 128 120 118 Q100 128 90 110 Q50 112 34 150 Z" fill="${p.cabelo}" ${st}/>`;
  } else if (p.tipo === "leo") {
    cabelo = `<path d="M34 150 Q26 58 120 54 Q214 58 206 150 Q198 110 166 102 Q128 92 100 110 Q66 92 44 132 Z" fill="${p.cabelo}" ${st}/>`;
    barba = `<path d="M34 168 Q38 266 120 270 Q202 266 206 168 Q198 222 162 230 Q142 206 120 208 Q98 206 78 230 Q42 222 34 168 Z" fill="${p.cabelo}" stroke="${O}" stroke-width="5" stroke-linejoin="round"/>`;
  } else {
    cabelo = `<path d="M32 142 Q34 50 120 46 Q206 50 208 142 Z" fill="#1f8a55" ${st}/>
      <path d="M26 142 Q120 116 214 142 Q222 160 198 162 Q120 140 42 162 Q18 160 26 142 Z" fill="#17603c" ${st}/>
      <circle cx="120" cy="46" r="8" fill="#17603c" stroke="${O}" stroke-width="4"/>`;
  }
  const pernas = fut
    ? `<rect x="84" y="430" width="30" height="66" fill="${p.pele}" ${st}/><rect x="126" y="430" width="30" height="66" fill="${p.pele}" ${st}/>
       <rect x="82" y="452" width="34" height="42" rx="4" fill="#fff" ${st}/><rect x="124" y="452" width="34" height="42" rx="4" fill="#fff" ${st}/>
       <rect x="64" y="384" width="112" height="62" rx="16" fill="${p.calca}" ${st}/>`
    : `<rect x="78" y="384" width="40" height="114" rx="14" fill="${p.calca}" ${st}/><rect x="122" y="384" width="40" height="114" rx="14" fill="${p.calca}" ${st}/>`;
  let tronco = `<rect x="60" y="262" width="120" height="142" rx="38" fill="${p.camisa}" ${st}/>`;
  if (p.tipo === "bia" && !fut) tronco += `<path d="M60 312 H180" stroke="#fff" stroke-width="10"/><path d="M60 340 H180" stroke="#fff" stroke-width="10"/><rect x="60" y="262" width="120" height="142" rx="38" fill="none" ${st}/>`;
  if (p.tipo === "ana" && !fut) tronco += `<path d="M98 266 Q120 292 142 266" fill="none" stroke="${O}" stroke-width="5"/>`;
  if (p.tipo === "leo" && !fut) tronco += `<path d="M120 286 V400" stroke="${O}" stroke-width="4"/>${[300, 328, 356, 384].map((y) => `<circle cx="128" cy="${y}" r="4" fill="${O}"/>`).join("")}
     <path d="M96 264 L120 290 L144 264" fill="#fff" stroke="${O}" stroke-width="5" stroke-linejoin="round"/>`;
  if (fut) tronco += `<path d="M98 266 Q120 288 142 266" fill="none" stroke="${p.nr}" stroke-width="8"/><path d="M98 266 Q120 288 142 266" fill="none" stroke="${O}" stroke-width="3"/>
     <text x="120" y="372" text-anchor="middle" font-family="Inter" font-weight="900" font-size="58" fill="${p.nr}" stroke="${O}" stroke-width="3" paint-order="stroke">${p.fut}</text>`;
  const braco = (x) => `<rect x="${x}" y="276" width="34" height="120" rx="17" fill="${p.camisa}" ${st}/><circle cx="${x + 17}" cy="400" r="19" fill="${p.pele}" ${st}/>`;
  const olho = (cx, k) => `<g class="olho ${k}" style="transform-origin:${cx}px 168px"><ellipse cx="${cx}" cy="168" rx="22" ry="25" fill="#fff" stroke="${O}" stroke-width="5"/>
      <g class="pup"><circle cx="${cx}" cy="170" r="11" fill="${O}"/><circle cx="${cx - 4}" cy="165" r="4" fill="#fff"/></g></g>`;
  return `<svg viewBox="0 0 240 520">
    <ellipse cx="120" cy="508" rx="86" ry="11" fill="rgba(0,0,0,.18)"/>
    <g class="corpo">
      ${pernas}
      <rect x="64" y="486" width="56" height="26" rx="13" fill="${p.tenis}" ${st}/><rect x="120" y="486" width="56" height="26" rx="13" fill="${p.tenis}" ${st}/>
      ${costas}
      <g class="bE" style="transform-origin:77px 292px">${braco(52)}</g>
      <g class="bD" style="transform-origin:163px 292px">${braco(154)}</g>
      ${tronco}
      <rect x="102" y="234" width="36" height="38" rx="10" fill="${p.pele}" ${st}/>
      <g class="cabeca" style="transform-origin:120px 250px">
        <circle cx="34" cy="176" r="17" fill="${p.pele}" ${st}/><circle cx="206" cy="176" r="17" fill="${p.pele}" ${st}/>
        <ellipse cx="120" cy="160" rx="88" ry="92" fill="${p.pele}" ${st}/>
        ${cabelo}${barba}
        <ellipse cx="70" cy="204" rx="13" ry="8" fill="#ff7a7a" opacity=".35"/><ellipse cx="170" cy="204" rx="13" ry="8" fill="#ff7a7a" opacity=".35"/>
        ${olho(88, "oE")}${olho(152, "oD")}
        <path class="sE" d="${SOBR.neutra}" fill="none" stroke="${p.tipo === "rafa" ? O : p.cabelo}" stroke-width="9" stroke-linecap="round"/>
        <path class="sD" d="${espelha(SOBR.neutra)}" fill="none" stroke="${p.tipo === "rafa" ? O : p.cabelo}" stroke-width="9" stroke-linecap="round"/>
        <path d="M117 186 q8 8 0 14" fill="none" stroke="${O}" stroke-width="4" stroke-linecap="round"/>
        <g class="bocaF"></g>
        <g class="bocaA"><ellipse class="bA" cx="120" cy="222" rx="14" ry="10" fill="#7a2335" stroke="${O}" stroke-width="5"/><ellipse class="lg" cx="120" cy="228" rx="8" ry="3.5" fill="#e87a86"/></g>
      </g>
    </g></svg>`;
}

const CH = {};
function criar(key, base, layer, extra = {}) {
  const el = document.createElement("div");
  el.className = "char";
  el.innerHTML = boneco({ ...PERS[base], ...extra });
  document.querySelector(layer).appendChild(el);
  const q = (s) => el.querySelector(s);
  CH[key] = { el, corpo: q(".corpo"), cab: q(".cabeca"), bE: q(".bE"), bD: q(".bD"), oE: q(".oE"), oD: q(".oD"),
    pups: el.querySelectorAll(".pup"), sE: q(".sE"), sD: q(".sD"), bocaF: q(".bocaF"), bocaA: q(".bocaA"), bA: q(".bA"), lg: q(".lg"),
    fase: (Object.keys(CH).length * 1337) % 3700, cara: null };
}

// quando o celular aparece, os personagens descem e encolhem pra ele caber em cima
let MODO_CEL = 0;
// braco: [ângulo direito, ângulo esquerdo, peso 0..1] pra forçar um gesto
function pose(c, t, { x, y, s = 1, op = 1, quem, olhar = 0, andar = 0, tchau = 0, cara, braco }) {
  if (MODO_CEL) { const m = ease(MODO_CEL); x = lerp(x, 270 + (x - 270) * 0.78, m); y = lerp(y, 1010, m); s = lerp(s, s * 0.7, m); }
  c.el.style.opacity = op;
  if (op <= 0) return;
  const fal = falando(quem, t), v = voz(quem, t);
  cara = cara ?? caraDe(quem, t);
  if (c.cara !== cara) {
    c.cara = cara;
    c.bocaF.innerHTML = BOCA[cara];
    c.sE.setAttribute("d", SOBR[cara]); c.sD.setAttribute("d", espelha(SOBR[cara]));
  }
  const resp = Math.sin((t + c.fase) / 620) * 2.5;
  const pulo = andar ? -Math.abs(Math.sin(t / 110)) * 16 : 0;
  c.el.style.transform = `translate(${x - 120}px, ${y - 520 + pulo}px) scale(${s})`;
  c.corpo.style.transform = `translateY(${resp - (fal ? v * 4 : 0)}px)`;
  const tilt = fal ? Math.sin(t / 430 + c.fase) * 5 + v * 2 : Math.sin((t + c.fase) / 1500) * 2;
  c.cab.style.transform = `rotate(${tilt}deg)`;
  let bD = -5 + Math.sin((t + c.fase) / 900) * 2, bE = 5 - Math.sin((t + c.fase) / 900) * 2;
  if (cara === "preocupada" && !fal) { bD = -150; bE = 150; } // mãos na cabeça
  if (cara === "brava" && !fal) { bD = -28; bE = 28; }        // mãos na cintura
  if (fal) { bD = -24 - (Math.sin(t / 360 + c.fase) * 0.5 + 0.5) * 30 - v * 10; bE = 10 + Math.sin(t / 520) * 6; }
  if (andar) { bD = Math.sin(t / 110) * 20; bE = -bD; }
  if (tchau) bD = lerp(bD, -150 + Math.sin(t / 140) * 20, tchau);
  if (braco) { bD = lerp(bD, braco[0], braco[2]); bE = lerp(bE, braco[1], braco[2]); }
  c.bD.style.transform = `rotate(${bD}deg)`;
  c.bE.style.transform = `rotate(${bE}deg)`;
  const pisca = ((t + c.fase) % 3600) < 120;
  const sy = pisca ? 0.1 : cara === "surpresa" ? 1.12 : 1;
  c.oE.style.transform = c.oD.style.transform = `scaleY(${sy})`;
  const py = cara === "preocupada" ? 3 : 0;
  c.pups.forEach((p) => (p.style.transform = `translate(${olhar * 7}px, ${py}px)`));
  const abre = fal ? v : 0;
  const aberta = abre > 0.06;
  c.bocaA.style.opacity = aberta ? 1 : 0;
  c.bocaF.style.opacity = aberta ? 0 : 1;
  c.bA.setAttribute("ry", 4 + abre * 15); c.bA.setAttribute("rx", 12 + abre * 6);
  c.lg.setAttribute("cy", 224 + abre * 10);
}
function olharPara(xs, eu, t) {
  const q = quemFala(t);
  if (!q || q === eu || xs[q] == null) return 0;
  return Math.sign(xs[q] - xs[eu]);
}

