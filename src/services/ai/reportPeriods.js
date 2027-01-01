/**
 * Which days a report covers. Pure. Reports only ever cover finished periods
 * (never today), so a saved one doesn't go out of date as the day goes on.
 */
const { addDays, weekStart } = require("../../utils/dateUtils");

const REPORT_PERIODS = ["daily", "weekly", "monthly"];

const monthStart = (date) => `${date.slice(0, 7)}-01`;

/**
 * @param {"daily"|"weekly"|"monthly"} period
 * @param {string} today the user's current logical date
 * @returns {{from: string, to: string, previous: {from: string, to: string}}}
 *   the last finished day / ISO week / calendar month, and what to compare it
 *   with: the 7 days before for daily, otherwise the previous week or month
 */
function resolveReportRange(period, today) {
  if (period === "daily") {
    const day = addDays(today, -1);
    return { from: day, to: day, previous: { from: addDays(day, -7), to: addDays(day, -1) } };
  }
  if (period === "weekly") {
    const from = addDays(weekStart(today), -7);
    return {
      from,
      to: addDays(from, 6),
      previous: { from: addDays(from, -7), to: addDays(from, -1) },
    };
  }
  const to = addDays(monthStart(today), -1);
  const from = monthStart(to);
  const previousTo = addDays(from, -1);
  return { from, to, previous: { from: monthStart(previousTo), to: previousTo } };
}

module.exports = { REPORT_PERIODS, resolveReportRange };
