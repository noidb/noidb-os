/** Role and stable processing order for one selected product photo set. */
export function resolveShotRole(slotKey: string | undefined, role: string | undefined): string {
  if (slotKey?.startsWith("opt:") || slotKey?.startsWith("legacy:")) return "thumbnail";
  return role || "";
}

export function orderShotSet<T extends { id: string; kind?: string }>(sections: readonly T[], keyFor: (id: string) => string | undefined, roleFor: (id: string) => string): T[] {
  function priority(section: T) {
    if (section.kind === "wear") return keyFor(section.id) === "mainWear" ? 1 : 2;
    const role = roleFor(section.id);
    return role === "thumbnail" ? 4 : role === "detail" ? 3 : 0;
  }
  return [...sections].sort((a, b) => priority(a) - priority(b));
}
