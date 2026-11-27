/** 'retail' = pembeli umum, 'grosir' = pelanggan terdaftar (diturunkan dari customer_id saat checkout). */
export type Channel = "retail" | "grosir";
/** 'toko' = beli langsung di toko, 'kirim' = pesanan diantar ke toko pelanggan. */
export type Fulfillment = "toko" | "kirim";
export type PaymentMethod = "tunai" | "qris" | "transfer";
/** 'retail' = harga umum, 'grosir' = harga khusus pelanggan, 'manual' = diubah kasir. */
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
  /** Harga umum (pembeli tanpa harga khusus). */
  price_retail: number;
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
  /** Modal per satuan dasar yang dipakai untuk HPP. Kosong = modal rata-rata produk saat ini (dipakai saat edit nota). */
  costPerBase?: number;
  /**
   * Diskon per satuan, diisi salah satu: persen dari harga ATAU rupiah per satuan.
   * Yang lain dihitung otomatis (lihat `unitDiscount` di pricing.ts).
   */
  discountPct?: number;
  discount?: number;
}

export interface Sale {
  id: string;
  invoice_no: string;
  shift_id: string | null;
  channel: Channel;
  customer_id: number | null;
  customer_name: string | null;
  fulfillment: Fulfillment;
  ship_address: string | null;
  due_date: string | null;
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
  /** 0 = asli, 1 = sudah direvisi sekali, dst. */
  revision: number;
  revised_at: string | null;
  driver_name?: string | null;
  vehicle_no?: string | null;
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
  /** Total potongan baris dalam rupiah (potongan per satuan × qty). */
  discount: number;
  /** Potongan yang sama dalam persen dari harga satuan. */
  discount_pct: number;
  /** Jumlah setelah diskon baris. */
  line_total: number;
  cost_total: number;
}

export interface Shift {
  id: string;
  cashier: string;
  user_id?: number | null;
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
  type: "initial" | "in" | "sale" | "void" | "adjust" | "repack" | "return";
  qty_base: number;
  unit_cost: number | null;
  balance_after: number;
  ref_type: string | null;
  ref_id: string | null;
  note: string | null;
}

export interface Customer {
  id: number;
  name: string;
  phone: string | null;
  address: string | null;
  note: string | null;
  active: number;
  created_at: string;
  updated_at: string;
}

export interface SalePayment {
  id: string;
  sale_id: string;
  customer_id: number | null;
  shift_id: string | null;
  created_at: string;
  method: PaymentMethod;
  amount: number;
  /** Nominal uang diserahkan (khusus tunai split payment agar kembalian bisa dicetak). */
  tendered?: number | null;
  /** 'checkout' = split payment saat transaksi, 'receivable' = cicilan/pelunasan piutang. */
  kind?: "checkout" | "receivable";
  cashier: string | null;
  note: string | null;
  status: "ok" | "void";
  void_reason: string | null;
  voided_at: string | null;
}

export interface SaleRefund {
  id: string;
  sale_id: string;
  shift_id: string | null;
  created_at: string;
  method: PaymentMethod;
  amount: number;
  cashier: string | null;
  note: string | null;
}

export interface SaleRevision {
  id: string;
  sale_id: string;
  revision: number;
  revised_at: string;
  cashier: string | null;
  reason: string;
  before_json: string;
}

export interface Supplier {
  id: number;
  name: string;
  phone: string | null;
  address: string | null;
  note: string | null;
  active: number;
  created_at: string;
  updated_at: string;
}

export type PurchaseOrderStatus = "draft" | "ordered" | "partial" | "received" | "cancelled";

export interface PurchaseOrder {
  id: string;
  po_no: string;
  supplier_id: number;
  supplier_name?: string;
  status: PurchaseOrderStatus;
  created_at: string;
  ordered_at: string | null;
  received_at: string | null;
  due_date: string | null;
  total: number;
  note: string | null;
}

export interface PurchaseOrderItem {
  id: string;
  po_id: string;
  product_id: number;
  unit_id: number | null;
  product_name: string;
  unit_name: string;
  factor: number;
  qty_ordered: number;
  qty_received: number;
  unit_cost: number;
  line_total: number;
}

export interface GoodsReceipt {
  id: string;
  receipt_no: string;
  po_id: string | null;
  po_no?: string | null;
  supplier_id: number;
  supplier_name?: string;
  received_at: string;
  total: number;
  paid_initial: number;
  pay_method: PaymentMethod | null;
  due_date: string | null;
  note: string | null;
  balance?: number;
}

export interface GoodsReceiptItem {
  id: string;
  receipt_id: string;
  po_item_id: string | null;
  product_id: number;
  unit_id: number | null;
  product_name: string;
  unit_name: string;
  factor: number;
  qty: number;
  qty_base: number;
  unit_cost: number;
  line_total: number;
  batch_no: string | null;
  expiry_date: string | null;
}

export interface SupplierPayment {
  id: string;
  receipt_id: string;
  supplier_id: number;
  created_at: string;
  method: PaymentMethod;
  amount: number;
  note: string | null;
  status: "ok" | "void";
  void_reason: string | null;
  voided_at: string | null;
}

export interface ProductBatch {
  id: string;
  product_id: number;
  batch_no: string;
  expiry_date: string | null;
  qty_base: number;
  unit_cost: number;
  receipt_id: string | null;
  created_at: string;
}

export interface RepackRecord {
  id: string;
  created_at: string;
  source_product_id: number;
  source_product_name?: string;
  source_base_unit?: string;
  source_qty_base: number;
  target_product_id: number;
  target_product_name?: string;
  target_base_unit?: string;
  target_qty_base: number;
  source_cost_total: number;
  note: string | null;
}

export type DeliveryStatus = "draft" | "konfirmasi" | "siap_kirim" | "terkirim" | "lunas";

export interface DeliveryOrder {
  id: string;
  order_no: string;
  customer_id: number;
  customer_name: string;
  ship_address: string | null;
  driver_name: string | null;
  vehicle_no: string | null;
  status: DeliveryStatus;
  created_at: string;
  confirmed_at: string | null;
  ready_at: string | null;
  shipped_at: string | null;
  paid_at: string | null;
  due_date: string | null;
  subtotal: number;
  discount: number;
  total: number;
  dp_amount: number;
  dp_method: PaymentMethod | null;
  sale_id: string | null;
  invoice_no?: string | null;
  sale_balance?: number | null;
  note: string | null;
}

export interface DeliveryOrderItem {
  id: string;
  order_id: string;
  product_id: number;
  unit_id: number | null;
  product_name: string;
  unit_name: string;
  qty: number;
  factor: number;
  qty_base: number;
  price_type: PriceType;
  unit_price: number;
  discount: number;
  discount_pct: number;
  line_total: number;
}

export type Role = "owner" | "kasir" | "gudang";

export interface User {
  id: number;
  username: string;
  name: string;
  role: Role;
  active: number;
  created_at: string;
  updated_at: string;
}

export type AuditAction =
  | "user_login"
  | "user_logout"
  | "user_save"
  | "sale_void"
  | "sale_edit"
  | "sale_return"
  | "sale_manual_price"
  | "payment_void"
  | "product_price_change"
  | "customer_price_change"
  | "stock_opname"
  | "shift_open"
  | "shift_close"
  | "settings_update"
  | "backup_manual"
  | "backup_auto"
  | "backup_restore";

export interface AuditLog {
  id: string;
  created_at: string;
  user_id: number | null;
  username: string | null;
  user_name: string | null;
  user_role: string | null;
  action: AuditAction | string;
  entity_type: string | null;
  entity_id: string | null;
  summary: string;
  detail_json: string | null;
}

export interface SaleReturn {
  id: string;
  return_no: string;
  sale_id: string;
  customer_id: number | null;
  shift_id: string | null;
  user_id: number | null;
  cashier: string | null;
  created_at: string;
  reason: string;
  total: number;
  cost_total: number;
  credit_applied: number;
  refund_amount: number;
  refund_method: PaymentMethod | null;
  note: string | null;
}

export interface SaleReturnItem {
  id: string;
  return_id: string;
  sale_item_id: string;
  product_id: number;
  product_name: string;
  unit_name: string;
  qty: number;
  factor: number;
  qty_base: number;
  unit_price: number;
  line_total: number;
  cost_total: number;
}

export interface BackupEntry {
  id: string;
  name: string;
  created_at: string;
  size: number;
  kind: "manual" | "auto";
  path?: string;
}
