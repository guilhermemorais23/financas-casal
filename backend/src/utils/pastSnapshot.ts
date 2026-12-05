// Resultado guardado de contas sobre MESES QUE JÁ PASSARAM (tendência de 6
// meses, meses anteriores dos alertas, "quem deve quem" de antes deste mês).
//
// Por quê: essas contas liam cada lançamento da faixa toda vez que o cache em
// memória caía -- e ele cai a cada lançamento novo e a cada vez que o servidor
// reinicia. Com 350 lançamentos, o Painel lia ~1.500 documentos. Mês passado
// quase nunca muda, então guardamos o resultado no Firestore e só conferimos,
// barato, se algo da faixa mudou:
//
//   1. uma agregação count + sum(amountCents) da faixa (1 leitura): pega
//      lançamento novo, apagado ou com valor trocado;
//   2. os lançamentos do grupo com updatedAt depois da última conferência
//      (normalmente 0 ou 1 documento): pega qualquer outra edição (categoria,
//      tipo, conta, "acertado"...) de um lançamento da faixa.
//
// Se nada mudou, devolve o guardado. Senão recalcula e guarda de novo. Toda
// gravação de lançamento marca updatedAt (o teste pastSnapshot.test.ts e o
// integrity.test conferem); um dia sem conferência completa nunca passa de
// MAX_AGE_MS, por garantia.
//
// Se a conferência falhar (índice ainda não publicado, por exemplo), calcula
// do jeito antigo: nunca mostra número errado por causa do atalho.
import { AggregateField, Timestamp } from "firebase-admin/firestore";
import { db } from "../db/firestore";

const snapshotsCol = db.collection("readSnapshots");
const transactionsCol = db.collection("transactions");
// Sobe quando o formato de algum resultado guardado mudar.
const VERSION = 1;
// Folga pro relógio: edições gravadas até 2 min antes da última conferência
// são olhadas de novo (barato, e cobre gravação que terminou durante ela).
const CLOCK_SLACK_MS = 2 * 60 * 1000;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface PastRange {
  // Datas "YYYY-MM-DD" do occurredAt: from incluído (null = desde sempre),
  // to excluído.
  from: string | null;
  to: string;
}

function rangeQuery(groupId: string, range: PastRange): FirebaseFirestore.Query {
  let query = transactionsCol.where("groupId", "==", groupId).where("occurredAt", "<", range.to);
  if (range.from) query = query.where("occurredAt", ">=", range.from);
  return query;
}

function inRange(occurredAt: unknown, range: PastRange): boolean {
  return typeof occurredAt === "string" && occurredAt < range.to && (range.from === null || occurredAt >= range.from);
}

function snapshotId(groupId: string, key: string): string {
  return `${groupId}__${key}`.replace(/[^A-Za-z0-9_\-:.]/g, "_").slice(0, 1400);
}

// extra: algo além dos lançamentos que o resultado usa (ex.: nomes das
// categorias). Mudou, recalcula.
export async function pastSnapshot<T>(
  groupId: string,
  key: string,
  range: PastRange,
  compute: () => Promise<T>,
  extra = ""
): Promise<T> {
  // Faixa vazia (ex.: tendência só do mês atual): nada pra guardar.
  if (range.from !== null && range.from >= range.to) return compute();
  const ref = snapshotsCol.doc(snapshotId(groupId, key));
  const startedAt = Date.now();
  let fingerprint: string;
  let stored: FirebaseFirestore.DocumentData | undefined;
  try {
    const [doc, agg] = await Promise.all([
      ref.get(),
      rangeQuery(groupId, range)
        .aggregate({ n: AggregateField.count(), cents: AggregateField.sum("amountCents") })
        .get(),
    ]);
    fingerprint = `${agg.data().n}:${agg.data().cents ?? 0}:${extra}`;
    stored = doc.exists ? doc.data() : undefined;
  } catch (err) {
    console.warn(`[pastSnapshot] conferência falhou (${key}), calculando tudo:`, (err as Error).message);
    return compute();
  }

  const sameShape =
    stored &&
    stored.version === VERSION &&
    stored.from === range.from &&
    stored.to === range.to &&
    stored.fingerprint === fingerprint &&
    typeof stored.checkedAt === "number" &&
    startedAt - stored.checkedAt < MAX_AGE_MS;
  if (sameShape) {
    try {
      const changed = await transactionsCol
        .where("groupId", "==", groupId)
        .where("updatedAt", ">", Timestamp.fromMillis(stored!.checkedAt - CLOCK_SLACK_MS))
        .select("occurredAt")
        .get();
      if (!changed.docs.some((doc) => inRange(doc.get("occurredAt"), range))) {
        // Nada da faixa mudou. Anda a marca só quando houve edição fora
        // dela, pra próxima conferência não reler as mesmas.
        if (!changed.empty) {
          await ref.update({ checkedAt: startedAt }).catch(() => {});
        }
        return stored!.value as T;
      }
    } catch (err) {
      console.warn(`[pastSnapshot] conferência de edições falhou (${key}), calculando tudo:`, (err as Error).message);
      return compute();
    }
  }

  const value = await compute();
  await ref
    .set({ version: VERSION, groupId, key, from: range.from, to: range.to, fingerprint, checkedAt: startedAt, value })
    .catch((err) => console.warn(`[pastSnapshot] não deu pra guardar (${key}):`, (err as Error).message));
  return value;
}
