import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json({ status: "ok" }, { status: 200 });
}

export async function POST(request: Request) {
  const channel = new URL(request.url).searchParams.get("channel")?.trim() ?? "";
  if (!channel) return NextResponse.json({ status: "missing-channel" }, { status: 400 });
  const target = new URL(`/api/line/holding/${encodeURIComponent(channel)}/webhook`, request.url);
  return fetch(target, {
    method: "POST",
    headers: { "content-type": "application/json", "x-line-signature": request.headers.get("x-line-signature") ?? "" },
    body: await request.text(),
  });
}
