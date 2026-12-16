"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { PROFILE_STATUSES, PROFILE_STATUS_LABELS, type ProfileStatus } from "@bolsaram/schemas";
import { isDiscoverable } from "@bolsaram/domain";
import { Avatar } from "@/components/ui/avatar";
import { Badge, toneForStatus } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { CopyField } from "@/components/ui/copy-field";
import { FormError } from "@/components/ui/field";
import { HashtagChip, ProfileCode } from "@/components/ui/marks";
import { PhotoViewer } from "@/components/ui/photo-viewer";
import { ProfileMemo } from "@/components/host/profile-memo";
import { RegistrarLink } from "@/components/host/registrar-link";
import { Panel } from "@/components/host/surface";
import { apiDelete, apiPatch, apiPost } from "@/lib/api-client";
import { cn } from "@/lib/cn";
import { formatDateTime } from "@/lib/dates";
import { label } from "@/lib/labels";
import type { ProfileDetailView } from "@/server/views/profile-view";
import type { HostProfileData, HostProfileOriginal } from "@/server/views/host-profile";
import { fallbackNote } from "@/components/host/profile-raw-list";
import { formatWhen } from "@/lib/dates";

/** 어느 버튼에서 난 실패인가. 한 곳에 모아 두면 무엇이 실패했는지 짝을 잃는다. */
type Scope = "status" | "bump" | "acting" | "invite" | "delete";

/** 누르면 크게 열리는 썸네일. 눌러진다는 것을 손가락 모양과 살짝 어두워지는 것으로 알린다. */
const THUMB_BUTTON =
  "relative block cursor-zoom-in overflow-hidden rounded-[12px] bg-[var(--color-ivory-200)] outline-none transition-[filter] hover:brightness-95 focus-visible:ring-2 focus-visible:ring-[var(--color-rose-600)]";

function messageFor(
  error: { scope: Scope; message: string } | null,
  scope: Scope,
): string | null {
  return error?.scope === scope ? error.message : null;
}

/**
 * 프로필 상세.
 *
 * 카드를 누르면 **누가 등록했든 같은 화면**이 열린다 — 내가 등록한 분만 편집 폼이
 * 열리면 「이 사람이 멤버에게 어떻게 보이나」를 볼 방법이 사라진다. 고치는 일은
 * `/profiles/[id]/edit` 으로 따로 나갔다.
 *
 * 여기 남은 것은 읽기와 **운영 액션**(활성·비활성·끌어올리기·멤버 화면 열기·삭제)이다. 둘 다 폼 저장과
 * 무관하게 그 자리에서 끝나므로 저장하지 않은 변경을 만들지 않는다.
 *
 * 초대와 대행은 한 칸에 함께 둔다. 둘은 「이 분에게 멤버 화면을 어떻게 보여줄까」라는
 * **한 가지 물음의 두 답**이라, 칸을 갈라 놓으면 주선자가 둘을 견주지 못하고 먼저
 * 눈에 든 쪽을 누른다.
 *
 * 이름과 연락처는 공개 단계가 허락할 때만 `profile` 에 들어온다 — 여기서 다시
 * 판정하지 않는다.
 */
export function HostProfileDetail({
  profile,
  canEdit,
  status,
  claimed,
  lastVisitAt,
  createdAt,
  registrar,
  viewerUserId,
  bump,
  invite,
  original,
  memo,
}: {
  profile: ProfileDetailView;
  canEdit: boolean;
  status: string;
  claimed: boolean;
  /** 본인 계정의 마지막 방문. 담당이 아니거나 아직 들어온 적이 없으면 null. */
  lastVisitAt: string | null;
  /** 등록 시각(ISO). */
  createdAt: string;
  /** 등록한 주선자. 계정이 지워졌으면 null 이다. */
  registrar: HostProfileData["registrar"];
  /** 보고 있는 사람. 내가 등록했으면 이름 대신 「나」로 적는다. */
  viewerUserId: string;
  /** 마지막 끌어올림·다음 가능 시각(ISO)과 지금 못 하는 이유. */
  bump: { lastAt: string | null; nextAt: string | null; blockedReason: string | null };
  invite: { expiresAt: string; claimed: boolean } | null;
  /** 「받은 원본」 칸 — 원문(담당일 때만) 또는 정리된 줄글. */
  original: HostProfileOriginal;
  /** 등록한 주선자만 보는 메모. 담당일 때만 온다. */
  memo: { body: string; updatedAt: string } | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  // 실패는 누른 버튼 옆에서 말해야 한다 — 한 곳에 모으면 무엇이 실패했는지 알 수 없다.
  const [error, setError] = useState<{ scope: Scope; message: string } | null>(null);
  // 발급 직후 한 번만 보여줄 값. 링크와 입장코드는 같은 토큰이다.
  const [issued, setIssued] = useState<{ url: string; code: string } | null>(null);
  // 끌어올린 직후 한 번 말해준다. 새로고침으로 버튼이 잠기는 것만으로는 됐는지 알기 어렵다.
  const [bumped, setBumped] = useState(false);
  // 크게 보고 있는 사진. 썸네일만으로는 얼굴·분위기를 확인하기 어렵다.
  const [viewing, setViewing] = useState<number | null>(null);

  async function changeStatus(next: ProfileStatus) {
    if (next === status) return;
    setBusy(true);
    setError(null);
    const result = await apiPatch(`/api/profiles/${profile.id}/status`, { status: next });
    setBusy(false);
    if (!result.ok) {
      setError({ scope: "status", message: result.message });
      return;
    }
    router.refresh();
  }

  async function bumpToTop() {
    setBusy(true);
    setError(null);
    const result = await apiPost(`/api/profiles/${profile.id}/bump`, {});
    setBusy(false);
    if (!result.ok) {
      setError({ scope: "bump", message: result.message });
      return;
    }
    setBumped(true);
    router.refresh();
  }

  async function issueInvite() {
    setBusy(true);
    setError(null);
    const result = await apiPost<{ url: string; code: string }>("/api/admin/invites", {
      profileId: profile.id,
      expiresInHours: 72,
    });
    setBusy(false);
    if (!result.ok) {
      setError({ scope: "invite", message: result.message });
      return;
    }
    setIssued({ url: result.data.url, code: result.data.code });
    router.refresh();
  }

  const visible = isDiscoverable({ status: status as ProfileStatus });
  const registrarName = registrar?.name ?? "이름 없는 주선자";
  const registeredByMe = registrar?.userId === viewerUserId;
  /** 주선자 이름·사진. 보고 있는 모임의 프로필이면 그 주선자가 등록한 분 목록으로 이어진다. */
  const linkRegistrar = (content: ReactNode, photo = false) =>
    registrar?.inCurrentGroup ? (
      <RegistrarLink userId={registrar.userId} viewerUserId={viewerUserId} photo={photo}>
        {content}
      </RegistrarLink>
    ) : (
      content
    );

  const summary = [
    label.gender(profile.gender),
    label.birthYear(profile.birthYear),
    profile.height ? `${profile.height}cm` : null,
    profile.jobTitle ?? label.jobCategory(profile.jobCategory),
    label.residence(profile.residenceRegion, profile.residenceDistrict),
  ]
    .filter(Boolean)
    .join(" · ");

  const facts: [string, string | null][] = [
    ["직업", profile.jobTitle],
    ["직업군", profile.jobCategory ? label.jobCategory(profile.jobCategory) : null],
    ["회사", profile.company],
    ["학력", profile.education],
    ["직장 지역", profile.workplaceRegion ? label.region(profile.workplaceRegion) : null],
    ["종교", profile.religion ? label.religion(profile.religion) : null],
    ["MBTI", profile.mbti],
    ["흡연", profile.smoking ? label.smoking(profile.smoking) : null],
    ["음주", profile.drinking ? label.drinking(profile.drinking) : null],
    ["취미", profile.hobbies.length > 0 ? profile.hobbies.join(", ") : null],
  ];
  const shown = facts.filter((f): f is [string, string] => f[1] != null && f[1] !== "");

  return (
    <div className="flex flex-col gap-5">
      {!canEdit ? (
        <p className="rounded-[var(--radius-card)] border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-3 text-[13px] leading-relaxed text-[var(--surface-text-muted)]">
          {registrar ? <>{linkRegistrar(registrarName)} 님이</> : "다른 주선자가"} 등록한 분입니다.
          내용 고치기·초대·대신 둘러보기는 등록한 주선자만 합니다.
        </p>
      ) : null}

      <section className="flex flex-wrap items-center gap-5 rounded-[var(--radius-card)] border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-[var(--shadow-card)]">
        {profile.images[0] ? (
          <button
            type="button"
            aria-label="사진 크게 보기"
            onClick={() => setViewing(0)}
            className={THUMB_BUTTON + " h-32 w-24 shrink-0"}
          >
            {/* signed URL 은 응답마다 새로 발급된다. next/image 최적화를 태우면 URL 이
                캐시되어 만료 뒤 깨지므로 img 를 그대로 쓴다. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={profile.images[0].url} alt="" className="h-full w-full object-cover" />
            {profile.images.length > 1 ? (
              <span className="absolute bottom-1 right-1 rounded bg-black/50 px-1.5 py-0.5 text-[10px] text-white">
                {profile.images.length}장
              </span>
            ) : null}
          </button>
        ) : (
          <div className="grid h-32 w-24 shrink-0 place-items-center rounded-[12px] bg-[var(--color-ivory-200)] text-[11.5px] text-[var(--color-ink-700)]">
            사진 없음
          </div>
        )}

        <div className="min-w-48 flex-1">
          {/* 이름은 담당일 때만 온다. 주선자는 번호보다 이름으로 기억한다. */}
          <h1 className="display text-[28px] leading-none text-[var(--color-ink-900)]">
            {profile.realName ?? <ProfileCode code={profile.code} />}
          </h1>
          {profile.realName ? (
            <p className="mt-2 text-[13px] text-[var(--surface-text-muted)]">
              <ProfileCode code={profile.code} /> · 멤버에게는 번호로만 보입니다
            </p>
          ) : null}
          <p className="mt-2.5 text-[13.5px] text-[var(--surface-text-muted)]">{summary}</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Badge tone={toneForStatus(status)}>{label.profileStatus(status)}</Badge>
            <span className="text-[12.5px] text-[var(--surface-text-muted)]">
              {visible ? "멤버에게 보임" : "멤버에게 안 보임"}
            </span>
            {canEdit ? (
              <span className="text-[12.5px] text-[var(--surface-text-muted)]">
                · {claimed ? "본인 계정 연결됨" : "아직 초대하지 않았습니다"}
                {claimed ? (
                  lastVisitAt ? (
                    <>
                      {" · "}
                      <time dateTime={lastVisitAt}>{formatDateTime(lastVisitAt)}</time> 방문
                    </>
                  ) : (
                    " · 방문 전"
                  )
                ) : null}
              </span>
            ) : null}
          </div>
          <p className="mt-2 flex flex-wrap items-center gap-x-1 text-[12px] text-[var(--color-ink-500)]">
            {registrar ? (
              <span className="mr-0.5 inline-flex items-center gap-1.5">
                {linkRegistrar(
                  <Avatar
                    src={registrar.avatarUrl}
                    name={registrar.name}
                    className="grid size-5 shrink-0 place-items-center rounded-full bg-[var(--color-ivory-200)] text-[10px] font-semibold text-[var(--color-ink-600)]"
                  />,
                  true,
                )}
                <span className="text-[var(--color-ink-700)]">
                  {registeredByMe ? (
                    linkRegistrar("내가")
                  ) : (
                    <>{linkRegistrar(registrarName)} 님이</>
                  )}
                </span>
              </span>
            ) : null}
            <time dateTime={createdAt}>{formatDateTime(createdAt)}</time> 등록
            {bump.lastAt ? (
              <>
                {" · "}
                <time dateTime={bump.lastAt}>{formatDateTime(bump.lastAt)}</time> 끌어올림
              </>
            ) : null}
          </p>
          {canEdit && visible ? (
            bumped ? (
              <p className="mt-1.5 text-[12px] text-[var(--color-rose-600)]" role="status">
                목록 맨 앞으로 올렸습니다.
              </p>
            ) : bump.blockedReason && bump.nextAt ? (
              // 기다리는 중이면 언제 다시 되는지가 이유보다 쓸모 있다.
              <p className="mt-1.5 text-[12px] text-[var(--surface-text-muted)]">
                <time dateTime={bump.nextAt}>{formatDateTime(bump.nextAt)}</time>부터 다시
                끌어올릴 수 있습니다.
              </p>
            ) : null
          ) : null}
          <FormError>{messageFor(error, "bump")}</FormError>
        </div>

        {canEdit ? (
          <div className="flex w-full flex-wrap gap-2.5 sm:w-auto">
            {/* 비활성이면 가장 자주 누르는 버튼이 「활성」이다. 편집보다 앞에 둔다. */}
            {!visible ? (
              <Button
                size="lg"
                disabled={busy}
                className="flex-1 sm:flex-none"
                onClick={() => void changeStatus("ACTIVE")}
              >
                활성으로 바꾸기
              </Button>
            ) : (
              // 활성일 때만 둔다 — 멤버에게 안 보이는 분은 올려도 보이는 곳이 없다.
              <Button
                size="lg"
                variant="secondary"
                disabled={busy || bump.blockedReason != null}
                className="flex-1 sm:flex-none"
                title="멤버·주선자 목록 맨 앞으로 올리고 모임 채팅방에 알립니다"
                onClick={() => void bumpToTop()}
              >
                끌어올리기
              </Button>
            )}
            <Link
              href={`/profiles/${profile.id}/edit`}
              className={buttonClasses({
                variant: !visible ? "secondary" : "primary",
                size: "lg",
                className: "flex-1 sm:flex-none",
              })}
            >
              내용 고치기
            </Link>
          </div>
        ) : null}
      </section>

      <div className={canEdit ? "grid gap-5 lg:grid-cols-[1fr_320px]" : "grid gap-5"}>
        <div className="flex flex-col gap-5">
          {profile.images.length > 1 ? (
            <Panel title={`사진 ${profile.images.length}장`}>
              <ul className="grid grid-cols-3 gap-3 sm:grid-cols-6">
                {profile.images.map((image, index) => (
                  <li key={image.id}>
                    <button
                      type="button"
                      aria-label={`${index + 1}번째 사진 크게 보기`}
                      onClick={() => setViewing(index)}
                      className={THUMB_BUTTON + " aspect-3/4 w-full"}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={image.url}
                        alt=""
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                      {image.isPrimary ? (
                        <span className="absolute left-1 top-1 rounded bg-[var(--color-burgundy-900)]/75 px-1.5 py-0.5 text-[10px] text-white">
                          대표
                        </span>
                      ) : null}
                    </button>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}

          <Panel title="멤버에게 보이는 내용">
            {shown.length > 0 ? (
              <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
                {shown.map(([key, value]) => (
                  <div key={key} className="flex gap-3 text-[13.5px]">
                    <dt className="w-20 shrink-0 text-[var(--surface-text-muted)]">{key}</dt>
                    <dd className="text-[var(--surface-text)]">{value}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="text-[13px] text-[var(--surface-text-muted)]">
                아직 적힌 내용이 없습니다.
              </p>
            )}

            {profile.hashtags.length > 0 ? (
              <div className="mt-5">
                <p className="text-[12.5px] text-[var(--surface-text-muted)]">해시태그</p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {profile.hashtags.map((tag) => (
                    <HashtagChip key={tag} tag={tag} />
                  ))}
                </div>
              </div>
            ) : null}

            {profile.bio ? (
              <div className="mt-5">
                <p className="text-[12.5px] text-[var(--surface-text-muted)]">소개</p>
                <p className="mt-1.5 whitespace-pre-wrap text-[13.5px] leading-relaxed text-[var(--surface-text)]">
                  {profile.bio}
                </p>
              </div>
            ) : null}

            {profile.idealTypeText ? (
              <div className="mt-4">
                <p className="text-[12.5px] text-[var(--surface-text-muted)]">이상형</p>
                <p className="mt-1.5 whitespace-pre-wrap text-[13.5px] leading-relaxed text-[var(--surface-text)]">
                  {profile.idealTypeText}
                </p>
              </div>
            ) : null}

            {profile.hostComment ? (
              <div className="mt-4">
                <p className="text-[12.5px] text-[var(--surface-text-muted)]">주선자 코멘트</p>
                <p className="mt-1.5 whitespace-pre-wrap text-[13.5px] leading-relaxed text-[var(--surface-text)]">
                  {profile.hostComment}
                </p>
              </div>
            ) : null}
          </Panel>

          {/* 담당이면 비어 있어도 보여준다 — 초대를 보내기 전에 채워야 하는 칸이다. */}
          {canEdit || profile.realName || profile.contactNote ? (
            <Panel title="연결된 뒤에만 보이는 내용">
              {canEdit ? (
                <p className="mb-3.5 text-[12.5px] leading-relaxed text-[var(--surface-text-muted)]">
                  서로 마음이 닿아 연결되기 전까지는 상대에게 보이지 않습니다.
                </p>
              ) : null}
              <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
                {(
                  [
                    ["이름", profile.realName ?? null],
                    ["연락 방법", profile.contactNote ?? null],
                  ] as [string, string | null][]
                )
                  .filter(([, value]) => canEdit || (value != null && value !== ""))
                  .map(([key, value]) => (
                    <div key={key} className="flex gap-3 text-[13.5px]">
                      <dt className="w-20 shrink-0 text-[var(--surface-text-muted)]">{key}</dt>
                      <dd
                        className={
                          value ? "text-[var(--surface-text)]" : "text-[var(--color-ink-500)]"
                        }
                      >
                        {value || "아직 적지 않았습니다"}
                      </dd>
                    </div>
                  ))}
              </dl>
            </Panel>
          ) : null}

          {original.rawText || original.summary ? (
            <Panel
              title="받은 원본"
              action={
                <span className="text-[11.5px] text-[var(--surface-text-muted)]">
                  {[
                    original.importSource ? label.importSource(original.importSource) : null,
                    original.committedAt ? formatWhen(original.committedAt) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              }
            >
              {/* 목록의 받은 원본 보기와 같은 글이다. 원문이 없으면 정리된 줄글을 같은 자리에 둔다. */}
              {original.rawText ? null : (
                <p className="mb-2 text-[11.5px] text-[var(--surface-text-muted)]">
                  {fallbackNote({
                    sourceHidden: original.sourceHidden,
                    source: original.importSource,
                    summary: original.summary,
                  })}
                </p>
              )}
              <p className="max-h-96 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--color-ivory-100)] px-3.5 py-3 text-[13px] leading-relaxed text-[var(--color-ink-800)]">
                {original.rawText ?? original.summary}
              </p>
              {original.sessionId ? (
                <Link
                  href={`/imports/${original.sessionId}`}
                  className="mt-2.5 inline-block text-[12.5px] text-[var(--color-rose-600)] hover:underline"
                >
                  받은 사진까지 모두 보기
                </Link>
              ) : null}
            </Panel>
          ) : null}
        </div>

        {canEdit ? (
          <aside className="flex flex-col gap-5">
            {/* 이 분을 다시 열 때 가장 먼저 찾는 것이라 운영 액션보다 위에 둔다. */}
            <ProfileMemo profileId={profile.id} memo={memo} />

            <Panel title="상태">
              {/* 두 값뿐이라 선택 상자 대신 한 번에 눌러 바꾼다. 바꾸자마자 서버로 간다. */}
              <div
                role="radiogroup"
                aria-label="프로필 상태"
                className="grid grid-cols-2 gap-1 rounded-[12px] bg-[var(--color-ivory-100)] p-1"
              >
                {PROFILE_STATUSES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    role="radio"
                    aria-checked={status === s}
                    disabled={busy}
                    onClick={() => void changeStatus(s)}
                    className={cn(
                      "h-10 rounded-[9px] text-[13.5px] transition-colors duration-[var(--duration-quick)]",
                      "disabled:cursor-not-allowed disabled:opacity-60",
                      status === s
                        ? "bg-white font-medium text-[var(--surface-text)] shadow-sm"
                        : "text-[var(--surface-text-muted)] hover:text-[var(--surface-text)]",
                    )}
                  >
                    {PROFILE_STATUS_LABELS[s]}
                  </button>
                ))}
              </div>
              <p className="mt-3 text-[12.5px] leading-relaxed text-[var(--surface-text-muted)]">
                {visible
                  ? "같은 쪽 멤버 목록에 보이고 마음을 받을 수 있습니다."
                  : "멤버에게 보이지 않습니다. 주고받은 신청은 남습니다."}
              </p>
              {/* 실패를 말해주지 않으면 값이 되돌아간 이유를 알 수 없다. */}
              <FormError>{messageFor(error, "status")}</FormError>
            </Panel>

            <Panel title="멤버 화면 열기">
              <section>
                <h3 className="text-[13px] font-semibold text-[var(--surface-text)]">
                  본인에게 보내기
                </h3>
                <p className="mb-3 mt-1.5 text-[12.5px] leading-relaxed text-[var(--surface-text-muted)]">
                  {claimed
                    ? "본인 계정에 연결됐습니다. 링크를 잃어버렸을 때만 새로 발급하세요."
                    : "이 링크가 곧 로그인입니다. 한 번 열면 그분의 입장 링크로 계속 쓰입니다."}
                </p>
                {invite && !invite.claimed ? (
                  <p className="mb-3 text-[12px] leading-relaxed text-[var(--surface-text-muted)]">
                    보낸 초대는 {formatWhen(invite.expiresAt)}까지 열 수 있습니다. 새로 발급하면
                    이전 링크와 입장코드는 무효가 됩니다.
                  </p>
                ) : null}

                {claimed ? (
                  <ConfirmButton
                    size="md"
                    label="입장 링크 다시 발급"
                    confirmLabel="새로 발급"
                    message="이전 링크는 더 이상 열리지 않고, 이분이 들어와 있던 기기도 모두 나갑니다."
                    disabled={busy}
                    onConfirm={() => void issueInvite()}
                  />
                ) : (
                  <Button
                    variant="secondary"
                    className="w-full"
                    disabled={busy}
                    onClick={() => void issueInvite()}
                  >
                    초대 링크 발급
                  </Button>
                )}
                <FormError>{messageFor(error, "invite")}</FormError>

                {issued ? (
                  <div className="mt-3.5 flex flex-col gap-2.5 rounded-[12px] bg-[var(--color-ivory-100)] p-3">
                    <p className="text-[11.5px] leading-relaxed text-[var(--surface-text-muted)]">
                      지금만 보입니다. 복사해서 카카오톡으로 보내세요. 받은 분은 들어올 때마다
                      이 링크를 다시 누릅니다.
                    </p>
                    <CopyField label="초대 링크" value={issued.url} />
                    <CopyField label="입장코드" value={issued.code} />
                    <p className="text-[11.5px] leading-relaxed text-[var(--surface-text-muted)]">
                      링크를 못 열 때만 입장코드를 보냅니다. 입장 화면에 넣으면 같습니다.
                    </p>
                  </div>
                ) : null}
              </section>

              <section className="mt-5 border-t border-[var(--surface-border)] pt-4">
                <h3 className="text-[13px] font-semibold text-[var(--surface-text)]">
                  대신 둘러보기
                </h3>
                <p className="mb-3 mt-1.5 text-[12.5px] leading-relaxed text-[var(--surface-text-muted)]">
                  휴대폰을 잘 안 쓰는 분이면 주선자가 대신 봅니다. 화면 아래 띠에서 언제든
                  주선자로 돌아옵니다.
                </p>
                <Button
                  variant="secondary"
                  className="w-full"
                  disabled={busy}
                  onClick={() => {
                    void (async () => {
                      setBusy(true);
                      setError(null);
                      const result = await apiPost("/api/admin/acting", {
                        profileId: profile.id,
                      });
                      setBusy(false);
                      if (!result.ok) {
                        setError({ scope: "acting", message: result.message });
                        return;
                      }
                      router.push("/discover");
                    })();
                  }}
                >
                  이 분으로 둘러보기
                </Button>
                <FormError>{messageFor(error, "acting")}</FormError>
                {claimed ? (
                  <p className="mt-2.5 text-[11.5px] leading-relaxed text-[var(--surface-text-muted)]">
                    본인도 직접 들어오는 분입니다. 대신 누르기 전에 확인해 주세요.
                  </p>
                ) : null}
              </section>
            </Panel>

            {/* 맨 아래에 둔다. 쉬고 싶은 분은 비활성이면 충분하다는 것을 먼저 읽게 한다. */}
            <Panel title="삭제">
              <p className="mb-3 text-[12.5px] leading-relaxed text-[var(--surface-text-muted)]">
                본인이 원할 때만 지웁니다. 쉬는 분은 비활성으로 두세요. 이미 연결된 상대가 받은
                이름과 연락처는 되돌릴 수 없습니다.
              </p>
              <ConfirmButton
                variant="danger"
                label={busy ? "처리 중…" : "프로필 삭제"}
                confirmLabel="삭제"
                message={`프로필·사진·카카오톡 원문${
                  claimed ? "·본인 계정" : ""
                }과 주고받은 신청이 모두 지워집니다. 되돌릴 수 없습니다.`}
                disabled={busy}
                onConfirm={() =>
                  void (async () => {
                    setBusy(true);
                    setError(null);
                    const result = await apiDelete(`/api/profiles/${profile.id}`);
                    if (!result.ok) {
                      setBusy(false);
                      setError({ scope: "delete", message: result.message });
                      return;
                    }
                    router.replace("/profiles");
                    router.refresh();
                  })()
                }
              />
              <FormError>{messageFor(error, "delete")}</FormError>
            </Panel>
          </aside>
        ) : null}
      </div>

      <PhotoViewer
        photos={profile.images}
        openIndex={viewing}
        onClose={() => setViewing(null)}
      />
    </div>
  );
}
