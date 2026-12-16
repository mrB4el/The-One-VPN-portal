/** Validate the entire manifest before constructing any provider. */
export function createRegistry<K extends string | number, T>(
  entries: readonly {id: K; kind: string}[],
  factories: ReadonlyMap<string, (id: K) => T>,
) {
  const plan = new Map<K, (id: K) => T>();
  for (const {id, kind} of entries) {
    if (plan.has(id)) throw new Error("Duplicate provider ID");
    const factory = factories.get(kind);
    if (!factory) throw new Error("Unknown provider kind");
    plan.set(id, factory);
  }
  const instances = new Map<K, T>();
  for (const [id, factory] of plan) instances.set(id, factory(id));
  return Object.freeze({
    get(id: K): T {
      if (!instances.has(id)) throw new Error("Unknown provider ID");
      return instances.get(id)!;
    },
  });
}
