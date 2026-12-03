# Security

Report security issues privately through the repository owner's GitHub profile
before opening a public issue. Do not attach credentials, private keys, tokens,
profile files or unredacted connection logs.

Passwords, Keychain private keys and remembered device tokens use Electron safeStorage with the
operating system's secret provider. The Linux basic_text fallback is rejected.
Hosts, usernames, file paths, snippets and trusted host fingerprints are local
metadata and are not encrypted as a whole. Protect your OS account and backups.
SSH host keys require approval; changed keys require a fresh decision.
Telnet is unencrypted and should be used only on trusted networks.

Synchronization is optional and uses HTTPS certificate verification. No private
server address or private CA is bundled. A deployment may explicitly supply
SHIROTERM_SYNC_CA pointing to its CA PEM file. Never disable TLS verification.
The independent profile-encryption passphrase is retained only in memory.
Selected SSH keys and opt-in key passphrases are encrypted with the profile
using AES-256-GCM. The server sees a format marker and the encrypted envelope.
Recovery passphrases must be independent from server sign-in credentials.

Private HTTPS certificates can be approved from the desktop's Sync Server page.
Approval verifies the selected certificate against the server and requires a
fingerprint confirmation. Saved trust applies only to the exact HTTPS origin;
it never disables certificate-chain, hostname or validity checks. Public and OS
trust roots remain available. Private keys are rejected by the certificate picker.

Update metadata is signed with Ed25519. The desktop and host updater verify the
signature with a pinned public key and compare each package to its signed SHA-256.
The host updater accepts only a verified version from the fixed release source.
The server console submits requests through a restricted mailbox.

The optional server runs behind HTTPS and stores encrypted profile envelopes,
salted password hashes and hashed session tokens in SQLite. Browser operations
use HttpOnly/Secure/SameSite cookies, origin checks and CSRF tokens. Keep its
data volume, secrets and backups private. Revoke all restored sessions after a
backup restore. Server administrators should operate a single replica per database.

Vaultwarden is an explicit optional trust boundary: the server can access login
secrets while a user has unlocked their vault there. Unlock keys are held only
in memory with a lifetime limit; encrypted CLI caches are separated by account.
Do not enable this integration on an untrusted or shared server operator's host.
