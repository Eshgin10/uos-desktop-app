# Utopia / UOS agent instructions

## Purpose

Utopia (also called UOS) is a Windows desktop AI workspace with a Cloudflare-hosted device/AI service and a public landing/download page. The user should be able to give a short request such as “fix voice mode” or “change the onboarding” without having to explain the architecture again.

Work independently within the request, but do not broaden the change to unrelated areas. Start by determining which layer owns the request, then edit, test, deploy when authorized, and report the live result.

## Repositories

There are two repositories. Keep their releases consistent.

| Repository | Remote | Owns |
| --- | --- | --- |
| Desktop and service | `Eshgin10/uos-desktop-app` | Electron desktop app in `utopia/`; Cloudflare backend in `device-service/` |
| Landing and downloads | `Utopia-UOS/uos-landing-page` | Public landing page, `downloads/Utopia-Setup.exe`, and `downloads/release.json` |

The landing repository's `main` branch is protected. Use a feature branch and a pull request. Never bypass branch protection or force-push.

## Live architecture

### Desktop application

- The desktop app source is `utopia/src/app/`.
- The app's live service origin is defined in `utopia/src/app/device-access.cjs`.
- Its current public backend URL is:
  `https://utopia-device-service-staging.eshginpersonal.workers.dev`
- The suffix `-staging` is historical. Treat this Worker as the live production backend. Do not point the client at a new Worker unless the request explicitly includes a tested cutover and a rebuilt installer.
- The current user-facing release is `0.1.0`; use valid semantic versions such as `0.1.1` for the next desktop release.

### Cloudflare backend

- Worker name: `utopia-device-service-staging`
- D1 binding: `DB`
- D1 database: `utopia-staging` (ID `9e6d7b55-fe77-4d1d-9390-2e35e4663497`)
- Backend entry point: `device-service/src/service.mjs`
- NVIDIA protocol adapter: `device-service/src/mistral-protocol.mjs`
- NVIDIA endpoint: `https://integrate.api.nvidia.com/v1/chat/completions`
- Default model: `nvidia/nemotron-3.5-bolt-e4b`
- Device registration has no registration cap. Preserve explicit consent validation, stored token hashes, revocation, request-size limits, origin checks, and AI/voice/search usage safeguards unless the user specifically asks to change them.

Cloudflare Worker secrets are managed in Cloudflare, never in source:

- `NVIDIA_API_KEY` — required for normal chat.
- `EXA_API_KEY` — configured and verified for web search.
- `ELEVENLABS_API_KEY` and `ELEVENLABS_VOICE_ID` — only required for hosted voice generation/transcription.

Never ask the user to paste a provider key into chat, commit a key, place a key in `.env.example`, log a key, or embed a key in the Windows installer. Provider keys must remain Cloudflare secrets.

### Landing page

- Cloudflare landing Worker: `utopia-landing`
- Live landing URL: `https://utopia-landing.eshginpersonal.workers.dev`
- The Worker serves files from `Utopia-UOS/uos-landing-page` `main` through the checked-in source `cloudflare/landing-worker.mjs`.
- Landing edits become live after their pull request is merged to `main`; no separate landing deployment is normally required.
- The public Windows download is `/downloads/Utopia-Setup.exe` and its matching manifest is `/downloads/release.json`.

## Decide where a request belongs

Use this routing before editing:

| User request | Main location |
| --- | --- |
| Chat UI, onboarding, app menu, visuals, dynamic result rendering, microphone permission, local Electron behavior | `utopia/src/app/` |
| Device connection/consent, response failures, NVIDIA model requests, search, voice relays, quotas, provider errors | `device-service/src/` and Cloudflare Worker deployment |
| Marketing copy, website layout, public download button, footer, landing visuals | `uos-landing-page` |
| New desktop release or changed desktop service origin | Desktop repo **and** landing `downloads/` release assets |
| Backend-only code change | Desktop/service repository and Cloudflare Worker deployment; do not rebuild the installer unless the desktop client changed |

When a request crosses layers, implement the smallest complete set. For example, a new voice UI may require desktop code plus backend secret/configuration; a changed installer download requires only the landing repository if the desktop binary is already built.

## Standard workflow

1. Inspect both repository status and fetch current remotes before editing. Preserve unrelated work.
2. Create a descriptive feature branch. Use pull requests for protected branches.
3. Make the smallest scoped edit. Use existing conventions and avoid large rewrites.
4. Run the relevant tests and build checks.
5. Deploy only the changed live component when the user asks to publish, deploy, make live, or update the public download. If the user only asks for a code edit, do not deploy without saying so.
6. Verify the actual live behavior after deployment. Do not claim deployment based only on a successful build or git push.
7. Report the repository/commit, the live URL or component verified, the tests run, and any remaining user action.

## Backend changes and deployment

Before changing backend code:

```powershell
cd device-service
node --test tests/service.test.mjs
node build.mjs
```

After a backend change, run the same commands again. Deploy the current, tested `service.mjs` **and** `mistral-protocol.mjs` to `utopia-device-service-staging` using authenticated Cloudflare tooling.

When deploying:

- Prefer Cloudflare MCP when it is available and authenticated to the owner account.
- Otherwise use the owner's Cloudflare CLI/API credentials locally. Do not request or expose a Cloudflare API token in chat.
- Preserve the existing `DB` binding and `NVIDIA_API_KEY` secret. Do not replace the live service with an old or minimal test handler.
- Do not delete the D1 database, device records, or quota records as part of ordinary deployment.
- If a new Worker is truly required, create a deliberate cutover plan: bind the correct D1 database, add required secrets in Cloudflare, verify it, update the desktop service origin, rebuild the installer, and publish it.

For live verification, register a fresh consenting test device and call the affected authenticated route. Do not display the device token or a secret in logs or in the final answer.

Useful routes:

- `POST /api/device/register`
- `GET /api/desktop/status`
- `POST /api/desktop/messages`
- `POST /api/desktop/search`
- `POST /api/desktop/voice`
- `POST /api/desktop/transcribe`

## Desktop changes and releases

Run focused checks after app changes:

```powershell
cd utopia
node --test tests/device-access.test.cjs tests/updater.test.cjs
```

The full desktop suite can have machine-specific failures involving JSDOM/Undici or Windows symlink permission. Do not hide those failures; report them separately and use focused tests for the changed area.

If desktop source changed and the user wants a public release:

1. Bump `utopia/src/app/package.json` to the next semantic version.
2. Build the installer and release manifest on Windows:

   ```powershell
   cd utopia
   $env:UTOPIA_MAKENSIS='C:\Program Files (x86)\NSIS\makensis.exe'
   $env:UTOPIA_PYTHON='python'
   node scripts/package-release.mjs
   node build.mjs
   ```

3. Confirm `downloads/release.json` has the same version, byte count, and SHA-256 as `downloads/Utopia-Setup.exe`.
4. Commit the source version, NSIS version metadata, manifest, and relevant build script changes to `Eshgin10/uos-desktop-app`.
5. Copy the exact newly-built `Utopia-Setup.exe` and `release.json` into the landing repository's `downloads/` directory.
6. Commit them in the same landing pull request, merge to `main`, and verify both public URLs from the Cloudflare landing Worker.

Never publish an old installer with a new manifest or a new installer with an old manifest. Never modify a compiled `.exe` by hand.

The installer is currently unsigned. Do not tell users to disable Windows Defender or SmartScreen. Code-signing requires a real publisher certificate and is a separate release task.

## Landing changes

For landing-only changes:

1. Edit the landing repository.
2. Use a branch and pull request.
3. After merge, verify the live Cloudflare URL returns the changed HTML/assets.

The landing Worker reads the GitHub `main` branch. Its code is deliberately small and must keep path traversal blocked, serve only GET/HEAD, preserve binary downloads, and avoid exposing any secret.

## Do not do these things

- Do not reintroduce ChatGPT Sites URLs or depend on GPT Sites for runtime app behavior.
- Do not hardcode API keys, device tokens, credentials, or account secrets anywhere.
- Do not remove consent, credential storage protection, backend origin checks, or request limits merely to make an error disappear.
- Do not claim a provider integration works until a real authenticated Cloudflare request succeeds.
- Do not call a search, ticket result, booking, or AI output real-world data unless a live source actually provided it.
- Do not publish a release or overwrite a download until the matching installer and manifest have been verified.

## Current verified state (update this section when changing architecture)

- Cloudflare backend chat with NVIDIA Nemotron works.
- Cloudflare Exa search works and returned live results.
- Public Cloudflare landing page is live.
- Utopia `0.1.0` installer and manifest are available from the landing page.
- The old ChatGPT Sites services are no longer used for the desktop app's backend or the public landing page.
- The legacy in-app update checker may still target the backend service. The user may remove it; do not treat it as the public-release path.
