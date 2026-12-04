$ErrorActionPreference = 'Stop'
$update = $env:SHIRO_UPDATE_INSTALL
$incoming = $env:SHIRO_UPDATE_INCOMING
$previous = $env:SHIRO_UPDATE_PREVIOUS
$program = $env:SHIRO_UPDATE_EXE
$nonce = $env:SHIRO_UPDATE_NONCE
$profileDir = $env:SHIRO_UPDATE_PROFILE
$report = $null
$backup = $null
$committed = $false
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
    if ($nonce -notmatch '^[0-9a-f]{32}
    if ($old -and -not $old.WaitForExit(60000)) { throw 'ShiroTerm did not exit' }
    Write-Output 'Previous application exited.'
    New-Item -ItemType Directory -Path $backup | Out-Null
    $files = Get-ChildItem -LiteralPath $profileDir | Where-Object {
        $_.Name -match '^(profiles-|secrets-|known-hosts-|server-|sync-baseline-|sync-unlocks-)' -or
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
    Write-Output ('Update failed: ' + $_.Exception.Message)
    try {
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
    if ($report) {
        [IO.File]::WriteAllText($report, $(if ($originalMoved) { 'rolled-back' } else { 'failed' }))
    }
    if ($committed -and ($originalMoved -or -not (Get-Process -Id $oldId -ErrorAction SilentlyContinue))) {
        $null = Start-UpdatedApp
    }
    } catch {
        Write-Output ('Recovery failed: ' + $_.Exception.Message)
        if ($report) { [IO.File]::WriteAllText($report, 'rollback-failed') }
    }
    exit 1
}
) { throw 'Invalid update nonce' }
    $state = $env:SHIRO_UPDATE_STATE
    $report = Join-Path $state "$nonce.result"
    $ack = Join-Path $state "$nonce.ready"
    $started = Join-Path $state "$nonce.started"
    $commit = Join-Path $state "$nonce.commit"
    $backup = Join-Path $state "$nonce.profile-backup"
    $oldId = [int]$env:SHIRO_UPDATE_PID
    foreach ($directory in @($update, $incoming, $profileDir, $state)) {
        if (-not (Test-Path -LiteralPath $directory -PathType Container)) { throw 'Required update directory is missing' }
    }
    if ($program -ne 'ShiroTerm.exe' -or -not (Test-Path -LiteralPath (Join-Path $incoming $program) -PathType Leaf)) {
        throw 'Missing staged application executable'
    }
    if (Test-Path -LiteralPath $previous) { throw 'Previous application backup already exists' }
    [IO.File]::WriteAllText($started, $nonce)
    Write-Output 'Update helper ready; waiting for application approval.'
    $deadline = (Get-Date).AddSeconds(30)
    while ((Get-Date) -lt $deadline) {
        if ((Test-Path -LiteralPath $commit) -and (Get-Content -LiteralPath $commit -Raw) -eq $nonce) {
            $committed = $true
            break
        }
        Start-Sleep -Milliseconds 100
    }
    if (-not $committed) { throw 'Update was not committed by the running application' }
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
