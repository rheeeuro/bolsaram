/**
 * 주선자 화면이 프로필 하나를 읽는 방법.
 *
 * 상세(`/profiles/[id]`)와 편집(`/profiles/[id]/edit`)이 서로 다른 라우트다. 권한과
 * 공개 단계 판정을 양쪽에 옮겨 적으면 「볼 수 있는데 못 고치는」 조합이 화면마다
 * 달라지므로 한 곳에서만 정한다.
 */
import "server-only";
import { withRls } from "@bolsaram/db";
import type { IdealCriteria } from "@bolsaram/schemas";
import { bumpBlockedReason, nextBumpAt } from "@bolsaram/domain";
import { rlsContextOf, type Viewer } from "../auth/guard";
import { introducedWithManaged } from "../repo/matches";
import { sourceTextsFor } from "../repo/imports";
import {
  canEditProfiles,
  findProfileById,
  findProfileMemo,
  findProfileRegistrar,
  type ProfileMemo,
} from "../repo/profiles";
import { imageUrlFor } from "./image-url";
import {
  disclosureFor,
  profileSummaryText,
  toDetailView,
  type ProfileDetailView,
} from "./profile-view";

export type HostProfileData = {
  /** 등록한 주선자인가. 전체공개 풀은 모두가 보지만 고치는 것은 등록한 사람뿐이다(0011). */
  canEdit: boolean;
  view: ProfileDetailView;
  /**
   * 운영 상태는 개인정보가 아니라 담당이 아니어도 보인다. 공개 단계가 낮아지면
   * `view` 에서 빠지므로 레코드에서 직접 싣는다.
   */
  status: string;
  claimed: boolean;
  /** 본인 계정의 마지막 방문. 담당이고 계정이 이어졌을 때만 읽는다. */
  lastVisitAt: string | null;
  /** 등록 시각. 운영 정보라 담당이 아니어도 보인다. */
  createdAt: string;
  /**
   * 등록한 주선자 — 이름과 사진만. 담당이 그 사람뿐이라 무엇을 물을지 아는 사람이다.
   * 계정이 지워졌으면 null 이다.
   */
  registrar: {
    userId: string;
    name: string | null;
    avatarUrl: string | null;
    /** 보고 있는 모임의 프로필인가. 아니면 멤버 목록이 다른 모임의 것이라 이름을 잇지 않는다. */
    inCurrentGroup: boolean;
  } | null;
  /**
   * 끌어올리기. 마지막 시각은 목록 순서를 설명하는 운영 정보라 담당이 아니어도 보인다.
   * 할 수 있는지(`blockedReason`·`nextAt`)는 담당일 때만 뜻이 있다.
   */
  bump: { lastAt: string | null; nextAt: string | null; blockedReason: string | null };
  /** 담당일 때만 읽는다. 초대는 등록한 주선자만 발급한다. */
  invite: { expiresAt: string; claimed: boolean } | null;
  /**
   * 「받은 원본」 칸. 목록의 받은 원본 보기와 같은 글을 싣는다 — 원문이 있으면 원문,
   * 없으면 정리된 줄글이다. 원문은 담당일 때만 읽는다 — 이름·연락처가 섞여 있을 수
   * 있고, RLS 도 남의 전체공개 세션은 보여주지 않는다.
   */
  original: HostProfileOriginal;
  /** 등록한 주선자만 보는 메모. 담당일 때만 읽는다 — RLS 도 남에게는 행을 주지 않는다. */
  memo: ProfileMemo | null;
  /**
   * 이상형 조건. 편집 화면이 고칠 값이다. 공개 단계를 거치는 `view` 에는 없는 칸이라
   * 따로 싣는다 — 이상형 글을 정리한 값이라 글을 볼 수 있는 주선자에게 새로 드러나는 것이 없다.
   */
  idealCriteria: IdealCriteria | null;
};

export type HostProfileOriginal = {
  /** 가져오기 세션. 담당이고 가져오기로 들어왔을 때만 온다 — 받은 사진 전체를 여는 길이다. */
  sessionId: string | null;
  /** 가져온 경로(텔레그램·웹). 세션이 없으면 null. */
  importSource: string | null;
  committedAt: string | null;
  rawText: string | null;
  /** 담당이 아니라 원문을 읽을 수 없다 — 원문이 없는 것과 다르게 안내한다. */
  sourceHidden: boolean;
  /** 원문이 없을 때 대신 보여줄 정리된 줄글. 공개 단계를 통과한 값만 담는다. */
  summary: string | null;
};

export async function loadHostProfile(
  viewer: Viewer,
  id: string,
): Promise<HostProfileData | null> {
  return withRls(rlsContextOf(viewer), async (sql) => {
    const profile = await findProfileById(sql, id);
    if (!profile) return null;

    const canEdit = (await canEditProfiles(sql, [profile.id])).has(profile.id);
    const level = disclosureFor({
      profile,
      viewerRole: "ADMIN",
      viewerUserId: viewer.userId,
      // 담당이면 이미 ADMIN 단계라 연결 여부를 물을 필요가 없다.
      introducedWith: canEdit ? new Set<string>() : await introducedWithManaged(sql),
      canEdit,
    });

    const invite = canEdit
      ? await sql.query<{ expires_at: Date; claimed_at: Date | null }>(
          `SELECT expires_at, claimed_at FROM invites
            WHERE profile_id = $1 AND revoked_at IS NULL AND purpose = 'ENTRY'
            ORDER BY created_at DESC LIMIT 1`,
          [profile.id],
        )
      : null;
    const latest = invite?.rows[0];
    const visit =
      canEdit && profile.userId
        ? await sql.query<{ last_login_at: Date | null }>(
            `SELECT last_login_at FROM users WHERE id = $1`,
            [profile.userId],
          )
        : null;
    const source = canEdit ? (await sourceTextsFor(sql, [profile.id])).get(profile.id) : null;
    const memo = canEdit ? await findProfileMemo(sql, profile.id) : null;
    const registrar = await findProfileRegistrar(sql, profile.id);

    const view = toDetailView(profile, level);

    return {
      canEdit,
      view,
      status: profile.status,
      claimed: profile.userId != null,
      lastVisitAt: visit?.rows[0]?.last_login_at?.toISOString() ?? null,
      createdAt: profile.createdAt.toISOString(),
      registrar: registrar
        ? {
            userId: registrar.userId,
            name: registrar.displayName,
            avatarUrl: imageUrlFor(registrar.avatarKey),
            inCurrentGroup: registrar.groupId === viewer.groupId,
          }
        : null,
      bump: {
        lastAt: profile.bumpedAt?.toISOString() ?? null,
        nextAt: nextBumpAt(profile.bumpedAt)?.toISOString() ?? null,
        blockedReason: bumpBlockedReason(profile, new Date()),
      },
      invite: latest
        ? { expiresAt: latest.expires_at.toISOString(), claimed: latest.claimed_at != null }
        : null,
      original: {
        sessionId: source?.sessionId ?? null,
        importSource: source?.source ?? null,
        committedAt: source?.committedAt?.toISOString() ?? null,
        rawText: source?.rawText ?? null,
        sourceHidden: !canEdit,
        summary: profileSummaryText(view),
      },
      memo,
      idealCriteria: profile.idealCriteria,
    };
  });
}
