import prisma from "@/db";
import { ApiError } from "@/lib/api";
import Apaczka, { buildApaczkaShipments } from "@/lib/apaczka";
import { getCached, setCached, valuationKey } from "@/lib/apaczka-cache";
import { DEFAULT_QUOTE_ADDRESS, FALLBACK_SHIPPING_COST_IN_CENTS } from "@/lib/delivery";
import { logError } from "@/lib/logger";
import type { ApaczkaService, ApaczkaServiceResponse } from "@/types/apaczka";

export type ShippingPrices = { prices: Record<string, number>; isFallback: boolean };

type QuoteInput = {
  cartItems: { id: string; quantity: number }[];
  postalCode: string;
  city: string;
};

const ALLOWED_SUPPLIERS = ["DPD", "INPOST", "DHL"];
const SERVICES_TTL_MS = 10 * 60 * 1000;
let cachedServices: { data: ApaczkaServiceResponse; expiresAt: number } | null = null;

// Service List (last known list on Apaczka error)
export async function getShippingServices(): Promise<ApaczkaServiceResponse> {
  if (cachedServices && cachedServices.expiresAt > Date.now()) return cachedServices.data;

  try {
    const result = (await Apaczka.serviceStructure()) as unknown as ApaczkaServiceResponse;
    const services = (result.response?.services ?? []).filter(
      (s: ApaczkaService) =>
        ALLOWED_SUPPLIERS.includes(s.supplier) &&
        (s.door_to_door === "1" || s.door_to_point === "1")
    );
    const data = { ...result, response: { ...result.response, services } };
    cachedServices = { data, expiresAt: Date.now() + SERVICES_TTL_MS };
    return data;
  } catch (e) {
    if (cachedServices) return cachedServices.data;
    throw e;
  }
}

// Apaczka Price Table To Grosze
function parsePriceTable(priceTable?: Record<string, { price_gross?: string; price?: string }>) {
  const prices: Record<string, number> = {};
  for (const [serviceId, value] of Object.entries(priceTable ?? {})) {
    const price = Math.round(parseFloat(value.price_gross ?? value.price ?? "0"));
    if (price > 0) prices[serviceId] = price;
  }
  return prices;
}

function getSenderAddress() {
  return {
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
  };
}

// Quote Address (neutral when incomplete)
function getQuoteAddress(postalCode: string, city: string) {
  const digits = postalCode.replace(/\D/g, "");
  if (digits.length !== 5 || !city.trim()) return DEFAULT_QUOTE_ADDRESS;
  return { postalCode: `${digits.slice(0, 2)}-${digits.slice(2)}`, city: city.trim() };
}

// Delivery Prices For Cart
export async function getShippingPrices(input: QuoteInput): Promise<ShippingPrices> {
  const products = await prisma.product.findMany({
    where: {
      id: { in: input.cartItems.map((item) => item.id) },
      isVisible: true,
      OR: [{ isAvailable: true }, { isPreorder: true, preorderAvailableAt: { gt: new Date() } }],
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
  const productMap = new Map(products.map((p) => [p.id, p]));

  let shipmentValueInCents = 0;
  const packItems = input.cartItems.map((item) => {
    const product = productMap.get(item.id);
    if (!product) throw new ApiError(`Produkt ${item.id} nie znaleziony`, 400);
    shipmentValueInCents += product.priceInCents * item.quantity;
    return { ...product, quantity: item.quantity };
  });

  // Customer Address First, Neutral Address Second
  const address = getQuoteAddress(input.postalCode, input.city);
  for (const { postalCode, city } of new Set([address, DEFAULT_QUOTE_ADDRESS])) {
    const cacheKey = valuationKey({ receiverPostal: postalCode, items: input.cartItems });
    const cached = getCached(cacheKey);
    if (cached) return { prices: cached, isFallback: false };

    try {
      const result = await Apaczka.orderValuation({
        service_id: 0,
        address: {
          sender: getSenderAddress(),
          receiver: {
            country_code: "PL",
            name: "",
            line1: "",
            line2: "",
            postal_code: postalCode,
            state_code: "",
            city,
            is_residential: 1,
            contact_person: "",
            email: "",
            phone: "",
          },
        },
        shipment: buildApaczkaShipments(packItems),
        shipment_value: shipmentValueInCents,
        shipment_currency: "PLN",
        pickup: { type: "SELF" },
      });
      const prices = parsePriceTable(result.response?.price_table);
      if (Object.keys(prices).length > 0) {
        setCached(cacheKey, prices);
        return { prices, isFallback: false };
      }
    } catch (e) {
      logError("shipping.quote", e);
    }
  }

  return { prices: {}, isFallback: true };
}

// Price For Service
export function getServicePrice(quote: ShippingPrices, serviceId: string): number | null {
  return quote.isFallback ? FALLBACK_SHIPPING_COST_IN_CENTS : (quote.prices[serviceId] ?? null);
}
