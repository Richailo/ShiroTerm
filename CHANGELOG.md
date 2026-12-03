# Changelog

## 0.4.0

- Added native Serial Console sessions with local port discovery, configurable
  framing, device presets, BREAK, paste pacing and opt-in output recording.
- Added external MikroTik WinBox launch and WebFig links. ShiroTerm uses
  Keychain usernames when selected and leaves password entry to WinBox.
- Linked saved SSH, Serial and WinBox methods by device. Router addresses,
  notes, tags, groups and serial preset edits participate in encrypted sync.
- Added vault format protection for Serial and WinBox profiles in Sync Server
  0.3.0. Saved COM/TTY bindings and WinBox executable paths stay on each device.
- Added Windows per-user installer, Debian package and macOS disk-image build
  targets alongside signed portable archives.

## 0.3.0

- Added SSH Keys to Keychain, UUID host bindings and encrypted key sync.
- Added signed portable updates and isolated server update requests.

## 0.2.2

- Fixed large terminal clipboard pastes and SSH and Telnet input ordering.
