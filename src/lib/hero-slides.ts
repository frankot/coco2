import { unstable_cache } from "next/cache";
import prisma from "@/db";
import { logError } from "@/lib/logger";

export const HERO_SLIDES_TAG = "hero-slides";

// Public Slides (cached until an admin change, 5 min at most)
const getCachedHeroSlides = unstable_cache(
  () =>
    prisma.heroSlide.findMany({
      where: { isVisible: true },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: {
        id: true,
        title: true,
        subtitle: true,
        buttonText: true,
        href: true,
        altText: true,
        contentPosition: true,
        imageUrl: true,
        mobileImageUrl: true,
        mobileFocus: true,
      },
    }),
  [HERO_SLIDES_TAG],
  { tags: [HERO_SLIDES_TAG], revalidate: 300 }
);

export type PublicHeroSlide = Awaited<ReturnType<typeof getCachedHeroSlides>>[number];

export async function getPublicHeroSlides(): Promise<PublicHeroSlide[]> {
  try {
    return await getCachedHeroSlides();
  } catch (e) {
    logError("heroSlides.public", e);
    return [];
  }
}

// Admin Slides
export function getAdminHeroSlides() {
  return prisma.heroSlide.findMany({ orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] });
}
