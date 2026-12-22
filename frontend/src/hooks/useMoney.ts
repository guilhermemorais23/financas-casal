import { createContext, useContext } from "react";
import { formatCurrency } from "../utils/format";

// "Esconder valores" do Painel: quem está dentro escreve o dinheiro por aqui,
// e tudo vira R$ •••• de uma vez.
export const HiddenValuesContext = createContext(false);

export function useMoney(): (value: number) => string {
  const hidden = useContext(HiddenValuesContext);
  return hidden ? () => "R$ ••••" : formatCurrency;
}
