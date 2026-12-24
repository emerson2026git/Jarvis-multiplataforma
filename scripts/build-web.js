'use strict';

/**
 * Monta www/ (a base web que o Capacitor empacota no Android) a partir
 * das mesmas fontes do desktop: src/renderer + src/core, sem duplicar
 * código no repositório. www/ é gerado e fica fora do git.
 *
 * Ajustes só da cópia gerada:
 * - caminhos ../core/ viram core/ (tudo dentro de www/)
 * - entram cérebro, voz Gemini, estado padrão e a ponte Android
 *   (window.jarvis) antes do renderer
 * - viewport de celular e título/tema do app
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'www');

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dst);
    else fs.copyFileSync(src, dst);
  }
}

fs.rmSync(out, { recursive: true, force: true });
copyDir(path.join(root, 'src', 'renderer'), out);
copyDir(path.join(root, 'src', 'core'), path.join(out, 'core'));
// O service worker é da PWA hospedada; dentro do app ele não entra.
fs.rmSync(path.join(out, 'sw.js'), { force: true });

const indexPath = path.join(out, 'index.html');
let html = fs.readFileSync(indexPath, 'utf8');
html = html.replaceAll('../core/', 'core/');
html = html.replace(
  '<meta charset="utf-8">',
  '<meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n  <meta name="theme-color" content="#04121c">',
);
const extraScripts = [
  'core/default-state.js',
  'core/brain.js',
  'core/gemini-tts.js',
  'android-bridge.js',
].map((src) => `  <script src="${src}"></script>`).join('\n');
html = html.replace(
  '  <script src="renderer.js"></script>',
  `${extraScripts}\n  <script src="renderer.js"></script>`,
);
fs.writeFileSync(indexPath, html, 'utf8');

const count = [];
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) walk(path.join(dir, entry.name));
    else count.push(path.relative(out, path.join(dir, entry.name)));
  }
})(out);
console.log(`www/ montado com ${count.length} arquivos para o Capacitor.`);
