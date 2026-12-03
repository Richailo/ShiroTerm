ShiroTerm Sync Server 0.3.0 advertises connection profile support and rejects
snapshot downgrades after a vault starts using Serial or WinBox. Existing
snapshots keep their revisions and SQLite tables.

ShiroTerm Sync Server 0.2.0 added downgrade protection for vaults containing
synchronized SSH keys. The server continues to store opaque encrypted snapshots.

The admin console can inspect and queue verified releases when a separate host
updater is installed. The host updater backs up the data before applying an
immutable Docker image and checks the service before restoring public access.
