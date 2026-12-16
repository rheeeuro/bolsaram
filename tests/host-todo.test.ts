/**
 * 주선자 「오늘 할 일」 개수 — 홈과 메뉴 배지가 함께 읽는다.
 *
 * 지키는 성질:
 * - **남의 일은 세지 않는다.** 확인 대기 요청·알릴 신청·초대할 멤버는 등록한 주선자의
 *   것만 센다. 같은 모임 동료나 모임 밖 주선자의 수에는 0 이 나온다(RLS 와 판정 함수).
 * - 확인 대기 요청은 보고 있는 채널과 무관하게 센다. 나머지는 그 채널 안의 것만 센다.
 * - 초대는 「안 보냄」과 「기한 지남」만 센다. 열 수 있는 초대를 보낸 분과
 *   비활성인 분은 할 일이 아니다.
 * - 어느 쪽이든 비활성인 분이 낀 요청·신청은 신청 화면의 목록과 개수에서 함께 빠진다.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closePools, withOwner, withRls, type RlsContext } from "@bolsaram/db";
import { RESTING_MESSAGE } from "@bolsaram/domain";
import { countHostTodo } from "../apps/web/src/server/repo/host-todo";
import {
  listDeclinedIntents,
  listPendingIntents,
} from "../apps/web/src/server/repo/match-intents";
import { assertRequestable, listForAdmin } from "../apps/web/src/server/repo/matches";
import { runTag } from "./tags";

const TAG = runTag("todo");
let owner: RlsContext;
let peer: RlsContext;
let outsider: RlsContext;
let groupId: string;
let ownerFirstId: string;
let ownerSecondId: string;
let peerFirstId: string;

beforeAll(async () => {
  const fixture = await withOwner(async (sql) => {
    const g = await sql.query<{ id: string }>(
      `INSERT INTO groups (name) VALUES ($1) RETURNING id`,
      [TAG],
    );
    const group = g.rows[0]!.id;
    const admin = async (n: string, member: boolean) => {
      const u = await sql.query<{ id: string }>(
        `INSERT INTO users (role, email, display_name) VALUES ('ADMIN', $1, $2) RETURNING id`,
        [`${TAG}-${n}@test.local`, `${TAG}${n}`],
      );
      if (member) {
        await sql.query(
          `INSERT INTO group_admins (group_id, user_id, is_owner) VALUES ($1, $2, $3)`,
          [group, u.rows[0]!.id, n === "a"],
        );
      }
      return u.rows[0]!.id;
    };
    const ownerId = await admin("a", true);
    const peerId = await admin("b", true);
    const outsiderId = await admin("c", false);

    const profile = async (gender: string, createdBy: string) => {
      const p = await sql.query<{ id: string }>(
        `INSERT INTO profiles (group_id, gender, birth_year, residence_region, created_by, status)
         VALUES ($1, $2, 1993, 'SEOUL', $3, 'ACTIVE') RETURNING id`,
        [group, gender, createdBy],
      );
      return p.rows[0]!.id;
    };
    const ownerFirst = await profile("MALE", ownerId);
    const ownerSecond = await profile("MALE", ownerId);
    const peerFirst = await profile("FEMALE", peerId);

    // 내 멤버가 동료의 멤버에게 보낸 마음 — 아직 주선자 확인 전이다.
    await sql.query(
      `INSERT INTO match_intents (profile_id, kind, target_profile_id) VALUES ($1, 'SEND', $2)`,
      [ownerFirst, peerFirst],
    );
    // 동료의 멤버가 내 멤버에게 보낸 신청 — 받는 쪽(내 담당)이 알려야 한다.
    await sql.query(
      `INSERT INTO match_requests (requester_profile_id, target_profile_id) VALUES ($1, $2)`,
      [peerFirst, ownerSecond],
    );
    return { group, ownerId, peerId, outsiderId, ownerFirst, ownerSecond, peerFirst };
  });

  groupId = fixture.group;
  owner = { userId: fixture.ownerId, role: "ADMIN" };
  peer = { userId: fixture.peerId, role: "ADMIN" };
  outsider = { userId: fixture.outsiderId, role: "ADMIN" };
  ownerFirstId = fixture.ownerFirst;
  ownerSecondId = fixture.ownerSecond;
  peerFirstId = fixture.peerFirst;
});

afterAll(async () => {
  await withOwner(async (sql) => {
    await sql.query(`DELETE FROM profiles WHERE group_id = $1`, [groupId]);
    await sql.query(`DELETE FROM groups WHERE id = $1`, [groupId]);
    await sql.query(`DELETE FROM users WHERE display_name LIKE $1`, [`${TAG}%`]);
  });
  await closePools();
});

const count = (ctx: RlsContext, channel: string | null) =>
  withRls(ctx, (sql) => countHostTodo(sql, channel));

describe("오늘 할 일 — 막히는 것", () => {
  it("모임 밖 주선자에게는 아무것도 세지 않는다", async () => {
    expect(await count(outsider, groupId)).toEqual({
      intentsPending: 0,
      requestsToRelay: 0,
      importsPending: 0,
      invitesToSend: 0,
    });
  });

  it("같은 모임 동료에게 내 멤버의 요청·받은 신청은 세지 않는다", async () => {
    const todo = await count(peer, groupId);
    expect(todo.intentsPending).toBe(0);
    expect(todo.requestsToRelay).toBe(0);
    // 동료는 자기가 등록한 한 분만 초대할 수 있다.
    expect(todo.invitesToSend).toBe(1);
  });
});

describe("오늘 할 일 — 등록한 주선자", () => {
  it("내 멤버의 확인 대기 요청과 알릴 신청을 센다", async () => {
    const todo = await count(owner, groupId);
    expect(todo.intentsPending).toBe(1);
    expect(todo.requestsToRelay).toBe(1);
    expect(todo.invitesToSend).toBe(2);
  });

  it("확인 대기 요청만 다른 채널을 볼 때도 센다", async () => {
    const todo = await count(owner, null);
    expect(todo.intentsPending).toBe(1);
    expect(todo.requestsToRelay).toBe(0);
    expect(todo.invitesToSend).toBe(0);
  });

  it("열 수 있는 초대를 보낸 분은 빠지고, 기한이 지나면 다시 센다", async () => {
    await withOwner((sql) =>
      sql.query(
        `INSERT INTO invites (profile_id, token_hash, expires_at, created_by)
         VALUES ($1, $2, now() + interval '72 hours', $3)`,
        [ownerSecondId, `${TAG}-open`, owner.userId],
      ),
    );
    expect((await count(owner, groupId)).invitesToSend).toBe(1);

    await withOwner((sql) =>
      sql.query(`UPDATE invites SET expires_at = now() - interval '1 hour' WHERE token_hash = $1`, [
        `${TAG}-open`,
      ]),
    );
    expect((await count(owner, groupId)).invitesToSend).toBe(2);
  });

  it("비활성인 분은 초대할 멤버로 세지 않고, 활성으로 바꾸면 다시 센다", async () => {
    const setStatus = (status: string) =>
      withOwner((sql) =>
        sql.query(`UPDATE profiles SET status = $2 WHERE id = $1`, [ownerSecondId, status]),
      );
    const before = (await count(owner, groupId)).invitesToSend;

    await setStatus("INACTIVE");
    expect((await count(owner, groupId)).invitesToSend).toBe(before - 1);

    await setStatus("ACTIVE");
    expect((await count(owner, groupId)).invitesToSend).toBe(before);
  });
});

describe("비활성인 분이 낀 신청", () => {
  const setStatus = (id: string, status: string) =>
    withOwner((sql) => sql.query(`UPDATE profiles SET status = $2 WHERE id = $1`, [id, status]));

  /** 신청 화면의 세 목록과 배지 개수를 함께 읽는다. */
  const seen = () =>
    withRls(owner, async (sql) => {
      const todo = await countHostTodo(sql, groupId);
      return {
        pending: (await listPendingIntents(sql)).map((i) => i.kind).sort(),
        declined: (await listDeclinedIntents(sql)).length,
        requests: (await listForAdmin(sql, { groupId })).length,
        intentsPending: todo.intentsPending,
        requestsToRelay: todo.requestsToRelay,
      };
    });

  const everything = {
    pending: ["REJECT", "SEND"],
    declined: 1,
    requests: 1,
    intentsPending: 2,
    requestsToRelay: 1,
  };

  beforeAll(async () => {
    await withOwner(async (sql) => {
      // 답 요청은 상대를 직접 들고 있지 않다 — 신청을 거쳐야 상대가 비활성인지 안다.
      await sql.query(
        `INSERT INTO match_intents (profile_id, kind, match_request_id)
         SELECT target_profile_id, 'REJECT', id FROM match_requests WHERE target_profile_id = $1`,
        [ownerSecondId],
      );
      await sql.query(
        `INSERT INTO match_intents
           (profile_id, kind, target_profile_id, status, decided_by, decided_at)
         VALUES ($1, 'SEND', $2, 'DECLINED', $3, now())`,
        [ownerFirstId, peerFirstId, owner.userId],
      );
    });
  });

  it("상대가 비활성이면 목록과 개수에서 모두 빠지고, 활성이 되면 돌아온다", async () => {
    expect(await seen()).toEqual(everything);

    await setStatus(peerFirstId, "INACTIVE");
    expect(await seen()).toEqual({
      pending: [],
      declined: 0,
      requests: 0,
      intentsPending: 0,
      requestsToRelay: 0,
    });

    await setStatus(peerFirstId, "ACTIVE");
    expect(await seen()).toEqual(everything);
  });

  it("비활성인 분은 새로 마음을 보낼 수 없다 — 주선자가 볼 수 없는 신청을 만들지 않는다", async () => {
    const send = () => withRls(owner, (sql) => assertRequestable(sql, ownerFirstId, peerFirstId));

    await expect(send()).resolves.toBeUndefined();
    await setStatus(ownerFirstId, "INACTIVE");
    await expect(send()).rejects.toThrow(RESTING_MESSAGE);
    await setStatus(ownerFirstId, "ACTIVE");
  });

  it("내 멤버가 비활성이면 그분의 것만 빠진다", async () => {
    await setStatus(ownerSecondId, "INACTIVE");
    expect(await seen()).toEqual({
      pending: ["SEND"],
      declined: 1,
      requests: 0,
      intentsPending: 1,
      requestsToRelay: 0,
    });
    await setStatus(ownerSecondId, "ACTIVE");
  });
});
