#!/usr/bin/env node
/**
 * Generate PWA icons from SVG source
 * Uses sharp (installed with Next.js) to convert SVG to PNG
 */

import sharp from 'sharp';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Icon sizes needed for PWA
const ICON_SIZES = [72, 96, 128, 144, 152, 192, 384, 512];

// Paths
const svgPath = path.join(__dirname, '../public/icon.svg');
const iconsDir = path.join(__dirname, '../public/icons');

// Ensure icons directory exists
if (!fs.existsSync(iconsDir)) {
  fs.mkdirSync(iconsDir, { recursive: true });
}

console.log('🎨 Generating PWA icons from SVG...\n');
console.log(`📁 Source: ${svgPath}`);
console.log(`📂 Output: ${iconsDir}\n`);

// Read SVG content
const svgBuffer = fs.readFileSync(svgPath);

// Generate icons
const promises = ICON_SIZES.map(async (size) => {
  const outputPath = path.join(iconsDir, `icon-${size}x${size}.png`);

  try {
    await sharp(svgBuffer)
      .resize(size, size, {
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 }
      })
      .png({
        quality: 100,
        compressionLevel: 9
      })
      .toFile(outputPath);

    console.log(`✅ Generated: icon-${size}x${size}.png`);
    return { size, success: true };
  } catch (err) {
    console.error(`❌ Error generating ${size}x${size}:`, err.message);
    return { size, success: false, error: err.message };
  }
});

// Wait for all icons to be generated
Promise.all(promises).then((results) => {
  const successful = results.filter(r => r.success).length;
  const failed = results.filter(r => !r.success).length;

  console.log('\n' + '='.repeat(50));
  console.log(`✅ Successfully generated: ${successful}/${ICON_SIZES.length} icons`);

  if (failed > 0) {
    console.log(`❌ Failed: ${failed} icons`);
  }

  console.log('='.repeat(50));
  console.log('\n🎉 Icon generation complete!');
}).catch((err) => {
  console.error('\n❌ Fatal error:', err);
  process.exit(1);
});
