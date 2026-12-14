import Image, { getImageProps } from "next/image";
import Link from "next/link";
import { Leaf } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getPublicHeroSlides, type PublicHeroSlide } from "@/lib/hero-slides";
import { HeroCarouselControls } from "./HeroCarouselControls";

// Phone Image Breakpoint (480px, keep in sync with min-[30rem] below)
const DESKTOP_IMAGE_MEDIA = "(min-width: 30rem)";

// Crop Below Desktop
const FOCUS = {
  LEFT: "object-left lg:object-center",
  CENTER: "object-center",
  RIGHT: "object-right lg:object-center",
};
const FOCUS_WITH_PHONE_IMAGE = {
  LEFT: "min-[30rem]:object-left lg:object-center",
  CENTER: "object-center",
  RIGHT: "min-[30rem]:object-right lg:object-center",
};

// Slide Image
function SlideImage({ slide, isFirst }: { slide: PublicHeroSlide; isFirst: boolean }) {
  const common = { alt: slide.altText || slide.title || "", sizes: "100vw", fill: true };

  if (!slide.mobileImageUrl) {
    return (
      <Image
        {...common}
        src={slide.imageUrl}
        className={`object-cover ${FOCUS[slide.mobileFocus]}`}
        preload={isFirst}
      />
    );
  }

  const {
    props: { srcSet: desktopSrcSet },
  } = getImageProps({ ...common, src: slide.imageUrl });
  const { props: mobileProps } = getImageProps({
    ...common,
    src: slide.mobileImageUrl,
    loading: isFirst ? "eager" : "lazy",
    fetchPriority: isFirst ? "high" : "auto",
  });

  return (
    <picture>
      <source media={DESKTOP_IMAGE_MEDIA} srcSet={desktopSrcSet} sizes="100vw" />
      <img
        {...mobileProps}
        className={`object-cover ${FOCUS_WITH_PHONE_IMAGE[slide.mobileFocus]}`}
      />
    </picture>
  );
}

export async function Hero() {
  const slides = await getPublicHeroSlides();
  const pageHeadingIndex = slides.findIndex((slide) => slide.title);

  return (
    <>
      {pageHeadingIndex === -1 && <h1 className="sr-only">Dr.Coco, naturalna woda kokosowa</h1>}
      {slides.length === 0 ? (
        <div className="lg:mt-[72px]" />
      ) : (
        <section className="relative h-[20rem] mt-0 lg:h-[35rem] lg:mt-[72px] w-full overflow-hidden">
          <div className="relative h-full w-full" data-hero-slide-area>
            <div
              className="flex h-full transition-transform duration-700 ease-in-out"
              data-hero-track
            >
              {slides.map((slide, index) => {
                // Image Only Banner
                if (!slide.title) {
                  return (
                    <div key={slide.id} className="min-w-full h-full relative">
                      {slide.href ? (
                        <Link href={slide.href} className="absolute inset-0 block">
                          <SlideImage slide={slide} isFirst={index === 0} />
                        </Link>
                      ) : (
                        <SlideImage slide={slide} isFirst={index === 0} />
                      )}
                    </div>
                  );
                }

                const isLeftAligned = slide.contentPosition === "LEFT";
                const Title = index === pageHeadingIndex ? "h1" : "h2";

                return (
                  <div key={slide.id} className="min-w-full h-full relative">
                    <div className="absolute inset-0">
                      <SlideImage slide={slide} isFirst={index === 0} />
                      <div
                        className={`absolute inset-0 ${
                          isLeftAligned
                            ? "bg-gradient-to-r from-black/80 md:from-black/60 via-black/30 to-black/10"
                            : "bg-gradient-to-l from-black/80 md:from-black/60 via-black/30 to-black/10"
                        }`}
                      />
                    </div>

                    <div className="relative z-10 h-full">
                      <div className="container mx-auto px-6 lg:px-24 h-full">
                        <div
                          className={`h-full flex ${
                            isLeftAligned
                              ? "items-end justify-start pb-16 lg:pb-28"
                              : "items-start justify-end pt-24 lg:pt-28"
                          }`}
                        >
                          <div
                            className={`max-w-md lg:max-w-lg space-y-4 ${
                              isLeftAligned ? "text-left" : "text-right"
                            }`}
                          >
                            <div
                              className={`inline-flex items-center gap-1.5 text-white/80 text-xs font-medium tracking-wide uppercase ${
                                isLeftAligned ? "" : "flex-row-reverse"
                              }`}
                            >
                              <Leaf className="w-3.5 h-3.5" />
                              <span>Dr.Coco</span>
                            </div>

                            <Title className="text-3xl lg:text-5xl xl:text-6xl font-light text-white leading-tight tracking-tight">
                              {slide.title}
                            </Title>

                            {slide.subtitle && (
                              <p className="text-lg lg:text-xl text-white/70 font-light leading-relaxed">
                                {slide.subtitle}
                              </p>
                            )}

                            {slide.buttonText && slide.href && (
                              <div className="pt-2">
                                <Button
                                  asChild
                                  size="lg"
                                  variant="outline"
                                  className="border-white/30 text-white hover:bg-white hover:text-primary bg-transparent backdrop-blur-sm px-8 py-2.5 text-sm font-normal"
                                >
                                  <Link
                                    href={slide.href}
                                    aria-label={`${slide.buttonText}: ${slide.title}`}
                                  >
                                    {slide.buttonText}
                                  </Link>
                                </Button>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <HeroCarouselControls
              slides={slides.map((slide) => ({
                label: slide.title || slide.altText || "",
                isBanner: !slide.title,
              }))}
            />
          </div>
        </section>
      )}
    </>
  );
}
