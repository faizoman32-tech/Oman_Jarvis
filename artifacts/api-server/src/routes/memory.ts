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
  UpdateMemoryResponse,
} from "@workspace/api-zod";
import {
  createPersistentMemoryStore,
  MemoryInputError,
  MemoryNotFoundError,
  type MemoryRecord,
} from "../services/memory";

const router: IRouter = Router();
const memoryStore = createPersistentMemoryStore();

function toResponse(memory: MemoryRecord) {
  return {
    id: memory.id,
    content: memory.content,
    category: memory.category,
    projectContext: memory.projectContext,
    importance: memory.importance,
    createdAt: memory.createdAt.toISOString(),
    updatedAt: memory.updatedAt.toISOString(),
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
    const memories = await memoryStore.getAll({
      query: parsed.data.query,
      category: parsed.data.category,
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
    const memory = await memoryStore.create(parsed.data);
    res.status(201).json(CreateMemoryResponse.parse(toResponse(memory)));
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
    const deletedCount = await memoryStore.clear();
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
    const memory = await memoryStore.update(path.data.id, parsed.data);
    res.json(UpdateMemoryResponse.parse(toResponse(memory)));
  } catch (error) {
    if (error instanceof MemoryInputError || error instanceof MemoryNotFoundError) {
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
    await memoryStore.delete(path.data.id);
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