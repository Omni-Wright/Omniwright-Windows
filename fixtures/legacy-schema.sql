-- CreateTable
CREATE TABLE "Conversation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "title" TEXT NOT NULL DEFAULT 'New conversation',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "favorite" BOOLEAN NOT NULL DEFAULT false
);

-- CreateTable
CREATE TABLE "Message" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "conversationId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "providerId" TEXT,
    "modelId" TEXT,
    "category" TEXT,
    "routingReason" TEXT,
    "status" TEXT NOT NULL DEFAULT 'complete',
    "errorCode" TEXT,
    "providerConversationId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Message_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "RoutingPreference" (
    "category" TEXT NOT NULL PRIMARY KEY,
    "preferredProvider" TEXT NOT NULL
);

-- CreateTable
CREATE TABLE "ProviderConfiguration" (
    "providerId" TEXT NOT NULL PRIMARY KEY,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lastVerifiedStatus" TEXT NOT NULL DEFAULT 'unverified',
    "lastSuccessfulAt" DATETIME,
    "dailyLimit" INTEGER NOT NULL DEFAULT 100
);

-- CreateTable
CREATE TABLE "AppSettings" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'local',
    "defaultProvider" TEXT NOT NULL DEFAULT 'openai',
    "fallbackEnabled" BOOLEAN NOT NULL DEFAULT true,
    "confirmFallback" BOOLEAN NOT NULL DEFAULT true,
    "dailyLimit" INTEGER NOT NULL DEFAULT 100,
    "contextChars" INTEGER NOT NULL DEFAULT 24000,
    "timeoutSeconds" INTEGER NOT NULL DEFAULT 180,
    "onboardingComplete" BOOLEAN NOT NULL DEFAULT false
);

-- CreateTable
CREATE TABLE "ExecutionLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "messageId" TEXT,
    "provider" TEXT NOT NULL,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" DATETIME,
    "durationMs" INTEGER,
    "outcome" TEXT NOT NULL DEFAULT 'running',
    "errorCode" TEXT,
    "tokenUsage" TEXT,
    CONSTRAINT "ExecutionLog_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "Message_conversationId_createdAt_idx" ON "Message"("conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "ExecutionLog_startedAt_provider_idx" ON "ExecutionLog"("startedAt", "provider");
