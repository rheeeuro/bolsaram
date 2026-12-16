import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/**
 * 주선자 이름이나 사진 — 누르면 그 주선자가 등록한 분만 남긴 멤버 목록이 열린다.
 *
 * 목록은 보고 있는 모임(또는 전체공개) 안에서만 거른다. 다른 모임의 화면에 이 링크를
 * 두면 엉뚱한 모임의 목록이 열리므로, 지금 보고 있는 모임의 이름에만 쓴다.
 *
 * 나를 누르면 「내가 등록한 분」 조건으로 간다 — 목록의 버튼이 눌린 상태로 보여야
 * 같은 조건이 두 모양으로 갈리지 않는다.
 */
export function RegistrarLink({
  userId,
  viewerUserId,
  photo = false,
  children,
}: {
  userId: string;
  viewerUserId: string;
  /** 이름 옆의 사진. 같은 곳으로 가는 이름 링크가 바로 옆에 있어 낭독·탭 이동에서는 뺀다. */
  photo?: boolean;
  children: ReactNode;
}) {
  return (
    <Link
      href={userId === viewerUserId ? "/profiles?mine=1" : `/profiles?by=${userId}`}
      title="등록한 분 보기"
      {...(photo ? { "aria-hidden": true, tabIndex: -1 } : {})}
      className={cn(
        "duration-[var(--duration-quick)]",
        photo
          ? "block shrink-0 rounded-full transition-[filter] hover:brightness-95"
          : "transition-colors hover:text-[var(--color-rose-600)]",
      )}
    >
      {children}
    </Link>
  );
}
