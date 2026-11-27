import type { Role, User } from "./types";

export type PageId = "penjualan" | "pelanggan" | "pembelian" | "produk" | "stok" | "shift" | "laporan" | "pengaturan";

export type Permission =
  | "sale:create"
  | "sale:void"
  | "sale:edit"
  | "sale:return"
  | "customer:manage"
  | "price:edit"
  | "receivable:pay"
  | "receivable:void"
  | "product:manage"
  | "stock:in"
  | "stock:opname"
  | "shift:manage"
  | "report:view"
  | "settings:manage"
  | "user:manage"
  | "audit:view"
  | "backup:manage";

export const ROLE_LABEL: Record<Role, string> = {
  owner: "Pemilik",
  kasir: "Kasir",
  gudang: "Gudang",
};

export const ROLE_PAGES: Record<Role, PageId[]> = {
  owner: ["penjualan", "pelanggan", "pembelian", "produk", "stok", "shift", "laporan", "pengaturan"],
  kasir: ["penjualan", "pelanggan", "shift"],
  gudang: ["pembelian", "produk", "stok"],
};

const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  owner: new Set<Permission>([
    "sale:create",
    "sale:void",
    "sale:edit",
    "sale:return",
    "customer:manage",
    "price:edit",
    "receivable:pay",
    "receivable:void",
    "product:manage",
    "stock:in",
    "stock:opname",
    "shift:manage",
    "report:view",
    "settings:manage",
    "user:manage",
    "audit:view",
    "backup:manage",
  ]),
  kasir: new Set<Permission>([
    "sale:create",
    "sale:void",
    "sale:return",
    "customer:manage",
    "receivable:pay",
    "receivable:void",
    "shift:manage",
  ]),
  gudang: new Set<Permission>(["product:manage", "stock:in", "stock:opname"]),
};

export const canAccessPage = (role: Role, page: PageId): boolean => ROLE_PAGES[role].includes(page);

export const canRole = (role: Role, perm: Permission): boolean => ROLE_PERMISSIONS[role].has(perm);

const SESSION_KEY = "noval_pos_session_uid";
let activeUser: User | null = null;

export const currentUser = (): User | null => activeUser;

export function setCurrentUser(user: User | null) {
  activeUser = user;
  try {
    if (typeof window !== "undefined" && typeof window.localStorage !== "undefined") {
      if (user) window.localStorage.setItem(SESSION_KEY, String(user.id));
      else window.localStorage.removeItem(SESSION_KEY);
    }
  } catch {
    // Abaikan kalau storage diblokir (mis. sandbox).
  }
}

export function storedSessionUserId(): number | null {
  try {
    if (typeof window === "undefined" || typeof window.localStorage === "undefined") return null;
    const raw = window.localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const n = parseInt(raw, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export const can = (perm: Permission, user: User | null = activeUser): boolean => {
  if (!user) return true;
  return canRole(user.role, perm);
};

/**
 * Validasi izin pada lapis service.
 * Jika ada pengguna yang login dan rolenya tidak diizinkan, lempar error.
 */
export function assertPermission(perm: Permission, message?: string): void {
  if (!activeUser) return;
  if (!canRole(activeUser.role, perm)) {
    throw new Error(message ?? `Akses ditolak: role ${ROLE_LABEL[activeUser.role]} tidak diizinkan melakukan aksi ini`);
  }
}
