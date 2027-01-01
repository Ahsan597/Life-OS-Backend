const aiReportService = require("../services/aiReport.service");

async function overview(req, res) {
  res.status(200).json(await aiReportService.getOverview(req.user.id));
}

async function requestReport(req, res) {
  try {
    const { report, created } = await aiReportService.requestReport(
      req.user.id,
      req.params.period,
      req.body
    );
    res.status(created ? 201 : 200).json({ report });
  } catch (err) {
    // The provider's own rate limit: tell the client when it lifts.
    if (err.retryAfterSeconds) res.set("Retry-After", String(err.retryAfterSeconds));
    throw err;
  }
}

module.exports = { overview, requestReport };
