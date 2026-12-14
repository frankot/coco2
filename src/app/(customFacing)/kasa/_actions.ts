"use server";

import prisma from "@/db";
import crypto from "crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getServerSession } from "next-auth";
import { SHIPPING_COUNTRY } from "@/lib/shipping-country";
import { FALLBACK_SHIPPING_COST_IN_CENTS } from "@/lib/delivery";
import { getMaxPacks, RETAIL_MAX_PACKS_MESSAGE } from "@/lib/order-limits";
import { authOptions } from "@/lib/auth";
import { createOrUpdateUser } from "@/lib/auth-utils";
import { sendOrderPlacedEmail } from "@/lib/order-emails";
import { generateAndSendInvoice } from "@/lib/invoice";
import { isValidNip } from "@/lib/validators/nip";
import { valuationKey, getCached, setCached } from "@/lib/apaczka-cache";
import { logError } from "@/lib/logger";

function normalizePhonePL(input: string): string | null {
  if (!input) return null;
  const digits = input.replace(/\D+/g, "");
  // Accept 9-digit local or 11-digit starting with 48 or 12 with 0048
  if (digits.length === 9) return "+48" + digits;
  if (digits.length === 11 && digits.startsWith("48")) return "+" + digits;
  if (digits.length === 12 && digits.startsWith("0048")) return "+" + digits.slice(2);
  if (digits.startsWith("+48") && digits.length === 12) return "+" + digits.slice(1);
  // Already E.164 like +48123456789
  if (input.startsWith("+48") && digits.length === 11) return input;
  return null;
}

// Define the schema for order submission
const orderFormSchema = z.object({
  firstName: z.string().min(1, "Imię jest wymagane"),
  lastName: z.string().min(1, "Nazwisko jest wymagane"),
  email: z.string().email("Niepoprawny adres email"),
  phoneNumber: z.string().min(1, "Numer telefonu jest wymagany"),
  street: z.string().min(1, "Ulica jest wymagana"),
  city: z.string().min(1, "Miasto jest wymagane"),
  postalCode: z.string().min(1, "Kod pocztowy jest wymagany"),
  country: z.string().optional().transform(() => SHIPPING_COUNTRY),
  paymentMethod: z.enum(["COD", "STRIPE", "INVOICE_DEFERRED"]),
  shippingMethodId: z.string().optional(),
  shippingServiceName: z.string().optional(),
  shippingCostInCents: z.number().int().min(0).max(50000).optional(),
  cartItems: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      priceInCents: z.number(),
      quantity: z.number().min(1).max(50, "Maksymalna ilość to 50"),
      imagePath: z.string(),
    })
  ),
  apaczkaPointId: z.string().optional(),
  apaczkaPointSupplier: z.string().optional(),
  newsletterConsent: z.boolean().optional(),
  discountCode: z.string().optional(),
  // Separate shipping address
  sameAddress: z.boolean().default(true),
  shippingStreet: z.string().optional(),
  shippingCity: z.string().optional(),
  shippingPostalCode: z.string().optional(),
  shippingCountry: z.string().optional().transform(() => SHIPPING_COUNTRY),
  shippingPhoneNumber: z.string().optional(),
  // Faktura VAT
  wantsFaktura: z.boolean().default(false),
  companyName: z.string().optional(),
  nip: z.string().optional(),
}).refine(
  (data) => data.sameAddress || (data.shippingStreet && data.shippingCity && data.shippingPostalCode),
  { message: "Adres dostawy jest wymagany", path: ["shippingStreet"] }
).refine(
  (data) => !data.wantsFaktura || (data.companyName && data.companyName.trim().length > 0),
  { message: "Nazwa firmy jest wymagana", path: ["companyName"] }
).refine(
  (data) => !data.wantsFaktura || (data.nip != null && isValidNip(data.nip)),
  { message: "Nieprawidłowy numer NIP", path: ["nip"] }
);

type OrderFormData = z.input<typeof orderFormSchema>;

export async function createOrder(formData: OrderFormData) {
  try {
    // Validate form data
    const validatedData = orderFormSchema.parse(formData);

    const totalItems = validatedData.cartItems.reduce((s, i) => s + i.quantity, 0);
    if (totalItems > 200) {
      return { success: false, error: "Maksymalna łączna liczba sztuk w koszyku to 200" };
    }

    // Paczkomat/pickup-point: max 2 items total
    if (totalItems > 2 && validatedData.apaczkaPointId) {
      return {
        success: false,
        error: "Dostawa do paczkomatu/punktu dostępna tylko dla maks. 2 zestawów. Wybierz inną metodę dostawy.",
      };
    }

    // HURT-only payment gating
    const earlySession = await getServerSession(authOptions);
    const earlyUserId = earlySession?.user?.id;
    const freshUser = earlyUserId
      ? await prisma.user.findUnique({
          where: { id: earlyUserId },
          select: { accountType: true },
        })
      : null;
    const isHurt = freshUser?.accountType === "HURT";

    // Retail pack limit (guests + DETAL)
    const maxPacks = getMaxPacks(freshUser?.accountType);
    if (maxPacks !== null && totalItems > maxPacks) {
      return { success: false, error: RETAIL_MAX_PACKS_MESSAGE };
    }
    if (validatedData.paymentMethod === "COD") {
      if (!isHurt) {
        return {
          success: false,
          error: "Płatność za pobraniem dostępna tylko dla klientów hurtowych",
        };
      }
    }
    if (validatedData.paymentMethod === "INVOICE_DEFERRED" && !isHurt) {
      return {
        success: false,
        error: "Faktura z odroczonym terminem płatności dostępna tylko dla klientów hurtowych",
      };
    }
    if (!isHurt && !validatedData.shippingMethodId) {
      return { success: false, error: "Wybierz metodę dostawy" };
    }

    // Get product IDs from cart
    const productIds = validatedData.cartItems.map((item) => item.id);

    // Check if products exist in the database and can be purchased now
    const now = new Date();
    const existingProducts = await prisma.product.findMany({
      where: {
        id: {
          in: productIds,
        },
        isVisible: true,
        OR: [
          { isAvailable: true },
          { isPreorder: true, preorderAvailableAt: { gt: now } },
        ],
      },
    });

    // Build a map of DB products for price lookups
    const productMap = new Map(existingProducts.map((p) => [p.id, p]));

    // Verify all cart items have corresponding products
    const missingProducts = validatedData.cartItems.filter((item) => !productMap.has(item.id));

    if (missingProducts.length > 0) {
      return {
        success: false,
        error: `Niektóre produkty nie są dostępne: ${missingProducts.map((p) => p.name).join(", ")}`,
      };
    }

    if (existingProducts.length === 0) {
      return {
        success: false,
        error: "Nie znaleziono żadnych produktów w bazie danych",
      };
    }

    const preorderProducts = existingProducts.filter((product) => product.isPreorder);
    const isPreorderOrder = preorderProducts.length > 0;

    if (isPreorderOrder) {
      if (existingProducts.some((product) => !product.isPreorder)) {
        return {
          success: false,
          error: "Produkty preorder i standardowe muszą zostać opłacone osobno.",
        };
      }

      if (new Set(preorderProducts.map((product) => product.id)).size > 1) {
        return {
          success: false,
          error: "Możesz zamówić tylko jeden typ produktu preorder w jednym zamówieniu.",
        };
      }

      if (freshUser?.accountType && freshUser.accountType !== "DETAL") {
        return {
          success: false,
          error: "Preorder jest dostępny tylko dla klientów detalicznych.",
        };
      }

      if (validatedData.paymentMethod !== "STRIPE") {
        return {
          success: false,
          error: "Preorder wymaga płatności online.",
        };
      }
    }

    // Resolve custom prices for authenticated user (B2B/HURT)
    if (earlyUserId) {
      const { getCustomPriceMap } = await import("@/lib/resolve-prices");
      const customPriceMap = await getCustomPriceMap(earlyUserId);
      for (const [productId, product] of productMap) {
        const customPrice = customPriceMap.get(productId);
        if (customPrice !== undefined) {
          productMap.set(productId, { ...product, priceInCents: customPrice });
        }
      }
    }

    // Calculate total price using DB prices — never trust client-provided prices
    const subtotalInCents = validatedData.cartItems.reduce(
      (sum, item) => sum + productMap.get(item.id)!.priceInCents * item.quantity,
      0
    );

    // Early phone normalization (needed for Apaczka valuation)
    const normalizedPhone = normalizePhonePL(validatedData.phoneNumber);
    if (!normalizedPhone) {
      return {
        success: false,
        error: "Niepoprawny numer telefonu. Podaj 9 cyfr (PL) lub numer z prefiksem +48.",
      };
    }

    let normalizedShippingPhone = normalizedPhone;
    if (!validatedData.sameAddress && validatedData.shippingPhoneNumber) {
      const parsed = normalizePhonePL(validatedData.shippingPhoneNumber);
      if (!parsed) {
        return {
          success: false,
          error: "Niepoprawny numer telefonu dostawy. Podaj 9 cyfr (PL) lub numer z prefiksem +48.",
        };
      }
      normalizedShippingPhone = parsed;
    }

    // Use client-provided shipping cost if available (they already fetched from Apaczka)
    // Only fall back to server-side valuation when not provided
    let shippingCostInCents = isHurt ? 0 : FALLBACK_SHIPPING_COST_IN_CENTS;
    if (!isHurt && validatedData.shippingCostInCents != null && validatedData.shippingCostInCents > 0) {
      shippingCostInCents = validatedData.shippingCostInCents;
    } else if (!isHurt) try {
      const products = await prisma.product.findMany({
        where: {
          id: { in: productIds },
          isVisible: true,
          OR: [
            { isAvailable: true },
            { isPreorder: true, preorderAvailableAt: { gt: now } },
          ],
        },
        select: {
          id: true,
          weightKg: true,
          lengthCm: true,
          widthCm: true,
          heightCm: true,
          priceInCents: true,
        },
      });
      const prodMap = new Map(products.map((p) => [p.id, p]));

      // Multipack: max 4 units per pack, 2x2 layer
      const packItems = validatedData.cartItems
        .map((item) => {
          const prod = prodMap.get(item.id);
          if (!prod) return null;
          return {
            lengthCm: prod.lengthCm,
            widthCm: prod.widthCm,
            heightCm: prod.heightCm,
            weightKg: prod.weightKg,
            quantity: item.quantity,
          };
        })
        .filter((p): p is NonNullable<typeof p> => p !== null);

      // Use shipping address for valuation when addresses differ
      const receiverStreet = validatedData.sameAddress ? validatedData.street : (validatedData.shippingStreet || validatedData.street);
      const receiverCity = validatedData.sameAddress ? validatedData.city : (validatedData.shippingCity || validatedData.city);
      const receiverPostalCode = validatedData.sameAddress ? validatedData.postalCode : (validatedData.shippingPostalCode || validatedData.postalCode);

      const cacheKey = valuationKey({
        serviceId: String(validatedData.shippingMethodId),
        receiverPostal: receiverPostalCode,
        items: validatedData.cartItems.map((i) => ({ id: i.id, quantity: i.quantity })),
      });
      const cached = getCached(cacheKey);
      if (cached !== null) {
        shippingCostInCents = cached;
      } else {
      const apMod = await import("@/lib/apaczka");
      const Apaczka = apMod.default;
      const order = {
        service_id: Number(validatedData.shippingMethodId) || 0,
        address: {
          sender: {
            country_code: process.env.SENDER_COUNTRY_CODE || "PL",
            name: process.env.SENDER_NAME || "",
            line1: process.env.SENDER_LINE1 || "",
            line2: process.env.SENDER_LINE2 || "",
            postal_code: process.env.SENDER_POSTAL_CODE || "",
            state_code: process.env.SENDER_STATE_CODE || "",
            city: process.env.SENDER_CITY || "",
            is_residential: 0,
            contact_person: process.env.SENDER_CONTACT_PERSON || "",
            email: process.env.SENDER_EMAIL || "",
            phone: process.env.SENDER_PHONE || "",
          },
          receiver: {
            country_code: "PL",
            name: `${validatedData.firstName} ${validatedData.lastName}`,
            line1: receiverStreet,
            line2: "",
            postal_code: receiverPostalCode,
            state_code: "",
            city: receiverCity,
            is_residential: 1,
            contact_person: `${validatedData.firstName} ${validatedData.lastName}`,
            email: validatedData.email,
            phone: normalizedShippingPhone || "",
          },
        },
        shipment: apMod.buildApaczkaShipments(packItems),
        shipment_value: subtotalInCents,
        shipment_currency: "PLN",
        pickup: { type: "SELF" },
      };

      const valuation = await Apaczka.orderValuation(order);
      const priceTable = valuation.response?.price_table;
      if (priceTable) {
        const serviceId = String(validatedData.shippingMethodId);
        if (priceTable[serviceId]) {
          const grossStr =
            (priceTable[serviceId] as any).price_gross ??
            (priceTable[serviceId] as any).price ??
            "0";
          shippingCostInCents = Math.round(parseFloat(grossStr));
        } else {
          // If specific service not found, use cheapest available
          const prices = Object.values(priceTable)
            .map((v: any) => Math.round(parseFloat(v.price_gross ?? v.price ?? "0")))
            .filter((p) => p > 0);
          if (prices.length > 0) {
            shippingCostInCents = Math.min(...prices);
          }
        }
      }
      setCached(cacheKey, shippingCostInCents);
      }
    } catch (e) {
      logError("kasa.apaczka.valuation", e);
    }

    // Validate and apply discount code
    let discountAmountInCents = 0;
    let verifiedDiscountCodeId: string | null = null;
    let verifiedDiscountCodeValue: string | null = null;

    if (validatedData.discountCode) {
      const normalizedCode = validatedData.discountCode.trim().toUpperCase();
      if (normalizedCode.length >= 3) {
        const discount = await prisma.discountCode.findUnique({
          where: { code: normalizedCode },
        });

        if (!discount || !discount.isActive || (discount.isSingleUse && discount.usedCount > 0)) {
          return { success: false, error: "Kod rabatowy jest nieprawidłowy lub wygasł" };
        }

        if (discount.discountType === "PERCENTAGE") {
          discountAmountInCents = Math.floor((subtotalInCents * discount.discountAmount) / 100);
        } else {
          discountAmountInCents = discount.discountAmount;
        }
        discountAmountInCents = Math.min(discountAmountInCents, subtotalInCents);

        verifiedDiscountCodeId = discount.id;
        verifiedDiscountCodeValue = normalizedCode;
      }
    }

    const totalPriceInCents = subtotalInCents - discountAmountInCents + shippingCostInCents;

    // Derive userId from session only — never trust client input
    let userId = earlySession?.user?.id;

    // Guest checkout: create or find user by email
    if (!userId) {
      const userResult = await createOrUpdateUser({
        email: validatedData.email,
        firstName: validatedData.firstName,
        lastName: validatedData.lastName,
      });

      if (!userResult.success) {
        return { success: false, error: userResult.message };
      }

      userId = userResult.userId;
    }

    // Verify the user exists before proceeding
    const userExists = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });

    if (!userExists) {
      return { success: false, error: "Nie znaleziono użytkownika. Zaloguj się lub utwórz konto." };
    }

    // Now userId is definitely not undefined - if we got here, userId exists and is valid
    const verifiedUserId = userId as string;

    // Block duplicate STRIPE orders: if user has a recent PENDING order, reject
    if (validatedData.paymentMethod === "STRIPE") {
      const recentPending = await prisma.order.findFirst({
        where: {
          userId: verifiedUserId,
          status: "PENDING",
          createdAt: { gte: new Date(Date.now() - 10 * 60 * 1000) },
        },
        orderBy: { createdAt: "desc" },
        select: { id: true },
      });
      if (recentPending) {
        // Generate a fresh access token so the guest can reach the order page
        const retryToken = crypto.randomBytes(24).toString("hex");
        const retryTokenHash = crypto.createHash("sha256").update(retryToken).digest("hex");
        await prisma.order.update({
          where: { id: recentPending.id },
          data: { accessTokenHash: retryTokenHash },
        });
        return {
          success: false,
          error: `Masz już oczekujące zamówienie #${recentPending.id}. Dokończ płatność lub wróć za 10 minut aby złożyć nowe.`,
          existingOrderId: recentPending.id,
          accessToken: retryToken,
        };
      }
    }

    // Resolve Apaczka D2P service outside transaction (external API call)
    let finalServiceId: string | null = isHurt ? null : (validatedData.shippingMethodId ?? null);
    if (!isHurt && validatedData.apaczkaPointId && validatedData.apaczkaPointSupplier) {
      try {
        const Apaczka = (await import("@/lib/apaczka")).default;
        const correctServiceId = await Apaczka.findD2PService(
          validatedData.apaczkaPointSupplier,
          validatedData.apaczkaPointId
        );
        if (correctServiceId) {
          finalServiceId = String(correctServiceId);
        }
      } catch (e) {
        // D2P resolution is best-effort; order can proceed with original service ID
      }
    }

    // Idempotency key: hash of (userId, cart fingerprint, subtotal, 5-min window)
    // Prevents duplicate orders from double-click / cross-tab / browser-back resubmit
    const productFingerprint = validatedData.cartItems
      .map((item) => `${item.id}:${item.quantity}`)
      .sort()
      .join(",");
    const windowMinutes = 5;
    const timeBucket = Math.floor(Date.now() / (windowMinutes * 60 * 1000));
    const idempotencyRaw = `${verifiedUserId}|${productFingerprint}|${subtotalInCents}|${shippingCostInCents}|${timeBucket}`;
    const idempotencyKey = crypto.createHash("sha256").update(idempotencyRaw).digest("hex");

    // One-time order access token (for guest verify-session + success page)
    const accessTokenRaw = crypto.randomBytes(24).toString("hex");
    const accessTokenHash = crypto.createHash("sha256").update(accessTokenRaw).digest("hex");

    // Atomic transaction: address + order + orderItems + payment
    let orderId: string;
    try {
      const result = await prisma.$transaction(async (tx) => {
        // 1. Find or create billing address
        const existingBilling = await tx.address.findFirst({
          where: {
            userId: verifiedUserId,
            street: validatedData.street,
            city: validatedData.city,
            postalCode: validatedData.postalCode,
          },
        });

        const billingAddress = existingBilling
          ? await tx.address.update({
              where: { id: existingBilling.id },
              data: { phoneNumber: normalizedPhone, country: validatedData.country },
            })
          : await tx.address.create({
              data: {
                userId: verifiedUserId,
                street: validatedData.street,
                city: validatedData.city,
                postalCode: validatedData.postalCode,
                country: validatedData.country,
                phoneNumber: normalizedPhone,
                isDefault: true,
                addressType: validatedData.sameAddress ? "BOTH" : "BILLING",
              },
            });

        // 2. Find or create shipping address (if different)
        let shippingAddressId = billingAddress.id;
        if (!validatedData.sameAddress && validatedData.shippingStreet && validatedData.shippingCity && validatedData.shippingPostalCode) {
          const existingShipping = await tx.address.findFirst({
            where: {
              userId: verifiedUserId,
              street: validatedData.shippingStreet,
              city: validatedData.shippingCity,
              postalCode: validatedData.shippingPostalCode,
            },
          });

          const shippingAddress = existingShipping
            ? await tx.address.update({
                where: { id: existingShipping.id },
                data: { phoneNumber: normalizedShippingPhone, country: validatedData.shippingCountry || "Polska" },
              })
            : await tx.address.create({
                data: {
                  userId: verifiedUserId,
                  street: validatedData.shippingStreet,
                  city: validatedData.shippingCity,
                  postalCode: validatedData.shippingPostalCode,
                  country: validatedData.shippingCountry || "Polska",
                  phoneNumber: normalizedShippingPhone,
                  isDefault: false,
                  addressType: "SHIPPING",
                },
              });
          shippingAddressId = shippingAddress.id;
        }

        // 3. Create order with nested orderItems — retry on 8-char id collision
        // HURT: PENDING always (admin walks manually). Non-HURT COD: PAID at creation.
        const startsPaid = !isHurt && validatedData.paymentMethod === "COD";
        const orderData = {
          userId: verifiedUserId,
          status: (startsPaid ? "PAID" : "PENDING") as "PAID" | "PENDING",
          paidAt: startsPaid ? new Date() : undefined,
          paymentMethod: validatedData.paymentMethod,
          pricePaidInCents: totalPriceInCents,
          subtotalInCents: subtotalInCents,
          shippingCostInCents: shippingCostInCents,
          billingAddressId: billingAddress.id,
          shippingAddressId: shippingAddressId,
          isB2BManual: isHurt,
          wantsFaktura: validatedData.wantsFaktura,
          companyName: validatedData.wantsFaktura ? validatedData.companyName?.trim() : undefined,
          nip: validatedData.wantsFaktura ? validatedData.nip?.replace(/[\s-]/g, "") : undefined,
          discountCodeId: verifiedDiscountCodeId || undefined,
          discountCodeValue: verifiedDiscountCodeValue || undefined,
          discountAmountInCents,
          shippingServiceId: isHurt ? null : finalServiceId,
          shippingServiceName: isHurt ? null : (validatedData.shippingServiceName || undefined),
          apaczkaPointId: !isHurt ? validatedData.apaczkaPointId?.trim() || undefined : undefined,
          apaczkaPointSupplier:
            !isHurt && validatedData.apaczkaPointSupplier
              ? validatedData.apaczkaPointSupplier.trim().toUpperCase()
              : undefined,
          accessTokenHash,
          idempotencyKey,
          orderItems: {
            create: validatedData.cartItems.map((item) => ({
              productId: item.id,
              quantity: item.quantity,
              pricePerItemInCents: productMap.get(item.id)!.priceInCents,
            })),
          },
        };

        const MAX_ORDER_ID_RETRIES = 5;
        let order: any;
        for (let attempt = 0; attempt < MAX_ORDER_ID_RETRIES; attempt++) {
          try {
            order = await tx.order.create({
              data: orderData,
              include: { orderItems: true },
            });
            break;
          } catch (e: any) {
            const target = e?.meta?.target;
            const isIdConflict =
              e?.code === "P2002" &&
              (Array.isArray(target) ? target.includes("id") : target === "id" || target === "Order_pkey");
            if (isIdConflict && attempt < MAX_ORDER_ID_RETRIES - 1) continue;
            // Idempotency collision: duplicate submission within 5-min window
            const isIdempotencyConflict =
              e?.code === "P2002" &&
              (Array.isArray(target)
                ? target.includes("idempotencyKey")
                : target === "idempotencyKey" || target === "Order_idempotencyKey_key");
            if (isIdempotencyConflict) {
              const existing = await tx.order.findUnique({ where: { idempotencyKey } });
              if (existing) {
                order = existing;
                break;
              }
            }
            throw e;
          }
        }

        // 4. Create payment record
        await tx.payment.create({
          data: {
            orderId: order.id,
            userId: verifiedUserId,
            amount: totalPriceInCents,
            currency: "PLN",
            status: "PENDING",
            paymentMethodType: validatedData.paymentMethod,
          },
        });

        // 5. Increment discount usage only when order starts PAID (non-HURT COD).
        // For STRIPE + HURT flows, increment happens later (webhook / admin confirm).
        if (verifiedDiscountCodeId && startsPaid) {
          await tx.discountCode.update({
            where: { id: verifiedDiscountCodeId },
            data: { usedCount: { increment: 1 } },
          });
        }

        return order;
      });

      orderId = result.id;
    } catch (error) {
      logError("kasa.createOrder.tx", error);
      return { success: false, error: "Nie udało się utworzyć zamówienia" };
    }

    revalidatePath("/");

    // Send order confirmation email
    try {
      const orderForEmail = await prisma.order.findUnique({
        where: { id: orderId },
        include: {
          user: { select: { email: true, firstName: true, lastName: true } },
          orderItems: {
            select: {
              quantity: true,
              pricePerItemInCents: true,
              product: { select: { name: true, itemsPerPack: true } },
            },
          },
        },
      });

      if (orderForEmail?.user?.email) {
        await sendOrderPlacedEmail({
          id: orderForEmail.id,
          paymentMethod: orderForEmail.paymentMethod,
          pricePaidInCents: orderForEmail.pricePaidInCents,
          subtotalInCents: orderForEmail.subtotalInCents,
          shippingCostInCents: orderForEmail.shippingCostInCents,
          discountAmountInCents: orderForEmail.discountAmountInCents,
          apaczkaTrackingUrl: orderForEmail.apaczkaTrackingUrl,
          apaczkaWaybillNumber: orderForEmail.apaczkaWaybillNumber,
          shippingServiceName: orderForEmail.shippingServiceName,
          accessToken: accessTokenRaw,
          isB2BManual: orderForEmail.isB2BManual,
          user: orderForEmail.user,
          orderItems: orderForEmail.orderItems,
        });
      }
    } catch (e) {
      logError("kasa.orderEmail", e, { orderId });
    }

    // Auto invoice generation for COD (already PAID at creation). HURT orders are handled manually.
    if (!isHurt && validatedData.paymentMethod === "COD") {
      generateAndSendInvoice(orderId).catch((e) => {
        logError("kasa.codInvoice", e, { orderId });
      });
    }

    // Newsletter opt-in
    if (validatedData.newsletterConsent && validatedData.email) {
      try {
        await prisma.newsletterEmail.upsert({
          where: { email: validatedData.email },
          create: { email: validatedData.email },
          update: {},
        });
      } catch (e) {
        logError("kasa.newsletterSubscribe", e);
      }
    }

    return { success: true, orderId, accessToken: accessTokenRaw };
  } catch (error) {
    logError("kasa.createOrder", error);
    return { success: false, error: "Nie udało się utworzyć zamówienia" };
  }
}
