import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// Configuração do Vite: a ferramenta que roda o app no seu PC (`npm run dev`,
// em http://localhost:5173) e monta a versão final pra publicar (`npm run
// build`, que gera a pasta dist/). As variáveis VITE_* dos arquivos .env são
// lidas pelo Vite sozinho; não precisa configurar nada aqui pra elas.

// A versão fica no package.json da raiz do repositório (o semantic-release
// sobe sozinho), não no deste pacote -- o frontend/package.json fica em
// 0.0.0 porque nunca é publicado sozinho.
const rootPackageJson = JSON.parse(readFileSync('../package.json', 'utf-8'))

// No CI o deploy sai antes do semantic-release subir a versão, então o CI
// calcula a versão que este código vai ganhar (scripts/proxima-versao.mjs) e
// passa em APP_VERSION. Sem ela (no seu PC), vale a do package.json.
const appVersion = process.env.APP_VERSION?.trim() || rootPackageJson.version
// Commit do build (o GitHub Actions preenche GITHUB_SHA): sempre exato, bom
// pra conferir qual código está no ar. No seu PC fica vazio.
const appCommit = (process.env.GITHUB_SHA ?? '').slice(0, 7)

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      // O manifest.json e a tag <link> dele já existem feitos à mão em
      // public/manifest.json e no index.html (ícones, nome, cor do tema) --
      // este plugin só precisa gerar e registrar o service worker, não um
      // segundo manifest.
      manifest: false,
      // Registrado à mão (src/utils/swRegister.ts), pra checar versão nova
      // toda vez que o app volta pra tela -- o registro automático só
      // checava ao carregar do zero, e o app da tela de início quase nunca
      // carrega do zero.
      injectRegister: false,
      workbox: {
        // Guarda de antemão só os arquivos estáticos deste build (JS, CSS,
        // fontes, ícones) -- de propósito sem runtimeCaching, então os
        // pedidos /api/* passam direto pelo service worker e sempre vão à
        // rede. O app já tem o próprio cache por usuário, que mostra o velho
        // enquanto busca o novo (utils/pageCache.ts), pros dados da API;
        // deixar o service worker guardar respostas da API também seria um
        // segundo cache, sem combinação com o primeiro, na frente dos números
        // de um app de finanças.
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        // A versão nova assume na hora. Tem que ser dito aqui: com
        // injectRegister: false o autoUpdate NÃO liga estes dois sozinho, e a
        // versão nova ficava esperando a pessoa fechar o app de vez -- o que
        // no ícone da tela de início do iPhone quase nunca acontece.
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        // Abrir sempre na versão nova (public/abre-novo-sw.js) e notificações no
        // celular: push + clique (public/push-sw.js).
        importScripts: ['abre-novo-sw.js', 'push-sw.js'],
      },
    }),
  ],
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __APP_COMMIT__: JSON.stringify(appCommit),
  },
})
