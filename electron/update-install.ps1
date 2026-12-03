$ErrorActionPreference = 'Stop'
$update = $env:SHIRO_UPDATE_INSTALL
$incoming = $env:SHIRO_UPDATE_INCOMING
$previous = $env:SHIRO_UPDATE_PREVIOUS
$program = $env:SHIRO_UPDATE_EXE
$nonce = $env:SHIRO_UPDATE_NONCE
$ack = Join-Path $env:SHIRO_UPDATE_STATE "$nonce.ready"
$report = Join-Path $env:SHIRO_UPDATE_STATE "$nonce.result"
$oldId = [int]$env:SHIRO_UPDATE_PID
$profileDir = $env:SHIRO_UPDATE_PROFILE
$backup = Join-Path $env:SHIRO_UPDATE_STATE "$nonce.profile-backup"
$replacement = $null
$originalMoved = $false
$replacementMoved = $false
function Start-UpdatedApp($arguments = @()) {
    if ($env:SHIROTERM_TEST_USER_DATA -and $env:SHIROTERM_TEST_USER_DATA -eq $profileDir) {
        $arguments += '--shiro-smoke'
    }
    $startup = New-Object System.Diagnostics.ProcessStartInfo
    $startup.FileName = Join-Path $update $program
    $startup.WorkingDirectory = $update
    $startup.Arguments = $arguments -join ' '
    $startup.UseShellExecute = $false
    $startup.CreateNoWindow = $true
    return [System.Diagnostics.Process]::Start($startup)
}
function Move-UpdateDirectory($from, $to) {
    if (Test-Path -LiteralPath $to) { throw 'The target update directory already exists' }
    for ($i = 0; $i -lt 40; $i++) {
        try {
            Move-Item -LiteralPath $from -Destination $to
            return
        } catch {
            if ($i -eq 39) { throw }
            Start-Sleep -Milliseconds 250
        }
    }
}

try {
    $old = Get-Process -Id $oldId -ErrorAction SilentlyContinue
    if ($old -and -not $old.WaitForExit(60000)) { throw 'ShiroTerm did not exit' }
    Write-Output 'Previous application exited.'
    New-Item -ItemType Directory -Path $backup | Out-Null
    $files = Get-ChildItem -LiteralPath $profileDir | Where-Object {
        $_.Name -match '^(profiles-|secrets-|known-hosts-|server-|sync-baseline-)' -or
        $_.Name -in @('Local Storage','Preferences','Secure Preferences','connection-settings.json','connection-settings.json.backup')
    }
    foreach ($item in $files) { Copy-Item -LiteralPath $item.FullName -Destination $backup -Recurse }
    foreach ($item in (Get-ChildItem -LiteralPath $update -File)) {
        if ($item.Name -match '^unins[0-9]{3}\.(exe|dat|msg)$') {
            $destination = Join-Path $incoming $item.Name
            if (Test-Path -LiteralPath $destination) { throw 'Unexpected installer metadata in the update archive' }
            Copy-Item -LiteralPath $item.FullName -Destination $destination
        }
    }
    Write-Output 'Profile backup created.'
    Move-UpdateDirectory $update $previous
    $originalMoved = $true
    Move-UpdateDirectory $incoming $update
    $replacementMoved = $true
    Write-Output 'Staged application moved into place.'
    $replacement = Start-UpdatedApp @('--shiro-update-health', $nonce)
    $deadline = (Get-Date).AddSeconds(75)
    while ((Get-Date) -lt $deadline) {
        if ((Test-Path -LiteralPath $ack) -and (Get-Content -LiteralPath $ack -Raw) -eq $nonce) {
            [IO.File]::WriteAllText($report, 'installed')
            exit 0
        }
        if ($replacement.HasExited) { break }
        Start-Sleep -Milliseconds 350
    }
    throw 'Updated ShiroTerm did not become ready'
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    if ($replacement -and -not $replacement.HasExited) {
        Stop-Process -InputObject $replacement
        if (-not $replacement.WaitForExit(15000)) { throw 'Updated process did not stop' }
    }
    if ($replacementMoved) { Move-UpdateDirectory $update $incoming }
    if ($originalMoved) { Move-UpdateDirectory $previous $update }
    if ($replacementMoved) {
        foreach ($item in (Get-ChildItem -LiteralPath $backup)) {
            Copy-Item -LiteralPath $item.FullName -Destination $profileDir -Recurse -Force
        }
    }
    [IO.File]::WriteAllText($report, 'rolled-back')
    if ($originalMoved) {
        $null = Start-UpdatedApp
    }
    exit 1
}
