# Utopia device service

The desktop app never receives provider credentials. This service creates and revokes device credentials, applies per-device and global usage limits, and relays approved requests to the private Utopia service.

Before deploying this version:

1. Apply `drizzle/0000_devices.sql` to the service database.
2. Deploy with the existing `DB`, `RELAY_SECRET`, `SITE_SERVICE_TOKEN`, and `PRIVATE_SERVICE_ORIGIN` settings intact.

The service does not connect to or manage third-party webpage-monitoring services.
