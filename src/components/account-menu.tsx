import Link from "next/link";
import { LogOut, Palette, Users } from "lucide-react";
import { logoutAction } from "@/app/actions";
import { Avatar } from "./kit";
import { Menu } from "./menu";

const item = "flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm hover:bg-subtle";

export function AccountMenu({ name, role }: { name: string; role?: string }) {
  const title = role ? `${name}, ${role}` : name;
  return (
    <Menu
      title={title}
      triggerClassName="flex cursor-pointer list-none rounded-full p-1 hover:bg-subtle"
      trigger={
        <>
          <Avatar name={name} className="bg-accent-soft text-accent" />
          <span className="sr-only">{title}. Account menu</span>
        </>
      }
      panelClassName="absolute right-0 z-30 mt-1 w-52 rounded-xl border border-line bg-card p-1 shadow-lg"
    >
      <div className="mx-3 truncate border-b border-line py-2.5 text-sm font-semibold">{name}</div>
      <Link href="/" className={item}>
        <Users aria-hidden className="size-4" /> All teams
      </Link>
      <Link href="/preferences" className={item}>
        <Palette aria-hidden className="size-4" /> Preferences
      </Link>
      <form action={logoutAction}>
        <button className={item}>
          <LogOut aria-hidden className="size-4" /> Sign out
        </button>
      </form>
    </Menu>
  );
}
