import { Router, type IRouter, type Request, type Response } from "express";
import {
  ClearMemoriesResponse,
  CreateMemoryBody,
  CreateMemoryResponse,
  DeleteMemoryParams,
  ListMemoriesQueryParams,
  ListMemoriesResponse,
  UpdateMemoryBody,
  UpdateMemoryParams,
  ArchiveMemoryBody,
  ArchiveMemoryParams,
  ArchiveMemoryResponse,
  UpdateMemoryResponse,
} from "@workspace/api-zod";
import type { AuthenticatedRequest } from "../middlewares/auth";
import {
  createPersistentMemoryStore,
  memoryOwnerKeyFor,
  MemoryInputError,
  MemoryNotFoundError,
  type MemoryRecord,
} from "../services/memory";

const router: IRouter = Router();
// Each request works only with the memories of the client that made it.
function memoryStoreFor(req: Request) {
  return createPersistentMemoryStore(memoryOwnerKeyFor((req as AuthenticatedRequest).auth?.clientId));
}

function toResponse(memory: MemoryRecord) {
  return {
    id: memory.id,
    content: memory.content,
    category: memory.category,
    projectContext: memory.projectContext,
    importance: memory.importance,
    createdAt: memory.createdAt.toISOString(),
    updatedAt: memory.updatedAt.toISOString(),
    archivedAt: memory.archivedAt?.toISOString() ?? null,
    source: memory.source ?? null,
  };
}

function reportStorageFailure(req: Request, res: Response) {
  req.log.error("Long-term memory storage is unavailable");
  res.status(503).json({
    error: "Long-term memory is temporarily unavailable. Please try again.",
  });
}

router.get("/memory", async (req, res): Promise<void> => {
  const parsed = ListMemoriesQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Please send valid memory filters." });
    return;
  }

  try {
    const memories = await memoryStoreFor(req).getAll({
      query: parsed.data.query,
      category: parsed.data.category,
      // Read literally: the generated parser would coerce "false" to true.
      includeArchived: req.query.includeArchived === "true",
    });
    res.json(ListMemoriesResponse.parse(memories.map(toResponse)));
  } catch (error) {
    reportStorageFailure(req, res);
  }
});

router.post("/memory", async (req, res): Promise<void> => {
  const parsed = CreateMemoryBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Please provide memory content and valid memory metadata.",
    });
    return;
  }

  try {
    const { memory, created } = await memoryStoreFor(req).remember({ ...parsed.data, source: "panel" });
    res.status(created ? 201 : 200).json(CreateMemoryResponse.parse(toResponse(memory)));
  } catch (error) {
    if (error instanceof MemoryInputError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    reportStorageFailure(req, res);
  }
});

router.delete("/memory/clear", async (req, res): Promise<void> => {
  try {
    const deletedCount = await memoryStoreFor(req).clear();
    res.json(ClearMemoriesResponse.parse({ deletedCount }));
  } catch (error) {
    reportStorageFailure(req, res);
  }
});

router.patch("/memory/:id", async (req, res): Promise<void> => {
  const path = UpdateMemoryParams.safeParse(req.params);
  const parsed = UpdateMemoryBody.safeParse(req.body);
  if (!path.success || !parsed.success || Object.keys(parsed.data).length === 0) {
    res.status(400).json({ error: "Please provide a valid memory update." });
    return;
  }

  try {
    const memory = await memoryStoreFor(req).update(path.data.id, parsed.data);
    res.json(UpdateMemoryResponse.parse(toResponse(memory)));
  } catch (error) {
    if (error instanceof MemoryInputError || error instanceof MemoryNotFoundError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    reportStorageFailure(req, res);
  }
});

router.post("/memory/:id/archive", async (req, res): Promise<void> => {
  const path = ArchiveMemoryParams.safeParse(req.params);
  const parsed = ArchiveMemoryBody.safeParse(req.body);
  if (!path.success || !parsed.success) {
    res.status(400).json({ error: "Send a valid memory id and { \"archived\": true|false }." });
    return;
  }
  try {
    const memory = await memoryStoreFor(req).setArchived(path.data.id, parsed.data.archived);
    res.json(ArchiveMemoryResponse.parse(toResponse(memory)));
  } catch (error) {
    if (error instanceof MemoryNotFoundError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    reportStorageFailure(req, res);
  }
});

router.delete("/memory/:id", async (req, res): Promise<void> => {
  const path = DeleteMemoryParams.safeParse(req.params);
  if (!path.success) {
    res.status(400).json({ error: "Please provide a valid memory ID." });
    return;
  }

  try {
    await memoryStoreFor(req).delete(path.data.id);
    res.status(204).send();
  } catch (error) {
    if (error instanceof MemoryNotFoundError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    reportStorageFailure(req, res);
  }
});

export default router;