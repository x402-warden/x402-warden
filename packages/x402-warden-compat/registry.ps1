$ErrorActionPreference = 'Stop'
$env:HTTP_PROXY = ''
$env:HTTPS_PROXY = ''
$env:ALL_PROXY = ''
Set-Location -LiteralPath $PSScriptRoot
$evidence = [ordered]@{
    checkedAt = [DateTime]::UtcNow.ToString('o')
    registry = 'https://registry.npmjs.org'
    packages = [ordered]@{}
}
foreach ($name in @('core', 'fetch', 'axios', 'evm')) {
    $output = & npm.cmd view "@x402/$name" versions --json --registry=https://registry.npmjs.org --prefer-online --offline=false --fetch-retries=0 --fetch-timeout=15000 --cache=./.npm-cache
    if ($LASTEXITCODE -ne 0) { throw "npm view failed for @x402/$name" }
    $versions = ($output -join "`n") | ConvertFrom-Json
    $candidates = @($versions | Where-Object { $_ -match '^2\.31\.\d+$' } | Sort-Object { [int]($_.Split('.')[2]) })
    if ($candidates.Count -eq 0) { throw "No 2.31.x published for @x402/$name" }
    $evidence.packages["@x402/$name"] = [ordered]@{ versions = @($versions | ForEach-Object { [string]$_ }); latest231 = [string]$candidates[-1] }
    Write-Output "@x402/$name latest 2.31.x: $($candidates[-1])"
}
New-Item -ItemType Directory -Path ./results -Force | Out-Null
$json = $evidence | ConvertTo-Json -Depth 8
[System.IO.File]::WriteAllText((Join-Path $PSScriptRoot 'results/registry.json'), $json + "`n", [System.Text.UTF8Encoding]::new($false))
