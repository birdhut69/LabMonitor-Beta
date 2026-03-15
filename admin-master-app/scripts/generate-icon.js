#!/usr/bin/env node
/**
 * Generate a minimal ICO icon for electron-builder.
 * Creates a 256x256 Material Blue rounded-square icon.
 */

const fs = require('fs');
const path = require('path');

const buildDir = path.join(__dirname, '..', 'build');
const size = 256;
const pixels = Buffer.alloc(size * size * 4);
const corner = 40;

for (let y = 0; y < size; y++) {
  for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4;
    const dx = Math.max(0, corner - x, x - (size - 1 - corner));
    const dy = Math.max(0, corner - y, y - (size - 1 - corner));
    const inRound = Math.sqrt(dx * dx + dy * dy) <= corner;

    if (inRound) {
      pixels[i]     = 25;   // R
      pixels[i + 1] = 118;  // G  (#1976d2)
      pixels[i + 2] = 210;  // B
      pixels[i + 3] = 255;  // A
    }
  }
}

// BMP for ICO
const bmpHeaderSize = 40;
const bmpDataSize = size * size * 4;
const bmpAndMaskSize = Math.ceil(size / 8) * size;
const bmpSize = bmpHeaderSize + bmpDataSize + bmpAndMaskSize;
const bmp = Buffer.alloc(bmpSize);

bmp.writeUInt32LE(40, 0);
bmp.writeInt32LE(size, 4);
bmp.writeInt32LE(size * 2, 8);
bmp.writeUInt16LE(1, 12);
bmp.writeUInt16LE(32, 14);
bmp.writeUInt32LE(0, 16);
bmp.writeUInt32LE(bmpDataSize + bmpAndMaskSize, 20);

for (let y = size - 1; y >= 0; y--) {
  for (let x = 0; x < size; x++) {
    const srcI = (y * size + x) * 4;
    const dstI = bmpHeaderSize + ((size - 1 - y) * size + x) * 4;
    bmp[dstI]     = pixels[srcI + 2]; // B
    bmp[dstI + 1] = pixels[srcI + 1]; // G
    bmp[dstI + 2] = pixels[srcI];     // R
    bmp[dstI + 3] = pixels[srcI + 3]; // A
  }
}

// ICO container
const icoHeader = Buffer.alloc(22);
icoHeader.writeUInt16LE(0, 0);
icoHeader.writeUInt16LE(1, 2);
icoHeader.writeUInt16LE(1, 4);
icoHeader.writeUInt8(0, 6);
icoHeader.writeUInt8(0, 7);
icoHeader.writeUInt8(0, 8);
icoHeader.writeUInt8(0, 9);
icoHeader.writeUInt16LE(1, 10);
icoHeader.writeUInt16LE(32, 12);
icoHeader.writeUInt32LE(bmpSize, 14);
icoHeader.writeUInt32LE(22, 18);

const ico = Buffer.concat([icoHeader, bmp]);
fs.writeFileSync(path.join(buildDir, 'icon.ico'), ico);
console.log('Created build/icon.ico (' + ico.length + ' bytes)');
