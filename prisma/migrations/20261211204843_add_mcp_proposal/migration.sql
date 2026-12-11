-- CreateEnum
CREATE TYPE "McpProposalKind" AS ENUM ('CREATE', 'UPDATE', 'DELETE', 'REIMBURSEMENT');

-- CreateEnum
CREATE TYPE "McpProposalStatus" AS ENUM ('PENDING', 'CONFIRMED', 'FAILED', 'EXPIRED');

-- CreateTable
CREATE TABLE "McpProposal" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "kind" "McpProposalKind" NOT NULL,
    "summary" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "McpProposalStatus" NOT NULL DEFAULT 'PENDING',
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "McpProposal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "McpProposal_groupId_status_idx" ON "McpProposal"("groupId", "status");
