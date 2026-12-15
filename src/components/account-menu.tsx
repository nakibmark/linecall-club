"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { LogOut, Palette, Users } from "lucide-react";
import { logoutAction } from "@/app/actions";
import { Avatar } from "./kit";

const item = "flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm hover:bg-subtle";

export function AccountMenu({ name, role }: { name: string; role?: string }) {
  const menu = useRef<HTMLDetailsElement>(null);
  const title = role ? `${name}, ${role}` : name;

  function close() {
    if (menu.current) menu.current.open = false;
  }

  useEffect(() => {
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) close();
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, []);

  return (
    <details
      ref={menu}
      className="relative"
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) close();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          close();
          menu.current?.querySelector("summary")?.focus();
        }
      }}
    >
      <summary className="flex cursor-pointer list-none rounded-full p-1 hover:bg-subtle" title={title}>
        <Avatar name={name} className="bg-accent-soft text-accent" />
        <span className="sr-only">{title}. Account menu</span>
      </summary>
      <div className="absolute right-0 z-30 mt-1 w-52 rounded-xl border border-line bg-card p-1 shadow-lg">
        <div className="mx-3 truncate border-b border-line py-2.5 text-sm font-semibold">{name}</div>
        <Link href="/" className={item} onNavigate={close}>
          <Users aria-hidden className="size-4" /> All teams
        </Link>
        <Link href="/preferences" className={item} onNavigate={close}>
          <Palette aria-hidden className="size-4" /> Preferences
        </Link>
        <form action={logoutAction}>
          <button className={item}>
            <LogOut aria-hidden className="size-4" /> Sign out
          </button>
        </form>
      </div>
    </details>
  );
}
