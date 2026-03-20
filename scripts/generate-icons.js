#!/usr/bin/env node
/**
 * Script to generate PWA icons from SVG
 * Uses sharp library to convert SVG to PNG in different sizes
 */

const fs = require('fs');
const path = require('path');

// Icon sizes needed for PWA
const ICON_SIZES = [72, 96, 128, 144, 152, 192, 384, 512];

// Simple PNG generation using Canvas (if sharp not available)
// We'll create a simple colored square as placeholder
const generateSimpleIcon = (size, outputPath) => {
  // Create a simple PNG data URL
  const canvas = `<svg width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg">
    <rect width="${size}" height="${size}" rx="${size/8}" fill="#000000"/>
    <text x="50%" y="50%" font-family="Arial" font-size="${size/8}" font-weight="bold" fill="white" text-anchor="middle" dominant-baseline="middle">CV</text>
  </svg>`;

  return canvas;
};

// Read the source SVG
const svgPath = path.join(__dirname, '../public/icon.svg');
const iconsDir = path.join(__dirname, '../public/icons');

// Ensure icons directory exists
if (!fs.existsSync(iconsDir)) {
  fs.mkdirSync(iconsDir, { recursive: true });
}

console.log('🎨 Generating PWA icons...\n');

// Try to use sharp if available, otherwise use simple SVG
let sharp;
try {
  sharp = require('sharp');
  console.log('✅ Using sharp library for high-quality conversion\n');
} catch (e) {
  console.log('⚠️  Sharp not available, using SVG placeholders\n');
}

const svgContent = fs.readFileSync(svgPath, 'utf-8');

ICON_SIZES.forEach(async (size) => {
  const outputPath = path.join(iconsDir, `icon-${size}x${size}.png`);

  if (sharp) {
    // High quality conversion with sharp
    try {
      await sharp(Buffer.from(svgContent))
        .resize(size, size)
        .png()
        .toFile(outputPath);

      console.log(`✅ Generated: icon-${size}x${size}.png`);
    } catch (err) {
      console.error(`❌ Error generating ${size}x${size}:`, err.message);
      // Fallback to SVG
      const svgIcon = generateSimpleIcon(size, outputPath);
      fs.writeFileSync(outputPath.replace('.png', '.svg'), svgIcon);
      console.log(`⚠️  Created SVG fallback: icon-${size}x${size}.svg`);
    }
  } else {
    // Create SVG placeholders
    const svgIcon = generateSimpleIcon(size, outputPath);
    const svgOutputPath = outputPath.replace('.png', '.svg');
    fs.writeFileSync(svgOutputPath, svgIcon);

    // Also copy as PNG placeholder (browsers will handle it)
    // For now, we'll create a simple data structure
    console.log(`⚠️  Created SVG: icon-${size}x${size}.svg (PNG conversion requires sharp)`);
  }
});

console.log('\n✅ Icon generation complete!');
console.log('💡 To generate high-quality PNGs, install sharp: npm install sharp --save-dev');
