CREATE TABLE "jarvis_agent_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_key" text NOT NULL,
	"conversation_id" uuid,
	"client_request_id" text,
	"status" text DEFAULT 'running' NOT NULL,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reply" text,
	"error" text,
	"approval_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "jarvis_agent_runs_owner_request_idx" ON "jarvis_agent_runs" USING btree ("owner_key","client_request_id");
--> statement-breakpoint
CREATE INDEX "jarvis_agent_runs_owner_conversation_idx" ON "jarvis_agent_runs" USING btree ("owner_key","conversation_id","created_at");
--> statement-breakpoint
CREATE INDEX "jarvis_agent_runs_status_idx" ON "jarvis_agent_runs" USING btree ("status");
