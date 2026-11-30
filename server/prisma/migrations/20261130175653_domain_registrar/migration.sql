-- CreateEnum
CREATE TYPE "RegisteredDomainStatus" AS ENUM ('ACTIVE', 'EXPIRED');

-- CreateEnum
CREATE TYPE "DomainOrderKind" AS ENUM ('REGISTER', 'RENEW');

-- CreateEnum
CREATE TYPE "DomainOrderStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "domain_contacts" (
    "userId" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "companyName" TEXT,
    "email" TEXT NOT NULL,
    "phoneCountryCode" TEXT NOT NULL,
    "phoneNumber" TEXT NOT NULL,
    "street" TEXT NOT NULL,
    "houseNumber" TEXT NOT NULL,
    "zipcode" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "state" TEXT,
    "country" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "domain_contacts_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "registered_domains" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "RegisteredDomainStatus" NOT NULL DEFAULT 'ACTIVE',
    "providerDomainId" INTEGER NOT NULL,
    "dnsReady" BOOLEAN NOT NULL DEFAULT false,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "registered_domains_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "domain_orders" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" "DomainOrderKind" NOT NULL,
    "status" "DomainOrderStatus" NOT NULL DEFAULT 'PENDING',
    "domainName" TEXT NOT NULL,
    "domainId" TEXT,
    "priceCents" INTEGER NOT NULL,
    "costCents" INTEGER NOT NULL,
    "paymentId" TEXT,
    "error" TEXT,
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "domain_orders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "registered_domains_name_key" ON "registered_domains"("name");

-- CreateIndex
CREATE INDEX "registered_domains_userId_idx" ON "registered_domains"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "domain_orders_paymentId_key" ON "domain_orders"("paymentId");

-- CreateIndex
CREATE INDEX "domain_orders_userId_createdAt_idx" ON "domain_orders"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "domain_orders_status_idx" ON "domain_orders"("status");

-- AddForeignKey
ALTER TABLE "domain_contacts" ADD CONSTRAINT "domain_contacts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "registered_domains" ADD CONSTRAINT "registered_domains_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "domain_orders" ADD CONSTRAINT "domain_orders_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "domain_orders" ADD CONSTRAINT "domain_orders_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "registered_domains"("id") ON DELETE SET NULL ON UPDATE CASCADE;
