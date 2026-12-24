CREATE TABLE "DownloadCampaign" (
    "id" INTEGER NOT NULL PRIMARY KEY,
    "store" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "startAt" TEXT,
    "endAt" TEXT,
    "syncedAt" DATETIME NOT NULL
);
CREATE TABLE "DownloadCampaignGame" (
    "campaignId" INTEGER NOT NULL,
    "gameId" INTEGER NOT NULL,
    "contents" TEXT NOT NULL,
    PRIMARY KEY ("campaignId", "gameId"),
    CONSTRAINT "DownloadCampaignGame_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "DownloadCampaign" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "DownloadCampaignGame_gameId_idx" ON "DownloadCampaignGame"("gameId");
