"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { useSession } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  CreditCard,
  BanknoteIcon,
  ShoppingBag,
  LogIn,
  User,
  Trash2,
  Truck,
  Loader2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { formatPLN } from "@/lib/formatter";
import { createOrder } from "./_actions";
import { SHIPPING_COUNTRY, SHIPPING_COUNTRY_NOTICE } from "@/lib/shipping-country";
import { getMaxPacks, RETAIL_MAX_PACKS_MESSAGE } from "@/lib/order-limits";
import {
  DEFAULT_QUOTE_ADDRESS,
  DELIVERY_TIME_NOTICE,
  FALLBACK_SHIPPING_COST_IN_CENTS,
  PREORDER_DELIVERY_NOTICE,
} from "@/lib/delivery";
import { formatPackCount, getPackLabel } from "@/lib/pack-label";
import { ApaczkaService } from "@/types/apaczka";
import { trackBeginCheckout } from "@/lib/analytics";

// Import cart item type from Cart component
type CartItem = {
  id: string;
  name: string;
  priceInCents: number;
  quantity: number;
  imagePath: string;
  itemsPerPack?: number;
  isPreorder?: boolean;
  preorderAvailableAt?: string | null;
};

// Payment method type to match schema
type PaymentMethod = "COD" | "STRIPE" | "INVOICE_DEFERRED";

// Shipping Quote For Cart Contents
type ShippingQuote = {
  cartKey: string;
  prices: Record<string, number>;
  isFallback: boolean;
};

// Point Delivery Carriers
const POINT_MAP_ID = "APACZKA_MAP";
const POINT_SUPPLIERS = [
  { id: "DPD", label: "DPD Pickup" },
  { id: "INPOST", label: "InPost Paczkomat" },
];
const POINT_SUPPLIER_IDS = POINT_SUPPLIERS.map((supplier) => supplier.id);

// Apaczka Price Table To Grosze
function parsePriceTable(priceTable?: Record<string, { price_gross?: string; price?: string }>) {
  const prices: Record<string, number> = {};
  for (const [serviceId, value] of Object.entries(priceTable ?? {})) {
    const price = Math.round(parseFloat(value.price_gross ?? value.price ?? "0"));
    if (price > 0) prices[serviceId] = price;
  }
  return prices;
}

// Checkout Step Heading
function StepHeading({ step, title }: { step: number; title: string }) {
  return (
    <h2 className="flex items-center gap-3 text-xl font-semibold">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-sm text-white">
        {step}
      </span>
      {title}
    </h2>
  );
}

export default function CheckoutPage() {
  const { data: session, status } = useSession();
  const isHurt = session?.user?.accountType === "HURT";
  const router = useRouter();
  const [cartItems, setCartItems] = useState<CartItem[]>([]);
  const [isClient, setIsClient] = useState(false);
  const [checkoutMode, setCheckoutMode] = useState<"guest" | "login" | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [existingOrderId, setExistingOrderId] = useState<string | null>(null);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [newsletterConsent, setNewsletterConsent] = useState(false);
  const [shippingMethods, setShippingMethods] = useState<ApaczkaService[]>([]);
  const [selectedShippingMethod, setSelectedShippingMethod] = useState<string | null>(null);
  const [isLoadingShipping, setIsLoadingShipping] = useState(false);
  const [shippingError, setShippingError] = useState<string | null>(null);
  const [deliveryError, setDeliveryError] = useState<string | null>(null);
  const deliveryRef = useRef<HTMLDivElement | null>(null);
  const [shippingQuote, setShippingQuote] = useState<ShippingQuote | null>(null);
  const [packSizes, setPackSizes] = useState<Record<string, number>>({});
  // Apaczka pickup point selection (for door-to-point services)
  const [selectedPointId, setSelectedPointId] = useState("");
  const [selectedSupplier, setSelectedSupplier] = useState("");
  const [selectedPointType, setSelectedPointType] = useState("");
  const pointInputRef = useRef<HTMLInputElement | null>(null);
  const supplierInputRef = useRef<HTMLInputElement | null>(null);
  const apaczkaMapRef = useRef<any>(null);
  const submittingLock = useRef(false);
  const checkoutTrackedRef = useRef(false);
  const preorderItems = useMemo(() => cartItems.filter((item) => item.isPreorder), [cartItems]);
  const hasPreorder = preorderItems.length > 0;
  const preorderProductIds = useMemo(() => new Set(preorderItems.map((item) => item.id)), [preorderItems]);
  const hasMultiplePreorderTypes = preorderProductIds.size > 1;
  const isPreorderAccountBlocked =
    hasPreorder && Boolean(session?.user?.accountType && session.user.accountType !== "DETAL");
  const activeCartItems = useMemo(
    () => (hasPreorder ? preorderItems : cartItems),
    [cartItems, hasPreorder, preorderItems]
  );
  const hasInactiveStandardItems = hasPreorder && cartItems.some((item) => !item.isPreorder);

  // Discount code state
  const [discountCodeInput, setDiscountCodeInput] = useState("");
  const [appliedDiscount, setAppliedDiscount] = useState<{
    code: string;
    discountType: "PERCENTAGE" | "FIXED_AMOUNT";
    discountAmount: number;
    label: string;
  } | null>(null);
  const [isValidatingDiscount, setIsValidatingDiscount] = useState(false);
  const [discountError, setDiscountError] = useState<string | null>(null);

  // Separate shipping address toggle
  const [sameAddress, setSameAddress] = useState(true);
  // Faktura VAT toggle
  const [wantsFaktura, setWantsFaktura] = useState(false);

  // Canceled-flow: detect return from Stripe without payment
  const searchParams = useSearchParams();
  const isCanceled = searchParams.get("canceled") === "true";
  const [canceledOrderId, setCanceledOrderId] = useState<string | null>(null);
  const [canceledAccessToken, setCanceledAccessToken] = useState<string>("");

  useEffect(() => {
    if (!isCanceled) return;
    const stored = sessionStorage.getItem("lastOrderId");
    const storedToken = sessionStorage.getItem("lastAccessToken") || "";
    if (stored) {
      setCanceledOrderId(stored);
      setCanceledAccessToken(storedToken);
    }
  }, [isCanceled]);

  const [formData, setFormData] = useState({
    firstName: session?.user?.name?.split(" ")[0] || "",
    lastName: session?.user?.name?.split(" ")[1] || "",
    phoneNumber: "",
    email: session?.user?.email || "",
    street: "",
    city: "",
    postalCode: "",
    country: "Polska",
    paymentMethod: "STRIPE" as PaymentMethod,
    shippingMethodId: "",
    // Shipping address fields
    shippingStreet: "",
    shippingCity: "",
    shippingPostalCode: "",
    shippingCountry: "Polska",
    shippingPhoneNumber: "",
    // Faktura fields
    companyName: "",
    nip: "",
  });

  // Load cart items from localStorage and listen for price updates
  useEffect(() => {
    setIsClient(true);
    const loadCart = () => {
      try {
        const savedCart = localStorage.getItem("cart");
        if (savedCart) {
          setCartItems(JSON.parse(savedCart));
        }
      } catch (e) {
        console.error("Failed to parse cart from localStorage:", e);
      }
    };
    loadCart();
    window.addEventListener("cartUpdated", loadCart);
    return () => window.removeEventListener("cartUpdated", loadCart);
  }, []);

  useEffect(() => {
    if (checkoutTrackedRef.current || cartItems.length === 0) return;
    checkoutTrackedRef.current = true;
    trackBeginCheckout(activeCartItems.map((item) => ({
      id: item.id,
      name: item.name,
      priceInCents: item.priceInCents,
      quantity: item.quantity,
    })));
  }, [activeCartItems]);

  // Re-check product availability on checkout entry
  useEffect(() => {
    const validateCartAvailability = async () => {
      try {
        const savedCart = localStorage.getItem("cart");
        if (!savedCart) return;
        const parsed: CartItem[] = JSON.parse(savedCart);
        if (!Array.isArray(parsed) || parsed.length === 0) return;

        const res = await fetch("/api/products");
        if (!res.ok) return;
        const products: {
          id: string;
          isAvailable?: boolean;
          isPreorder?: boolean;
          preorderAvailableAt?: string | null;
          itemsPerPack: number;
        }[] = await res.json();
        setPackSizes(
          Object.fromEntries(products.map((product) => [product.id, product.itemsPerPack]))
        );
        const productMap = new Map(products.map((product) => [product.id, product]));
        const cartHasPreorder = parsed.some((item) => item.isPreorder);
        const now = Date.now();

        const canStayInCart = (item: CartItem) => {
          const product = productMap.get(item.id);
          if (!product) return false;

          if (item.isPreorder) {
            const preorderEndsAt = product.preorderAvailableAt
              ? new Date(product.preorderAvailableAt).getTime()
              : 0;
            return product.isPreorder === true && preorderEndsAt > now;
          }

          if (cartHasPreorder) return true;
          return product.isAvailable === true;
        };

        const removed = parsed.filter((item) => !canStayInCart(item));
        if (removed.length === 0) return;

        const kept = parsed.filter(canStayInCart);
        localStorage.setItem("cart", JSON.stringify(kept));
        window.dispatchEvent(new Event("cartUpdated"));
        setCartItems(kept);

        toast.error(
          `Usunięto z koszyka produkty, których nie można już kupić: ${removed.map((p) => p.name).join(", ")}`,
          { duration: 6000 }
        );
      } catch (e) {
        console.error("Failed to validate cart availability:", e);
      }
    };
    validateCartAvailability();
  }, []);

  // Load Apaczka map widget for pickup points
  useEffect(() => {
    if (isHurt) return;
    // Only needed if user can choose a door-to-point method
    const hasDoorToPoint = shippingMethods.some((s) => s.door_to_point === "1");
    if (!hasDoorToPoint) return;

    const scriptId = "apaczka-map-js";
    if (document.getElementById(scriptId)) {
      // already loaded; initialize combobox if inputs exist
      try {
        // @ts-ignore
        const ApaczkaMap = (window as any).ApaczkaMap;
        if (ApaczkaMap && !apaczkaMapRef.current) {
          apaczkaMapRef.current = new ApaczkaMap({
            app_id: process.env.NEXT_PUBLIC_APACZKA_MAP_APP_ID || "",
            onChange: (record: any) => {
              if (!record) return;
              // Map widget may return foreign_access_point_id, API v1.2.0+ uses foreign_address_id
              const id = record.foreign_access_point_id || record.foreign_address_id || "";
              const supplier = record.supplier || "";
              const ptype =
                record.access_point_type ||
                record.point_type ||
                record.type ||
                record.points_type ||
                "";
              setSelectedPointId(id);
              setSelectedSupplier(supplier);
              setSelectedPointType(ptype);
              if (pointInputRef.current) pointInputRef.current.value = id;
              if (supplierInputRef.current) supplierInputRef.current.value = supplier;
            },
          });
        }
        if (apaczkaMapRef.current && pointInputRef.current) {
          try {
            apaczkaMapRef.current.combobox({
              point_id: pointInputRef.current.id,
              supplier_id: supplierInputRef.current?.id,
              placeholder: "Wybierz punkt dostawy...",
            });
          } catch (e) {
            console.warn("Apaczka combobox init failed", e);
          }
        }
      } catch (e) {
        console.warn("Apaczka map init error", e);
      }
      return;
    }
    const s = document.createElement("script");
    s.id = scriptId;
    s.src = "https://mapa.apaczka.pl/client/apaczka.map.js";
    s.async = true;
    s.onload = () => {
      try {
        // @ts-ignore
        const ApaczkaMap = (window as any).ApaczkaMap;
        if (!ApaczkaMap) return;
        apaczkaMapRef.current = new ApaczkaMap({
          app_id: process.env.NEXT_PUBLIC_APACZKA_MAP_APP_ID || "",
          onChange: (record: any) => {
            if (!record) return;
            // Map widget may return foreign_access_point_id, API v1.2.0+ uses foreign_address_id
            const id = record.foreign_access_point_id || record.foreign_address_id || "";
            const supplier = record.supplier || "";
            const ptype =
              record.access_point_type ||
              record.point_type ||
              record.type ||
              record.points_type ||
              "";
            setSelectedPointId(id);
            setSelectedSupplier(supplier);
            setSelectedPointType(ptype);
            if (pointInputRef.current) pointInputRef.current.value = id;
            if (supplierInputRef.current) supplierInputRef.current.value = supplier;
          },
        });
        // Restrict suppliers on the map widget to match our allowed suppliers
        try {
          apaczkaMapRef.current.setFilterSupplierAllowed(POINT_SUPPLIER_IDS, POINT_SUPPLIER_IDS);
        } catch (e) {
          // Some widget versions may not support setFilterSupplierAllowed
          console.warn("Could not set supplier filter on Apaczka map", e);
        }
        if (pointInputRef.current) {
          // Try to attach combobox to hidden inputs for backwards compatibility
          try {
            apaczkaMapRef.current.combobox({
              point_id: pointInputRef.current.id,
              supplier_id: supplierInputRef.current?.id,
              placeholder: "Wybierz punkt dostawy...",
            });
          } catch (e) {
            console.warn("Apaczka combobox not available", e);
          }
        }

        // If there is an embedded container, try to render the map inline into it.
        try {
          const container = document.getElementById("apaczka-map-container");
          if (container && apaczkaMapRef.current) {
            // Some widget versions support show({ target: element }) or show({ target: 'elementId' })
            // We'll try both patterns and fallback to default show() which opens a modal.
            try {
              apaczkaMapRef.current.show({
                target: container,
                address: {
                  street:
                    (document.getElementById("street") as HTMLInputElement)?.value ||
                    formData.street,
                  city:
                    (document.getElementById("city") as HTMLInputElement)?.value || formData.city,
                },
              });
            } catch (err) {
              try {
                // Try passing element id
                apaczkaMapRef.current.show({
                  target: "apaczka-map-container",
                  address: { street: formData.street, city: formData.city },
                });
              } catch (err2) {
                // Final fallback: open modal map
                apaczkaMapRef.current.show({
                  address: { street: formData.street, city: formData.city },
                });
              }
            }
          }
        } catch (e) {
          console.warn("Could not render apaczka map in container", e);
        }
      } catch (e) {
        console.warn("Apaczka map onload error", e);
      }
    };
    document.body.appendChild(s);
  }, [shippingMethods]);

  // Update form when session changes
  useEffect(() => {
    if (session?.user) {
      setFormData((prev) => ({
        ...prev,
        firstName: session.user.name?.split(" ")[0] || prev.firstName,
        lastName: session.user.name?.split(" ")[1] || prev.lastName,
        email: session.user.email || prev.email,
      }));
    }
  }, [session]);

  // If logged in, fetch profile to prefill default address
  useEffect(() => {
    const fetchProfile = async () => {
      try {
        const res = await fetch("/api/user/profile");
        if (!res.ok) return;
        const data = await res.json();
        const def = (data.addresses || []).find((a: any) => a.isDefault);
        if (def) {
          setFormData((prev) => ({
            ...prev,
            street: def.street || prev.street,
            city: def.city || prev.city,
            postalCode: def.postalCode || prev.postalCode,
            country: SHIPPING_COUNTRY,
            phoneNumber: def.phoneNumber || prev.phoneNumber,
          }));
        }
      } catch (e) {
        // ignore
      }
    };

    if (session?.user) fetchProfile();
  }, [session]);

  // Fetch shipping methods
  useEffect(() => {
    if (isHurt) {
      setIsLoadingShipping(false);
      return;
    }
    const fetchShippingMethods = async () => {
      setIsLoadingShipping(true);
      setShippingError(null);
      try {
        const response = await fetch("/api/shipping/apaczka");
        const data = await response.json();

        console.log("Shipping methods response:", data);

        if (data.status === 200 && data.response?.services) {
          setShippingMethods(data.response.services);
        } else {
          setShippingError(
            data.message ||
              "Nie udało się pobrać metod dostawy. Spróbuj ponownie później lub skontaktuj się z obsługą."
          );
          console.error("Shipping methods error:", data);
        }
      } catch (error) {
        console.error("Error fetching shipping methods:", error);
        setShippingError(
          "Wystąpił błąd podczas pobierania metod dostawy. Spróbuj ponownie później lub skontaktuj się z obsługą."
        );
      } finally {
        setIsLoadingShipping(false);
      }
    };

    fetchShippingMethods();
  }, [isHurt]);

  // Shipping Quote Address
  const deliveryPostalCode = sameAddress ? formData.postalCode : formData.shippingPostalCode;
  const deliveryCity = sameAddress ? formData.city : formData.shippingCity;
  const hasDeliveryAddress = /^\d{2}-\d{3}$/.test(deliveryPostalCode) && deliveryCity.trim() !== "";
  const quotePostalCode = hasDeliveryAddress ? deliveryPostalCode : DEFAULT_QUOTE_ADDRESS.postalCode;
  const quoteCity = hasDeliveryAddress ? deliveryCity : DEFAULT_QUOTE_ADDRESS.city;
  const cartKey = activeCartItems
    .map((item) => `${item.id}:${item.quantity}`)
    .sort()
    .join(",");

  // Shipping Quote Fetch
  useEffect(() => {
    if (status === "loading" || isHurt || !cartKey) return;

    const controller = new AbortController();
    const fetchQuote = async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const res = await fetch("/api/shipping/apaczka/valuation", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              cartItems: activeCartItems.map((item) => ({ id: item.id, quantity: item.quantity })),
              postalCode: quotePostalCode,
              city: quoteCity,
            }),
            signal: controller.signal,
          });
          const data = await res.json();
          const prices = parsePriceTable(data.response?.price_table);
          if (controller.signal.aborted) return;
          if (Object.keys(prices).length > 0) {
            setShippingQuote({ cartKey, prices, isFallback: false });
            return;
          }
        } catch (e) {
          if (controller.signal.aborted) return;
          console.error("Shipping valuation error:", e);
        }
        await new Promise((resolve) => setTimeout(resolve, 1500));
        if (controller.signal.aborted) return;
      }
      setShippingQuote((prev) =>
        prev?.cartKey === cartKey && !prev.isFallback
          ? prev
          : { cartKey, prices: {}, isFallback: true }
      );
    };

    const debounce = setTimeout(fetchQuote, 500);
    return () => {
      clearTimeout(debounce);
      controller.abort();
    };
  }, [cartKey, quotePostalCode, quoteCity, isHurt, status]);

  // Compute visible services depending on selected payment method
  const visibleServices = (() => {
    const allowedSuppliers = ["DPD", "INPOST", "DHL"];
    // Keep only allowed suppliers from the fetched list
    const allowed = shippingMethods.filter((s) => allowedSuppliers.includes(s.supplier));

    // Helper selectors
    const preferName = (s: ApaczkaService, names: string[]) =>
      names.some((n) => s.name.toLowerCase() === n.toLowerCase());
    const badName = (s: ApaczkaService) => {
      const n = s.name.toLowerCase();
      return (
        n.includes("allegro") ||
        n.includes("smart") ||
        n.includes("europa") ||
        n.includes("max") ||
        /\bdo\s*\d{1,2}:\d{2}/.test(n) // time-window services
      );
    };
    const pickCanonical = (
      supplier: string,
      list: ApaczkaService[],
      predicate: (s: ApaczkaService) => boolean,
      preferredNames: string[]
    ) => {
      const pool = list.filter((s) => s.supplier === supplier && predicate(s) && !badName(s));
      if (pool.length === 0) return undefined;
      const exact = pool.find((s) => preferName(s, preferredNames));
      if (exact) return exact;
      // fallback: pick the shortest name as the most generic
      return pool.sort((a, b) => a.name.length - b.name.length)[0];
    };

    // If a supplier doesn't have an exact door_to_door match, fallback to any available non-bad service
    const pickAnyFallback = (supplier: string) => {
      const pool = allowed.filter((s) => s.supplier === supplier && !badName(s));
      if (pool.length === 0) return undefined;
      return pool.sort((a, b) => a.name.length - b.name.length)[0];
    };

    const suppliers = ["DPD", "INPOST", "DHL"] as const;

    if (formData.paymentMethod === "COD") {
      // Exactly 3 door-to-door: create a synthetic 'Pobranie' entry per supplier
      const picks = suppliers
        .map((sup) =>
          pickCanonical(
            sup,
            allowed,
            (s) => s.door_to_door === "1",
            sup === "DPD"
              ? ["DPD Kurier"]
              : sup === "INPOST"
                ? ["InPost Kurier"]
                : ["DHL Parcel Kurier", "DHL Kurier"]
          )
        )
        .filter(Boolean) as ApaczkaService[];
      // Map to synthetic COD-only entries
      return picks.map(
        (d) =>
          ({
            service_id: `${d.service_id}_COD`,
            name: `${d.name} - Pobranie`,
            supplier: d.supplier,
            delivery_time: d.delivery_time,
            door_to_door: d.door_to_door,
            door_to_point: d.door_to_point,
            point_to_point: d.point_to_point,
            // underlying id for API calls
            underlying_service_id: d.service_id,
          }) as any as ApaczkaService
      );
    }

    // STRIPE: 3 door-to-door + 3 door-to-point + 1 point-to-point (e.g., Paczkomaty)
    const d2d = suppliers
      .map((sup) =>
        pickCanonical(
          sup,
          allowed,
          (s) => s.door_to_door === "1",
          sup === "DPD"
            ? ["DPD Kurier"]
            : sup === "INPOST"
              ? ["InPost Kurier"]
              : ["DHL Parcel Kurier", "DHL Kurier"]
        )
      )
      .filter(Boolean) as ApaczkaService[];

    const d2p = suppliers
      .map((sup) =>
        pickCanonical(
          sup,
          allowed,
          (s) => s.door_to_point === "1",
          sup === "DPD"
            ? ["DPD Pickup", "DPD Punkt"]
            : sup === "INPOST"
              ? ["InPost Punkt Odbioru"]
              : ["DHL Parcelshop", "DHL Punkt"]
        )
      )
      .filter(Boolean) as ApaczkaService[];

    // One point-to-point, prefer INPOST Paczkomaty
    const p2pPreferred = pickCanonical("INPOST", allowed, (s) => s.point_to_point === "1", [
      "InPost Paczkomaty",
      "Paczkomaty",
    ]);
    const p2pFallback = suppliers
      .map((sup) => pickCanonical(sup, allowed, (s) => s.point_to_point === "1", []))
      .find(Boolean);
    const p2p = p2pPreferred || p2pFallback;

    // For STRIPE construct synthetic entries: for each supplier create a prepaid row only (card)
    const result: ApaczkaService[] = [];
    suppliers.forEach((sup) => {
      const d = pickCanonical(
        sup,
        allowed,
        (s) => s.door_to_door === "1",
        sup === "DPD"
          ? ["DPD Kurier"]
          : sup === "INPOST"
            ? ["InPost Kurier"]
            : ["DHL Parcel Kurier", "DHL Kurier"]
      );
      if (d) {
        // Prepaid (card) row only
        result.push({
          service_id: `${d.service_id}_PREPAID`,
          name: `${d.name}`,
          supplier: d.supplier,
          delivery_time: d.delivery_time,
          door_to_door: d.door_to_door,
          door_to_point: d.door_to_point,
          point_to_point: d.point_to_point,
          underlying_service_id: d.service_id,
        } as any as ApaczkaService);
      }
    });

    // Do not add per-supplier door-to-point entries. Instead expose a single generic
    // 'Dostawa do punktu' option that opens the Apaczka map. The map will return
    // both supplier and point id which we persist on the order.
    if (p2p || d2p.length > 0) {
      const synthetic: any = {
        service_id: "APACZKA_MAP",
        name: "Dostawa do punktu",
        supplier: "APACZKA_MAP",
        delivery_time: "",
        underlying_service_id: null,
      };
      result.push(synthetic as ApaczkaService);
    }

    return result;
  })();

  // Select Shipping Method
  const selectShippingMethod = (methodId: string | null) => {
    setSelectedShippingMethod(methodId);
    setFormData((prev) => ({ ...prev, shippingMethodId: methodId ?? "" }));
    setSelectedPointId("");
    setSelectedSupplier("");
    setDeliveryError(null);
    setError(null);
  };

  // Paczkomat/pickup-point: max 2 items total (side-by-side packing limit)
  const totalCartQuantity = activeCartItems.reduce((sum, item) => sum + item.quantity, 0);
  const paczkomatDisabled = totalCartQuantity > 2;

  // Retail pack limit (guests + DETAL)
  const maxPacks = getMaxPacks(session?.user?.accountType);
  const atPackLimit = maxPacks !== null && totalCartQuantity >= maxPacks;
  const overPackLimit = maxPacks !== null && totalCartQuantity > maxPacks;

  // Delivery Error Reset After Point Choice
  useEffect(() => {
    if (!selectedPointId) return;
    setDeliveryError(null);
    setError(null);
  }, [selectedPointId]);

  // Point Delivery Reset Over Limit
  useEffect(() => {
    if (!paczkomatDisabled || selectedShippingMethod !== POINT_MAP_ID) return;
    selectShippingMethod(null);
    setDeliveryError(
      "Dostawa do punktu jest dostępna dla maks. 2 zestawów. Wybierz inną metodę dostawy."
    );
  }, [paczkomatDisabled, selectedShippingMethod]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setFormData({
      ...formData,
      [name]: value,
    });
  };

  useEffect(() => {
    if (!hasPreorder || formData.paymentMethod === "STRIPE") return;
    setFormData((prev) => ({ ...prev, paymentMethod: "STRIPE" }));
  }, [hasPreorder, formData.paymentMethod]);

  const handlePaymentMethodChange = (value: string) => {
    if (hasPreorder && value !== "STRIPE") return;
    setFormData({
      ...formData,
      paymentMethod: value as PaymentMethod,
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (cartItems.length === 0) {
      setError("Twój koszyk jest pusty");
      return;
    }

    if (overPackLimit) {
      setError(`${RETAIL_MAX_PACKS_MESSAGE} Zmniejsz ilość w koszyku.`);
      return;
    }

    if (!termsAccepted) {
      setError("Musisz zaakceptować regulamin przed złożeniem zamówienia");
      return;
    }

    if (hasMultiplePreorderTypes) {
      setError("Możesz zamówić tylko jeden typ produktu preorder w jednym zamówieniu.");
      return;
    }

    if (isPreorderAccountBlocked) {
      setError("Preorder jest dostępny tylko dla klientów detalicznych.");
      return;
    }

    // Delivery Choice Check
    const deliveryProblem = getDeliveryProblem();
    if (deliveryProblem) {
      setDeliveryError(deliveryProblem);
      setError(deliveryProblem);
      deliveryRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }

    // Prevent double-submission race (useRef is synchronous, unlike useState)
    if (submittingLock.current) return;
    submittingLock.current = true;
    setIsSubmitting(true);
    setError(null);

    try {
      // Resolve synthetic service ids to real Apaczka service ids
      let resolvedServiceId = formData.shippingMethodId;
      // HURT: no shipping method used; leave empty
      if (isHurt) {
        resolvedServiceId = "";
      } else {
        // If synthetic (ends with _COD, _PREPAID, _D2P) strip suffix and find underlying id
        if (resolvedServiceId && resolvedServiceId.endsWith("_COD")) {
          resolvedServiceId = resolvedServiceId.replace(/_COD$/, "");
        } else if (resolvedServiceId && resolvedServiceId.endsWith("_PREPAID")) {
          resolvedServiceId = resolvedServiceId.replace(/_PREPAID$/, "");
        } else if (resolvedServiceId && resolvedServiceId.endsWith("_D2P")) {
          resolvedServiceId = resolvedServiceId.replace(/_D2P$/, "");
        }

        // If user picked the generic APACZKA_MAP option, resolve by selectedSupplier
        if (formData.shippingMethodId === "APACZKA_MAP") {
          if (!selectedSupplier) {
            setError("Wybierz dostawcę punktu na mapie");
            submittingLock.current = false;
            setIsSubmitting(false);
            return;
          }
          const match = findPointService(selectedSupplier, selectedPointId);
          if (!match) {
            setError("Nie znaleziono usługi punktowej dla wybranego przewoźnika");
            submittingLock.current = false;
            setIsSubmitting(false);
            return;
          }
          resolvedServiceId = match.service_id;
        }

        const serviceMeta = shippingMethods.find((s) => s.service_id === resolvedServiceId);
        if (serviceMeta?.door_to_point === "1" && !selectedPointId) {
          setError("Wybierz punkt odbioru dla tej metody dostawy");
          submittingLock.current = false;
          setIsSubmitting(false);
          return;
        }
      }

      // Strip synthetic suffix (_COD, _PREPAID, _D2P) before looking up in visibleServices
      const lookupId = selectedShippingMethod
        ?.replace(/_COD$/, "")
        .replace(/_PREPAID$/, "")
        .replace(/_D2P$/, "");

      let selectedVisible: ApaczkaService | undefined;
      if (lookupId === "APACZKA_MAP") {
        // For map-based point delivery, find the actual D2P service that was resolved
        selectedVisible = shippingMethods.find((s) => s.service_id === resolvedServiceId);
      } else {
        // Try exact match first (synthetic ID), then stripped ID
        selectedVisible =
          visibleServices.find((s) => s.service_id === selectedShippingMethod) ||
          visibleServices.find((s) => s.service_id === lookupId);
      }

      // Use the same shipping cost the user saw in checkout — skip server re-computation
      const orderShippingCost = getShippingCost();

      // Prepare order data
      const orderData = {
        ...formData,
        cartItems: activeCartItems,
        userId: session?.user?.id,
        shippingMethodId: resolvedServiceId,
        shippingServiceName: selectedVisible?.name || undefined,
        shippingCostInCents: orderShippingCost ?? undefined,
        apaczkaPointId: selectedPointId || undefined,
        apaczkaPointSupplier: selectedSupplier || undefined,
        newsletterConsent,
        discountCode: appliedDiscount?.code || undefined,
        sameAddress,
        wantsFaktura,
        companyName: wantsFaktura ? formData.companyName : undefined,
        nip: wantsFaktura ? formData.nip : undefined,
        shippingStreet: sameAddress ? undefined : formData.shippingStreet,
        shippingCity: sameAddress ? undefined : formData.shippingCity,
        shippingPostalCode: sameAddress ? undefined : formData.shippingPostalCode,
        shippingCountry: sameAddress ? undefined : formData.shippingCountry,
        shippingPhoneNumber: sameAddress ? undefined : formData.shippingPhoneNumber,
      };

      // Submit order to server action
      const result = await createOrder(orderData);

      if (result.success) {
        if (formData.paymentMethod === "STRIPE") {
          // Use the same shipping cost the user saw in checkout — no re-read from DB
          const checkoutShippingCost = getShippingCost();

          // Create Stripe checkout session — map cart items to expected format
          const response = await fetch("/api/payments/stripe/create-checkout-session", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              orderId: result.orderId,
              items: activeCartItems.map((item) => ({
                productId: item.id,
                quantity: item.quantity,
              })),
              email: formData.email,
              token: result.accessToken,
              shippingCostInCents: checkoutShippingCost,
            }),
          });

          const data = await response.json();

          if (!response.ok || !data.url) {
            setError(data.error || "Nie udało się utworzyć sesji płatności. Spróbuj ponownie.");
            submittingLock.current = false;
            setIsSubmitting(false);
            return;
          }

          // Clear cart and redirect to Stripe Checkout
          localStorage.removeItem("cart");
          sessionStorage.setItem("lastOrderId", result.orderId!);
          sessionStorage.setItem("lastAccessToken", result.accessToken || "");
          window.dispatchEvent(new Event("cartUpdated"));
          window.location.href = data.url;
          return;
        } else {
          // Clear cart after successful order
          localStorage.removeItem("cart");
          window.dispatchEvent(new Event("cartUpdated"));

          // Redirect to order confirmation page
          router.push(
            `/kasa/zlozone-zamowienie/${result.orderId}?payment=${formData.paymentMethod}${result.accessToken ? `&token=${encodeURIComponent(result.accessToken)}` : ""}`
          );
        }
      } else {
        setError(result.error || "Wystąpił błąd podczas składania zamówienia");
        const blockedOrderId = (result as any).existingOrderId || null;
        const blockedToken = (result as any).accessToken || "";
        setExistingOrderId(blockedOrderId);
        if (blockedToken) setCanceledAccessToken(blockedToken);
        submittingLock.current = false;
        setIsSubmitting(false);

        // If it's an authentication error, suggest login
        if (result.error?.includes("użytkownika")) {
          setCheckoutMode("login");
        }
      }
    } catch (err) {
      console.error("Order submission error:", err);
      setError("Wystąpił błąd podczas składania zamówienia");
      submittingLock.current = false;
      setIsSubmitting(false);
    }
  };

  const removeItem = (id: string) => {
    const updatedCart = cartItems.filter((item) => item.id !== id);
    setCartItems(updatedCart);
    localStorage.setItem("cart", JSON.stringify(updatedCart));
    window.dispatchEvent(new Event("cartUpdated"));
  };

  const updateQuantity = (id: string, newQuantity: number) => {
    if (newQuantity < 1) {
      removeItem(id);
      return;
    }
    const current = cartItems.find((item) => item.id === id);
    if (current && newQuantity > current.quantity && atPackLimit) return;

    const updatedCart = cartItems.map((item) =>
      item.id === id ? { ...item, quantity: newQuantity } : item
    );

    setCartItems(updatedCart);
    localStorage.setItem("cart", JSON.stringify(updatedCart));
    window.dispatchEvent(new Event("cartUpdated"));
  };

  // Point Service For Carrier
  const findPointService = (supplier: string, pointId = "") => {
    const supplierId = supplier.toUpperCase();
    const candidates = shippingMethods.filter(
      (s) => s.supplier === supplierId && s.door_to_point === "1" && s.domestic !== "0"
    );
    const findByName = (pattern: RegExp) => candidates.find((s) => pattern.test(s.name));
    if (supplierId === "INPOST") {
      const punkt = pointId.toUpperCase().startsWith("POP-") ? findByName(/punkt/i) : undefined;
      return punkt || findByName(/paczkomat/i) || candidates[0];
    }
    return findByName(/pickup/i) || candidates[0];
  };

  // Shipping Prices
  const isQuoteReady = shippingQuote?.cartKey === cartKey;
  const getServicePrice = (serviceId: string): number | null => {
    if (!shippingQuote || !isQuoteReady) return null;
    if (shippingQuote.isFallback) return FALLBACK_SHIPPING_COST_IN_CENTS;
    return shippingQuote.prices[serviceId.replace(/_(COD|PREPAID|D2P)$/, "")] ?? null;
  };
  const getPointPrice = (supplier: string, pointId?: string): number | null => {
    const service = findPointService(supplier, pointId);
    return service ? getServicePrice(service.service_id) : null;
  };
  const isPointSelected = selectedShippingMethod === POINT_MAP_ID && selectedPointId !== "";
  const pointPrices = isPointSelected
    ? [{ label: "", price: getPointPrice(selectedSupplier, selectedPointId) }]
    : POINT_SUPPLIERS.map(({ id, label }) => ({ label, price: getPointPrice(id) }));

  const getShippingCost = (): number | null => {
    if (isHurt) return 0;
    if (!selectedShippingMethod) return null;
    if (selectedShippingMethod === POINT_MAP_ID) {
      return isPointSelected ? getPointPrice(selectedSupplier, selectedPointId) : null;
    }
    return getServicePrice(selectedShippingMethod);
  };

  // Delivery Blocking Reason
  const getDeliveryProblem = (): string | null => {
    if (isHurt) return null;
    if (!selectedShippingMethod) return "Wybierz metodę dostawy";
    if (selectedShippingMethod === POINT_MAP_ID && !isPointSelected) {
      return "Wybierz punkt odbioru na mapie";
    }
    if (!isQuoteReady) return "Przeliczamy koszt dostawy. Spróbuj ponownie za chwilę.";
    if (getShippingCost() === null) {
      return "Ta metoda dostawy jest niedostępna dla tego zamówienia. Wybierz inną.";
    }
    return null;
  };

  // Totals
  const subtotal = activeCartItems.reduce((sum, item) => sum + item.priceInCents * item.quantity, 0);
  const shippingCost = getShippingCost();
  const discountAmount = !appliedDiscount
    ? 0
    : Math.min(
        appliedDiscount.discountType === "PERCENTAGE"
          ? Math.floor((subtotal * appliedDiscount.discountAmount) / 100)
          : appliedDiscount.discountAmount,
        subtotal
      );
  const productsTotal = subtotal - discountAmount;

  const getShippingLabel = () => {
    if (isHurt) return "Dostawa firmowa";
    if (shippingCost !== null) return formatPLN(shippingCost);
    if (!selectedShippingMethod) return "wybierz dostawę";
    if (selectedShippingMethod === POINT_MAP_ID && !isPointSelected) return "wybierz punkt";
    return isQuoteReady ? "niedostępna" : "przeliczanie...";
  };

  const renderTotals = (totalLabel: string) => (
    <>
      <div className="flex justify-between gap-4">
        <span className="text-muted-foreground">Suma częściowa</span>
        <span>{formatPLN(subtotal)}</span>
      </div>
      {discountAmount > 0 && (
        <div className="flex justify-between gap-4 text-green-600">
          <span>Rabat ({appliedDiscount?.label})</span>
          <span>-{formatPLN(discountAmount)}</span>
        </div>
      )}
      <div className="flex justify-between gap-4">
        <span className="text-muted-foreground">Dostawa</span>
        <span>{getShippingLabel()}</span>
      </div>
      <div className="flex justify-between gap-4 font-medium text-lg pt-2">
        <span>{totalLabel}</span>
        <span>
          {shippingCost === null
            ? `${formatPLN(productsTotal)} + dostawa`
            : formatPLN(productsTotal + shippingCost)}
        </span>
      </div>
    </>
  );

  // Point Map
  const openPointMap = () => {
    try {
      apaczkaMapRef.current?.setFilterSupplierAllowed?.(POINT_SUPPLIER_IDS);
      apaczkaMapRef.current?.show?.({
        address: { street: formData.street, city: formData.city },
      });
    } catch (e) {
      console.warn("Could not open Apaczka map", e);
    }
  };

  // Validate discount code
  const handleApplyDiscount = async () => {
    const code = discountCodeInput.trim();
    if (!code) return;

    setIsValidatingDiscount(true);
    setDiscountError(null);

    try {
      const response = await fetch("/api/discount/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, subtotalInCents: subtotal }),
      });

      if (response.status === 429) {
        setDiscountError("Zbyt wiele prób. Spróbuj ponownie za chwilę.");
        return;
      }

      const data = await response.json();
      if (data.valid) {
        setAppliedDiscount({
          code: code.toUpperCase(),
          discountType: data.discountType,
          discountAmount: data.discountAmount,
          label: data.label,
        });
        setDiscountError(null);
      } else {
        setDiscountError(data.error || "Nieprawidłowy kod rabatowy");
      }
    } catch {
      setDiscountError("Błąd weryfikacji kodu. Spróbuj ponownie.");
    } finally {
      setIsValidatingDiscount(false);
    }
  };

  const handleRemoveDiscount = () => {
    setAppliedDiscount(null);
    setDiscountCodeInput("");
    setDiscountError(null);
  };

  // Check if cart is empty
  if (isClient && cartItems.length === 0) {
    // Show canceled banner when returning from Stripe without payment
    if (isCanceled && canceledOrderId) {
      return (
        <div className="container max-w-3xl py-10 px-4 md:px-6">
          <h1 className="text-3xl font-bold mb-6">Kasa</h1>
          <Card className="p-6 bg-amber-50 border-amber-200">
            <p className="font-medium text-lg mb-1">Płatność nie została dokończona</p>
            <p className="text-sm text-muted-foreground mb-4">
              Masz oczekujące zamówienie{" "}
              <span className="font-mono font-medium">#{canceledOrderId}</span>. Możesz wrócić do
              płatności lub złożyć nowe zamówienie.
            </p>
            <div className="flex flex-wrap gap-3">
              <Button asChild>
                <Link
                  href={`/kasa/zlozone-zamowienie/${canceledOrderId}?retry=true${canceledAccessToken ? `&token=${encodeURIComponent(canceledAccessToken)}` : ""}`}
                >
                  Wróć do płatności
                </Link>
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  sessionStorage.removeItem("lastOrderId");
                  sessionStorage.removeItem("lastAccessToken");
                  setCanceledOrderId(null);
                }}
              >
                Nowe zamówienie
              </Button>
            </div>
          </Card>
        </div>
      );
    }

    return (
      <div className="container max-w-3xl py-10 px-4 md:px-6">
        <h1 className="text-3xl font-bold mb-6">Kasa</h1>

        <Card className="p-6 text-center">
          <div className="flex flex-col items-center justify-center py-12">
            <ShoppingBag className="w-16 h-16 text-muted-foreground mb-4" />
            <h2 className="text-xl font-medium mb-2">Twój koszyk jest pusty</h2>
            <p className="text-muted-foreground mb-6">Dodaj produkty do koszyka aby kontynuować</p>
            <Button asChild>
              <Link href="/sklep">Przejdź do sklepu</Link>
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  // If user is not logged in and hasn't chosen checkout mode yet
  if (status !== "loading" && status !== "authenticated" && !checkoutMode) {
    return (
      <div className="container max-w-3xl py-10 px-4 md:px-6">
        <h1 className="text-3xl font-bold mb-6">Kasa</h1>

        <Card className="p-6 space-y-6">
          <div className="space-y-4 text-center">
            <ShoppingBag className="w-12 h-12 mx-auto text-primary" />
            <h2 className="text-xl font-semibold">Wybierz sposób zakupu</h2>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4">
              <Button asChild size="lg" className="flex items-center gap-2 h-20">
                <Link href="/auth/zaloguj?callbackUrl=/kasa">
                  <LogIn className="w-5 h-5" />
                  <div>
                    <div className="font-medium">Zaloguj się</div>
                    <div className="text-xs">Kontynuuj jako użytkownik</div>
                  </div>
                </Link>
              </Button>

              <Button
                onClick={() => setCheckoutMode("guest")}
                variant="outline"
                size="lg"
                className="flex items-center gap-2 h-20"
              >
                <User className="w-5 h-5" />
                <div>
                  <div className="font-medium">Kup jako gość</div>
                  <div className="text-xs">Bez zakładania konta</div>
                </div>
              </Button>
            </div>
          </div>
        </Card>
      </div>
    );
  }

  // Main checkout form (for logged in users or guest mode)
  return (
    <div className="container max-w-6xl py-10 mt-0  px-4 md:px-6 lg:px-8">
      <h1 className="text-3xl font-bold mb-6">Kasa</h1>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 lg:gap-8">
        {/* Checkout Form */}
        <div className="lg:col-span-2 order-2 lg:order-1">
          <form onSubmit={handleSubmit}>
            <div className="space-y-6">
              {/* Step 1 */}
              <StepHeading step={1} title="Dane" />

              {/* Personal Information */}
              <Card className="p-4 md:p-6">
                <h3 className="text-lg font-semibold mb-4">Dane osobowe</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="firstName">Imię</Label>
                    <Input
                      id="firstName"
                      name="firstName"
                      value={formData.firstName}
                      onChange={handleInputChange}
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="lastName">Nazwisko</Label>
                    <Input
                      id="lastName"
                      name="lastName"
                      value={formData.lastName}
                      onChange={handleInputChange}
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="email">Email</Label>
                    <Input
                      id="email"
                      name="email"
                      type="email"
                      value={formData.email}
                      onChange={handleInputChange}
                      required
                    />
                  </div>
                  {/* phone moved to shipping address section */}
                </div>
              </Card>

              {/* Billing Address */}
              <Card className="p-4 md:p-6">
                <h3 className="text-lg font-semibold mb-4">Adres rozliczeniowy</h3>

                {/* Faktura VAT */}
                <div className="flex items-center gap-3 mb-4 p-3 rounded-md border ">
                  <input
                    type="checkbox"
                    id="wantsFaktura"
                    checked={wantsFaktura}
                    onChange={(e) => setWantsFaktura(e.target.checked)}
                    className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary cursor-pointer"
                  />
                  <label htmlFor="wantsFaktura" className="text-sm font-medium cursor-pointer">
                    Chcę fakturę VAT
                  </label>
                </div>

                {wantsFaktura && (
                  <div className="space-y-4 mb-4 p-3 rounded-md border border-primary/20 bg-primary/5">
                    <div className="space-y-2">
                      <Label htmlFor="companyName">Nazwa firmy</Label>
                      <Input
                        id="companyName"
                        name="companyName"
                        value={formData.companyName}
                        onChange={handleInputChange}
                        required
                        placeholder="Nazwa firmy"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="nip">NIP</Label>
                      <Input
                        id="nip"
                        name="nip"
                        value={formData.nip}
                        onChange={handleInputChange}
                        required
                        placeholder="0000000000"
                        maxLength={13}
                      />
                    </div>
                  </div>
                )}

                <div className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="street">Ulica i numer</Label>
                    <Input
                      id="street"
                      name="street"
                      value={formData.street}
                      onChange={handleInputChange}
                      required
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="phoneNumber">Telefon</Label>
                    <Input
                      id="phoneNumber"
                      name="phoneNumber"
                      value={formData.phoneNumber}
                      onChange={handleInputChange}
                      required
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="city">Miasto</Label>
                      <Input
                        id="city"
                        name="city"
                        value={formData.city}
                        onChange={handleInputChange}
                        required
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="postalCode">Kod pocztowy</Label>
                      <Input
                        id="postalCode"
                        name="postalCode"
                        value={formData.postalCode}
                        onChange={handleInputChange}
                        required
                      />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="country">Kraj</Label>
                    <Input id="country" name="country" value={SHIPPING_COUNTRY} readOnly disabled />
                    <p className="text-xs text-muted-foreground">{SHIPPING_COUNTRY_NOTICE}</p>
                  </div>
                </div>
              </Card>

              {/* Same Address Checkbox + Shipping Address */}
              <Card className="p-4 md:p-6">
                <div className="flex items-center gap-3 mb-4">
                  <input
                    type="checkbox"
                    id="sameAddress"
                    checked={sameAddress}
                    onChange={(e) => setSameAddress(e.target.checked)}
                    className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary cursor-pointer"
                  />
                  <label htmlFor="sameAddress" className="text-sm font-medium cursor-pointer">
                    Adres dostawy taki sam jak adres rozliczeniowy
                  </label>
                </div>

                {!sameAddress && (
                  <div className="space-y-4">
                    <h3 className="text-lg font-semibold">Adres dostawy</h3>
                    <div className="space-y-2">
                      <Label htmlFor="shippingStreet">Ulica i numer</Label>
                      <Input
                        id="shippingStreet"
                        name="shippingStreet"
                        value={formData.shippingStreet}
                        onChange={handleInputChange}
                        required
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="shippingPhoneNumber">Telefon</Label>
                      <Input
                        id="shippingPhoneNumber"
                        name="shippingPhoneNumber"
                        value={formData.shippingPhoneNumber}
                        onChange={handleInputChange}
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <Label htmlFor="shippingCity">Miasto</Label>
                        <Input
                          id="shippingCity"
                          name="shippingCity"
                          value={formData.shippingCity}
                          onChange={handleInputChange}
                          required
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="shippingPostalCode">Kod pocztowy</Label>
                        <Input
                          id="shippingPostalCode"
                          name="shippingPostalCode"
                          value={formData.shippingPostalCode}
                          onChange={handleInputChange}
                          required
                        />
                      </div>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="shippingCountry">Kraj</Label>
                      <Input id="shippingCountry" name="shippingCountry" value={SHIPPING_COUNTRY} readOnly disabled />
                      <p className="text-xs text-muted-foreground">{SHIPPING_COUNTRY_NOTICE}</p>
                    </div>
                  </div>
                )}
              </Card>

              {/* Step 2 */}
              <div ref={deliveryRef} className="scroll-mt-28">
                <StepHeading step={2} title="Dostawa" />
              </div>
              {isHurt ? (
                <Card className="p-4 md:p-6">
                  <p className="text-sm text-muted-foreground">
                    Dostawa dla klientów hurtowych jest ustalana indywidualnie po złożeniu
                    zamówienia.
                  </p>
                </Card>
              ) : (
                <Card className="p-4 md:p-6 gap-4">
                  <p className="flex items-center gap-2 font-medium">
                    <Truck className="h-5 w-5 shrink-0 text-primary" />
                    {hasPreorder ? PREORDER_DELIVERY_NOTICE : DELIVERY_TIME_NOTICE}
                  </p>
                  {isLoadingShipping ? (
                    <div className="flex items-center justify-center py-4">
                      <Loader2 className="w-6 h-6 animate-spin" />
                    </div>
                  ) : shippingError ? (
                    <div className="text-red-500">{shippingError}</div>
                  ) : (
                    <RadioGroup
                      value={selectedShippingMethod || ""}
                      aria-label="Metoda dostawy"
                      onValueChange={(value) => {
                        selectShippingMethod(value);
                        if (value === POINT_MAP_ID) openPointMap();
                      }}
                    >
                      {visibleServices.length === 0 ? (
                        <div className="text-sm text-muted-foreground">
                          Brak dostępnych metod dostawy dla wybranej metody płatności
                        </div>
                      ) : (
                        visibleServices.map((method) => {
                          const isMapOption = method.service_id === POINT_MAP_ID;
                          const isActive = selectedShippingMethod === method.service_id;
                          const isOverPointLimit = isMapOption && paczkomatDisabled;
                          const prices = (
                            isMapOption
                              ? pointPrices
                              : [{ label: "", price: getServicePrice(method.service_id) }]
                          ).filter((entry) => entry.price !== null);
                          const isUnavailable = isQuoteReady && prices.length === 0;
                          const isMethodDisabled = isOverPointLimit || (isUnavailable && !isActive);

                          return (
                            <div
                              key={method.service_id}
                              className={`flex flex-col gap-2 border rounded-md p-3 ${
                                isMethodDisabled ? "opacity-60" : ""
                              } ${isActive ? "border-primary bg-primary/5" : ""}`}
                            >
                              <div className="flex items-center gap-3">
                                <RadioGroupItem
                                  value={method.service_id}
                                  id={`shipping-${method.service_id}`}
                                  disabled={isMethodDisabled}
                                  className="shrink-0"
                                />
                                <Label
                                  htmlFor={`shipping-${method.service_id}`}
                                  className="min-h-8 flex-1 cursor-pointer justify-between gap-4 leading-snug"
                                >
                                  <span>{method.name}</span>
                                  <span className="flex flex-col items-end gap-1 text-right">
                                    {isOverPointLimit ? null : !isQuoteReady ? (
                                      <Loader2
                                        className="h-4 w-4 animate-spin"
                                        aria-label="Ładowanie ceny"
                                      />
                                    ) : isUnavailable ? (
                                      <span className="font-normal">niedostępna</span>
                                    ) : (
                                      prices.map(({ label, price }) => (
                                        <span key={label} className="whitespace-nowrap">
                                          {label && (
                                            <span className="font-normal text-muted-foreground">
                                              {label}{" "}
                                            </span>
                                          )}
                                          {formatPLN(price)}
                                        </span>
                                      ))
                                    )}
                                  </span>
                                </Label>
                              </div>
                              {isOverPointLimit && (
                                <div className="pl-7 text-xs text-amber-700">
                                  Dostawa do paczkomatu/punktu dostępna tylko dla maks. 2 zestawów w
                                  koszyku.
                                </div>
                              )}
                              {isMapOption && isActive && !isOverPointLimit && (
                                <div className="pl-7 mt-2 space-y-2">
                                  <Button type="button" variant="outline" onClick={openPointMap}>
                                    {selectedPointId ? "Zmień punkt na mapie" : "Wybierz punkt na mapie"}
                                  </Button>

                                  {/* Apaczka Widget Inputs */}
                                  <input id="apaczka_point_id" ref={pointInputRef} type="hidden" />
                                  <input id="apaczka_supplier" ref={supplierInputRef} type="hidden" />
                                  <input
                                    id="apaczka_point_type"
                                    type="hidden"
                                    value={selectedPointType}
                                    readOnly
                                  />

                                  <div className="text-xs text-muted-foreground">
                                    {selectedPointId ? (
                                      <>
                                        Wybrany punkt: {selectedPointId}{" "}
                                        {selectedSupplier && `(${selectedSupplier})`}
                                      </>
                                    ) : (
                                      <span className="text-red-500">
                                        Wybór punktu jest wymagany dla tej metody
                                      </span>
                                    )}
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                    </RadioGroup>
                  )}
                  {deliveryError && (
                    <p role="alert" className="text-sm text-red-600">
                      {deliveryError}
                    </p>
                  )}
                </Card>
              )}

              {/* Step 3 */}
              <StepHeading step={3} title="Płatność" />
              <Card className="p-4 md:p-6">
                <RadioGroup
                  value={formData.paymentMethod}
                  onValueChange={handlePaymentMethodChange}
                  className="space-y-3"
                >
                  <div className="flex items-center space-x-3 rounded-md border p-3">
                    <RadioGroupItem id="credit-card" value="STRIPE" />
                    <Label
                      htmlFor="credit-card"
                      className="flex items-center gap-2 font-normal w-full cursor-pointer"
                    >
                      <CreditCard className="h-5 w-5" />
                      <div className="grid gap-0.5">
                        <span className="font-medium">Płatność online</span>
                        <span className="text-muted-foreground text-sm">
                          Zapłać szybko i bezpiecznie kartą lub BLIK
                        </span>
                      </div>
                    </Label>
                  </div>
                  {isHurt && !hasPreorder && (
                    <div className="flex items-center space-x-3 rounded-md border p-3">
                      <RadioGroupItem id="invoice-deferred" value="INVOICE_DEFERRED" />
                      <Label
                        htmlFor="invoice-deferred"
                        className="flex items-center gap-2 font-normal w-full cursor-pointer"
                      >
                        <BanknoteIcon className="h-5 w-5" />
                        <div className="grid gap-0.5">
                          <span className="font-medium">
                            Faktura z odroczonym terminem płatności
                          </span>
                          <span className="text-muted-foreground text-sm">
                            Opłać na podstawie faktury wystawionej przez nas
                          </span>
                        </div>
                      </Label>
                    </div>
                  )}
                </RadioGroup>
              </Card>

              {/* Terms and Conditions Acceptance */}
              <div className="flex items-start gap-3 p-4 bg-white shadow rounded-lg">
                <input
                  type="checkbox"
                  id="termsAcceptance"
                  checked={termsAccepted}
                  onChange={(e) => setTermsAccepted(e.target.checked)}
                  className="mt-1 h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary cursor-pointer"
                />
                <label htmlFor="termsAcceptance" className="text-sm leading-relaxed cursor-pointer">
                  Akceptuję{" "}
                  <Link
                    href="/regulamin"
                    target="_blank"
                    className="text-primary hover:underline font-medium"
                  >
                    regulamin sklepu
                  </Link>{" "}
                  i wyrażam zgodę na przetwarzanie moich danych osobowych w celu realizacji
                  zamówienia.
                </label>
              </div>

              {/* Newsletter */}
              <div className="flex items-start gap-3 p-4 bg-white shadow rounded-lg">
                <input
                  type="checkbox"
                  id="newsletterConsent"
                  checked={newsletterConsent}
                  onChange={(e) => setNewsletterConsent(e.target.checked)}
                  className="mt-1 h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary cursor-pointer"
                />
                <label
                  htmlFor="newsletterConsent"
                  className="text-sm leading-relaxed cursor-pointer"
                >
                  Chcę otrzymywać newsletter z promocjami i nowościami (opcjonalnie)
                </label>
              </div>

              {/* Mobile Totals */}
              <Card className="p-4 gap-2 lg:hidden">{renderTotals("Do zapłaty")}</Card>

              {formData.paymentMethod === "STRIPE" && (
                <p className="text-center text-sm text-muted-foreground">
                  BLIK lub kartę wybierzesz na następnym ekranie, po przekierowaniu do płatności.
                </p>
              )}

              <Button
                type="submit"
                size="lg"
                className="w-full"
                disabled={isSubmitting || !termsAccepted || hasMultiplePreorderTypes || isPreorderAccountBlocked}
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Przetwarzanie...
                  </>
                ) : (
                  "Złóż zamówienie"
                )}
              </Button>

              {error && (
                <div className="bg-red-50 border border-red-200 text-red-700 p-4 rounded-md">
                  <p>{error}</p>
                  {existingOrderId && (
                    <Button
                      asChild
                      variant="link"
                      className="mt-2 p-0 h-auto text-red-700 underline"
                    >
                      <Link
                        href={`/kasa/zlozone-zamowienie/${existingOrderId}?retry=true${canceledAccessToken ? `&token=${encodeURIComponent(canceledAccessToken)}` : ""}`}
                      >
                        Przejdź do zamówienia #{existingOrderId}
                      </Link>
                    </Button>
                  )}
                </div>
              )}
            </div>
          </form>
        </div>

        {/* Order Summary */}
        <div className="order-1 lg:order-2">
          <Card className="p-4 md:p-6 space-y-4 lg:sticky lg:top-28">
            <h2 className="text-lg md:text-xl font-semibold mb-2">Podsumowanie zamówienia</h2>

            {hasInactiveStandardItems && (
              <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                Produkty preorder i standardowe muszą zostać opłacone osobno. Produkty standardowe są pominięte w tym zamówieniu.
              </div>
            )}
            {hasMultiplePreorderTypes && (
              <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                Możesz zamówić tylko jeden typ produktu preorder w jednym zamówieniu.
              </div>
            )}
            {isPreorderAccountBlocked && (
              <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                Preorder jest dostępny tylko dla klientów detalicznych.
              </div>
            )}

            <div className="space-y-0">
              {cartItems.map((item, index) => {
                const inactive = hasPreorder && !item.isPreorder;
                const itemsPerPack = packSizes[item.id] ?? item.itemsPerPack;
                const packLabel = getPackLabel(item.name, itemsPerPack);

                return (
                <div
                  key={item.id}
                  className={`py-4 flex gap-4 ${inactive ? "opacity-45" : ""} ${index !== cartItems.length - 1 ? "border-b" : ""}`}
                >
                  <div className="relative h-16 w-16 overflow-hidden rounded-md border">
                    <Image
                      src={item.imagePath}
                      alt={item.name}
                      fill
                      className="object-cover"
                      sizes="64px"
                    />
                  </div>
                  <div className="flex-1 space-y-1">
                    <div className="flex justify-between">
                      <div>
                        <h3 className="font-medium">{item.name}</h3>
                        {packLabel && <p className="text-sm text-muted-foreground">{packLabel}</p>}
                        {item.isPreorder && (
                          <span className="mt-1 inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                            PREORDER
                          </span>
                        )}
                        {inactive && (
                          <p className="mt-1 text-xs text-amber-700">
                            Pominięty w zamówieniu preorder.
                          </p>
                        )}
                      </div>
                      <p className="font-medium">
                        {inactive ? "—" : formatPLN(item.priceInCents * item.quantity)}
                      </p>
                    </div>
                    <div className="flex items-center justify-between text-sm text-muted-foreground">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => updateQuantity(item.id, item.quantity - 1)}
                          className="min-h-12 min-w-12 rounded-full border flex items-center justify-center hover:bg-accent"
                          aria-label={`Zmniejsz ilość produktu ${item.name}`}
                        >
                          -
                        </button>
                        <span className="whitespace-nowrap">
                          {formatPackCount(item.quantity, itemsPerPack)}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateQuantity(item.id, item.quantity + 1)}
                          disabled={atPackLimit}
                          title={atPackLimit ? RETAIL_MAX_PACKS_MESSAGE : undefined}
                          className="min-h-12 min-w-12 rounded-full border flex items-center justify-center hover:bg-accent disabled:opacity-40 disabled:cursor-not-allowed"
                          aria-label={`Zwiększ ilość produktu ${item.name}`}
                        >
                          +
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeItem(item.id)}
                        className="text-red-500 hover:text-red-700 min-h-12 min-w-12 flex items-center justify-center"
                        aria-label={`Usuń ${item.name} z koszyka`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </div>
              );
              })}
            </div>

            {/* Discount Code */}
            <div className="border-t mx-4 pt-4">
              {appliedDiscount ? (
                <div className="flex items-center justify-between bg-green-50 rounded-md px-3 py-2 mb-2">
                  <div className="text-sm text-green-700">
                    <span className="font-mono font-medium">{appliedDiscount.code}</span>
                    <span className="ml-1">(-{appliedDiscount.label})</span>
                  </div>
                  <button
                    type="button"
                    onClick={handleRemoveDiscount}
                    className="text-green-700 hover:text-green-900 min-h-12 min-w-12 flex items-center justify-center"
                    aria-label="Usuń kod rabatowy"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                <div className="mb-2">
                  <div className="flex gap-2">
                    <Input
                      value={discountCodeInput}
                      onChange={(e) => setDiscountCodeInput(e.target.value)}
                      placeholder="Kod rabatowy"
                      className="uppercase text-sm"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleApplyDiscount();
                        }
                      }}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleApplyDiscount}
                      disabled={isValidatingDiscount || !discountCodeInput.trim()}
                      className="shrink-0"
                    >
                      {isValidatingDiscount ? "..." : "Zastosuj"}
                    </Button>
                  </div>
                  {discountError && (
                    <p className="text-xs text-destructive mt-1">{discountError}</p>
                  )}
                </div>
              )}
            </div>

            <div className="border-t mx-4 pt-4 space-y-2">
              {renderTotals("Razem")}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
