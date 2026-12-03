# Windows release signing

The Windows release job signs ShiroTerm, its serial helper, the setup and the
uninstaller with Authenticode and an RFC 3161 timestamp. The ZIP is rebuilt
after signing its contents. GitHub Release checksums and ShiroTerm's Ed25519
update metadata are generated from the finished assets.

An Authenticode signature identifies the publisher. SmartScreen also evaluates
the app's reputation, so a newly signed download may still prompt users.
Microsoft Store distribution of a Store-signed package avoids the SmartScreen
download warning for that distribution path. [Microsoft SmartScreen guidance](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation)

## GitHub Actions

Configure a public-trust certificate profile for the publisher in Azure
Artifact Signing. Grant the GitHub identity the **Artifact Signing Certificate
Profile Signer** role for that profile. Use the GitHub OIDC subject
`repo:Richailo/ShiroTerm:environment:windows-signing` in the Entra federated
credential. Restrict the `windows-signing` GitHub environment to the release tags
that are permitted to use this signing identity. [Azure signing integration](https://learn.microsoft.com/azure/artifact-signing/how-to-signing-integrations) · [GitHub OIDC for Azure](https://docs.github.com/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-azure)

Set these variables in the `windows-signing` environment.

| Variable | Value |
| --- | --- |
| `SHIROTERM_WINDOWS_SIGNING_PUBLISHER` | Exact certificate publisher name shown by Windows |
| `SHIROTERM_ARTIFACT_SIGNING_ENDPOINT` | Regional `https://<region>.codesigning.azure.net/` endpoint for the account |
| `SHIROTERM_ARTIFACT_SIGNING_ACCOUNT` | Artifact Signing account name |
| `SHIROTERM_ARTIFACT_SIGNING_PROFILE` | Public-trust certificate profile name |
| `SHIROTERM_SIGNING_CLIENT_ID` | Application ID of the federated Azure identity |
| `SHIROTERM_SIGNING_TENANT_ID` | Microsoft Entra tenant ID |
| `SHIROTERM_SIGNING_SUBSCRIPTION_ID` | Azure subscription ID |

The tag workflow starts signing after the build and test matrix passes. It
checks Authenticode on the unpacked binaries and on the installed application
before the Windows assets become eligible for GitHub Release. Existing valid,
timestamped signatures on third-party files are preserved. The signing key
stays in Azure.

## Local signing with an existing trusted certificate

With SignTool from the Windows SDK installed, set
`SHIROTERM_WINDOWS_SIGNING_THUMBPRINT` to the thumbprint of the signing
certificate in the current user's Personal store and set
`SHIROTERM_WINDOWS_SIGNING_PUBLISHER` to its publisher name. The certificate
provider or connected signing device must be available to SignTool.

```powershell
npm run build
npm run package
& ./tools/windows-signing.ps1 -Mode SignPackage -Path release/ShiroTerm-win32-x64
& ./tools/windows-signing.ps1 -Mode VerifyPackage -Path release/ShiroTerm-win32-x64
npm run installer
npm run archive
```

Inno Setup uses the same signing provider for its own executables. To inspect
the resulting publisher, open the executable's **Digital Signatures** properties
in Windows or use `Get-AuthenticodeSignature` in PowerShell.
