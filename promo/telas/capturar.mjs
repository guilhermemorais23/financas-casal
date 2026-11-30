// Tira as telas do app (visual atual) usadas nos vídeos de promo/, do app
// rodando local com os dados de seed-promo.mjs. Cada tela sai em 3 partes, pro
// vídeo rolar o conteúdo com o topo e a barra de baixo parados, como no celular:
//   <nome>.png        conteúdo da página inteira, sem as barras fixas
//   <nome>-topo.png   barra fixa de cima (se houver)
//   <nome>-barra.png  barra fixa de baixo (se houver)
// Uso (com `npm run dev` rodando e o seed feito):
//   node promo/telas/capturar.mjs
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const APP = process.env.PAR_APP ?? "http://localhost:5173";
const AQUI = (f) => fileURLToPath(new URL(f, import.meta.url));
const grupos = JSON.parse(readFileSync(AQUI("./grupos-promo.json"), "utf8"));
const SENHA = "promo1234";

// [arquivo, pessoa, grupo, rota, ação opcional antes da foto]
const CENAS = [
  ["v2-painel", "leo", "casa", "/dashboard"],
  ["v2-par", "leo", "casa", "/par"],
  ["v2-transacoes", "leo", "casa", "/transacoes"],
  ["v2-orcamento", "leo", "casa", "/orcamento"],
  ["v2-metas", "leo", "casa", "/goals"],
  ["v2-analises", "leo", "casa", "/reports"],
  ["v2-novo", "leo", "casa", "/dashboard", "novo"],
  ["v2-convite", "convidada", null, "/invite/{convite}", "tela"],
  ["v2-praia-par", "rafa", "praia", "/par"],
  ["v2-praia-transacoes", "rafa", "praia", "/transacoes"],
  ["v2-praia-painel", "rafa", "praia", "/dashboard"],
  ["v2-fut-par", "rafa", "fut", "/par"],
  ["v2-fut-transacoes", "rafa", "fut", "/transacoes"],
  ["v2-fut-orcamento", "rafa", "fut", "/orcamento"],
  ["v2-fut-analises", "rafa", "fut", "/reports"],
];

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const contextos = {};
async function pagina(pessoa, grupo) {
  const chave = pessoa + grupo;
  if (contextos[chave]) return contextos[chave];
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  if (grupo) await ctx.addInitScript((g) => localStorage.setItem("par-active-group", g), grupos[grupo]);
  const p = await ctx.newPage();
  await p.goto(`${APP}/login`);
  await p.locator("input[type=email]").first().fill(`${pessoa}@promo.local`);
  await p.locator("input[type=password]").first().fill(SENHA);
  await p.locator("button[type=submit]").first().click();
  await p.waitForURL(/dashboard|par|group-setup/, { timeout: 20000 });
  await p.waitForTimeout(1500);
  return (contextos[chave] = p);
}

async function fecharAvisos(p) {
  for (const nome of ["Fechar", "Entendi", "Agora não", "Pular", "Depois"]) {
    const b = p.getByRole("button", { name: nome, exact: true });
    if (await b.count()) await b.first().click().catch(() => {});
  }
}

// SO=fut tira só as telas com "fut" no nome
for (const [nome, pessoa, grupo, rota, acao] of CENAS.filter(([n]) => !process.env.SO || n.includes(process.env.SO))) {
  const p = await pagina(pessoa, grupo);
  await p.goto(APP + rota.replace("{convite}", grupos.convite));
  await p.waitForTimeout(2200);
  await fecharAvisos(p);
  if (acao === "novo") {
    await p.locator(".app-bottom-nav").getByRole("button", { name: "Lançar" }).click();
    await p.waitForTimeout(600);
    await p.getByRole("menuitem", { name: /Despesa/ }).or(p.getByRole("button", { name: /^Despesa/ })).first().click();
    await p.waitForTimeout(1200);
  }
  if (acao === "novo" || acao === "tela") {
    // modal ou tela curta: só o que aparece no celular
    await p.screenshot({ path: AQUI(`./${nome}.png`) });
    console.log(nome, "(tela)");
    continue;
  }
  await p.waitForTimeout(400);
  // barras fixas: fotografa e esconde, pra página inteira sair limpa
  const fixas = await p.evaluate(() => {
    const out = [];
    document.querySelectorAll("body *").forEach((el, i) => {
      const cs = getComputedStyle(el);
      if (cs.position !== "fixed" && cs.position !== "sticky") return;
      const r = el.getBoundingClientRect();
      if (r.width < 300 || r.height < 30 || r.height > 200) return;
      el.dataset.fixa = String(i);
      out.push({ id: String(i), topo: r.top < 100 });
    });
    return out;
  });
  for (const f of fixas) {
    const el = p.locator(`[data-fixa="${f.id}"]`);
    await el.screenshot({ path: AQUI(`./${nome}-${f.topo ? "topo" : "barra"}.png`) }).catch(() => {});
  }
  await p.evaluate(() => document.querySelectorAll("[data-fixa]").forEach((el) => (el.style.visibility = "hidden")));
  await p.screenshot({ path: AQUI(`./${nome}.png`), fullPage: true });
  await p.evaluate(() => document.querySelectorAll("[data-fixa]").forEach((el) => { el.style.visibility = ""; delete el.dataset.fixa; }));
  console.log(nome, fixas.map((f) => (f.topo ? "topo" : "barra")).join(" "));
}
await browser.close();
