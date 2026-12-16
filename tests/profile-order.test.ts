/**
 * 목록 정렬 통합 테스트.
 *
 * 지키는 성질은 두 가지다.
 *   * 사진 없는 프로필은 사진 있는 프로필 **뒤로** 간다. 카드 그리드가 빈 회색으로
 *     시작하면 첫 화면을 못 쓴다.
 *   * 그 정렬이 **커서 경계를 넘어서도** 유지된다. 정렬 키가 셋인데 커서가 둘만
 *     싣고 있으면 페이지 경계에서 행이 겹치거나 빠진다 — 여기서 그걸 막는다.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closePools, withOwner, withRls, type RlsContext } from "@bolsaram/db";
import { discoverQuerySchema, adminProfileQuerySchema } from "@bolsaram/schemas";
import {
  countAdminProfiles,
  findAdminProfiles,
  findDiscoverProfiles,
  findRegistrarName,
} from "../apps/web/src/server/repo/profiles";
import { runTag } from "./tags";

const TAG = runTag("ord");

/** 오래된 순으로 넣는다. 사진 유무를 번갈아 둬야 두 축이 섞인 정렬을 검증할 수 있다. */
const FIXTURES = [
  { key: "old-photo", photo: true, days: 4 },
  { key: "old-bare", photo: false, days: 3 },
  { key: "new-photo", photo: true, days: 2 },
  { key: "new-bare", photo: false, days: 1 },
] as const;

/** 사진 있는 쪽 최신순 → 사진 없는 쪽 최신순. */
const EXPECTED = ["new-photo", "old-photo", "new-bare", "old-bare"];

const ids = new Map<string, string>();
const names = new Map<string, string>();
let admin: RlsContext;
let member: RlsContext;
let viewerProfileId: string;
let groupId: string;

beforeAll(async () => {
  const fixture = await withOwner(async (sql) => {
    const g = await sql.query<{ id: string }>(
      `INSERT INTO groups (name) VALUES ($1) RETURNING id`,
      [TAG],
    );
    const gid = g.rows[0]!.id;

    const a = await sql.query<{ id: string }>(
      `INSERT INTO users (role, email, display_name)
       VALUES ('ADMIN', $1, $2) RETURNING id`,
      [`${TAG}-admin@test.local`, `${TAG}-admin`],
    );
    const adminId = a.rows[0]!.id;
    await sql.query(
      `INSERT INTO group_admins (group_id, user_id, is_owner) VALUES ($1, $2, true)`,
      [gid, adminId],
    );

    const m = await sql.query<{ id: string }>(
      `INSERT INTO users (role, phone, display_name) VALUES ('MEMBER', $1, $2) RETURNING id`,
      [`0109${String(Date.now()).slice(-7)}`, `${TAG}-viewer`],
    );
    const memberId = m.rows[0]!.id;

    const insertProfile = async (
      name: string,
      days: number,
      userId: string | null,
      gender: "MALE" | "FEMALE" = "FEMALE",
    ) => {
      const r = await sql.query<{ id: string }>(
        `INSERT INTO profiles (group_id, user_id, gender, birth_year, residence_region,
                               status, real_name, created_by, created_at)
         VALUES ($1, $2, $6, 1993, 'SEOUL', 'ACTIVE', $3, $4,
                 now() - make_interval(days => $5))
         RETURNING id`,
        [gid, userId, name, adminId, days, gender],
      );
      return r.rows[0]!.id;
    };

    // 보는 사람만 남성이다 — 목록은 이성만 보여주므로(0048) 나머지가 전부 보여야
    // 정렬을 확인할 수 있다.
    const viewer = await insertProfile(`${TAG}-viewer`, 9, memberId, "MALE");

    for (const f of FIXTURES) {
      const name = `${TAG}-${f.key}`;
      const id = await insertProfile(name, f.days, null);
      ids.set(f.key, id);
      names.set(id, f.key);
      if (f.photo) {
        await sql.query(
          `INSERT INTO profile_images (profile_id, storage_key, mime_type, byte_size, is_primary)
           VALUES ($1, $2, 'image/jpeg', 100, true)`,
          [id, `${TAG}/${f.key}.jpg`],
        );
      }
    }

    return { gid, adminId, memberId, viewer };
  });

  groupId = fixture.gid;
  admin = { userId: fixture.adminId, role: "ADMIN" };
  member = { userId: fixture.memberId, role: "MEMBER" };
  viewerProfileId = fixture.viewer;
});

afterAll(async () => {
  await withOwner(async (sql) => {
    await sql.query(`DELETE FROM profiles WHERE group_id = $1`, [groupId]);
    await sql.query(`DELETE FROM users WHERE display_name LIKE $1`, [`${TAG}%`]);
    await sql.query(`DELETE FROM groups WHERE id = $1`, [groupId]);
  });
  await closePools();
});

/** 픽스처가 아닌 프로필(다른 테스트·시드)은 걸러 내고 우리 것만 순서대로 본다. */
function labels(items: { id: string }[]): string[] {
  return items.map((i) => names.get(i.id)).filter((n): n is string => n != null);
}

describe("멤버 Discover", () => {
  it("사진 있는 프로필을 먼저, 그 안에서 최신순으로 준다", async () => {
    const page = await withRls(member, (sql) =>
      findDiscoverProfiles(sql, discoverQuerySchema.parse({ limit: 60 }), viewerProfileId),
    );
    expect(labels(page.items)).toEqual(EXPECTED);
  });

  it("커서로 넘어가도 순서가 이어지고 겹치거나 빠지지 않는다", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    // 픽스처 넷을 한 장에 담지 못하는 크기로 끊어 경계를 실제로 지나가게 한다.
    for (let page = 0; page < 20; page += 1) {
      const result = await withRls(member, (sql) =>
        findDiscoverProfiles(
          sql,
          discoverQuerySchema.parse(cursor ? { limit: 1, cursor } : { limit: 1 }),
          viewerProfileId,
        ),
      );
      seen.push(...labels(result.items));
      if (!result.nextCursor) break;
      cursor = result.nextCursor;
    }
    expect(seen).toEqual(EXPECTED);
  });
});

describe("주선자 프로필 목록", () => {
  it("같은 정렬을 쓴다", async () => {
    const page = await withRls(admin, (sql) =>
      findAdminProfiles(sql, adminProfileQuerySchema.parse({ limit: 100 }), { groupId }),
    );
    expect(labels(page.items)).toEqual(EXPECTED);
  });

  it("커서 경계에서도 순서가 유지된다", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 40; page += 1) {
      const result = await withRls(admin, (sql) =>
        findAdminProfiles(
          sql,
          adminProfileQuerySchema.parse(cursor ? { limit: 2, cursor } : { limit: 2 }),
          { groupId },
        ),
      );
      seen.push(...labels(result.items));
      if (!result.nextCursor) break;
      cursor = result.nextCursor;
    }
    expect(seen).toEqual(EXPECTED);
  });
});

describe("내가 등록한 분만", () => {
  it("같은 모임 동료가 올린 분을 빼고, 보는 주선자마다 자기 것만 준다", async () => {
    const other = await withOwner(async (sql) => {
      const u = await sql.query<{ id: string }>(
        `INSERT INTO users (role, email, display_name) VALUES ('ADMIN', $1, $2) RETURNING id`,
        [`${TAG}-peer@test.local`, `${TAG}-peer`],
      );
      const userId = u.rows[0]!.id;
      await sql.query(
        `INSERT INTO group_admins (group_id, user_id, is_owner) VALUES ($1, $2, false)`,
        [groupId, userId],
      );
      const p = await sql.query<{ id: string }>(
        `INSERT INTO profiles (group_id, gender, birth_year, residence_region, status,
                               real_name, created_by)
         VALUES ($1, 'FEMALE', 1993, 'SEOUL', 'ACTIVE', $2, $3) RETURNING id`,
        [groupId, `${TAG}-peer-profile`, userId],
      );
      return { userId, profileId: p.rows[0]!.id };
    });
    const peer: RlsContext = { userId: other.userId, role: "ADMIN" };
    const list = (ctx: RlsContext, raw: Record<string, unknown>) =>
      withRls(ctx, async (sql) => {
        const query = adminProfileQuerySchema.parse({ limit: 100, ...raw });
        const page = await findAdminProfiles(sql, query, { groupId });
        // 조건 시트의 「N명 보기」도 같은 수를 말해야 한다.
        expect(await countAdminProfiles(sql, query, { groupId })).toBe(page.items.length);
        return page.items.map((item) => item.id);
      });

    expect(await list(admin, {})).toContain(other.profileId);

    const mine = await list(admin, { mine: "1" });
    expect(mine).not.toContain(other.profileId);
    expect([...mine].sort()).toEqual([viewerProfileId, ...ids.values()].sort());

    expect(await list(peer, { mine: "1" })).toEqual([other.profileId]);
    expect(await list(peer, { mine: "1", gender: "MALE" })).toEqual([]);

    // 주선자 이름을 눌렀을 때 — 동료가 올린 분만, 이름과 함께.
    expect(await list(admin, { by: other.userId })).toEqual([other.profileId]);
    expect(await list(admin, { by: other.userId, gender: "MALE" })).toEqual([]);
    const nameOf = (ctx: RlsContext, userId: string, scope: string | null) =>
      withRls(ctx, (sql) => findRegistrarName(sql, userId, { groupId: scope }));
    expect(await nameOf(admin, other.userId, groupId)).toBe(`${TAG}-peer`);

    // 같은 모임이 아닌 주선자는 주소에 id 를 넣어도 사람도 이름도 얻지 못한다.
    const outsider = await withOwner(async (sql) => {
      const u = await sql.query<{ id: string }>(
        `INSERT INTO users (role, email, display_name) VALUES ('ADMIN', $1, $2) RETURNING id`,
        [`${TAG}-outsider@test.local`, `${TAG}-outsider`],
      );
      return u.rows[0]!.id;
    });
    const stranger: RlsContext = { userId: outsider, role: "ADMIN" };
    expect(await list(stranger, { by: other.userId })).toEqual([]);
    expect(await nameOf(stranger, other.userId, groupId)).toBeNull();
  });
});
