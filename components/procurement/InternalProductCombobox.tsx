"use client";

/**
 * Presentational internal-product Smart Combobox — does NOT fetch data.
 * Parent must pass `products` from a Server Action (Zero Client-Side Fetching).
 */

import { useEffect, useMemo, useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import type { ReceiptProductSummary } from "@/lib/actions/receipt";
import {
  filterAndRankSmartSkuItems,
  stripEnglishParenFromThaiText,
} from "@/lib/utils/smart-sku-search";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

export type InternalProductComboboxProps = {
  products: ReceiptProductSummary[];
  value: string;
  onChange: (productId: string) => void;
  disabled?: boolean;
  placeholder?: string;
  /**
   * "➕ สร้างสินค้ารุ่นใหม่ (Full Matrix)" — creates a brand-new product
   * model with a full color/size matrix. Rendered in the empty state when a
   * search yields no results. Wired to `FullMatrixDialog` by the parent
   * (`GoodsReceiptUI`) — a link-out to the `/products` Matrix Generator.
   */
  vendorId?: string | null;
  ocrHintText?: string | null;
  onCreateFullMatrix?: () => void;
  /**
   * "⚡ เพิ่มสี/ไซส์ จากรุ่นเดิม (Quick Create)" — adds a single new
   * color/size variant onto an existing model. Wired to `QuickCreateDialog`
   * by the parent (`GoodsReceiptUI`).
   */
  onQuickCreate?: () => void;
};

function productLabel(product: ReceiptProductSummary): string {
  const cleanName = stripEnglishParenFromThaiText(product.name);
  const cleanColor = stripEnglishParenFromThaiText(product.color);
  const nameHasColor = Boolean(cleanColor && cleanName.includes(cleanColor));
  const nameHasSize = Boolean(
    product.size && cleanName.toLowerCase().includes(product.size.toLowerCase()),
  );
  if (nameHasColor && nameHasSize) return `${product.sku} — ${cleanName}`;
  const attrs = [cleanColor, product.size].filter(Boolean).join(" · ");
  return attrs
    ? `${product.sku} — ${cleanName} (${attrs})`
    : `${product.sku} — ${cleanName}`;
}

export default function InternalProductCombobox({
  products,
  value,
  onChange,
  disabled = false,
  placeholder = "ค้นหา SKU ภายในเพื่อจับคู่...",
  vendorId = null,
  ocrHintText = null,
  onCreateFullMatrix,
  onQuickCreate,
}: InternalProductComboboxProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(80);

  const selected = products.find((item) => item.id === value);

  useEffect(() => {
    setVisibleLimit(80);
  }, [search, open]);

  const ranked = useMemo(
    () =>
      filterAndRankSmartSkuItems(products, search, {
        vendorId,
        ocrHintText,
      }),
    [products, search, vendorId, ocrHintText],
  );
  const visibleItems = useMemo(
    () => ranked.slice(0, visibleLimit),
    [ranked, visibleLimit],
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (disabled) return;
        setOpen(next);
        if (!next) setSearch("");
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          className="h-auto min-h-9 w-full justify-between py-1.5 font-normal"
        >
          <span
            className={cn(
              "whitespace-normal break-words text-left text-xs leading-tight",
              selected ? "text-slate-800" : "text-slate-400",
            )}
          >
            {selected ? productLabel(selected) : placeholder}
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 self-start text-slate-400" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={4}
        className="w-[min(500px,calc(100vw-2rem))] p-0"
      >
        <Command shouldFilter={false}>
          <CommandInput
            placeholder="พิมพ์ค้นหาแยกคำได้ เช่น 212-30 แดงส้ม L หรือ 212-30 RO..."
            value={search}
            onValueChange={setSearch}
          />
          <CommandList
            onScroll={(event) => {
              const el = event.currentTarget;
              if (
                visibleLimit < ranked.length &&
                el.scrollTop + el.clientHeight >= el.scrollHeight - 48
              ) {
                setVisibleLimit((current) => Math.min(ranked.length, current + 80));
              }
            }}
          >
            <CommandEmpty className="flex flex-col items-center gap-2 px-3 py-4">
              <p className="text-xs text-slate-400">ไม่พบสินค้าที่ตรงกับคำค้นหา</p>
              {(onCreateFullMatrix || onQuickCreate) && (
                <div className="flex w-full flex-col gap-1.5">
                  {onCreateFullMatrix && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="w-full justify-center gap-1.5 border border-dashed border-blue-300 bg-blue-50 text-blue-700 hover:bg-blue-100"
                      onClick={() => {
                        setOpen(false);
                        setSearch("");
                        onCreateFullMatrix();
                      }}
                    >
                      ➕ สร้างสินค้ารุ่นใหม่ (Full Matrix)
                    </Button>
                  )}
                  {onQuickCreate && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="w-full justify-center gap-1.5 border border-dashed border-amber-300 bg-amber-50 text-amber-700 hover:bg-amber-100"
                      onClick={() => {
                        setOpen(false);
                        setSearch("");
                        onQuickCreate();
                      }}
                    >
                      ⚡ เพิ่มสี/ไซส์ จากรุ่นเดิม (Quick Create)
                    </Button>
                  )}
                </div>
              )}
            </CommandEmpty>
            <CommandGroup>
              {visibleItems.map((entry) => {
                const product = entry.item;
                const isSelected = product.id === value;
                const cleanName = stripEnglishParenFromThaiText(product.name);
                const cleanColor = stripEnglishParenFromThaiText(product.color);
                return (
                  <CommandItem
                    key={product.id}
                    value={product.id}
                    className="items-start"
                    onSelect={() => {
                      onChange(product.id);
                      setOpen(false);
                      setSearch("");
                    }}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="whitespace-normal break-words font-mono text-xs font-semibold leading-tight">
                        {product.sku}
                        {entry.isOcrSuggested ? (
                          <span className="ml-2 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                            ✨ ตรงบิล OCR
                          </span>
                        ) : null}
                      </p>
                      <p className="mt-0.5 whitespace-normal break-words text-[11px] leading-tight text-slate-500">
                        {cleanName}
                        {[cleanColor, product.size].filter(Boolean).length > 0
                          ? ` · ${[cleanColor, product.size]
                              .filter(Boolean)
                              .join(" / ")}`
                          : ""}
                      </p>
                    </div>
                    <Check
                      className={cn(
                        "mt-0.5 size-4 shrink-0 text-blue-600",
                        isSelected ? "opacity-100" : "opacity-0",
                      )}
                    />
                  </CommandItem>
                );
              })}
            </CommandGroup>
            {ranked.length > 0 ? (
              <div className="border-t border-slate-100 px-3 py-2 text-[11px] text-slate-500">
                {visibleLimit < ranked.length ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span>
                      แสดง {visibleItems.length} จากทั้งหมด {ranked.length} รายการ
                    </span>
                    <button
                      type="button"
                      className="font-semibold text-blue-700"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() =>
                        setVisibleLimit((current) =>
                          Math.min(ranked.length, current + 80),
                        )
                      }
                    >
                      โหลดเพิ่ม (+80)
                    </button>
                    <button
                      type="button"
                      className="font-semibold text-blue-700"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => setVisibleLimit(ranked.length)}
                    >
                      แสดงทั้งหมด
                    </button>
                  </div>
                ) : ranked.length > 20 ? (
                  <span>แสดงครบทั้งหมด {ranked.length} รายการ</span>
                ) : null}
              </div>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
