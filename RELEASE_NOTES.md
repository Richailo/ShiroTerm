ShiroTerm 0.5.0 - Post-quantum SSH and SFTP

- Prefer hybrid ML-KEM-768 + X25519 automatically. Older servers can still connect using classic exchange.
- Inspect negotiated key exchange and server identity algorithms in the session bar. Require hybrid exchange and ML-DSA host keys independently in Advanced, including on jump hosts.
- Generate, import, export and sync hybrid ML-DSA-44 + Ed25519 keys in Keychain. Standalone ML-KEM (512, 768, 1024) and ML-DSA (44, 65, 87) use experimental SSH drafts.
- Update all synced clients before adding new key types. Verify any changed host fingerprint independently and test a second login before retiring existing credentials.

ShiroTerm 0.4.13 - Vaultwarden sign-in and Keychain

- Connect from Keychain with ShiroTerm Sync Server 0.3.5 or later. The server receives the master password at sign-in and can read the unlocked vault.
- Use the separate Personal sync switch to opt in to encrypted login sync. Changing the server or account clears the typed password, one-time code and sync choice.
- Paste grouped authenticator codes. Refresh and console actions no longer show an incorrect sign-in progress label.
- Navigate the redesigned tabs and responsive form with a keyboard or mouse.

ShiroTerm 0.4.12 - Desktop Vaultwarden form

- Center the sign-in form, separate the sync option and group the status and connection controls. Keep the form scrollable on compact windows.

ShiroTerm 0.4.11 - Optional Vaultwarden login sync

- Save the Vaultwarden address, email and master password after successful sign-in with Personal unlocked and automatic sync enabled.
- Reuse the saved login only for its original server and email. Enter a fresh authenticator code when required.
- Forget the saved login across synced devices independently of locking the Vaultwarden session.

ShiroTerm 0.4.10 - Responsive desktop layout

- Dock Themes and Snippets beside the workspace. Keep the host editor open with its draft intact when the host list needs to make room.
- Space the Vaultwarden settings, login form and entries consistently. Allow scrolling on short windows and wrap actions on narrow panels.
- Align serial fields, host controls and sidebar menus in compact layouts.

ShiroTerm 0.4.9 - Profile save retries and SSH detection

- Check the current vault and record before saving a local password from the host editor, authentication prompt or Keychain.
- Keep the previous local password, snippet and detected system in memory when writing the file fails.
- Clear automatic detection when the destination or SSH gateway changes. Ignore late results from the previous route and preserve the manual icon.

ShiroTerm 0.4.8 - Profile sync and password retries

- Merge independent display edits and live host detection during background sync. Keep real conflicts visible and respect deletions when only detection changed.
- Retry synchronization if a profile changes while the server is being queried.
- Keep host and Keychain editors open after a password write fails. Refresh the list and distinguish the saved profile from the unsaved password.

ShiroTerm 0.4.7 - Profile saves and Vaultwarden login

- Reopen the current host after closing its editor. Preserve automatic detection and merge independent edits while protecting connection identities and concurrent password changes.
- Log in from Keychain → Vaultwarden with an approved HTTPS address, email, master password and optional TOTP. Requires trusted Sync Server 0.3.5 for desktop login. The web console remains available.

ShiroTerm 0.4.6 — Optional Vaultwarden manager

- A dedicated Keychain → Vaultwarden tab, disabled by default per device and Sync account.
- Browse and search logins, create personal logins, rename or update passwords, move personal logins to trash, and lock the server-side session.
- Link a login to Keychain for SSH/SFTP without copying its password into the synchronized profile. Protected items cannot be automatically retrieved. Organization items are read-only.
- Opt-out is local and blocks desktop Vaultwarden calls. Account changes invalidate pending responses. Requires Sync Server 0.3.4. Unlock still occurs through the trusted server console; the server can decrypt the unlocked vault, distinct from profile E2EE.

ShiroTerm 0.4.5 — WinBox 4.5 AutoFill improvements

- Recognize the Remember Password checkbox as well as Keep Password.
- Shorten login-form detection and avoid a redundant publisher check. Revalidate the publisher before transferring a password.
- Report specific non-secret refusal reasons rather than a generic submission error.
- Refuse ambiguous password fields, saved-list unlock prompts, mismatched router identities or enabled password remembering. Preserve existing WinBox saved entries; never read their passwords.
- Five AutoFill tests and Windows helper build pass. Compatibility with the actual WinBox accessibility provider still needs interactive verification.
- Sync protocol 5 and server 0.3.3 are unchanged.

ShiroTerm 0.4.4 — Encrypted credentials and experimental Secure AutoFill

- Synchronize saved SSH/SFTP passwords and shared Keychain credentials end-to-end using Sync Server protocol 5, with explicit opt-in, revision checks and connection identity binding.
- Promote a previously saved local password to encrypted sync without retyping it; existing local-only passwords are not silently uploaded.
- Newly imported or generated SSH keys offer vault synchronization by default; local key files remain device-local, and key passphrase sync requires explicit consent.
- Windows Secure AutoFill is an opt-in experimental integration. A verified MikroTik process must expose one unambiguous masked login form, the expected router and username, and an unchecked Keep Password control. No password in process arguments, environment or clipboard; unsupported forms fall back to manual sign-in.
- Real HTTPS integration tests verify independently paired clients and actual SSH password and private-key authentication.
- Upgrade the server first, then all clients. Existing named-vault local-only passwords from the former shared local storage are not automatically copied; re-enter them explicitly if needed.

ShiroTerm 0.4.3 — Windows updater reliability

- Fix Windows PowerShell silently exiting before running the update script when started with DETACHED_PROCESS.
- Start the installer in an independent hidden process and require a readiness acknowledgement before closing ShiroTerm.
- Preserve update diagnostics and report startup failures, successful installation and rollback.
- Test installation and rollback after the launcher process actually exits, including paths with spaces.
- Existing affected Windows installations may need a one-time manual installation of this release into their existing installation directory. The profile remains outside the installation directory.

ShiroTerm 0.4.2 — WinBox discovery and encrypted password synchronization

- Detect official MikroTik WinBox 3/4 on Windows from shortcuts, App Paths, PATH and common portable locations.
- Use the MikroTik RouterOS icon for WinBox hosts.
- Save WinBox host passwords in the OS-protected local store and synchronize them end-to-end through unlocked profile vaults.
- Password synchronization requires Sync Server 0.3.2 (protocol 4); older clients cannot overwrite password-bearing snapshots.
- Conflicting password edits require an explicit choice. Passwords are never passed to WinBox in process arguments; use the explicit copy action or WinBox's own Keep Password setting.
- Clipboard contents can remain in operating-system clipboard history even after automatic clipboard clearing.

ShiroTerm 0.4.1 – Automatic encrypted vault synchronization

- Automatic two-way synchronization after unlocking each vault. No manual upload/download required.
- Committed changes trigger a debounced sync; remote revision metadata is checked approximately every two seconds.
- Other unlocked vaults synchronize independently. Optional remembered unlock uses OS-protected storage only.
- Revision checks and three-way merge preserve concurrent independent edits; conflicting changes require an explicit choice.
- Offline changes are retained; stale editor saves are rejected.
- Application-themed confirmations and warnings replace system message boxes, with safe cancellation. Update alerts stay in the application.
- Sync Server 0.3.1 adds web-based encrypted revision history and restore.
- Local passwords, hardware ports and executable paths remain device-local; SSH key and passphrase sync remain opt-in.

ShiroTerm 0.4.0 adds native Serial Console and external MikroTik WinBox integration.

- Use discovered serial ports, model-specific presets, custom framing, BREAK,
  opt-in recording and clipboard paste pacing.
- Link SSH, Serial and WinBox profiles for one device and open configured WebFig pages.
- Start the official WinBox application with supported positional arguments.
  Complete password entry in WinBox.
- Synchronize connection settings and preset edits with Sync Server 0.3.0.
  Select the COM/TTY and WinBox executable locally on each device.
- Release build targets include a per-user Windows setup, Debian package and
  macOS disk image as well as signed portable archives.
- The Windows release workflow requires timestamped Authenticode signatures
  for app binaries, setup and uninstall before publishing the Windows assets.

ShiroTerm 0.3.0 added SSH Keys to Keychain, encrypted synchronization and signed portable updates.

- Generate or import SSH keys, assign them to hosts, and copy or export public keys.
- Synchronize selected keys through the private profile vault. Passphrase sync is opt-in.
- Open Check for Updates from the application menu to review a verified release.

ShiroTerm 0.2.2 fixed clipboard pasting in the terminal on Windows and Linux.

- Removes the 1 MB clipboard read limit.
- Sends large pastes in ordered chunks, waiting for SSH or Telnet to accept each
  chunk. Preserves Unicode, line endings and subsequent keyboard input.
- Uses the same paste handling for the context menu, Ctrl+Shift+V and native paste.
- Displays readable clipboard or connection errors without internal IPC details.
- Retains confirmation before pasting multiple lines.

- Works locally without an account or a synchronization server.
- Optional ShiroTerm Server: sign in once in your browser; the OS-protected
  device session reconnects automatically on startup and retries after outages.
- Linux passwords and remembered sessions require an unlocked system keyring.
- Download and extract the archive for your system, then run ShiroTerm.exe
  (Windows) or ./ShiroTerm (Linux). Keep the whole extracted folder together.
- Linux RDP requires Remmina and its RDP plugin.
- See README.md for requirements, sync configuration and current limitations.

Verify downloads against SHA256SUMS.txt. This release includes portable x64
packages; source builds can also target arm64.
