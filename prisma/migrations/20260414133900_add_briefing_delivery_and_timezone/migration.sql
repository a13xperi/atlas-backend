-- Add timezone to BriefingPreference and create BriefingDelivery table for deduplication

-- Add timezone column with default UTC
ALTER TABLE "briefing_preferences" ADD COLUMN "timezone" TEXT NOT NULL DEFAULT 'UTC';

-- Create BriefingDelivery table
CREATE TABLE "briefing_deliveries" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "briefingId" TEXT,
    "channel" TEXT NOT NULL,
    "deliveredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "briefing_deliveries_pkey" PRIMARY KEY ("id")
);

-- Add foreign key to users
ALTER TABLE "briefing_deliveries" ADD CONSTRAINT "briefing_deliveries_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Add index for fast dedup lookups
CREATE INDEX "briefing_deliveries_userId_deliveredAt_idx" ON "briefing_deliveries"("userId", "deliveredAt");

-- Rollback:
-- DROP TABLE "briefing_deliveries";
-- ALTER TABLE "briefing_preferences" DROP COLUMN "timezone";
