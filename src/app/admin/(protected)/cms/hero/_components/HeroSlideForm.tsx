"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { HeroSlide } from "@/app/generated/prisma/client";
import {
  HERO_IMAGE_SIZE_MESSAGE,
  HERO_IMAGE_TYPE_MESSAGE,
  HERO_IMAGE_TYPES,
  HERO_IMAGES_MAX_BYTES,
} from "@/lib/hero-slide-rules";
import { saveHeroSlide, type HeroSlideFormState } from "../../../../_actions/hero-slides";

const FOCUS_OPTIONS = [
  { value: "LEFT", label: "Lewa strona", className: "object-left" },
  { value: "CENTER", label: "Środek", className: "object-center" },
  { value: "RIGHT", label: "Prawa strona", className: "object-right" },
] as const;

const POSITION_OPTIONS = [
  { value: "LEFT", label: "Po lewej, na dole" },
  { value: "RIGHT", label: "Po prawej, u góry" },
] as const;

// Local File Preview URL
function useFilePreview(file: File | null) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) return setUrl(null);
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);
  return url;
}

function FieldError({ messages }: { messages?: string[] }) {
  if (!messages?.length) return null;
  return (
    <p role="alert" className="text-sm text-destructive">
      {messages[0]}
    </p>
  );
}

function ImagePreview({
  label,
  src,
  className,
  imageClassName = "",
}: {
  label: string;
  src: string | null;
  className: string;
  imageClassName?: string;
}) {
  return (
    <figure className={`space-y-1 ${className}`}>
      <figcaption className="text-xs text-muted-foreground">{label}</figcaption>
      <div className="h-36 overflow-hidden rounded-md border bg-muted">
        {src && <img src={src} alt="" className={`h-full w-full object-cover ${imageClassName}`} />}
      </div>
    </figure>
  );
}

export function HeroSlideForm({ slide }: { slide?: HeroSlide }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [errors, setErrors] = useState<NonNullable<HeroSlideFormState["errors"]>>({});
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [mobileFile, setMobileFile] = useState<File | null>(null);
  const [removeMobileImage, setRemoveMobileImage] = useState(false);
  const [mobileFocus, setMobileFocus] = useState<string>(slide?.mobileFocus ?? "CENTER");
  const [contentPosition, setContentPosition] = useState<string>(slide?.contentPosition ?? "LEFT");

  const imagePreview = useFilePreview(imageFile) ?? slide?.imageUrl ?? null;
  const mobilePreview =
    useFilePreview(mobileFile) ?? (removeMobileImage ? null : (slide?.mobileImageUrl ?? null));
  const focusClassName = FOCUS_OPTIONS.find(({ value }) => value === mobileFocus)?.className;

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    formData.set("mobileFocus", mobileFocus);
    formData.set("contentPosition", contentPosition);
    formData.set("isVisible", String(formData.get("isVisible") === "on"));
    formData.set("removeMobileImage", String(removeMobileImage));
    if (imageFile) formData.set("image", imageFile);
    if (mobileFile) formData.set("mobileImage", mobileFile);

    // Image Checks Before Upload
    const files = [imageFile, mobileFile].filter((file) => file !== null);
    const imageError =
      !slide && !imageFile
        ? "Zdjęcie jest wymagane"
        : files.some((file) => !HERO_IMAGE_TYPES.includes(file.type))
          ? HERO_IMAGE_TYPE_MESSAGE
          : files.reduce((sum, file) => sum + file.size, 0) > HERO_IMAGES_MAX_BYTES
            ? HERO_IMAGE_SIZE_MESSAGE
            : null;
    if (imageError) {
      setErrors({ image: [imageError] });
      toast.error(imageError);
      return;
    }

    startTransition(async () => {
      const result = await saveHeroSlide(slide?.id ?? null, formData);
      setErrors(result.errors ?? {});
      if (!result.success) {
        toast.error(result.message);
        return;
      }
      toast.success(result.message);
      router.push("/admin/cms/hero");
      router.refresh();
    });
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-8">
      {/* Images */}
      <section className="space-y-4">
        <h3 className="text-lg font-semibold">Zdjęcia</h3>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="image">Zdjęcie {!slide && "(wymagane)"}</Label>
            <Input
              id="image"
              type="file"
              accept={HERO_IMAGE_TYPES.join(",")}
              onChange={(event) => setImageFile(event.target.files?.[0] ?? null)}
            />
            <p className="text-xs text-muted-foreground">Najlepiej poziome, np. 2560 × 1000 px</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="mobileImage">Osobne zdjęcie na telefon (opcjonalne)</Label>
            <Input
              id="mobileImage"
              type="file"
              accept={HERO_IMAGE_TYPES.join(",")}
              onChange={(event) => {
                setMobileFile(event.target.files?.[0] ?? null);
                setRemoveMobileImage(false);
              }}
            />
            <p className="text-xs text-muted-foreground">
              Np. 1170 × 960 px, dla banerów z napisem
            </p>
            {slide?.mobileImageUrl && !mobileFile && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={removeMobileImage}
                  onChange={(event) => setRemoveMobileImage(event.target.checked)}
                />
                Usuń zdjęcie na telefon
              </label>
            )}
          </div>
        </div>
        <FieldError messages={errors.image} />
        <p className="text-xs text-muted-foreground">
          JPG, PNG, WebP lub AVIF. Oba zdjęcia łącznie do 4 MB.
        </p>

        <div className="flex flex-wrap gap-6">
          <ImagePreview label="Komputer" src={imagePreview} className="w-full max-w-[23rem]" />
          <ImagePreview
            label="Telefon"
            src={mobilePreview ?? imagePreview}
            className="w-44"
            imageClassName={mobilePreview ? "" : focusClassName}
          />
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">
            Widoczna część zdjęcia na telefonie i tablecie
          </legend>
          <RadioGroup
            value={mobileFocus}
            onValueChange={setMobileFocus}
            className="flex flex-wrap gap-6"
          >
            {FOCUS_OPTIONS.map(({ value, label }) => (
              <div key={value} className="flex items-center gap-2">
                <RadioGroupItem id={`focus-${value}`} value={value} />
                <Label htmlFor={`focus-${value}`}>{label}</Label>
              </div>
            ))}
          </RadioGroup>
        </fieldset>
      </section>

      {/* Content */}
      <section className="space-y-4">
        <h3 className="text-lg font-semibold">Treść</h3>
        <p className="text-sm text-muted-foreground">
          Zostaw tytuł pusty, aby dodać baner bez tekstu. Link otworzy się wtedy po kliknięciu w
          całe zdjęcie.
        </p>
        <div className="space-y-2">
          <Label htmlFor="title">Tytuł</Label>
          <Input id="title" name="title" maxLength={80} defaultValue={slide?.title ?? ""} />
          <FieldError messages={errors.title} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="subtitle">Podtytuł</Label>
          <Input
            id="subtitle"
            name="subtitle"
            maxLength={200}
            defaultValue={slide?.subtitle ?? ""}
          />
          <FieldError messages={errors.subtitle} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="buttonText">Tekst przycisku</Label>
            <Input
              id="buttonText"
              name="buttonText"
              maxLength={40}
              defaultValue={slide?.buttonText ?? ""}
            />
            <FieldError messages={errors.buttonText} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="href">Link</Label>
            <Input
              id="href"
              name="href"
              maxLength={500}
              placeholder="/sklep"
              defaultValue={slide?.href ?? ""}
            />
            <FieldError messages={errors.href} />
          </div>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Położenie treści</legend>
          <RadioGroup
            value={contentPosition}
            onValueChange={setContentPosition}
            className="flex flex-wrap gap-6"
          >
            {POSITION_OPTIONS.map(({ value, label }) => (
              <div key={value} className="flex items-center gap-2">
                <RadioGroupItem id={`position-${value}`} value={value} />
                <Label htmlFor={`position-${value}`}>{label}</Label>
              </div>
            ))}
          </RadioGroup>
        </fieldset>
        <div className="space-y-2">
          <Label htmlFor="altText">Opis zdjęcia</Label>
          <Input id="altText" name="altText" maxLength={200} defaultValue={slide?.altText ?? ""} />
          <p className="text-xs text-muted-foreground">
            Dla Google i czytników ekranu. Wymagany, gdy slajd nie ma tytułu. Przepisz tekst z
            grafiki.
          </p>
          <FieldError messages={errors.altText} />
        </div>
      </section>

      <label className="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" name="isVisible" defaultChecked={slide?.isVisible ?? true} />
        Widoczny na stronie głównej
      </label>

      <div className="flex gap-4">
        <Button type="submit" disabled={isPending}>
          {isPending ? "Zapisywanie..." : slide ? "Zapisz zmiany" : "Dodaj slajd"}
        </Button>
        <Button asChild variant="outline">
          <Link href="/admin/cms/hero">Wróć</Link>
        </Button>
      </div>
    </form>
  );
}
