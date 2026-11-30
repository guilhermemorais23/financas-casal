# Vídeo "rachou, resolveu"

Vídeo vertical curto (~24 s, 1080x1920): 4 amigos (Ana, Rafa, Bia, Léo) alugam
uma casa na praia. Cada um pagou uma coisa (casa R$ 2.400, mercado R$ 600,
gasolina R$ 360), ninguém sabe quem deve pra quem, e o grupo do PAR. resolve:
R$ 840 pra cada um. Os valores aparecem grandes fora do celular, pra dar pra
ler no Reels.

- `falas.json`: roteiro. `amigos.html`: a animação (abra e clique em **Assistir**).
- Personagens: `../conversa/bonecos.js`. Efeitos e batida: `../historia/sons/`.

```bash
python3 promo/conversa/vozes.py promo/amigos
node promo/conversa/gravar.mjs par-rachou-resolveu.mp4 ../amigos/amigos.html
```
