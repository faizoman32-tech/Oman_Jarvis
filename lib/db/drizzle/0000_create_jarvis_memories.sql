CREATE TABLE "jarvis_memories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_key" text DEFAULT 'default-user' NOT NULL,
	"content" text NOT NULL,
	"category" text DEFAULT 'Other' NOT NULL,
	"project_context" text,
	"importance" integer DEFAULT 3 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "jarvis_memories_owner_updated_idx" ON "jarvis_memories" USING btree ("owner_key","updated_at");--> statement-breakpoint
CREATE INDEX "jarvis_memories_owner_category_idx" ON "jarvis_memories" USING btree ("owner_key","category");