"""Gera as falas de falas.json com as vozes neurais da Microsoft (edge-tts).

Para cada fala: audio/<id>.mp3 e, em boca.js, a duração e o "volume" a cada
1/30 s (usado pra mexer a boca do personagem). Precisa de: pip install edge-tts,
ffmpeg no PATH e acesso a speech.platform.bing.com.
Uso: python3 promo/conversa/vozes.py
"""
import asyncio, json, os, struct, subprocess
from pathlib import Path
import edge_tts

AQUI = Path(__file__).parent
VOZES = {
    "ana":   dict(voice="pt-BR-FranciscaNeural", rate="+4%"),
    "leo":   dict(voice="pt-BR-AntonioNeural", rate="+2%"),
    "rafa":  dict(voice="pt-BR-AntonioNeural", rate="+12%", pitch="+14Hz"),
    "narra": dict(voice="pt-BR-ThalitaMultilingualNeural", rate="-2%"),
}
FPS = 30

def envelope(mp3):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", mp3, "-ac", "1", "-ar", "24000", "-f", "s16le", "-"],
                         capture_output=True, check=True).stdout
    n = len(raw) // 2
    amostras = struct.unpack(f"<{n}h", raw[: n * 2])
    passo = 24000 // FPS
    env = []
    for i in range(0, n, passo):
        bloco = amostras[i : i + passo]
        env.append((sum(a * a for a in bloco) / max(1, len(bloco))) ** 0.5)
    pico = max(env) or 1
    return n / 24000, [round(min(1, v / (pico * 0.6)), 2) for v in env]

async def main():
    falas = json.loads((AQUI / "falas.json").read_text())
    (AQUI / "audio").mkdir(exist_ok=True)
    proxy = os.environ.get("HTTPS_PROXY")
    boca = {}
    for f in falas:
        mp3 = str(AQUI / "audio" / f"{f['id']}.mp3")
        await edge_tts.Communicate(f["texto"], proxy=proxy, **VOZES[f["quem"]]).save(mp3)
        dur, env = envelope(mp3)
        boca[f["id"]] = {"dur": round(dur, 3), "env": env}
        print(f["id"], f["quem"], f"{dur:.2f}s")
    (AQUI / "boca.js").write_text(
        "// Gerado por vozes.py: falas e volume da voz a cada 1/30 s (mexe a boca).\n"
        "window.FALAS = " + json.dumps(falas, ensure_ascii=False) + ";\n"
        "window.BOCA = " + json.dumps(boca) + ";\n")

asyncio.run(main())
