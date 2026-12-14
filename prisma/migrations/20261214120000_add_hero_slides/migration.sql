-- CreateEnum
CREATE TYPE "HeroContentPosition" AS ENUM ('LEFT', 'RIGHT');

-- CreateEnum
CREATE TYPE "HeroMobileFocus" AS ENUM ('LEFT', 'CENTER', 'RIGHT');

-- CreateTable
CREATE TABLE "HeroSlide" (
    "id" TEXT NOT NULL,
    "title" TEXT,
    "subtitle" TEXT,
    "buttonText" TEXT,
    "href" TEXT,
    "altText" TEXT,
    "contentPosition" "HeroContentPosition" NOT NULL DEFAULT 'LEFT',
    "imageUrl" TEXT NOT NULL,
    "imagePublicId" TEXT NOT NULL,
    "mobileImageUrl" TEXT,
    "mobileImagePublicId" TEXT,
    "mobileFocus" "HeroMobileFocus" NOT NULL DEFAULT 'CENTER',
    "isVisible" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HeroSlide_pkey" PRIMARY KEY ("id")
);

