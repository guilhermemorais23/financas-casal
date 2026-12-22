import { describe, expect, it } from "vitest";
import { splitBankName } from "./bankName";

describe("nome que vem do banco", () => {
  it("separa a forma de pagamento do nome", () => {
    expect(splitBankName("Compra no débito|CINEPOLIS MANAIRA")).toEqual({ name: "Cinepolis Manaira", via: "Compra no débito" });
    expect(splitBankName("Transferência enviada pelo Pix|Ana Souza de Lima")).toEqual({ name: "Ana Souza de Lima", via: "Pix enviado" });
  });
  it("não mexe no que a pessoa escreveu", () => {
    expect(splitBankName("voz de ia")).toEqual({ name: "voz de ia", via: null });
    expect(splitBankName("MERCADO")).toEqual({ name: "MERCADO", via: null });
    expect(splitBankName("|x")).toEqual({ name: "|x", via: null });
  });
});
