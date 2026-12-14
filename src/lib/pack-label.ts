// Unit Volume From Product Name
function getUnitVolume(name: string): string | null {
  const match = name.match(/(\d+(?:[.,]\d+)?)\s*(ml|l)\b/i);
  return match ? `${match[1].replace(".", ",")} ${match[2].toLowerCase()}` : null;
}

// Pack Label (Zestaw 6 × 1 l)
export function getPackLabel(name: string, itemsPerPack?: number | null): string | null {
  if (!itemsPerPack || itemsPerPack <= 1) return null;
  const volume = getUnitVolume(name);
  return volume ? `Zestaw ${itemsPerPack} × ${volume}` : `Zestaw ${itemsPerPack} szt.`;
}

// Product Name With Pack Label
export function getPackProductName(name: string, itemsPerPack?: number | null): string {
  const label = getPackLabel(name, itemsPerPack);
  return label ? `${name} – ${label.toLowerCase()}` : name;
}

// Pack Count (Polish Plural)
export function formatPackCount(quantity: number, itemsPerPack?: number | null): string {
  if (!itemsPerPack || itemsPerPack <= 1) return `${quantity} szt.`;
  if (quantity === 1) return "1 zestaw";
  const lastDigit = quantity % 10;
  const lastTwoDigits = quantity % 100;
  const isFew = lastDigit >= 2 && lastDigit <= 4 && (lastTwoDigits < 12 || lastTwoDigits > 14);
  return `${quantity} ${isFew ? "zestawy" : "zestawów"}`;
}
