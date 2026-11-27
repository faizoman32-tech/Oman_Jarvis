import express, { Router, type IRouter, type Request, type Response } from "express";
import { and, eq, inArray } from "drizzle-orm";
import {
  applicationsTable,
  companiesTable,
  db,
  employeesTable,
  tasksTable,
  type Application,
  type Company,
  type DocumentRecord,
  type Employee,
  type MemoryEventEntity,
  type Task,
} from "@workspace/db";
import type { AuthenticatedRequest } from "../middlewares/auth";
import { memoryOwnerKeyFor } from "../services/memory";
import {
  OperationalStore,
  RecordInputError,
  RecordInUseError,
  RecordNotFoundError,
  type RecordKind,
} from "../services/records";
import { DocumentStore, MAX_DOCUMENT_BYTES } from "../services/documents";
import { MAX_RETENTION_DAYS } from "../services/documents/storage";
import { RecallService, recallCategoryValues, type RecallCategory } from "../services/recall";

const KINDS: Record<string, RecordKind | "document"> = {
  companies: "company",
  employees: "employee",
  applications: "application",
  tasks: "task",
  documents: "document",
};
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Field = { label: string; value: string };
type Related = { kind: string; id: string; label: string };
export type RecordView = {
  id: string;
  kind: RecordKind | "document";
  title: string;
  status: string | null;
  fields: Field[];
  related: Related[];
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

function scopeOf(req: Request) {
  const clientId = (req as AuthenticatedRequest).auth?.clientId;
  return { ownerKey: memoryOwnerKeyFor(clientId), clientOwnerKey: clientId ?? "anonymous" };
}

function fields(pairs: Array<[string, unknown]>): Field[] {
  return pairs
    .filter(([, value]) => value !== null && value !== undefined && value !== "" && !(Array.isArray(value) && value.length === 0))
    .map(([label, value]) => ({ label, value: Array.isArray(value) ? value.join(", ") : String(value) }));
}

/** Names of linked companies/employees/applications/tasks, looked up once per page. */
async function relatedNames(ownerKey: string, rows: Array<Partial<Record<"companyId" | "employeeId" | "applicationId" | "taskId", string | null>>>) {
  const ids = (key: "companyId" | "employeeId" | "applicationId" | "taskId") =>
    [...new Set(rows.map((row) => row[key]).filter((id): id is string => Boolean(id)))];
  const [companies, employees, applications, tasks] = await Promise.all([
    ids("companyId").length ? db.select({ id: companiesTable.id, name: companiesTable.name }).from(companiesTable).where(and(eq(companiesTable.ownerKey, ownerKey), inArray(companiesTable.id, ids("companyId")))) : [],
    ids("employeeId").length ? db.select({ id: employeesTable.id, name: employeesTable.fullName }).from(employeesTable).where(and(eq(employeesTable.ownerKey, ownerKey), inArray(employeesTable.id, ids("employeeId")))) : [],
    ids("applicationId").length ? db.select({ id: applicationsTable.id, kind: applicationsTable.kind, authority: applicationsTable.authority }).from(applicationsTable).where(and(eq(applicationsTable.ownerKey, ownerKey), inArray(applicationsTable.id, ids("applicationId")))) : [],
    ids("taskId").length ? db.select({ id: tasksTable.id, title: tasksTable.title }).from(tasksTable).where(and(eq(tasksTable.ownerKey, ownerKey), inArray(tasksTable.id, ids("taskId")))) : [],
  ]);
  const names = new Map<string, string>();
  for (const row of companies) names.set(row.id, row.name);
  for (const row of employees) names.set(row.id, row.name);
  for (const row of applications) names.set(row.id, `${row.authority} ${row.kind}`);
  for (const row of tasks) names.set(row.id, row.title);
  return (row: Partial<Record<"companyId" | "employeeId" | "applicationId" | "taskId", string | null>>): Related[] =>
    ([["company", row.companyId], ["employee", row.employeeId], ["application", row.applicationId], ["task", row.taskId]] as const)
      .filter(([, id]) => Boolean(id))
      .map(([kind, id]) => ({ kind, id: id!, label: names.get(id!) ?? "(not found)" }));
}

function base(kind: RecordView["kind"], row: { id: string; archivedAt: Date | null; createdAt: Date; updatedAt: Date }) {
  return { id: row.id, kind, archivedAt: row.archivedAt?.toISOString() ?? null, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}

async function toViews(ownerKey: string, kind: RecordView["kind"], rows: Array<Company | Employee | Application | Task | DocumentRecord>): Promise<RecordView[]> {
  const related = await relatedNames(ownerKey, rows as Array<Partial<Record<"companyId" | "employeeId" | "applicationId" | "taskId", string | null>>>);
  return rows.map((row) => {
    switch (kind) {
      case "company": {
        const r = row as Company;
        return { ...base(kind, r), title: r.name, status: null, related: [], fields: fields([["Trade licence", r.tradeLicenceNumber], ["Licence expiry", r.tradeLicenceExpiry], ["Notes", r.notes]]) };
      }
      case "employee": {
        const r = row as Employee;
        return { ...base(kind, r), title: r.fullName, status: null, related: related(r), fields: fields([["Position", r.position], ["Visa expiry", r.visaExpiry], ["Emirates ID expiry", r.emiratesIdExpiry], ["Labour card expiry", r.labourCardExpiry], ["Notes", r.notes]]) };
      }
      case "application": {
        const r = row as Application;
        return { ...base(kind, r), title: `${r.authority} ${r.kind}`, status: r.status, related: related(r), fields: fields([["Reference", r.referenceNumber], ["Submitted", r.submittedOn], ["Decided", r.decidedOn], ["Rejection reason", r.rejectionReason], ["Notes", r.notes]]) };
      }
      case "task": {
        const r = row as Task;
        return { ...base(kind, r), title: r.title, status: r.status, related: related(r), fields: fields([["Description", r.description], ["Assignee", r.assignee], ["Deadline", r.deadline], ["Pending", r.pendingActions], ["Done", r.completedActions], ["Last error", r.lastError]]) };
      }
      case "document": {
        const r = row as DocumentRecord;
        return {
          ...base(kind, r), title: r.filename, status: r.extractionStatus, related: related(r),
          fields: fields([
            ["Type", r.mimeType], ["Size", `${Math.ceil(r.sizeBytes / 1024)} KB`], ["Source", r.source],
            ["Category", (r.intelligence as { classification?: { label?: string } } | null)?.classification?.label ?? null],
            ["Sensitivity", (r.intelligence as { classification?: { sensitivity?: string } } | null)?.classification?.sensitivity ?? null],
            ["Text kept until", r.retainUntil ? r.retainUntil.toISOString().slice(0, 10) : (r.extractedText ? "Until you remove it" : null)],
            ["Text source",(r.intelligence as { textOrigin?: string } | null)?.textOrigin === "ocr" ? "OCR from an image (check spelling and numbers)" : (r.intelligence as { textOrigin?: string } | null)?.textOrigin === "text" ? "Text in the file" : null],
            ["Extraction problem", r.extractionError],
            ["Extracted text (from the file)", r.extractedText ? `${r.extractedText.slice(0, 600)}${r.extractedText.length > 600 ? "…" : ""}` : null],
            ["AI interpretation (may be wrong)", r.aiSummary],
          ]),
        };
      }
    }
  });
}

function fail(req: Request, res: Response, error: unknown): void {
  if (error instanceof RecordInputError || error instanceof RecordNotFoundError || error instanceof RecordInUseError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  req.log.warn({ errorName: error instanceof Error ? error.name : "unknown" }, "Record storage failed");
  res.status(503).json({ error: "Long-term memory is temporarily unavailable. Please try again." });
}

function kindOf(req: Request, res: Response): RecordKind | "document" | undefined {
  const kind = KINDS[String(req.params.kind)];
  if (!kind) res.status(404).json({ error: "Unknown record type." });
  return kind;
}

function idOf(req: Request, res: Response): string | undefined {
  const id = String(req.params.id ?? "");
  if (!UUID_PATTERN.test(id)) {
    res.status(400).json({ error: "A valid record id is required." });
    return undefined;
  }
  return id;
}

/** Field names a correction may change, per kind. Required identity fields come from the stored record. */
const CORRECTABLE: Record<RecordKind, string[]> = {
  company: ["name", "tradeLicenceNumber", "tradeLicenceExpiry", "notes"],
  employee: ["fullName", "position", "visaExpiry", "emiratesIdExpiry", "labourCardExpiry", "notes"],
  application: ["kind", "authority", "referenceNumber", "status", "submittedOn", "decidedOn", "rejectionReason", "notes"],
  task: ["title", "description", "status", "assignee", "deadline", "lastError"],
};

export function createRecordsRouter(): IRouter {
  const router: IRouter = Router();
  const stores = (req: Request) => {
    const scope = scopeOf(req);
    const source = { ownerKey: scope.ownerKey, source: "panel" };
    return { scope, records: new OperationalStore(source), documents: new DocumentStore(source) };
  };

  router.get("/recall", async (req, res): Promise<void> => {
    const { scope } = stores(req);
    const categories = typeof req.query.categories === "string"
      ? req.query.categories.split(",").filter((value): value is RecallCategory => (recallCategoryValues as readonly string[]).includes(value))
      : undefined;
    try {
      const result = await new RecallService({ memoryOwnerKey: scope.ownerKey, clientOwnerKey: scope.clientOwnerKey }).recall({
        ...(typeof req.query.query === "string" ? { query: req.query.query } : {}),
        ...(categories?.length ? { categories } : {}),
        limit: 25,
      });
      res.json(result.items.map(({ score: _score, ...item }) => item));
    } catch (error) {
      fail(req, res, error);
    }
  });

  router.get("/records/:kind", async (req, res): Promise<void> => {
    const kind = kindOf(req, res);
    if (!kind) return;
    const { scope, records, documents } = stores(req);
    const filters = {
      ...(typeof req.query.query === "string" && req.query.query.trim() ? { query: req.query.query.trim().slice(0, 200) } : {}),
      ...(typeof req.query.status === "string" && req.query.status ? { status: req.query.status } : {}),
      includeArchived: req.query.includeArchived === "true",
      limit: Number(req.query.limit) || 50,
      offset: Number(req.query.offset) || 0,
    };
    try {
      const rows = kind === "document" ? await documents.list(filters) : await records.list(kind, filters);
      res.json(await toViews(scope.ownerKey, kind, rows));
    } catch (error) {
      fail(req, res, error);
    }
  });

  router.get("/records/:kind/:id", async (req, res): Promise<void> => {
    const kind = kindOf(req, res);
    const id = kind && idOf(req, res);
    if (!kind || !id) return;
    const { scope, records, documents } = stores(req);
    try {
      const row = kind === "document" ? await documents.get(id) : await records.get(kind, id);
      res.json((await toViews(scope.ownerKey, kind, [row]))[0]);
    } catch (error) {
      fail(req, res, error);
    }
  });

  router.get("/records/:kind/:id/history", async (req, res): Promise<void> => {
    const kind = kindOf(req, res);
    const id = kind && idOf(req, res);
    if (!kind || !id) return;
    try {
      const events = await stores(req).records.history(kind as MemoryEventEntity, id);
      res.json(events.map((event) => ({ id: event.id, action: event.action, changes: event.changes, note: event.note, source: event.source, createdAt: event.createdAt.toISOString() })));
    } catch (error) {
      fail(req, res, error);
    }
  });

  router.post("/records/:kind", async (req, res): Promise<void> => {
    const kind = kindOf(req, res);
    if (!kind) return;
    if (kind === "document") {
      res.status(400).json({ error: "Upload documents with POST /api/documents." });
      return;
    }
    const { scope, records } = stores(req);
    try {
      const saved = kind === "company" ? await records.saveCompany(req.body)
        : kind === "employee" ? await records.saveEmployee(req.body)
        : kind === "application" ? await records.saveApplication(req.body)
        : await records.saveTask(req.body);
      res.status(saved.created ? 201 : 200).json({ record: (await toViews(scope.ownerKey, kind, [saved.record]))[0], created: saved.created, changes: saved.changes });
    } catch (error) {
      fail(req, res, error);
    }
  });

  /** What a document is connected to: projects, goals, decisions, events, memories and other documents. */
  router.get("/documents/:id/links", async (req, res): Promise<void> => {
    const id = idOf(req, res);
    if (!id) return;
    const { documents } = stores(req);
    try {
      res.json({ links: await documents.links(id) });
    } catch (error) {
      fail(req, res, error);
    }
  });

  router.post("/documents/:id/links", async (req, res): Promise<void> => {
    const id = idOf(req, res);
    if (!id) return;
    const { documents } = stores(req);
    try {
      res.status(201).json({ links: await documents.addLink(id, req.body) });
    } catch (error) {
      fail(req, res, error);
    }
  });

  router.delete("/documents/:id/links/:linkId", async (req, res): Promise<void> => {
    const id = idOf(req, res);
    const linkId = String(req.params.linkId ?? "");
    if (!id) return;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(linkId)) {
      res.status(400).json({ error: "That is not a link id." });
      return;
    }
    const { documents } = stores(req);
    try {
      res.json({ links: await documents.removeLink(id, linkId) });
    } catch (error) {
      fail(req, res, error);
    }
  });

  /** The owner sets how long a document's text is kept: a number of days, or null to keep it until removed. */
  router.post("/documents/:id/retention", async (req, res): Promise<void> => {
    const id = idOf(req, res);
    if (!id) return;
    const { scope, documents } = stores(req);
    const body = req.body as { retentionDays?: unknown } | undefined;
    const days = body?.retentionDays;
    if (days !== null && (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > MAX_RETENTION_DAYS)) {
      res.status(400).json({ error: `retentionDays must be a whole number from 1 to ${MAX_RETENTION_DAYS}, or null to keep the text until it is removed.` });
      return;
    }
    try {
      const document = await documents.setRetention(id, days);
      res.json((await toViews(scope.ownerKey, "document", [document]))[0]);
    } catch (error) {
      fail(req, res, error);
    }
  });

  /** The owner stops keeping a document's text. The file's record and its history remain. */
  router.post("/documents/:id/clear-text", async (req, res): Promise<void> => {
    const id = idOf(req, res);
    if (!id) return;
    const { scope, documents } = stores(req);
    try {
      const document = await documents.clearText(id);
      res.json((await toViews(scope.ownerKey, "document", [document]))[0]);
    } catch (error) {
      fail(req, res, error);
    }
  });

  /** Corrects stored fields. The previous values stay in the history. */
  router.patch("/records/:kind/:id", async (req, res): Promise<void> => {
    const kind = kindOf(req, res);
    const id = kind && idOf(req, res);
    if (!kind || !id) return;
    const { scope, records, documents } = stores(req);
    try {
      if (kind === "document") {
        const document = await documents.link(id, req.body);
        res.json((await toViews(scope.ownerKey, kind, [document]))[0]);
        return;
      }
      const body = (req.body && typeof req.body === "object" && !Array.isArray(req.body)) ? req.body as Record<string, unknown> : {};
      const unknown = Object.keys(body).filter((key) => !CORRECTABLE[kind].includes(key));
      if (unknown.length > 0 || Object.keys(body).length === 0) {
        res.status(400).json({ error: unknown.length ? `These fields cannot be corrected here: ${unknown.join(", ")}.` : "Nothing to correct." });
        return;
      }
      const current = await records.get(kind, id);
      const identity = kind === "company" ? { name: (current as Company).name }
        : kind === "employee" ? { fullName: (current as Employee).fullName }
        : kind === "application" ? { kind: (current as Application).kind, authority: (current as Application).authority }
        : { title: (current as Task).title };
      const input = { ...identity, ...body, id };
      const corrector = new OperationalStore({ ownerKey: scope.ownerKey, source: "panel:correction" });
      const saved = kind === "company" ? await corrector.saveCompany(input)
        : kind === "employee" ? await corrector.saveEmployee(input)
        : kind === "application" ? await corrector.saveApplication(input)
        : await corrector.saveTask(input);
      res.json({ record: (await toViews(scope.ownerKey, kind, [saved.record]))[0], changes: saved.changes });
    } catch (error) {
      fail(req, res, error);
    }
  });

  router.post("/records/:kind/:id/archive", async (req, res): Promise<void> => {
    const kind = kindOf(req, res);
    const id = kind && idOf(req, res);
    if (!kind || !id) return;
    const archived = (req.body as { archived?: unknown } | undefined)?.archived;
    if (typeof archived !== "boolean") {
      res.status(400).json({ error: "Send { \"archived\": true } or { \"archived\": false }." });
      return;
    }
    try {
      await stores(req).records.setArchived(kind, id, archived);
      res.json({ id, archived });
    } catch (error) {
      fail(req, res, error);
    }
  });

  /** Permanent deletion needs ?confirm=true; history is kept. */
  router.delete("/records/:kind/:id", async (req, res): Promise<void> => {
    const kind = kindOf(req, res);
    const id = kind && idOf(req, res);
    if (!kind || !id) return;
    if (req.query.confirm !== "true") {
      res.status(400).json({ error: "Deleting is permanent. Repeat the request with ?confirm=true, or archive instead." });
      return;
    }
    try {
      await stores(req).records.delete(kind, id);
      res.status(204).end();
    } catch (error) {
      fail(req, res, error);
    }
  });

  router.post("/documents", express.json({ limit: Math.ceil(MAX_DOCUMENT_BYTES * 1.4) + 4096 }), async (req, res): Promise<void> => {
    const { scope, documents } = stores(req);
    try {
      const saved = await documents.register(req.body);
      res.status(saved.created ? 201 : 200).json({ record: (await toViews(scope.ownerKey, "document", [saved.document]))[0], created: saved.created });
    } catch (error) {
      fail(req, res, error);
    }
  });

  return router;
}

export default createRecordsRouter();
