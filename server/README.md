# ShiroTerm Server

A self-hosted synchronization server for the ShiroTerm desktop app. Includes a
browser console, device authorization, remembered sessions, encrypted profile
backups, version history, private vaults and optional Vaultwarden integration.
The application runs as a non-root Linux container on amd64 and arm64.

<details>
<summary>Preview the browser console (demonstration accounts)</summary>

![ShiroTerm Server console showing device authorization, backups and account management](../docs/screenshots/server-console.png)

</details>

## Deploy with Docker Compose

Requirements: Docker Engine with Compose v2, a domain pointing to your server,
and inbound TCP ports 80 and 443 (UDP 443 is optional). Run these commands from
a private directory on your deployment host:

```sh
git clone https://github.com/Richailo/ShiroTerm.git
cd ShiroTerm/server
docker run --rm --user "$(id -u):$(id -g)" \
  -v "$PWD:/work" -w /work node:24-bookworm-slim \
  node setup.cjs sync.example.com
docker compose up -d
```

Replace `sync.example.com` with your domain. Alternatively, if Node.js 24 is
installed, run `node setup.cjs sync.example.com` directly. Setup creates a private
`.env`, a private `secrets/` directory and a random initial administrator password.
It refuses to overwrite existing configuration. No default password is shipped.

Open `https://sync.example.com/console`. Sign in as `admin` using the password in
`secrets/admin_password`. Change the account password in the console after the
first sign-in. The bootstrap file is used only when creating a fresh database;
changing it later does not reset an existing account.

Caddy obtains and renews HTTPS certificates and redirects HTTP to HTTPS. The
application port is accessible only inside the Compose network. Caddy needs the
domain's DNS and firewall/NAT rules to reach this host. See the
[Caddy HTTPS documentation](https://caddyserver.com/docs/automatic-https).

Configure `SHIROTERM_IMAGE` to match the verified server release you intend
to deploy. The Compose default selects the initial 0.1.0 release.
To build from the checked-out source instead:

```sh
docker compose up -d --build
```

The image contains Node.js 24 and Bitwarden CLI 2026.10.1. Dockerfile build context
excludes configuration, secrets, databases, test fixtures and desktop assets.

## Connect ShiroTerm

1. Open **Sync Server** in the desktop app and enter your server's HTTPS origin.
2. Start browser sign-in. Sign in to the console if needed and compare the code.
3. Select **Approve device**, then return to ShiroTerm.
4. Open **Vaults** and unlock each vault with its separate recovery passphrase.
   Current desktops automatically reconcile local and remote profiles, with
   optional OS-protected remembered unlocks on trusted devices. Older clients
   may still require manual initialization.

The desktop remembers the device token using the OS credential store and
reconnects in the background on subsequent launches. Server outages do not block
local desktop use. Device authorization expires after 30 days by default, or
immediately when revoked. The recovery passphrase stays on the desktop. Current clients optionally retain
it in the OS-protected credential store, with explicit opt-in.

The server stores opaque AES-256-GCM envelopes. Desktop clients can include
explicitly selected SSH keys and opt-in key passphrases in a private vault.
The desktop encrypts the complete snapshot before upload. Uploads use
optimistic revision checks and the server retains up to 100 versions per vault
by default. The web console automatically displays the revision timeline, date,
source device label and restoration events. Restoring a historical envelope
creates a new version with a compare-and-swap check, preserving subsequent
history subject to the configured retention limit. The server never decrypts
profile contents; older envelope schemas must be restored on an unlocked desktop.
Pending offline edits still participate in three-way reconciliation. Local key paths, local-only keys, and SSH account passwords stay
on the desktop.

Before enabling SSH key sync, update the Node server to 0.2.0 and each desktop
that writes to the vault to 0.3.0. Older snapshots remain readable. Sync Server
0.2.0 rejects a legacy snapshot that would replace a key-enabled vault. The
four-field snapshot wire format remains compatible with servers that only
validate the base64 field sizes. The older Python server's source and database
layout are absent from this repository. Verify its snapshot and revision API
on a staging copy before enabling key sync, and remove write access from old
desktop builds until server-side downgrade protection has been verified.

Serial and WinBox profiles require desktop 0.4.0 and Sync Server 0.3.0.
Clients verify the server's sync protocol before uploading the new snapshot
format. This rollout keeps the existing SQLite schema. Older snapshots remain
readable. Once a vault uses the new format, older clients must upgrade before
using that vault. Update the server before enabling the new connection sync.
If you installed the host update service from 0.2.0, replace its scripts from
the verified checkout first so it recognizes protocol 3.

## Host-managed updates

The browser console can request checks and request installation of the currently
verified version. The browser service writes only a bounded request file. The
host updater validates the Ed25519 signature, confirms the exact version again,
verifies SHA-256, applies the change, records the outcome and checks the
service protocol and version. The Docker backend pins the immutable image
digest. It pauses public ingress, backs up the stopped server's data volume,
then starts the replacement with the same volumes. A failed health check
restores the previous image and data before public access resumes. Caddy's
certificate storage remains in its existing volumes.

Set up the initial update-capable Docker server from a reviewed checkout on a
staging host first. Place the Compose directory at `/opt/shiroterm/server` or
adjust the systemd unit and configuration consistently. Keep that directory
and its Compose and environment files root-owned and non-writable by other
users. Keep its existing credentials, volumes, project name and TLS config.

As the host operator, install the updater scripts and trust key, create the
mailbox and enable the timer. The example uses UID 1000 for the container's
`node` user. Adjust the inbox ownership if the runtime UID is mapped.

```sh
sudo install -d -m 0755 /opt/shiroterm-updater/lib
sudo install -m 0644 update-host.cjs /opt/shiroterm-updater/update-host.cjs
sudo install -m 0644 lib/releases.cjs lib/update-archive.cjs /opt/shiroterm-updater/lib/
sudo install -d -m 0755 /var/lib/shiroterm-updater /var/lib/shiroterm-updater/status
sudo install -d -m 0700 /var/lib/shiroterm-updater/private
sudo install -d -o 1000 -m 0700 /var/lib/shiroterm-updater/inbox
sudo install -m 0600 deploy/updater.example.json /etc/shiroterm-updater.json
sudo install -m 0644 /path/to/verified-release-public.pem /etc/shiroterm-update-public.pem
sudo install -m 0644 deploy/shiroterm-updater.service deploy/shiroterm-updater.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now shiroterm-updater.timer
```

In the configured Compose directory use
`docker compose -f compose.yml -f compose.updates.yml up -d` to attach the
mailbox. Mount only the inbox and read-only status. Keep the Docker socket,
trust key, private backup directory and host commands outside the container.
Review host logs with `journalctl -u shiroterm-updater.service`. Keep private
backups through the acceptance period and prune older backups according to
your operational retention policy.

For the Python/systemd backend the host runner also accepts
`mode: "python-systemd"`, `installDir`, `dataDir`, `service`,
`ingressService` and a loopback `healthUrl` ending in `/healthz`.
Allow only the required paths in the systemd unit. This backend needs a
separately built, signed `linux-systemd-python` release archive, a Python
service that performs its database migration at startup, and a health
response containing `status`, `version` and `syncProtocol`. The current
release workflow publishes Node/Docker assets. Validate Python database and
service migration against the exact existing source and a private copy of
production data before enabling the Python adapter.

## Accounts and devices

The console lets administrators create, disable and re-enable accounts.
Registration is closed. Every user has separate profiles, private vaults,
devices and Vaultwarden state; the Personal vault is private to its account.
Shared/team vault membership is not part of this release.

Users can approve or revoke their devices and change their account password.
Password changes revoke other browser sessions, all desktop tokens and pending
approvals for that account. Disabling an account also revokes its access.

Device tokens are random 384-bit values; only their SHA-256 hashes are stored
in SQLite. Account passwords use salted scrypt. Browser cookies are HttpOnly,
Secure and SameSite=Strict; browser mutations require an origin check and CSRF
token. Pairing codes expire after 10 minutes and can be consumed only once.

## Optional Vaultwarden

Set `VAULTWARDEN_URL=https://vault.example.com` in `.env`, then recreate the
server container:

```sh
docker compose up -d
```

To allow additional HTTPS origins, set `VAULTWARDEN_ALLOWED_URLS` to a comma-separated
list before restarting the service. Only approved origins can be used.
Sign in to the ShiroTerm console or use **Keychain → Vaultwarden** in Desktop
0.4.7 or later. Confirm the prefilled Vaultwarden address or enter another
approved HTTPS origin. Connect through the trusted Sync Server using your
email and master password. Authenticator (TOTP) two-factor codes are supported.
The web console shows login errors below the form and clears the password and
code after submission. It keeps the address and email available for a retry.
SSO, WebAuthn and organization item editing are not supported by this adapter.
New-device verification rules on your Vaultwarden deployment may require an
administrator to allow the CLI login flow.

Each ShiroTerm user has a separate encrypted Bitwarden CLI cache. Master
passwords are passed to the CLI through a child-process environment; decrypted
session keys remain only in server memory. Unlocks last 60 minutes by default,
and are lost on restart. A TOTP code is used only for the login attempt. New and
updated item payloads are passed through stdin rather than process arguments.

Approved desktops can list login metadata, retrieve passwords for authentication
and create/update personal login items. Updates check the expected revision and
preserve existing item metadata. Locking the vault affects all devices belonging
to that ShiroTerm account. Disabled Vaultwarden does not affect profile sync.

This optional feature requires trusting the ShiroTerm Server operator with
access to an unlocked Vaultwarden session. Use it only on your own trusted server.
The adapter is tested with an isolated CLI contract fixture; validate your own
Vaultwarden version, TLS trust and authentication policies before using real data.

## Configuration

| Setting | Default | Meaning |
| --- | --- | --- |
| `PUBLIC_URL` | required | External HTTPS origin, no path or credentials |
| `SHIROTERM_DOMAIN` | required by Compose | Domain served by Caddy |
| `ADMIN_USER` | `admin` | Initial administrator username |
| `ADMIN_PASSWORD_FILE` | `/run/secrets/admin_password` in Compose | First-start password file |
| `DATA_DIR` | `/data` | SQLite database and encrypted CLI caches |
| `DEVICE_SESSION_DAYS` | `30` | Remembered desktop session lifetime, 1–365 days |
| `BROWSER_SESSION_HOURS` | `12` | Browser session lifetime, 1–48 hours |
| `HISTORY_LIMIT` | `100` | Retained encrypted versions per vault, 2–1000 |
| `VAULTWARDEN_URL` | empty | Fixed administrator-selected HTTPS origin |
| `VAULT_UNLOCK_MINUTES` | `60` | In-memory unlock lifetime, 5–1440 minutes |
| `PORT` | `8080` | Internal application HTTP port |
| `ALLOW_HTTP` | `false` | Explicit development-only HTTP opt-in |

`compose.yml` exposes the common settings. Add any optional settings above under
the server's `environment` if needed. Body size is capped at 1,900,000 bytes;
decoded encrypted snapshot data is capped at 1,400,000 bytes. A user can have up
to 100 profile vaults and 100 active sessions. There is one server process per
database; run one replica with its persistent volume. Do not share this SQLite
database across multiple hosts or network filesystems.

For private-LAN certificates, configure Caddy's `tls internal` or mount a trusted
certificate/key. In the desktop, use **Sync Server → Certyfikat HTTPS** to import
the trusted public CA/certificate, or install the CA in your operating system's
trust store. The legacy `SHIROTERM_SYNC_CA` PEM option is also supported. Never disable
certificate verification. Keep private keys and local configuration out of Git.

## Operations and backups

```sh
docker compose ps
docker compose logs --tail 100 server
docker compose pull
docker compose up -d
```

Use a version tag or image digest for controlled upgrades. Keep the database and
configuration backed up before upgrades. A consistent live SQLite backup can be
created without stopping the server:

```sh
mkdir -p backups
docker compose exec -T server node admin.cjs backup /data/backup.sqlite
docker compose cp server:/data/backup.sqlite ./backups/shiroterm.sqlite
```

Choose a new backup filename on later runs; the helper never overwrites a file.
Store backups outside the Git checkout and protect them like account data.
Also retain your private `.env` and bootstrap/recovery files securely. The server
does not back up plaintext master passwords or unlocked Vaultwarden session keys.
When users opt in on Desktop 0.4.11 or later, encrypted Personal snapshots and
their history can contain the encrypted Vaultwarden login, including the master password.

To restore, stop the server first and replace `/data/shiroterm.sqlite` with your
consistent backup, preserving ownership by UID/GID 1000. Do not copy a live raw
SQLite file without its WAL. Before accepting connections after a restore, run
`docker compose run --rm server node admin.cjs revoke-all` to discard restored
sessions and pending approvals. Start the server and authorize desktops again.
`docker compose down` preserves volumes; `docker compose down -v` deletes them.

To recover an administrator password, put a new password (at least 12 characters)
in a private local file, then pass it through stdin:

```sh
docker compose exec -T server node admin.cjs reset-password admin < /private/new-password
docker compose restart server
```

This re-enables that account and revokes its sessions. Restart also locks all
in-memory Vaultwarden sessions. The password is never passed as a command argument.

## Development and verification

The server itself has no npm runtime dependencies; it uses Node.js 24 built-ins
and SQLite. The separately installed Bitwarden CLI is used only by Vaultwarden.

```sh
cd server
npm test
```

Tests cover HTTPS interoperability with the actual desktop client, device
pairing and remembered login, revocation, account isolation, optimistic writes,
merge conflicts, history retention, database restart, live backups, administrator
recovery, request limits, CSRF and the Vaultwarden CLI boundary. Test TLS keys are
generated in temporary directories and are never committed.

After installing the desktop development dependencies, run
`node server/tests/portal-smoke.cjs` from the repository root to check the browser console
with local Chrome, including phone-width layout. Set `SHIROTERM_CHROMIUM` for a
different Chromium executable.

The **Sync server container** workflow tests the server and, for `server-v*` tags,
builds a non-root, read-only container, checks real HTTP sync and restart
persistence, verifies the bundled CLI, and publishes amd64/arm64 images. No live
infrastructure, credentials or external Vaultwarden account is used in CI.

## API compatibility

| Route | Purpose |
| --- | --- |
| `GET /healthz` | Container health and server version |
| `GET /console` | Browser sign-in and management console |
| `POST /v1/device/start` | Create expiring code and polling secret |
| `POST /v1/device/poll` | Consume an approved request for a device token |
| `POST /v1/auth/login`, `/v1/auth/logout` | Legacy credential login / token revocation |
| `GET, PUT /v1/snapshot` | Personal encrypted profile snapshot |
| `GET /v1/history`, `/v1/history/:revision` | Retained version metadata / envelope |
| `GET, POST /v1/profile-vaults` | List / create account-private vaults |
| `/v1/profile-vaults/:id/snapshot`, `/history` | Same versioned APIs scoped to a vault |
| `/v1/vault/status`, `/connect`, `/items`, `/sync`, `/disconnect` | Optional Vaultwarden session and metadata |
| `/v1/vault/password`, `/item/create`, `/item/update` | Authorized login-secret operations |

Desktop requests use `Authorization: Bearer <token>`. Snapshot writes require
`{expected_revision, blob}` and return a new revision; stale revisions receive
HTTP 409. Browser-only management endpoints require the browser session and CSRF
token, and never return desktop polling secrets or raw saved device tokens.

ShiroTerm Server is MIT licensed. The container also redistributes the unmodified
Bitwarden CLI, which retains its own notices and license files. Upstream CLI
source for the pinned release is available at
[Bitwarden clients, cli-v2026.10.1](https://github.com/bitwarden/clients/tree/cli-v2026.10.1).

### Native Linux/systemd updates

Native Node.js installations can use the separate root-owned update worker with
`mode: "native-systemd"`. See `deploy/updater.native.example.json` and
`deploy/shiroterm-native-updater.service`. Set `installDir` to the dedicated
application directory used by the unprivileged service, not to the runtime or
shared data directory. Use a dedicated root-owned parent (for example
`/var/lib/shiroterm-native/data`) for the service-owned data directory, so
rollback can rename it without granting access to all of `/var/lib`. The runtime (Node.js 24 and Bitwarden CLI) stays under
administrator control. Start the server with `native-main.cjs`, setting
`TLS_CERT_FILE`, `TLS_KEY_FILE`, and the usual service environment.

Install the updater code and pinned Ed25519 public key from a trusted checkout,
with root ownership and no service-account write access. Create separate root-owned
private (0700) and status (0755) directories and a queue writable only by the
service account; configure `SHIROTERM_UPDATE_INBOX` and
`SHIROTERM_UPDATE_STATUS` in the unprivileged service. Adapt the worker's
ReadWritePaths to the actual dedicated directories, install the native unit as
`shiroterm-updater.service`, and enable `shiroterm-updater.timer`. With
`autoCheckHours: 6`, the worker checks every six hours without installing;
installation still requires administrator confirmation. The systemd runtime
directory prevents a stale lock after the worker stops.
Only authenticated administrators can request checks and explicitly install a
verified release from the web console. The service never receives root access.

The native worker verifies the signed manifest and archive hash, rejects unsafe
archive entries, saves the previous application and data, checks the HTTPS
version/protocol endpoint using the configured CA, and attempts rollback on
failure. Backups and failed-release data are retained privately. This is an
application update, not an operating-system or runtime update. Test on a clone
before enabling it on an existing production service. A failed upgrade may
require recovery of changes made between startup and rollback.
