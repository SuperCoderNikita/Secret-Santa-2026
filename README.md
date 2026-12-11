# Family Secret Santa

## To regenerate picks run the following command in PowerShell in the root directory OR delete data.json and re-deploy:

$adminKey = Read-Host "Enter your admin key"

$body = @{
    key = $adminKey
} | ConvertTo-Json

Invoke-RestMethod `
    -Uri "https://secret-santa-2026-3n8k.onrender.com/api/reset" `
    -Method Post `
    -ContentType "application/json" `
    -Body $body