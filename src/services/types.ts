export type Channel = "retail" | "grosir";
export type PaymentMethod = "tunai" | "qris" | "transfer";
export type PriceType = "retail" | "grosir" | "manual";

export interface Category {
  id: number;
  name: string;
}

export interface ProductUnit {
  id: number;
  product_id: number;
  name: string;
  factor: number;
  barcode: string | null;
  price_retail: number;
  price_wholesale: number;
  wholesale_min_qty: number;
  is_default: number;
  sort: number;
  active: number;
}

export interface Product {
  id: number;
  sku: string | null;
  name: string;
  category_id: number | null;
  category_name?: string | null;
  base_unit: string;
  stock_base: number;
  min_stock_base: number;
  avg_cost: number;
  track_stock: number;
  active: number;
  created_at: string;
  updated_at: string;
}

export interface ProductWithUnits extends Product {
  units: ProductUnit[];
}

export interface CartLine {
  key: string;
  product: ProductWithUnits;
  unit: ProductUnit;
  qty: number;
  /** Harga manual (override kasir). null = pakai aturan harga otomatis. */
  manualPrice: number | null;
}

export interface Sale {
  id: string;
  invoice_no: string;
  shift_id: string | null;
  channel: Channel;
  customer_name: string | null;
  cashier: string | null;
  created_at: string;
  subtotal: number;
  discount: number;
  total: number;
  payment_method: PaymentMethod;
  paid: number;
  change_amount: number;
  cost_total: number;
  status: "paid" | "void";
  void_reason: string | null;
  voided_at: string | null;
  note: string | null;
}

export interface SaleItem {
  id: string;
  sale_id: string;
  product_id: number;
  unit_id: number | null;
  product_name: string;
  unit_name: string;
  qty: number;
  factor: number;
  qty_base: number;
  price_type: PriceType;
  unit_price: number;
  line_total: number;
  cost_total: number;
}

export interface Shift {
  id: string;
  cashier: string;
  status: "open" | "closed";
  opened_at: string;
  opening_cash: number;
  closed_at: string | null;
  expected_cash: number | null;
  counted_cash: number | null;
  note: string | null;
}

export interface StockMovement {
  id: string;
  product_id: number;
  created_at: string;
  type: "initial" | "in" | "sale" | "void" | "adjust";
  qty_base: number;
  unit_cost: number | null;
  balance_after: number;
  ref_type: string | null;
  ref_id: string | null;
  note: string | null;
}
