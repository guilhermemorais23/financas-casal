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
- `conversa.html`: a animação. Abra no navegador e clique em **Assistir** (toca com som).
- `gravar.mjs`: grava o MP4 1920x1080 com as vozes e a campainha.

## Mudar o roteiro e gravar de novo

```bash
pip install edge-tts
python3 promo/conversa/vozes.py
node promo/conversa/gravar.mjs par-conversa.mp4
```

`vozes.py` precisa de acesso a `speech.platform.bing.com`. `gravar.mjs` precisa
de `playwright` e de um `ffmpeg` com libx264 e aac. Se mudar a quantidade de
falas, confira os tempos das telas do celular em `render()` no `conversa.html`
(eles seguem as falas pelo id: `a03`, `a08`, `a09`...).
