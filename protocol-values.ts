/** Bounded provider identifiers stay strings; these helpers have no adapter lifecycle dependencies. */
export const opaqueId = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 && value.length <= 512 &&
  value !== "." && value !== ".." && value.trim() === value && !/[\p{Cc}\p{Cf}]/u.test(value) ? value : undefined;
export const object = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : undefined;
