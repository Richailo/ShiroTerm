[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidateSet('SignFile', 'VerifyFile', 'SignPackage', 'VerifyPackage')]
    [string]$Mode,
    [Parameter(Mandatory)]
    [string]$Path
)

$ErrorActionPreference = 'Stop'
$publisher = [string]$env:SHIROTERM_WINDOWS_SIGNING_PUBLISHER
if ([string]::IsNullOrWhiteSpace($publisher)) {
    throw 'Set SHIROTERM_WINDOWS_SIGNING_PUBLISHER to the verified certificate publisher name.'
}

function Get-SignTool {
    if ($env:SHIROTERM_SIGNTOOL_PATH) {
        return (Get-Item -LiteralPath $env:SHIROTERM_SIGNTOOL_PATH).FullName
    }

    $programFiles = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
    $sdk = Join-Path $programFiles 'Windows Kits\10\bin'
    $versions = Get-ChildItem -LiteralPath $sdk -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } |
        Sort-Object { [version]$_.Name } -Descending
    foreach ($version in $versions) {
        $candidate = Join-Path $version.FullName 'x64\signtool.exe'
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
    }
    throw 'Install SignTool from the Windows SDK or set SHIROTERM_SIGNTOOL_PATH.'
}

function Test-TimestampedSignature($signature) {
    return ($signature.Status -eq 'Valid' -and $null -ne $signature.TimeStamperCertificate)
}

function Assert-Signature([string]$file, [bool]$requirePublisher = $true) {
    $signature = Get-AuthenticodeSignature -LiteralPath $file
    if (!(Test-TimestampedSignature $signature)) {
        throw "Expected a trusted, timestamped Authenticode signature on '$file' (status $($signature.Status))."
    }
    if ($requirePublisher) {
        $name = $signature.SignerCertificate.GetNameInfo(
            [System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
        if ($name -cne $publisher) {
            throw "Unexpected Authenticode publisher '$name' on '$file'."
        }
    }
}

function Get-SignerArguments {
    $thumbprint = $env:SHIROTERM_WINDOWS_SIGNING_THUMBPRINT
    $dlib = $env:SHIROTERM_ARTIFACT_SIGNING_DLIB
    $metadata = $env:SHIROTERM_ARTIFACT_SIGNING_METADATA
    if ($thumbprint -and ($dlib -or $metadata)) {
        throw 'Specify a single Windows signing provider.'
    }
    if ($dlib -or $metadata) {
        if (!$dlib -or !$metadata) { throw 'Both Artifact Signing configuration paths are required.' }
        return @('/dlib', (Get-Item -LiteralPath $dlib).FullName,
            '/dmdf', (Get-Item -LiteralPath $metadata).FullName)
    }
    if ($thumbprint -notmatch '^[A-Fa-f0-9]{40}$') {
        throw 'Configure Azure Artifact Signing or a trusted code-signing certificate thumbprint.'
    }
    return @('/s', 'My', '/sha1', $thumbprint)
}

function Set-FileSignature([string]$file) {
    $selector = @(Get-SignerArguments)
    $signTool = Get-SignTool
    $timestamp = if ($env:SHIROTERM_ARTIFACT_SIGNING_DLIB) {
        'http://timestamp.acs.microsoft.com'
    } else {
        'http://timestamp.digicert.com'
    }
    & $signTool sign /fd SHA256 /tr $timestamp /td SHA256 @selector $file
    if ($LASTEXITCODE -ne 0) { throw "SignTool failed for '$file' with exit code $LASTEXITCODE." }
    Assert-Signature $file
}

$target = Get-Item -LiteralPath $Path
if ($Mode -in @('SignFile', 'VerifyFile')) {
    if ($target.PSIsContainer) { throw 'Select an executable file for this mode.' }
    # Inno Setup invokes its signer on temporary PE files as well as .exe files.
    $stream = [System.IO.File]::OpenRead($target.FullName)
    try {
        if ($stream.ReadByte() -ne 0x4D -or $stream.ReadByte() -ne 0x5A) {
            throw 'The target is not a Windows executable.'
        }
    } finally {
        $stream.Dispose()
    }
    if ($Mode -eq 'SignFile') { Set-FileSignature $target.FullName }
    else { Assert-Signature $target.FullName }
    return
}

if (!$target.PSIsContainer) { throw 'Select the unpacked ShiroTerm application directory.' }
$app = (Get-Item -LiteralPath (Join-Path $target.FullName 'ShiroTerm.exe')).FullName
$serial = (Get-Item -LiteralPath (Join-Path $target.FullName 'resources\shiroterm-serial.exe')).FullName
$owned = @($app, $serial)
foreach ($file in (Get-ChildItem -LiteralPath $target.FullName -Recurse -File |
    Where-Object { $_.Extension -in @('.dll', '.exe', '.node') })) {
    if ($Mode -eq 'VerifyPackage') {
        Assert-Signature $file.FullName ($owned -contains $file.FullName)
    } elseif ($owned -contains $file.FullName) {
        Set-FileSignature $file.FullName
    } else {
        $existing = Get-AuthenticodeSignature -LiteralPath $file.FullName
        if (Test-TimestampedSignature $existing) { continue }
        if ($existing.Status -notin @('NotSigned', 'Valid')) {
            throw "Unexpected pre-existing signature on '$($file.FullName)' (status $($existing.Status))."
        }
        Set-FileSignature $file.FullName
    }
}
