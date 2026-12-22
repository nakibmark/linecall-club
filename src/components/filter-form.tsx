"use client";

import { useRouter } from "next/navigation";
import { useOptimistic, useTransition } from "react";

type Select = { name: string; label: string; value: string; options: { value: string; label: string }[] };

/** The page URL for these filters. Empty values are left out. */
export function filterUrl(action: string, params: Record<string, string | undefined>) {
  const query = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1])).toString();
  return query ? `${action}?${query}` : action;
}

/**
 * Drop-downs that filter the page through its URL. A change applies right away
 * without reloading the page; the button is only for browsers without JavaScript.
 */
export function FilterForm({
  action,
  keep = {},
  selects,
  className,
}: {
  action: string;
  /** Other search params to carry over. */
  keep?: Record<string, string | undefined>;
  selects: Select[];
  className?: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [values, setValues] = useOptimistic(Object.fromEntries(selects.map((s) => [s.name, s.value])));

  function change(name: string, value: string) {
    start(() => {
      const next = { ...values, [name]: value };
      setValues(next);
      router.push(filterUrl(action, { ...keep, ...next }), { scroll: false });
    });
  }

  return (
    <form method="get" action={action} className={className} aria-busy={pending}>
      {Object.entries(keep).map(([k, v]) => v && <input key={k} type="hidden" name={k} value={v} />)}
      {selects.map((s) => (
        <select key={s.name} name={s.name} aria-label={s.label} value={values[s.name]} onChange={(e) => change(s.name, e.target.value)} className="input w-auto max-w-full">
          {s.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ))}
      <noscript>
        <button className="btn">Apply</button>
      </noscript>
    </form>
  );
}
