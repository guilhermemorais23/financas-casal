// O extrato do banco traz "Compra no débito|CINEPOLIS MANAIRA": a forma de
// pagamento colada no nome. Aqui separa os dois só pra mostrar; o lançamento
// guardado não muda (a importação reconhece o nome pelo texto original).
const SMALL_WORDS = new Set(["da", "das", "de", "do", "dos", "e"]);

function calmCase(name: string): string {
  if (name !== name.toUpperCase()) return name;
  return name
    .toLowerCase()
    .split(/\s+/)
    .map((word, i) => (i > 0 && SMALL_WORDS.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(" ");
}

export function splitBankName(description: string): { name: string; via: string | null } {
  const at = description.indexOf("|");
  const via = description.slice(0, at).trim();
  const name = description.slice(at + 1).trim();
  if (at < 0 || !via || !name) return { name: description, via: null };
  const pix = /^transfer[êe]ncia (enviada|recebida) pelo pix$/i.exec(via);
  return { name: calmCase(name), via: pix ? `Pix ${pix[1].toLowerCase() === "enviada" ? "enviado" : "recebido"}` : via };
}

export const bankName = (description: string) => splitBankName(description).name;
