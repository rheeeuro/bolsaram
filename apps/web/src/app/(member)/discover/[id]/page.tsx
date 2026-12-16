/** 프로필 상세 (UI 컨셉 04). 큰 사진 + 여백 + serif display. */
import { notFound } from "next/navigation";
import { isDiscoverable } from "@bolsaram/domain";
import { withRls } from "@bolsaram/db";
import { isMemberView, requireUserPage, rlsContextOf } from "@/server/auth/guard";
import { isFavorited } from "@/server/repo/favorites";
import { didHide, isHiddenBetween } from "@/server/repo/hides";
import {
  findActiveBetween,
  introducedPartnerIds,
  isRejectedBetween,
} from "@/server/repo/matches";
import { listPendingIntentsForProfile } from "@/server/repo/match-intents";
import {
  findProfileById,
  isOutsidePoolForViewer,
  isSameGenderForViewer,
  profileStatusOf,
} from "@/server/repo/profiles";
import { aiMatchFor } from "@/server/services/recommend-service";
import { disclosureFor, toDetailView } from "@/server/views/profile-view";
import { ProfileDetail } from "@/components/member/profile-detail";

export const dynamic = "force-dynamic";

/**
 * 돌아갈 수 있는 화면. 쿼리로 들어온 값을 그대로 링크에 쓰지 않고 이 표에서만 고른다 —
 * `from` 은 외부에서 조작할 수 있는 입력이다.
 */
const BACK_TO = {
  favorites: "/favorites",
  signals: "/signals",
  hidden: "/hidden",
} as const;
const SIGNAL_TABS = ["incoming", "outgoing", "connected"];

function backHrefFrom(from?: string, tab?: string): string {
  const base = BACK_TO[from as keyof typeof BACK_TO];
  if (!base) return "/discover";
  if (base === "/signals" && tab && SIGNAL_TABS.includes(tab)) return `/signals?tab=${tab}`;
  return base;
}

export default async function ProfileDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string; tab?: string }>;
}) {
  const { id } = await params;
  const { from, tab } = await searchParams;
  const viewer = await requireUserPage(`/discover/${id}`);

  const data = await withRls(rlsContextOf(viewer), async (sql) => {
    const profile = await findProfileById(sql, id);
    if (!profile) return null;
    if (
      viewer.role !== "ADMIN" &&
      profile.userId !== viewer.userId &&
      !isDiscoverable(profile)
    ) {
      return null;
    }
    // 멤버 화면은 이성만, 그리고 자기 풀 안만 본다. 목록에서 빠져도 주소로는 여기까지
    // 올 수 있다. 풀 경계는 대행 중에만 갈린다 — 그때 RLS 는 주선자 범위다.
    if (
      isMemberView(viewer) &&
      viewer.profileId &&
      profile.userId !== viewer.userId &&
      ((await isSameGenderForViewer(sql, viewer.profileId, profile.gender)) ||
        (await isOutsidePoolForViewer(sql, viewer.profileId, profile.id)))
    ) {
      return null;
    }

    const introducedWith = viewer.profileId
      ? await introducedPartnerIds(sql, viewer.profileId)
      : new Set<string>();
    const level = disclosureFor({
      profile,
      // 대행 중이면 주선자 계정으로 열어도 화면은 그 멤버의 것이다.
      viewerRole: isMemberView(viewer) ? "MEMBER" : viewer.role,
      viewerUserId: viewer.userId,
      viewerProfileId: viewer.profileId,
      introducedWith,
    });
    const favorited = await isFavorited(sql, viewer.userId, profile.id);
    const existing = viewer.profileId
      ? await findActiveBetween(sql, viewer.profileId, profile.id)
      : null;

    // 거절·숨김 관계 (마이그레이션 0023). 탐색 목록에서는 이미 빠졌지만 시그널 화면과
    // 직접 URL 로는 여기까지 올 수 있으므로 버튼 상태를 서버에서 정한다.
    const relation = viewer.profileId
      ? {
          rejected: await isRejectedBetween(sql, viewer.profileId, profile.id),
          hiddenBetween: await isHiddenBetween(sql, viewer.profileId, profile.id),
          pendingSend: (await listPendingIntentsForProfile(sql, viewer.profileId)).some(
            (intent) => intent.kind === "SEND" && intent.targetProfileId === profile.id,
          ),
          iHid: await didHide(sql, viewer.profileId, profile.id),
        }
      : { rejected: false, hiddenBetween: false, iHid: false, pendingSend: false };

    // 멤버 화면에서만 — 주선자 화면에는 「보는 멤버」가 없다.
    const aiMatch = isMemberView(viewer) ? await aiMatchFor(sql, viewer.profileId, profile) : null;

    return {
      view: toDetailView(profile, level, { isFavorited: favorited, aiMatch }),
      isSelf: profile.userId === viewer.userId,
      resting:
        viewer.profileId != null &&
        (await profileStatusOf(sql, viewer.profileId)) === "INACTIVE",
      relation,
      existing: existing
        ? {
            status: existing.status,
            isRequester: existing.requesterProfileId === viewer.profileId,
          }
        : null,
    };
  });

  if (!data) notFound();

  return (
    <ProfileDetail
      profile={data.view}
      isSelf={data.isSelf}
      canRequest={viewer.profileId != null && !data.isSelf}
      resting={data.resting}
      existing={data.existing}
      relation={data.relation}
      backHref={backHrefFrom(from, tab)}
    />
  );
}

export function generateMetadata() {
  // 상세 페이지는 개인정보를 담으므로 제목에 아무 것도 흘리지 않는다.
  return { title: "프로필 · 볼사람", robots: { index: false, follow: false } };
}
