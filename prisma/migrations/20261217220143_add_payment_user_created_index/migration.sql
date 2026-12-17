-- Drop the single-column index; the composite index below serves userId lookups too.
DROP INDEX "Payment_userId_idx";

-- CreateIndex
CREATE INDEX "Payment_userId_createdAt_id_idx" ON "Payment"("userId", "createdAt" DESC, "id" DESC);
