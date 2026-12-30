import "server-only";

import { asRows, num, text } from "@/lib/fnb/rows";
import { schemaAdmin } from "@/lib/holding/schema-db";
import { replyLineMessages } from "@/lib/line/line-oa";
import type { SystemLineOutcome } from "@/lib/system/server/line-slip-to-draft";

type BrandCode = "LUCKY_CUP" | "CHATORN";

type MenuRow = {
  id: string;
  brand_code: string;
  menu_code: string;
  menu_name_th: string;
  cup_size: string;
  temperature: string;
  retail_price: number;
  pos_cat_code: string;
  pos_aliases: string[];
  image_urls: string[];
  image_captions: string[];
  image_visibilities: string[];
  line_search_keywords: string[];
};

type CategoryRow = {
  pos_cat_code: string;
  display_name_th: string;
  slip_header_text: string;
  category_group_type: string;
  sort_order: number;
  poster_image_urls: string[];
  line_search_keywords: string[];
};

type MenuFamily = {
  name: string;
  categoryCode: string;
  rows: MenuRow[];
  photos: { url: string; caption: string }[];
};

export function parseFnbMenuLineCommand(rawText: string): { verb: string; query: string } | null {
  const trimmed = rawText.trim();
  const spaced = trimmed.match(/^#(เมนู|ใบเมนู|รายการเมนู|ราคาเมนู|รายการน้ำ|menu)(?:\s+([\s\S]*))?$/i);
  if (spaced) return { verb: spaced[1], query: (spaced[2] ?? "").trim() };
  const compact = trimmed.match(/^#(เมนู|ใบเมนู|รายการเมนู|ราคาเมนู)([ก-๙A-Za-z0-9][\s\S]*)$/);
  if (compact) return { verb: compact[1], query: compact[2].trim() };
  return null;
}

function brandMeta(brand: BrandCode): { label: string; hex: string } {
  return brand === "CHATORN"
    ? { label: "🍷 ชาทรตะโหมด", hex: "#6B0F1A" }
    : { label: "🔴 Lucky Cup", hex: "#DC2626" };
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/\s+/g, "").replace(/[฿บาท]/g, "");
}

function httpsUrls(urls: string[], visibilities: string[]): { url: string; caption: string; index: number }[] {
  return urls
    .map((url, index) => ({ url, caption: "", index }))
    .filter((row) => row.url.startsWith("https://") && visibilities[row.index] !== "INTERNAL_SOP");
}

function publicPhotos(menu: MenuRow): { url: string; caption: string }[] {
  return httpsUrls(menu.image_urls, menu.image_visibilities).map((row) => ({
    url: row.url,
    caption: menu.image_captions[row.index] ?? "",
  }));
}

function priceLabel(menu: MenuRow): string {
  const price = `${Math.round(menu.retail_price)}฿`;
  if (menu.temperature === "HOT" || menu.cup_size === "16A") return `ร้อน ${price}`;
  if (menu.temperature === "FRAPPE") return `ปั่น ${price}`;
  if (menu.cup_size === "L") return `เย็น L ${price}`;
  if (menu.cup_size === "R") return `เย็น R ${price}`;
  if (menu.cup_size === "SINGLE") return price;
  return `${menu.cup_size || menu.temperature} ${price}`.trim();
}

function familyPriceLine(family: MenuFamily): string {
  const bits = family.rows
    .slice()
    .sort((left, right) => left.retail_price - right.retail_price)
    .map(priceLabel);
  const unique = [...new Set(bits)];
  if (unique.every((item) => item.startsWith("เย็น "))) {
    return unique.map((item) => item.replace(/^เย็น /, "")).join(" / ");
  }
  return unique.join(" · ");
}

function imageMessage(url: string): Record<string, unknown> {
  return { type: "image", originalContentUrl: url, previewImageUrl: url };
}

function textMessage(body: string): Record<string, unknown> {
  return { type: "text", text: body.slice(0, 4800) };
}

function carouselMessage(families: MenuFamily[], brand: BrandCode): Record<string, unknown> | null {
  const cards = families.filter((family) => family.photos[0]?.url).slice(0, 10);
  if (cards.length === 0) return null;
  const meta = brandMeta(brand);
  return {
    type: "flex",
    altText: `${meta.label} เมนูแนะนำ`.slice(0, 400),
    contents: {
      type: "carousel",
      contents: cards.map((family) => {
        const photo = family.photos[0];
        return {
          type: "bubble",
          hero: {
            type: "image",
            url: photo.url,
            size: "full",
            aspectRatio: "4:3",
            aspectMode: "cover",
          },
          body: {
            type: "box",
            layout: "vertical",
            contents: [
              { type: "text", text: family.name || "เมนู", weight: "bold", wrap: true, size: "md" },
              { type: "text", text: familyPriceLine(family) || "ดูราคาในข้อความสรุป", wrap: true, size: "sm", color: meta.hex },
            ],
          },
          footer: {
            type: "box",
            layout: "vertical",
            contents: [
              {
                type: "button",
                style: "link",
                height: "sm",
                action: { type: "uri", label: "ดูรูปขนาดเต็ม", uri: photo.url },
              },
            ],
          },
        };
      }),
    },
  };
}

async function reply(token: string, replyToken: string, messages: Array<Record<string, unknown>>): Promise<SystemLineOutcome> {
  const capped = messages.slice(0, 5);
  if (capped.length === 0) return { status: "SKIPPED", error: null };
  const sent = await replyLineMessages(token, replyToken, capped);
  return sent.ok ? { status: "REPLIED_OK", error: null } : { status: "FAILED", error: sent.errorMessage || "ตอบ LINE ไม่สำเร็จ" };
}

async function resolveBrand(input: {
  channelCode: string;
  query: string;
  groupId: string | null;
  isAuthorizedInternal: boolean;
}): Promise<{ brand: BrandCode; query: string } | null> {
  if (input.channelCode === "FNB_CHATORN") return { brand: "CHATORN", query: input.query };
  if (input.channelCode === "FNB_LUCKY_CUP") return { brand: "LUCKY_CUP", query: input.query };
  const query = input.query.trim();
  if (input.isAuthorizedInternal) {
    if (/^(ชาทร|chatorn)\b/i.test(query) || query.startsWith("ชาทร")) {
      return { brand: "CHATORN", query: query.replace(/^(ชาทร|chatorn)\s*/i, "").trim() };
    }
    if (/^(ลัคกี้คัพ|ลัคกี้|luckycup|lucky)\b/i.test(query) || query.startsWith("ลัคกี้")) {
      return { brand: "LUCKY_CUP", query: query.replace(/^(ลัคกี้คัพ|ลัคกี้|luckycup|lucky)\s*/i, "").trim() };
    }
  }
  if (input.groupId) {
    const route = await schemaAdmin()
      .schema("holding")
      .from("line_group_routings")
      .select("default_branch_code")
      .eq("channel_code", input.channelCode)
      .eq("group_id", input.groupId)
      .limit(1);
    const branch = text(asRows(route.data)[0]?.default_branch_code).toUpperCase();
    if (branch.startsWith("CT-")) return { brand: "CHATORN", query };
    if (branch.startsWith("LC-")) return { brand: "LUCKY_CUP", query };
  }
  return null;
}

async function loadCatalog(brand: BrandCode): Promise<{ categories: CategoryRow[]; menus: MenuRow[] }> {
  const db = schemaAdmin().schema("fnb");
  const [categories, menus] = await Promise.all([
    db.from("pos_slip_categories").select("pos_cat_code,display_name_th,slip_header_text,category_group_type,sort_order,poster_image_urls,line_search_keywords,is_active").eq("brand_code", brand).eq("is_active", true).order("sort_order", { ascending: true }).limit(40),
    db.from("menus").select("id,brand_code,menu_code,menu_name_th,cup_size,temperature,retail_price,pos_cat_code,pos_aliases,image_urls,image_captions,image_visibilities,line_search_keywords,is_active,is_provisional_hidden").eq("brand_code", brand).eq("is_active", true).limit(400),
  ]);
  return {
    categories: asRows(categories.data).map((row) => ({
      pos_cat_code: text(row.pos_cat_code),
      display_name_th: text(row.display_name_th),
      slip_header_text: text(row.slip_header_text),
      category_group_type: text(row.category_group_type),
      sort_order: num(row.sort_order),
      poster_image_urls: Array.isArray(row.poster_image_urls) ? row.poster_image_urls.map((item) => text(item)).filter((item) => item.startsWith("https://")) : [],
      line_search_keywords: Array.isArray(row.line_search_keywords) ? row.line_search_keywords.map((item) => text(item)).filter(Boolean) : [],
    })),
    menus: asRows(menus.data)
      .filter((row) => row.is_provisional_hidden !== true)
      .map((row) => ({
        id: text(row.id),
        brand_code: text(row.brand_code),
        menu_code: text(row.menu_code),
        menu_name_th: text(row.menu_name_th),
        cup_size: text(row.cup_size),
        temperature: text(row.temperature),
        retail_price: num(row.retail_price),
        pos_cat_code: text(row.pos_cat_code),
        pos_aliases: Array.isArray(row.pos_aliases) ? row.pos_aliases.map((item) => text(item)).filter(Boolean) : [],
        image_urls: Array.isArray(row.image_urls) ? row.image_urls.map((item) => text(item)) : [],
        image_captions: Array.isArray(row.image_captions) ? row.image_captions.map((item) => text(item)) : [],
        image_visibilities: Array.isArray(row.image_visibilities) ? row.image_visibilities.map((item) => text(item)) : [],
        line_search_keywords: Array.isArray(row.line_search_keywords) ? row.line_search_keywords.map((item) => text(item)).filter(Boolean) : [],
      })),
  };
}

function familiesOf(menus: MenuRow[]): MenuFamily[] {
  const map = new Map<string, MenuFamily>();
  for (const menu of menus) {
    const key = menu.menu_name_th;
    const current = map.get(key) ?? { name: menu.menu_name_th, categoryCode: menu.pos_cat_code, rows: [], photos: [] };
    current.rows.push(menu);
    for (const photo of publicPhotos(menu)) {
      if (!current.photos.some((item) => item.url === photo.url)) current.photos.push(photo);
    }
    map.set(key, current);
  }
  return [...map.values()];
}

function categoryHaystack(category: CategoryRow): string[] {
  return [category.display_name_th, category.slip_header_text, category.pos_cat_code, ...category.line_search_keywords].map(normalize).filter(Boolean);
}

function matchCategory(query: string, categories: CategoryRow[]): CategoryRow | null {
  const needle = normalize(query);
  if (!needle) return null;
  return categories.find((category) => categoryHaystack(category).some((item) => item === needle || item.includes(needle) || needle.includes(item))) ?? null;
}

function menuMatches(menu: MenuRow, tokens: string[]): boolean {
  const hay = normalize([menu.menu_name_th, menu.menu_code, ...menu.pos_aliases, ...menu.line_search_keywords].join(" "));
  return tokens.every((token) => hay.includes(token));
}

function categoryExamples(brand: BrandCode, categories: CategoryRow[]): string[] {
  if (brand === "CHATORN") return ["#เมนู กาแฟ", "#เมนู ชาไทย", "#เมนู มัทฉะ", "#เมนู นมสด", "#เมนู โซดา", "#เมนู ปั่น"];
  return categories.slice(0, 6).map((category) => `#เมนู ${category.slip_header_text || category.display_name_th}`);
}

export async function replyFnbMenuCatalogLineCommand(input: {
  channelCode: string;
  workspaceKey: string;
  token: string;
  replyToken: string;
  query: string;
  groupId: string | null;
  isAuthorizedInternal: boolean;
}): Promise<SystemLineOutcome> {
  const resolved = await resolveBrand({
    channelCode: input.channelCode,
    query: input.query,
    groupId: input.groupId,
    isAuthorizedInternal: input.isAuthorizedInternal,
  });
  if (!resolved) return { status: "SKIPPED", error: null };

  const catalog = await loadCatalog(resolved.brand);
  const meta = brandMeta(resolved.brand);
  const query = resolved.query.trim();
  const menusByCat = new Map<string, MenuRow[]>();
  for (const menu of catalog.menus) {
    const list = menusByCat.get(menu.pos_cat_code) ?? [];
    list.push(menu);
    menusByCat.set(menu.pos_cat_code, list);
  }

  if (!query) {
    const policy = await schemaAdmin()
      .schema("fnb")
      .from("store_ops_policies")
      .select("brand_menu_poster_urls")
      .eq("brand_code", resolved.brand)
      .maybeSingle();
    const boardUrls = Array.isArray((policy.data as { brand_menu_poster_urls?: unknown } | null)?.brand_menu_poster_urls)
      ? ((policy.data as { brand_menu_poster_urls: unknown[] }).brand_menu_poster_urls.map((item) => text(item)).filter((url) => url.startsWith("https://")).slice(0, 4))
      : [];
    const lines = [
      `${meta.label} · ใบเมนู`,
      "พิมพ์หมวดหรือชื่อเมนูต่อท้ายได้เลยค่ะ",
      "",
    ];
    for (const category of catalog.categories) {
      const count = (menusByCat.get(category.pos_cat_code) ?? []).length;
      const posters = category.poster_image_urls.length;
      const packaging = category.category_group_type === "ADDON_PACKAGING";
      if (packaging && count === 0 && posters === 0) continue;
      lines.push(`• ${category.display_name_th} (${count} เมนู) → #เมนู ${category.slip_header_text || category.display_name_th}`);
    }
    lines.push("", "ตัวอย่าง:", ...categoryExamples(resolved.brand, catalog.categories));
    return reply(input.token, input.replyToken, [...boardUrls.map(imageMessage), textMessage(lines.join("\n"))]);
  }

  const category = matchCategory(query, catalog.categories);
  if (category) {
    const families = familiesOf(menusByCat.get(category.pos_cat_code) ?? []);
    const posters = category.poster_image_urls.slice(0, families.some((family) => family.photos.length > 0) ? 3 : 4);
    const messages: Array<Record<string, unknown>> = posters.map(imageMessage);
    const carousel = carouselMessage(families, resolved.brand);
    if (carousel && messages.length < 4) messages.push(carousel);
    const summary = families.length === 0
      ? `${meta.label}\nชมใบเมนูหมวด${category.display_name_th}ตามภาพด้านบนได้เลยค่ะ`
      : [
          `${meta.label} · ${category.display_name_th}`,
          ...families.map((family) => `• ${family.name}  ${familyPriceLine(family)}`),
        ].join("\n");
    messages.push(textMessage(summary));
    return reply(input.token, input.replyToken, messages);
  }

  const tokens = query.split(/\s+/).map(normalize).filter(Boolean);
  const matched = catalog.menus.filter((menu) => menuMatches(menu, tokens.length > 0 ? tokens : [normalize(query)]));
  const families = familiesOf(matched);
  if (families.length === 1) {
    const family = families[0];
    const photos = family.photos.slice(0, 4);
    const captions = photos.map((photo) => photo.caption).filter(Boolean);
    const summary = [
      `${meta.label} · ${family.name}`,
      familyPriceLine(family),
      captions.length > 0 ? captions.join("\n") : "",
    ].filter(Boolean).join("\n");
    return reply(input.token, input.replyToken, [...photos.map((photo) => imageMessage(photo.url)), textMessage(summary)]);
  }
  if (families.length > 1) {
    const messages: Array<Record<string, unknown>> = [];
    const carousel = carouselMessage(families, resolved.brand);
    if (carousel) messages.push(carousel);
    messages.push(textMessage([
      `${meta.label} · พบ ${families.length} เมนูจาก "${query}"`,
      ...families.map((family) => `• ${family.name}  ${familyPriceLine(family)}`),
    ].join("\n")));
    return reply(input.token, input.replyToken, messages);
  }

  return reply(input.token, input.replyToken, [textMessage([
    `${meta.label}`,
    `ยังไม่พบเมนูที่ตรงกับ "${query}" ค่ะ`,
    "ลองพิมพ์หมวดเหล่านี้ได้เลย:",
    ...categoryExamples(resolved.brand, catalog.categories),
  ].join("\n"))]);
}
