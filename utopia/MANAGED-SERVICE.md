# Utopia 0.7: managed desktop service

Desktop users no longer enter Anthropic or Exa keys. An isolated persistent Electron
session signs in to the existing private Utopia Site; session.fetch calls the hosted
gateway with that session. The server retains provider secrets. Fixed provider routes,
model/output limits, bounded request sizes, same-origin checks and required Sites
visitor identity protect the gateway. Redirects are never followed for model requests.
There is no packaged shared token, bypass credential or provider key. Local legacy
keys.encrypted files are neither read nor transmitted by this build.

This remains an OWNER-PRIVATE prototype, not a public multi-user service. The same
account allowed into the preview must sign in. Public rollout requires a separate
review of user enrollment, durable per-account usage/billing limits and abuse controls;
do not make this gateway public to bypass authentication. Existing per-task client
budgets are not a public-service rate limiter. Embedded sign-in/session transport must
be tested on Windows; if the identity provider rejects embedded login, use a supported
system-browser authorization flow, never embed the Site bypass token.

## Device context

Connect my computer requests native consent before connecting the standard personal
folders. Add a folder covers extra disks and OneDrive folders. The local metadata index
walks up to 40 levels, 150,000 entries and 100,000 files, supports pagination, skips
symlinks/private stores, and reports truncation. It refreshes every five minutes while
the app runs. Access is rechecked before reading or writing. Only relevant context is
sent on requests, not an upload of the disk. Current content readers support small
TXT, MD, CSV, JSON, LOG and ICS files; PDF/Office/image interpretation is not implemented.
Folder revocation hides matching inventory and prevents subsequent reads.

Private Notion workspaces are NOT discovered from Notion's installation or caches.
The Chrome companion can share visible page text. Full workspace search needs a
Notion OAuth/integration connection; this release does not provide it.

## Background work

Opt-in 'Check in when something changes' enables read-only reviews using the same
managed service. Reviews are at least one hour apart, only on changed context, up to
four per UTC day and three model calls each. The attempted fingerprint/budget persists
before the request; a restart does not repeat it immediately. Reviews can read only
connected text/shared pages, cannot edit/send/book, and publish a daily glance in Your
day. They pause during foreground tasks and without a valid signed-in session.
Reminders and watched-page change alerts keep their existing local event handling.

This is not an always-running cloud agent. The desktop must be running and awake for
local context, reminders and reviews. Launch-at-login and keep-running settings are
explicit user choices. Offline computers cannot be controlled by the hosted model.

## Release blockers

The build is unsigned until a publisher identity is provided. See installer/README.md
for the fail-closed signing pipeline. No Defender disabling or protection bypass is
implemented. A new certificate may still need SmartScreen reputation. Windows UI,
authentication, and end-to-end provider calls require real-device verification.
