--> A connection is a Google account rather than a Drive link from here. An
--> account connected for Gmail, Calendar or Sheets alone has no backups
--> folder, and one is created the first time Drive is granted instead of at
--> connect time.
ALTER TABLE "google_connections" ALTER COLUMN "drive_folder_id" DROP NOT NULL;--> statement-breakpoint
--> Which services the install uses, as distinct from the scopes Google
--> granted. The default backfills every existing row as Drive-only, which is
--> exactly what they were: before this migration a connection could not be
--> created without the drive.file scope.
ALTER TABLE "google_connections" ADD COLUMN "services_enabled" jsonb DEFAULT '["drive"]'::jsonb NOT NULL;
