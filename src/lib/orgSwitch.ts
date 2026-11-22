/** Link that makes an organization the current one, then goes on to `next`. Plain, so both server and client code can build it. */
export const switchHref = (orgId: string, next = "/dashboard"): string => `/api/org/switch?org=${orgId}&next=${encodeURIComponent(next)}`;
