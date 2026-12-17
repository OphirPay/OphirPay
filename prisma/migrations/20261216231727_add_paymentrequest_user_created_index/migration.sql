-- DropIndex
DROP INDEX "PaymentRequest_userId_idx";

-- CreateIndex
CREATE INDEX "PaymentRequest_userId_createdAt_idx" ON "PaymentRequest"("userId", "createdAt" DESC);
