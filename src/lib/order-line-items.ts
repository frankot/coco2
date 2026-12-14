import { getPackProductName } from "@/lib/pack-label";

type SavedOrder = {
  shippingCostInCents: number;
  orderItems: {
    quantity: number;
    pricePerItemInCents: number;
    product: { name: string; imagePaths: string[]; itemsPerPack: number };
  }[];
};

// Stripe Delivery Line Item
export function buildShippingLineItem(shippingCostInCents: number) {
  return {
    price_data: {
      currency: "pln",
      product_data: { name: "Dostawa", images: [] as string[] },
      unit_amount: shippingCostInCents,
    },
    quantity: 1,
  };
}

// Stripe Line Items From Saved Order
export function buildOrderLineItems(order: SavedOrder) {
  const lineItems = order.orderItems.map((item) => ({
    price_data: {
      currency: "pln",
      product_data: {
        name: getPackProductName(item.product.name, item.product.itemsPerPack),
        images: item.product.imagePaths.slice(0, 1),
      },
      unit_amount: item.pricePerItemInCents,
    },
    quantity: item.quantity,
  }));

  return order.shippingCostInCents > 0
    ? [...lineItems, buildShippingLineItem(order.shippingCostInCents)]
    : lineItems;
}
