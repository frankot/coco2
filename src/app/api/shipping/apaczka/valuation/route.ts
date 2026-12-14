import { createRouteHandler, ApiError } from "@/lib/api";
import { z } from "zod";
import { apaczkaLimiter, getClientIp } from "@/lib/rate-limit";
import { getShippingPrices } from "@/lib/shipping-quote";

const valuationSchema = z.object({
  cartItems: z.array(
    z.object({
      id: z.string(),
      quantity: z.number().int().min(1),
    })
  ),
  postalCode: z.string().min(1),
  city: z.string().min(1),
});

export const POST = createRouteHandler(async ({ req }) => {
  const ip = getClientIp(req);
  const check = await apaczkaLimiter.limit(ip);
  if (!check.success) throw new ApiError("Za dużo prób, spróbuj później", 429);

  return getShippingPrices(valuationSchema.parse(await req.json()));
});
