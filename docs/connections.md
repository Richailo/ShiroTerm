# Connections

## Serial Console

Create a **Serial** host, select a detected port or enter its local device path.
In **Connection settings → Serial → Device Profiles** you can edit the built-in
presets or add a new one. Applying a preset copies its parameters into the host
so an edit to a preset does not silently reconfigure a saved console. Standard
and custom baud rates depend on the serial driver. The POSIX adapter supports
1 or 2 stop bits. Windows delegates 1.5 stop bits to its driver.

| Preset | Starting rate | Model notes |
| --- | ---: | --- |
| MikroTik RouterOS | 115200 | RouterBOARD RS-232 and RouterBOOT defaults. RouterOS runtime ports can use automatic or configured rates. [RouterBOOT](https://help.mikrotik.com/docs/spaces/ROS/pages/136839241/RouterBOOT) · [RouterOS Ports](https://help.mikrotik.com/docs/spaces/ROS/pages/8978525/Ports) |
| Cisco IOS | 9600 | Catalyst 1000 and 8400 console examples use 8N1 with flow control disabled. Check the console type and hardware guide. [Catalyst 1000](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst1000/hardware/installation/8_16_port_hig/b_c1000_8_16_hig/configuring_the_switch.pdf#page=4) · [Cisco 8400](https://spg.xgslb-v3.cisco.com/c/en/us/td/docs/routers/secure-routers/sec-8400-series-hardware-installation-guide/prepare-installation/console-port-considerations.html) |
| Huawei VRP | 9600 | Huawei documents the default 8N1 configuration without flow control for its switch console. [Huawei console troubleshooting](https://info.support.huawei.com/network/ptmngsys/Web/tsrev_ce/en/content/ce/19_edesk_dc_console_login_failure/edesk_console_login_failure_edesk002.html) |
| Fortinet FortiGate | 9600 | Fortinet identifies models that use a higher baud rate. Verify the appliance and firmware settings. [FortiGate console settings](https://community.fortinet.com/fortigate-3/technical-tip-fortigate-console-display-is-unclear-during-boot-only-system-is-started-shows-clearly-94299) |
| HP / Aruba AOS-S | 9600 | Starting point for Aruba 2530 models with autosensing from 1200 to 115200. [Aruba 2530 installation guide](https://support.hpe.com/hpesc/public/api/document/c04623600#page=43) |
| Aruba AOS-CX | 115200 | Default for the CX 6300/6400 examples. The rate is configurable. [AOS-CX console setup](https://arubanetworking.hpe.com/techdocs/AOS-CX/10.16/HTML/fundamentals_6300-6400/Content/Chp_IniCfg/con-con-por.htm) |
| Juniper | 9600 | MX960 example uses 8N1 with no flow control. Check the routing engine model. [MX960 console setup](https://networkingdocs.hpe.com/documentation/us/en/hardware/mx960/topics/task/port-mx960-console-aux-connecting.html) |
| Generic Linux Console | 9600 | Kernel default `9600n8`. Check the device's `console=` boot argument and serial getty. [Linux serial console](https://docs.kernel.org/admin-guide/serial-console.html) |

Use **Send BREAK** or Ctrl+Pause to signal a hardware break. The console sends
Ctrl+C and Ctrl+Z as control bytes. Paste pacing applies to clipboard input.
Choose **Record** to save received bytes to a new local file. Treat recordings
as sensitive if the device displays configuration or credentials. An open
session reconnects only when its saved USB adapter identity uniquely matches
a detected device and reconnect is enabled. Reconnect does not resend queued
input. When the driver supplies no unique identity, reselect the port manually.
Linux tty permissions come from the operating system.

## WinBox and WebFig

Install the official WinBox application, open **Connection settings → WinBox**
and detect it or select it manually. A host-level executable overrides the
global installation path. A Keychain entry supplies a username if the host
leaves it empty. Complete login in WinBox. ShiroTerm does not retrieve the
Keychain password for WinBox or pass a secret to the process.

| Version | Behavior |
| --- | --- |
| WinBox 3 on Windows with recognized version metadata | Uses the documented positional address, login and optional workspace. The password position, when required by the workspace syntax, is empty. |
| WinBox 4 on Windows, Linux or macOS with recognized CLI help | Uses the positional parameters reported by the selected binary. Workspace is passed only when the help advertises it. |
| Versions with unavailable or unrecognized CLI help | Opens the WinBox login window. Enter the address and username there. |

WinBox IPv6 addresses use brackets and custom ports follow the closing bracket.
WinBox can control how it groups windows. ShiroTerm tracks launch only.
Use **Link to device** to associate SSH, Serial and WinBox profiles. Enable
WebFig with an explicit scheme and port to add its browser action.
[MikroTik WinBox documentation](https://help.mikrotik.com/docs/spaces/ROS/pages/328129/WinBox) · [Official downloads](https://mikrotik.com/download/winbox)

## Sync migration

Install Sync Server **0.3.0** before synchronizing Serial, WinBox or linked
device profiles. The 0.4.0 desktop refuses connection-format uploads when the
server does not advertise support. Existing vault records and database rows
require no SQL migration. Existing snapshot formats remain readable in 0.4.0.
After a vault starts using the new connection format, earlier desktops must
upgrade to read it. The server rejects attempts to write an older format over it.

After downloading a vault on a new computer, select its physical serial port
and local WinBox executable. ShiroTerm syncs protocol configuration, linked
profile IDs, device presets and credential references inside the encrypted
snapshot. The COM/TTY bindings, executable paths and recordings stay local.

## Distribution

Run `npm run package`, `npm run archive` and `npm run installer` on each target
runner. Windows installer builds need Inno Setup 6. The Linux installer is a
Debian package. The macOS disk image contains the signed app bundle for release
builds. Existing signing configuration signs the release metadata and includes
SHA-256 for the archives and installers. In-app updates use the portable payload
for extracted archives and the per-user Windows installation. For Debian
installations, upgrade using the signed release's `.deb`.
