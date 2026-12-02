-- AlterEnum
ALTER TYPE "AppStatus" ADD VALUE 'SLEEPING';

-- AlterTable
ALTER TABLE "apps" ADD COLUMN     "lastTrafficAt" TIMESTAMP(3);
