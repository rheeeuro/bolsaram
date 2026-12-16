"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type CSSProperties } from "react";
import { Badge, toneForStatus } from "@/components/ui/badge";
import { ProfileCode } from "@/components/ui/marks";
import { PhotoZoom } from "@/components/ui/photo-zoom";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Empty } from "@/components/ui/empty";
import { apiPost } from "@/lib/api-client";
import { cn } from "@/lib/cn";
import { label } from "@/lib/labels";
import { MatchMoment, type MomentVariant } from "@/components/member/match-moment";
import { MemberSubBar } from "@/components/member/member-header";
import type { ProfileCardView } from "@/server/views/profile-view";

export type SignalItem = {
  id: string;
  status: string;
  message: string | null;
  introduceNote: string | null;
  requestedAt: string;
  isRequester: boolean;
  profile: ProfileCardView | null;
  /**
   * 주선자 확인을 기다리는 중이면 무엇을 기다리는지(0026).
   * 값이 있으면 결과가 아직 없으므로 상태 대신 이것을 보여주고 버튼을 내린다.
   */
  pendingKind?: "SEND" | "ACCEPT" | "REJECT" | "CANCEL" | null;
};

const PENDING_COPY: Record<string, string> = {
  SEND: "주선자 확인 중",
  ACCEPT: "수락 — 주선자 확인 중",
  REJECT: "거절 — 주선자 확인 중",
  CANCEL: "취소 — 주선자 확인 중",
};

const TABS = [
  { key: "incoming", label: "받은" },
  { key: "outgoing", label: "보낸" },
  { key: "connected", label: "이어짐" },
] as const;

const EMPTY_COPY: Record<string, { title: string; description: string }> = {
  incoming: {
    title: "아직 받은 시그널이 없어요",
    description: "누군가 마음을 보내면 여기에서 확인할 수 있습니다.",
  },
  outgoing: {
    title: "보낸 시그널이 없어요",
    description: "마음에 드는 분의 프로필에서 소개를 신청해보세요.",
  },
  connected: {
    title: "아직 이어진 인연이 없어요",
    description: "서로 마음이 닿으면 바로 연락 방법이 공개됩니다.",
  },
};

/**
 * 세 방향을 한 번에 받아 두고 고르는 것만 화면에서 한다.
 *
 * 예전에는 탭이 `?tab=` 링크였다. 이 화면은 `force-dynamic` 이라 한 번 누를 때마다
 * 서버와 DB 를 다시 거쳤고, 누른 탭이 바뀌기까지 아무 반응이 없었다. 한 사람의
 * 시그널은 세 방향을 합쳐도 적어서 처음에 다 받아 두는 편이 싸다.
 */
export function SignalTabs({
  initialTab,
  groups,
  resting,
}: {
  /** 주소로 고른 탭. 없으면 받은 → 이어짐 → 보낸 순서로 내용이 있는 첫 탭을 연다. */
  initialTab: string | null;
  groups: Record<string, SignalItem[]>;
  /** 본인이 비활성인가. 쉬는 동안은 답과 취소를 보내지 못해 버튼 대신 안내를 둔다. */
  resting: boolean;
}) {
  const [direction, setDirection] = useState(() => {
    if (initialTab && TABS.some((tab) => tab.key === initialTab)) return initialTab;
    return (
      ["incoming", "connected", "outgoing"].find((key) => (groups[key]?.length ?? 0) > 0) ??
      "incoming"
    );
  });
  const items = groups[direction] ?? [];

  function select(next: string) {
    if (next === direction) return;
    setDirection(next);
    // 프로필 상세로 갔다 돌아오는 링크가 이 값을 읽는다. `router.replace` 는
    // 서버 컴포넌트를 다시 부르므로(이 화면은 force-dynamic) 주소만 갈아 끼운다.
    window.history.replaceState(null, "", `/signals?tab=${next}`);
  }

  return (
    <>
      <MemberSubBar>
        <div role="tablist" aria-label="시그널 종류" className="flex gap-1.5">
          {TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              id={`signal-tab-${tab.key}`}
              aria-selected={direction === tab.key}
              aria-controls="signal-panel"
              onClick={() => select(tab.key)}
              className={cn(
                "rounded-full px-3.5 py-1.5 text-[13px] font-medium",
                "transition-colors duration-[var(--duration-quick)]",
                direction === tab.key
                  ? "bg-[var(--color-ink-900)] text-white"
                  : "border border-[var(--surface-border)] bg-white text-[var(--color-ink-600)]",
              )}
            >
              {tab.label}
              {(groups[tab.key]?.length ?? 0) > 0 ? (
                <span className="ml-1 tabular-nums opacity-70">{groups[tab.key]!.length}</span>
              ) : null}
            </button>
          ))}
        </div>
      </MemberSubBar>

      {/* 탭을 바꾸면 패널을 새로 그려 목록이 다시 들어오게 한다. */}
      <div
        key={direction}
        id="signal-panel"
        role="tabpanel"
        aria-labelledby={`signal-tab-${direction}`}
      >
        {resting ? (
          <p className="mb-2.5 rounded-xl bg-[var(--color-ivory-100)] px-4 py-3 text-[12.5px] leading-relaxed text-[var(--color-ink-700)]">
            지금은 쉬는 중입니다. 그동안 마음 보내기와 답하기는 멈춥니다. 다시 시작하려면
            주선자에게 알려주세요.
          </p>
        ) : null}
        {items.length === 0 ? (
          <Empty
            {...(EMPTY_COPY[direction] ?? EMPTY_COPY.incoming!)}
            action={
              direction === "connected" ? null : (
                <Link
                  href="/discover"
                  className="rounded-full border border-[var(--surface-border)] bg-white px-4 py-2 text-[13px] text-[var(--color-ink-700)] transition-colors hover:border-[var(--color-rose-300)]"
                >
                  둘러보기
                </Link>
              )
            }
          />
        ) : (
          <ul className="flex flex-col gap-2.5 pb-8">
            {items.map((item, index) => (
              <SignalRow
                key={item.id}
                item={item}
                direction={direction}
                index={index}
                resting={resting}
              />
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

function SignalRow({
  item,
  direction,
  index,
  resting,
}: {
  item: SignalItem;
  direction: string;
  index: number;
  resting: boolean;
}) {
  const router = useRouter();
  // RLS 로 걸러졌거나 지워진 프로필은 갈 곳이 없다. 예전에는 `#` 을 넣어
  // 아무 데도 가지 않는 링크가 포커스를 받았다.
  const href = item.profile
    ? `/discover/${item.profile.id}?from=signals&tab=${direction}`
    : null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moment, setMoment] = useState<MomentVariant | null>(null);
  const answerable = item.status === "REQUESTED" && !item.pendingKind && !resting;

  async function act(action: "accept" | "reject" | "cancel") {
    setBusy(true);
    setError(null);
    const result = await apiPost<{ pending: boolean }>(
      `/api/match-requests/${item.id}/${action}`,
    );
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    // 수락은 감정의 정점이다. 연출을 닫을 때 목록을 갱신한다 —
    // 먼저 갱신하면 이 행이 「이어짐」 탭으로 사라지면서 연출도 같이 사라진다.
    // 수락 시점에 이미 연결까지 끝나 있으므로 연출 뒤에 볼 것이 곧 연락 방법이다.
    if (action === "accept") {
      // 주선자가 확인해야 연결된다. 대행 중이면 그 자리에서 끝난다(0026).
      setMoment(result.data.pending ? "acceptPending" : "matched");
      return;
    }
    router.refresh();
  }

  return (
    <li
      className="animate-enter rounded-[var(--radius-card)] border border-[var(--surface-border)] bg-white p-3.5"
      style={{ "--enter-i": index } as CSSProperties}
    >
      <div className="flex gap-3">
        {item.profile?.primaryImage ? (
          <PhotoZoom
            photos={[item.profile.primaryImage]}
            profileId={item.profile.id}
            label={`${item.profile.code} 사진 크게 보기`}
            className="shrink-0"
          >
            <span className={THUMB_BOX}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={item.profile.primaryImage.url}
                alt=""
                className="h-full w-full object-cover"
              />
            </span>
          </PhotoZoom>
        ) : (
          <Thumb href={href} />
        )}

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            {href ? (
              <Link
                href={href}
                className="display text-[15px] text-[var(--color-ink-900)] underline-offset-4 hover:underline"
              >
                <ProfileCode code={item.profile?.code ?? ""} />
              </Link>
            ) : (
              <span className="display text-[15px] text-[var(--color-ink-900)]">비공개</span>
            )}
            {item.pendingKind ? (
              <Badge tone="neutral">{PENDING_COPY[item.pendingKind]}</Badge>
            ) : (
              <Badge tone={toneForStatus(item.status)}>{label.matchStatus(item.status)}</Badge>
            )}
          </div>

          {item.profile ? (
            <p className="mt-0.5 text-[12.5px] text-[var(--color-ink-600)]">
              {item.profile.birthYear}년생 · {label.region(item.profile.residenceRegion)}
            </p>
          ) : null}

          {item.message ? (
            <p className="mt-2 rounded-lg bg-[var(--color-ivory-100)] px-3 py-2 text-[13px] leading-relaxed text-[var(--color-ink-800)]">
              {item.message}
            </p>
          ) : null}

          {item.introduceNote ? (
            <p className="mt-2 rounded-lg bg-[var(--color-rose-100)] px-3 py-2 text-[13px] leading-relaxed text-[var(--color-burgundy-800)]">
              {item.introduceNote}
            </p>
          ) : null}

          {error ? (
            <p role="alert" className="mt-2 text-[12px] text-[var(--color-danger)]">
              {error}
            </p>
          ) : null}

          {item.pendingKind ? (
            <p className="mt-2.5 text-[12.5px] text-[var(--color-ink-600)]">
              주선자가 확인하면 다음으로 넘어갑니다. 확인 전까지 상대는 알지 못합니다.
            </p>
          ) : null}

          {direction === "incoming" && answerable ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button disabled={busy} onClick={() => void act("accept")}>
                수락하기
              </Button>
              {/* 거절은 되돌릴 수 없다 — 주선자 화면과 같은 제자리 확인을 거친다. */}
              <ConfirmButton
                label="정중히 거절"
                confirmLabel="거절하기"
                message="상대에게는 알리지 않습니다. 되돌릴 수 없어요."
                disabled={busy}
                size="md"
                onConfirm={() => void act("reject")}
              />
            </div>
          ) : null}

          {direction === "outgoing" && answerable ? (
            <div className="mt-3">
              <ConfirmButton
                label="신청 취소"
                confirmLabel="취소하기"
                message="보낸 마음을 거둡니다. 되돌릴 수 없어요."
                disabled={busy}
                variant="ghost"
                size="md"
                onConfirm={() => void act("cancel")}
              />
            </div>
          ) : null}

          {item.status === "INTRODUCED" ? (
            <p className="mt-2.5 text-[12.5px] text-[var(--color-ink-600)]">
              서로 마음이 닿았어요. 프로필에서 이름과 연락 방법을 확인하세요.
            </p>
          ) : null}
        </div>
      </div>

      <MatchMoment
        open={moment != null}
        variant={moment ?? "matched"}
        onClose={() => {
          setMoment(null);
          router.refresh();
        }}
      />
    </li>
  );
}

const THUMB_BOX =
  "block h-18 w-14 shrink-0 overflow-hidden rounded-lg bg-[var(--color-ivory-200)]";

/**
 * 사진이 없을 때의 빈 칸. 사진이 있으면 크게 보기 버튼이 이 자리에 온다.
 * 링크로 둘 때는 접근성 트리에서 감춘다 — 옆의 공개 번호 링크가 같은 곳으로 가는 이름 있는 경로다.
 */
function Thumb({ href }: { href: string | null }) {
  return href ? (
    <Link href={href} aria-hidden tabIndex={-1} className={THUMB_BOX} />
  ) : (
    <div className={THUMB_BOX} />
  );
}
