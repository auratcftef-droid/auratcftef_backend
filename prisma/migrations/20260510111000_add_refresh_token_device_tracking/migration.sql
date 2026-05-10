ALTER TABLE "refresh_tokens" ADD COLUMN IF NOT EXISTS "deviceId" TEXT;
ALTER TABLE "refresh_tokens" ADD COLUMN IF NOT EXISTS "deviceType" TEXT;
ALTER TABLE "refresh_tokens" ADD COLUMN IF NOT EXISTS "lastActivityRoute" TEXT;
ALTER TABLE "refresh_tokens" ADD COLUMN IF NOT EXISTS "lastUsedAt" TIMESTAMP(3);
ALTER TABLE "refresh_tokens" ADD COLUMN IF NOT EXISTS "userAgent" TEXT;

CREATE INDEX IF NOT EXISTS "refresh_tokens_userId_idx" ON "refresh_tokens"("userId");
CREATE INDEX IF NOT EXISTS "refresh_tokens_userId_deviceId_idx" ON "refresh_tokens"("userId", "deviceId");
