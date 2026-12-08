/** Dot-path keys of a nested string catalog. */
export type DotPath<T> = T extends string
  ? never
  : {
      [K in keyof T & string]: T[K] extends string
        ? K
        : T[K] extends object
          ? `${K}.${DotPath<T[K]>}`
          : never;
    }[keyof T & string];

export function getByDotPath(
  catalog: unknown,
  path: string,
): string | undefined {
  const parts = path.split(".");
  let current: unknown = catalog;
  for (const part of parts) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === "string" ? current : undefined;
}
