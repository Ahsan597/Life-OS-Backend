const express = require("express");
const aiController = require("../controllers/ai.controller");
const validateRequest = require("../middlewares/validateRequest");
const authGuard = require("../middlewares/authGuard");
const { aiReportLimiter } = require("../middlewares/rateLimiter");
const { reportParamsSchema, requestReportSchema } = require("../validators/ai.validators");

const router = express.Router();

router.use(authGuard);

router.get("/reports", aiController.overview);
router.post(
  "/reports/:period",
  validateRequest(reportParamsSchema, "params"),
  validateRequest(requestReportSchema),
  aiReportLimiter,
  aiController.requestReport
);

module.exports = router;
