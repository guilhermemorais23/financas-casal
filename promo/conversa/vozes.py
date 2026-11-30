"""Gera as falas de falas.json com as vozes neurais da Microsoft (edge-tts).

Para cada fala: audio/<id>.mp3 e, em boca.js, a duração, o "volume" a cada
1/30 s (mexe a boca) e o tempo de cada palavra (legenda palavra por palavra). Precisa de: pip install edge-tts,
ffmpeg no PATH e acesso a speech.platform.bing.com.
Uso: python3 promo/conversa/vozes.py [pasta com falas.json; padrão: promo/conversa]
"""
import asyncio, json, os, struct, subprocess, sys
from pathlib import Path
import edge_tts

AQUI = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent
VOZES = {
    "ana":   dict(voice="pt-BR-FranciscaNeural", rate="+4%"),
    "leo":   dict(voice="pt-BR-AntonioNeural", rate="+2%"),
    "rafa":  dict(voice="pt-BR-AntonioNeural", rate="+12%", pitch="+14Hz"),
    "bia":   dict(voice="pt-BR-ThalitaMultilingualNeural", rate="+8%", pitch="+4Hz"),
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
        palavras = []
        com = edge_tts.Communicate(f["texto"], proxy=proxy, boundary="WordBoundary", **VOZES[f["quem"]])
        with open(mp3, "wb") as arq:
            async for c in com.stream():
                if c["type"] == "audio":
                    arq.write(c["data"])
                elif c["type"] == "WordBoundary":  # offset/duration em unidades de 100 ns
                    palavras.append([c["text"], round(c["offset"] / 1e4), round(c["duration"] / 1e4)])
        dur, env = envelope(mp3)
        boca[f["id"]] = {"dur": round(dur, 3), "env": env, "palavras": palavras}
        print(f["id"], f["quem"], f"{dur:.2f}s")
    (AQUI / "boca.js").write_text(
        "// Gerado por vozes.py: falas e volume da voz a cada 1/30 s (mexe a boca).\n"
        "window.FALAS = " + json.dumps(falas, ensure_ascii=False) + ";\n"
        "window.BOCA = " + json.dumps(boca) + ";\n")

asyncio.run(main())
