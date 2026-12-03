$ErrorActionPreference = 'Stop'
if (!$env:GITHUB_ACTIONS -or !$env:RUNNER_TEMP -or !$env:GITHUB_ENV) {
    throw 'This script provisions Inno Setup on a GitHub Actions runner.'
}

$version = '6.7.4'
$installer = Join-Path $env:RUNNER_TEMP "innosetup-$version.exe"
$directory = Join-Path $env:RUNNER_TEMP "shiroterm-inno-$version"
$source = 'https://github.com/jrsoftware/issrc/releases/download/is-6_7_4/innosetup-6.7.4.exe'
Invoke-WebRequest -Uri $source -OutFile $installer
$signature = Get-AuthenticodeSignature -LiteralPath $installer
if ($signature.Status -ne 'Valid' -or
    $signature.SignerCertificate.GetNameInfo(
        [System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false) -cne 'Pyrsys B.V.') {
    throw 'The downloaded Inno Setup installer has no valid signature from Pyrsys B.V.'
}

$arguments = @('/SP-', '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', ('/DIR="' + $directory + '"'))
$process = Start-Process -FilePath $installer -ArgumentList $arguments -WindowStyle Hidden -Wait -PassThru
if ($process.ExitCode -ne 0) { throw "Inno Setup installation failed with exit code $($process.ExitCode)." }
$compiler = Join-Path $directory 'ISCC.exe'
if (!(Test-Path -LiteralPath $compiler -PathType Leaf)) { throw 'Inno Setup compiler is missing.' }
"SHIROTERM_ISCC=$compiler" >> $env:GITHUB_ENV
