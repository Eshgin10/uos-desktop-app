CREATE TABLE context_monitors (
  monitor_id text PRIMARY KEY NOT NULL,
  device_id text NOT NULL,
  receiver_hash text UNIQUE NOT NULL,
  webhook_secret text NOT NULL,
  name text NOT NULL,
  url text NOT NULL,
  created_at text NOT NULL
);
--> statement-breakpoint
CREATE INDEX context_monitors_device_idx ON context_monitors (device_id, created_at);
--> statement-breakpoint
CREATE TABLE context_events (
  event_id text PRIMARY KEY NOT NULL,
  monitor_id text NOT NULL,
  device_id text NOT NULL,
  title text NOT NULL,
  summary text NOT NULL,
  url text,
  detected_at text NOT NULL,
  received_at text NOT NULL,
  delivered_at text
);
--> statement-breakpoint
CREATE INDEX context_events_pending_idx ON context_events (device_id, delivered_at, detected_at);
