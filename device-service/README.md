# Utopia device service

The desktop app never receives provider credentials. Change monitoring calls Context.dev from this service using `CONTEXT_DEV_API_KEY` as a server-side secret.

Before deploying this version:

1. Apply `drizzle/0001_context_monitors.sql` to the service's `DB` database after `0000_devices.sql`.
2. Add `CONTEXT_DEV_API_KEY` to the private service runtime's secret store, with permission to manage monitors (`monitors:write`). Do not put a live key in `.env`, source files, GitHub Pages, or the desktop app.
3. Deploy the device service with the existing `DB`, `RELAY_SECRET`, `SITE_SERVICE_TOKEN`, and `PRIVATE_SERVICE_ORIGIN` settings intact.

The worker encrypts each Context.dev webhook signing secret in D1 using a key derived from `RELAY_SECRET`; webhook requests are verified against the raw body and only queued durably before acknowledgment. The desktop app polls the authenticated inbox, records each alert in Your day, shows a Windows notification, then acknowledges it.

Monitors only start when a user explicitly asks Utopia to watch a public HTTPS page. The default check interval is six hours. Context.dev may charge credits for scheduled checks. The app must be running (it may be minimized to the tray) to show desktop notifications; alerts remain queued while it is closed and appear the next time it runs.
