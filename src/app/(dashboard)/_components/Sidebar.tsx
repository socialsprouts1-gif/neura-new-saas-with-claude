"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import BrandMark from "@/components/ui/BrandMark";
import type { AppBrand } from "@/lib/app-brand";
import { pathAllowed } from "@/lib/features";
import { useEffect, useState, type ReactNode } from "react";
import {
  Bell,
  BookOpen,
  Bot,
  Building2,
  CalendarCheck,
  CalendarDays,
  ChevronRight,
  Code2,
  CreditCard,
  DollarSign,
  Droplets,
  HelpCircle,
  Image as ImageIcon,
  LayoutDashboard,
  LifeBuoy,
  Megaphone,
  MessageCircle,
  MoreHorizontal,
  Phone,
  Plug,
  Radio,
  Send,
  Settings,
  Shield,
  ShoppingBag,
  Sparkles,
  Store,
  Truck,
  Users,
  Wallet,
} from "lucide-react";
import { InstagramGlyph } from "@/components/landing/BrandGlyphs";

// The navigation, in the order the product presents it. One heading, then
// a flat list in which Leads, Manage and Invoice expand in place. Anything
// not built yet is listed where it belongs and marked, rather than being
// left out of the sequence or linked to a page that does nothing.

interface NavChild {
  label: string;
  href: string;
  soon?: boolean;
}

interface NavItem {
  /**
   * Any component that takes a className, not a Lucide icon specifically.
   *
   * Lucide dropped its brand marks, so the Instagram entry uses the
   * hand-drawn glyph the landing page already had. Both are rendered the
   * same way and the only thing the sidebar needs of either is that it
   * accepts the sizing class.
   */
  icon: (props: { className?: string }) => ReactNode;
  label: string;
  href: string;
  soon?: boolean;
  /**
   * Hidden until a courier account is connected.
   *
   * Separate from the feature flags: those say what a plan includes,
   * this says whether the thing has anything to talk to. A shipping
   * screen with no courier behind it is a screen where every button
   * fails, which reads as broken rather than unconfigured.
   */
  needsCourier?: boolean;
  children?: NavChild[];
}

const PLATFORM: NavItem[] = [
  { icon: LayoutDashboard, label: "Dashboard", href: "/overview" },
  { icon: MessageCircle, label: "Inbox", href: "/inbox" },
  { icon: Phone, label: "WhatsApp Numbers", href: "/numbers" },
  {
    icon: Users,
    label: "Leads",
    href: "/leads/board",
    children: [
      { label: "Board", href: "/leads/board" },
      { label: "Lead Status", href: "/leads/status" },
    ],
  },
  { icon: Droplets, label: "Drip Campaigns", href: "/drip" },
  { icon: Bell, label: "Reminders", href: "/reminders" },
  { icon: Send, label: "Scheduled", href: "/scheduled" },
  { icon: CalendarCheck, label: "Appointments", href: "/appointments" },
  { icon: CalendarDays, label: "Meetings", href: "/meetings" },
  { icon: LifeBuoy, label: "My support", href: "/support" },
];

const MAIN: NavItem[] = [
  {
    icon: Settings,
    label: "Manage",
    href: "/templates",
    children: [
      { label: "Whatsapp Templates", href: "/templates" },
      { label: "Groups", href: "/groups" },
      { label: "Contacts", href: "/contacts" },
      { label: "Transactions", href: "/transactions" },
      { label: "Campaigns", href: "/campaigns" },
      { label: "Whatsapp Forms", href: "/forms" },
      { label: "Canned Messages", href: "/canned-messages" },
      { label: "Tags", href: "/tags" },
      { label: "Columns", href: "/columns" },
      { label: "Opts Management", href: "/opts" },
      { label: "Automations", href: "/automations" },
    ],
  },
  {
    icon: DollarSign,
    label: "Invoice",
    href: "/invoice/list",
    children: [
      { label: "Invoices", href: "/invoice/list" },
      { label: "Recurring", href: "/invoice/recurring" },
      { label: "Settings", href: "/invoice/settings" },
    ],
  },
  { icon: Plug, label: "Integrations", href: "/integrations" },
  // Next to Integrations because that is where somebody looks for it,
  // and the two answer the same question from opposite ends: that one
  // connects a service we support, this one lets any system at all tell
  // us what happened.
  { icon: Radio, label: "Connections", href: "/connections" },
  { icon: ShoppingBag, label: "Commerce", href: "/commerce" },
  // Only once a courier account is connected. A shipping screen with
  // no courier behind it is a screen where every button fails.
  { icon: Truck, label: "Shipments", href: "/shipments", needsCourier: true },
  { icon: Wallet, label: "WA Pay", href: "/wa-pay" },
  { icon: ImageIcon, label: "Gallery", href: "/gallery" },
  { icon: InstagramGlyph, label: "Instagram", href: "/instagram" },
  { icon: HelpCircle, label: "FAQ Bot", href: "/faq-bot" },
  { icon: Bot, label: "Chatbot", href: "/chatbot" },
  { icon: Sparkles, label: "AI Assistant", href: "/ai-assistant" },
  { icon: Building2, label: "Organizations", href: "/organizations" },
  { icon: Code2, label: "API Endpoints", href: "/api-endpoints" },
  { icon: CreditCard, label: "Billing", href: "/billing" },
  { icon: Wallet, label: "WhatsApp Wallet", href: "/wallet" },
  // Last, under Billing. Reference rather than daily work — somebody who
  // needs it goes looking, and it should not sit between the Dashboard
  // and the Inbox for everyone who does not.
  { icon: BookOpen, label: "Guides", href: "/guides" },
  { icon: Settings, label: "Settings", href: "/settings" },
];

/**
 * The eight that earn a permanent place.
 *
 * The full list is thirty entries, which is right for a product that
 * does thirty things and wrong as the thing you steer with: a rail you
 * have to read top to bottom is a rail you stop reading. These are the
 * screens somebody opens during a working day; everything else is one
 * press away under More, and nothing is removed.
 *
 * `match` is a path prefix, for the entries whose section has pages
 * under it — /chatbot/<id> is still Chatbots, and /invoice/recurring is
 * still Invoices. Entries without one light up on an exact path only,
 * so Settings does not glow on every screen that happens to start with
 * the same letters.
 */
const RAIL: Array<{
  icon: (props: { className?: string }) => ReactNode;
  label: string;
  href: string;
  match?: string;
}> = [
  { icon: LayoutDashboard, label: "Home", href: "/overview" },
  { icon: MessageCircle, label: "Inbox", href: "/inbox" },
  { icon: Bot, label: "Chatbots", href: "/chatbot", match: "/chatbot" },
  { icon: Megaphone, label: "Broadcasts", href: "/campaigns" },
  { icon: Users, label: "Contacts", href: "/contacts" },
  { icon: CalendarCheck, label: "Bookings", href: "/appointments" },
  { icon: DollarSign, label: "Invoices", href: "/invoice/list", match: "/invoice" },
  { icon: Settings, label: "Settings", href: "/settings" },
];

/**
 * Everything below the brand mark. Shared by the More drawer and the
 * mobile drawer so the two can never drift — one list, rendered twice.
 */
export function SidebarNav({
  isPlatformAdmin = false,
  ownsBrand = false,
  features = {},
  courierConnected = false,
  onNavigate,
}: {
  isPlatformAdmin?: boolean;
  /** Whether this person resells the product under their own brand. */
  ownsBrand?: boolean;
  /** Feature key → allowed. A key that is absent counts as allowed. */
  features?: Record<string, boolean>;
  /** Whether a courier account is connected, for the entries that need one. */
  courierConnected?: boolean;
  /** Called when a link is followed, so the drawer can shut behind it. */
  onNavigate?: () => void;
}) {
  const pathname = usePathname();

  // Hidden here and refused on the page itself. Hiding alone would leave a
  // bookmarked URL working, which is not what "off" means to anyone.
  const visible = (items: NavItem[]): NavItem[] =>
    items
      .filter((item) => pathAllowed(item.href, features))
      .filter((item) => !item.needsCourier || courierConnected)
      .map((item) =>
        item.children
          ? { ...item, children: item.children.filter((child) => pathAllowed(child.href, features)) }
          : item
      )
      // A parent whose every child is switched off has nothing left to open.
      .filter((item) => !item.children || item.children.length > 0);

  const platform = visible(PLATFORM);
  const main = visible(MAIN);

  return (
    <>
      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-4 overscroll-contain">
        <div className="text-[11px] font-semibold uppercase tracking-widest text-white/30 px-3 mb-2">
          Platform
        </div>
        <div className="space-y-0.5 mb-4">
          {platform.map((item) => (
            <NavEntry key={item.label} item={item} pathname={pathname} onNavigate={onNavigate} />
          ))}
        </div>

        <div className="space-y-0.5">
          {main.map((item) => (
            <NavEntry key={item.label} item={item} pathname={pathname} onNavigate={onNavigate} />
          ))}
        </div>
      </nav>

      {/* An agency reselling under their own name. Their clients and their
          branding live on a screen of their own, because none of it is a
          thing a workspace has — and without a link to it they would have
          to be told the URL, once, and remember it. */}
      {ownsBrand && (
        <div className="border-t border-white/8 p-3 flex-shrink-0">
          <Link
            href="/agency"
            onClick={onNavigate}
            className="flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium text-accent-ink hover:bg-accent/10 transition-all"
          >
            <Store className="w-4 h-4 flex-shrink-0" />
            Agency panel
          </Link>
        </div>
      )}

      {/* Only rendered for platform staff. Hiding it is a convenience, not the
          control — /admin re-checks server-side and RLS enforces the rest. */}
      {isPlatformAdmin && (
        <div className="border-t border-white/8 p-3 flex-shrink-0">
          <Link
            href="/admin"
            onClick={onNavigate}
            className="flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium text-[#A855F7] hover:bg-[#A855F7]/10 transition-all"
          >
            <Shield className="w-4 h-4 flex-shrink-0" />
            Admin panel
          </Link>
        </div>
      )}
    </>
  );
}

/**
 * The brand block at the top of both the rail and the drawer.
 *
 * Reads what was uploaded under Admin → Landing → Brand. It used to be
 * hardcoded, so an operator could upload a logo, see it on the landing
 * page, and still be looking at the stock mark on every screen they
 * actually work in.
 */
export function SidebarBrand({ brand }: { brand?: AppBrand }) {
  const name = brand?.name?.trim() || "Neura";
  const accent = brand?.nameAccent?.trim() ?? "Chat";

  return (
    <div className="flex items-center gap-2.5 px-4 h-16 flex-shrink-0">
      <BrandMark
        size={34}
        src={brand?.logoUrl}
        alt={[name, accent].filter(Boolean).join(" ")}
        plain
      />
      <div className="min-w-0">
        <div className="font-bold text-sm leading-tight whitespace-nowrap">
          {name} {accent && <span className="gradient-text-green">{accent}</span>}
        </div>
        <div className="text-[11px] uppercase tracking-widest text-white/30">
          {brand?.tagline?.trim() || "Business inbox"}
        </div>
      </div>
    </div>
  );
}

/**
 * The permanent rail: eight icons with their names under them.
 *
 * Below the desktop breakpoint it is not rendered at all rather than
 * hidden with CSS — on a phone it was taking most of the screen and
 * pushing every page off the right edge, which is what made the whole
 * product unusable on a phone. MobileNav's drawer carries the same list
 * instead.
 *
 * Labels under the icons, not tooltips. An icon rail without words is a
 * guessing game for anybody who did not build it, and a tooltip is
 * something nobody on a trackpad ever sees.
 */
export default function Sidebar({
  isPlatformAdmin = false,
  ownsBrand = false,
  features = {},
  courierConnected = false,
  brand,
}: {
  isPlatformAdmin?: boolean;
  ownsBrand?: boolean;
  features?: Record<string, boolean>;
  courierConnected?: boolean;
  brand?: AppBrand;
}) {
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);

  // Escape shuts it, because it covers the page and the first thing
  // anybody does to a thing covering the page is press Escape.
  useEffect(() => {
    if (!moreOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMoreOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [moreOpen]);

  // Hidden here and refused on the page itself, same as the full list.
  const items = RAIL.filter((item) => pathAllowed(item.href, features));

  return (
    <>
      {/* A floating ink rail, not a bordered column. The gap around it
          and the radius are what make the page read as cards on a
          surface; a full-height panel flush to the edge with a hairline
          border is the same colours arranged as a spreadsheet. */}
      <aside className="on-ink hidden lg:flex flex-col items-center w-[5.75rem] rounded-[1.75rem] my-3 ml-3 h-[calc(100dvh-1.5rem)] sticky top-3 flex-shrink-0 overflow-hidden">
        <Link href="/overview" className="h-16 flex items-center flex-shrink-0" aria-label="Dashboard">
          <BrandMark size={34} src={brand?.logoUrl} alt={brand?.name?.trim() || "Neura Chat"} plain />
        </Link>

        <nav className="flex-1 overflow-y-auto overscroll-contain w-full px-2 pb-2 space-y-1">
          {items.map((item) => {
            const active = item.match
              ? pathname === item.href || pathname.startsWith(`${item.match}/`)
              : pathname === item.href;

            return (
              <Link
                key={item.href}
                href={item.href}
                // A solid pill, not a tinted outline. On a dark rail a
                // 10% wash reads as "slightly different" at a glance;
                // the point of the marker is to be findable without
                // reading, which is what the filled shape does.
                className={`flex flex-col items-center gap-1 py-2.5 rounded-2xl transition-colors ${
                  active
                    ? "bg-[var(--accent)] text-[#0D110D]"
                    : "text-white/55 hover:text-[#FFFFFF] hover:bg-white/8"
                }`}
              >
                <item.icon className="w-5 h-5" />
                <span className="text-[10.5px] font-semibold leading-none text-center">
                  {item.label}
                </span>
              </Link>
            );
          })}
        </nav>

        {/* Everything else. Not a dustbin: the whole product is in here,
            including the eight above it, so nothing has to be
            remembered as "that one that used to be in the list". */}
        <div className="w-full px-2 pb-3 flex-shrink-0">
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            aria-expanded={moreOpen}
            className={`w-full flex flex-col items-center gap-1 py-2.5 rounded-2xl transition-colors ${
              moreOpen
                ? "bg-white/12 text-[#FFFFFF]"
                : "text-white/55 hover:text-[#FFFFFF] hover:bg-white/8"
            }`}
          >
            <MoreHorizontal className="w-5 h-5" />
            <span className="text-[10.5px] font-semibold leading-none">More</span>
          </button>
        </div>
      </aside>

      {moreOpen && (
        <>
          {/* Dimmed, so the drawer reads as being in front of the page
              rather than as part of it, and so a press anywhere shuts
              it. */}
          <button
            type="button"
            aria-label="Close the menu"
            onClick={() => setMoreOpen(false)}
            className="hidden lg:block fixed inset-0 z-40 bg-black/45 cursor-default"
          />
          <div className="on-ink hidden lg:flex fixed left-[6.5rem] top-3 bottom-3 z-50 w-64 rounded-[1.75rem] flex-col overflow-hidden shadow-2xl">
            <SidebarBrand brand={brand} />
            <SidebarNav
              isPlatformAdmin={isPlatformAdmin}
              ownsBrand={ownsBrand}
              features={features}
              courierConnected={courierConnected}
              onNavigate={() => setMoreOpen(false)}
            />
          </div>
        </>
      )}
    </>
  );
}

/**
 * One nav row. A parent stays open while you are anywhere inside it, so the
 * child you came from is still on screen when you land.
 *
 * An item marked `soon` is rendered in place but not linked: leaving it out
 * would break the sequence, and linking it would promise a page that does
 * nothing.
 */
function NavEntry({
  item,
  pathname,
  onNavigate,
}: {
  item: NavItem;
  pathname: string;
  onNavigate?: () => void;
}) {
  const inside = item.children?.some((child) => pathname === child.href) ?? false;
  const [open, setOpen] = useState(inside);

  if (item.children) {
    return (
      <div>
        <button
          type="button"
          onClick={() => setOpen((current) => !current)}
          aria-expanded={open || inside}
          className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-full text-sm font-medium transition-all duration-200 ${
            inside ? "text-accent-ink" : "text-white/60 hover:text-white hover:bg-white/5"
          }`}
        >
          <item.icon className={`w-4 h-4 flex-shrink-0 ${inside ? "text-accent-ink" : ""}`} />
          {item.label}
          <ChevronRight
            className={`ml-auto w-3.5 h-3.5 transition-transform ${
              open || inside ? "rotate-90" : ""
            }`}
          />
        </button>

        {(open || inside) && (
          <div className="ml-4 pl-3 border-l border-white/8 space-y-0.5 mt-0.5 mb-1">
            {item.children.map((child) =>
              child.soon ? (
                <SoonRow key={child.label} label={child.label} />
              ) : (
                <Link
                  key={child.href}
                  href={child.href}
                  onClick={onNavigate}
                  className={`block px-3 py-2 rounded-lg text-[14px] transition-colors ${
                    pathname === child.href
                      ? "text-accent-ink bg-accent/8"
                      : "text-white/50 hover:text-white hover:bg-white/5"
                  }`}
                >
                  {child.label}
                </Link>
              )
            )}
          </div>
        )}
      </div>
    );
  }

  if (item.soon) {
    return <SoonRow label={item.label} icon={item.icon} />;
  }

  const isActive = pathname === item.href;
  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      // A solid pill, not a tinted outline. On a dark rail a 10% wash
      // reads as "slightly different" at a glance; the point of the
      // marker is to be findable without reading, which is what the
      // filled shape does and the tint does not.
      className={`flex items-center gap-3 px-3 py-2.5 rounded-full text-sm font-medium transition-all duration-200 ${
        isActive
          ? "bg-[var(--accent)] text-[#0D110D] font-semibold"
          : "text-white/60 hover:text-white hover:bg-white/5"
      }`}
    >
      <item.icon className={`w-4 h-4 flex-shrink-0 ${isActive ? "text-[#0D110D]" : ""}`} />
      {item.label}
      {isActive && <span className="ml-auto w-1.5 h-1.5 rounded-full bg-[#0D110D]" />}
    </Link>
  );
}

/** Holds an unbuilt item's place without pretending it is clickable. */
function SoonRow({
  label,
  icon: Icon,
}: {
  label: string;
  icon?: (props: { className?: string }) => ReactNode;
}) {
  return (
    <div
      title="Not built yet"
      aria-disabled="true"
      className={`flex items-center gap-3 px-3 rounded-xl text-white/25 cursor-default ${
        Icon ? "py-2 text-sm font-medium" : "py-1.5 text-[14px]"
      }`}
    >
      {Icon && <Icon className="w-4 h-4 flex-shrink-0" />}
      {label}
      <span className="ml-auto text-[11px] uppercase tracking-wider text-white/20">soon</span>
    </div>
  );
}
