import { stripe } from "@/lib/stripe";
import { createRouteHandler, ApiError, readJson } from "@/lib/api";
import prisma from "@/db";
import { getOrigin } from "@/lib/get-origin";
import { buildOrderLineItems } from "@/lib/order-line-items";

export const POST = createRouteHandler(async ({ req }) => {
  const { orderId, email, token } = await readJson<{
    orderId?: string;
    email?: string;
    token?: string;
  }>(req);
  if (!orderId) throw new ApiError("orderId is required", 400);

  const origin = getOrigin();
  if (!origin) throw new ApiError("No origin found", 500);

  // Saved Order Is The Only Price Source
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      status: true,
      paymentMethod: true,
      shippingCostInCents: true,
      discountAmountInCents: true,
      discountCodeValue: true,
      orderItems: {
        select: {
          quantity: true,
          pricePerItemInCents: true,
          product: { select: { name: true, imagePaths: true, itemsPerPack: true } },
        },
      },
    },
  });
  if (!order || order.orderItems.length === 0) throw new ApiError("Order not found", 404);
  if (order.paymentMethod !== "STRIPE" || order.status !== "PENDING") {
    throw new ApiError("To zamówienie nie oczekuje na płatność online", 400);
  }

  let discounts: { coupon: string }[] = [];
  if (order.discountAmountInCents > 0) {
    const coupon = await stripe.coupons.create({
      amount_off: order.discountAmountInCents,
      currency: "pln",
      duration: "once",
      name: `Rabat: ${order.discountCodeValue || "kod"}`,
    });
    discounts = [{ coupon: coupon.id }];
  }

  const session = await stripe.checkout.sessions.create({
    payment_method_types: ["card", "blik"],
    mode: "payment",
    locale: "pl",
    line_items: buildOrderLineItems(order),
    ...(discounts.length > 0 ? { discounts } : {}),
    // Stripe Receipt Email
    ...(email ? { customer_email: email, payment_intent_data: { receipt_email: email } } : {}),
    success_url: `${origin}/kasa/zlozone-zamowienie/${order.id}?success=true&session_id={CHECKOUT_SESSION_ID}${token ? `&token=${encodeURIComponent(token)}` : ""}`,
    cancel_url: `${origin}/kasa?canceled=true`,
    metadata: { orderId: order.id },
  });
  return { sessionId: session.id, url: session.url };
});
