// Grava promo/conversa/conversa.html como MP4 1920x1080 a 30 fps, com as vozes.
// Precisa de: playwright, ffmpeg (libx264 + aac) no PATH (ou em FFMPEG) e as
// falas já geradas (python3 promo/conversa/vozes.py).
// Uso: node promo/conversa/gravar.mjs [saida.mp4] [conversa.html|vertical.html|../historia/historia.html] [gancho=2]
// A página diz o que tocar: window.AGENDA (falas em audio/<id>.mp3), window.SFX
// (efeitos em sons/<tipo>.wav ao lado da página; "campainha" é gerada aqui) e,
// se houver, window.MUSICA (fundo em loop, que abaixa quando alguém fala).
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { existsSync, rmSync } from "node:fs";

const FPS = 30;
const AQUI = dirname(fileURLToPath(import.meta.url));
const out = process.argv[2] ?? "par-conversa.mp4";
const html = process.argv[3] ?? "conversa.html";
const FF = process.env.FFMPEG ?? "ffmpeg";
const run = (args, opts = {}) => new Promise((ok, erro) => {
  const p = spawn(FF, args, { stdio: opts.stdin ? ["pipe", "inherit", "inherit"] : "inherit" });
  p.on("close", (c) => (c === 0 ? ok() : erro(new Error("ffmpeg saiu com " + c))));
  if (opts.stdin) opts.stdin(p);
});

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
// vertical.html: 540x960 x2 = 1080x1920; conversa.html: 1280x720 x1.5 = 1920x1080
const PAGINA = join(AQUI, html);
const BASE = dirname(PAGINA);
const [w, h, escala] = html.includes("conversa.html") ? [1280, 720, 1.5] : [540, 960, 2];
const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: escala });
await page.goto(pathToFileURL(PAGINA).href + "?gravar" + (process.argv[4] ? "&" + process.argv[4] : ""));
await page.waitForFunction(() => window.pronto === true, null, { timeout: 60000 });
const { total, agenda, sfx, musica, pastaSons } = await page.evaluate(() => ({ total: window.TOTAL, agenda: window.AGENDA, sfx: window.SFX, musica: window.MUSICA, pastaSons: window.PASTA_SONS ?? "sons" }));

// 1) vídeo mudo
const mudo = join(tmpdir(), `conversa-${process.pid}.mp4`);
const frames = Math.ceil((total / 1000) * FPS);
await run(["-y", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "-",
  "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-pix_fmt", "yuv420p", mudo], {
  stdin: async (ff) => {
    for (let i = 0; i < frames; i++) {
      await page.evaluate((t) => window.seek(t), (i * 1000) / FPS);
      const jpg = await page.locator("#stage").screenshot({ type: "jpeg", quality: 94 });
      if (!ff.stdin.write(jpg)) await new Promise((r) => ff.stdin.once("drain", r));
      if (i % 150 === 0) console.log(`quadro ${i}/${frames}`);
    }
    ff.stdin.end();
  },
});
await browser.close();

// 2) áudio: cada fala e cada efeito no seu tempo, a música por baixo, e junta com o vídeo
const ins = [], filtros = [], vozes = [], efeitos = [];
let n = 1; // a entrada 0 é o vídeo
const atraso = (ms) => `adelay=${Math.round(ms)}|${Math.round(ms)},aformat=sample_rates=48000:channel_layouts=stereo`;
for (const a of agenda) {
  ins.push("-i", join(BASE, "audio", `${a.id}.mp3`));
  filtros.push(`[${n}:a]aresample=48000,${atraso(a.start)}[e${n}]`);
  vozes.push(`[e${n}]`); n++;
}
for (const s of sfx) {
  const arq = join(BASE, pastaSons, `${s.tipo}.wav`);
  const partes = existsSync(arq) ? [[arq, 0]] : [[`sine=frequency=830:duration=0.9:sample_rate=48000`, 0], [`sine=frequency=660:duration=0.9:sample_rate=48000`, 450]];
  for (const [fonte, d] of partes) {
    if (fonte.startsWith("sine")) ins.push("-f", "lavfi", "-i", fonte); else ins.push("-i", fonte);
    const fade = fonte.startsWith("sine") ? "afade=t=out:st=0.05:d=0.85," : "";
    filtros.push(`[${n}:a]${fade}volume=${s.vol ?? (fonte.startsWith("sine") ? 0.25 : 0.6)},${atraso(s.start + d)}[e${n}]`);
    efeitos.push(`[e${n}]`); n++;
  }
}
const seg = (total / 1000).toFixed(3);
if (musica) {
  ins.push("-stream_loop", "-1", "-i", join(BASE, musica.arquivo));
  filtros.push(`${vozes.join("")}amix=inputs=${vozes.length}:normalize=0,asplit=2[vz][chave]`);
  filtros.push(`[${n}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:${seg},volume=${musica.vol ?? 0.2},afade=t=out:st=${(total / 1000 - 1.5).toFixed(3)}:d=1.5[m0]`);
  filtros.push(`[m0][chave]sidechaincompress=threshold=0.02:ratio=6:attack=20:release=350[m]`);
  filtros.push(`[vz]${efeitos.join("")}[m]amix=inputs=${efeitos.length + 2}:normalize=0,apad[a]`);
} else {
  filtros.push(`${vozes.join("")}${efeitos.join("")}amix=inputs=${vozes.length + efeitos.length}:normalize=0,apad[a]`);
}
await run(["-y", "-i", mudo, ...ins, "-filter_complex", filtros.join(";"), "-map", "0:v", "-map", "[a]",
  "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", out]);
rmSync(mudo, { force: true });
console.log("pronto:", out);
