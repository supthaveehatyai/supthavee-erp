"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  cancelPendingSoAmendmentAction,
  reviewSalesOrderAmendmentAction,
} from "@/lib/actions/so-amendment-actions";
import type { SoAmendmentRecordDto } from "@/lib/system/pure/so-amendment-policy";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

function money(value: number): string {
  return value.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function when(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("th-TH", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function statusBadge(row: SoAmendmentRecordDto): string {
  if (row.status === "AUTO_APPLIED") return "มีผลอัตโนมัติตามเกณฑ์แบบ B";
  if (row.status === "APPROVED") return `อนุมัติโดย ${row.reviewedByName || "ผู้บริหาร"}`;
  if (row.status === "REJECTED") return "ปฏิเสธ";
  if (row.status === "CANCELLED") return "ยกเลิกคำขอ";
  return "รออนุมัติ";
}

function DiffList({ rows }: { rows: SoAmendmentRecordDto["diffRows"] }) {
  if (rows.length === 0) return <p className="text-sm text-slate-500">ไม่มีรายการต่าง</p>;
  return (
    <ul className="space-y-1 text-sm">
      {rows.map((row, index) => (
        <li key={`${row.kind}-${row.label}-${index}`} className="rounded-lg bg-slate-50 px-3 py-2">
          <span className="font-semibold">{row.label}</span>
          <span className="ml-2 text-slate-600">{row.beforeText} → {row.afterText}</span>
        </li>
      ))}
    </ul>
  );
}

export function SoPendingAmendmentBanner(props: {
  request: SoAmendmentRecordDto;
  isAdmin: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [rejectOpen, setRejectOpen] = useState(false);
  const [comment, setComment] = useState("");
  const [zoom, setZoom] = useState(false);

  function run(decision: "APPROVED" | "REJECTED") {
    start(async () => {
      const result = await reviewSalesOrderAmendmentAction({
        amendmentId: props.request.id,
        decision,
        comment,
      });
      if (!result.success) {
        toast.error(result.error || "ดำเนินการไม่สำเร็จ");
        return;
      }
      toast.success(decision === "APPROVED" ? "อนุมัติการแก้ไขใบสั่งขายแล้ว" : "ปฏิเสธคำขอแก้ไขแล้ว");
      router.refresh();
    });
  }

  return (
    <Card className="border-amber-300 bg-amber-50 shadow-sm print:hidden">
      <CardHeader className="pb-3">
        <CardTitle className="text-base text-amber-950">คำขอแก้ไขใบสั่งขายรออนุมัติ · {props.request.amendmentNo}</CardTitle>
        <CardDescription className="text-amber-900">
          ผู้ขอ {props.request.requestedByName} · {props.request.reasonCategoryLabel} · {props.request.reasonDetail}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p>
          ยอดเดิม ฿{money(props.request.beforeGrandTotal)} → เสนอแก้ ฿{money(props.request.proposedGrandTotal)}
        </p>
        <DiffList rows={props.request.diffRows} />
        {props.request.evidenceImageUrl ? (
          <div>
            <button type="button" className="text-sm font-semibold text-blue-800 underline" onClick={() => setZoom(true)}>
              ดูรูปหลักฐาน
            </button>
            {zoom ? (
              <a href={props.request.evidenceImageUrl} target="_blank" rel="noreferrer" className="mt-2 block">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={props.request.evidenceImageUrl} alt="หลักฐานการแก้ไข" className="max-h-64 rounded-lg border" />
              </a>
            ) : null}
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => start(async () => {
              const result = await cancelPendingSoAmendmentAction(props.request.id);
              if (!result.success) toast.error(result.error || "ยกเลิกคำขอไม่สำเร็จ");
              else {
                toast.success("ยกเลิกคำขอแก้ไขแล้ว");
                router.refresh();
              }
            })}
          >
            ยกเลิกคำขอ
          </Button>
          {props.isAdmin ? (
            <>
              <Button type="button" disabled={pending} className="bg-emerald-700 text-white hover:bg-emerald-800" onClick={() => run("APPROVED")}>
                ✅ อนุมัติการแก้ไข
              </Button>
              <Button type="button" variant="outline" disabled={pending} onClick={() => setRejectOpen(true)}>
                ✕ ปฏิเสธ
              </Button>
            </>
          ) : null}
        </div>
        {rejectOpen ? (
          <div className="space-y-2">
            <textarea className="min-h-20 w-full rounded-md border px-3 py-2 text-sm" value={comment} onChange={(event) => setComment(event.target.value)} placeholder="เหตุผลการปฏิเสธอย่างน้อย 3 ตัวอักษร" />
            <Button type="button" disabled={pending} onClick={() => run("REJECTED")}>ยืนยันปฏิเสธ</Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function SoAmendmentAuditHistoryCard(props: { history: SoAmendmentRecordDto[] }) {
  const [open, setOpen] = useState(false);
  if (props.history.length === 0) return null;
  return (
    <Card className="border-slate-200 shadow-sm print:hidden">
      <CardHeader className="flex flex-row items-start justify-between gap-3 pb-3">
        <div>
          <CardTitle className="text-base">ประวัติการแก้ไขใบสั่งขาย</CardTitle>
          <CardDescription>บันทึก Rev. และคำขอที่ถูกปฏิเสธหรือยกเลิก</CardDescription>
        </div>
        <button
          type="button"
          className="shrink-0 rounded-full border px-3 py-1 text-xs font-semibold text-slate-700"
          onClick={() => setOpen((current) => !current)}
        >
          {open ? "พับเก็บ ⌃" : `กางดูประวัติ (${props.history.length}) ⌄`}
        </button>
      </CardHeader>
      {open ? (
      <CardContent className="space-y-3">
        {props.history.map((row) => (
          <article key={row.id} className="space-y-2 rounded-xl border p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Badge className="border-blue-200 bg-blue-50 text-blue-800 hover:bg-blue-50">Rev.{row.revisionNo}</Badge>
              <span className="font-mono font-semibold">{row.amendmentNo}</span>
              <Badge variant="slate">{statusBadge(row)}</Badge>
              <span className="text-slate-500">{when(row.createdAt)}</span>
            </div>
            <p>{row.reasonCategoryLabel} · {row.reasonDetail}</p>
            <p>฿{money(row.beforeGrandTotal)} → ฿{money(row.proposedGrandTotal)}</p>
            <DiffList rows={row.diffRows} />
            {row.evidenceImageUrl ? (
              <a href={row.evidenceImageUrl} target="_blank" rel="noreferrer" className="font-semibold text-blue-800 underline">
                ดูรูปบิลมือ / หลักฐาน
              </a>
            ) : null}
          </article>
        ))}
      </CardContent>
      ) : null}
    </Card>
  );
}

export function SoAmendmentApprovalCenterCard(props: { items: SoAmendmentRecordDto[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [openId, setOpenId] = useState<string | null>(null);
  const [rejectId, setRejectId] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const open = props.items.find((row) => row.id === openId) ?? null;

  function decide(id: string, decision: "APPROVED" | "REJECTED") {
    start(async () => {
      const result = await reviewSalesOrderAmendmentAction({ amendmentId: id, decision, comment });
      if (!result.success) {
        toast.error(result.error || "ดำเนินการไม่สำเร็จ");
        return;
      }
      toast.success(decision === "APPROVED" ? "อนุมัติการแก้ไขใบสั่งขายแล้ว" : "ปฏิเสธคำขอแล้ว");
      setRejectId(null);
      setComment("");
      setOpenId(null);
      router.refresh();
    });
  }

  if (props.items.length === 0) return null;
  return (
    <Card className="mb-4 border-amber-200 shadow-sm">
      <CardHeader className="pb-3">
        <CardTitle className="text-base">คำขอแก้ไขใบสั่งขาย (SO Amendment)</CardTitle>
        <CardDescription>รายการรออนุมัติตามนโยบายควบคุมภายใน แบบ B</CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>เลขคำขอ</TableHead>
              <TableHead>ใบสั่งขาย</TableHead>
              <TableHead>ลูกค้า</TableHead>
              <TableHead>ผู้ขอแก้ไข</TableHead>
              <TableHead>สาเหตุ & ความเสี่ยง</TableHead>
              <TableHead>ยอดเดิม → ยอดใหม่</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {props.items.map((row) => (
              <TableRow key={row.id}>
                <TableCell className="font-mono text-xs">{row.amendmentNo}</TableCell>
                <TableCell>
                  <Link className="font-mono text-blue-800 underline" href={`/sales/${encodeURIComponent(row.docNo)}`}>{row.docNo}</Link>
                </TableCell>
                <TableCell>{row.customerName}</TableCell>
                <TableCell>{row.requestedByName}</TableCell>
                <TableCell className="max-w-xs text-xs">{row.reasonCategoryLabel}<br />{row.riskReasons.join(" · ") || "HIGH"}</TableCell>
                <TableCell>฿{money(row.beforeGrandTotal)} → ฿{money(row.proposedGrandTotal)}</TableCell>
                <TableCell className="space-x-1 whitespace-nowrap">
                  <Button type="button" size="sm" variant="outline" onClick={() => setOpenId(row.id)}>👁️ เทียบรายการ & ดูรูปหลักฐาน</Button>
                  <Button type="button" size="sm" disabled={pending} onClick={() => decide(row.id, "APPROVED")}>✅ อนุมัติ</Button>
                  <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => { setRejectId(row.id); setComment(""); }}>✕ ปฏิเสธ (ระบุเหตุผล)</Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {open ? (
          <div className="mt-4 space-y-3 rounded-xl border bg-slate-50 p-4">
            <p className="font-semibold">{open.amendmentNo} · {open.docNo}</p>
            <DiffList rows={open.diffRows} />
            {open.evidenceImageUrl ? (
              <a href={open.evidenceImageUrl} target="_blank" rel="noreferrer">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={open.evidenceImageUrl} alt="หลักฐาน" className="max-h-72 rounded-lg border" />
              </a>
            ) : <p className="text-sm text-slate-500">ไม่มีรูปหลักฐาน</p>}
            <Button type="button" variant="outline" onClick={() => setOpenId(null)}>ปิด</Button>
          </div>
        ) : null}
        {rejectId ? (
          <div className="mt-4 space-y-2 rounded-xl border p-4">
            <textarea className="min-h-20 w-full rounded-md border px-3 py-2 text-sm" value={comment} onChange={(event) => setComment(event.target.value)} placeholder="เหตุผลการปฏิเสธอย่างน้อย 3 ตัวอักษร" />
            <Button type="button" disabled={pending} onClick={() => decide(rejectId, "REJECTED")}>ยืนยันปฏิเสธ</Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
