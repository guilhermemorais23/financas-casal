"""Gera os efeitos sonoros e a batida de fundo do vídeo (sons/*.wav), só com numpy.

Nada aqui é sample de terceiros: cada som é sintetizado do zero.
Uso: python3 promo/historia/sons.py
"""
import wave
from pathlib import Path

import numpy as np

SR = 48000
PASTA = Path(__file__).parent / "sons"
rng = np.random.default_rng(7)


def t(d):
    return np.arange(int(SR * d)) / SR


def env(n, ataque=0.005, queda=None):
    e = np.ones(n)
    a = max(1, int(SR * ataque))
    e[:a] = np.linspace(0, 1, a)
    if queda:
        e *= np.exp(-np.arange(n) / (SR * queda))
    return e


def lowpass(x, corte):
    """Passa-baixa de 1 polo; `corte` pode ser um número ou um array (Hz)."""
    corte = np.broadcast_to(corte, x.shape)
    a = np.exp(-2 * np.pi * corte / SR)
    y = np.empty_like(x)
    acc = 0.0
    for i, v in enumerate(x):
        acc = (1 - a[i]) * v + a[i] * acc
        y[i] = acc
    return y


def tom(freq, d, queda=0.2, forma="sine"):
    x = t(d)
    fase = 2 * np.pi * np.cumsum(np.broadcast_to(freq, x.shape)) / SR
    s = np.sin(fase) if forma == "sine" else np.sign(np.sin(fase)) * 0.5
    return s * env(len(x), queda=queda)


def salvar(nome, x, ganho=0.9):
    x = x / (np.max(np.abs(x)) or 1) * ganho
    PASTA.mkdir(exist_ok=True)
    with wave.open(str(PASTA / f"{nome}.wav"), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes((x * 32767).astype("<i2").tobytes())


def sfx():
    # whoosh: ruído que abre e fecha o filtro
    d = 0.5
    n = int(SR * d)
    curva = np.sin(np.linspace(0, np.pi, n)) ** 2
    salvar("whoosh", lowpass(rng.standard_normal(n), 300 + 5000 * curva) * curva, 0.7)
    # pop: bolha subindo
    salvar("pop", tom(np.linspace(500, 1400, int(SR * 0.12)), 0.12, queda=0.04), 0.7)
    # moeda: duas notas rápidas
    salvar("moeda", np.concatenate([tom(988, 0.07, 0.5, "sq"), tom(1319, 0.35, 0.12, "sq")]), 0.45)
    # notificação: sininho
    x = t(0.7)
    salvar("notif", (np.sin(2 * np.pi * 1320 * x) + 0.6 * np.sin(2 * np.pi * 1760 * x)) * env(len(x), queda=0.18), 0.6)
    # coração: arpejo subindo
    salvar("coracao", np.concatenate([tom(f, 0.09, 0.15) for f in (1047, 1319, 1568)] + [tom(2093, 0.5, 0.25)]), 0.6)
    # impacto: grave que cai + um pouco de ruído
    n = int(SR * 0.45)
    salvar("impacto", tom(np.linspace(120, 40, n), 0.45, 0.12) + lowpass(rng.standard_normal(n), 900) * env(n, queda=0.05) * 0.8, 0.9)


def musica():
    """Batida alegre a 112 bpm (dó - lá menor - fá - sol), 8 compassos em loop."""
    bpm, compassos = 112, 8
    batida = 60 / bpm
    total = int(SR * batida * 4 * compassos)
    m = np.zeros(total)

    def por(x, seg, vol=1.0):
        i = int(seg * SR)
        x = x[: max(0, total - i)]
        m[i : i + len(x)] += x * vol

    bumbo = tom(np.geomspace(150, 45, int(SR * 0.25)), 0.25, 0.09)
    caixa = lowpass(rng.standard_normal(int(SR * 0.18)), 3500) * env(int(SR * 0.18), queda=0.05)
    chimbal = (rng.standard_normal(int(SR * 0.05)) - lowpass(rng.standard_normal(int(SR * 0.05)), 6000)) * env(int(SR * 0.05), queda=0.012)
    acordes = [(48, 52, 55), (45, 48, 52), (41, 45, 48), (43, 47, 50)]  # notas MIDI
    hz = lambda n: 440 * 2 ** ((n - 69) / 12)
    for c in range(compassos):
        raiz = acordes[c % 4]
        for b in range(4):
            s = (c * 4 + b) * batida
            por(bumbo, s, 1.0)
            if b in (1, 3):
                por(caixa, s, 0.45)
            for meio in (0, 0.5):
                por(chimbal, s + meio * batida, 0.22 if meio else 0.14)
            # baixo em colcheias
            for meio in (0, 0.5):
                por(tom(hz(raiz[0] - 12), batida * 0.45, 0.12), s + meio * batida, 0.5)
        # acorde do compasso, suave
        x = t(batida * 4)
        pad = sum(np.sin(2 * np.pi * hz(n + 12) * x) + 0.3 * np.sin(4 * np.pi * hz(n + 12) * x) for n in raiz)
        pad *= np.minimum(1, x / 0.08) * np.exp(-x / 1.6)
        por(pad, c * 4 * batida, 0.12)
        # sininho na cabeça do compasso, alternando
        por(tom(hz(raiz[2] + 24), 0.3, 0.15), c * 4 * batida + batida * 2.5, 0.12)
    salvar("musica", m, 0.8)


def kaching():
    # caixa registradora: "trec" + sino agudo
    n = int(SR * 0.06)
    trec = lowpass(rng.standard_normal(n), 2500) * env(n, queda=0.015)
    x = t(0.8)
    sino = (np.sin(2 * np.pi * 2637 * x) + 0.7 * np.sin(2 * np.pi * 3520 * x) + 0.4 * np.sin(2 * np.pi * 5274 * x)) * env(len(x), queda=0.22)
    salvar("kaching", np.concatenate([trec, np.zeros(int(SR * 0.04)), trec * 0.8, np.zeros(int(SR * 0.05)), sino]), 0.7)


sfx()
kaching()
musica()
print("sons em", PASTA)
