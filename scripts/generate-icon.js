// Gera build/icon.png (512x512) sem dependências: anel HUD ciano sobre
// fundo escuro, no tema padrão do Hey Jarvis. O PNG é gerado (não versionado
// como binário) para o repositório ficar só com texto auditável.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZE = Number(process.argv[2]) || 512;
const K = SIZE / 512; // escala do desenho (base 512)
const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
const cx = SIZE / 2, cy = SIZE / 2;
for (let y = 0; y < SIZE; y++) {
  const row = y * (SIZE * 4 + 1);
  raw[row] = 0; // filtro None
  for (let x = 0; x < SIZE; x++) {
    const i = row + 1 + x * 4;
    const d = Math.hypot(x - cx, y - cy);
    let r = 4, g = 18, b = 28, a = 255; // fundo HUD escuro
    if (d < 235*K && d > 205*K) { r = 0; g = 229; b = 255; }        // anel externo
    else if (d <= 205*K && d > 195*K) { r = 0; g = 120; b = 150; }  // anel interno
    else if (d < 60*K) { r = 0; g = 229; b = 255; }               // núcleo
    else if (d < 90*K && d >= 60*K) { r = 0; g = 90; b = 120; }      // halo do núcleo
    // marcas de mira nos quatro lados
    if ((Math.abs(x - cx) < 6*K && d > 150*K && d < 195*K) ||
        (Math.abs(y - cy) < 6*K && d > 150*K && d < 195*K)) { r = 0; g = 200; b = 230; }
    raw[i] = r; raw[i + 1] = g; raw[i + 2] = b; raw[i + 3] = a;
  }
}

const crcTable = [];
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0); ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; ihdr[9] = 6; // 8 bits, RGBA
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
const out = process.argv[3] ? path.resolve(process.argv[3]) : path.join(__dirname, '..', 'build', 'icon.png');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, png);
console.log('Ícone gerado:', out, png.length, 'bytes');
