#!/bin/bash

# Simple script to create placeholder PNG icons
# Uses convert from ImageMagick if available, otherwise creates SVG copies

ICONS_DIR="../public/icons"
SVG_SOURCE="../public/icon.svg"
SIZES=(72 96 128 144 152 192 384 512)

echo "🎨 Creating PWA icons..."
echo ""

# Create icons directory if it doesn't exist
mkdir -p "$ICONS_DIR"

cd "$(dirname "$0")"

# Check if we have convert (ImageMagick)
if command -v convert &> /dev/null; then
    echo "✅ Using ImageMagick convert"
    echo ""

    for size in "${SIZES[@]}"; do
        output="$ICONS_DIR/icon-${size}x${size}.png"
        convert -background black -fill white \
                -size ${size}x${size} \
                -gravity center \
                -font Arial-Bold \
                label:"CV" \
                "$output" 2>/dev/null

        if [ $? -eq 0 ]; then
            echo "✅ Created: icon-${size}x${size}.png"
        else
            echo "❌ Failed: icon-${size}x${size}.png"
        fi
    done
else
    echo "⚠️  ImageMagick not found, creating SVG copies as placeholders"
    echo ""

    for size in "${SIZES[@]}"; do
        output="$ICONS_DIR/icon-${size}x${size}.png"

        # Create a simple SVG and save as PNG name (browsers handle it)
        cat > "$output" << EOF
<svg width="$size" height="$size" xmlns="http://www.w3.org/2000/svg">
  <rect width="$size" height="$size" rx="$((size/8))" fill="#000000"/>
  <text x="50%" y="55%" font-family="Arial,sans-serif" font-size="$((size/6))" font-weight="bold" fill="white" text-anchor="middle" dominant-baseline="middle">CV</text>
</svg>
EOF
        echo "⚠️  Created: icon-${size}x${size}.png (SVG data - will work in browsers)"
    done
fi

echo ""
echo "✅ Icon generation complete!"
echo "📁 Check: $ICONS_DIR"
