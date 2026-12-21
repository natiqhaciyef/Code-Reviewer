// Packs PNGs into a Windows .ico (PNG-compressed entries, Vista+). Usage: node make-ico.mjs out.ico a.png b.png …
import fs from 'node:fs';
const [out, ...pngs] = process.argv.slice(2);
const imgs = pngs.map((f) => { const d = fs.readFileSync(f); return { d, w: d.readUInt32BE(16), h: d.readUInt32BE(20) }; });
const head = Buffer.alloc(6); head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(imgs.length, 4);
let offset = 6 + 16 * imgs.length;
const dir = imgs.map(({ d, w, h }) => { const e = Buffer.alloc(16); e[0] = w >= 256 ? 0 : w; e[1] = h >= 256 ? 0 : h; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(d.length, 8); e.writeUInt32LE(offset, 12); offset += d.length; return e; });
fs.writeFileSync(out, Buffer.concat([head, ...dir, ...imgs.map((i) => i.d)]));
console.log(`wrote ${out}`);
