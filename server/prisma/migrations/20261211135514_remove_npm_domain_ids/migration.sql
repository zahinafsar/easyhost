/*
  Warnings:

  - You are about to drop the column `npmCertificateId` on the `app_domains` table. All the data in the column will be lost.
  - You are about to drop the column `npmProxyHostId` on the `app_domains` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "app_domains" DROP COLUMN "npmCertificateId",
DROP COLUMN "npmProxyHostId";
