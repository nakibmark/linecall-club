import { createBrowserClient } from "@supabase/ssr";
import { z } from "zod";
import type { PasskeyConfig } from "@/lib/auth-config";

function browserAuth(config: PasskeyConfig) {
  // Share the server's cookie storage. The proxy handles refresh and email
  // confirmation is exclusively through the existing POST flow.
  return createBrowserClient(config.url, config.publishableKey, {
    auth: { detectSessionInUrl: false, autoRefreshToken: false },
  }).auth;
}

export async function signInWithPasskey(config: PasskeyConfig, checkLogin: () => Promise<boolean>) {
  const auth = browserAuth(config);
  const { data, error } = await auth.signInWithPasskey();
  if (error || !data?.session) return false;
  const accepted = await checkLogin().catch(() => false);
  if (!accepted) await auth.signOut({ scope: "local" });
  return accepted;
}

const passkey = z.object({
  id: z.uuid(),
  friendly_name: z.string().nullish(),
  created_at: z.iso.datetime({ offset: true }),
  last_used_at: z.iso.datetime({ offset: true }).nullish(),
});
export type Passkey = z.infer<typeof passkey>;

export type PasskeyOperation = { action: "list" } | { action: "add" } | { action: "remove"; id: string };

type Result = { keys: Passkey[] } | { error: string };

export async function managePasskeys(
  config: PasskeyConfig,
  expectedUserId: string,
  operation: PasskeyOperation,
): Promise<Result> {
  const auth = browserAuth(config);
  // A different account may have signed in in another tab. The ID only
  // guards against stale UI. Supabase scopes every call to the session.
  const { data, error } = await auth.getUser();
  if (error || data.user?.id !== expectedUserId) {
    return { error: "Your session changed. Reload this page and try again." };
  }

  if (operation.action === "add") {
    const { error } = await auth.registerPasskey();
    if (error) {
      switch (error.code) {
        case "webauthn_credential_exists":
        case "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED":
          return { error: "You already have a passkey saved here." };
        case "too_many_passkeys":
          return { error: "Remove an old passkey before adding another." };
        default:
          return { error: "Passkey setup didn’t finish. You can try again." };
      }
    }
  }

  const list = await auth.passkey.list();
  const keys = passkey.array().safeParse(list.data);
  if (list.error || !keys.success) return { error: "Couldn’t load passkeys. Reload this page to try again." };

  if (operation.action === "remove") {
    if (!keys.data.some((key) => key.id === operation.id)) return { error: "Passkey not found. Reload this page." };
    const { error } = await auth.passkey.delete({ passkeyId: operation.id });
    if (error) return { error: "Couldn’t remove that passkey. Try again." };
    return { keys: keys.data.filter((key) => key.id !== operation.id) };
  }
  return { keys: keys.data };
}
