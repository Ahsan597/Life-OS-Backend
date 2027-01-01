const { z } = require("zod");
const { REPORT_PERIODS } = require("../services/ai/reportPeriods");

const reportParamsSchema = z.object({ period: z.enum(REPORT_PERIODS) });

// `regenerate` replaces the saved report, at the cost of a new AI call.
const requestReportSchema = z.object({ regenerate: z.boolean().default(false) });

module.exports = { reportParamsSchema, requestReportSchema };
