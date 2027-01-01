import { createClient } from "@/lib/supabase/server-admin";

export const SCHEMA_SETUP_MESSAGE =
  "ยังเปิดสคีมา holding, fnb, prop, agri หรือ media ใน Supabase Data API ไม่ครบ (PGRST106) เพิ่มสคีมาในหน้า API settings แล้วรีโหลดหน้านี้";

export const FNB_GHOST_READONLY_MESSAGE = "👻 โหมดมนุษย์ล่องหน (ดู UI อย่างเดียว) — ระบบป้องกันการบันทึกทับข้อมูลจริงไว้";

type QueryError = { code?: string; message?: string } | null;

type FilterBuilder = Promise<{ data: unknown; error: QueryError }> & {
  eq: (column: string, value: string | boolean | number | null) => FilterBuilder;
  neq: (column: string, value: string | boolean | number | null) => FilterBuilder;
  gt: (column: string, value: string | number) => FilterBuilder;
  gte: (column: string, value: string | number) => FilterBuilder;
  lte: (column: string, value: string | number) => FilterBuilder;
  in: (column: string, values: string[]) => FilterBuilder;
  order: (column: string, options?: { ascending?: boolean }) => FilterBuilder;
  range: (from: number, to: number) => FilterBuilder;
  limit: (count: number) => FilterBuilder;
  maybeSingle: () => Promise<{ data: unknown; error: QueryError }>;
};

export type SchemaTable = {
  select: (columns: string) => FilterBuilder;
  insert: (row: Record<string, unknown> | Record<string, unknown>[]) => Promise<{
    data: unknown;
    error: QueryError;
  }>;
  upsert: (
    row: Record<string, unknown> | Record<string, unknown>[],
    options?: { onConflict?: string; ignoreDuplicates?: boolean },
  ) => Promise<{ data: unknown; error: QueryError }>;
  update: (values: Record<string, unknown>) => FilterBuilder;
  delete: () => FilterBuilder;
};

export type SchemaAdmin = {
  schema: (name: "holding" | "fnb" | "prop" | "agri" | "media") => {
    from: (table: string) => SchemaTable;
  };
  from: (table: string) => SchemaTable;
  storage: {
    from: (bucket: string) => {
      upload: (
        path: string,
        body: Buffer | Uint8Array,
        options: { contentType: string; upsert: boolean },
      ) => Promise<{ error: { message?: string } | null }>;
      remove: (paths: string[]) => Promise<{ error: { message?: string } | null }>;
      createSignedUrl: (
        path: string,
        expiresIn: number,
        options?: { download?: string | boolean },
      ) => Promise<{ data: { signedUrl: string } | null; error: { message?: string } | null }>;
      createSignedUrls: (
        paths: string[],
        expiresIn: number,
      ) => Promise<{
        data: { signedUrl: string | null; path: string | null; error: string | null }[] | null;
        error: { message?: string } | null;
      }>;
      getPublicUrl: (path: string) => { data: { publicUrl: string } };
    };
  };
};

export function isReadOnlyFnbRpcName(fn: string): boolean {
  const clean = String(fn ?? "").trim().toLowerCase();
  return clean.startsWith("get_") || clean.startsWith("list_");
}

export async function isFnbGhostReadOnlyRequest(): Promise<boolean> {
  try {
    const { headers } = await import("next/headers");
    const h = await headers();
    if (h.get("x-fnb-ghost-readonly") === "1") return true;
    const referer = h.get("referer") || "";
    if (referer.includes("/liff/") && referer.includes("simSafe=1")) return true;
    return false;
  } catch {
    return false;
  }
}

function guardedMutationBuilder<T>(start: () => T): T {
  const steps: { prop: string; args: unknown[] }[] = [];
  let pending: Promise<{ data: unknown; error: QueryError }> | null = null;
  const execute = async () => {
    if (await isFnbGhostReadOnlyRequest()) return { data: null, error: { code: "FNB_GHOST_READONLY", message: FNB_GHOST_READONLY_MESSAGE } };
    let cursor: unknown = start();
    for (const step of steps) {
      const fn = (cursor as Record<string, unknown>)?.[step.prop];
      if (typeof fn === "function") cursor = (fn as (...a: unknown[]) => unknown).apply(cursor, step.args);
    }
    return await (cursor as PromiseLike<{ data: unknown; error: QueryError }>);
  };
  const run = () => {
    if (!pending) pending = execute();
    return pending;
  };
  const proxy = new Proxy({} as object, {
    get(_target, prop) {
      if (typeof prop === "symbol") return undefined;
      if (prop === "then" || prop === "catch" || prop === "finally") {
        const promise = run();
        const method = promise[prop];
        return typeof method === "function" ? method.bind(promise) : undefined;
      }
      return (...args: unknown[]) => {
        steps.push({ prop, args });
        return proxy;
      };
    },
  }) as T;
  return proxy;
}

function wrapTable<T extends object>(rawTable: T): T {
  return new Proxy(rawTable, {
    get(target, prop, receiver) {
      if (prop === "insert" || prop === "upsert" || prop === "update" || prop === "delete") {
        return (...args: unknown[]) => guardedMutationBuilder(() => {
          const fn = (target as Record<string, unknown>)[prop];
          return typeof fn === "function" ? (fn as (...a: unknown[]) => unknown).apply(target, args) : undefined;
        });
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as T;
}

function wrapSchemaNs<T extends object>(rawNs: T): T {
  return new Proxy(rawNs, {
    get(target, prop, receiver) {
      if (prop === "from") {
        return (table: string) => wrapTable((target as { from: (name: string) => object }).from(table));
      }
      if (prop === "rpc") {
        return async (fn: string, args?: Record<string, unknown>) => {
          if (!isReadOnlyFnbRpcName(fn) && (await isFnbGhostReadOnlyRequest())) {
            return { data: { ok: false, error: FNB_GHOST_READONLY_MESSAGE }, error: { code: "FNB_GHOST_READONLY", message: FNB_GHOST_READONLY_MESSAGE } };
          }
          return (target as { rpc: (name: string, rpcArgs?: Record<string, unknown>) => unknown }).rpc(fn, args);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as T;
}

function wrapStorageBucket<T extends object>(rawBucket: T): T {
  return new Proxy(rawBucket, {
    get(target, prop, receiver) {
      if (prop === "upload" || prop === "remove") {
        return async (...args: unknown[]) => {
          if (await isFnbGhostReadOnlyRequest()) return { data: null, error: { message: FNB_GHOST_READONLY_MESSAGE } };
          const fn = (target as Record<string, unknown>)[prop];
          return typeof fn === "function" ? (fn as (...a: unknown[]) => unknown).apply(target, args) : undefined;
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as T;
}

export function schemaAdmin(): SchemaAdmin {
  const rawClient = createClient() as unknown as {
    schema: (name: string) => object;
    from: (table: string) => object;
    storage: { from: (bucket: string) => object };
  };
  return new Proxy(rawClient, {
    get(target, prop, receiver) {
      if (prop === "schema") {
        return (name: "holding" | "fnb" | "prop" | "agri" | "media") => wrapSchemaNs(target.schema(name));
      }
      if (prop === "from") {
        return (table: string) => wrapTable(target.from(table));
      }
      if (prop === "storage") {
        const rawStorage = target.storage;
        return new Proxy(rawStorage, {
          get(storageTarget, storageProp, storageReceiver) {
            if (storageProp === "from") {
              return (bucket: string) => wrapStorageBucket(storageTarget.from(bucket));
            }
            const value = Reflect.get(storageTarget, storageProp, storageReceiver);
            return typeof value === "function" ? value.bind(storageTarget) : value;
          },
        });
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as unknown as SchemaAdmin;
}

export function isSchemaUnavailable(error: QueryError): boolean {
  if (!error) return false;
  const code = String(error.code ?? "");
  const message = String(error.message ?? "");
  return code === "PGRST106" || /PGRST106|invalid schema|schema must be one of/i.test(message);
}

export function schemaErrorMessage(error: QueryError, fallback: string): string {
  if (isSchemaUnavailable(error)) return SCHEMA_SETUP_MESSAGE;
  return error?.message || fallback;
}
