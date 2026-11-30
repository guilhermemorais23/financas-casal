// Grava promo/conversa/conversa.html como MP4 1920x1080 a 30 fps, com as vozes.
// Precisa de: playwright, ffmpeg (libx264 + aac) no PATH (ou em FFMPEG) e as
// falas já geradas (python3 promo/conversa/vozes.py).
// Uso: node promo/conversa/gravar.mjs [saida.mp4] [conversa.html|vertical.html]
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { rmSync } from "node:fs";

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
const [w, h, escala] = html.includes("vertical") ? [540, 960, 2] : [1280, 720, 1.5];
const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: escala });
await page.goto(pathToFileURL(join(AQUI, html)).href + "?gravar");
await page.waitForFunction(() => window.pronto === true, null, { timeout: 60000 });
const { total, agenda, sfx } = await page.evaluate(() => ({ total: window.TOTAL, agenda: window.AGENDA, sfx: window.SFX }));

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

// 2) áudio: cada fala no seu tempo + campainha (dois tons) + junta com o vídeo
const ins = [], filtros = [], nomes = [];
agenda.forEach((a, i) => {
  ins.push("-i", join(AQUI, "audio", `${a.id}.mp3`));
  const ms = Math.round(a.start);
  filtros.push(`[${i + 1}:a]aresample=48000,adelay=${ms}|${ms},aformat=channel_layouts=stereo[v${i}]`);
  nomes.push(`[v${i}]`);
});
sfx.forEach((s, j) => {
  const ms = Math.round(s.start);
  for (const [k, [f, d]] of [[830, 0], [660, 450]].entries()) {
    const n = agenda.length + 1 + j * 2 + k; // a entrada 0 é o vídeo
    ins.push("-f", "lavfi", "-i", `sine=frequency=${f}:duration=0.9:sample_rate=48000`);
    filtros.push(`[${n}:a]afade=t=out:st=0.05:d=0.85,volume=0.25,adelay=${ms + d}|${ms + d},aformat=channel_layouts=stereo[s${n}]`);
    nomes.push(`[s${n}]`);
  }
});
filtros.push(`${nomes.join("")}amix=inputs=${nomes.length}:normalize=0,apad[a]`);
await run(["-y", "-i", mudo, ...ins, "-filter_complex", filtros.join(";"), "-map", "0:v", "-map", "[a]",
  "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", out]);
rmSync(mudo, { force: true });
console.log("pronto:", out);
