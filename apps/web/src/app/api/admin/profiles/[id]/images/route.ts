/**
 * GET /api/admin/profiles/:id/images — 주선자 목록의 크게 보기가 쓰는 사진 전체.
 *
 * 대행 중에도 주선자 기준으로 답한다. `/api/profiles/:id` 는 대행 중이면 그 멤버가 볼 수
 * 있는 사람(이성·같은 풀)만 열어 주므로 주선자 화면에서는 쓰지 않는다.
 * 볼 수 있는 프로필인지는 주선자 상세 화면과 같이 RLS 가 정한다.
 */
import { DomainError } from "@bolsaram/domain";
import { asAdmin } from "@/server/http/context";
import { ok, route } from "@/server/http/respond";
import { findProfileById } from "@/server/repo/profiles";
import { toDetailView } from "@/server/views/profile-view";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export const GET = route(async (_request: Request, { params }: Params) => {
  const { id } = await params;
  return asAdmin(async (sql) => {
    const profile = await findProfileById(sql, id);
    if (!profile) throw new DomainError("NOT_FOUND", "프로필을 찾을 수 없습니다.");
    return ok({ images: toDetailView(profile, "DETAIL").images });
  });
});
