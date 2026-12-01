// 中转服务路由（挂 /api/relays）：状态列表 / 启动 / 停止
import { Router } from "express";
import { createRelayManager, DEFAULT_SERVICES_PATH } from "./relayManager.js";

export function createRelaysRouter(servicesPath = DEFAULT_SERVICES_PATH): Router {
  const router = Router();
  const mgr = createRelayManager(servicesPath);

  router.get("/", async (_req, res) => {
    res.json(await mgr.status());
  });

  router.post("/:id/start", async (req, res) => {
    res.json(await mgr.start(req.params.id));
  });

  router.post("/:id/stop", async (req, res) => {
    res.json(await mgr.stop(req.params.id));
  });

  return router;
}
