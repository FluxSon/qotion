CREATE TABLE "workspace_templates" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"created_by" text NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"category" text DEFAULT 'Custom' NOT NULL,
	"icon" text DEFAULT '📄' NOT NULL,
	"cover" jsonb NOT NULL,
	"spec_json" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_templates_title_len" CHECK (char_length("workspace_templates"."title") BETWEEN 1 AND 300)
);
--> statement-breakpoint
CREATE TABLE "import_batches" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"team_id" text,
	"created_by" text NOT NULL,
	"source" text NOT NULL,
	"mode" text NOT NULL,
	"status" text NOT NULL,
	"root_page_id" text,
	"template_id" text,
	"created_page_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_collection_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_file_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"progress" jsonb DEFAULT '{"phase":"queued","done":0,"total":0}'::jsonb NOT NULL,
	"report" jsonb,
	"error" text,
	"staging_blob_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "import_batches_source_check" CHECK ("import_batches"."source" IN ('zip', 'notion-api')),
	CONSTRAINT "import_batches_mode_check" CHECK ("import_batches"."mode" IN ('pages', 'template')),
	CONSTRAINT "import_batches_status_check" CHECK ("import_batches"."status" IN ('pending', 'running', 'completed', 'failed', 'undone'))
);
--> statement-breakpoint
ALTER TABLE "workspace_templates" ADD CONSTRAINT "workspace_templates_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workspace_templates_workspace_idx" ON "workspace_templates" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "import_batches_workspace_created_idx" ON "import_batches" USING btree ("workspace_id","created_at");