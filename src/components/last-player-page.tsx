"use client";

import { useEffect, useLayoutEffect } from "react";
import { PLAYER_PATH } from "@/lib/player-link";

/*
 * When a phone closes an installed app in the background, the next open starts
 * at the manifest's start page. For a player who was on their one-tap page and
 * went to check a calendar, that would be the captains' sign-in. So the
 * installed app notes that it was on a player's page and goes back to it.
 * Browser tabs reload where they were and don't need this.
 */
const LAST = "last-player-page";
/** Lives as long as this run of the app, so only a fresh start goes back. */
const RUNNING = "app-running";

const installed = () => window.matchMedia("(display-mode: standalone)").matches;

/** On a player's page: this is where an installed app starts, and comes back to until they leave it for another page. */
export function RememberPlayerPage() {
  // Installed from here, Chrome should open this page too. It goes by a
  // manifest link in <head>, and Next streams metadata that depends on the
  // address into <body>, so add the link here.
  useEffect(() => {
    const link = document.createElement("link");
    link.rel = "manifest";
    link.href = `${window.location.pathname}/manifest.webmanifest`;
    document.head.append(link);
    return () => link.remove();
  }, []);
  useEffect(() => {
    if (!installed()) return;
    try {
      sessionStorage.setItem(RUNNING, "1");
      localStorage.setItem(LAST, window.location.pathname);
    } catch {
      return; // Storage is blocked: the app opens at its start page.
    }
    return () => localStorage.removeItem(LAST);
  }, []);
  return null;
}

/** On a link that has expired: don't come back to it. */
export function ForgetPlayerPage() {
  useEffect(() => {
    try {
      localStorage.removeItem(LAST);
    } catch {
      // Storage is blocked: nothing was kept.
    }
  }, []);
  return null;
}

let resuming = false;
/** Whether the start page is already on its way back to a player's page. */
export const resumingPlayerPage = () => resuming;

/** On the start page: go back if the app was closed while on a player's page. */
export function ResumePlayerPage() {
  useLayoutEffect(() => {
    if (!installed()) return;
    try {
      if (sessionStorage.getItem(RUNNING)) return;
      sessionStorage.setItem(RUNNING, "1");
      const last = localStorage.getItem(LAST);
      if (last && PLAYER_PATH.test(last)) {
        resuming = true;
        window.location.replace(last);
      }
    } catch {
      // Storage is blocked: stay here.
    }
  }, []);
  return null;
}
