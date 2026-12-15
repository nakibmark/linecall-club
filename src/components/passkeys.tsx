"use client";

import { useEffect, useState, useSyncExternalStore, useTransition } from "react";
import { ChevronDown, KeyRound } from "lucide-react";
import { checkPasskeyLoginAction } from "@/app/actions";
import type { PasskeyConfig } from "@/lib/auth-config";
import type { Passkey, PasskeyOperation } from "@/lib/supabase/passkeys";

// Capability and origin are fixed for the lifetime of this document.
const subscribe = () => () => {};
function usePasskeysSupported(origin: string) {
  return useSyncExternalStore(
    subscribe,
    () =>
      window.location.origin === origin &&
      window.isSecureContext &&
      !!window.PublicKeyCredential &&
      typeof navigator.credentials?.create === "function" &&
      typeof navigator.credentials?.get === "function",
    () => false,
  );
}

export function PasskeySignIn({ config }: { config: PasskeyConfig }) {
  const supported = usePasskeysSupported(config.origin);
  const [pending, start] = useTransition();
  const [failed, setFailed] = useState(false);
  if (!supported) return null;

  function signIn() {
    setFailed(false);
    start(async () => {
      try {
        const { signInWithPasskey } = await import("@/lib/supabase/passkeys");
        if (await signInWithPasskey(config, checkPasskeyLoginAction)) {
          // Discard any prefetched pages and layouts from the signed-out session.
          window.location.replace("/");
          return;
        }
      } catch {
        // Cancellation, provider and network errors all leave email available.
      }
      setFailed(true);
    });
  }

  return (
    <div className="my-4">
      <button type="button" className="btn-primary min-h-11 w-full" onClick={signIn} disabled={pending}>
        <KeyRound aria-hidden className="size-4" />
        {pending ? "Waiting for your passkey…" : "Sign in with a passkey"}
      </button>
      {failed && <p role="status" className="mt-2 text-sm">Sign-in didn’t finish. Try again or use an email link.</p>}
      <p className="muted mt-2">No passkey yet? Sign in by email, then add one on the Your teams page.</p>
      <div className="muted mt-4 flex items-center gap-3">
        <span className="flex-1 border-t border-line" /> or use email <span className="flex-1 border-t border-line" />
      </div>
    </div>
  );
}

type SettingsProps = { config: PasskeyConfig; userId: string };

export function PasskeySettings(props: SettingsProps) {
  const supported = usePasskeysSupported(props.config.origin);
  const [opened, setOpened] = useState(false);
  if (!supported) return null;

  return (
    <details className="card group" onToggle={(event) => { if (event.currentTarget.open) setOpened(true); }}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-semibold">
        <KeyRound aria-hidden className="size-4" /> Passkeys
        <ChevronDown aria-hidden className="size-4 group-open:rotate-180" />
      </summary>
      {opened && <Settings key={props.userId} {...props} />}
    </details>
  );
}

function Settings({ config, userId }: SettingsProps) {
  const [keys, setKeys] = useState<Passkey[] | null>(null);
  const [pending, start] = useTransition();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    import("@/lib/supabase/passkeys")
      .then(({ managePasskeys }) => managePasskeys(config, userId, { action: "list" }))
      .then((result) => {
        if (!current) return;
        if ("error" in result) setError(result.error);
        else setKeys(result.keys);
      })
      .catch(() => {
        if (current) setError("Couldn’t load passkeys. Reload this page to try again.");
      });
    return () => {
      current = false;
    };
  }, [config, userId]);

  function change(operation: PasskeyOperation) {
    if (operation.action === "remove") {
      if (!window.confirm("Remove this passkey from Line Call Club? You can still sign in by email.")) return;
    }
    setError("");
    setMessage("");
    start(async () => {
      try {
        const { managePasskeys } = await import("@/lib/supabase/passkeys");
        const result = await managePasskeys(config, userId, operation);
        if ("error" in result) return setError(result.error);
        setKeys(result.keys);
        setMessage(operation.action === "add" ? "Passkey added. Use it next time you sign in." : "Passkey removed.");
      } catch {
        setError("Couldn’t update passkeys. Reload this page and try again.");
      }
    });
  }

  return (
    <div className="max-w-lg space-y-3">
      <p className="muted">
        Skip the email link next time. Sign in with your fingerprint, face, device PIN or security key.
        You can still use email if you lose access.
      </p>
      {keys?.map((key) => {
        const name = key.friendly_name || "Passkey";
        const date = new Date(key.last_used_at || key.created_at).toLocaleDateString(undefined, { dateStyle: "medium" });
        return (
          <div key={key.id} className="flex items-center justify-between gap-3 text-sm">
            <div className="min-w-0">
              <p className="font-semibold wrap-anywhere">{name}</p>
              <p className="muted">{key.last_used_at ? "Last used" : "Added"} {date}</p>
            </div>
            <button
              type="button"
              className="btn"
              aria-label={`Remove ${name} (${date})`}
              disabled={pending}
              onClick={() => change({ action: "remove", id: key.id })}
            >
              Remove
            </button>
          </div>
        );
      })}
      <button type="button" className="btn-primary" disabled={pending || !keys} onClick={() => change({ action: "add" })}>
        <KeyRound aria-hidden className="size-4" /> Add a passkey
      </button>
      {error && <p className="text-sm text-no" role="alert">{error}</p>}
      {message && <p className="text-sm" role="status">{message}</p>}
    </div>
  );
}
