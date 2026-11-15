# Desktop updates (0.9 and later)

Users install 0.9 once manually. Thereafter the app menu provides Check for updates,
Download update, and Close Utopia & install. The current private release feed requires
the same account sign-in as Utopia. This is a user-triggered installer updater, not
silent background installation. Complete the setup wizard and use its launch option.

The main process fetches only the fixed HTTPS service origin, keeps session cookies
out of the renderer, refuses auth redirects, checks numeric versions, restricts platform
and size, streams to a temporary file and checks the exact SHA-256 and byte count.
It rechecks the saved installer before launch. Windows download-zone information is
preserved so Windows security protections still apply. A checksum is not a publisher
signature; the installer remains unsigned until the signing release process is used.

Installing is refused while a foreground, browser or background-review task is active.
A fixed PowerShell helper waits for the app PID to exit, then starts the verified setup
file and passes the existing installation directory. No shell text comes from the feed.
Setup retains user data. Chrome companion files are updated with the app; an unpacked
extension may still need Reload in chrome://extensions, especially if it was loaded
from a separate extracted folder.

## Publish each future release

1. Change the desktop code and bump src/app/package.json (major.minor.patch).
2. Run the relevant tests.
3. Run `node scripts/package-release.mjs`. Set UTOPIA_MAKENSIS and NSISDIR if NSIS
   is outside PATH; UTOPIA_PYTHON can select the Python used for ZIP packaging.
4. Run `node build.mjs` and publish the exact source and output through Sites.

Packaging synchronizes NSIS version metadata, compiles the installer, rebuilds both
ZIPs, and emits downloads/release.json. The site build checks its version, installer
hash/size and desktop source fingerprint; stale installers cannot be published through
this build. Changed desktop code cannot reuse a release version. The resulting private
/updates/latest.json and installer are served together from the same deployed Worker.
Backend-only changes can be published without a desktop version bump.

A new chat instruction is not itself a release. The button sees changes after the
new version is packaged and successfully published. No model is trained by this flow.

Automated tests cover version ordering, hash tampering, auth redirects, invalid
manifests and the click/download/install UI. Actual Windows update installation still
needs a real-device test, including custom installation paths and SmartScreen behavior.
