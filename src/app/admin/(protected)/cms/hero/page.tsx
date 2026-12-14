import Image from "next/image";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { getAdminHeroSlides } from "@/lib/hero-slides";
import { requireAdmin } from "@/lib/require-admin";
import {
  DeleteSlideButton,
  MoveSlideButtons,
  SlideVisibilityButton,
} from "./_components/HeroSlideActions";

export default async function AdminHeroSlidesPage() {
  await requireAdmin();
  const slides = await getAdminHeroSlides();

  return (
    <>
      <div className="mb-4 flex items-center justify-between gap-4">
        <h2 className="text-2xl font-semibold">Slajdy hero</h2>
        <Button asChild>
          <Link href="/admin/cms/hero/new">Dodaj slajd</Link>
        </Button>
      </div>

      {slides.length === 0 ? (
        <p className="text-center text-sm text-muted-foreground">Brak slajdów</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-0">Kolejność</TableHead>
              <TableHead>Zdjęcie</TableHead>
              <TableHead>Treść</TableHead>
              <TableHead>Link</TableHead>
              <TableHead>Położenie</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="w-0">Akcje</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {slides.map((slide, index) => {
              const label = slide.title || slide.altText || "Slajd";
              return (
                <TableRow key={slide.id}>
                  <TableCell>
                    <MoveSlideButtons
                      id={slide.id}
                      label={label}
                      isFirst={index === 0}
                      isLast={index === slides.length - 1}
                    />
                  </TableCell>
                  <TableCell>
                    <div className="relative h-16 w-36 overflow-hidden rounded border">
                      <Image
                        src={slide.imageUrl}
                        alt=""
                        fill
                        sizes="144px"
                        className="object-cover"
                      />
                    </div>
                  </TableCell>
                  <TableCell className="max-w-64 whitespace-normal">
                    <Link
                      href={`/admin/cms/hero/${slide.id}`}
                      className="font-medium hover:text-primary"
                    >
                      {label}
                    </Link>
                    <p className="text-sm text-muted-foreground">
                      {slide.title ? slide.subtitle : "Baner bez tekstu"}
                    </p>
                  </TableCell>
                  <TableCell className="max-w-40 truncate">{slide.href || "—"}</TableCell>
                  <TableCell>
                    {slide.title ? (slide.contentPosition === "LEFT" ? "Lewo" : "Prawo") : "—"}
                  </TableCell>
                  <TableCell>
                    <SlideVisibilityButton id={slide.id} isVisible={slide.isVisible} />
                  </TableCell>
                  <TableCell>
                    <div className="flex gap-2">
                      <Button asChild size="sm" variant="outline">
                        <Link href={`/admin/cms/hero/${slide.id}`}>Edytuj</Link>
                      </Button>
                      <DeleteSlideButton id={slide.id} label={label} />
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </>
  );
}
