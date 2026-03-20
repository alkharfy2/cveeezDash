#!/bin/bash

# Firebase App Hosting Secrets Setup Script
# This script configures all required environment variables for your Next.js app

PROJECT="studio-6081280168-927e3"

echo "================================================"
echo "Firebase App Hosting - Secrets Configuration"
echo "================================================"
echo ""
echo "This script will configure the following secrets:"
echo "  1. GEMINI_API_KEY (AI functionality)"
echo "  2. NEXT_PUBLIC_AIRTABLE_API_KEY (Airtable integration)"
echo "  3. NEXT_PUBLIC_AIRTABLE_BASE_ID (Airtable base)"
echo "  4. NEXT_PUBLIC_SUPABASE_URL (Database URL)"
echo "  5. NEXT_PUBLIC_SUPABASE_ANON_KEY (Database auth)"
echo ""
echo "Project: $PROJECT"
echo ""

# Check if .env file exists
if [ ! -f .env ]; then
    echo "❌ Error: .env file not found!"
    echo "Please ensure you're running this script from the project root."
    exit 1
fi

echo "Reading secrets from .env file..."
echo ""

# Load environment variables from .env
source .env

# Function to set secret
set_secret() {
    local secret_name=$1
    local secret_value=$2

    if [ -z "$secret_value" ]; then
        echo "⚠️  Warning: $secret_name is empty or not set in .env"
        return 1
    fi

    echo "Setting $secret_name..."
    echo "$secret_value" | firebase apphosting:secrets:set "$secret_name" --project "$PROJECT" --data-file - 2>&1

    if [ $? -eq 0 ]; then
        echo "✅ $secret_name configured successfully"
    else
        echo "❌ Failed to set $secret_name"
        return 1
    fi
    echo ""
}

# Set all secrets
echo "Starting secret configuration..."
echo ""

set_secret "GEMINI_API_KEY" "$GEMINI_API_KEY"
set_secret "NEXT_PUBLIC_AIRTABLE_API_KEY" "$NEXT_PUBLIC_AIRTABLE_API_KEY"
set_secret "NEXT_PUBLIC_AIRTABLE_BASE_ID" "$NEXT_PUBLIC_AIRTABLE_BASE_ID"
set_secret "NEXT_PUBLIC_SUPABASE_URL" "$NEXT_PUBLIC_SUPABASE_URL"
set_secret "NEXT_PUBLIC_SUPABASE_ANON_KEY" "$NEXT_PUBLIC_SUPABASE_ANON_KEY"

# Optional: Set table name if specified
if [ ! -z "$NEXT_PUBLIC_AIRTABLE_TABLE_NAME" ] && [ "$NEXT_PUBLIC_AIRTABLE_TABLE_NAME" != "task" ]; then
    set_secret "NEXT_PUBLIC_AIRTABLE_TABLE_NAME" "$NEXT_PUBLIC_AIRTABLE_TABLE_NAME"
fi

echo "================================================"
echo "Grant Access to Secrets"
echo "================================================"
echo ""
echo "Granting App Hosting service account access to secrets..."
echo ""

firebase apphosting:secrets:grantaccess \
    GEMINI_API_KEY,NEXT_PUBLIC_AIRTABLE_API_KEY,NEXT_PUBLIC_AIRTABLE_BASE_ID,NEXT_PUBLIC_SUPABASE_URL,NEXT_PUBLIC_SUPABASE_ANON_KEY \
    --project "$PROJECT" 2>&1

if [ $? -eq 0 ]; then
    echo ""
    echo "✅ Access granted successfully!"
else
    echo ""
    echo "⚠️  Access grant may have failed. Try running manually:"
    echo ""
    echo "firebase apphosting:secrets:grantaccess \\"
    echo "  GEMINI_API_KEY,NEXT_PUBLIC_AIRTABLE_API_KEY,NEXT_PUBLIC_AIRTABLE_BASE_ID,NEXT_PUBLIC_SUPABASE_URL,NEXT_PUBLIC_SUPABASE_ANON_KEY \\"
    echo "  --project $PROJECT"
fi

echo ""
echo "================================================"
echo "Configuration Complete!"
echo "================================================"
echo ""
echo "Next steps:"
echo "  1. Commit and push the apphosting.yaml changes:"
echo "     git add apphosting.yaml"
echo "     git commit -m 'fix: Increase memory for App Hosting deployment'"
echo "     git push origin main"
echo ""
echo "  2. Monitor deployment at:"
echo "     https://console.firebase.google.com/project/$PROJECT/apphosting"
echo ""
echo "  3. Your app will be available at:"
echo "     https://studio--studio-6081280168-927e3.us-central1.hosted.app"
echo ""
