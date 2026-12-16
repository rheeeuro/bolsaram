/** Profile 관련 입출력 스키마 (설계문서 §9, §10). */
import { z } from "zod";
import {
  DRINKING_LEVELS,
  GENDERS,
  JOB_CATEGORIES,
  MBTI_TYPES,
  PROFILE_STATUSES,
  REGIONS,
  RELIGIONS,
  SMOKING_LEVELS,
} from "./enums";
import { AREAS, DISTRICTS } from "./district";
import { BIRTH_YEAR_MAX, BIRTH_YEAR_MIN, HEIGHT_MAX, HEIGHT_MIN } from "./extraction";
import { HASHTAG_MAX_COUNT, hashtagListSchema, normalizeHashtags } from "./hashtag";
import { idealCriteriaSchema, normalizeIdealCriteria } from "./ideal";
import { imageConfirmSchema, imageSlotSchema, type ImageSlot } from "./image";

export const uuidSchema = z.uuid();

/** 사용자에게 노출되는 익명 코드. 화면에는 `17번` 으로 나온다. */
export const publicCodeSchema = z.number().int().positive();

const nullableTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v.length === 0 ? null : v))
    .nullable();

/** 주선자 코멘트 길이 상한. DB 제약 `profiles_host_comment_len` 과 같은 값이다. */
export const PROFILE_HOST_COMMENT_MAX = 500;

export const profileWritableSchema = z.object({
  gender: z.enum(GENDERS),
  birthYear: z.number().int().min(BIRTH_YEAR_MIN).max(BIRTH_YEAR_MAX),
  height: z.number().int().min(HEIGHT_MIN).max(HEIGHT_MAX).nullable(),
  jobTitle: nullableTrimmed(120),
  jobCategory: z.enum(JOB_CATEGORIES).nullable(),
  company: nullableTrimmed(120),
  education: nullableTrimmed(200),
  residenceRegion: z.enum(REGIONS),
  /** 서울·경기의 구·시·군. 광역과 맞아야 한다(DB 제약 `profiles_residence_district_region`). */
  residenceDistrict: z.enum(DISTRICTS).nullable(),
  workplaceRegion: z.enum(REGIONS).nullable(),
  religion: z.enum(RELIGIONS).nullable(),
  mbti: z.enum(MBTI_TYPES).nullable(),
  smoking: z.enum(SMOKING_LEVELS).nullable(),
  drinking: z.enum(DRINKING_LEVELS).nullable(),
  hobbies: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
  /** 저장 시점에 정규화한다 — 검색 쿼리와 같은 형태여야 태그가 서로 맞는다. */
  hashtags: hashtagListSchema.default([]),
  bio: nullableTrimmed(2000),
  idealTypeText: nullableTrimmed(2000),
  /**
   * 이상형 조건. 추천이 견주는 값이다. default 를 두지 않는다 — Zod 4 는 partial 안에서도
   * default 를 채우므로, 두면 이 칸을 보내지 않은 수정이 조건을 지운다.
   */
  idealCriteria: idealCriteriaSchema.transform(normalizeIdealCriteria).nullable().optional(),
  /** 주선자가 이 분을 소개하는 한마디. 멤버 상세에 그대로 보인다. */
  hostComment: nullableTrimmed(PROFILE_HOST_COMMENT_MAX),
  /** 이름/연락처는 INTRODUCED 이후에만 공개된다(설계문서 §5). */
  realName: nullableTrimmed(60),
  contactNote: nullableTrimmed(200),
});
export type ProfileWritable = z.infer<typeof profileWritableSchema>;

export const profileUpdateSchema = profileWritableSchema.partial();
export type ProfileUpdate = z.infer<typeof profileUpdateSchema>;

export const profileStatusUpdateSchema = z.object({
  status: z.enum(PROFILE_STATUSES),
  reason: z.string().trim().max(300).optional(),
});

/** 주선자 메모 길이 상한. DB 제약 `profile_memos_body_len` 과 같은 값이다. */
export const PROFILE_MEMO_MAX = 2000;

/** 등록한 주선자만 보는 메모. 빈 문자열은 메모를 지운다. */
export const profileMemoUpdateSchema = z.object({
  body: z.string().trim().max(PROFILE_MEMO_MAX),
});

/** Discover 필터 (설계문서 §4 탐색). 쿼리스트링에서 오므로 문자열을 강제 변환한다. */
const csv = <T extends readonly [string, ...string[]]>(values: T) =>
  z
    .union([z.string(), z.array(z.enum(values))])
    .optional()
    .transform((v) => {
      if (v == null) return undefined;
      const list = Array.isArray(v) ? v : v.split(",");
      const cleaned = list.map((s) => s.trim()).filter((s) => s.length > 0);
      return cleaned.length > 0 ? cleaned : undefined;
    })
    .pipe(z.array(z.enum(values)).optional());

/** 해시태그 목록. 열거형이 아니라 자유 입력이므로 값 검사 대신 정규화를 건다. */
const tagCsv = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((v) => {
    if (v == null) return undefined;
    const list = Array.isArray(v) ? v : v.split(",");
    const tags = normalizeHashtags(list).slice(0, HASHTAG_MAX_COUNT);
    return tags.length > 0 ? tags : undefined;
  });

const intParam = (min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).optional();

export const DISCOVER_PAGE_SIZE = 24;

/**
 * 인적 조건. 멤버 탐색과 주선자 목록이 같은 모양을 받는다 — 주소에 담긴 조건을 한쪽에서
 * 다른 쪽으로 옮겨도 뜻이 같다. SQL 로 바꾸는 것은 domain 의 `buildAttributeClauses` 다.
 */
const attributeFilterShape = {
  ageMin: intParam(18, 99),
  ageMax: intParam(18, 99),
  heightMin: intParam(HEIGHT_MIN, HEIGHT_MAX),
  heightMax: intParam(HEIGHT_MIN, HEIGHT_MAX),
  regions: csv(REGIONS),
  /** 서울·경기 권역. 광역(`regions`)과 함께 주면 둘 중 하나에 들면 남는다. */
  areas: csv(AREAS),
  jobCategories: csv(JOB_CATEGORIES),
  religions: csv(RELIGIONS),
  smoking: csv(SMOKING_LEVELS),
  drinking: csv(DRINKING_LEVELS),
  /** 해시태그. 여러 개를 주면 **전부 가진** 프로필만 남는다. */
  tags: tagCsv,
};

export const discoverQuerySchema = z.object({
  // 성별은 필터가 아니다 — 멤버는 이성만 보고, 그 값은 자기 프로필이 정한다.
  ...attributeFilterShape,
  q: z.string().trim().max(60).optional(),
  /**
   * `ai=1` 이면 AI 추천인 사람만 — 보는 멤버의 이상형 조건으로 서버가 정한다.
   * 주선자 목록에는 없다. 추천은 「보는 멤버」가 있어야 뜻이 있다.
   */
  ai: z
    .literal("1")
    .optional()
    .transform((v) => v === "1"),
  cursor: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(60).default(DISCOVER_PAGE_SIZE),
});
export type DiscoverQuery = z.infer<typeof discoverQuerySchema>;

/**
 * 주선자 프로필 목록 필터. 멤버 필터와 달리 상태·성별을 직접 다룬다 —
 * 주선자는 양쪽 성별을 모두 맡는다.
 */
export const adminProfileQuerySchema = z.object({
  ...attributeFilterShape,
  q: z.string().trim().max(60).optional(),
  status: csv(PROFILE_STATUSES),
  gender: z.enum(GENDERS).optional(),
  /** `mine=1` 이면 보는 주선자가 등록한 프로필만. */
  mine: z
    .literal("1")
    .optional()
    .transform((v) => v === "1"),
  /** 이 주선자가 등록한 프로필만. 주선자 이름을 눌렀을 때 걸린다. */
  by: uuidSchema.optional(),
  cursor: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type AdminProfileQuery = z.infer<typeof adminProfileQuerySchema>;

/**
 * 프로필 사진 장수 상한.
 *
 * 멤버가 상세에서 넘겨 보는 사진이고, 목록의 원본 보기는 한 묶음으로 보여 준다 —
 * 장수가 늘수록 판단이 쉬워지는 것이 아니라 고르기만 어려워진다. DB 트리거(0054)와
 * API, 화면이 같은 값을 쓴다.
 */
export const PROFILE_IMAGE_MAX_COUNT = 5;

/**
 * 프로필 사진 추가. 두 단계다 — 슬롯을 받고(uploadUrl), 올린 뒤 확정한다.
 * 확정 시점에만 DB 행이 생기므로 실패한 업로드가 깨진 사진으로 남지 않는다.
 *
 * 모양은 다른 이미지 업로드와 같다(`image.ts`). 여기서는 프로필의 이름으로 부른다.
 */
export const profileImageSlotSchema = imageSlotSchema;
export type ProfileImageSlot = ImageSlot;

export const profileImageConfirmSchema = imageConfirmSchema;

/** 대표로(맨 앞으로) 또는 한 칸 앞·뒤로. 대표는 언제나 첫 장이다. */
export const profileImagePatchSchema = z.union([
  z.object({ primary: z.literal(true) }),
  z.object({ move: z.enum(["earlier", "later"]) }),
]);
