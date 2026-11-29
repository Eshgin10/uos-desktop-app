# Account-free desktop access: 0.10

Status: LIVE. The user explicitly approved public demo device access. The new device
service is public; the original preview remains owner-private. The 0.10 installer and
update manifest are available through the account-free service.

## User experience

Install, open, read one consent screen, choose Agree & start. The app registers itself
and stores its unique bearer credential encrypted using Electron safeStorage on
Windows. No ChatGPT login, user API key, account creation or copied credential.
The standard personal folders are connected after consent; nothing is indexed before
consent. Relevant supported text may go to the AI service when tasks use it. Background
AI reviews remain separately opt-in. Chrome still requires the companion and its
per-tab permission. This does not bypass Windows/Chrome permission dialogs or sign
into applications that are logged out.

Disconnect stops active work, removes the local credential, requests server revocation,
clears folder/page access, disables background review and rotates/closes the Chrome
bridge. If offline, local access stops immediately but server revocation may not finish.

## Services

Existing preview: /workspace/sites/uos-preview, owner-private.
New device service: /workspace/sites/utopia-device-service, PUBLIC after explicit approval. Its DB and migrations are deployed, with devices and quotas tables.

The new service's registration endpoint will be anonymous after approval. It returns
a 256-bit random device token once and stores only its SHA-256, creation timestamp
and revoked flag. Device tokens are independent of model/provider credentials.
No shared deployment bypass token is embedded in the app, renderer or downloads.
The service relays only fixed model/search/status and update/download routes. The
private Site's service credential and a separate relay secret remain server-only.
That secret grants gateway access without pretending to be a signed-in visitor.

Daily limits (UTC, enforced atomically in D1 before provider calls):
- model calls: 60 per device, 150 globally;
- searches: 8 per device, 20 globally;
- model payload/output reservation: 2 million units per device, 4 million globally.
  Units = request UTF-8 bytes + requested output-token limit times six; this is a
  conservative workload cap, not a dollar price or exact token meter.
Limits count attempts, including upstream failures, without refunds. Device recreation
cannot bypass global limits. Anonymous users can exhaust the shared budget; these
bounds limit exposure but do not eliminate abuse or denial of service. No provider
charge occurs if the global bound is exceeded. Device registration has no daily cap or pause flag.

## Validation and pending activation

114 desktop tests and 5 service tests pass, including consent gating, encrypted-store
hooks, session-independent credentials, revocation, D1-compatible SQL quotas and an
end-to-end simulated device -> service -> provider path. Provider keys are fake in
these tests. Windows DPAPI and desktop behavior still need real-device verification. Live checks
ran only after the user explicitly approved public access.

Live HTTP validation passed after publication: anonymous device registration returned
200, device status reported connected, Mistral returned a real response, the downloaded
0.10 installer matched the release hash/size, and revoking the test credential made
subsequent status requests return 401. No API or device credential was logged. Windows
UI/DPAPI and the installer handoff still require real-device validation.

The installed 0.9 updater retains its original private feed URL. It works with an
existing authenticated session, but signed-out users need the public 0.10 installer
once. From 0.10 onward, update checks/downloads require no account.
