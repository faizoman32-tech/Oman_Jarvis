import { Router, type IRouter } from "express";
import healthRouter from "./health";
import assistantRouter from "./assistant";
import memoryRouter from "./memory";
import conversationRouter from "./conversations";
import runsRouter from "./runs";

const publicRouter: IRouter = Router();
publicRouter.use(healthRouter);

const protectedRouter: IRouter = Router();
protectedRouter.use(assistantRouter);
protectedRouter.use(memoryRouter);
protectedRouter.use(runsRouter);
protectedRouter.use("/conversations", conversationRouter);

export { publicRouter as publicApiRouter, protectedRouter as protectedApiRouter };
