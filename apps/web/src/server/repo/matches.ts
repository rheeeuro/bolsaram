/**
 * MatchRequest 저장소.
 * 상태 전이 판정은 @bolsaram/domain 의 resolveTransition 이 하고, 여기서는
 * 그 결과를 조건부 UPDATE 로 적용한다 — `WHERE status = <from>` 이 race condition 을 막는다.
 */
import "server-only";
import type { Sql } from "@bolsaram/db";
import {
  CANNOT_REQUEST_MESSAGE,
  DomainError,
  assertCanCreateRequest,
  resolveTransition,
  type MatchAction,
  type MatchActor,
} from "@bolsaram/domain";
import type { Gender, MatchRequestStatus, ProfileStatus } from "@bolsaram/schemas";
import { isHiddenBetween } from "./hides";

export type MatchRequestRecord = {
  id: string;
  requesterProfileId: string;
  targetProfileId: string;
  status: MatchRequestStatus;
  message: string | null;
  rejectReason: string | null;
  /** 읽기 전용. 주선자가 연결하며 적던 안내로, 새로 쓰는 경로는 없다. */
  introduceNote: string | null;
  requestedAt: Date;
  respondedAt: Date | null;
  introducedAt: Date | null;
  closedAt: Date | null;
};

type Row = {
  id: string;
  requester_profile_id: string;
  target_profile_id: string;
  status: MatchRequestStatus;
  message: string | null;
  reject_reason: string | null;
  introduce_note: string | null;
  requested_at: Date;
  responded_at: Date | null;
  introduced_at: Date | null;
  closed_at: Date | null;
};

const COLUMNS = `id, requester_profile_id, target_profile_id, status, message,
  reject_reason, introduce_note, requested_at, responded_at, introduced_at, closed_at`;

function toRecord(row: Row): MatchRequestRecord {
  return {
    id: row.id,
    requesterProfileId: row.requester_profile_id,
    targetProfileId: row.target_profile_id,
    status: row.status,
    message: row.message,
    rejectReason: row.reject_reason,
    introduceNote: row.introduce_note,
    requestedAt: row.requested_at,
    respondedAt: row.responded_at,
    introducedAt: row.introduced_at,
    closedAt: row.closed_at,
  };
}

export async function findActiveBetween(
  sql: Sql,
  a: string,
  b: string,
): Promise<MatchRequestRecord | null> {
  const result = await sql.query<Row>(
    `SELECT ${COLUMNS} FROM match_requests
      WHERE status IN ('REQUESTED','INTRODUCED')
        AND ((requester_profile_id = $1 AND target_profile_id = $2)
          OR (requester_profile_id = $2 AND target_profile_id = $1))
      ORDER BY requested_at DESC LIMIT 1`,
    [a, b],
  );
  const row = result.rows[0];
  return row ? toRecord(row) : null;
}

/**
 * 어느 방향이든 거절된 이력이 있는가 (마이그레이션 0023·0038).
 *
 * 판정을 DEFINER 함수에 맡긴다 — 정책상 당사자에게는 두 방향이 다 보이지만, 신청
 * 차단이 호출자에게 보이는 행에 좌우되면 안 된다.
 *
 * 두 프로필을 모두 인자로 넘긴다. 주선자가 멤버의 요청을 승인하는 경로에는 세션
 * 프로필이 없어(NULL) 한쪽을 세션에서 가져오면 어떤 관계도 찾지 못한다.
 */
export async function isRejectedBetween(
  sql: Sql,
  profileId: string,
  otherProfileId: string,
): Promise<boolean> {
  const result = await sql.query<{ rejected: boolean }>(
    `SELECT app_is_rejected_between($1, $2) AS rejected`,
    [profileId, otherProfileId],
  );
  return result.rows[0]?.rejected ?? false;
}

/**
 * 신청을 만들 수 있는 관계인지 본다(자기 자신 / 쉬는 중 / 활성 중복 / 거절·숨김 / 이성 여부).
 *
 * 신청을 바로 만드는 경로와, 주선자 확인을 기다리는 요청(0026)을 남기는 경로가
 * **같은 판정**을 써야 한다. 멤버에게 「확인 중」이라고 해놓고 주선자가 승인할 때
 * 비로소 막히면 안 된다.
 */
export async function assertRequestable(
  sql: Sql,
  requesterProfileId: string,
  targetProfileId: string,
): Promise<void> {
  const existing = await findActiveBetween(sql, requesterProfileId, targetProfileId);
  const [rejected, hidden, parties] = await Promise.all([
    isRejectedBetween(sql, requesterProfileId, targetProfileId),
    isHiddenBetween(sql, requesterProfileId, targetProfileId),
    partiesOf(sql, requesterProfileId, targetProfileId),
  ]);

  // 도메인 규칙 먼저. DB 의 부분 유니크 인덱스와 삽입 트리거가 최종 방어선이다.
  assertCanCreateRequest({
    requesterProfileId,
    targetProfileId,
    existingActiveStatus: existing?.status ?? null,
    rejectedBetween: rejected,
    hiddenBetween: hidden,
    requesterGender: parties.requester?.gender ?? null,
    targetGender: parties.target?.gender ?? null,
    requesterStatus: parties.requester?.status ?? null,
  });
}

type PartyRow = { id: string; gender: Gender; status: ProfileStatus };

/**
 * 두 프로필의 성별과 상태를 한 번에 읽는다. 판정은 요청이 아니라 **DB 의 값**으로 한다.
 * 상대가 RLS 로 보이지 않으면 null 이 되고, 그때는 다른 판정이 이미 막고 있다.
 */
async function partiesOf(
  sql: Sql,
  requesterProfileId: string,
  targetProfileId: string,
): Promise<{ requester: PartyRow | null; target: PartyRow | null }> {
  const result = await sql.query<PartyRow>(
    `SELECT id, gender, status FROM profiles WHERE id = ANY($1)`,
    [[requesterProfileId, targetProfileId]],
  );
  const byId = new Map(result.rows.map((row) => [row.id, row]));
  return {
    requester: byId.get(requesterProfileId) ?? null,
    target: byId.get(targetProfileId) ?? null,
  };
}

export async function createMatchRequest(
  sql: Sql,
  input: { requesterProfileId: string; targetProfileId: string; message?: string },
): Promise<MatchRequestRecord> {
  await assertRequestable(sql, input.requesterProfileId, input.targetProfileId);

  try {
    const result = await sql.query<Row>(
      `INSERT INTO match_requests (requester_profile_id, target_profile_id, message)
       VALUES ($1, $2, $3) RETURNING ${COLUMNS}`,
      [input.requesterProfileId, input.targetProfileId, input.message ?? null],
    );
    return toRecord(result.rows[0]!);
  } catch (error) {
    // 23505 = unique_violation. 동시 요청 두 개가 검사를 함께 통과한 경우다.
    if (hasPgCode(error, "23505")) {
      throw new DomainError("CONFLICT", "이미 진행 중인 신청이 있습니다.");
    }
    // 23514 = check_violation. 거절·숨김 관계를 막는 트리거다. 위 검사와 이 삽입
    // 사이에 관계가 바뀌면 여기까지 온다 — 주선자 확인을 기다리는 동안 상대가
    // 숨기거나 다른 건이 거절되는 경우다. 사람이 읽을 수 있게 번역한다.
    if (hasPgCode(error, "23514")) {
      throw new DomainError("CONFLICT", CANNOT_REQUEST_MESSAGE);
    }
    // 42501 = 정책 위반. 풀을 넘는 신청을 `match_requests_create` 가 막은 경우다
    // (화면에서는 닿지 않지만 주소로는 올 수 있다). 막힌 이유를 더 말하지 않는다.
    if (hasPgCode(error, "42501")) {
      throw new DomainError("CONFLICT", CANNOT_REQUEST_MESSAGE);
    }
    throw error;
  }
}

function hasPgCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: string }).code === code
  );
}

export async function findById(sql: Sql, id: string): Promise<MatchRequestRecord | null> {
  const result = await sql.query<Row>(`SELECT ${COLUMNS} FROM match_requests WHERE id = $1`, [
    id,
  ]);
  const row = result.rows[0];
  return row ? toRecord(row) : null;
}

/** 요청자 시점에서 이 신청에 대한 행위자 역할을 판정한다. */
export function actorFor(
  record: MatchRequestRecord,
  viewer: { role: "ADMIN" | "MEMBER"; profileId: string | null },
): MatchActor {
  if (viewer.profileId === record.requesterProfileId) return "requester";
  if (viewer.profileId === record.targetProfileId) return "target";
  if (viewer.role === "ADMIN") return "admin";
  throw new DomainError("FORBIDDEN", "이 신청에 접근할 수 없습니다.");
}

/**
 * 상태를 전이한다. 도메인이 허용한 전이만, 그리고 현재 상태가 여전히 `from` 일 때만 적용된다.
 * 다른 요청이 먼저 상태를 바꿨다면 0행이 갱신되고 CONFLICT 를 던진다.
 */
export async function transition(
  sql: Sql,
  input: {
    id: string;
    action: MatchAction;
    actor: MatchActor;
    current: MatchRequestStatus;
    rejectReason?: string;
  },
): Promise<MatchRequestRecord> {
  const { from, to } = resolveTransition({
    action: input.action,
    current: input.current,
    actor: input.actor,
  });

  const sets = ["status = $3"];
  const values: unknown[] = [input.id, from, to];
  if (input.rejectReason !== undefined) {
    values.push(input.rejectReason);
    sets.push(`reject_reason = $${values.length}`);
  }

  const result = await sql.query<Row>(
    `UPDATE match_requests SET ${sets.join(", ")}
      WHERE id = $1 AND status = $2
      RETURNING ${COLUMNS}`,
    values,
  );
  const row = result.rows[0];
  if (!row) {
    throw new DomainError(
      "CONFLICT",
      "그 사이 상태가 바뀌었습니다. 새로고침 후 다시 시도해 주세요.",
    );
  }
  return toRecord(row);
}

export type SignalDirection = "incoming" | "outgoing" | "connected";

export async function listSignals(
  sql: Sql,
  profileId: string,
  direction: SignalDirection,
): Promise<MatchRequestRecord[]> {
  const clause =
    direction === "incoming"
      ? `target_profile_id = $1 AND status IN ('REQUESTED','REJECTED')`
      : direction === "outgoing"
        ? `requester_profile_id = $1 AND status IN ('REQUESTED','REJECTED','CANCELED')`
        : `(requester_profile_id = $1 OR target_profile_id = $1)
           AND status IN ('INTRODUCED','CLOSED')`;

  const result = await sql.query<Row>(
    `SELECT ${COLUMNS} FROM match_requests
      WHERE ${clause}
      ORDER BY requested_at DESC
      LIMIT 200`,
    [profileId],
  );
  return result.rows.map(toRecord);
}

/**
 * 아직 답하지 않은 받은 신청 수. 하단 탭 배지에 쓴다.
 *
 * 멤버에게는 알림을 보내지 않으므로(주선자만 텔레그램으로 받는다) 멤버가 새 신청을
 * 알아차릴 곳은 이 배지뿐이다.
 */
export async function countPendingIncoming(sql: Sql, profileId: string): Promise<number> {
  const result = await sql.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM match_requests
      WHERE target_profile_id = $1 AND status = 'REQUESTED'`,
    [profileId],
  );
  return result.rows[0]?.count ?? 0;
}

/**
 * 주선자 화면에 보이는 신청의 조건 — 어느 쪽이든 비활성이면 감춘다. 별칭은 `r`.
 *
 * 신청 화면과 홈·메뉴 배지가 함께 쓴다. 감추기만 할 뿐 신청은 그대로라 다시 활성이
 * 되면 나타난다. 이름 공개 판정(`introducedWithManaged`)에는 쓰지 않는다.
 */
export const REQUEST_PARTIES_ACTIVE_SQL = `NOT EXISTS (
  SELECT 1 FROM profiles party
   WHERE party.id IN (r.requester_profile_id, r.target_profile_id)
     AND party.status = 'INACTIVE')`;

/** 관리자 신청 목록. 실제 소개를 이어줄 연결된 건을 위로 올린다. */
export async function listForAdmin(
  sql: Sql,
  /**
   * `groupId` 는 지금 보고 있는 채널이다. 신청은 **양쪽 다 같은 풀** 안에서만
   * 만들어지므로(`match_requests_create`) 한쪽만 봐도 채널이 정해진다.
   */
  filter: { status?: MatchRequestStatus[]; groupId: string | null },
): Promise<MatchRequestRecord[]> {
  const values: unknown[] = [filter.groupId];
  let clause = `EXISTS (SELECT 1 FROM profiles p
                         WHERE p.id = requester_profile_id
                           AND p.group_id IS NOT DISTINCT FROM $1)
                AND ${REQUEST_PARTIES_ACTIVE_SQL}`;
  if (filter.status?.length) {
    values.push(filter.status);
    clause += ` AND status = ANY($2)`;
  }
  const result = await sql.query<Row>(
    `SELECT ${COLUMNS} FROM match_requests r
      WHERE ${clause}
      ORDER BY
        CASE status WHEN 'INTRODUCED' THEN 0 WHEN 'REQUESTED' THEN 1 ELSE 2 END,
        requested_at DESC
      LIMIT 200`,
    values,
  );
  return result.rows.map(toRecord);
}

/**
 * **주선자 화면용.** 자기가 맡은 멤버가 낀 연결에서 상대 쪽 프로필 id 집합.
 *
 * 담당이 아닌 프로필의 이름·연락처를 언제 여는지를 정한다 — 자기 멤버와 연결된
 * 뒤에야 연다. RLS 가 이미 자기가 낀 신청만 보여주므로(0027) 여기서 다시 거르지
 * 않는다. CLOSED 를 포함하는 이유는 멤버 경로와 같다(0022).
 */
export async function introducedWithManaged(sql: Sql): Promise<Set<string>> {
  const result = await sql.query<{ other: string }>(
    `SELECT CASE WHEN app_can_edit_profile(requester_profile_id)
                 THEN target_profile_id ELSE requester_profile_id END AS other
       FROM match_requests
      WHERE status IN ('INTRODUCED','CLOSED')
      LIMIT 2000`,
  );
  return new Set(result.rows.map((r) => r.other));
}

/**
 * 한 번이라도 연결된 상대의 프로필 id 집합. 이름/연락처 공개 판정에 쓴다.
 *
 * CLOSED 를 포함한다 — 종료는 주선자가 목록을 정리하는 행위이고 공개 철회가 아니다.
 * 이미 서로 본 이름과 연락처를 시스템이 되돌릴 수도 없다.
 */
export async function introducedPartnerIds(sql: Sql, profileId: string): Promise<Set<string>> {
  const result = await sql.query<{ other: string }>(
    `SELECT CASE WHEN requester_profile_id = $1 THEN target_profile_id
                 ELSE requester_profile_id END AS other
       FROM match_requests
      WHERE status IN ('INTRODUCED','CLOSED')
        AND (requester_profile_id = $1 OR target_profile_id = $1)`,
    [profileId],
  );
  return new Set(result.rows.map((r) => r.other));
}
