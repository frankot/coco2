"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

// CMS Sections
const SECTIONS = [{ href: "/admin/cms/hero", label: "Slajdy hero" }];

export function CmsNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Sekcje CMS" className="mb-6 flex gap-2 border-b">
      {SECTIONS.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          className={cn(
            "-mb-px border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground hover:text-foreground",
            pathname.startsWith(href) && "border-primary text-foreground"
          )}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
