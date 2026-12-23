-- Drop the single-column index; the composite index below serves userId lookups too.
DROP INDEX "Batch_userId_idx";

-- CreateIndex
CREATE INDEX "Batch_userId_createdAt_id_idx" ON "Batch"("userId", "createdAt" DESC, "id" DESC);
