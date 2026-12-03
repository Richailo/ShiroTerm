# macOS release signing

Release tags require a Developer ID Application certificate from the Apple Developer Program and notarization of both the app and its DMG. CI builds on branches and pull requests do not receive release credentials.

Configure the following repository Actions variables and secrets. Keep private keys out of Git and do not send them in chat or issue comments. Restrict changes to release tags and these credentials to trusted maintainers.

| Type | Name | Value |
| --- | --- | --- |
| Variable | `SHIROTERM_MAC_SIGN_IDENTITY` | Exact Developer ID Application identity |
| Secret | `SHIROTERM_MAC_CERTIFICATE_BASE64` | Base64-encoded password-protected PKCS#12 certificate and private key |
| Secret | `SHIROTERM_MAC_CERTIFICATE_PASSWORD` | PKCS#12 password |
| Variable | `SHIROTERM_MAC_NOTARY_KEY_ID` | App Store Connect team API key ID |
| Variable | `SHIROTERM_MAC_NOTARY_ISSUER` | App Store Connect issuer ID |
| Secret | `SHIROTERM_MAC_NOTARY_KEY_BASE64` | Base64-encoded App Store Connect team API private key (.p8) |

Use a team API key authorized for notarization and the minimum necessary permissions. The signing keychain and temporary API key are on the ephemeral runner, not in release artifacts. Apple must accept the app submission before the portable archive is made. The signed DMG is separately submitted and stapled before upload. The workflow checks both signatures and Gatekeeper assessment.

The release job also requires the existing Ed25519 public key variable `SHIROTERM_UPDATE_PUBLIC_KEY` and corresponding private key secret `SHIROTERM_RELEASE_SIGNING_KEY`. Do not replace an existing trusted update key without a migration plan.

References: [Developer ID](https://developer.apple.com/developer-id/), [Notarizing macOS software](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).
