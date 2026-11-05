CREATE TABLE "jarvis_conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "jarvis_conversations_title_idx" ON "jarvis_conversations" USING btree ("title");
--> statement-breakpoint
CREATE INDEX "jarvis_conversations_updated_at_idx" ON "jarvis_conversations" USING btree ("updated_at");
--> statement-breakpoint
CREATE TABLE "jarvis_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "jarvis_messages_conversation_id_idx" ON "jarvis_messages" USING btree ("conversation_id");
