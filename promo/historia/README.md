# Vídeo "sozinho ou a dois"

Vídeo vertical curto (~33 s, 1080x1920) pra Reels/TikTok/Shorts:

1. **Gancho:** o Léo solteiro, o salário sumindo no dia 5 (notas voando).
2. Delivery, aplicativo, assinatura caindo em cima dele.
3. Ele baixa o PAR. e o dinheiro volta pro celular.
4. **"Até que..."** o último pão de queijo: ele e a Ana pegam ao mesmo tempo. "Divide comigo?"
5. **"3 meses depois":** mudança, o aluguel, e o convite pro grupo "Nossa casa" no PAR.
6. Final com o logo, "Sozinho ou a dois, seu dinheiro no lugar" e o endereço.

Os personagens vêm de `../conversa/bonecos.js` (os mesmos do vídeo vertical do casal).

## Arquivos

- `falas.json`: roteiro (quem fala, cena, texto e expressões).
- `sons.py`: gera os efeitos e a batida de fundo em `sons/` (sintetizados com numpy, sem sample de terceiros).
- `historia.html`: a animação. Abra no navegador e clique em **Assistir**.

## Gerar de novo

```bash
python3 promo/conversa/vozes.py promo/historia
python3 promo/historia/sons.py
node promo/conversa/gravar.mjs par-sozinho-ou-a-dois.mp4 ../historia/historia.html
```

Os efeitos seguem as palavras das falas (função `sons()` no `historia.html`, por
exemplo `wt("01", "sumia")`), então mudar o texto de uma fala pode pedir ajuste ali.
