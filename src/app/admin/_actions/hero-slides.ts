"use server";

import { updateTag } from "next/cache";
import prisma from "@/db";
import { uploadImage, deleteImage } from "@/lib/cloudinary";
import { slugify } from "@/lib/formatter";
import { getAdminHeroSlides, HERO_SLIDES_TAG } from "@/lib/hero-slides";
import {
  HERO_IMAGE_SIZE_MESSAGE,
  HERO_IMAGE_TYPE_MESSAGE,
  HERO_IMAGE_TYPES,
  HERO_IMAGES_MAX_BYTES,
  heroSlideSchema,
} from "@/lib/hero-slide-rules";
import { logError } from "@/lib/logger";
import { requireAdmin } from "@/lib/require-admin";

const HERO_FOLDER = "coco-hero";
const LAST_VISIBLE_MESSAGE = "Na stronie głównej musi zostać przynajmniej jeden widoczny slajd";

type ActionResult = { success: boolean; message: string };
export type HeroSlideFormState = ActionResult & { errors?: Record<string, string[] | undefined> };

// Last Visible Slide Check
async function isLastVisible(slideId: string) {
  const otherVisible = await prisma.heroSlide.count({
    where: { isVisible: true, id: { not: slideId } },
  });
  return otherVisible === 0;
}

// Cloudinary Upload
async function uploadHeroImage(file: File) {
  const name = slugify(file.name.replace(/\.[^.]+$/, "")).slice(0, 80) || "slajd";
  const result = await uploadImage(Buffer.from(await file.arrayBuffer()), name, HERO_FOLDER);
  return { url: result.secure_url as string, publicId: result.public_id as string };
}

// Cloudinary Cleanup
async function deleteHeroImages(publicIds: (string | null | undefined)[]) {
  let allDeleted = true;
  for (const publicId of publicIds) {
    if (!publicId) continue;
    try {
      const response = await deleteImage(publicId);
      if (!["ok", "not found"].includes(response?.result)) throw new Error(response?.result);
    } catch (e) {
      allDeleted = false;
      logError("heroSlides.deleteImage", e, { publicId });
    }
  }
  return allDeleted;
}

function getFile(formData: FormData, name: string) {
  const file = formData.get(name);
  return file instanceof File && file.size > 0 ? file : null;
}

// Add Or Update Slide
export async function saveHeroSlide(
  slideId: string | null,
  formData: FormData
): Promise<HeroSlideFormState> {
  const uploadedIds: string[] = [];
  try {
    await requireAdmin();

    const text = (name: string) => String(formData.get(name) ?? "");
    const parsed = heroSlideSchema.safeParse({
      title: text("title"),
      subtitle: text("subtitle"),
      buttonText: text("buttonText"),
      href: text("href"),
      altText: text("altText"),
      contentPosition: text("contentPosition"),
      mobileFocus: text("mobileFocus"),
      isVisible: formData.get("isVisible") === "true",
    });
    const imageFile = getFile(formData, "image");
    const mobileFile = getFile(formData, "mobileImage");
    const files = [imageFile, mobileFile].filter((file) => file !== null);

    const slide = slideId ? await prisma.heroSlide.findUnique({ where: { id: slideId } }) : null;
    if (slideId && !slide) return { success: false, message: "Slajd nie został znaleziony" };

    const errors: Record<string, string[] | undefined> = parsed.success
      ? {}
      : parsed.error.flatten().fieldErrors;
    if (!slide && !imageFile) errors.image = ["Zdjęcie jest wymagane"];
    if (files.some((file) => !HERO_IMAGE_TYPES.includes(file.type))) {
      errors.image = [HERO_IMAGE_TYPE_MESSAGE];
    }
    if (files.reduce((sum, file) => sum + file.size, 0) > HERO_IMAGES_MAX_BYTES) {
      errors.image = [HERO_IMAGE_SIZE_MESSAGE];
    }
    if (!parsed.success || Object.keys(errors).length > 0) {
      return { success: false, message: "Popraw zaznaczone pola", errors };
    }
    if (slide?.isVisible && !parsed.data.isVisible && (await isLastVisible(slide.id))) {
      return { success: false, message: LAST_VISIBLE_MESSAGE };
    }

    // New Images
    const image = imageFile ? await uploadHeroImage(imageFile) : null;
    if (image) uploadedIds.push(image.publicId);
    const mobileImage = mobileFile ? await uploadHeroImage(mobileFile) : null;
    if (mobileImage) uploadedIds.push(mobileImage.publicId);
    const dropMobileImage = !mobileImage && formData.get("removeMobileImage") === "true";

    const data = {
      ...parsed.data,
      ...(image && { imageUrl: image.url, imagePublicId: image.publicId }),
      ...(mobileImage && {
        mobileImageUrl: mobileImage.url,
        mobileImagePublicId: mobileImage.publicId,
      }),
      ...(dropMobileImage && { mobileImageUrl: null, mobileImagePublicId: null }),
    };

    if (slide) {
      await prisma.heroSlide.update({ where: { id: slide.id }, data });
    } else {
      const last = await prisma.heroSlide.aggregate({ _max: { sortOrder: true } });
      await prisma.heroSlide.create({
        data: {
          ...data,
          imageUrl: image!.url,
          imagePublicId: image!.publicId,
          sortOrder: (last._max.sortOrder ?? -1) + 1,
        },
      });
    }
    uploadedIds.length = 0;
    updateTag(HERO_SLIDES_TAG);

    // Replaced Images
    const cleaned = await deleteHeroImages([
      image && slide?.imagePublicId,
      (mobileImage || dropMobileImage) && slide?.mobileImagePublicId
        ? slide.mobileImagePublicId
        : null,
    ]);
    return {
      success: true,
      message: cleaned
        ? "Slajd został zapisany"
        : "Slajd zapisany, ale starego zdjęcia nie udało się usunąć z Cloudinary",
    };
  } catch (e) {
    logError("heroSlides.save", e);
    await deleteHeroImages(uploadedIds);
    return { success: false, message: "Nie udało się zapisać slajdu. Spróbuj ponownie." };
  }
}

// Delete Slide With Images
export async function deleteHeroSlide(slideId: string): Promise<ActionResult> {
  try {
    await requireAdmin();

    const slide = await prisma.heroSlide.findUnique({ where: { id: slideId } });
    if (!slide) return { success: false, message: "Slajd nie został znaleziony" };
    if (slide.isVisible && (await isLastVisible(slide.id))) {
      return { success: false, message: LAST_VISIBLE_MESSAGE };
    }

    // Hidden First, Row Last
    await prisma.heroSlide.update({ where: { id: slide.id }, data: { isVisible: false } });
    updateTag(HERO_SLIDES_TAG);

    if (!(await deleteHeroImages([slide.mobileImagePublicId, slide.imagePublicId]))) {
      return {
        success: false,
        message: "Slajd ukryty, ale zdjęcia nie udało się usunąć z Cloudinary. Usuń go ponownie.",
      };
    }

    await prisma.heroSlide.delete({ where: { id: slide.id } });
    return { success: true, message: "Slajd i jego zdjęcia zostały usunięte" };
  } catch (e) {
    logError("heroSlides.delete", e, { slideId });
    return { success: false, message: "Nie udało się usunąć slajdu. Spróbuj ponownie." };
  }
}

// Show Or Hide Slide
export async function setHeroSlideVisibility(
  slideId: string,
  isVisible: boolean
): Promise<ActionResult> {
  try {
    await requireAdmin();
    if (!isVisible && (await isLastVisible(slideId))) {
      return { success: false, message: LAST_VISIBLE_MESSAGE };
    }
    await prisma.heroSlide.update({ where: { id: slideId }, data: { isVisible } });
    updateTag(HERO_SLIDES_TAG);
    return { success: true, message: isVisible ? "Slajd jest widoczny" : "Slajd został ukryty" };
  } catch (e) {
    logError("heroSlides.visibility", e, { slideId });
    return { success: false, message: "Nie udało się zmienić widoczności slajdu" };
  }
}

// Change Slide Order
export async function moveHeroSlide(
  slideId: string,
  direction: "up" | "down"
): Promise<ActionResult> {
  try {
    await requireAdmin();
    const slides = await getAdminHeroSlides();
    const from = slides.findIndex((slide) => slide.id === slideId);
    const to = direction === "up" ? from - 1 : from + 1;
    if (from === -1 || to < 0 || to >= slides.length) {
      return { success: false, message: "Nie można przesunąć slajdu" };
    }

    const reordered = [...slides];
    [reordered[from], reordered[to]] = [reordered[to], reordered[from]];
    await prisma.$transaction(
      reordered.map((slide, sortOrder) =>
        prisma.heroSlide.update({ where: { id: slide.id }, data: { sortOrder } })
      )
    );
    updateTag(HERO_SLIDES_TAG);
    return { success: true, message: "Kolejność została zmieniona" };
  } catch (e) {
    logError("heroSlides.move", e, { slideId });
    return { success: false, message: "Nie udało się zmienić kolejności" };
  }
}
