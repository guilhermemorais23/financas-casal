# Vídeo "o casal, o fut e a cerveja"

Vídeo animado (~78 s) oferecendo o PAR.: Ana e Léo dividindo as contas de casa,
o Rafa chamando pro fut + churrasco, e a conta da cerveja dividida no app.
Vozes neurais da Microsoft (edge-tts):

| Personagem | Voz |
| --- | --- |
| Ana | `pt-BR-FranciscaNeural` |
| Léo | `pt-BR-AntonioNeural` |
| Rafa | `pt-BR-AntonioNeural`, mais agudo e mais rápido |
| Narração final | `pt-BR-ThalitaMultilingualNeural` |

## Arquivos

- `falas.json`: o roteiro (quem fala, em que cena, o texto).
- `vozes.py`: gera `audio/*.mp3` e `boca.js` (texto + volume da voz a cada 1/30 s, que mexe a boca).
- `conversa.html`: a animação deitada (1920x1080). Abra no navegador e clique em **Assistir** (toca com som).
- `vertical.html`: a animação vertical (1080x1920, pra Reels/TikTok/Shorts): personagens de contorno grosso
  com expressões (`caras` em `falas.json`), placa de título e legenda grande palavra por palavra.
- `gravar.mjs`: grava o MP4 com as vozes e a campainha.

## Mudar o roteiro e gravar de novo

```bash
pip install edge-tts
python3 promo/conversa/vozes.py
node promo/conversa/gravar.mjs par-conversa.mp4
node promo/conversa/gravar.mjs par-conversa-vertical.mp4 vertical.html
```

`vozes.py` precisa de acesso a `speech.platform.bing.com`. `gravar.mjs` precisa
de `playwright` e de um `ffmpeg` com libx264 e aac. Se mudar a quantidade de
falas, confira os tempos das telas do celular em `render()` no `conversa.html` e no `vertical.html`
(eles seguem as falas pelo id: `a03`, `a08`, `a09`...).

## Área segura (Reels/TikTok)

Nos vídeos verticais, nada importante fica nos 10% de cima, nos 21% de baixo
(legenda do post, nome do perfil) nem colado na direita (botões de curtir e
comentar). Legenda, celular, valores grandes e o cartão "Grátis" ficam no meio.

## Começos alternativos (ganchos)

Cada vídeo vertical tem 3 começos pra testar qual prende mais: falas `g1`, `g2`
e `g3` do `falas.json` (com `destaque`, a palavra em amarelo). Na URL ou no
gravar: `gancho=1`, `2` ou `3` (sem nada, o vídeo começa como antes).

```bash
node promo/conversa/gravar.mjs par-amigos-2.mp4 ../amigos/amigos.html gancho=2
```

## Vozes do ElevenLabs

1. Salve a chave do ElevenLabs no ambiente (segredo de rede pra `api.elevenlabs.io`,
   cabeçalho `xi-api-key`) ou na variável `ELEVENLABS_API_KEY`.
2. Veja as vozes da conta: `VOZ=elevenlabs python3 promo/conversa/vozes.py --vozes`
3. Cole o id de cada personagem em `vozes-elevenlabs.json`.
4. Gere: `VOZ=elevenlabs python3 promo/conversa/vozes.py promo/historia` (ou só
   algumas falas: `... promo/historia 01 02`). A boca e a legenda se ajustam sozinhas.
