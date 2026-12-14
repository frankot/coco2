# Hero CMS plan

Branch: `hero-cms`. Push to `main` deploys to production, so it waits for approval.

## Decisions

| Topic | Decision |
|-------|----------|
| Text | Optional. Slide without a title is a clickable image-only banner, image description required |
| Phone | Crop left / centre / right, plus optional separate phone image (below 480 px) |
| Admin controls | Order up / down, visible on / off |
| Production | Table and 5 slides created before the code is deployed, separate approval before push |

## Rules

- Image required. Subtitle and button need a title. Button text and link go together.
- Link: `/path` or `https://...`.
- Both images together up to 4 MB (Vercel request limit is 4.5 MB). JPG, PNG, WebP, AVIF.
- At least one slide stays visible, so the homepage never loses its hero.
- First slide with a title is the page `h1`.

## Images on Cloudinary

- Folder `coco-hero`, separate from `coco-products` and `coco-blog`.
- Delete slide: hide it, delete images from Cloudinary, delete the row. If Cloudinary fails the row stays hidden and deleting can be repeated, so no orphan files.
- Replace image: upload new, save, delete old. Failed save deletes the new upload.
- `deleteImage` also clears CDN copies (`invalidate`), for products and blog too.

## Steps

1. `HeroSlide` model and additive migration `20261214120000_add_hero_slides`.
2. `src/lib/hero-slides.ts`: cached public list, refreshed on every admin change.
3. `admin/_actions/hero-slides.ts`: save, delete, move, show / hide. Admin check in each.
4. Admin: CMS tab, `/admin/cms/hero` list, new and edit form with desktop and phone crop preview.
5. Homepage hero reads the list. Hardcoded `heroSlides.ts` and `public/hero` removed.
6. `ADMIN_PANEL.md` section for the CMS.
7. Test on an isolated local database with a fake Cloudinary server.
8. Production: migration, copy 5 slides, one temporary upload and delete on real Cloudinary.
9. After approval: push to `main`, verify the live homepage.
