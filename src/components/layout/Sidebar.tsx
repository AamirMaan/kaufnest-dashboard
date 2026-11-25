"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BrandMark } from "./BrandMark";
import {
  LayoutDashboard,
  BarChart3,
  TrendingUp,
  TrendingDown,
  ShoppingCart,
  Boxes,
  ClipboardList,
  Users,
  ArrowLeftRight,
  Settings,
  Shield,
  Plug,
  Calculator,
  Package,
  Tag,
  MessageSquare,
  LifeBuoy,
  Landmark,
  X,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import type { UserRole } from "@/types";
import { useAccess } from "@/store/useAccess";
import type { Section } from "@/lib/permissions/sections";

type LucideIcon = React.ComponentType<{
  size?: number;
  strokeWidth?: number;
  className?: string;
}>;

interface NavItem {
  label: string;
  href: string;
  Icon: LucideIcon;
  /** Section gating this item; omitted for items with no section (Planner, Support). */
  section?: Section | "users";
}

const NAV_ITEMS: NavItem[] = [
  {
    label: "Overview",
    href: "/dashboard",
    Icon: LayoutDashboard,
    section: "overview",
  },
  {
    label: "Analytics",
    href: "/dashboard/analytics",
    Icon: BarChart3,
    section: "analytics",
  },
  {
    label: "Orders",
    href: "/dashboard/sales",
    Icon: TrendingUp,
    section: "orders",
  },
  {
    label: "Expenses",
    href: "/dashboard/expenses",
    Icon: TrendingDown,
    section: "expenses",
  },
  {
    label: "Purchases",
    href: "/dashboard/purchases",
    Icon: ShoppingCart,
    section: "purchases",
  },
  {
    label: "Payouts",
    href: "/dashboard/payouts",
    Icon: ArrowLeftRight,
    section: "payouts",
  },
  {
    label: "Accounts",
    href: "/dashboard/accounts",
    Icon: Landmark,
    section: "accounts",
  },
  {
    label: "Inventory",
    href: "/dashboard/inventory",
    Icon: Boxes,
    section: "inventory",
  },
  {
    label: "Audit Logs",
    href: "/dashboard/audit-logs",
    Icon: ClipboardList,
    section: "audit_logs",
  },
  {
    label: "Users",
    href: "/dashboard/users",
    Icon: Users,
    section: "users",
  },
  {
    label: "Integrations",
    href: "/dashboard/integrations",
    Icon: Plug,
    section: "integrations",
  },
  {
    label: "Listings",
    href: "/dashboard/listings",
    Icon: Tag,
    section: "listings",
  },
  {
    label: "Messages",
    href: "/dashboard/messages",
    Icon: MessageSquare,
    section: "messages",
  },
  {
    label: "Planner",
    href: "/dashboard/planner",
    Icon: Calculator,
  },
  {
    label: "Support",
    href: "/dashboard/support",
    Icon: LifeBuoy,
  },
  {
    label: "Settings",
    href: "/dashboard/settings",
    Icon: Settings,
    section: "settings",
  },
];

interface SidebarProps {
  role: UserRole;
  isPlatformAdmin?: boolean;
  collapsed: boolean;
  onToggle: () => void;
  mobileOpen: boolean;
  onMobileClose: () => void;
}

export function Sidebar({
  role,
  isPlatformAdmin,
  collapsed,
  onToggle,
  mobileOpen,
  onMobileClose,
}: SidebarProps) {
  const pathname = usePathname();
  const { canSee } = useAccess();

  // canSee() is uncapped by plan — Integrations/Listings/Messages stay in
  // the nav for a user whose role/exception grants them even on a plan
  // that doesn't include the feature; the page itself shows its upgrade
  // screen (Task 5 review, fix round 1, 2026-09-30 user ruling).
  const visibleItems = NAV_ITEMS.filter((item) =>
    !item.section ? true : item.section === "users" ? role === "super_admin" : canSee(item.section)
  );
  const showAdminLink = role === "super_admin" && isPlatformAdmin;
  const showDropshippingLink = isPlatformAdmin;

  return (
    <aside
      className={[
        "fixed md:relative inset-y-0 left-0 z-30",
        "flex flex-col h-full",
        "bg-(--color-sidebar-bg) border-r border-(--color-sidebar-border)",
        "transition-[transform,width] duration-300 ease-in-out",
        mobileOpen ? "translate-x-0" : "-translate-x-full md:translate-x-0",
        "w-64",
        collapsed ? "md:w-16" : "md:w-64",
      ].join(" ")}
    >
      {/* Desktop collapse toggle */}
      <button
        onClick={onToggle}
        title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        className="hidden md:flex absolute right-0 translate-x-1/2 top-[72px] w-6 h-6 rounded-full items-center justify-center bg-(--color-sidebar-bg) border border-(--color-sidebar-border) text-(--color-sidebar-text) hover:text-(--color-sidebar-text-strong) hover:border-(--color-primary) transition-colors duration-150 cursor-pointer z-10 shadow-sm"
      >
        {collapsed ? <ChevronRight size={11} /> : <ChevronLeft size={11} />}
      </button>

      {/* Mobile-only header */}
      <div className="md:hidden flex items-center justify-between px-5 h-14 border-b border-(--color-sidebar-border) shrink-0">
        <div>
          <div className="flex items-center gap-2">
            <BrandMark size={20} />
            <span className="text-xl font-bold text-(--color-sidebar-text-strong) tracking-tight">
              Bought<span className="text-(--color-primary-hover)">opia</span>
            </span>
          </div>
          <p className="text-xs text-(--color-sidebar-text) mt-0.5">Business Dashboard</p>
        </div>
        <button
          onClick={onMobileClose}
          className="p-1.5 rounded-lg text-(--color-sidebar-text) hover:text-(--color-sidebar-text-strong) hover:bg-(--color-sidebar-hover) transition-colors duration-150 cursor-pointer"
          aria-label="Close navigation"
        >
          <X size={16} />
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-3 py-4 space-y-0.5 overflow-y-auto">
        {visibleItems.map((item) => {
          const isActive =
            item.href === "/dashboard"
              ? pathname === "/dashboard"
              : pathname.startsWith(item.href);

          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={onMobileClose}
              title={collapsed ? item.label : undefined}
              className={[
                "flex items-center gap-3 rounded-(--radius-btn) text-sm font-medium transition-colors duration-150",
                collapsed ? "md:justify-center md:px-0 md:py-2.5 px-3 py-2" : "px-3 py-2",
                isActive
                  ? "bg-(--color-primary)/15 text-(--color-sidebar-active-text)"
                  : "text-(--color-sidebar-text) hover:text-(--color-sidebar-text-strong) hover:bg-(--color-sidebar-hover)",
              ].join(" ")}
            >
              <item.Icon size={18} strokeWidth={1.75} className="shrink-0" />
              <span className={collapsed ? "md:hidden" : ""}>{item.label}</span>
            </Link>
          );
        })}

        {(showDropshippingLink || showAdminLink) && (
          <div className="mt-2 pt-2 border-t border-(--color-sidebar-border) space-y-0.5">
            {showDropshippingLink && (
              <Link
                href="/dashboard/dropshipping"
                onClick={onMobileClose}
                title={collapsed ? "Dropshipping" : undefined}
                className={[
                  "flex items-center gap-3 rounded-(--radius-btn) text-sm font-medium transition-colors duration-150",
                  collapsed ? "md:justify-center md:px-0 md:py-2.5 px-3 py-2" : "px-3 py-2",
                  pathname.startsWith("/dashboard/dropshipping")
                    ? "bg-(--color-primary)/15 text-(--color-sidebar-active-text)"
                    : "text-(--color-sidebar-text) hover:text-(--color-sidebar-text-strong) hover:bg-(--color-sidebar-hover)",
                ].join(" ")}
              >
                <Package size={18} strokeWidth={1.75} className="shrink-0" />
                <span className={collapsed ? "md:hidden" : ""}>Dropshipping</span>
              </Link>
            )}
            {showAdminLink && (
              <Link
                href="/admin"
                onClick={onMobileClose}
                title={collapsed ? "Admin Panel" : undefined}
                className={[
                  "flex items-center gap-3 rounded-(--radius-btn) text-sm font-medium transition-colors duration-150",
                  collapsed ? "md:justify-center md:px-0 md:py-2.5 px-3 py-2" : "px-3 py-2",
                  pathname.startsWith("/admin")
                    ? "bg-(--color-primary)/15 text-(--color-sidebar-active-text)"
                    : "text-(--color-sidebar-text) hover:text-(--color-sidebar-text-strong) hover:bg-(--color-sidebar-hover)",
                ].join(" ")}
              >
                <Shield size={18} strokeWidth={1.75} className="shrink-0" />
                <span className={collapsed ? "md:hidden" : ""}>Admin Panel</span>
              </Link>
            )}
          </div>
        )}
      </nav>
    </aside>
  );
}
