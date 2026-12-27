import type { Metadata } from "next";
import { getMobilePosBootstrapAction } from "@/lib/actions/mobile-retail-pos-actions";
import { MobileRetailPosWorkspace } from "@/components/sales/mobile-retail-pos-workspace";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "ขายปลีกหน้าร้าน | ทรัพย์ทวี",
  description: "หน้าขายปลีกมือถือสำหรับพนักงานหน้าร้าน ส่งร่างบิล ABB ให้ผู้บริหารตรวจออกเลข",
};

export default async function MobileRetailPosPage() {
  const bootstrap = await getMobilePosBootstrapAction();
  if (bootstrap.error || !bootstrap.data) {
    return (
      <div className="p-6 text-center text-red-700">
        {bootstrap.error ?? "โหลดหน้าขายปลีกมือถือไม่สำเร็จ"}
      </div>
    );
  }
  return <MobileRetailPosWorkspace initial={bootstrap.data} />;
}
