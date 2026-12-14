import { z } from "zod";

// Image Limits (Vercel accepts 4.5 MB per request)
export const HERO_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/avif"];
export const HERO_IMAGES_MAX_BYTES = 4 * 1024 * 1024;
export const HERO_IMAGE_TYPE_MESSAGE = "Dozwolone formaty: JPG, PNG, WebP, AVIF";
export const HERO_IMAGE_SIZE_MESSAGE = "Zdjęcia mogą mieć łącznie maksymalnie 4 MB";

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Maksymalnie ${max} znaków`)
    .transform((value) => value || null);

// Slide Form Rules
export const heroSlideSchema = z
  .object({
    title: optionalText(80),
    subtitle: optionalText(200),
    buttonText: optionalText(40),
    href: optionalText(500),
    altText: optionalText(200),
    contentPosition: z.enum(["LEFT", "RIGHT"]),
    mobileFocus: z.enum(["LEFT", "CENTER", "RIGHT"]),
    isVisible: z.boolean(),
  })
  .superRefine((slide, ctx) => {
    const addError = (path: string, message: string) =>
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });

    if (slide.href && !/^(\/(?![/\\])|https:\/\/[^\s/])\S*$/.test(slide.href)) {
      addError("href", "Link musi zaczynać się od / lub https:// i nie może zawierać spacji");
    }
    if (slide.title) {
      if (slide.href && !slide.buttonText) addError("buttonText", "Podaj tekst przycisku");
      if (slide.buttonText && !slide.href) addError("href", "Podaj link przycisku");
      return;
    }
    if (slide.subtitle) addError("title", "Podtytuł wymaga tytułu");
    if (slide.buttonText) addError("title", "Przycisk wymaga tytułu");
    if (!slide.altText) addError("altText", "Slajd bez tytułu wymaga opisu zdjęcia");
  });
