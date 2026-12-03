# Utopia / UOS

Windows desktop assistant and landing page. Current Windows release: 0.18.3.

## Project map
- `utopia/src/app/`: Electron desktop app, UI, coordinator, local file tools, onboarding.
- `utopia/src/landing/`: marketing site.
- `utopia/src/worker.mjs` and `managed-gateway.mjs`: hosted research/provider gateway.
- `utopia/installer/`: Windows NSIS installer and runtime bootstrap.
- `utopia/downloads/`: current Windows installer, ZIPs and integrity manifest.
- `device-service/`: public device registration, quotas and relay service; database migrations in `drizzle/`.

## Continue development
Use Node.js 24. Tests use Node's built-in test runner and jsdom. From `utopia`, install jsdom locally (`npm install --no-save jsdom`) and run `node --test tests/*.test.*`. To launch the desktop source, install Electron 45.3.2 locally and run `npx electron src/app`. Windows-only actions require Windows.

To build the landing/service worker, run `node build.mjs` inside the respective project. Desktop edits require incrementing `utopia/src/app/package.json`, then running `node scripts/package-release.mjs` from `utopia` with NSIS installed before `node build.mjs`. `UTOPIA_MAKENSIS` and `NSISDIR` can identify a custom NSIS installation. See the component READMEs for details.

## Hosting and credentials
The `.openai/hosting.json` files identify the existing Sites deployments; keep these identities when editing the same services. A different ChatGPT account needs separate hosting access or its own deployment configuration. GitHub access alone does not transfer hosting ownership.

Provider keys, relay secrets and hosting credentials are deliberately absent. Configure `ELEVENLABS_API_KEY` and `ELEVENLABS_VOICE_ID` as server-side environment secrets for both hosted voice services. Never embed provider keys in the Windows app or commit them to Git. See `.env.example`, `MANAGED-SERVICE.md`, `DEVICE-ACCESS.md` and `device-service/src/service.mjs` for configuration.

The app points to the Cloudflare Worker device service. Provider credentials are Cloudflare secrets; the desktop source and installer contain none. Existing installer builds are unsigned. Reinstalling resets active app context and permissions; user files and saved reports remain.

This is a clean source snapshot, without the original hosting Git history or local user data. Development should stay focused: group small changes, run relevant checks, and package releases when ready to test.
