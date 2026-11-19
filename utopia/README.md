# Utopia / UOS 0.11 — Managed Windows agent

One Electron interface and a private browser preview. Native context and actions
run only in the Windows app; the web preview retains Claude + Exa research and
provides the actual Windows setup ZIP at `/downloads/UOS-Windows-Setup.zip`.

## Install on Windows

Download `/downloads/Utopia-Setup.exe`. The per-user installer downloads a pinned,
hash-verified Electron runtime and creates shortcuts. This development build remains
unsigned; the trusted-publisher release pipeline is described in installer/README.md.

Sign in to the existing private Utopia Site from Your space. Provider keys stay in
hosted runtime secrets; users do not configure AI keys. This is an owner-private
prototype, not public user enrollment. See [MANAGED-SERVICE.md](MANAGED-SERVICE.md)
for the account boundary, background-review limits and outstanding release checks.

## Native capabilities

- Connect folders using a native picker; local filename indexing descends up to 40 levels
  / 150,000 entries / 100,000 files, with 60 results per page. Text-like reads are capped at 256 KB,
  with at most 18,000 characters returned. Symlinks escaping connected roots and
  credential/application-private paths are rejected. TXT, MD, CSV, JSON, LOG and ICS
  are supported; PDF and Office parsing are not implemented.
- Discover installed Start-menu apps and visible Windows windows with fixed
  PowerShell scripts. Launch an exact discovered app ID; no arbitrary shell tool.
- Read pages explicitly shared from Chrome; do not assume access to all browser tabs.
- Save and verify new reports in the UOS Reports folder; never overwrite existing files.
- Remember explicit user facts with their evidence, create sourced reminders, and
  show action history and reminders on the home screen.
- Notifications occur within 24 hours and at due time, once per stage. Reminders and
  local Chrome snapshot watches require the relevant processes to remain running. Tray
  background mode defaults on; launch at Windows sign-in is optional. No paid
  background model calls.

## Chrome companion

Load the `src/app/chrome-extension` directory unpacked at `chrome://extensions`.
Copy the pairing token from Connections into the extension. Share a page, optionally
watching that tab every five minutes. The extension reads visible DOM text under
activeTab permission, never cookies, password inputs or browser history. It does not
refresh pages; navigation can revoke activeTab and require sharing again. A page
snapshot always includes the local observation time. Changes generate a neutral
change alert, not an inferred cancellation or unpaid-bill claim.

The bridge binds only `127.0.0.1:43127`; it rejects ordinary webpage origins and
requires a random 256-bit pairing token. Rotate the token to revoke pairing. Snapshots
and other context remain in `%APPDATA%\UOS` and can be removed from the UI.

## Agent execution

Claude Sonnet 4.6 uses a bounded tool loop: maximum eight model calls (up to 3,000
output tokens each), two Exa searches, and a four-minute request timeout. Only tools
from the fixed catalog are executable. Context-derived text is explicitly treated as
untrusted data. Actions are logged; report success requires an actual verified file.
No arbitrary app UI control, purchases, form submission, payments or email sending
are implemented. Opening a booking URL is a handoff, not a completed booking.

Public research follows Exa's build-with-exa skill: `/search` with model-written
`query` and `objective`, `type: auto`, and `contents.highlights: true`. Results carry
clickable source IDs. No invented discount or fare is permitted by the prompt; the
user should still inspect sources because models can make mistakes.

## First run and travel example

On first launch, UOS asks permission to connect the computer and index filenames in
its personal folders. After consent, it opens the main workspace and introduces UOS
as a personal operating system built around the user. A short inline ticket-search
form asks for departure city, destination and date. Submitting it runs live research
and presents supported travel options with sources; it does not book or pay.

## Source / build

`src/app` is the shared desktop source, including context-store.cjs, chrome-bridge.cjs,
desktop-agent.mjs, the Electron bridge and UI. `src/worker.mjs` hosts the web preview.
`build.mjs` embeds allowed UI assets and the small setup/extension ZIPs. The large
Electron runtime is not embedded in the site. `downloads` contains credential-free
setup packages. `setup` holds the editable Windows bootstrap scripts.

Use Node.js 24.15+ (locked jsdom also supports Node 22.22.2+). From this folder,
run `npm ci` once, then `npm run dev` to open a windowed desktop preview. Renderer
HTML, CSS, JavaScript and assets reload in place; main-process and preload changes
restart Electron. The dev app uses a separate `Utopia Development` data folder.
Renderer console messages, load errors and process failures appear in the terminal.

Run `npm test` or `npm run test:desktop` for the desktop Node/jsdom test suite.
`npm run desktop` launches Electron directly without the watcher; `npm run build`
builds the hosted preview.

Native Windows launch, managed account sign-in, notification delivery, Start-menu launching,
Chrome permission behavior and the downloaded setup require a Windows smoke test.
Linux tests cover local-file confinement, new-file writes, reminders, persistence,
authenticated Chrome-bridge requests, agent tool loops, budgets, DOM interactions,
API errors, and downloadable ZIP responses. Full GUI/browser QA is not available in
this managed environment.

## Visual direction

An original sunlit meadow background, locally bundled Instrument Serif / DM Sans,
a glass composer, and one quiet conversation surface. The home screen has no model
names, research toggles, tool counters or developer status panels. Public search is
chosen automatically for factual questions; reminders appear as a single contextual
nudge. Sources remain accessible through a small disclosure. Setup lives under
Your space, with account sign-in and device permissions. The same UI ships in both builds.


## Focused Chrome / Notion control (0.8)

See [DESKTOP-CONTROL.md](DESKTOP-CONTROL.md). Existing signed-in Chrome tabs can be
explicitly granted for 30 minutes. No Notion API key or account connector is used.
This is bounded DOM-based browser control, not general screen/mouse automation.


Desktop updates: see [UPDATES.md](UPDATES.md). Install 0.9 once, then use the app menu’s Check for updates.


Version 0.10 replaces desktop account sign-in with one-time device consent. See DEVICE-ACCESS.md.


Version 0.11 adds compact conversational replies, task-specific next actions, and structured coordinator presentation. Generic fallback cards have been removed.
