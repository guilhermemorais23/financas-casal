// Cria no EMULADOR (nunca em produção) os dados que aparecem nos vídeos de
// promo/: os grupos "Nossa casa" (Léo e Ana), "Praia 2027" (Rafa, Bia, Léo e
// Ana) e "Fut de quinta" (Rafa, Léo e mais 5). Tudo passa pela API do backend, como o seed:demo.
//
// Uso (com `npm run dev` rodando na raiz):
//   node promo/telas/seed-promo.mjs
// Depois: node promo/telas/capturar.mjs  (tira as telas)
// Senha de todos: promo1234 (leo@promo.local, ana@promo.local, rafa@promo.local, bia@promo.local)
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? "127.0.0.1:9099";
const API = process.env.PAR_API ?? "http://localhost:4000/api";
const SENHA = "promo1234";

async function entrar(email) {
  const base = `http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts`;
  const body = JSON.stringify({ email, password: SENHA, returnSecureToken: true });
  const headers = { "Content-Type": "application/json" };
  let res = await fetch(`${base}:signUp?key=demo-api-key`, { method: "POST", headers, body });
  if (!res.ok) res = await fetch(`${base}:signInWithPassword?key=demo-api-key`, { method: "POST", headers, body });
  if (!res.ok) throw new Error(`login de ${email} falhou: ${await res.text()}`);
  return (await res.json()).idToken;
}

async function api(token, path, method = "GET", body, grupo) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(grupo ? { "X-Group-Id": grupo } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${await res.text()}`);
  return res.status === 204 ? undefined : res.json();
}

const dia = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
};

const leo = await entrar("leo@promo.local");
const ana = await entrar("ana@promo.local");
const rafa = await entrar("rafa@promo.local");
const bia = await entrar("bia@promo.local");
for (const [t, nome] of [[leo, "Léo"], [ana, "Ana"], [rafa, "Rafa"], [bia, "Bia"]]) await api(t, "/me/bootstrap", "POST", { displayName: nome });

const ja = await fetch(`${API}/groups`, { headers: { Authorization: `Bearer ${leo}` } }).then((r) => r.json()).catch(() => []);
if (Array.isArray(ja) && ja.length) {
  console.log("Os dados da promo já existem. Pra recriar, apague emulator-data/ (ou use outro emulador).");
  process.exit(0);
}

// ---------------- Nossa casa (Léo e Ana)
const casa = await api(leo, "/groups", "POST", { name: "Nossa casa", emoji: "🏠" });
const casaId = casa.group?.id ?? casa.groupId ?? casa.id;
const convite1 = casa.inviteToken ?? (await api(leo, "/groups/invite", "POST", undefined, casaId)).inviteToken;
await api(ana, "/groups/accept", "POST", { token: convite1 });
const gCasa = await api(leo, "/groups/me", "GET", undefined, casaId);
const idLeo = gCasa.members.find((m) => m.displayName === "Léo").id;
const idAna = gCasa.members.find((m) => m.displayName === "Ana").id;
const conjunta = gCasa.accounts.find((a) => a.type === "joint").id;
const contaLeo = gCasa.accounts.find((a) => a.type === "personal" && a.ownerId === idLeo)?.id ?? gCasa.accounts.find((a) => a.type === "personal").id;
const contaAna = (await api(ana, "/groups/me", "GET", undefined, casaId)).accounts.find((a) => a.type === "personal").id;
const tx = (t, g, body) => api(t, "/transactions", "POST", body, g);
const cats = await api(leo, "/categories", "GET", undefined, casaId);
const cat = (n) => cats.find((c) => c.name === n)?.id ?? null;

await tx(leo, casaId, { accountId: contaLeo, payerId: idLeo, description: "Salário", amount: 4800, transactionType: "income", occurredAt: dia(-25) });
await tx(leo, casaId, { accountId: contaLeo, payerId: idLeo, description: "Delivery", categoryId: cat("Alimentação"), amount: 62.9, occurredAt: dia(-9) });
await tx(leo, casaId, { accountId: contaLeo, payerId: idLeo, description: "Streaming", categoryId: cat("Lazer"), amount: 55.9, occurredAt: dia(-14) });
await tx(leo, casaId, { accountId: contaLeo, payerId: idLeo, description: "Aplicativo de corrida", categoryId: cat("Transporte"), amount: 34.9, occurredAt: dia(-4) });
await tx(leo, casaId, { accountId: contaLeo, payerId: idLeo, description: "Academia", categoryId: cat("Saúde"), amount: 99.9, occurredAt: dia(-16) });
await tx(ana, casaId, { accountId: contaAna, payerId: idAna, description: "Salário", amount: 5200, transactionType: "income", occurredAt: dia(-25) });
await tx(leo, casaId, { accountId: conjunta, payerId: idLeo, description: "Aluguel", categoryId: cat("Moradia"), amount: 2400, occurredAt: dia(-20), splitType: "equal" });
await tx(ana, casaId, { accountId: conjunta, payerId: idAna, description: "Mercado do mês", categoryId: cat("Alimentação"), amount: 680, occurredAt: dia(-8), splitType: "equal" });
await tx(ana, casaId, { accountId: conjunta, payerId: idAna, description: "Luz", categoryId: cat("Contas Fixas"), amount: 187.4, occurredAt: dia(-11), splitType: "equal" });
await tx(leo, casaId, { accountId: conjunta, payerId: idLeo, description: "Internet", categoryId: cat("Contas Fixas"), amount: 119.9, occurredAt: dia(-5), splitType: "equal" });
await tx(leo, casaId, { accountId: conjunta, payerId: idLeo, description: "Pão de queijo", categoryId: cat("Alimentação"), amount: 10, occurredAt: dia(-1), splitType: "equal" });
// os dois põem dinheiro na conta da casa (senão ela aparece negativa)
await tx(leo, casaId, { accountId: conjunta, payerId: idLeo, description: "Depósito do Léo", amount: 2500, transactionType: "income", occurredAt: dia(-24) });
await tx(ana, casaId, { accountId: conjunta, payerId: idAna, description: "Depósito da Ana", amount: 2500, transactionType: "income", occurredAt: dia(-24) });
const meta = await api(leo, "/goals", "POST", { name: "Viagem pro Nordeste", targetAmount: 8000, deadline: `${new Date().getFullYear() + 1}-07-20` }, casaId);
await api(leo, `/goals/${meta.id}/money`, "POST", { direction: "deposit", amount: 3200 }, casaId);
await api(leo, "/budgets/current", "PUT", { capAmount: 5000 }, casaId).catch((e) => console.warn("orçamento:", e.message));

// ---------------- Praia 2027 (Rafa, Bia, Léo e Ana)
const praia = await api(rafa, "/groups", "POST", { name: "Praia 2027", emoji: "🏖️" });
const praiaId = praia.group?.id ?? praia.groupId ?? praia.id;
for (const [t, primeiro] of [[bia, true], [leo, false], [ana, false]]) {
  const tk = primeiro && praia.inviteToken ? praia.inviteToken : (await api(rafa, "/groups/invite", "POST", undefined, praiaId)).inviteToken;
  await api(t, "/groups/accept", "POST", { token: tk });
}
const gPraia = await api(rafa, "/groups/me", "GET", undefined, praiaId);
const membro = (n) => gPraia.members.find((m) => m.displayName === n).id;
const contaPraia = gPraia.accounts.find((a) => a.type === "joint").id;
await tx(rafa, praiaId, { accountId: contaPraia, payerId: membro("Rafa"), description: "Casa na praia", categoryId: cat("Moradia"), amount: 2400, occurredAt: dia(-3), splitType: "equal" });
await tx(bia, praiaId, { accountId: contaPraia, payerId: membro("Bia"), description: "Mercado", categoryId: cat("Alimentação"), amount: 600, occurredAt: dia(-2), splitType: "equal" });
await tx(leo, praiaId, { accountId: contaPraia, payerId: membro("Léo"), description: "Gasolina", categoryId: cat("Transporte"), amount: 360, occurredAt: dia(-2), splitType: "equal" });

// ---------------- Fut de quinta (Rafa, Léo e mais 5) — cerveja do mês e churrasco de hoje
const fut = await api(rafa, "/groups", "POST", { name: "Fut de quinta", emoji: "⚽" });
const futId = fut.group?.id ?? fut.groupId ?? fut.id;
const galera = [leo];
for (const nome of ["Dudu", "Caio", "Thiago", "Pedro", "Bruno"]) {
  const t = await entrar(`${nome.toLowerCase()}@promo.local`);
  await api(t, "/me/bootstrap", "POST", { displayName: nome });
  galera.push(t);
}
for (const [i, t] of galera.entries()) {
  const tk = i === 0 && fut.inviteToken ? fut.inviteToken : (await api(rafa, "/groups/invite", "POST", undefined, futId)).inviteToken;
  await api(t, "/groups/accept", "POST", { token: tk });
}
const gFut = await api(rafa, "/groups/me", "GET", undefined, futId);
const contaFut = gFut.accounts.find((a) => a.type === "joint").id;
const idRafa = gFut.members.find((m) => m.displayName === "Rafa").id;
const cerveja = await api(rafa, "/categories", "POST", { name: "Cerveja", emoji: "🍺", type: "expense" }, futId);
const catsFut = await api(rafa, "/categories", "GET", undefined, futId);
const carne = catsFut.find((c) => c.name === "Alimentação")?.id ?? null;
for (const [valor, d] of [[80, -24], [120, -17], [20, -10]]) {
  await tx(rafa, futId, { accountId: contaFut, payerId: idRafa, description: "Cerveja", categoryId: cerveja.id, amount: valor, occurredAt: dia(d), splitType: "equal" });
}
await tx(rafa, futId, { accountId: contaFut, payerId: idRafa, description: "Cerveja", categoryId: cerveja.id, amount: 180, occurredAt: dia(0), splitType: "equal" });
await tx(rafa, futId, { accountId: contaFut, payerId: idRafa, description: "Carne e carvão", categoryId: carne, amount: 240, occurredAt: dia(0), splitType: "equal" });
await api(rafa, `/budgets/categories/${cerveja.id}`, "PUT", { capAmount: 250 }, futId).catch((e) => console.warn("limite da cerveja:", e.message));

// convite aberto pra tela "Léo te chamou pro grupo" (aberta por convidada@promo.local)
await entrar("convidada@promo.local").then((t) => api(t, "/me/bootstrap", "POST", { displayName: "Ana" }));
const convite = (await api(leo, "/groups/invite", "POST", undefined, casaId)).inviteToken;

const saida = fileURLToPath(new URL("./grupos-promo.json", import.meta.url));
writeFileSync(saida, JSON.stringify({ casa: casaId, praia: praiaId, fut: futId, convite }, null, 2));
console.log("Pronto:", { casa: casaId, praia: praiaId });
