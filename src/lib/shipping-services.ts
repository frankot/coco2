import type { ApaczkaService } from "@/types/apaczka";

// Courier Names Per Carrier
const COURIERS = [
  { supplier: "DPD", names: ["dpd kurier"] },
  { supplier: "INPOST", names: ["inpost kurier"] },
  { supplier: "DHL", names: ["dhl parcel kurier", "dhl kurier"] },
];

// Special Services Not Offered In Checkout
const EXCLUDED_NAME = /allegro|smart|europa|max|\bdo\s*\d{1,2}:\d{2}/i;

// One Standard Courier Per Carrier
export function getCourierServices(services: ApaczkaService[]): ApaczkaService[] {
  return COURIERS.flatMap(({ supplier, names }) => {
    const pool = services
      .filter(
        (s) => s.supplier === supplier && s.door_to_door === "1" && !EXCLUDED_NAME.test(s.name)
      )
      .sort((a, b) => a.name.length - b.name.length);
    const service = pool.find((s) => names.includes(s.name.toLowerCase())) ?? pool[0];
    return service ? [service] : [];
  });
}

// Point Service For Carrier
export function findPointService(
  services: ApaczkaService[],
  supplier: string,
  pointId = ""
): ApaczkaService | undefined {
  const supplierId = supplier.trim().toUpperCase();
  const candidates = services.filter(
    (s) => s.supplier === supplierId && s.door_to_point === "1" && s.domestic !== "0"
  );
  const findByName = (pattern: RegExp) => candidates.find((s) => pattern.test(s.name));
  if (supplierId === "INPOST") {
    const punkt = pointId.trim().toUpperCase().startsWith("POP-")
      ? findByName(/punkt/i)
      : undefined;
    return punkt ?? findByName(/paczkomat/i) ?? candidates[0];
  }
  return findByName(/pickup/i) ?? candidates[0];
}
