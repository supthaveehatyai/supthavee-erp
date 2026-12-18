import { listHoldingBranchesProfileAction, listLegalEntitiesAction } from "@/lib/actions/holding-entities";
import { requireSuperAdmin } from "@/lib/holding/workspace-access";
import { EntitiesWorkspace } from "@/app/holding/entities/entities-workspace";

export const dynamic = "force-dynamic";

export default async function HoldingEntitiesPage() {
  await requireSuperAdmin();
  const [entities, branches] = await Promise.all([listLegalEntitiesAction(), listHoldingBranchesProfileAction()]);
  const schemaMessage = [entities.error, branches.error].filter(Boolean).join(" · ") || null;
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">ทะเบียนนิติบุคคลและสาขา</h1>
        <p className="text-sm text-slate-500">ข้อมูลใบกำกับภาษี ที่อยู่ แผนที่ และเวลาทำการ ที่บอท LINE ทุกช่องใช้ตอบ #ออกใบกำกับภาษี #ที่อยู่ #แผนที่ #เวลาทำการ</p>
      </div>
      <EntitiesWorkspace entities={entities.data} branches={branches.data} schemaMessage={schemaMessage} />
    </div>
  );
}
