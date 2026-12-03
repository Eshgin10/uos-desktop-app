# Utopia device service

This Cloudflare Worker is the standalone Utopia backend. It creates and revokes anonymous device credentials, applies per-device and global AI quotas, and calls NVIDIA Mistral, Exa, and ElevenLabs directly from encrypted Worker secrets. Provider credentials never reach the desktop app or GitHub.

Bind a D1 database as `DB`, apply `drizzle/0000_devices.sql`, then configure the secrets listed in `.env.example`. The old ChatGPT Sites relay settings are not used.
