# ShiroTerm

SSH terminal, SFTP file manager and Serial Console with MikroTik WinBox
integration. Built with Electron, React, TypeScript, xterm.js and ssh2.

**[Download the latest release](https://github.com/Richailo/ShiroTerm/releases/latest)**

ShiroTerm works without an account or a synchronization server. Your local hosts,
credentials, snippets and terminal sessions are available immediately.

Choose **Serial** when adding a host to use a local console. Choose **WinBox**
to launch the official MikroTik application. Use **Link to device** in the
host editor to expose related connections together in the host action menu.
Configure device profiles and executable discovery in **Connection settings**.
See [Connections documentation](docs/connections.md) for setup, model defaults,
WinBox capabilities and migration.

## Screenshots

The screenshots below use demonstration hosts, files and terminal output.

**Host workspace**

![ShiroTerm host workspace with saved Linux, Proxmox, TrueNAS and Windows hosts](docs/screenshots/hosts.png)

**SSH terminal and snippets**

![ShiroTerm SSH terminal with colored command output and the snippets sidebar](docs/screenshots/ssh-terminal.png)

**SFTP file manager**

![ShiroTerm SFTP Commander showing local and remote file panes](docs/screenshots/sftp.png)

**Light theme and host settings**

![ShiroTerm Alpine Paper light theme with the host settings panel](docs/screenshots/host-details-light.png)

## Download and run

| System | Package | Start |
| --- | --- | --- |
| Windows 10/11, x64 | `ShiroTerm-*-win32-x64.zip` | Extract everything and run `ShiroTerm.exe` |
| Linux desktop, x64 | `ShiroTerm-*-linux-x64.tar.gz` | Extract everything and run `./ShiroTerm` |

Keep the full extracted directory together. Node.js is bundled; users do not
need to install it. Portable refers to the application bundle: user data stays
in the OS user profile and is not stored beside the executable. These first
public packages are unsigned. Compare downloaded files with `SHA256SUMS.txt`.

Linux builds are tested on Ubuntu 22.04 with Xvfb. A graphical desktop and
Electron's system libraries are required. On Debian/Ubuntu, install missing
libraries with your package manager (`libgtk-3-0`, `libnss3`, `libgbm1`,
`libasound2`, `libsecret-1-0`; newer distributions may use `t64` package names).
Use an unlocked GNOME Keyring or KWallet to save passwords and remember server
sessions. If no secure keyring is available, connections still work with
one-time credentials; ShiroTerm refuses to store secrets using Electron's
`basic_text` fallback. Run as your normal desktop user.

The Linux archive contains a sample `shiroterm.desktop` launcher. If desired,
copy the application to a permanent location, update the launcher's `Exec` and
`Icon` to absolute paths, and put it in `~/.local/share/applications/`.
Linux environments that restrict user namespaces may need an administrator to
configure Electron sandbox support for the installed application location.

## Features

- SSH terminal with host-key confirmation, password or private-key authentication,
  encrypted-key passphrases and keyboard-interactive authentication.
- SFTP with local and remote panes, uploads, downloads, recursive directory
  transfers, drag and drop, rename, folder creation and confirmed deletion.
- Remote editing through an external editor with a confirmed upload and conflict
  detection before saving changed files.
- SSH jump hosts, local TCP port forwarding, keepalive and bounded reconnection.
- Saved hosts, folders, favorites, search, credential keychain and snippets.
- Tabs with drag reordering, keyboard navigation, context menus and retained
  terminal state; six themes with separate workspace and host preferences.
- Host OS/appliance detection, known-host management and a redacted activity log.
- RDP through Windows Remote Desktop or Remmina on Linux. Install Remmina and its
  RDP plugin separately; the external client handles login and certificates.
- Basic interactive Telnet with an explicit warning about unencrypted traffic.
- Optional encrypted profile synchronization and Vaultwarden integration through
  a compatible, separately deployed ShiroTerm Server.

## Optional synchronization: sign in once

Open **Sync Server**, enter your own HTTPS server address and authorize the
device in your browser. The device token is encrypted using your OS account's
secret store. At the next launch, ShiroTerm restores the session automatically
in the background and retries every minute after temporary outages. There is
no need to sign in on every launch. Expired or revoked device authorization
requires a new browser sign-in.

Local hosts are loaded before the server is contacted. An unavailable server
never blocks the application. **No server is preconfigured**. Deploy the included
[ShiroTerm Server container](server/README.md) on your own infrastructure using
Docker Compose with automatic HTTPS. Cloud-only Vaultwarden credentials require
that server to be reachable.

The recovery passphrase is separate from the remembered account login.
Unlock each vault once to start automatic synchronization. By default the
passphrase stays in memory; optionally select **Remember unlock in system secure
storage** on a trusted device. This uses Electron safeStorage and refuses its
Linux plaintext fallback. Signing out clears remembered unlocks.

ShiroTerm checks small revision metadata about every two seconds while open,
wakes after a 250 ms debounce on committed local edits, and rotates through
other unlocked vaults independently. Unchanged snapshots are not downloaded
or uploaded. First synchronization
uses a conservative merge of both copies without inferring deletions.
Subsequent checks use the encrypted common baseline, server revision checks
and three-way reconciliation. Concurrent writes return HTTP 409 and retry
against the new revision. Conflicting edits to the same record or delete-versus-
edit require an explicit choice; unrelated changes are preserved. Temporary
network errors back off and are retried. A damaged local baseline or missing
established server snapshot stops automatic writes until reviewed.
The Server web console lists encrypted vault revisions, device labels and dates.
Restore copies a previous encrypted revision into a new revision using CAS;
older encryption formats must be restored from an unlocked desktop. The server
cannot display plaintext differences. Global theme preferences synchronize through Personal only. Local SSH passwords
and file paths stay on the device; keys explicitly enabled for synchronization
travel inside the encrypted vault snapshot.

HTTPS certificates are verified with public and operating-system trust roots.
For a private or self-signed server, choose **Certyfikat HTTPS** in **Sync Server**,
select its trusted public CA/certificate file (PEM, CRT, CER or DER), check the
SHA-256 fingerprint and approve it. The certificate is saved for that exact server
origin, including its port, and is reused after restart. Hostname and expiration
checks remain enabled. Remove or replace the saved certificate when it changes.
The legacy `SHIROTERM_SYNC_CA` environment option remains supported and adds to
normal trust roots. Private server addresses, certificates, profile data and
credentials are never bundled or published.

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| Ctrl+Tab / Ctrl+Shift+Tab | Next / previous tab |
| Ctrl+1 ... Ctrl+9 | Select a numbered tab |
| Ctrl+W outside text input | Close the active session |
| Ctrl+Shift+V in the terminal | Paste, with multiline confirmation |
| F2 on a selected host | Edit host |
| Shift+F10 on a focused tab | Open tab menu |
| Middle-click on a tab | Close tab |

## Build from source

Use Node.js 24.7 or newer and npm.

Build the serial helper on a runner matching the target platform and
architecture. Windows builds use the .NET Framework C# compiler, Linux uses a
C compiler, and macOS uses the Xcode command-line tools. The desktop archives
include the native helper. `npm run native:build` also builds it for development.

```sh
npm ci
npm run dev
```

```sh
npm run check          # unit/integration tests, TypeScript and production build
npm run test:native    # real Electron + loopback SSH and SFTP fixture
npm run package        # package the already-built app for the current OS
npm run test:packaged  # run the same test against the packaged executable
npm run archive        # create a versioned native ZIP or tar.gz
```

On a Linux build machine, run GUI checks under `xvfb-run -a` when no display is
available. `npm run test:ui` runs additional browser regressions; use a local
Chrome installation or set `SHIROTERM_CHROMIUM` to a Chromium executable.

`npm run package:win` and `npm run package:linux` also rebuild the renderer.
For an arm64 source package, run `node tools/package.cjs linux arm64` on a matching
build environment. Native dependencies should be built on the target OS and
architecture. Public release downloads currently cover x64.

GitHub Actions tests and packages on Windows and Ubuntu. Tagged `v*` builds
publish archives and SHA-256 checksums only after both platforms pass, including
real Electron SSH/SFTP tests of the packaged application.

## Data and compatibility

The existing `ShiroTerm Next` OS user-data directory is retained so upgrades
keep local profiles: `%APPDATA%/ShiroTerm Next` on Windows and
`$XDG_CONFIG_HOME/ShiroTerm Next` (normally `~/.config/ShiroTerm Next`) on Linux.
Windows can import non-secret host/folder metadata from the classic edition.
Legacy encrypted passwords must be re-entered. The classic profile is not changed.
Do not copy a user profile between operating systems expecting OS-encrypted
passwords or device tokens to decrypt there.

This release supports the features listed above. Local shells, serial ports,
embedded RDP, multiple jump-host hops, remote/dynamic port forwarding and saved
workspace restoration are not implemented. SFTP directory deletion is limited
to empty directories. The optional server is included under [server/](server/README.md)
and is deployed separately from the desktop app. See [SECURITY.md](SECURITY.md)
for security and privacy details.

## Contributing

Bug reports and focused pull requests are welcome. Include your OS version,
ShiroTerm version and steps to reproduce. Use local test fixtures and remove
credentials, private keys and connection metadata from attachments.

## License

[MIT](LICENSE). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for dependency
licenses and trademark acknowledgments.
## SSH Keys and signed updates

SSH and SFTP prefer `mlkem768x25519-sha256` (RFC 10042) and
`ssh-mldsa44-ed25519`. Older hosts can still negotiate classic algorithms.
Hover over the session indicator to inspect the negotiated exchange and host
key for the target and gateway. The indicator describes transport security.
User authentication depends on the selected key and any configured password.

Under **Advanced**, require hybrid exchange or an ML-DSA host key independently
for each host, including gateways. Verify a changed host fingerprint through
a trusted channel before accepting it. Upgrade every synced client to 0.5.0
before syncing new keys. Test a new login without password fallback in a
second session before retiring old keys.

Standalone methods are experimental. The SSH formats follow
draft-harrison-sshm-mlkem-04 (512, 768 and 1024) and draft-sfluhrer-ssh-mldsa-08
(44, 65 and 87). Both peers must implement compatible drafts. ML-DSA private
keys use a seed in an OpenSSH container. The hybrid format uses two seeds.

Open **Keychain → SSH Keys** to generate hybrid or standalone ML-DSA, Ed25519, RSA 3072 or ECDSA P-256
keys, or import an OpenSSH, PEM (including PKCS#8), or PuTTY PPK v2/v3
key. Import and generation run in memory. Private materials are stored
using the system credential store. On Linux, unlock a supported OS keyring.

An SSH/SFTP host can use a key from Keychain or an existing local key file.
To migrate a host, import its private key into Keychain and select that key
for the host. ShiroTerm keeps the original file path as a local fallback.
The host can also be assigned in Keychain. Keys created or imported on a
device are local by default. Select **Sync in this vault** to include the
key and its host assignments in the next encrypted profile sync.

Key passphrases are prompted for when connecting. Select **Synchronize key
passphrase** to save and transfer a protected key's passphrase inside the
encrypted vault. This setting defaults to off. Historical snapshots may
retain previously synchronized keys and passphrases until the server's
retention removes them. Removing a Keychain entry does not remove a copy
of its public key already installed on a server.

When a second device is authorized, select the same private vault and
unlock it with the same recovery passphrase. Synchronization starts automatically
unless it was explicitly paused. ShiroTerm merges independent
changes by UUID, including offline edits and deletions. Conflicting edits
require explicit resolution. Use the existing encrypted version history to
recover older data. Device revocation blocks subsequent server access.
Rotate a key or remove its public authorization when a device that already
downloaded the key is compromised.

For remote installation, open an SSH or SFTP session to the destination and
verify the server's host key. Select the session in Keychain and confirm the
account, destination and public fingerprint. This operation targets the
authenticated account's POSIX `~/.ssh/authorized_keys`.

Open **Check for Updates** from the application menu. The updater selects a
matching portable archive for the platform and architecture, shows the
signed changelog and checks SHA-256 after downloading. The launcher
preserves the application path, backs up the user profile and restores the
previous app if the new version fails to start. Settings include Stable,
Beta and Nightly, background checks, notifications, automatic downloads,
installation on close and version skipping. An active connection requires
confirmation before an update restarts the application.

Desktop builds before 0.3.0 require a one-time installation from a trusted
archive. Install into a clean, user-writable directory and launch the new
build as the same OS user to reuse the existing profile and pairing. Keep
the previous installation until the new build and profile are verified.
The built-in updater applies full archives to portable installations and
per-user Windows installations. Upgrade Debian installations with the signed
release's `.deb`.

Windows GitHub releases require Authenticode signatures on the application,
serial helper, installer and uninstaller. See [Windows signing](docs/windows-signing.md)
for the release configuration and local verification commands.

Release owners must pin the Ed25519 public key in the GitHub Actions
`SHIROTERM_UPDATE_PUBLIC_KEY` variable and store its private counterpart
as the protected `SHIROTERM_RELEASE_SIGNING_KEY` secret. The signer rejects
any mismatch. Use tags `v0.3.0`, `v0.4.0-beta.1` or
`v0.4.0-nightly.20261203`, matching the version in the desktop
`package.json` and lockfile. macOS releases also require the Developer ID
signing identity and CI certificate secrets defined in the build workflow.
Upgrade testing should precede signed tag publication.

### Ed25519-only release publishing

A maintainer can bootstrap the release key without an operating-system publisher
certificate. From an authenticated GitHub CLI session in an up-to-date checkout
of this repository, run:

```sh
node tools/configure-update-signing.cjs --publish
````

The helper creates an Ed25519 pair only when neither repository setting exists,
keeps a private backup under the maintainer's home directory, sends the private
key directly to GitHub Actions Secrets, and configures the public key variable.
It refuses to replace or rotate an existing configuration. Protect the backup
with restricted filesystem permissions and an offline encrypted backup; never
commit or share it. A partially configured key pair requires manual recovery.

The workflows also support manual dispatch from main with `ed25519_only=true`
(build.yml) and `ed25519_release=true` (server.yml). Both publish verified signed
manifests, reject signing-key mismatch, and refuse to replace a published release.
The ordinary tagged desktop workflow still requires trusted OS publisher signing.
Ed25519-only Windows/macOS downloads may show OS trust warnings. Existing builds
without a pinned key need a one-time manual installation of a new trusted build.
Portable Windows/Linux updates can then verify the signed manifest and archive;
macOS also retains bundle code-signature verification, and Debian installations
continue to use manual .deb upgrades. Server host updaters need the same public
key installed in their root-owned configuration. Never trust a key simply because
it was downloaded alongside an unverified update.


### MikroTik WinBox passwords

ShiroTerm 0.4.2 can save a per-host WinBox password with explicit opt-in and
synchronize it through an unlocked vault using Sync Server 0.3.2 or newer
(protocol 4). Local records are encrypted by the OS credential store and server
snapshots are encrypted end-to-end. Upgrade the server first, then all clients.
Older clients cannot replace password-compatible snapshots. The external WinBox
launcher does not put passwords in process arguments. Use the explicit Copy
saved password action or WinBox's own Keep Password option for automatic sign-in.
Copied passwords may remain in clipboard history.

### Encrypted SSH credentials (protocol 5)

Upgrade Sync Server to 0.3.3, then desktop clients to 0.4.4. Saving an SSH or
SFTP password or Keychain password offers explicit vault synchronization. Use
Sync existing saved password to promote a local password without retyping it.
Existing local-only passwords are not silently transferred. Local passwords in
named vaults are isolated; older shared-file passwords may need to be re-entered.
SSH keys imported or generated in the Keychain can be synchronized, including
an explicitly opted-in key passphrase; choosing a local key file does not upload
that file. All connected devices must unlock the same vault with its recovery
passphrase. Historical password-compatible snapshots retain encrypted secrets
until the configured retention limit; deleting a password is not secure erasure
of historical revisions.

Windows Secure AutoFill is experimental and off by default. Enable it under
Connections > WinBox. It requires a verified MikroTik executable and an accessible,
masked login form with the exact address and username, Connect and Keep Password
unchecked. It never simulates global typing or uses the clipboard or password
arguments. If the form cannot be verified it refuses to submit. This does not
protect against malware already running as the same user or a compromised WinBox.

### Optional Vaultwarden manager

Open **Keychain → Vaultwarden** and explicitly enable the integration. The
preference is local to this desktop and the current Sync Server/account; it
is off for new installations. With Sync Server 0.3.5 or later, enter your
approved HTTPS Vaultwarden address, email, master password and optional TOTP
in Keychain. The trusted Sync Server receives the credentials over HTTPS.
Starting with Desktop 0.4.11, unlock **Personal**, enable automatic sync and select
**Sync address, email and master password in Personal (E2EE)** before connecting.
The desktop saves one login after successful authentication. The login is encrypted
with the Personal passphrase and bound to the Sync Server URL and account.
Use the same URL and version 0.4.11 or later on all devices. Enable the integration
separately on each device. A saved login requires an explicit connection and any
fresh 2FA code. **Forget saved login** removes it on the next sync. Older encrypted
revisions may still contain it. **Lock** ends the server session and keeps the login.
Anyone who can unlock Personal can use the saved login.
You can also unlock in its web console and refresh. Search, create, rename, update passwords and move
personal login items to trash. Organization and master-password-reprompt
items are read-only; protected items cannot be used for automatic password
retrieval. Link a login to Keychain to use it for SSH/SFTP without copying its
password into the ShiroTerm profile. Existing links remain when disabled.
Disabling the integration stops desktop access but does not lock other devices;
use **Lock** to lock the server's account-wide Vaultwarden session. This uses the
existing server-side Bitwarden CLI: the trusted Sync Server can decrypt the
unlocked Vaultwarden data. It is separate from ShiroTerm profile E2EE. Server
management capability 1 is required. Deletion is a soft delete; revision checks
reduce stale edits/deletes but cannot eliminate concurrent external CLI changes.
