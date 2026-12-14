ShiroTerm Sync Server 0.3.5 - Vaultwarden login from Desktop

- Allow authenticated Desktop 0.4.7 clients to unlock Vaultwarden through the configured HTTPS origin or an additional administrator-approved origin. Profile sync remains on protocol 5.
- Prefill the Vaultwarden address in the web console, preserve edits during refresh and display login feedback next to the form on desktop and mobile.

ShiroTerm Sync Server 0.3.4 — Optional Vaultwarden management

- Advertise management capability 1, support metadata-only personal login edits and soft deletion with revision checks.
- Refuse retrieval of master-password-reprompt items and verify the linked username when supplied.
- Keep the existing browser unlock and CLI account isolation. The optional switch is a desktop preference, not a server-side authorization boundary.
- Profile sync protocol 5 is unchanged.

ShiroTerm Sync Server 0.3.3 — Protocol 5 credential synchronization

- Support password-compatible encrypted snapshots for SSH/SFTP and Keychain credentials in addition to WinBox and managed SSH keys.
- Reject legacy overwrites and historical downgrades that could remove encrypted password records.
- Include the native updater directory permission fix. Existing standalone host updater installations must be updated to a protocol-5-compatible worker before installing this version.
- No server-side plaintext password or private-key storage is introduced.

ShiroTerm Sync Server 0.3.2 — Password-compatible encrypted vaults and native updates

- Sync protocol 4 supports end-to-end encrypted WinBox host password records without access to plaintext.
- Prevent older envelope schemas from replacing password-compatible snapshots, including historical restore.
- Publish a signed native Node.js application archive alongside the amd64 and arm64 OCI images.
- Native systemd deployments can use a separate updater service, verified packages, database backups and rollback.
- Automatic update checks are optional; installation requires administrator approval.

ShiroTerm Sync Server 0.3.1 adds a live encrypted vault history in the web console.

- View revisions, timestamps and device labels per owned vault.
- Restore historical ciphertext into a new revision with compare-and-swap and CSRF protection.
- Existing history remains readable; previous versions retain their ciphertext, subject to the configured retention limit.
- Compatible with sync protocol 3 and existing SQLite data. Older encryption schemas cannot overwrite newer schemas.
- Web history does not expose decrypted content.
- Web console confirmation dialogs follow its visual theme instead of browser popups.

ShiroTerm Sync Server 0.3.0 advertises connection profile support and rejects
snapshot downgrades after a vault starts using Serial or WinBox. Existing
snapshots keep their revisions and SQLite tables.

ShiroTerm Sync Server 0.2.0 added downgrade protection for vaults containing
synchronized SSH keys. The server continues to store opaque encrypted snapshots.

The admin console can inspect and queue verified releases when a separate host
updater is installed. The host updater backs up the data before applying an
immutable Docker image and checks the service before restoring public access.
