-- CreateIndex: backs the per-user refund list query
-- (`where: { userId }, orderBy: { requestedAt: "desc" }`). The single-column
-- `userId` index is dropped below because a composite index whose leading
-- column is `userId` serves the same lookups.
CREATE INDEX "Refund_userId_requestedAt_idx" ON "Refund"("userId", "requestedAt" DESC);

-- DropIndex
DROP INDEX "Refund_userId_idx";
