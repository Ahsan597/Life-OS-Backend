const prisma = require("../config/prisma");

const keyOf = (userId, period, periodStart) => ({
  userId_period_periodStart: { userId, period, periodStart },
});

function findOne(userId, period, periodStart) {
  return prisma.aiReport.findUnique({ where: keyOf(userId, period, periodStart) });
}

// Regenerating a report replaces the saved one.
function save({ userId, period, periodStart, ...data }) {
  return prisma.aiReport.upsert({
    where: keyOf(userId, period, periodStart),
    create: { userId, period, periodStart, ...data },
    update: data,
  });
}

module.exports = { findOne, save };
