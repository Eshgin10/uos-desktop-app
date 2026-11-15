# Windows setup wizard

Build with NSIS 3.08 or newer, Unicode mode:

    makensis -WX installer/Utopia.nsi

The script resolves its paths relative to installer/. Output is downloads/Utopia-Setup.exe.
The hosted download is an installer, not a ZIP. It embeds the current src/app files,
downloads Electron 45.3.2 x64 from its official release, verifies the pinned SHA-256,
installs for the current user, creates shortcuts and offers to launch Utopia.
It also registers a Windows uninstall entry. User data in %APPDATA%\UOS is retained.

Run setup after quitting Utopia from its tray. The runtime is reused on updates.
Install-time PowerShell execution is process-only; no persistent policy change.
Chrome companion loading/pairing and Google permissions still require the user.
No API keys or account credentials are included in the installer.

Compiled on Linux. Wizard interaction, download, update, launch and uninstall still
require validation on a Windows 10/11 x64 computer. This build is unsigned.


## Trusted Windows release

The current downloadable development installer is UNSIGNED. Its checksum does not
establish publisher trust and does not remove SmartScreen's unknown-publisher warning.
Do not ask users to disable Defender or remove download protections.

A release owner must obtain an identity-validated Windows code-signing certificate
(or integrate a managed signing service). Certificate purchase/identity verification
cannot be completed by a source-code change. Keep the private key in its hardware or
managed provider; do not put it in this repository or send it through chat.

On a Windows release machine, with the certificate exposed in CurrentUser\My:

    $env:UTOPIA_CERT_THUMBPRINT = '<publisher certificate thumbprint>'
    $env:UTOPIA_SIGNTOOL = '<Windows SDK path>\signtool.exe'
    makensis /DSIGN_RELEASE /WX installer/Utopia.nsi

The release hooks sign and timestamp the uninstaller and final setup executable,
then fail the build unless both verify against the expected certificate. The official
Electron runtime remains pinned and hash-verified. Test installation, upgrade,
launch and uninstall on clean Windows 10/11 before release. A new correctly signed
publisher can still receive reputation warnings; Microsoft Store distribution is
another release route and requires its own publisher enrollment and packaging.
