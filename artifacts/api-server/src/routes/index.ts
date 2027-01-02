import codingAgentRouter from "./coding-agent";
import workspaceRouter from "./workspace";
import remindersRouter from "./reminders";
import bylawsRouter from "./bylaws";
import { Router, type IRouter } from "express";
import healthRouter from "./health";
import assistantRouter from "./assistant";
import memoryRouter from "./memory";
import conversationRouter from "./conversations";
import runsRouter from "./runs";
import recordsRouter from "./records";
import integrationsRouter, { googleCallbackRouter } from "./integrations";
import browserRouter from "./browser";

const publicRouter: IRouter = Router();
publicRouter.use(healthRouter);
// Google redirects the browser here after consent; protected by one-time state + PKCE.
publicRouter.use(googleCallbackRouter);

const protectedRouter: IRouter = Router();
protectedRouter.use(workspaceRouter);
protectedRouter.use(codingAgentRouter);
protectedRouter.use(remindersRouter);
protectedRouter.use(bylawsRouter);
protectedRouter.use(assistantRouter);
protectedRouter.use(memoryRouter);
protectedRouter.use(runsRouter);
protectedRouter.use(recordsRouter);
protectedRouter.use(integrationsRouter);
protectedRouter.use(browserRouter);
protectedRouter.use("/conversations", conversationRouter);

export { publicRouter as publicApiRouter, protectedRouter as protectedApiRouter };
