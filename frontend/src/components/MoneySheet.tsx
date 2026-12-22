import { useState } from "react";
import { useMoney } from "../hooks/useMoney";
import { parseLocalDate } from "../utils/format";
import { CategoryDonutCard } from "./DashboardV2";
import { Sheet } from "./Sheet";

export interface DayBalance {
  day: string;
  balance: number;
}

// Um ponto por dia do mês, até hoje. Tocar ou arrastar mostra o dia. `wide`:
// o desenho deitado do Painel no PC.
export function DailyPoints({ points, wide = false }: { points: DayBalance[]; wide?: boolean }) {
  const WIDTH = wide ? 680 : 320;
  const HEIGHT = wide ? 170 : 150;
  const BASE = HEIGHT - 22;
  const money = useMoney();
  const last = points.length - 1;
  const [picked, setPicked] = useState(last);
  const selected = Math.min(picked, last);
  const values = points.map((point) => point.balance);
  const min = Math.min(...values);
  const range = Math.max(...values) - min;
  const x = (i: number) => (last === 0 ? WIDTH / 2 : 10 + (i * (WIDTH - 20)) / last);
  const y = (value: number) => (range === 0 ? 60 : 14 + (1 - (value - min) / range) * (BASE - 32));
  const line = points.map((point, i) => `${i ? "L" : "M"}${x(i)} ${y(point.balance)}`).join("");
  const ticks = [...new Set([0, Math.round(last / 3), Math.round((last * 2) / 3), last])];

  function pickAt(event: React.PointerEvent<SVGSVGElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const at = ((event.clientX - box.left) / box.width) * WIDTH;
    setPicked(Math.max(0, Math.min(last, Math.round(((at - 10) / (WIDTH - 20)) * last))));
  }

  const date = parseLocalDate(points[selected].day).toLocaleDateString("pt-BR", { day: "numeric", month: "long" });
  return (
    <div className="painel-points">
      <p aria-live="polite">
        <small>{selected === last ? "Nas contas hoje" : `Nas contas em ${date}`}</small>
        <strong className="ui-detail-value">{money(points[selected].balance)}</strong>
      </p>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label="Dinheiro nas contas a cada dia do mês"
        onPointerDown={pickAt}
        onPointerMove={(event) => (event.buttons > 0 || event.pointerType === "mouse") && pickAt(event)}
      >
        <path d={`${line}L${x(last)} ${BASE}L${x(0)} ${BASE}Z`} className="is-area" />
        <path d={line} className="is-line" />
        <line x1={x(selected)} x2={x(selected)} y1={6} y2={BASE} />
        {points.map((point, i) => (
          <circle key={point.day} cx={x(i)} cy={y(point.balance)} r={i === selected ? 7 : 4} />
        ))}
        {ticks.map((i) => (
          <text key={i} x={x(i)} y={HEIGHT - 4} textAnchor={last === 0 ? "middle" : i === 0 ? "start" : i === last ? "end" : "middle"}>
            {i === last ? "Hoje" : `Dia ${i + 1}`}
          </text>
        ))}
      </svg>
    </div>
  );
}

// "Quanto você tem": o saldo das contas dia a dia e onde o dinheiro está.
export function MoneySheet({
  points,
  places,
  owed,
  onClose,
}: {
  points: DayBalance[];
  places: { name: string; total: number }[];
  // Dívidas, faturas e o que pegou emprestado, ainda por pagar.
  owed: number;
  onClose: () => void;
}) {
  const money = useMoney();
  const [tab, setTab] = useState<"days" | "places">(points.length > 0 ? "days" : "places");
  // Conta no vermelho não vira fatia: aparece escrita embaixo.
  const positive = places.filter((place) => place.total > 0);
  const negative = places.filter((place) => place.total < 0);
  const total = places.reduce((sum, place) => sum + place.total, 0);
  return (
    <Sheet onClose={onClose} labelledBy="money-title">
      <div className="ui-detail">
        <h2 id="money-title">Quanto você tem</h2>
        {points.length > 0 && (
          <div className="painel-tabs">
            <button type="button" aria-pressed={tab === "days"} onClick={() => setTab("days")}>
              Dia a dia
            </button>
            <button type="button" aria-pressed={tab === "places"} onClick={() => setTab("places")}>
              Onde está
            </button>
          </div>
        )}
        {tab === "days" ? (
          <DailyPoints points={points} />
        ) : (
          <div className="ui-sec">
            <CategoryDonutCard
              bare
              label="Onde está o dinheiro"
              centerLabel="Você tem"
              emptyText="Nada nas contas por enquanto."
              rows={positive}
              total={positive.reduce((sum, place) => sum + place.total, 0)}
            />
            {negative.map((place) => (
              <p key={place.name} className="painel-owed">
                <span>{place.name} no vermelho</span>
                <b className="is-late">{money(place.total)}</b>
              </p>
            ))}
            {owed > 0 && (
              <p className="painel-owed">
                <span>Tirando o que você deve</span>
                <b className={total - owed < 0 ? "is-late" : undefined}>{money(total - owed)}</b>
              </p>
            )}
          </div>
        )}
      </div>
    </Sheet>
  );
}
