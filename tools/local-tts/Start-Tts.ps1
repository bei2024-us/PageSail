[CmdletBinding()]
param([switch]$Mock, [switch]$CheckOss, [switch]$Prompt, [ValidateRange(1,65535)][int]$Port = 8765)
$ErrorActionPreference = 'Stop'
$changed = @()
Push-Location $PSScriptRoot
try {
    $python = (Get-Command python -CommandType Application | Select-Object -First 1).Source
    if ($Mock) {
        & $python service.py --mock --port $Port
    } else {
        $names = @('OSS_BUCKET_NAME','OSS_ACCESS_KEY_ID','OSS_ACCESS_KEY_SECRET')
        if (!$CheckOss) { $names = @('DASHSCOPE_API_KEY') + $names }
        foreach ($name in $names) {
            if ([Environment]::GetEnvironmentVariable($name)) { continue }
            if (!$Prompt) { throw "Missing $name. Supply the environment variable or start with -Prompt." }
            if ($name -eq 'OSS_BUCKET_NAME') {
                $value = Read-Host $name
            } else {
                $secure = Read-Host $name -AsSecureString
                try { $value = [Net.NetworkCredential]::new('', $secure).Password }
                finally { $secure.Dispose() }
            }
            if ([string]::IsNullOrWhiteSpace($value)) { throw "Missing $name" }
            [Environment]::SetEnvironmentVariable($name, $value)
            $changed += $name
            $value = $null
        }
        $envDir = Join-Path $env:LOCALAPPDATA 'PageSail\local-tts\venv'
        $runtime = Join-Path $envDir 'Scripts\python.exe'
        if (!(Test-Path -LiteralPath $runtime)) {
            & $python -m venv $envDir
            if ($LASTEXITCODE) { throw 'Failed to create Python environment.' }
        }
        & $runtime -c "import importlib.util as u, importlib.metadata as m, sys; sys.exit(u.find_spec('oss2') is None or m.version('oss2') != '2.19.1')" 2>$null
        if ($LASTEXITCODE) {
            & $runtime -m pip install --disable-pip-version-check 'oss2==2.19.1'
            if ($LASTEXITCODE) { throw 'Failed to install oss2.' }
        }
        if ($CheckOss) { & $runtime service.py --check-oss }
        else { & $runtime service.py --port $Port }
    }
    if ($LASTEXITCODE) { throw "Service exited with code $LASTEXITCODE" }
} finally {
    foreach ($name in $changed) { [Environment]::SetEnvironmentVariable($name, $null) }
    Pop-Location
}
