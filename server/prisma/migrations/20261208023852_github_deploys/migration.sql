-- CreateEnum
CREATE TYPE "DeploymentSource" AS ENUM ('UPLOAD', 'GITHUB');

-- AlterTable
ALTER TABLE "apps" ADD COLUMN     "githubAutoDeploy" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "githubBranch" TEXT,
ADD COLUMN     "githubInstallationId" TEXT,
ADD COLUMN     "githubRepo" TEXT,
ADD COLUMN     "githubRepoId" TEXT;

-- AlterTable
ALTER TABLE "deployments" ADD COLUMN     "commitMessage" TEXT,
ADD COLUMN     "commitSha" TEXT,
ADD COLUMN     "source" "DeploymentSource" NOT NULL DEFAULT 'UPLOAD',
ALTER COLUMN "artifactKey" DROP NOT NULL;

-- CreateTable
CREATE TABLE "github_installations" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "installationId" TEXT NOT NULL,
    "accountLogin" TEXT NOT NULL,
    "accountType" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "github_installations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "github_installations_installationId_idx" ON "github_installations"("installationId");

-- CreateIndex
CREATE UNIQUE INDEX "github_installations_userId_installationId_key" ON "github_installations"("userId", "installationId");

-- CreateIndex
CREATE INDEX "apps_githubRepoId_idx" ON "apps"("githubRepoId");

-- AddForeignKey
ALTER TABLE "github_installations" ADD CONSTRAINT "github_installations_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
