CREATE TABLE "jarvis_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trace_id" uuid NOT NULL,
	"tool_name" text NOT NULL,
	"permission" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"fingerprint" text NOT NULL,
	"validated_input" jsonb NOT NULL,
	"preview" jsonb NOT NULL,
	"continuation" jsonb NOT NULL,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"approved_at" timestamp with time zone,
	"executed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "jarvis_approvals_status_expiry_idx" ON "jarvis_approvals" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "jarvis_approvals_trace_idx" ON "jarvis_approvals" USING btree ("trace_id");
