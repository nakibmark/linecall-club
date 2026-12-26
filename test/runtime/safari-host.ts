/** Safari takes over the logged-in desktop. Require consent on the machine running it. */
export function requireSafariDesktop(env: Record<string, string | undefined> = process.env) {
  if (env.LINECALL_SAFARI_DESKTOP !== "1") {
    throw new Error(
      "Safari needs a visible desktop. Send this check to the Mac mini (see CONTRIBUTING.md). " +
      "Only on a desktop reserved for this run, use LINECALL_SAFARI_DESKTOP=1 npm run test:safari.",
    );
  }
}
