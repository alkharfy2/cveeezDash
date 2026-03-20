Set-Location "c:\Users\Alkha\Downloads\cveeezDash-main\cveeezDash-main"

# Remove all R2 env vars
$vars = @("R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET_NAME", "R2_S3_ENDPOINT", "NEXT_PUBLIC_R2_PUBLIC_URL")
foreach ($v in $vars) {
    Write-Host "Removing $v..."
    npx vercel env rm $v production --yes 2>&1 | Out-Null
}

# Re-add without trailing newlines using stdin trick
$envMap = @{
    "R2_ACCOUNT_ID" = "abcf16d30a4531b8cf7e138879944247"
    "R2_ACCESS_KEY_ID" = "81e6f1a9a2a8e8378f8eb9944199fcda"
    "R2_SECRET_ACCESS_KEY" = "d8ae595abac30483339a05609fee7a54e6807d9f021bc6372f9cc7e615cd0840"
    "R2_BUCKET_NAME" = "cveeez-files"
    "R2_S3_ENDPOINT" = "https://abcf16d30a4531b8cf7e138879944247.r2.cloudflarestorage.com"
    "NEXT_PUBLIC_R2_PUBLIC_URL" = "https://pub-15d88dee45b64824bb0d2fc95e5e60cb.r2.dev"
}

foreach ($kv in $envMap.GetEnumerator()) {
    Write-Host "Adding $($kv.Key)..."
    # Write value to temp file without BOM and without trailing newline
    $tempFile = [System.IO.Path]::GetTempFileName()
    [System.IO.File]::WriteAllText($tempFile, $kv.Value)
    Get-Content $tempFile -Raw | npx vercel env add $kv.Key production 2>&1 | Out-Null
    Remove-Item $tempFile
}

Write-Host "DONE - All R2 env vars fixed"
