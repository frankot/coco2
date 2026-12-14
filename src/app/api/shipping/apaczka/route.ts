import { createRouteHandler, ApiError } from "@/lib/api";
import { apaczkaLimiter, getClientIp } from "@/lib/rate-limit";
import { getShippingServices } from "@/lib/shipping-quote";

export const GET = createRouteHandler(async ({ req }) => {
  const ip = getClientIp(req);
  const check = await apaczkaLimiter.limit(ip);
  if (!check.success) throw new ApiError("Za dużo prób, spróbuj później", 429);

  return getShippingServices();
});
