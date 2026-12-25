import Link from "next/link";
import { Inbox, LogOut, Palette, Users } from "lucide-react";
import { logoutAction } from "@/app/actions";
import { Avatar } from "./kit";
import { Menu } from "./menu";

const item = "flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm hover:bg-subtle pointer-coarse:min-h-11";

export function AccountMenu({ name, role, outbox, prefetch }: { name: string; role?: string; /** Phones have no room for the Outbox button, so it's in here. */ outbox?: boolean; prefetch?: false }) {
  const title = role ? `${name}, ${role}` : name;
  return (
    <Menu
      title={title}
      triggerClassName="flex cursor-pointer list-none items-center justify-center rounded-full p-1 hover:bg-subtle pointer-coarse:size-11"
      trigger={
        <>
          <Avatar name={name} className="bg-accent-soft text-accent" />
          <span className="sr-only">{title}. Account menu</span>
        </>
      }
      panelClassName="absolute right-0 z-30 mt-1 max-h-[70dvh] w-52 max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain rounded-xl border border-line bg-card p-1 shadow-lg"
    >
      <div className="mx-3 truncate border-b border-line py-2.5 text-sm font-semibold">{name}</div>
      <Link href="/teams" prefetch={prefetch} className={item}>
        <Users aria-hidden className="size-4" /> All teams
      </Link>
      <Link href="/preferences" prefetch={prefetch} className={item}>
        <Palette aria-hidden className="size-4" /> Preferences
      </Link>
      {outbox && (
        <Link href="/dev/outbox" prefetch={prefetch} className={`${item} sm:hidden`}>
          <Inbox aria-hidden className="size-4" /> Outbox
        </Link>
      )}
      <form action={logoutAction}>
        <button className={item}>
          <LogOut aria-hidden className="size-4" /> Sign out
        </button>
      </form>
    </Menu>
  );
}
