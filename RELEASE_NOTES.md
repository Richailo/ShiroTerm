ShiroTerm 0.2.2 fixes clipboard pasting in the terminal on Windows and Linux.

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
- Windows packages are unsigned. Linux RDP requires Remmina and its RDP plugin.
- See README.md for requirements, sync configuration and current limitations.

Verify downloads against SHA256SUMS.txt. This release includes portable x64
packages; source builds can also target arm64.
