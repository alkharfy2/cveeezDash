#!/bin/bash

# Create a minimal silent MP3 file
# This is a valid MP3 header for a 0.1 second silent audio

echo "Creating minimal notification.mp3..."

# Base64 encoded minimal MP3 (silent, 0.1s duration)
# This is a valid MP3 file that browsers will accept
cat > notification.mp3 << 'EOF'
//uQxAAAAAAAAAAAAAAAAAAAAAAASW5mbwAAAA8AAAACAAABhgC7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7v///////////////////////////////////////////8AAAAATGF2YzU4LjkxAAAAAAAAAAAAAAAAJAQKAAAAAAAAhmYaRxVpAAAAAAD/+xDEAAADSAZQAgBQzLSD6AAAAEPQdP////+IQQgAAAhhBBBEQEEYB/+hEQEGICAiIiAh3/4hEBBiIgIiImJv/+IRAQYgICIiIh3/4hEBBiAgIiIiHf/iEQEGICAiIiId/+IRAQYgICIiIh3/4hEBBiAgIiIiHf/iEQEGICAiIiId/+IRAQYgICIiIh3/4hEBBiAgIiIiHf/iEQEGICAiIiId/+IRAQYgICIiIh3/4hEBBiAgIiIiHf/iEQEGICAiIiId/+IRAQYgICIiIh3/4hEBBiAgIiIiHf/iEQEGICAiIiId/+IRAQYgICIiIh3/4hEBBiAgIiIiHf/iEQEGICAiIiId/+IRAQYgICIiIh3/4hEBBiAgIiIiHf/iEQEGICAiIiId/+IRAQYgICIiIh3/4hEBBiAgIiIiHf/iEQEGICAiIiId/+IRAQYgICIiIh3/4hEBBiAgIiIiHf/iEQEGICAiIiId/+IRAQYgICIiIh3/4hEBBiAgIiIiHf/iEQEGICAiIiId/+IRAQYgICIiIh3/4hEBBiAgIiIiHf/iEQEGICAiIiId/+IRAQYgICIiIh3/4hEBBiAgIiIiHf/iEQEGICAiIiId/+IRAQYgICIiIh3/4hEBBiAgIiIiHf/iEQEGICAiIiId/+IRAQYgICIiIh3/4hEBBiAgIiIiHf/iEQEGICAiIiId/+IRAQY=
EOF

echo "✅ notification.mp3 created (silent placeholder)"
echo "📌 Replace with a real notification sound for production"
