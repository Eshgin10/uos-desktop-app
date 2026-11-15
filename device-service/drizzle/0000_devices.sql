CREATE TABLE devices (id text PRIMARY KEY NOT NULL, created_at text NOT NULL, revoked integer DEFAULT 0 NOT NULL);
--> statement-breakpoint
CREATE TABLE quotas (key text PRIMARY KEY NOT NULL, used integer DEFAULT 0 NOT NULL);
