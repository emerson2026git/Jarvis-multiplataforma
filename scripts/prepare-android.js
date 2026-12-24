'use strict';

/**
 * Ajusta o projeto Android gerado pelo Capacitor (android/, fora do git)
 * antes do build do APK, no CI ou local:
 * - versionName/versionCode a partir do package.json (0.9.1 -> 901)
 * - ícone Hey Jarvis nos tamanhos de cada densidade (mesmo gerador do
 *   instalador Windows, sem binário versionado)
 * - permissões declaradas mínimas: internet (cérebro/clima), microfone
 *   e notificações vêm dos plugins; localização entra aqui porque o
 *   modo carro usa o GPS do aparelho para a velocidade.
 * Rode depois de `npx cap add android` / `npx cap sync android`.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const android = path.join(root, 'android');
if (!fs.existsSync(android)) {
  console.error('android/ não existe: rode `npm run build:web && npx cap add android` antes.');
  process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const [major, minor, patch] = String(pkg.version).split('.').map((n) => Number(n) || 0);
const versionCode = major * 10000 + minor * 100 + patch;

const gradlePath = path.join(android, 'app', 'build.gradle');
let gradle = fs.readFileSync(gradlePath, 'utf8');
gradle = gradle
  .replace(/versionCode\s+\d+/, `versionCode ${versionCode}`)
  .replace(/versionName\s+"[^"]*"/, `versionName "${pkg.version}"`);
fs.writeFileSync(gradlePath, gradle, 'utf8');

const manifestPath = path.join(android, 'app', 'src', 'main', 'AndroidManifest.xml');
let manifest = fs.readFileSync(manifestPath, 'utf8');
for (const permission of [
  'android.permission.INTERNET',
  'android.permission.ACCESS_COARSE_LOCATION',
  'android.permission.ACCESS_FINE_LOCATION',
]) {
  if (!manifest.includes(permission)) {
    manifest = manifest.replace(
      '</manifest>',
      `    <uses-permission android:name="${permission}" />\n</manifest>`,
    );
  }
}
fs.writeFileSync(manifestPath, manifest, 'utf8');

const densities = [
  ['mipmap-mdpi', 48, 108],
  ['mipmap-hdpi', 72, 162],
  ['mipmap-xhdpi', 96, 216],
  ['mipmap-xxhdpi', 144, 324],
  ['mipmap-xxxhdpi', 192, 432],
];
const res = path.join(android, 'app', 'src', 'main', 'res');
for (const [folder, launcher, foreground] of densities) {
  const dir = path.join(res, folder);
  if (!fs.existsSync(dir)) continue;
  for (const name of ['ic_launcher.png', 'ic_launcher_round.png']) {
    execFileSync(process.execPath, [
      path.join(__dirname, 'generate-icon.js'), String(launcher), path.join(dir, name),
    ], { stdio: 'pipe' });
  }
  execFileSync(process.execPath, [
    path.join(__dirname, 'generate-icon.js'), String(foreground),
    path.join(dir, 'ic_launcher_foreground.png'),
  ], { stdio: 'pipe' });
}

console.log(`Android preparado: Hey Jarvis ${pkg.version} (versionCode ${versionCode}), ícone e permissões aplicados.`);
