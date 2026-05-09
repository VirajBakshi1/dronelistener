import { NextResponse } from "next/server";
import { session } from "@/server/session";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    hasAdmin: session.adminId !== null,
    adminGraceUntil: session.adminGraceUntil,
    deviceCount: session.devices.size,
    recording: session.recording,
  });
}
