import { stripe } from "@/lib/stripe";
import { createRouteHandler, ApiError, readJson } from "@/lib/api";
import prisma from "@/db";
import { getOrigin } from "@/lib/get-origin";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getCustomPriceMap } from "@/lib/resolve-prices";
import { buildShippingLineItem } from "@/lib/order-line-items";
import { getPackProductName } from "@/lib/pack-label";

export const POST = createRouteHandler(async ({ req }) => {
  const body = await readJson(req);
  const { orderId, items, token, shippingCostInCents: clientShippingCost } = body;
  const customerEmail = body.email as string | undefined;
  const origin = getOrigin();
  if (!origin) throw new ApiError("No origin found", 500);

  // Validate items array
  if (!Array.isArray(items) || items.length === 0) {
    throw new ApiError("Items array is required and must not be empty", 400);
  }

  // Look up all product prices from the database — never trust client prices
  const productIds = items.map((item: any) => item.productId).filter(Boolean);
  if (productIds.length !== items.length) {
    throw new ApiError("Each item must include a valid productId", 400);
  }

  const now = new Date();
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
      name: true,
      priceInCents: true,
      imagePaths: true,
      itemsPerPack: true,
      isPreorder: true,
      preorderAvailableAt: true,
    },
  });

  const preorderProducts = products.filter((product) => product.isPreorder);
  const isPreorderCheckout = preorderProducts.length > 0;

  if (isPreorderCheckout) {
    if (products.some((product) => !product.isPreorder)) {
      throw new ApiError("Produkty preorder i standardowe muszą zostać opłacone osobno.", 400);
    }
    if (new Set(preorderProducts.map((product) => product.id)).size > 1) {
      throw new ApiError("Możesz zamówić tylko jeden typ produktu preorder w jednym zamówieniu.", 400);
    }
  }

  // Resolve custom prices for authenticated user
  const authSession = await getServerSession(authOptions);
  if (isPreorderCheckout && authSession?.user?.accountType && authSession.user.accountType !== "DETAL") {
    throw new ApiError("Preorder jest dostępny tylko dla klientów detalicznych.", 400);
  }

  if (authSession?.user?.id && !isPreorderCheckout) {
    const customPrices = await getCustomPriceMap(authSession.user.id);
    for (const product of products) {
      const customPrice = customPrices.get(product.id);
      if (customPrice !== undefined) {
        product.priceInCents = customPrice;
      }
    }
  }

  const productMap = new Map(products.map((p) => [p.id, p]));

  // Verify all products exist and are available
  const lineItems = items.map((item: any) => {
    const product = productMap.get(item.productId);
    if (!product) {
      throw new ApiError(`Product not found or unavailable: ${item.productId}`, 400);
    }
    const quantity = Math.max(1, Math.floor(Number(item.quantity) || 1));
    return {
      price_data: {
        currency: "pln",
        product_data: {
          name: getPackProductName(product.name, product.itemsPerPack),
          images: product.imagePaths.length > 0 ? [product.imagePaths[0]] : [],
        },
        unit_amount: product.priceInCents, // DB price, not client price
      },
      quantity,
    };
  });

  // Fetch order for shipping cost and discount
  let shippingCostInCents = 0;
  let discounts: { coupon: string }[] = [];
  if (orderId) {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: {
        discountAmountInCents: true,
        discountCodeValue: true,
        shippingCostInCents: true,
      },
    });

    // Use client-provided shipping cost if valid (matches what user saw in checkout)
    // Validate: must be a positive integer within reasonable shipping range (5-500 PLN)
    if (
      typeof clientShippingCost === "number" &&
      Number.isInteger(clientShippingCost) &&
      clientShippingCost >= 500 &&
      clientShippingCost <= 50000 &&
      clientShippingCost !== order?.shippingCostInCents
    ) {
      // Client price differs from DB — trust client (they fetched fresh from Apaczka)
      // and sync DB to keep them consistent
      shippingCostInCents = clientShippingCost;
      await prisma.order.update({
        where: { id: orderId },
        data: { shippingCostInCents: clientShippingCost },
      });
    } else if (order?.shippingCostInCents && order.shippingCostInCents > 0) {
      shippingCostInCents = order.shippingCostInCents;
    }

    if (order?.discountAmountInCents && order.discountAmountInCents > 0) {
      const coupon = await stripe.coupons.create({
        amount_off: order.discountAmountInCents,
        currency: "pln",
        duration: "once",
        name: `Rabat: ${order.discountCodeValue || "kod"}`,
      });
      discounts = [{ coupon: coupon.id }];
    }
  }

  // Delivery fee as a line item
  if (shippingCostInCents > 0) {
    lineItems.push(buildShippingLineItem(shippingCostInCents));
  }

  const session = await stripe.checkout.sessions.create({
    payment_method_types: ["card", "blik"],
    mode: "payment",
    locale: "pl",
    line_items: lineItems,
    ...(discounts.length > 0 ? { discounts } : {}),
    // include customer email so Stripe can send a receipt to the customer in test mode
    ...(customerEmail
      ? { customer_email: customerEmail, payment_intent_data: { receipt_email: customerEmail } }
      : {}),
    success_url: `${origin}/kasa/zlozone-zamowienie/${orderId}?success=true&session_id={CHECKOUT_SESSION_ID}${token ? `&token=${encodeURIComponent(token)}` : ""}`,
    cancel_url: `${origin}/kasa?canceled=true`,
    metadata: { orderId },
  });
  return { sessionId: session.id, url: session.url };
});
