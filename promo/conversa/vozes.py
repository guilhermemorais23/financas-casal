"""Gera as falas de falas.json: audio/<id>.mp3 e boca.js.

boca.js traz, pra cada fala, a duração, o "volume" a cada 1/30 s (mexe a boca)
e o tempo de cada palavra (legenda palavra por palavra).

Duas vozes possíveis:
  - Microsoft (padrão, grátis): edge-tts, precisa de acesso a speech.platform.bing.com.
  - ElevenLabs (VOZ=elevenlabs): precisa de acesso a api.elevenlabs.io e da chave.
    A chave vem de ELEVENLABS_API_KEY ou, sem ela, do segredo de rede do ambiente
    (o proxy põe o cabeçalho xi-api-key sozinho). Qual voz cada personagem usa
    fica em vozes-elevenlabs.json (id da voz no ElevenLabs).

Uso:
  python3 promo/conversa/vozes.py [pasta com falas.json; padrão: promo/conversa] [só estes ids...]
  VOZ=elevenlabs python3 promo/conversa/vozes.py promo/historia
  VOZ=elevenlabs python3 promo/conversa/vozes.py --vozes      (lista as vozes da sua conta)
Precisa de ffmpeg no PATH (e de `pip install edge-tts` pra voz da Microsoft).
"""
import asyncio, base64, json, os, struct, subprocess, sys, urllib.request
from pathlib import Path

LISTAR = sys.argv[1:2] == ["--vozes"]
AQUI = Path(sys.argv[1]) if len(sys.argv) > 1 and not LISTAR else Path(__file__).parent
SO = set(sys.argv[2:])
MOTOR = os.environ.get("VOZ", "microsoft")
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


async def microsoft(f, mp3):
    import edge_tts
    palavras = []
    com = edge_tts.Communicate(f["texto"], proxy=os.environ.get("HTTPS_PROXY"), boundary="WordBoundary", **VOZES[f["quem"]])
    with open(mp3, "wb") as arq:
        async for c in com.stream():
            if c["type"] == "audio":
                arq.write(c["data"])
            elif c["type"] == "WordBoundary":  # offset/duration em unidades de 100 ns
                palavras.append([c["text"], round(c["offset"] / 1e4), round(c["duration"] / 1e4)])
    return palavras


def chave():
    # sem a variável, vai um valor qualquer: o proxy do ambiente troca pela chave salva
    return os.environ.get("ELEVENLABS_API_KEY", "via-proxy")


def listar_vozes():
    req = urllib.request.Request("https://api.elevenlabs.io/v2/voices?page_size=100", headers={"xi-api-key": chave()})
    with urllib.request.urlopen(req, timeout=60) as res:
        for v in json.load(res).get("voices", []):
            rot = v.get("labels") or {}
            print(f'{v["voice_id"]}  {v["name"]}  ({rot.get("gender", "?")}, {rot.get("accent", rot.get("language", "?"))})')


def elevenlabs(f, mp3):
    cfg = json.loads((Path(__file__).parent / "vozes-elevenlabs.json").read_text())
    voz = cfg["vozes"][f["quem"]]
    if voz["id"].startswith("COLE_"):
        sys.exit(f'Falta o id da voz de "{f["quem"]}" em promo/conversa/vozes-elevenlabs.json')
    corpo = {"text": f["texto"], "model_id": cfg.get("modelo", "eleven_multilingual_v2"),
             "voice_settings": {**cfg.get("ajustes", {}), **voz.get("ajustes", {})}}
    req = urllib.request.Request(
        f"https://api.elevenlabs.io/v1/text-to-speech/{voz['id']}/with-timestamps?output_format=mp3_44100_128",
        data=json.dumps(corpo).encode(), method="POST",
        headers={"Content-Type": "application/json", "xi-api-key": chave()})
    with urllib.request.urlopen(req, timeout=120) as res:
        dados = json.load(res)
    Path(mp3).write_bytes(base64.b64decode(dados["audio_base64"]))
    # o ElevenLabs dá o tempo de cada letra; junta em palavras
    al = dados.get("alignment") or dados.get("normalized_alignment") or {}
    letras = al.get("characters", [])
    ini, fim = al.get("character_start_times_seconds", []), al.get("character_end_times_seconds", [])
    palavras, atual, t0, t1 = [], "", 0.0, 0.0
    for c, a, b in zip(letras, ini, fim):
        if c.isspace():
            if atual:
                palavras.append([atual, round(t0 * 1000), round((t1 - t0) * 1000)])
            atual = ""
            continue
        if not atual:
            t0 = a
        atual += c
        t1 = b
    if atual:
        palavras.append([atual, round(t0 * 1000), round((t1 - t0) * 1000)])
    return palavras


async def main():
    falas = json.loads((AQUI / "falas.json").read_text())
    (AQUI / "audio").mkdir(exist_ok=True)
    # mantém o que já existe das falas que não serão refeitas
    antigo = {}
    if SO and (AQUI / "boca.js").exists():
        txt = (AQUI / "boca.js").read_text()
        antigo = json.loads(txt.split("window.BOCA = ", 1)[1].rsplit(";", 1)[0])
    boca = {}
    for f in falas:
        if SO and f["id"] not in SO and f["id"] in antigo:
            boca[f["id"]] = antigo[f["id"]]
            continue
        mp3 = str(AQUI / "audio" / f"{f['id']}.mp3")
        palavras = elevenlabs(f, mp3) if MOTOR == "elevenlabs" else await microsoft(f, mp3)
        dur, env = envelope(mp3)
        boca[f["id"]] = {"dur": round(dur, 3), "env": env, "palavras": palavras}
        print(f["id"], f["quem"], f"{dur:.2f}s", MOTOR)
    (AQUI / "boca.js").write_text(
        "// Gerado por vozes.py: falas e volume da voz a cada 1/30 s (mexe a boca).\n"
        "window.FALAS = " + json.dumps(falas, ensure_ascii=False) + ";\n"
        "window.BOCA = " + json.dumps(boca) + ";\n")


if LISTAR:
    listar_vozes()
else:
    asyncio.run(main())
