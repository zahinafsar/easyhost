/*
  Warnings:

  - A unique constraint covering the columns `[projectId,name]` on the table `buckets` will be added. If there are existing duplicate values, this will fail.
  - A unique constraint covering the columns `[projectId,name]` on the table `databases` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateEnum
CREATE TYPE "PaidPlan" AS ENUM ('PRO', 'ENTERPRISE');

-- AlterEnum
ALTER TYPE "BillingEventType" ADD VALUE 'PLAN_CHANGED';

-- DropIndex
DROP INDEX "buckets_projectId_key";

-- DropIndex
DROP INDEX "databases_projectId_key";

-- AlterTable
ALTER TABLE "subscriptions" ADD COLUMN     "plan" "PaidPlan" NOT NULL DEFAULT 'PRO';

-- CreateIndex
CREATE UNIQUE INDEX "buckets_projectId_name_key" ON "buckets"("projectId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "databases_projectId_name_key" ON "databases"("projectId", "name");
