import { requireAdmin } from "@/lib/require-admin";
import { HeroSlideForm } from "../_components/HeroSlideForm";

export default async function NewHeroSlidePage() {
  await requireAdmin();
  return (
    <>
      <h2 className="mb-4 text-2xl font-semibold">Nowy slajd</h2>
      <HeroSlideForm />
    </>
  );
}
