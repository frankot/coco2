import prisma from "@/db";
import { requireAdmin } from "@/lib/require-admin";
import { HeroSlideForm } from "../_components/HeroSlideForm";

export default async function EditHeroSlidePage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  const slide = await prisma.heroSlide.findUnique({ where: { id } });
  if (!slide) return <p>Slajd nie został znaleziony</p>;

  return (
    <>
      <h2 className="mb-4 text-2xl font-semibold">Edytuj slajd</h2>
      <HeroSlideForm slide={slide} />
    </>
  );
}
