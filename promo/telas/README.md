# Telas do app pros vídeos

As telas `v2-*.png` são do visual atual (azul, v1.57), tiradas do app rodando
local, com dados de demonstração feitos só pros vídeos:

- **Nossa casa**: Léo e Ana (aluguel R$ 2.400, mercado, luz, internet, meta e orçamento).
- **Praia 2027**: Rafa, Bia, Léo e Ana (casa R$ 2.400, mercado R$ 600, gasolina R$ 360).
- **Fut de quinta**: Rafa, Léo e mais 5 (cerveja do mês R$ 400 com limite de R$ 250, churrasco de hoje).

Cada tela sai em três partes (`<nome>.png` com o conteúdo, `<nome>-topo.png` e
`<nome>-barra.png` com as barras fixas), pro vídeo rolar o conteúdo com as
barras paradas. Quem monta isso no vídeo é `../conversa/celular.js`.

## Tirar de novo (quando o app mudar de cara)

Com o app rodando local (`npm run dev` na raiz, veja o CONTRIBUTING.md):

```bash
node promo/telas/seed-promo.mjs
node promo/telas/capturar.mjs
```

O seed só roda contra o emulador. `capturar.mjs` precisa do `playwright`
instalado. Se a tela mudar de layout, os pontos que os vídeos rolam e
destacam (`rolar(...)` e `marcar(...)` nos .html) podem precisar de ajuste.

As imagens antigas (`*.jpg`, `menu-*.png`, `barra-topo.png`) são do visual
anterior e ainda são usadas por `../par-promo.html`.
